import type { Db } from './db.ts';
import type { AiProvider } from './ai.ts';
import { isModelAllowedForFeature } from './ai-policy.ts';
import { sha256Hex } from '../../domain/src/id.ts';

export const EMBEDDING_SOURCE_KIND = 'project_card_v1';

export interface SemanticSimilarityOptions {
  enabled: boolean;
  embedder?: AiProvider | null;
  reranker?: AiProvider | null;
  allowPaidModels?: boolean;
  candidateLimit?: number;
  limit?: number;
  rerankLimit?: number;
  rerankEnabled?: boolean;
}

export interface RankedSimilarRepos {
  repo_ids: string[];
  mode: 'embedding' | 'embedding_rerank';
  candidates_with_vectors: number;
  rerank_applied: boolean;
}

export interface RepoCardSource {
  repo_id: string;
  full_name: string;
  title_zh: string;
  tagline_zh: string;
  summary_zh: string;
  category_slug: string;
  topics: string[];
  description: string | null;
  language: string | null;
  readme_sha256: string | null;
  readme_excerpt: string | null;
}

export interface RepoEmbeddingRecord {
  repoId: string;
  modelId: string;
  dimensions: number;
  vector: number[];
  sourceSha256: string;
  cached: boolean;
}

function parseTopics(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function buildRepoEmbeddingSource(card: RepoCardSource, maxChars = 6000): string {
  const parts = [
    `项目：${card.full_name}`,
    `标题：${card.title_zh}`,
    `简介：${card.tagline_zh}`,
    `摘要：${card.summary_zh.slice(0, 1600)}`,
    `分类：${card.category_slug}`,
    `标签：${card.topics.slice(0, 20).join(', ')}`,
    `语言：${card.language ?? 'unknown'}`,
    `描述：${(card.description ?? '').slice(0, 600)}`,
    `README 摘要：${(card.readme_excerpt ?? '').slice(0, 700)}`,
  ];
  const text = parts.filter((part) => part.trim().length > 0).join('\n');
  return text.length > maxChars ? text.slice(0, maxChars) : text;
}

export async function embeddingSourceHash(card: RepoCardSource, modelId: string, text: string): Promise<string> {
  return sha256Hex(`${EMBEDDING_SOURCE_KIND}|${modelId}|${card.readme_sha256 ?? ''}|${text}`);
}

export function buildSimilarityQuery(card: Pick<RepoCardSource, 'full_name' | 'title_zh' | 'tagline_zh' | 'category_slug' | 'topics'>): string {
  return [card.title_zh, card.tagline_zh, card.category_slug, card.topics.slice(0, 12).join(' '), card.full_name]
    .filter((part) => part && part.trim().length > 0)
    .join('；')
    .slice(0, 1200);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA <= 0 || normB <= 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

async function loadRepoCardSource(db: Db, repoId: string): Promise<RepoCardSource | null> {
  const row = await db
    .prepare(
      `SELECT r.id AS repo_id, r.full_name, r.description, r.language, r.readme_sha256, r.readme_excerpt,
         c.title_zh, c.tagline_zh, c.summary_zh, c.category_slug, c.topics_json
       FROM repositories r
       JOIN project_contents c ON c.repo_id = r.id AND c.status = 'approved'
       WHERE r.id = ? AND r.deleted_at IS NULL
       ORDER BY c.content_version DESC LIMIT 1`,
    )
    .bind(repoId)
    .first<{
      repo_id: string;
      full_name: string;
      description: string | null;
      language: string | null;
      readme_sha256: string | null;
      readme_excerpt: string | null;
      title_zh: string;
      tagline_zh: string;
      summary_zh: string;
      category_slug: string;
      topics_json: string;
    }>();
  if (!row) return null;
  return {
    repo_id: row.repo_id,
    full_name: row.full_name,
    title_zh: row.title_zh,
    tagline_zh: row.tagline_zh,
    summary_zh: row.summary_zh,
    category_slug: row.category_slug,
    topics: parseTopics(row.topics_json),
    description: row.description,
    language: row.language,
    readme_sha256: row.readme_sha256,
    readme_excerpt: row.readme_excerpt,
  };
}

export async function getOrCreateRepoEmbedding(
  db: Db,
  repoId: string,
  provider: AiProvider,
  options: { now: number; maxInputChars?: number },
): Promise<RepoEmbeddingRecord> {
  if (typeof provider.embed !== 'function') throw new Error('embedding_provider_unavailable');
  const source = await loadRepoCardSource(db, repoId);
  if (!source) throw new Error('repo_source_missing');
  const maxChars = Math.max(200, Math.min(options.maxInputChars ?? 6000, 6000));
  const text = buildRepoEmbeddingSource(source, maxChars);
  const sourceSha = await embeddingSourceHash(source, provider.modelId, text);
  const existing = await db
    .prepare('SELECT dimensions, vector_json, source_sha256 FROM repo_embeddings WHERE repo_id = ? AND model_id = ? AND source_kind = ?')
    .bind(repoId, provider.modelId, EMBEDDING_SOURCE_KIND)
    .first<{ dimensions: number; vector_json: string; source_sha256: string }>();
  if (existing && existing.source_sha256 === sourceSha) {
    try {
      const vector = JSON.parse(existing.vector_json) as unknown;
      if (Array.isArray(vector) && vector.length === Number(existing.dimensions) && vector.every((value) => typeof value === 'number' && Number.isFinite(value))) {
        return {
          repoId,
          modelId: provider.modelId,
          dimensions: vector.length,
          vector: vector as number[],
          sourceSha256: sourceSha,
          cached: true,
        };
      }
    } catch {
      // Corrupted cache row: regenerate below.
    }
  }
  const embedded = await provider.embed({ input: text, taskType: 'search_document' });
  const vector = embedded.embeddings[0];
  if (!vector || vector.length === 0 || vector.some((value) => !Number.isFinite(value))) {
    throw new Error('embedding_invalid_vector');
  }
  await db
    .prepare(
      `INSERT INTO repo_embeddings (repo_id, model_id, source_kind, source_sha256, dimensions, vector_json, provider, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(repo_id, model_id, source_kind) DO UPDATE SET
         source_sha256 = excluded.source_sha256, dimensions = excluded.dimensions, vector_json = excluded.vector_json,
         provider = excluded.provider, updated_at = excluded.updated_at`,
    )
    .bind(repoId, provider.modelId, EMBEDDING_SOURCE_KIND, sourceSha, vector.length, JSON.stringify(vector), embedded.usage.provider, options.now, options.now)
    .run();
  return { repoId, modelId: provider.modelId, dimensions: vector.length, vector, sourceSha256: sourceSha, cached: false };
}

export async function rankSimilarRepoIds(
  db: Db,
  repoId: string,
  options: SemanticSimilarityOptions & { now: number },
): Promise<RankedSimilarRepos | null> {
  if (!options.enabled || !options.embedder || typeof options.embedder.embed !== 'function') return null;
  const allowPaid = Boolean(options.allowPaidModels);
  const embedCheck = isModelAllowedForFeature(options.embedder.id, options.embedder.modelId, 'embedding', allowPaid);
  if (!embedCheck.allowed) return null;
  const target = await loadRepoCardSource(db, repoId);
  if (!target) return null;
  const targetEmbedding = await getOrCreateRepoEmbedding(db, repoId, options.embedder, {
    now: options.now,
    maxInputChars: embedCheck.policy?.maxInputChars,
  });
  const candidateLimit = Math.max(10, Math.min(Math.trunc(options.candidateLimit ?? 300), 1000));
  const limit = Math.max(1, Math.min(Math.trunc(options.limit ?? 8), 20));
  const candidateRows = await db
    .prepare(
      `SELECT r.id AS repo_id, r.full_name, r.description, r.language, r.readme_sha256, r.readme_excerpt,
         c.title_zh, c.tagline_zh, c.summary_zh, c.category_slug, c.topics_json
       FROM feed_pool fp
       JOIN repositories r ON r.id = fp.repo_id AND r.deleted_at IS NULL
       JOIN project_contents c ON c.id = (
         SELECT c2.id FROM project_contents c2 WHERE c2.repo_id = fp.repo_id AND c2.status = 'approved'
         ORDER BY c2.content_version DESC LIMIT 1
       )
       WHERE fp.repo_id <> ?
       ORDER BY fp.quality_score DESC, fp.popularity_score DESC, fp.repo_id ASC LIMIT ?`,
    )
    .bind(repoId, candidateLimit)
    .all<{
      repo_id: string;
      full_name: string;
      description: string | null;
      language: string | null;
      readme_sha256: string | null;
      readme_excerpt: string | null;
      title_zh: string;
      tagline_zh: string;
      summary_zh: string;
      category_slug: string;
      topics_json: string;
    }>();
  if (candidateRows.results.length === 0) return null;
  const candidates: RepoCardSource[] = candidateRows.results.map((row) => ({
    repo_id: row.repo_id,
    full_name: row.full_name,
    description: row.description,
    language: row.language,
    readme_sha256: row.readme_sha256,
    readme_excerpt: row.readme_excerpt,
    title_zh: row.title_zh,
    tagline_zh: row.tagline_zh,
    summary_zh: row.summary_zh,
    category_slug: row.category_slug,
    topics: parseTopics(row.topics_json),
  }));
  const candidateMap = new Map(candidates.map((item) => [item.repo_id, item]));
  const hashEntries = await Promise.all(
    candidates.map(async (item) => {
      const text = buildRepoEmbeddingSource(item, Math.min(embedCheck.policy?.maxInputChars ?? 6000, 6000));
      const hash = await embeddingSourceHash(item, options.embedder!.modelId, text);
      return { repo_id: item.repo_id, hash, text };
    }),
  );
  const hashByRepo = new Map(hashEntries.map((entry) => [entry.repo_id, entry]));
  const vectorRows = await db
    .prepare(
      `SELECT e.repo_id, e.vector_json, e.dimensions, e.source_sha256
       FROM repo_embeddings e
       JOIN feed_pool fp ON fp.repo_id = e.repo_id
       JOIN repositories r ON r.id = fp.repo_id AND r.deleted_at IS NULL
       WHERE e.model_id = ? AND e.source_kind = ? AND e.dimensions = ? AND e.repo_id <> ?
       ORDER BY fp.quality_score DESC LIMIT ?`,
    )
    .bind(options.embedder.modelId, EMBEDDING_SOURCE_KIND, targetEmbedding.dimensions, repoId, candidateLimit)
    .all<{ repo_id: string; vector_json: string; dimensions: number; source_sha256: string }>();

  const scored: { repo_id: string; score: number; text: string }[] = [];
  for (const row of vectorRows.results) {
    const expected = hashByRepo.get(row.repo_id);
    if (!expected || expected.hash !== row.source_sha256) continue;
    let vector: number[];
    try {
      const parsed = JSON.parse(row.vector_json) as unknown;
      if (!Array.isArray(parsed) || parsed.length !== targetEmbedding.dimensions) continue;
      vector = parsed as number[];
    } catch {
      continue;
    }
    const score = cosineSimilarity(targetEmbedding.vector, vector);
    if (!Number.isFinite(score)) continue;
    scored.push({ repo_id: row.repo_id, score, text: expected.text });
  }
  if (scored.length === 0) return null;
  scored.sort((a, b) => b.score - a.score || a.repo_id.localeCompare(b.repo_id));
  const preRerankLimit = Math.max(limit, Math.min(Math.trunc(options.rerankLimit ?? 16), 30));
  let ordered = scored.slice(0, preRerankLimit);
  let rerankApplied = false;
  if (
    options.rerankEnabled &&
    options.reranker &&
    typeof options.reranker.rerank === 'function' &&
    ordered.length > 1 &&
    isModelAllowedForFeature(options.reranker.id, options.reranker.modelId, 'rerank', allowPaid).allowed
  ) {
    try {
      const query = buildSimilarityQuery(target);
      const reranked = await options.reranker.rerank({
        query,
        documents: ordered.map((item) => item.text),
        topN: Math.min(limit, ordered.length),
        returnDocuments: false,
      });
      const merged: typeof ordered = [];
      const seen = new Set<string>();
      for (const item of reranked.results) {
        const candidate = ordered[item.index];
        if (!candidate || seen.has(candidate.repo_id)) continue;
        merged.push(candidate);
        seen.add(candidate.repo_id);
      }
      for (const candidate of ordered) {
        if (seen.has(candidate.repo_id)) continue;
        merged.push(candidate);
      }
      ordered = merged;
      rerankApplied = true;
    } catch {
      // Rerank is optional; keep embedding order and never fail the recommendation request.
    }
  }
  const repoIds = ordered.slice(0, limit).map((item) => item.repo_id).filter((id) => candidateMap.has(id));
  if (repoIds.length === 0) return null;
  return {
    repo_ids: repoIds,
    mode: rerankApplied ? 'embedding_rerank' : 'embedding',
    candidates_with_vectors: scored.length,
    rerank_applied: rerankApplied,
  };
}

export async function backfillRepoEmbeddings(
  db: Db,
  provider: AiProvider,
  options: { now: number; limit?: number; maxInputChars?: number },
): Promise<{ processed: number; embedded: number; cached: number; skipped: number; failed: number; stopped_reason: string | null }> {
  if (typeof provider.embed !== 'function') throw new Error('embedding_provider_unavailable');
  const limit = Math.max(1, Math.min(Math.trunc(options.limit ?? 10), 50));
  const rows = await db
    .prepare(
      `SELECT fp.repo_id FROM feed_pool fp
       JOIN repositories r ON r.id = fp.repo_id AND r.deleted_at IS NULL
       ORDER BY fp.published_at DESC, fp.quality_score DESC, fp.repo_id ASC LIMIT ?`,
    )
    .bind(limit)
    .all<{ repo_id: string }>();
  let processed = 0;
  let embedded = 0;
  let cached = 0;
  let skipped = 0;
  let failed = 0;
  let stoppedReason: string | null = null;
  for (const row of rows.results) {
    processed++;
    try {
      const result = await getOrCreateRepoEmbedding(db, row.repo_id, provider, {
        now: options.now,
        maxInputChars: options.maxInputChars,
      });
      if (result.cached) cached++;
      else embedded++;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('daily') || message.includes('quota') || message.includes('limit') || message.includes('熔断') || message.includes('每日')) {
        stoppedReason = message.slice(0, 120);
        skipped++;
        break;
      }
      if (message.includes('repo_source_missing')) {
        skipped++;
        continue;
      }
      failed++;
    }
  }
  return { processed, embedded, cached, skipped, failed, stopped_reason: stoppedReason };
}
