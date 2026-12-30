import type { Db } from '../db.ts';
import type { EngineDeps } from '../pipeline.ts';
import type { GitHubRepo, ImageCandidate } from '../../../domain/src/types.ts';
import { PROJECT_EXTRACTION_VERSION, extractProjectContent, parseReadmeSafe } from '../../../engine-core/src/index.ts';
import { sha256Hex, ulid } from '../../../domain/src/id.ts';
import { dayKeyUtc, isoFromMs } from '../../../domain/src/time.ts';
import { GitHubError } from '../github.ts';
import { loadReadmeDocuments } from '../readme-documents.ts';
import {
  enqueueTask,
  getLatestApprovedContent,
  insertProjectContent,
  parseJson,
  repoInputFromGitHub,
  replaceRepoImages,
  replaceRepositoryReleases,
  updateRepositoryReadme,
  upsertRepository,
  upsertRepositoryTopics,
} from '../storage.ts';
import {
  HelloGitHubAdapter,
  buildExplainerDirs,
  classifyArticleKind,
  extractGitHubReposFromMarkdown,
  parseExplainerCatalog,
} from './hellogithub.ts';
import type { FeaturedKind, FeaturedSourceItem, HelloGitHubAdapterOptions } from './hellogithub.ts';
import { FeaturedParseError, FeaturedUpstreamError } from './hellogithub.ts';

export const FEATURED_MONTHLY_PROVIDER = 'hellogithub_monthly';
export const FEATURED_ARTICLES_PROVIDER = 'hellogithub_articles';
export const FEATURED_EXPLAINER_PROVIDER = 'hellogithub_explainer_repo';

export const FEATURED_SOURCE_NAMES: Record<FeaturedKind, string> = {
  monthly: 'HelloGitHub 月刊',
  weekly_hot: 'HelloGitHub 每周热点',
  explainer: 'HelloGitHub 项目讲解',
};

const DAY_MS = 86_400_000;
const MONTHLY_INTERVAL_MS = DAY_MS;
const ARTICLES_INTERVAL_MS = DAY_MS;
const EXPLAINER_INTERVAL_MS = 7 * DAY_MS;

export type FeaturedProvider = typeof FEATURED_MONTHLY_PROVIDER | typeof FEATURED_ARTICLES_PROVIDER | typeof FEATURED_EXPLAINER_PROVIDER;

const PROVIDER_SOURCE_KIND: Record<FeaturedProvider, FeaturedKind> = {
  [FEATURED_MONTHLY_PROVIDER]: 'monthly',
  [FEATURED_ARTICLES_PROVIDER]: 'weekly_hot',
  [FEATURED_EXPLAINER_PROVIDER]: 'explainer',
};

const PROVIDER_INTERVAL_MS: Record<FeaturedProvider, number> = {
  [FEATURED_MONTHLY_PROVIDER]: MONTHLY_INTERVAL_MS,
  [FEATURED_ARTICLES_PROVIDER]: ARTICLES_INTERVAL_MS,
  [FEATURED_EXPLAINER_PROVIDER]: EXPLAINER_INTERVAL_MS,
};

export interface FeaturedSyncOptions extends HelloGitHubAdapterOptions {
  adapter?: HelloGitHubAdapter;
  log?: (message: string) => void;
  maxVolumesPerRun?: number;
  maxArticlesPerRun?: number;
  maxDirsPerRun?: number;
  ignoreSchedule?: boolean;
}

export interface FeaturedRunSummary {
  run_id: string;
  provider: string;
  source_kind: string;
  status: 'succeeded' | 'failed' | 'skipped';
  collections_seen: number;
  collections_new: number;
  collections_updated: number;
  entries_seen: number;
  entries_new: number;
  repos_resolved: number;
  repos_pending: number;
  http_requests: number;
  error_code?: string;
  error_message?: string;
  duration_ms: number;
  detail?: Record<string, unknown>;
}

export interface FeaturedCollectionInput {
  id: string;
  provider: string;
  sourceKind: FeaturedKind;
  sourceName: string;
  externalId: string;
  title: string;
  url: string;
  issueNumber?: number | null;
  publishedAt?: number | null;
  author?: string | null;
  externalRev?: string | null;
  etag?: string | null;
  meta?: Record<string, unknown>;
}

interface FeaturedSyncStateRow {
  provider: string;
  source_kind: string;
  status: string;
  last_run_at: number | null;
  last_success_at: number | null;
  last_error: string | null;
  consecutive_failures: number;
  next_run_at: number | null;
  last_detail_json: string;
  updated_at: number;
}

export async function getFeaturedSyncState(db: Db, provider: string): Promise<FeaturedSyncStateRow | null> {
  return db.prepare('SELECT * FROM featured_sync_state WHERE provider = ?').bind(provider).first<FeaturedSyncStateRow>();
}

async function saveSyncRunning(db: Db, provider: string, sourceKind: FeaturedKind, now: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO featured_sync_state (provider, source_kind, status, last_run_at, updated_at)
       VALUES (?, ?, 'running', ?, ?)
       ON CONFLICT(provider) DO UPDATE SET status = 'running', last_run_at = excluded.last_run_at, updated_at = excluded.updated_at`,
    )
    .bind(provider, sourceKind, now, now)
    .run();
}

async function saveSyncSuccess(db: Db, provider: string, sourceKind: FeaturedKind, now: number, nextRunAt: number, detail: Record<string, unknown>): Promise<void> {
  await db
    .prepare(
      `INSERT INTO featured_sync_state (provider, source_kind, status, last_run_at, last_success_at, last_error, consecutive_failures, next_run_at, last_detail_json, updated_at)
       VALUES (?, ?, 'succeeded', ?, ?, NULL, 0, ?, ?, ?)
       ON CONFLICT(provider) DO UPDATE SET
         status = 'succeeded', last_run_at = excluded.last_run_at, last_success_at = excluded.last_success_at,
         last_error = NULL, consecutive_failures = 0, next_run_at = excluded.next_run_at,
         last_detail_json = excluded.last_detail_json, updated_at = excluded.updated_at`,
    )
    .bind(provider, sourceKind, now, now, nextRunAt, JSON.stringify(detail), now)
    .run();
}

async function saveSyncFailure(
  db: Db,
  provider: string,
  sourceKind: FeaturedKind,
  now: number,
  errorCode: string,
  errorMessage: string,
  nextRunAt: number,
  detail: Record<string, unknown>,
): Promise<void> {
  const current = await getFeaturedSyncState(db, provider);
  const failures = Number(current?.consecutive_failures ?? 0) + 1;
  await db
    .prepare(
      `INSERT INTO featured_sync_state (provider, source_kind, status, last_run_at, last_error, consecutive_failures, next_run_at, last_detail_json, updated_at)
       VALUES (?, ?, 'failed', ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider) DO UPDATE SET
         status = 'failed', last_run_at = excluded.last_run_at, last_error = excluded.last_error,
         consecutive_failures = excluded.consecutive_failures, next_run_at = excluded.next_run_at,
         last_detail_json = excluded.last_detail_json, updated_at = excluded.updated_at`,
    )
    .bind(provider, sourceKind, now, `${errorCode}: ${errorMessage}`.slice(0, 1000), failures, nextRunAt, JSON.stringify({ ...detail, error_code: errorCode, error_message: errorMessage }), now)
    .run();
}

function describeError(error: unknown): { code: string; message: string; retryAfterMs: number | null } {
  if (error instanceof FeaturedParseError) return { code: error.code, message: error.message, retryAfterMs: null };
  if (error instanceof FeaturedUpstreamError) {
    return { code: error.status > 0 ? `upstream_http_${error.status}` : 'upstream_network', message: error.message, retryAfterMs: error.retryAfterMs };
  }
  return { code: 'sync_error', message: error instanceof Error ? error.message : String(error), retryAfterMs: null };
}

function retryDelayMs(provider: FeaturedProvider, failures: number, retryAfterMs: number | null): number {
  const base = provider === FEATURED_EXPLAINER_PROVIDER ? 30 * 60_000 : 15 * 60_000;
  const max = provider === FEATURED_EXPLAINER_PROVIDER ? EXPLAINER_INTERVAL_MS : 12 * 3_600_000;
  const backoff = Math.min(max, base * 2 ** Math.max(0, failures - 1));
  return Math.max(backoff, retryAfterMs ?? 0);
}

async function resolveExistingRepoId(db: Db, fullNameLower: string): Promise<string | null> {
  const row = await db.prepare('SELECT id FROM repositories WHERE full_name_lower = ?').bind(fullNameLower).first<{ id: string }>();
  return row?.id ?? null;
}

export async function upsertFeaturedCollection(
  db: Db,
  collection: FeaturedCollectionInput,
  entries: FeaturedSourceItem[],
  now: number,
): Promise<{ isNew: boolean; entriesNew: number; entriesSeen: number; reposResolved: number; reposPending: number }> {
  const existing = await db.prepare('SELECT id, external_rev, title, published_at, entries_count FROM featured_collections WHERE id = ?').bind(collection.id).first<Record<string, unknown>>();
  const isNew = !existing;

  const existingEntries = (await db.prepare('SELECT repo_full_name_lower FROM featured_entries WHERE collection_id = ?').bind(collection.id).all<{ repo_full_name_lower: string }>()).results;
  const existingEntrySet = new Set(existingEntries.map((row) => row.repo_full_name_lower));

  const uniqueEntries: FeaturedSourceItem[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const lower = entry.fullName.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    uniqueEntries.push({ ...entry, fullName: entry.fullName });
  }

  const statements = [];
  statements.push(
    db
      .prepare(
        `INSERT INTO featured_collections
           (id, provider, source_kind, source_name, external_id, title, url, issue_number, published_at, author, external_rev, etag, meta_json, entries_count, first_synced_at, last_synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           source_name = excluded.source_name, title = excluded.title, url = excluded.url,
           issue_number = excluded.issue_number, published_at = excluded.published_at, author = excluded.author,
           external_rev = COALESCE(excluded.external_rev, featured_collections.external_rev),
           etag = COALESCE(excluded.etag, featured_collections.etag),
           meta_json = excluded.meta_json, entries_count = excluded.entries_count,
           last_synced_at = excluded.last_synced_at`,
      )
      .bind(
        collection.id,
        collection.provider,
        collection.sourceKind,
        collection.sourceName,
        collection.externalId,
        collection.title,
        collection.url,
        collection.issueNumber ?? null,
        collection.publishedAt ?? null,
        collection.author ?? null,
        collection.externalRev ?? null,
        collection.etag ?? null,
        JSON.stringify(collection.meta ?? {}),
        uniqueEntries.length,
        now,
        now,
      ),
  );

  let entriesNew = 0;
  let reposResolved = 0;
  let reposPending = 0;
  const existingRepoIds = new Map<string, string | null>();
  for (let index = 0; index < uniqueEntries.length; index++) {
    const entry = uniqueEntries[index]!;
    const lower = entry.fullName.toLowerCase();
    let repoId: string | null;
    if (existingRepoIds.has(lower)) {
      repoId = existingRepoIds.get(lower) ?? null;
    } else {
      repoId = await resolveExistingRepoId(db, lower);
      existingRepoIds.set(lower, repoId);
    }
    if (repoId) reposResolved++;
    else reposPending++;
    if (!existingEntrySet.has(lower)) entriesNew++;
    statements.push(
      db
        .prepare(
          `INSERT INTO featured_entries
             (collection_id, repo_id, repo_full_name, repo_full_name_lower, source_kind, source_name, source_category, position, first_seen_at, last_seen_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(collection_id, repo_full_name_lower) DO UPDATE SET
             repo_id = COALESCE(featured_entries.repo_id, excluded.repo_id),
             repo_full_name = excluded.repo_full_name,
             source_kind = excluded.source_kind,
             source_name = excluded.source_name,
             source_category = excluded.source_category,
             position = excluded.position,
             last_seen_at = excluded.last_seen_at`,
        )
        .bind(
          collection.id,
          repoId,
          entry.fullName,
          lower,
          collection.sourceKind,
          collection.sourceName,
          entry.category ?? null,
          entry.position ?? index,
          now,
          now,
        ),
    );
  }
  if (existingEntrySet.size > 0) {
    const keep = [...seen];
    if (keep.length === 0) {
      statements.push(db.prepare('DELETE FROM featured_entries WHERE collection_id = ?').bind(collection.id));
    } else {
      const placeholders = keep.map(() => '?').join(',');
      statements.push(db.prepare(`DELETE FROM featured_entries WHERE collection_id = ? AND repo_full_name_lower NOT IN (${placeholders})`).bind(collection.id, ...keep));
    }
  }
  await db.batch(statements);
  return { isNew, entriesNew, entriesSeen: uniqueEntries.length, reposResolved, reposPending };
}

interface RunCounter {
  collections_seen: number;
  collections_new: number;
  collections_updated: number;
  entries_seen: number;
  entries_new: number;
  repos_resolved: number;
  repos_pending: number;
}

function emptyCounter(): RunCounter {
  return { collections_seen: 0, collections_new: 0, collections_updated: 0, entries_seen: 0, entries_new: 0, repos_resolved: 0, repos_pending: 0 };
}

async function startRun(db: Db, provider: FeaturedProvider, sourceKind: FeaturedKind, now: number): Promise<string> {
  const id = `fsr_${ulid(now)}`;
  await db
    .prepare("INSERT INTO featured_sync_runs (id, provider, source_kind, started_at, status) VALUES (?, ?, ?, ?, 'running')")
    .bind(id, provider, sourceKind, now)
    .run();
  return id;
}

async function finishRun(
  db: Db,
  runId: string,
  status: 'succeeded' | 'failed' | 'skipped',
  counter: RunCounter,
  httpRequests: number,
  now: number,
  startedAt: number,
  extra: { errorCode?: string; errorMessage?: string; detail?: Record<string, unknown> } = {},
): Promise<void> {
  await db
    .prepare(
      `UPDATE featured_sync_runs SET
         finished_at = ?, status = ?, collections_seen = ?, collections_new = ?, collections_updated = ?,
         entries_seen = ?, entries_new = ?, repos_resolved = ?, repos_pending = ?, http_requests = ?,
         error_code = ?, error_message = ?, duration_ms = ?, detail_json = ?
       WHERE id = ?`,
    )
    .bind(
      now,
      status,
      counter.collections_seen,
      counter.collections_new,
      counter.collections_updated,
      counter.entries_seen,
      counter.entries_new,
      counter.repos_resolved,
      counter.repos_pending,
      httpRequests,
      extra.errorCode ?? null,
      extra.errorMessage?.slice(0, 1000) ?? null,
      Math.max(0, now - startedAt),
      JSON.stringify(extra.detail ?? {}),
      runId,
    )
    .run();
}

function adapterFromOptions(options: FeaturedSyncOptions): HelloGitHubAdapter {
  if (options.adapter) return options.adapter;
  return new HelloGitHubAdapter({
    fetchImpl: options.fetchImpl,
    apiBase: options.apiBase,
    siteBase: options.siteBase,
    githubApiBase: options.githubApiBase,
    githubRawBase: options.githubRawBase,
    token: options.token,
    timeoutMs: options.timeoutMs,
  });
}

export async function syncFeaturedMonthly(db: Db, options: FeaturedSyncOptions = {}, now: number = Date.now()): Promise<FeaturedRunSummary> {
  const provider = FEATURED_MONTHLY_PROVIDER;
  const sourceKind: FeaturedKind = 'monthly';
  const startedAt = Date.now();
  const runId = await startRun(db, provider, sourceKind, now);
  await saveSyncRunning(db, provider, sourceKind, now);
  const adapter = adapterFromOptions(options);
  const counter = emptyCounter();
  const startedRequests = adapter.requestCount;
  const detail: Record<string, unknown> = {};
  try {
    const index = await adapter.fetchMonthlyIndex();
    const existingRows = (await db
      .prepare("SELECT id, external_id, external_rev, etag, meta_json FROM featured_collections WHERE provider = ? AND source_kind = 'monthly'")
      .bind(provider)
      .all<{ id: string; external_id: string; external_rev: string | null; etag: string | null; meta_json: string }>()).results;
    const existingByNum = new Map<number, { etag: string | null; lastmod: string | null }>();
    for (const row of existingRows) {
      const num = Number(row.external_id);
      if (!Number.isFinite(num)) continue;
      existingByNum.set(num, { etag: row.etag, lastmod: typeof parseJson<Record<string, unknown>>(row.meta_json, {}).lastmod === 'string' ? String(parseJson<Record<string, unknown>>(row.meta_json, {}).lastmod) : null });
    }
    const pending = index.volumes.filter((volume) => {
      const existing = existingByNum.get(volume.num);
      if (!existing) return true;
      return existing.lastmod !== volume.lastmod;
    });
    const maxVolumes = options.maxVolumesPerRun === undefined ? 25 : Math.max(1, options.maxVolumesPerRun);
    const batch = pending.slice(0, maxVolumes);
    detail.requested = pending.length;
    detail.processed = batch.length;
    for (const volume of batch) {
      const existing = existingByNum.get(volume.num);
      const parsed = await adapter.fetchMonthlyVolume(volume.num, { etag: existing?.etag ?? null });
      if ('notModified' in parsed) {
        const row = await db.prepare('SELECT meta_json FROM featured_collections WHERE provider = ? AND external_id = ?').bind(provider, String(volume.num)).first<{ meta_json: string }>();
        const meta = parseJson<Record<string, unknown>>(row?.meta_json ?? '{}', {});
        meta.lastmod = volume.lastmod;
        await db
          .prepare('UPDATE featured_collections SET meta_json = ?, last_synced_at = ? WHERE provider = ? AND external_id = ?')
          .bind(JSON.stringify(meta), now, provider, String(volume.num))
          .run();
        continue;
      }
      const entries: FeaturedSourceItem[] = parsed.items;
      const result = await upsertFeaturedCollection(
        db,
        {
          id: `hg:monthly:${parsed.issueNumber}`,
          provider,
          sourceKind: 'monthly',
          sourceName: FEATURED_SOURCE_NAMES.monthly,
          externalId: String(parsed.issueNumber),
          title: `HelloGitHub 第 ${parsed.issueNumber} 期`,
          url: `https://hellogithub.com/periodical/volume/${parsed.issueNumber}`,
          issueNumber: parsed.issueNumber,
          publishedAt: parsed.publishAt,
          author: null,
          externalRev: volume.lastmod ?? isoFromMs(parsed.publishAt),
          etag: parsed.etag,
          meta: { ...parsed.meta, lastmod: volume.lastmod },
        },
        entries,
        now,
      );
      counter.collections_seen++;
      if (result.isNew) counter.collections_new++;
      else counter.collections_updated++;
      counter.entries_seen += result.entriesSeen;
      counter.entries_new += result.entriesNew;
      counter.repos_resolved += result.reposResolved;
      counter.repos_pending += result.reposPending;
    }
    const remaining = Math.max(0, pending.length - batch.length);
    detail.remaining = remaining;
    const httpRequests = adapter.requestCount - startedRequests;
    const nextRunAt = now + (remaining > 0 ? 3_600_000 : MONTHLY_INTERVAL_MS);
    await finishRun(db, runId, 'succeeded', counter, httpRequests, now, startedAt, { detail });
    await saveSyncSuccess(db, provider, sourceKind, now, nextRunAt, detail);
    options.log?.(`featured monthly: processed=${batch.length} remaining=${remaining} entries=${counter.entries_seen}`);
    return { run_id: runId, provider, source_kind: sourceKind, status: 'succeeded', ...counter, http_requests: httpRequests, duration_ms: Math.max(0, now - startedAt), detail };
  } catch (error) {
    const info = describeError(error);
    const httpRequests = adapter.requestCount - startedRequests;
    const failure = Number((await getFeaturedSyncState(db, provider))?.consecutive_failures ?? 0) + 1;
    const nextRunAt = now + retryDelayMs(provider, failure, info.retryAfterMs);
    await finishRun(db, runId, 'failed', counter, httpRequests, now, startedAt, { errorCode: info.code, errorMessage: info.message, detail });
    await saveSyncFailure(db, provider, sourceKind, now, info.code, info.message, nextRunAt, detail);
    options.log?.(`featured monthly failed: ${info.code} ${info.message}`);
    return { run_id: runId, provider, source_kind: sourceKind, status: 'failed', ...counter, http_requests: httpRequests, error_code: info.code, error_message: info.message, duration_ms: Math.max(0, now - startedAt), detail };
  }
}

export async function syncFeaturedArticles(db: Db, options: FeaturedSyncOptions = {}, now: number = Date.now()): Promise<FeaturedRunSummary> {
  const provider = FEATURED_ARTICLES_PROVIDER;
  const sourceKind: FeaturedKind = 'weekly_hot';
  const startedAt = Date.now();
  const runId = await startRun(db, provider, sourceKind, now);
  await saveSyncRunning(db, provider, sourceKind, now);
  const adapter = adapterFromOptions(options);
  const counter = emptyCounter();
  const startedRequests = adapter.requestCount;
  const detail: Record<string, unknown> = { skipped_no_repos: 0, fetched_details: 0, skipped_unchanged: 0 };
  try {
    const index = await adapter.fetchArticleIndex();
    const existingRows = (await db
      .prepare("SELECT id, external_id, title, published_at FROM featured_collections WHERE provider = ?")
      .bind(provider)
      .all<{ id: string; external_id: string; title: string; published_at: number | null }>()).results;
    const existingByAid = new Map(existingRows.map((row) => [row.external_id, row]));
    const pending = index.filter((summary) => {
      const existing = existingByAid.get(summary.aid);
      return !(existing && existing.title === summary.title && (existing.published_at ?? null) === (summary.publishAt ?? null));
    });
    detail.skipped_unchanged = index.length - pending.length;
    const maxArticles = options.maxArticlesPerRun === undefined ? 8 : Math.max(1, options.maxArticlesPerRun);
    const batch = pending.slice(0, maxArticles);
    detail.requested = pending.length;
    detail.processed = batch.length;
    for (const summary of batch) {
      const article = await adapter.fetchArticleDetail(summary.aid);
      detail.fetched_details = Number(detail.fetched_details) + 1;
      const kind = classifyArticleKind(article.title, article.content);
      const repos = extractGitHubReposFromMarkdown(article.content);
      if (repos.length === 0) {
        detail.skipped_no_repos = Number(detail.skipped_no_repos) + 1;
        continue;
      }
      const entries: FeaturedSourceItem[] = repos.map((ref, index) => ({ fullName: ref.fullName, category: null, position: index }));
      const result = await upsertFeaturedCollection(
        db,
        {
          id: `hg:article:${article.aid}`,
          provider,
          sourceKind: kind,
          sourceName: FEATURED_SOURCE_NAMES[kind],
          externalId: article.aid,
          title: article.title,
          url: `https://hellogithub.com/article/${article.aid}`,
          issueNumber: null,
          publishedAt: summary.publishAt ?? article.publishAt,
          author: summary.author ?? article.author,
          externalRev: await sha256Hex(`${article.title}|${isoFromMs(summary.publishAt ?? article.publishAt) ?? ''}|${article.content.length}`),
          meta: { series: kind === 'weekly_hot' ? 'GitHub 热点速览' : 'HelloGitHub 文章', desc_len: article.desc.length },
        },
        entries,
        now,
      );
      counter.collections_seen++;
      if (result.isNew) counter.collections_new++;
      else counter.collections_updated++;
      counter.entries_seen += result.entriesSeen;
      counter.entries_new += result.entriesNew;
      counter.repos_resolved += result.reposResolved;
      counter.repos_pending += result.reposPending;
    }
    const remaining = Math.max(0, pending.length - batch.length);
    detail.remaining = remaining;
    const httpRequests = adapter.requestCount - startedRequests;
    await finishRun(db, runId, 'succeeded', counter, httpRequests, now, startedAt, { detail });
    await saveSyncSuccess(db, provider, sourceKind, now, now + (remaining > 0 ? 3_600_000 : ARTICLES_INTERVAL_MS), detail);
    options.log?.(`featured articles: seen=${index.length} new=${counter.collections_new} remaining=${remaining} skipped_no_repos=${detail.skipped_no_repos}`);
    return { run_id: runId, provider, source_kind: sourceKind, status: 'succeeded', ...counter, http_requests: httpRequests, duration_ms: Math.max(0, now - startedAt), detail };
  } catch (error) {
    const info = describeError(error);
    const httpRequests = adapter.requestCount - startedRequests;
    const failure = Number((await getFeaturedSyncState(db, provider))?.consecutive_failures ?? 0) + 1;
    const nextRunAt = now + retryDelayMs(provider, failure, info.retryAfterMs);
    await finishRun(db, runId, 'failed', counter, httpRequests, now, startedAt, { errorCode: info.code, errorMessage: info.message, detail });
    await saveSyncFailure(db, provider, sourceKind, now, info.code, info.message, nextRunAt, detail);
    options.log?.(`featured articles failed: ${info.code} ${info.message}`);
    return { run_id: runId, provider, source_kind: sourceKind, status: 'failed', ...counter, http_requests: httpRequests, error_code: info.code, error_message: info.message, duration_ms: Math.max(0, now - startedAt), detail };
  }
}

export async function syncFeaturedExplainerRepo(db: Db, options: FeaturedSyncOptions = {}, now: number = Date.now()): Promise<FeaturedRunSummary> {
  const provider = FEATURED_EXPLAINER_PROVIDER;
  const sourceKind: FeaturedKind = 'explainer';
  const startedAt = Date.now();
  const runId = await startRun(db, provider, sourceKind, now);
  await saveSyncRunning(db, provider, sourceKind, now);
  const adapter = adapterFromOptions(options);
  const counter = emptyCounter();
  const startedRequests = adapter.requestCount;
  const detail: Record<string, unknown> = { skipped_no_repos: 0, fetched_dirs: 0, skipped_unchanged: 0 };
  try {
    const tree = await adapter.fetchExplainerTree();
    const readme = await adapter.fetchExplainerReadme();
    const catalog = parseExplainerCatalog(readme);
    const dirs = await buildExplainerDirs(tree, catalog);
    const existingRows = (await db
      .prepare("SELECT id, external_id, external_rev, published_at FROM featured_collections WHERE provider = ?")
      .bind(provider)
      .all<{ id: string; external_id: string; external_rev: string | null; published_at: number | null }>()).results;
    const existingByDir = new Map(existingRows.map((row) => [row.external_id, row]));
    const pending = dirs.filter((dir) => existingByDir.get(dir.dir)?.external_rev !== dir.rev);
    const maxDirs = options.maxDirsPerRun === undefined ? 15 : Math.max(1, options.maxDirsPerRun);
    const batch = pending.slice(0, maxDirs);
    detail.requested = pending.length;
    detail.processed = batch.length;
    for (const dir of batch) {
      const parsed = await adapter.fetchExplainerDir(dir.dir, dir.files.map((file) => file.path), {
        catalogTitle: dir.catalogTitle,
        slug: dir.dir.split('/').pop() ?? null,
      });
      if (parsed.repos.length === 0) {
        detail.skipped_no_repos = Number(detail.skipped_no_repos) + 1;
        continue;
      }
      let publishedAt: number | null = null;
      try {
        publishedAt = await adapter.fetchExplainerPublishedAt(dir.dir);
      } catch {
        publishedAt = null;
      }
      const entries: FeaturedSourceItem[] = parsed.repos.map((ref, index) => ({ fullName: ref.fullName, category: null, position: index }));
      const result = await upsertFeaturedCollection(
        db,
        {
          id: `hg:explainer:${dir.dir}`,
          provider,
          sourceKind: 'explainer',
          sourceName: FEATURED_SOURCE_NAMES.explainer,
          externalId: dir.dir,
          title: parsed.title,
          url: `https://github.com/HelloGitHub-Team/Article/blob/master/${parsed.mainPath.split('/').map((segment) => encodeURIComponent(segment)).join('/')}`,
          issueNumber: null,
          publishedAt,
          author: null,
          externalRev: dir.rev,
          meta: { catalog_path: dir.catalogPath, files_count: dir.files.length, repo_count: parsed.repos.length },
        },
        entries,
        now,
      );
      counter.collections_seen++;
      if (result.isNew) counter.collections_new++;
      else counter.collections_updated++;
      counter.entries_seen += result.entriesSeen;
      counter.entries_new += result.entriesNew;
      counter.repos_resolved += result.reposResolved;
      counter.repos_pending += result.reposPending;
    }
    const remaining = Math.max(0, pending.length - batch.length);
    detail.remaining = remaining;
    const httpRequests = adapter.requestCount - startedRequests;
    const nextRunAt = now + (remaining > 0 ? 6 * 3_600_000 : EXPLAINER_INTERVAL_MS);
    await finishRun(db, runId, 'succeeded', counter, httpRequests, now, startedAt, { detail });
    await saveSyncSuccess(db, provider, sourceKind, now, nextRunAt, detail);
    options.log?.(`featured explainer: processed=${batch.length} remaining=${remaining} new=${counter.collections_new}`);
    return { run_id: runId, provider, source_kind: sourceKind, status: 'succeeded', ...counter, http_requests: httpRequests, duration_ms: Math.max(0, now - startedAt), detail };
  } catch (error) {
    const info = describeError(error);
    const httpRequests = adapter.requestCount - startedRequests;
    const failure = Number((await getFeaturedSyncState(db, provider))?.consecutive_failures ?? 0) + 1;
    const nextRunAt = now + retryDelayMs(provider, failure, info.retryAfterMs);
    await finishRun(db, runId, 'failed', counter, httpRequests, now, startedAt, { errorCode: info.code, errorMessage: info.message, detail });
    await saveSyncFailure(db, provider, sourceKind, now, info.code, info.message, nextRunAt, detail);
    options.log?.(`featured explainer failed: ${info.code} ${info.message}`);
    return { run_id: runId, provider, source_kind: sourceKind, status: 'failed', ...counter, http_requests: httpRequests, error_code: info.code, error_message: info.message, duration_ms: Math.max(0, now - startedAt), detail };
  }
}

export interface FeaturedDueRunResult {
  provider: FeaturedProvider;
  ran: boolean;
  run?: FeaturedRunSummary;
}

export async function runFeaturedProvider(
  db: Db,
  provider: FeaturedProvider,
  options: FeaturedSyncOptions = {},
  now: number = Date.now(),
): Promise<FeaturedRunSummary> {
  if (provider === FEATURED_MONTHLY_PROVIDER) return syncFeaturedMonthly(db, options, now);
  if (provider === FEATURED_ARTICLES_PROVIDER) return syncFeaturedArticles(db, options, now);
  return syncFeaturedExplainerRepo(db, options, now);
}

export async function runFeaturedDueSchedules(
  db: Db,
  options: FeaturedSyncOptions = {},
  now: number = Date.now(),
): Promise<FeaturedDueRunResult[]> {
  const providers: FeaturedProvider[] = [FEATURED_MONTHLY_PROVIDER, FEATURED_ARTICLES_PROVIDER, FEATURED_EXPLAINER_PROVIDER];
  const results: FeaturedDueRunResult[] = [];
  for (const provider of providers) {
    const state = await getFeaturedSyncState(db, provider);
    const due = options.ignoreSchedule === true || !state?.next_run_at || state.next_run_at <= now;
    if (!due) {
      results.push({ provider, ran: false });
      continue;
    }
    const run = await runFeaturedProvider(db, provider, options, now);
    results.push({ provider, ran: true, run });
  }
  return results;
}

// ---- Repository hydration (GitHub official data + rule content) ----

export interface FeaturedHydrateOptions {
  light?: boolean;
  log?: (message: string) => void;
}

export interface FeaturedHydrateResult {
  status: 'hydrated' | 'skipped';
  repo_id?: string;
  full_name: string;
  created?: boolean;
  content_id?: string | null;
  content_created?: boolean;
  readme_fetched?: boolean;
  hydrated_version?: number;
  releases_count?: number;
  images_count?: number;
  images_generated?: boolean;
  contributors_count?: number;
  reason?: string;
}

function startOfUtcDay(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

export async function hydrateFeaturedRepo(
  db: Db,
  deps: EngineDeps,
  input: { fullName: string },
  options: FeaturedHydrateOptions = {},
  now: number = Date.now(),
): Promise<FeaturedHydrateResult> {
  const cleaned = input.fullName.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  const parts = cleaned.split('/');
  const owner = parts[0] ?? '';
  const name = parts[1] ?? '';
  if (!owner || !name) return { status: 'skipped', full_name: cleaned, reason: 'invalid_full_name' };
  const requestedLower = `${owner}/${name}`.toLowerCase();

  let detail: GitHubRepo;
  try {
    detail = await deps.github.getRepo(owner, name);
  } catch (error) {
    if (error instanceof GitHubError) {
      if (error.rateLimited) throw error;
      if (error.status === 404 || error.status === 410) return { status: 'skipped', full_name: `${owner}/${name}`, reason: `github_${error.status}` };
      if (error.status === 403 || error.status === 451) return { status: 'skipped', full_name: `${owner}/${name}`, reason: `github_${error.status}` };
    }
    throw error;
  }

  const upserted = await upsertRepository(db, repoInputFromGitHub(detail, now), { source: 'hellogithub', now });
  const repoId = upserted.id;
  const canonicalLower = detail.full_name.toLowerCase();

  const poolRow = await db.prepare('SELECT repo_id FROM feed_pool WHERE repo_id = ?').bind(repoId).first();
  const current = await db.prepare('SELECT candidate_status, deleted_at FROM repositories WHERE id = ?').bind(repoId).first<{ candidate_status: string; deleted_at: number | null }>();
  if (!poolRow && !current?.deleted_at && current && !['recommended', 'qualified'].includes(current.candidate_status)) {
    // Featured-only repos must not enter the home recommendation pipeline.
    await db.prepare("UPDATE repositories SET candidate_status = 'featured', next_eval_at = NULL, updated_at = ? WHERE id = ?").bind(now, repoId).run();
  }

  const approved = await getLatestApprovedContent(db, repoId);
  let contentId: string | null = approved?.id ?? null;
  let contentCreated = false;
  let readmeFetched = false;
  let readmeMarkdown = '';
  let readmeLanguage: string | null = null;
  let readmePath: string | null = null;
  let nativeZhMarkdown: string | null = null;
  let nativeZhPath: string | null = null;
  const resolvedOwner = detail.owner?.login ?? owner;
  const resolvedName = detail.name ?? name;
  const defaultBranch = detail.default_branch ?? 'main';
  if (!options.light) {
    try {
      const docs = await loadReadmeDocuments(deps.github as unknown as Parameters<typeof loadReadmeDocuments>[0], resolvedOwner, resolvedName, defaultBranch);
      readmeMarkdown = docs.primary?.text ?? '';
      readmeLanguage = docs.primaryLanguage ?? null;
      readmePath = docs.primary?.path ?? null;
      nativeZhMarkdown = docs.nativeZh?.text ?? null;
      nativeZhPath = docs.nativeZh?.path ?? null;
      readmeFetched = readmeMarkdown.length > 0 || Boolean(nativeZhMarkdown);
    } catch (error) {
      if (error instanceof GitHubError && (error.rateLimited || error.status === 0 || error.status === 408 || error.status >= 500)) throw error;
      options.log?.(`featured hydrate readme failed for ${detail.full_name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const parsedReadme = parseReadmeSafe(readmeMarkdown, { owner: resolvedOwner, repo: resolvedName, branch: defaultBranch });
  if (readmeFetched) {
    await updateRepositoryReadme(
      db,
      repoId,
      {
        sha256: await sha256Hex(readmeMarkdown || nativeZhMarkdown || ''),
        excerpt: parsedReadme.excerpt,
        path: readmePath,
        bytes: parsedReadme.bytes,
        markdown: readmeMarkdown,
        language: readmeLanguage,
        nativeZhPath,
        nativeZhMarkdown,
        nativeZhSha256: nativeZhMarkdown ? await sha256Hex(nativeZhMarkdown) : null,
        markdownUpdatedAt: now,
      },
      now,
    );
  }
  if (!approved) {
    const topics = [...new Set((detail.topics ?? []).map((topic) => String(topic).toLowerCase()).filter(Boolean))];
    const extracted = extractProjectContent({
      repo: {
        full_name: detail.full_name,
        description: detail.description ?? null,
        homepage: detail.homepage ?? null,
        language: detail.language ?? null,
        topics,
        default_branch: defaultBranch,
      },
      readmeMarkdown,
      readmePath,
      readmeLanguage,
      nativeZhMarkdown,
      nativeZhPath,
      categoryHint: null,
    });
    const inserted = await insertProjectContent(
      db,
      {
        repoId,
        sourceFingerprint: `featured:${detail.id}:${(await sha256Hex(readmeMarkdown || detail.description || detail.full_name)).slice(0, 24)}`,
        status: 'draft',
        modelId: PROJECT_EXTRACTION_VERSION,
        promptVersion: PROJECT_EXTRACTION_VERSION,
        content: {
          title_zh: extracted.title,
          tagline_zh: extracted.tagline,
          summary_zh: extracted.summary,
          features: extracted.features,
          highlights: extracted.highlights,
          use_cases: extracted.useCases,
          audience: extracted.audience,
          tech_stack: extracted.techStack,
          category: extracted.category,
          category_slug: extracted.categorySlug,
          topics: extracted.topics,
          reason_zh: '',
          value_evidence: [],
          confidence: extracted.confidence,
        },
        generatedAt: now,
        generationMode: 'rules',
        extractionMeta: { ...extracted.meta, featured: true },
      },
      now,
    );
    await db
      .prepare("UPDATE project_contents SET status = 'approved', reviewed_at = ?, review_note = 'featured_rules_extracted', updated_at = ? WHERE id = ?")
      .bind(now, now, inserted.id)
      .run();
    await upsertRepositoryTopics(db, repoId, extracted.topics, 'rules', extracted.categorySlug, now);
    contentId = inserted.id;
    contentCreated = true;
  }

  await db
    .prepare('UPDATE featured_entries SET repo_id = ? WHERE repo_full_name_lower = ? OR repo_full_name_lower = ?')
    .bind(repoId, requestedLower, canonicalLower)
    .run();

  let releaseList: Awaited<ReturnType<typeof deps.github.getReleases>>;
  try {
    releaseList = await deps.github.getReleases(resolvedOwner, resolvedName);
  } catch (error) {
    if (error instanceof GitHubError && !error.rateLimited && (error.status === 403 || error.status === 404 || error.status === 204 || error.status === 410)) releaseList = [];
    else throw error;
  }
  const releasesResult = await replaceRepositoryReleases(db, repoId, releaseList, now);

  let contributors: Awaited<ReturnType<typeof deps.github.getContributors>>;
  try {
    contributors = await deps.github.getContributors(resolvedOwner, resolvedName);
  } catch (error) {
    if (error instanceof GitHubError && !error.rateLimited && (error.status === 403 || error.status === 404 || error.status === 204 || error.status === 410)) {
      contributors = { count: 0, top: [] };
    } else {
      throw error;
    }
  }
  await db
    .prepare('UPDATE repositories SET contributors_count = ?, top_contributors_json = ?, updated_at = ? WHERE id = ?')
    .bind(contributors.count, JSON.stringify(contributors.top), now, repoId)
    .run();

  const maxImages = Math.max(1, Number(deps.config?.maxImagesPerRepo ?? 5) || 5);
  const candidates: ImageCandidate[] = [...parsedReadme.images];
  const ogUrl = await deps.github.getRepoOgImage(resolvedOwner, resolvedName);
  if (ogUrl && !candidates.some((candidate) => candidate.url === ogUrl)) {
    let host = '';
    try {
      host = new URL(ogUrl).hostname;
    } catch {
      host = 'opengraph.githubassets.com';
    }
    candidates.push({ url: ogUrl, source_page: 'github_og', priority: 50, kind: 'banner', host });
  }
  candidates.sort((a, b) => a.priority - b.priority);
  const validate = deps.imageValidator ?? ((url: string) => deps.github.probeImage(url));
  const uniqueCandidates: ImageCandidate[] = [];
  const seenUrls = new Set<string>();
  for (const candidate of candidates) {
    if (seenUrls.has(candidate.url)) continue;
    seenUrls.add(candidate.url);
    uniqueCandidates.push(candidate);
    if (uniqueCandidates.length >= maxImages + 3) break;
  }
  const probeResults = await Promise.all(
    uniqueCandidates.map(async (candidate) => {
      try {
        const probe = await validate(candidate.url);
        return probe.ok ? candidate : null;
      } catch {
        return null;
      }
    }),
  );
  const validCandidates: ImageCandidate[] = probeResults.filter((candidate): candidate is ImageCandidate => candidate !== null).slice(0, maxImages);
  let imagesCount = 0;
  let imagesGenerated = false;
  const existingImages = await db
    .prepare("SELECT COUNT(*) AS n FROM project_images WHERE repo_id = ? AND status = 'valid' AND storage_mode != 'generated'")
    .bind(repoId)
    .first<{ n: number }>();
  if (validCandidates.length > 0 || Number(existingImages?.n ?? 0) === 0) {
    const imageResult = await replaceRepoImages(db, repoId, validCandidates, { licenseSpdx: detail.license?.spdx_id ?? null }, now);
    imagesCount = imageResult.count;
    imagesGenerated = imageResult.generated;
  } else {
    imagesCount = Number(existingImages?.n ?? 0);
  }

  return {
    status: 'hydrated',
    repo_id: repoId,
    full_name: detail.full_name,
    created: upserted.isNew,
    content_id: contentId,
    content_created: contentCreated,
    readme_fetched: readmeFetched,
    hydrated_version: 2,
    releases_count: releasesResult.count,
    images_count: imagesCount,
    images_generated: imagesGenerated,
    contributors_count: contributors.count,
  };
}

export interface ScheduleHydrationOptions {
  dailyBudget?: number;
  enqueueLimit?: number;
  log?: (message: string) => void;
}

export interface FeaturedHydrateControl {
  paused: boolean;
  paused_at: string | null;
  resumed_at: string | null;
  updated_at: string | null;
}

export async function getFeaturedHydrateControl(db: Db): Promise<FeaturedHydrateControl> {
  const row = await db
    .prepare('SELECT paused, paused_at, resumed_at, updated_at FROM featured_hydrate_state WHERE id = 1')
    .first<{ paused: number | null; paused_at: number | null; resumed_at: number | null; updated_at: number | null }>();
  return {
    paused: Number(row?.paused ?? 0) === 1,
    paused_at: isoFromMs(row?.paused_at ?? null),
    resumed_at: isoFromMs(row?.resumed_at ?? null),
    updated_at: isoFromMs(row?.updated_at ?? null),
  };
}

export async function isFeaturedHydrationPaused(db: Db): Promise<boolean> {
  const row = await db.prepare('SELECT paused FROM featured_hydrate_state WHERE id = 1').first<{ paused: number | null }>();
  return Number(row?.paused ?? 0) === 1;
}

export async function setFeaturedHydrationPaused(
  db: Db,
  paused: boolean,
  now: number = Date.now(),
): Promise<FeaturedHydrateControl> {
  await db
    .prepare(
      `INSERT INTO featured_hydrate_state (id, paused, paused_at, resumed_at, updated_at)
       VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         paused = excluded.paused,
         paused_at = CASE WHEN excluded.paused = 1 THEN excluded.paused_at ELSE featured_hydrate_state.paused_at END,
         resumed_at = CASE WHEN excluded.paused = 0 THEN excluded.resumed_at ELSE featured_hydrate_state.resumed_at END,
         updated_at = excluded.updated_at`,
    )
    .bind(paused ? 1 : 0, paused ? now : null, paused ? null : now, now)
    .run();
  return getFeaturedHydrateControl(db);
}

export async function scheduleFeaturedHydration(
  db: Db,
  now: number = Date.now(),
  options: ScheduleHydrationOptions = {},
): Promise<{ candidates: number; enqueued: number; budget: number; usedToday: number; paused: boolean }> {
  const control = await getFeaturedHydrateControl(db);
  const budget = Math.max(0, Math.trunc(options.dailyBudget ?? 150));
  const dayStart = startOfUtcDay(now);
  const usedRow = await db
    .prepare("SELECT COUNT(*) AS n FROM collection_tasks WHERE task_type = 'FEATURED_HYDRATE' AND created_at >= ?")
    .bind(dayStart)
    .first<{ n: number }>();
  const usedToday = Number(usedRow?.n ?? 0);
  if (control.paused) {
    options.log?.(`featured hydration paused: candidates=0 enqueued=0 used=${usedToday}/${budget}`);
    return { candidates: 0, enqueued: 0, budget, usedToday, paused: true };
  }
  if (budget === 0 || usedToday >= budget) return { candidates: 0, enqueued: 0, budget, usedToday, paused: false };
  const remaining = Math.min(budget - usedToday, Math.max(1, Math.trunc(options.enqueueLimit ?? budget)));
  const retryCutoff = now - DAY_MS;
  const pendingRows = (await db
    .prepare(
      `SELECT fe.repo_full_name_lower AS lower, MAX(fe.repo_full_name) AS name,
              MIN(CASE WHEN fe.source_kind IN ('weekly_hot', 'explainer') THEN 0 ELSE 1 END) AS kind_rank,
              MAX(COALESCE(fc.published_at, 0)) AS latest_at
       FROM featured_entries fe
       JOIN featured_collections fc ON fc.id = fe.collection_id
       WHERE fe.repo_id IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM collection_tasks ct
           WHERE ct.task_type = 'FEATURED_HYDRATE' AND ct.target_key = fe.repo_full_name_lower
             AND (
               ct.status IN ('pending', 'running', 'succeeded')
               OR (ct.status = 'dead' AND COALESCE(ct.finished_at, ct.created_at) >= ?)
             )
         )
       GROUP BY fe.repo_full_name_lower
       ORDER BY kind_rank ASC, latest_at DESC, MAX(COALESCE(fc.issue_number, 0)) DESC, fe.repo_full_name_lower ASC
       LIMIT ?`,
    )
    .bind(retryCutoff, remaining)
    .all<{ lower: string; name: string; kind_rank: number; latest_at: number }>()).results;
  const enrichRows = (await db
    .prepare(
      `SELECT fe.repo_full_name_lower AS lower, MAX(fe.repo_full_name) AS name,
              MIN(CASE WHEN fe.source_kind IN ('weekly_hot', 'explainer') THEN 0 ELSE 1 END) AS kind_rank,
              MAX(COALESCE(fc.published_at, 0)) AS latest_at
       FROM featured_entries fe
       JOIN featured_collections fc ON fc.id = fe.collection_id
       WHERE fe.repo_id IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM collection_tasks ct
           WHERE ct.task_type = 'FEATURED_HYDRATE' AND ct.target_key = fe.repo_full_name_lower
             AND (
               ct.status IN ('pending', 'running')
               OR (ct.status = 'succeeded' AND COALESCE(json_extract(ct.result_json, '$.hydrated_version'), 0) >= 2)
               OR (ct.status = 'dead' AND COALESCE(ct.finished_at, ct.created_at) >= ?)
             )
         )
       GROUP BY fe.repo_full_name_lower
       ORDER BY kind_rank ASC, latest_at DESC, MAX(COALESCE(fc.issue_number, 0)) DESC, fe.repo_full_name_lower ASC
       LIMIT ?`,
    )
    .bind(retryCutoff, remaining)
    .all<{ lower: string; name: string; kind_rank: number; latest_at: number }>()).results;
  const combined: { lower: string; name: string; kind_rank: number; latest_at: number; resolved: boolean }[] = [];
  const seen = new Set<string>();
  for (const row of [...pendingRows.map((row) => ({ ...row, resolved: false })), ...enrichRows.map((row) => ({ ...row, resolved: true }))]) {
    if (seen.has(row.lower)) continue;
    seen.add(row.lower);
    combined.push(row);
  }
  combined.sort((a, b) => a.kind_rank - b.kind_rank || b.latest_at - a.latest_at || a.lower.localeCompare(b.lower));
  const candidates = combined.slice(0, remaining);
  let enqueued = 0;
  const retrySlot = Math.floor(now / DAY_MS);
  for (const candidate of candidates) {
    const previous = await db
      .prepare("SELECT COUNT(*) AS n FROM collection_tasks WHERE task_type = 'FEATURED_HYDRATE' AND target_key = ?")
      .bind(candidate.lower)
      .first<{ n: number }>();
    const hasPrevious = Number(previous?.n ?? 0) > 0;
    let idempotencyKey: string;
    if (candidate.resolved) {
      const priorV2 = await db
        .prepare("SELECT COUNT(*) AS n FROM collection_tasks WHERE task_type = 'FEATURED_HYDRATE' AND target_key = ? AND idempotency_key LIKE ?")
        .bind(candidate.lower, `featured-hydrate:${candidate.lower}:v2%`)
        .first<{ n: number }>();
      idempotencyKey = Number(priorV2?.n ?? 0) > 0
        ? `featured-hydrate:${candidate.lower}:v2:retry:${retrySlot}`
        : `featured-hydrate:${candidate.lower}:v2`;
    } else {
      idempotencyKey = hasPrevious ? `featured-hydrate:${candidate.lower}:retry:${retrySlot}` : `featured-hydrate:${candidate.lower}`;
    }
    const result = await enqueueTask(
      db,
      {
        taskType: 'FEATURED_HYDRATE',
        targetType: 'featured_repo',
        targetKey: candidate.lower,
        payload: { full_name: candidate.name, repo_full_name_lower: candidate.lower },
        priority: 1,
        maxAttempts: 4,
        idempotencyKey,
      },
      now,
    );
    if (result.enqueued) enqueued++;
  }
  options.log?.(`featured hydration scheduled: candidates=${candidates.length} enqueued=${enqueued} used=${usedToday}/${budget}`);
  return { candidates: candidates.length, enqueued, budget, usedToday, paused: false };
}

// ---- Shared helper for API layer ----

export function featuredAttribution(): Record<string, unknown> {
  return {
    provider: 'hellogithub',
    name: 'HelloGitHub',
    url: 'https://hellogithub.com/',
    notice: '精选月刊仅索引 HelloGitHub 推荐的 GitHub 仓库及原文链接，项目元数据来自 GitHub 官方数据，不转载 HelloGitHub 的中文编辑简介、文章正文或图片；完整介绍请查看原文链接。',
  };
}

export async function featuredSyncOverview(db: Db): Promise<Record<string, unknown>> {
  const states = (await db
    .prepare('SELECT provider, source_kind, status, last_run_at, last_success_at, last_error, consecutive_failures, next_run_at, last_detail_json, updated_at FROM featured_sync_state ORDER BY provider')
    .all<FeaturedSyncStateRow>()).results;
  const providerMap: Record<string, unknown> = {};
  for (const state of states) {
    providerMap[state.provider] = {
      source_kind: state.source_kind,
      status: state.status,
      last_run_at: isoFromMs(state.last_run_at),
      last_success_at: isoFromMs(state.last_success_at),
      last_error: state.last_error,
      consecutive_failures: Number(state.consecutive_failures ?? 0),
      next_run_at: isoFromMs(state.next_run_at),
      detail: parseJson<Record<string, unknown>>(state.last_detail_json, {}),
    };
  }
  const runs = (await db
    .prepare('SELECT id, provider, source_kind, started_at, finished_at, status, collections_seen, collections_new, entries_seen, entries_new, repos_resolved, repos_pending, http_requests, error_code, error_message, duration_ms, detail_json FROM featured_sync_runs ORDER BY started_at DESC LIMIT 20')
    .all<Record<string, unknown>>()).results.map((run) => ({
      id: run.id,
      provider: run.provider,
      source_kind: run.source_kind,
      status: run.status,
      started_at: isoFromMs(Number(run.started_at)),
      finished_at: isoFromMs(run.finished_at === null ? null : Number(run.finished_at)),
      collections_seen: Number(run.collections_seen ?? 0),
      collections_new: Number(run.collections_new ?? 0),
      entries_seen: Number(run.entries_seen ?? 0),
      entries_new: Number(run.entries_new ?? 0),
      repos_resolved: Number(run.repos_resolved ?? 0),
      repos_pending: Number(run.repos_pending ?? 0),
      http_requests: Number(run.http_requests ?? 0),
      error_code: run.error_code,
      error_message: run.error_message,
      duration_ms: run.duration_ms === null ? null : Number(run.duration_ms),
      detail: parseJson<Record<string, unknown>>(String(run.detail_json ?? '{}'), {}),
    }));
  const pending = await db
    .prepare('SELECT COUNT(DISTINCT repo_full_name_lower) AS n FROM featured_entries WHERE repo_id IS NULL')
    .first<{ n: number }>();
  const resolved = await db
    .prepare('SELECT COUNT(DISTINCT repo_full_name_lower) AS n FROM featured_entries WHERE repo_id IS NOT NULL')
    .first<{ n: number }>();
  const totalRepos = await db
    .prepare('SELECT COUNT(DISTINCT repo_full_name_lower) AS n FROM featured_entries')
    .first<{ n: number }>();
  const taskRows = (await db
    .prepare("SELECT status, COUNT(*) AS n FROM collection_tasks WHERE task_type = 'FEATURED_HYDRATE' GROUP BY status")
    .all<{ status: string; n: number }>()).results;
  const hydrateTasks: Record<string, number> = {};
  for (const row of taskRows) hydrateTasks[row.status] = Number(row.n ?? 0);
  const failureRows = (await db
    .prepare("SELECT COALESCE(last_error, 'unknown') AS reason, COUNT(*) AS n FROM collection_tasks WHERE task_type = 'FEATURED_HYDRATE' AND status = 'dead' GROUP BY COALESCE(last_error, 'unknown') ORDER BY n DESC LIMIT 20")
    .all<{ reason: string; n: number }>()).results;
  const skippedRows = (await db
    .prepare("SELECT COALESCE(json_extract(result_json, '$.reason'), 'skipped') AS reason, COUNT(*) AS n FROM collection_tasks WHERE task_type = 'FEATURED_HYDRATE' AND status = 'succeeded' AND json_extract(result_json, '$.reason') IS NOT NULL GROUP BY COALESCE(json_extract(result_json, '$.reason'), 'skipped') ORDER BY n DESC LIMIT 20")
    .all<{ reason: string; n: number }>()).results;
  return {
    state_day: dayKeyUtc(),
    providers: providerMap,
    runs,
    total_repos: Number(totalRepos?.n ?? 0),
    resolved_repos: Number(resolved?.n ?? 0),
    pending_repos: Number(pending?.n ?? 0),
    hydrate_control: await getFeaturedHydrateControl(db),
    hydrate_tasks: hydrateTasks,
    hydrate_failures: Object.fromEntries(failureRows.map((row) => [row.reason, Number(row.n ?? 0)])),
    hydrate_skipped: Object.fromEntries(skippedRows.map((row) => [row.reason, Number(row.n ?? 0)])),
  };
}

