import type { Db } from './db.ts';
import type { FeedCard } from '../../domain/src/types.ts';
import { CATEGORY_BY_SLUG } from '../../domain/src/config.ts';
import { decodeCursor, encodeCursor } from '../../domain/src/cursor.ts';
import { isoFromMs } from '../../domain/src/time.ts';
import { GENERATED_COVER_ASPECT, GENERATED_COVER_HEIGHT, GENERATED_COVER_WIDTH } from '../../engine-core/src/images.ts';
import { parseJson } from './storage.ts';
import { ApiError } from './errors.ts';
import { featuredAttribution, FEATURED_ARTICLES_PROVIDER, FEATURED_EXPLAINER_PROVIDER, FEATURED_MONTHLY_PROVIDER, FEATURED_SOURCE_NAMES } from './featured/sync.ts';
import type { FeaturedKind } from './featured/hellogithub.ts';

export interface FeaturedSourceRef {
  source_kind: FeaturedKind;
  source_name: string;
  title: string;
  url: string;
  issue_number: number | null;
  published_at: string | null;
  source_category: string | null;
}

export interface FeaturedEntryCard {
  card: FeedCard;
  source: FeaturedSourceRef & { collection_id: string };
  sources: FeaturedSourceRef[];
}

export interface FeaturedCollectionGroup {
  id: string;
  provider: string;
  source_kind: FeaturedKind;
  source_name: string;
  title: string;
  url: string;
  issue_number: number | null;
  published_at: string | null;
  author: string | null;
  entries_count: number;
  resolved_count: number;
  pending_count: number;
  items: FeaturedEntryCard[];
}

const KINDS: FeaturedKind[] = ['monthly', 'weekly_hot', 'explainer'];

function parseKind(raw: string | null | undefined): FeaturedKind | 'all' {
  if (!raw || raw === 'all') return 'all';
  if (KINDS.includes(raw as FeaturedKind)) return raw as FeaturedKind;
  throw new ApiError('INVALID_REQUEST', 'source 仅支持 all/monthly/weekly_hot/explainer', 400);
}

function featuredSourceName(kind: FeaturedKind): string {
  return FEATURED_SOURCE_NAMES[kind] ?? kind;
}

export async function listFeaturedMeta(db: Db): Promise<Record<string, unknown>> {
  const sources: Record<string, unknown>[] = [];
  for (const kind of KINDS) {
    const row = await db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM featured_collections WHERE source_kind = ?) AS collections_count,
           (SELECT COUNT(*) FROM featured_entries WHERE source_kind = ?) AS entries_count,
           (SELECT COUNT(*) FROM featured_entries WHERE source_kind = ? AND repo_id IS NOT NULL) AS resolved_entries,
           (SELECT COUNT(*) FROM featured_entries WHERE source_kind = ? AND repo_id IS NULL) AS pending_entries,
           (SELECT MAX(published_at) FROM featured_collections WHERE source_kind = ?) AS latest_published_at,
           (SELECT MAX(issue_number) FROM featured_collections WHERE source_kind = ?) AS latest_issue_number,
           (SELECT COUNT(DISTINCT repo_id) FROM featured_entries WHERE source_kind = ? AND repo_id IS NOT NULL) AS distinct_repos`,
      )
      .bind(kind, kind, kind, kind, kind, kind, kind)
      .first<Record<string, number | null>>();
    sources.push({
      kind,
      name: featuredSourceName(kind),
      collections_count: Number(row?.collections_count ?? 0),
      entries_count: Number(row?.entries_count ?? 0),
      resolved_entries: Number(row?.resolved_entries ?? 0),
      pending_entries: Number(row?.pending_entries ?? 0),
      distinct_repos: Number(row?.distinct_repos ?? 0),
      latest_published_at: isoFromMs(row?.latest_published_at === null || row?.latest_published_at === undefined ? null : Number(row.latest_published_at)),
      latest_issue_number: row?.latest_issue_number === null || row?.latest_issue_number === undefined ? null : Number(row.latest_issue_number),
    });
  }
  const states = (await db
    .prepare('SELECT provider, source_kind, status, last_run_at, last_success_at, last_error, consecutive_failures, next_run_at FROM featured_sync_state')
    .all<Record<string, unknown>>()).results;
  const providerSync: Record<string, unknown> = {};
  let latestSuccess: number | null = null;
  for (const row of states) {
    const provider = String(row.provider);
    providerSync[provider] = {
      source_kind: row.source_kind,
      status: row.status,
      last_run_at: isoFromMs(row.last_run_at === null ? null : Number(row.last_run_at)),
      last_success_at: isoFromMs(row.last_success_at === null ? null : Number(row.last_success_at)),
      last_error: row.last_error,
      consecutive_failures: Number(row.consecutive_failures ?? 0),
      next_run_at: isoFromMs(row.next_run_at === null ? null : Number(row.next_run_at)),
    };
    if (row.last_success_at !== null && row.last_success_at !== undefined) {
      const ms = Number(row.last_success_at);
      if (latestSuccess === null || ms > latestSuccess) latestSuccess = ms;
    }
  }
  const totals = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM featured_collections) AS collections_count,
         (SELECT COUNT(*) FROM featured_entries) AS entries_count,
         (SELECT COUNT(*) FROM featured_entries WHERE repo_id IS NOT NULL) AS resolved_entries,
         (SELECT COUNT(DISTINCT repo_id) FROM featured_entries WHERE repo_id IS NOT NULL) AS distinct_repos,
         (SELECT COUNT(DISTINCT repo_full_name_lower) FROM featured_entries WHERE repo_id IS NULL) AS pending_repos`,
    )
    .first<Record<string, number | null>>();
  return {
    attribution: featuredAttribution(),
    sources,
    total_collections: Number(totals?.collections_count ?? 0),
    total_entries: Number(totals?.entries_count ?? 0),
    total_resolved_entries: Number(totals?.resolved_entries ?? 0),
    distinct_repos: Number(totals?.distinct_repos ?? 0),
    pending_repos: Number(totals?.pending_repos ?? 0),
    latest_success_at: isoFromMs(latestSuccess),
    sync: providerSync,
  };
}

const COLLECTION_SUMMARY_SELECT = `
  fc.id, fc.provider, fc.source_kind, fc.source_name, fc.external_id, fc.title, fc.url, fc.issue_number, fc.published_at, fc.author, fc.entries_count,
  (SELECT COUNT(*) FROM featured_entries fe WHERE fe.collection_id = fc.id AND fe.repo_id IS NOT NULL) AS resolved_count,
  (SELECT COUNT(*) FROM featured_entries fe WHERE fe.collection_id = fc.id AND fe.repo_id IS NULL) AS pending_count
`;

interface CollectionSummaryRow {
  id: string;
  provider: string;
  source_kind: FeaturedKind;
  source_name: string;
  external_id: string;
  title: string;
  url: string;
  issue_number: number | null;
  published_at: number | null;
  author: string | null;
  entries_count: number;
  resolved_count: number;
  pending_count: number;
}

function mapCollectionSummary(row: CollectionSummaryRow): Record<string, unknown> {
  return {
    id: row.id,
    provider: row.provider,
    source_kind: row.source_kind,
    source_name: row.source_name,
    external_id: row.external_id,
    title: row.title,
    url: row.url,
    issue_number: row.issue_number === null ? null : Number(row.issue_number),
    published_at: isoFromMs(row.published_at),
    author: row.author,
    entries_count: Number(row.entries_count ?? 0),
    resolved_count: Number(row.resolved_count ?? 0),
    pending_count: Number(row.pending_count ?? 0),
  };
}

export async function listFeaturedCollections(
  db: Db,
  query: { kind?: string | null; limit?: number; cursor?: string | null },
): Promise<{ items: Record<string, unknown>[]; cursor: string | null; has_more: boolean }> {
  const kind = parseKind(query.kind);
  const limit = Math.max(1, Math.min(Number(query.limit ?? 50) || 50, 200));
  const signature = `featured_collections|${kind}`;
  const decoded = decodeCursor(query.cursor);
  if (query.cursor && !decoded) throw new ApiError('INVALID_REQUEST', 'cursor 无效', 400);
  if (decoded && decoded.k !== signature) throw new ApiError('INVALID_REQUEST', 'cursor 与当前筛选条件不匹配', 400);
  const offset = decoded?.o ?? 0;
  const where: string[] = [];
  const params: unknown[] = [];
  if (kind !== 'all') {
    where.push('fc.source_kind = ?');
    params.push(kind);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const order = kind === 'monthly'
    ? 'ORDER BY fc.issue_number DESC, fc.published_at DESC, fc.id ASC'
    : 'ORDER BY (fc.published_at IS NULL), fc.published_at DESC, fc.id ASC';
  const rows = await db
    .prepare(`SELECT ${COLLECTION_SUMMARY_SELECT} FROM featured_collections fc ${whereSql} ${order} LIMIT ? OFFSET ?`)
    .bind(...params, limit + 1, offset)
    .all<CollectionSummaryRow>();
  const hasMore = rows.results.length > limit;
  const items = rows.results.slice(0, limit).map(mapCollectionSummary);
  return {
    items,
    cursor: hasMore ? encodeCursor({ v: 1, o: offset + limit, k: signature }) : null,
    has_more: hasMore,
  };
}

interface EntryRow {
  entry_id: number;
  repo_id: string;
  repo_full_name: string;
  source_kind: FeaturedKind;
  source_name: string;
  source_category: string | null;
  position: number;
  full_name: string;
  description: string | null;
  language: string | null;
  stars: number;
  forks: number;
  license_spdx: string | null;
  repo_pushed_at: number | null;
  content_id: string | null;
  title_zh: string | null;
  tagline_zh: string | null;
  category_slug: string | null;
  category_name: string | null;
  topics_json: string | null;
  cover_image_id: string | null;
  source_url: string | null;
  storage_mode: string | null;
  cover_width: number | null;
  cover_height: number | null;
  cover_aspect: number | null;
  images_count: number;
  collection_title: string;
  collection_url: string;
  collection_issue_number: number | null;
  collection_published_at: number | null;
}

function mapFeaturedEntryCard(row: EntryRow, collection: CollectionSummaryRow, sources: FeaturedSourceRef[]): FeaturedEntryCard {
  const generated = !row.cover_image_id || row.storage_mode === 'generated' || !row.source_url;
  const cover = generated
    ? { image_id: row.cover_image_id ?? null, url: `/v1/covers/${row.repo_id}.svg`, width: GENERATED_COVER_WIDTH, height: GENERATED_COVER_HEIGHT, aspect_ratio: GENERATED_COVER_ASPECT, storage_mode: 'generated' }
    : { image_id: row.cover_image_id, url: row.source_url!, width: row.cover_width, height: row.cover_height, aspect_ratio: row.cover_aspect, storage_mode: row.storage_mode ?? 'external' };
  const categorySlug = row.category_slug ?? 'other';
  const card: FeedCard = {
    repo_id: row.repo_id,
    full_name: row.full_name,
    title_zh: row.title_zh || row.full_name.split('/')[1] || row.full_name,
    tagline_zh: row.tagline_zh || (row.description ?? '').slice(0, 120),
    category: row.category_name ?? CATEGORY_BY_SLUG[categorySlug]?.nameZh ?? categorySlug,
    category_slug: categorySlug,
    language: row.language ?? null,
    stars: Number(row.stars ?? 0),
    forks: Number(row.forks ?? 0),
    topics: parseJson<string[]>(row.topics_json ?? '[]', []),
    cover,
    images_count: Number(row.images_count ?? 0),
    license_spdx: row.license_spdx ?? null,
    repo_pushed_at: isoFromMs(row.repo_pushed_at),
    rank_reason: ['featured'],
  };
  return {
    card,
    source: {
      source_kind: row.source_kind,
      source_name: row.source_name,
      collection_id: collection.id,
      title: collection.title,
      url: collection.url,
      issue_number: collection.issue_number === null ? null : Number(collection.issue_number),
      published_at: isoFromMs(collection.published_at),
      source_category: row.source_category ?? null,
    },
    sources,
  };
}

const IN_QUERY_CHUNK_SIZE = 80;

async function loadSourcesForRepos(db: Db, repoIds: string[]): Promise<Map<string, FeaturedSourceRef[]>> {
  const map = new Map<string, FeaturedSourceRef[]>();
  if (repoIds.length === 0) return map;
  for (let start = 0; start < repoIds.length; start += IN_QUERY_CHUNK_SIZE) {
    const chunk = repoIds.slice(start, start + IN_QUERY_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = (await db
      .prepare(
        `SELECT fe.repo_id, fe.source_kind, fe.source_name, fe.source_category, fc.title, fc.url, fc.issue_number, fc.published_at
         FROM featured_entries fe JOIN featured_collections fc ON fc.id = fe.collection_id
         WHERE fe.repo_id IN (${placeholders})
         ORDER BY COALESCE(fc.published_at, 0) DESC, fe.id DESC`,
      )
      .bind(...chunk)
      .all<{
        repo_id: string;
        source_kind: FeaturedKind;
        source_name: string;
        source_category: string | null;
        title: string;
        url: string;
        issue_number: number | null;
        published_at: number | null;
      }>()).results;
    for (const row of rows) {
      if (!map.has(row.repo_id)) map.set(row.repo_id, []);
      const list = map.get(row.repo_id)!;
      const key = `${row.source_kind}|${row.url}`;
      if (list.some((item) => `${item.source_kind}|${item.url}` === key)) continue;
      if (list.length >= 8) continue;
      list.push({
        source_kind: row.source_kind,
        source_name: row.source_name,
        title: row.title,
        url: row.url,
        issue_number: row.issue_number === null ? null : Number(row.issue_number),
        published_at: isoFromMs(row.published_at),
        source_category: row.source_category,
      });
    }
  }
  return map;
}

export async function getFeaturedFeed(
  db: Db,
  query: { kind?: string | null; collection?: string | null; cursor?: string | null; limit?: number; itemsPerCollection?: number },
): Promise<{ collections: FeaturedCollectionGroup[]; attribution: Record<string, unknown>; cursor: string | null; has_more: boolean }> {
  const kind = parseKind(query.kind);
  const collectionId = query.collection?.trim() || null;
  const limit = Math.max(1, Math.min(Number(query.limit ?? 6) || 6, 20));
  const itemsPerCollection = Math.max(1, Math.min(Number(query.itemsPerCollection ?? 60) || 60, 80));
  const signature = `featured_feed|${kind}|${collectionId ?? ''}`;
  const decoded = decodeCursor(query.cursor);
  if (query.cursor && !decoded) throw new ApiError('INVALID_REQUEST', 'cursor 无效', 400);
  if (decoded && decoded.k !== signature) throw new ApiError('INVALID_REQUEST', 'cursor 与当前筛选条件不匹配', 400);
  const offset = decoded?.o ?? 0;

  const filters: string[] = [];
  const params: unknown[] = [];
  if (kind !== 'all') {
    filters.push('fc.source_kind = ?');
    params.push(kind);
  }
  if (collectionId) {
    filters.push('fc.id = ?');
    params.push(collectionId);
  } else {
    filters.push('EXISTS (SELECT 1 FROM featured_entries fe2 WHERE fe2.collection_id = fc.id)');
  }
  const whereSql = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : '';
  const order = kind === 'monthly' && !collectionId
    ? 'ORDER BY fc.issue_number DESC, fc.published_at DESC, fc.id ASC'
    : 'ORDER BY (fc.published_at IS NULL), fc.published_at DESC, fc.issue_number DESC, fc.id ASC';
  const collectionRows = (await db
    .prepare(`SELECT ${COLLECTION_SUMMARY_SELECT} FROM featured_collections fc ${whereSql} ${order} LIMIT ? OFFSET ?`)
    .bind(...params, limit + 1, offset)
    .all<CollectionSummaryRow>()).results;
  const hasMore = collectionRows.length > limit;
  const pageCollections = collectionRows.slice(0, limit);
  if (collectionId && pageCollections.length === 0) throw new ApiError('NOT_FOUND', '来源内容不存在', 404);

  const entriesByCollection = new Map<string, EntryRow[]>();
  const allRepoIds = new Set<string>();
  for (const collection of pageCollections) {
    const rows = (await db
      .prepare(
        `SELECT fe.id AS entry_id, fe.repo_id, fe.repo_full_name, fe.source_kind, fe.source_name, fe.source_category, fe.position,
                r.full_name, r.description, r.language, r.stars, r.forks, r.license_spdx, r.repo_pushed_at,
                pc.id AS content_id, pc.title_zh, pc.tagline_zh, pc.category_slug, pc.topics_json,
                c.name_zh AS category_name,
                pi.id AS cover_image_id, pi.source_url, pi.storage_mode, pi.width AS cover_width, pi.height AS cover_height, pi.aspect_ratio AS cover_aspect,
                (SELECT COUNT(*) FROM project_images p2 WHERE p2.repo_id = fe.repo_id AND p2.status = 'valid') AS images_count,
                fc.title AS collection_title, fc.url AS collection_url, fc.issue_number AS collection_issue_number, fc.published_at AS collection_published_at
         FROM featured_entries fe
         JOIN featured_collections fc ON fc.id = fe.collection_id
         JOIN repositories r ON r.id = fe.repo_id AND r.deleted_at IS NULL
         LEFT JOIN project_contents pc ON pc.id = (
           SELECT p3.id FROM project_contents p3 WHERE p3.repo_id = fe.repo_id AND p3.status = 'approved' ORDER BY p3.content_version DESC LIMIT 1
         )
         LEFT JOIN topics c ON c.slug = pc.category_slug
         LEFT JOIN project_images pi ON pi.id = (
           SELECT p4.id FROM project_images p4 WHERE p4.repo_id = fe.repo_id AND p4.status = 'valid' ORDER BY p4.is_cover DESC, p4.priority ASC LIMIT 1
         )
         WHERE fe.collection_id = ?
         ORDER BY fe.position ASC, fe.id ASC
         LIMIT ?`,
      )
      .bind(collection.id, itemsPerCollection)
      .all<EntryRow>()).results;
    entriesByCollection.set(collection.id, rows);
    for (const row of rows) allRepoIds.add(row.repo_id);
  }
  const sourcesByRepo = await loadSourcesForRepos(db, [...allRepoIds]);
  const collections: FeaturedCollectionGroup[] = pageCollections.map((collection) => {
    const rows = entriesByCollection.get(collection.id) ?? [];
    const items = rows.map((row) => mapFeaturedEntryCard(row, collection, sourcesByRepo.get(row.repo_id) ?? []));
    return {
      id: collection.id,
      provider: collection.provider,
      source_kind: collection.source_kind,
      source_name: collection.source_name,
      title: collection.title,
      url: collection.url,
      issue_number: collection.issue_number === null ? null : Number(collection.issue_number),
      published_at: isoFromMs(collection.published_at),
      author: collection.author,
      entries_count: Number(collection.entries_count ?? 0),
      resolved_count: Number(collection.resolved_count ?? 0),
      pending_count: Number(collection.pending_count ?? 0),
      items,
    };
  });
  return {
    collections,
    attribution: featuredAttribution(),
    cursor: hasMore ? encodeCursor({ v: 1, o: offset + limit, k: signature }) : null,
    has_more: hasMore,
  };
}

export async function getRepoFeaturedSources(db: Db, repoId: string): Promise<FeaturedSourceRef[]> {
  const rows = (await db
    .prepare(
      `SELECT fe.source_kind, fe.source_name, fe.source_category, fc.title, fc.url, fc.issue_number, fc.published_at
       FROM featured_entries fe JOIN featured_collections fc ON fc.id = fe.collection_id
       WHERE fe.repo_id = ?
       ORDER BY COALESCE(fc.published_at, 0) DESC, fe.id DESC`,
    )
    .bind(repoId)
    .all<{
      source_kind: FeaturedKind;
      source_name: string;
      source_category: string | null;
      title: string;
      url: string;
      issue_number: number | null;
      published_at: number | null;
    }>()).results;
  return rows.map((row) => ({
    source_kind: row.source_kind,
    source_name: row.source_name,
    title: row.title,
    url: row.url,
    issue_number: row.issue_number === null ? null : Number(row.issue_number),
    published_at: isoFromMs(row.published_at),
    source_category: row.source_category,
  }));
}

export const FEATURED_PROVIDER_LIST = [FEATURED_MONTHLY_PROVIDER, FEATURED_ARTICLES_PROVIDER, FEATURED_EXPLAINER_PROVIDER];
