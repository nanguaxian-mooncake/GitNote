import type { Db } from './db.ts';
import type { AiProvider } from './ai.ts';
import { AiProviderError } from './ai.ts';
import type { ReadmeDocumentClient } from './readme-documents.ts';
import { loadReadmeDocuments } from './readme-documents.ts';
import { getRepositoryById, updateRepositoryReadme } from './storage.ts';
import type { RepoRow } from './storage.ts';
import { detectReadmeLanguage, parseReadmeSafe } from '../../engine-core/src/readme.ts';
import { translateMarkdownChunks } from '../../engine-core/src/readme-translate.ts';
import { sha256Hex } from '../../domain/src/id.ts';
import { dayKeyUtc } from '../../domain/src/time.ts';
import { ulid } from '../../domain/src/id.ts';
import { acquireAiTaskLock, recordAiBlockedCall, recordAiCacheHit, releaseAiTaskLock } from './ai-guard.ts';

export const README_TRANSLATION_STRATEGY_VERSION = 'readme-zh-v1';
export const README_TRANSLATION_CACHE_VERSION = 'readme-zh-cache-v2';
export const README_TRANSLATION_COOLDOWN_MS = 5 * 60_000;
export const README_DEFAULT_MAX_CHARS = 1800;
export const README_DEFAULT_MAX_CHUNKS = 8;
export const README_DEFAULT_DAILY_LIMIT = 60;

export type ReadmeTranslationStatus = 'ready' | 'not_needed' | 'failed' | 'limited' | 'unavailable' | 'disabled';

export interface ReadmeTranslationOutcome {
  status: ReadmeTranslationStatus;
  markdown: string | null;
  partial: boolean;
  provider: string | null;
  model_id: string | null;
  error_code: string | null;
  retryable: boolean;
  cache_key: string;
  chunks_translated: number;
  chunks_total: number;
  strategy_version: string;
}

export interface ReadmeTranslationRow {
  cache_key: string;
  repo_id: string;
  source_path: string | null;
  source_sha256: string;
  source_language: string;
  target_language: string;
  strategy_version: string;
  status: 'ready' | 'failed';
  markdown: string | null;
  partial: number;
  provider: string | null;
  model_id: string | null;
  error_code: string | null;
  chunks_translated: number;
  chunks_total: number;
  cache_version: string | null;
  created_at: number;
  updated_at: number;
}

export interface ReadmeTranslateOptions {
  translator?: AiProvider | null;
  disabled?: boolean;
  dailyLimit?: number;
  maxChars?: number;
  maxChunks?: number;
  now: number;
  retry?: boolean;
  cacheModelId?: string | null;
}

export interface ReadmeTranslationCacheIdentity {
  repoId: string;
  sourcePath: string | null;
  branch: string | null;
  sourceSha256: string;
  sourceLanguage: string;
  targetLanguage?: string;
  modelId: string;
  strategyVersion?: string;
  cacheVersion?: string;
}

const inflight = new Map<string, Promise<ReadmeTranslationOutcome>>();
const NON_RETRYABLE_ERRORS = new Set([
  'ai_quota',
  'ai_auth',
  'ai_balance',
  'ai_unsupported',
  'translation_disabled',
  'readme_missing',
  'readme_raw_unavailable',
]);

export async function readmeTranslationCacheKey(identity: ReadmeTranslationCacheIdentity): Promise<string> {
  const targetLanguage = identity.targetLanguage ?? 'zh';
  const strategyVersion = identity.strategyVersion ?? README_TRANSLATION_STRATEGY_VERSION;
  const cacheVersion = identity.cacheVersion ?? README_TRANSLATION_CACHE_VERSION;
  return sha256Hex(
    JSON.stringify({
      cache_version: cacheVersion,
      strategy_version: strategyVersion,
      repo_id: identity.repoId,
      source_path: identity.sourcePath ?? '',
      branch: identity.branch ?? '',
      target_language: targetLanguage,
      source_language: identity.sourceLanguage,
      source_sha256: identity.sourceSha256,
      model_id: identity.modelId,
    }),
  );
}

function rowToOutcome(row: ReadmeTranslationRow, retryable = false): ReadmeTranslationOutcome {
  return {
    status: row.status === 'ready' ? 'ready' : 'failed',
    markdown: row.status === 'ready' ? row.markdown ?? '' : null,
    partial: Boolean(row.partial),
    provider: row.provider,
    model_id: row.model_id,
    error_code: row.error_code,
    retryable: row.status !== 'ready' && retryable && !NON_RETRYABLE_ERRORS.has(row.error_code ?? ''),
    cache_key: row.cache_key,
    chunks_translated: row.chunks_translated,
    chunks_total: row.chunks_total,
    strategy_version: row.strategy_version,
  };
}

function errorCodeFrom(error: unknown): { code: string; retryable: boolean } {
  if (error instanceof AiProviderError) {
    const message = error.message.toLowerCase();
    if (message.includes('daily free allocation') || message.includes('neurons') || message.includes('4006')) {
      return { code: 'ai_quota', retryable: false };
    }
    if (error.code === 'quota') return { code: 'ai_quota', retryable: false };
    if (error.code === 'circuit_open') return { code: 'ai_circuit_open', retryable: true };
    if (error.code === 'disabled') return { code: 'translation_disabled', retryable: false };
    if (error.code === 'unsupported') return { code: 'ai_unsupported', retryable: false };
    const retryable = error.retryable;
    if (error.code === 'rate_limit') return { code: 'ai_rate_limit', retryable };
    if (error.code === 'timeout') return { code: 'ai_timeout', retryable };
    return { code: `ai_${error.code}`, retryable };
  }
  const message = error instanceof Error ? error.message : '';
  if (message.startsWith('translation_lost_placeholders')) return { code: 'invalid_response', retryable: true };
  return { code: 'translation_failed', retryable: true };
}

async function consumeTranslationBudget(db: Db, now: number, dailyLimit: number): Promise<boolean> {
  const day = dayKeyUtc(now);
  const limit = Math.max(1, Math.min(Math.trunc(dailyLimit), 10_000));
  await db
    .prepare('INSERT OR IGNORE INTO readme_translation_usage (day_key, translated_count, updated_at) VALUES (?, 0, ?)')
    .bind(day, now)
    .run();
  const result = await db
    .prepare('UPDATE readme_translation_usage SET translated_count = translated_count + 1, updated_at = ? WHERE day_key = ? AND translated_count < ?')
    .bind(now, day, limit)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

async function saveTranslationRow(db: Db, input: Omit<ReadmeTranslationRow, 'created_at' | 'updated_at'>, now: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO readme_translations
        (cache_key, repo_id, source_path, source_sha256, source_language, target_language, strategy_version, cache_version, status, markdown, partial, provider, model_id, error_code, chunks_translated, chunks_total, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         status = excluded.status, markdown = excluded.markdown, partial = excluded.partial,
         provider = excluded.provider, model_id = excluded.model_id, error_code = excluded.error_code,
         cache_version = excluded.cache_version,
         chunks_translated = excluded.chunks_translated, chunks_total = excluded.chunks_total, updated_at = excluded.updated_at`,
    )
    .bind(
      input.cache_key,
      input.repo_id,
      input.source_path,
      input.source_sha256,
      input.source_language,
      input.target_language,
      input.strategy_version,
      input.cache_version,
      input.status,
      input.markdown,
      input.partial,
      input.provider,
      input.model_id,
      input.error_code,
      input.chunks_translated,
      input.chunks_total,
      now,
      now,
    )
    .run();
}

export async function getOrTranslateReadme(
  db: Db,
  params: {
    repoId: string;
    sourcePath: string | null;
    branch?: string | null;
    sourceMarkdown: string;
    sourceSha256: string;
    sourceLanguage: string;
    targetLanguage?: string;
  },
  options: ReadmeTranslateOptions,
): Promise<ReadmeTranslationOutcome> {
  const targetLanguage = params.targetLanguage ?? 'zh';
  const cacheModelId = options.cacheModelId || options.translator?.modelId || 'unconfigured';
  const cacheKey = await readmeTranslationCacheKey({
    repoId: params.repoId,
    sourcePath: params.sourcePath,
    branch: params.branch ?? null,
    sourceSha256: params.sourceSha256,
    sourceLanguage: params.sourceLanguage,
    targetLanguage,
    modelId: cacheModelId,
  });
  const now = options.now;

  const existing = await db.prepare('SELECT * FROM readme_translations WHERE cache_key = ?').bind(cacheKey).first<ReadmeTranslationRow>();
  if (existing) {
    if (existing.status === 'ready') {
      try {
        await recordAiCacheHit(
          db,
          { feature: 'readme_translate', taskType: 'readme_translation', provider: existing.provider, modelId: existing.model_id },
          now,
        );
      } catch {
        // Cache hits must still be served if observability logging is temporarily unavailable.
      }
      return rowToOutcome(existing);
    }
    if (options.disabled) {
      return { status: 'disabled', markdown: null, partial: false, provider: null, model_id: null, error_code: 'translation_disabled', retryable: false, cache_key: cacheKey, chunks_translated: 0, chunks_total: 0, strategy_version: README_TRANSLATION_STRATEGY_VERSION };
    }
    if (!options.retry && existing.updated_at >= now - README_TRANSLATION_COOLDOWN_MS) return rowToOutcome(existing, true);
  } else if (options.disabled) {
    return { status: 'disabled', markdown: null, partial: false, provider: null, model_id: null, error_code: 'translation_disabled', retryable: false, cache_key: cacheKey, chunks_translated: 0, chunks_total: 0, strategy_version: README_TRANSLATION_STRATEGY_VERSION };
  }

  if (!options.translator || typeof options.translator.translate !== 'function') {
    return { status: 'unavailable', markdown: null, partial: false, provider: null, model_id: null, error_code: 'translation_unavailable', retryable: true, cache_key: cacheKey, chunks_translated: 0, chunks_total: 0, strategy_version: README_TRANSLATION_STRATEGY_VERSION };
  }

  const pending = inflight.get(cacheKey);
  if (pending) return pending;

  const lockKey = `readme_translate:${cacheKey}`;
  const lockOwner = `lock_${ulid(now)}`;
  const locked = await acquireAiTaskLock(db, lockKey, lockOwner, now, 120_000);
  if (!locked) {
    for (let i = 0; i < 5; i++) {
      const ready = await db.prepare('SELECT * FROM readme_translations WHERE cache_key = ?').bind(cacheKey).first<ReadmeTranslationRow>();
      if (ready?.status === 'ready') return rowToOutcome(ready);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    try {
      await recordAiBlockedCall(
        db,
        { feature: 'readme_translate', taskType: 'readme_translation', provider: options.translator.id, modelId: options.translator.modelId, errorCode: 'translation_in_progress' },
        now,
      );
    } catch {
      // ignore metrics failure
    }
    return { status: 'unavailable', markdown: null, partial: false, provider: options.translator.id, model_id: options.translator.modelId, error_code: 'translation_in_progress', retryable: true, cache_key: cacheKey, chunks_translated: 0, chunks_total: 0, strategy_version: README_TRANSLATION_STRATEGY_VERSION };
  }

  const run = (async (): Promise<ReadmeTranslationOutcome> => {
    try {
      return await executeTranslation();
    } finally {
      await releaseAiTaskLock(db, lockKey, lockOwner);
    }
  })();

  async function executeTranslation(): Promise<ReadmeTranslationOutcome> {
    const budgeted = await consumeTranslationBudget(db, now, options.dailyLimit ?? README_DEFAULT_DAILY_LIMIT);
    if (!budgeted) {
      try {
        await recordAiBlockedCall(
          db,
          { feature: 'readme_translate', taskType: 'readme_translation', provider: options.translator?.id ?? null, modelId: options.translator?.modelId ?? null, errorCode: 'daily_limit' },
          now,
        );
      } catch {
        // ignore metrics failure
      }
      return { status: 'limited', markdown: null, partial: false, provider: null, model_id: null, error_code: 'daily_limit', retryable: true, cache_key: cacheKey, chunks_translated: 0, chunks_total: 0, strategy_version: README_TRANSLATION_STRATEGY_VERSION };
    }
    const translator = options.translator!;
    let lastProvider = translator.id;
    let lastModel = translator.modelId;
    try {
      const result = await translateMarkdownChunks(
        params.sourceMarkdown,
        async (chunk, index, total) => {
          const translated = await translator.translate!({ chunk, chunkIndex: index, chunkCount: total, targetLanguage: 'zh' });
          lastProvider = translated.usage.provider || translator.id;
          lastModel = translated.usage.model_id || translator.modelId;
          return translated.text;
        },
        { maxChars: options.maxChars ?? README_DEFAULT_MAX_CHARS, maxChunks: options.maxChunks ?? README_DEFAULT_MAX_CHUNKS, maxMissingTokenRetries: 1 },
      );
      const row: Omit<ReadmeTranslationRow, 'created_at' | 'updated_at'> = {
        cache_key: cacheKey,
        repo_id: params.repoId,
        source_path: params.sourcePath,
        source_sha256: params.sourceSha256,
        source_language: params.sourceLanguage,
        target_language: targetLanguage,
        strategy_version: README_TRANSLATION_STRATEGY_VERSION,
        cache_version: README_TRANSLATION_CACHE_VERSION,
        status: 'ready',
        markdown: result.markdown,
        partial: result.partial ? 1 : 0,
        provider: lastProvider,
        model_id: lastModel,
        error_code: null,
        chunks_translated: result.chunksTranslated,
        chunks_total: result.chunksTotal,
      };
      await saveTranslationRow(db, row, now);
      return rowToOutcome({ ...row, created_at: now, updated_at: now });
    } catch (error) {
      const { code, retryable } = errorCodeFrom(error);
      const row: Omit<ReadmeTranslationRow, 'created_at' | 'updated_at'> = {
        cache_key: cacheKey,
        repo_id: params.repoId,
        source_path: params.sourcePath,
        source_sha256: params.sourceSha256,
        source_language: params.sourceLanguage,
        target_language: targetLanguage,
        strategy_version: README_TRANSLATION_STRATEGY_VERSION,
        cache_version: README_TRANSLATION_CACHE_VERSION,
        status: 'failed',
        markdown: null,
        partial: 0,
        provider: lastProvider,
        model_id: lastModel,
        error_code: code,
        chunks_translated: 0,
        chunks_total: 0,
      };
      await saveTranslationRow(db, row, now);
      return rowToOutcome({ ...row, created_at: now, updated_at: now }, retryable);
    }
  }

  inflight.set(cacheKey, run);
  try {
    return await run;
  } finally {
    inflight.delete(cacheKey);
  }
}

/**
 * Lazily fetch raw Markdown (and native Chinese README, when present) for repositories that
 * were imported before 0004_readme_content existed. GitHub failures are left to the caller.
 */
export async function hydrateRepositoryReadme(
  db: Db,
  github: ReadmeDocumentClient,
  repo: RepoRow,
  now: number,
): Promise<RepoRow> {
  const docs = await loadReadmeDocuments(github, repo.owner_login, repo.name, repo.default_branch);
  const text = docs.primary?.text ?? '';
  const parsed = parseReadmeSafe(text, { owner: repo.owner_login, repo: repo.name, branch: repo.default_branch });
  const sha = await sha256Hex(docs.primary?.sha || text);
  const nativeZhMarkdown = docs.nativeZh?.text ?? null;
  const nativeZhSha = docs.nativeZh ? await sha256Hex(docs.nativeZh.sha || docs.nativeZh.text) : null;
  await updateRepositoryReadme(
    db,
    repo.id,
    {
      sha256: sha,
      excerpt: parsed.excerpt,
      path: docs.primary?.path ?? repo.readme_path,
      bytes: parsed.bytes,
      markdown: text,
      language: docs.primaryLanguage,
      nativeZhPath: docs.nativeZh?.path ?? null,
      nativeZhMarkdown,
      nativeZhSha256: nativeZhSha,
      markdownUpdatedAt: now,
    },
    now,
  );
  const refreshed = await getRepositoryById(db, repo.id);
  return refreshed ?? { ...repo, readme_sha256: sha, readme_excerpt: parsed.excerpt, readme_path: docs.primary?.path ?? repo.readme_path, readme_bytes: parsed.bytes, readme_markdown: text, readme_language: docs.primaryLanguage, readme_native_zh_path: docs.nativeZh?.path ?? null, readme_native_zh_markdown: nativeZhMarkdown, readme_native_zh_sha256: nativeZhSha, readme_markdown_updated_at: now };
}

export function fallbackReadmeLanguage(markdown: string): string {
  return detectReadmeLanguage(markdown).language;
}
