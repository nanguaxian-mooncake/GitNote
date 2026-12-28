import type { Db } from './db.ts';
import type { FeedCard, GitHubRepo, SearchResultItem } from '../../domain/src/types.ts';
import { CATEGORY_BY_SLUG, PROMPT_VERSION, SCHEMA_VERSION } from '../../domain/src/config.ts';
import { GitHubError } from './github.ts';

const MAX_FEED_LIMIT = 50;
import { decodeCursor, encodeCursor } from '../../domain/src/cursor.ts';
import { randomToken, sha256Hex, ulid } from '../../domain/src/id.ts';
import { dayKeyUtc, isoFromMs, msFromIso, nowMs } from '../../domain/src/time.ts';
import { buildTemplateContent, inferCategorySlug } from '../../engine-core/src/content.ts';
import { GENERATED_COVER_ASPECT, GENERATED_COVER_HEIGHT, GENERATED_COVER_WIDTH } from '../../engine-core/src/images.ts';
import { prepareSearchQuery } from '../../engine-core/src/search.ts';
import type { ContentRow, QualityRow, RepoInput, RepoRow } from './storage.ts';
import { approveContent, getScoringConfig, insertProjectContent, parseJson, upsertRepository } from './storage.ts';
import type { AiProvider } from './ai.ts';
import type { ReadmeDocumentClient } from './readme-documents.ts';
import type { SemanticSimilarityOptions } from './similarity-service.ts';
import { rankSimilarRepoIds } from './similarity-service.ts';
import {
  README_TRANSLATION_STRATEGY_VERSION,
  fallbackReadmeLanguage,
  getOrTranslateReadme,
  hydrateRepositoryReadme,
} from './readme-service.ts';

export class ApiError extends Error {
  code: string;
  status: number;
  retryAfter?: number;
  details?: Record<string, unknown>;
  constructor(code: string, message: string, status: number, options: { retryAfter?: number; details?: Record<string, unknown> } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.retryAfter = options.retryAfter;
    this.details = options.details;
  }
}

export const AUTH_SESSION_DAYS = 30;

export interface UserRow {
  id: string;
  auth_provider: string;
  provider_subject: string;
  display_name: string | null;
  avatar_url: string | null;
  created_at: number;
  last_seen_at: number;
  deletion_requested_at: number | null;
  deleted_at: number | null;
}

export interface AuthContext {
  user: UserRow;
  sessionId: string;
  expiresAt: number;
}

export async function anonymousAuth(
  db: Db,
  body: { device_id?: unknown; app_version?: unknown; device_model?: unknown },
  now: number = nowMs(),
): Promise<{ user_id: string; token: string; expires_at: string; is_new: boolean }> {
  const deviceId = typeof body.device_id === 'string' ? body.device_id.trim() : '';
  if (deviceId.length < 8 || deviceId.length > 128) {
    throw new ApiError('INVALID_REQUEST', 'device_id 必须是 8~128 位字符串', 400);
  }
  const appVersion = typeof body.app_version === 'string' ? body.app_version.slice(0, 32) : null;
  const deviceModel = typeof body.device_model === 'string' ? body.device_model.slice(0, 64) : null;
  const subject = await sha256Hex(`gitnote-device:${deviceId}`);
  let user = await db
    .prepare("SELECT * FROM users WHERE auth_provider = 'anonymous' AND provider_subject = ?")
    .bind(subject)
    .first<UserRow>();
  let isNew = false;
  if (!user) {
    const userId = ulid(now);
    await db.batch([
      db.prepare("INSERT INTO users (id, auth_provider, provider_subject, display_name, created_at, last_seen_at) VALUES (?, 'anonymous', ?, '访客', ?, ?)").bind(userId, subject, now, now),
      db
        .prepare(
          `INSERT INTO user_preferences (user_id, weights_json, onboarding_topics_json, theme, glass_enabled, personalized, analytics_enabled, updated_at)
           VALUES (?, ?, '[]', 'system', 1, 1, 0, ?)`,
        )
        .bind(userId, JSON.stringify({ interest: 0.5, popularity: 0.3, discovery: 0.2 }), now),
      db
        .prepare("INSERT INTO bookmark_collections (id, user_id, name, icon, sort_order, is_default, created_at, updated_at) VALUES (?, ?, '默认收藏', 'bookmark', 0, 1, ?, ?)")
        .bind(ulid(now), userId, now, now),
    ]);
    user = (await db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first<UserRow>())!;
    isNew = true;
  } else {
    await db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').bind(now, user.id).run();
  }
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const expiresAt = now + AUTH_SESSION_DAYS * 86_400_000;
  await db
    .prepare('INSERT INTO auth_sessions (id, user_id, token_hash, device_name, app_version, created_at, last_used_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(ulid(now), user.id, tokenHash, deviceModel, appVersion, now, now, expiresAt)
    .run();
  return { user_id: user.id, token, expires_at: isoFromMs(expiresAt)!, is_new: isNew };
}

export async function authenticate(db: Db, authorization: string | null, now: number = nowMs()): Promise<AuthContext | null> {
  if (!authorization) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  if (!match) return null;
  const token = match[1]!.trim();
  if (token.length < 20) return null;
  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT s.id AS session_id, s.expires_at, s.last_used_at, u.id, u.auth_provider, u.provider_subject, u.display_name, u.avatar_url, u.created_at, u.last_seen_at, u.deletion_requested_at, u.deleted_at
       FROM auth_sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.deleted_at IS NULL`,
    )
    .bind(tokenHash, now)
    .first<UserRow & { session_id: string; expires_at: number; last_used_at: number }>();
  if (!row) return null;
  if (now - row.last_used_at > 300_000) {
    await db.prepare('UPDATE auth_sessions SET last_used_at = ? WHERE id = ?').bind(now, row.session_id).run();
  }
  const { session_id, expires_at, last_used_at, ...user } = row;
  void last_used_at;
  return { user: user as UserRow, sessionId: session_id, expiresAt: expires_at };
}

export async function deleteAccount(db: Db, auth: AuthContext, now: number = nowMs()): Promise<void> {
  await db.batch([
    db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').bind(now, auth.user.id),
    db.prepare('DELETE FROM user_ai_keys WHERE user_id = ?').bind(auth.user.id),
    db.prepare('DELETE FROM user_ai_usage_daily WHERE user_id = ?').bind(auth.user.id),
    db.prepare('UPDATE ai_call_logs SET user_id = NULL WHERE user_id = ?').bind(auth.user.id),
    db.prepare('DELETE FROM users WHERE id = ?').bind(auth.user.id),
  ]);
}

export async function getMe(db: Db, userId: string): Promise<Record<string, unknown>> {
  const first = async <T>(sql: string): Promise<T | null> => db.prepare(sql).bind(userId).first<T>();
  const user = await first<UserRow>('SELECT * FROM users WHERE id = ?');
  if (!user) throw new ApiError('UNAUTHENTICATED', '登录状态已失效', 401);
  const bookmarks = await first<{ n: number }>('SELECT COUNT(DISTINCT repo_id) AS n FROM user_bookmarks WHERE user_id = ?');
  const likes = await first<{ n: number }>('SELECT COUNT(*) AS n FROM user_likes WHERE user_id = ?');
  const follows = await first<{ n: number }>('SELECT COUNT(*) AS n FROM user_follows WHERE user_id = ?');
  const interests = await first<{ n: number }>('SELECT COUNT(*) AS n FROM user_interests WHERE user_id = ? AND removed = 0');
  return {
    user_id: user.id,
    display_name: user.display_name,
    auth_provider: user.auth_provider,
    created_at: isoFromMs(user.created_at),
    stats: { bookmarks: bookmarks?.n ?? 0, liked: likes?.n ?? 0, follows: follows?.n ?? 0, interests: interests?.n ?? 0 },
  };
}

export async function patchMe(db: Db, userId: string, body: { display_name?: unknown }, now: number = nowMs()): Promise<Record<string, unknown>> {
  if (body.display_name !== undefined) {
    if (typeof body.display_name !== 'string' || body.display_name.trim().length === 0 || body.display_name.trim().length > 24) {
      throw new ApiError('INVALID_REQUEST', 'display_name 长度需为 1~24 个字符', 400);
    }
    await db.prepare('UPDATE users SET display_name = ? WHERE id = ?').bind(body.display_name.trim(), userId).run();
  }
  return getMe(db, userId);
}

export interface PreferencesRow {
  user_id: string;
  weights_json: string;
  onboarding_topics_json: string;
  theme: string;
  glass_enabled: number;
  personalized: number;
  analytics_enabled: number;
  updated_at: number;
}

function mapPreferences(row: PreferencesRow): Record<string, unknown> {
  return {
    weights: parseJson(row.weights_json, { interest: 0.5, popularity: 0.3, discovery: 0.2 }),
    onboarding_topics: parseJson(row.onboarding_topics_json, []),
    theme: row.theme,
    glass_enabled: Boolean(row.glass_enabled),
    personalized: Boolean(row.personalized),
    analytics_enabled: Boolean(row.analytics_enabled),
    updated_at: isoFromMs(row.updated_at),
  };
}

export async function getPreferences(db: Db, userId: string): Promise<Record<string, unknown>> {
  const row = await db.prepare('SELECT * FROM user_preferences WHERE user_id = ?').bind(userId).first<PreferencesRow>();
  if (!row) throw new ApiError('NOT_FOUND', '偏好设置不存在', 404);
  return mapPreferences(row);
}

export async function updatePreferences(db: Db, userId: string, body: Record<string, unknown>, now: number = nowMs()): Promise<Record<string, unknown>> {
  const row = await db.prepare('SELECT * FROM user_preferences WHERE user_id = ?').bind(userId).first<PreferencesRow>();
  if (!row) throw new ApiError('NOT_FOUND', '偏好设置不存在', 404);
  let weights = parseJson(row.weights_json, { interest: 0.5, popularity: 0.3, discovery: 0.2 }) as Record<string, number>;
  if (body.weights !== undefined) {
    if (!body.weights || typeof body.weights !== 'object') throw new ApiError('INVALID_REQUEST', 'weights 格式错误', 400);
    const raw = body.weights as Record<string, unknown>;
    const next: Record<string, number> = { ...weights };
    for (const key of ['interest', 'popularity', 'discovery']) {
      if (raw[key] !== undefined) {
        const value = Number(raw[key]);
        if (!Number.isFinite(value) || value < 0 || value > 1) throw new ApiError('INVALID_REQUEST', 'weights 取值需在 0~1 之间', 400);
        next[key] = value;
      }
    }
    weights = next;
  }
  let onboardingTopics = parseJson<string[]>(row.onboarding_topics_json, []);
  const previousTopics = onboardingTopics;
  if (body.onboarding_topics !== undefined) {
    if (!Array.isArray(body.onboarding_topics) || body.onboarding_topics.length > 30 || body.onboarding_topics.some((item) => typeof item !== 'string' || item.length > 48)) {
      throw new ApiError('INVALID_REQUEST', 'onboarding_topics 格式错误', 400);
    }
    onboardingTopics = [...new Set((body.onboarding_topics as string[]).map((item) => item.trim()).filter(Boolean))];
  }
  const theme = body.theme === undefined ? row.theme : body.theme;
  if (theme !== 'system' && theme !== 'light' && theme !== 'dark') throw new ApiError('INVALID_REQUEST', 'theme 仅支持 system/light/dark', 400);
  const bool = (value: unknown, fallback: number): number => {
    if (value === undefined) return fallback;
    if (typeof value !== 'boolean') throw new ApiError('INVALID_REQUEST', '开关字段必须为布尔值', 400);
    return value ? 1 : 0;
  };
  await db
    .prepare('UPDATE user_preferences SET weights_json=?, onboarding_topics_json=?, theme=?, glass_enabled=?, personalized=?, analytics_enabled=?, updated_at=? WHERE user_id=?')
    .bind(
      JSON.stringify(weights), JSON.stringify(onboardingTopics), theme, bool(body.glass_enabled, row.glass_enabled), bool(body.personalized, row.personalized),
      bool(body.analytics_enabled, row.analytics_enabled), now, userId,
    )
    .run();
  const topicsChanged = onboardingTopics.length !== previousTopics.length || onboardingTopics.some((topic, index) => topic !== previousTopics[index]);
  if (topicsChanged) {
    const selected = new Set(onboardingTopics);
    const statements = onboardingTopics.map((topic) =>
      db
        .prepare(
          `INSERT INTO user_interests (user_id, topic_key, score, explicit, evidence_json, ai_adjust, removed, updated_at)
           VALUES (?, ?, 0.9, 1, '{"source":"onboarding"}', 0, 0, ?)
           ON CONFLICT(user_id, topic_key) DO UPDATE SET explicit = 1, removed = 0, score = MAX(score, 0.9), updated_at = excluded.updated_at`,
        )
        .bind(userId, topic, now),
    );
    for (const topic of previousTopics) {
      if (selected.has(topic)) continue;
      statements.push(
        db.prepare('UPDATE user_interests SET explicit = 0, removed = 1, updated_at = ? WHERE user_id = ? AND topic_key = ? AND explicit = 1').bind(now, userId, topic),
      );
    }
    if (statements.length > 0) await db.batch(statements);
  }
  return getPreferences(db, userId);
}

export async function listCategories(db: Db): Promise<Record<string, unknown>[]> {
  const rows = await db
    .prepare(
      `SELECT t.slug, t.name_zh, t.sort_order, COUNT(fp.repo_id) AS repo_count
       FROM topics t LEFT JOIN feed_pool fp ON fp.category_slug = t.slug
       WHERE t.kind = 'category' AND t.enabled = 1
       GROUP BY t.id ORDER BY t.sort_order ASC, t.slug ASC`,
    )
    .all<{ slug: string; name_zh: string; sort_order: number; repo_count: number }>();
  return rows.results.map((row) => ({
    slug: row.slug,
    name_zh: row.name_zh,
    color: CATEGORY_BY_SLUG[row.slug]?.color ?? '#868E96',
    sort_order: row.sort_order,
    repo_count: Number(row.repo_count ?? 0),
  }));
}

export async function listTopics(db: Db, options: { category?: string | null; q?: string | null; limit?: number }): Promise<Record<string, unknown>[]> {
  const limit = Math.max(1, Math.min(options.limit ?? 50, 100));
  const params: unknown[] = [];
  let where = 'WHERE t.enabled = 1';
  if (options.category) {
    where += ' AND (t.slug = ? OR t.category_id = (SELECT id FROM topics WHERE slug = ?))';
    params.push(options.category, options.category);
  }
  if (options.q) {
    where += " AND (t.slug LIKE ? ESCAPE '\\' OR t.name_zh LIKE ? ESCAPE '\\')";
    const q = options.q.replace(/[\\%_]/g, (ch) => `\\${ch}`);
    params.push(`%${q}%`, `%${q}%`);
  }
  const rows = await db
    .prepare(`SELECT t.id, t.slug, t.name_zh, t.kind, t.category_id, (SELECT COUNT(*) FROM repository_topics rt WHERE rt.topic_id = t.id) AS repo_count FROM topics t ${where} ORDER BY t.sort_order ASC, repo_count DESC, t.slug ASC LIMIT ?`)
    .bind(...params, limit)
    .all<{ id: number; slug: string; name_zh: string; kind: string; category_id: number | null; repo_count: number }>();
  return rows.results.map((row) => ({ slug: row.slug, name_zh: row.name_zh, kind: row.kind, category_id: row.category_id, repo_count: Number(row.repo_count ?? 0) }));
}

// ---- Feed & cards ----

export interface CardRow {
  repo_id: string;
  full_name: string;
  title_zh: string;
  tagline_zh: string;
  category_slug: string;
  category_name: string | null;
  stars: number;
  forks: number;
  topics_json: string;
  license_spdx: string | null;
  repo_pushed_at: number | null;
  cover_image_id: string | null;
  source_url: string | null;
  storage_mode: string | null;
  cover_width: number | null;
  cover_height: number | null;
  cover_aspect: number | null;
  images_count: number;
  quality_score: number;
  popularity_score: number;
  published_at: number | null;
  lifecycle: string;
}

const CARD_SELECT = `
  fp.repo_id, r.full_name, fp.title_zh, fp.tagline_zh, fp.category_slug, c.name_zh AS category_name,
  fp.stars, r.forks, fp.topics_json, r.license_spdx, r.repo_pushed_at,
  pi.id AS cover_image_id, pi.source_url, pi.storage_mode, pi.width AS cover_width, pi.height AS cover_height, pi.aspect_ratio AS cover_aspect,
  (SELECT COUNT(*) FROM project_images p2 WHERE p2.repo_id = fp.repo_id AND p2.status = 'valid') AS images_count,
  fp.quality_score, fp.popularity_score, fp.published_at, fp.lifecycle
`;

const CARD_FROM = `
  FROM feed_pool fp
  JOIN repositories r ON r.id = fp.repo_id AND r.deleted_at IS NULL
  LEFT JOIN topics c ON c.slug = fp.category_slug
  LEFT JOIN project_images pi ON pi.id = fp.cover_image_id
`;

export function mapCard(row: CardRow, now: number = nowMs()): FeedCard {
  const generated = !row.cover_image_id || row.storage_mode === 'generated' || !row.source_url;
  const cover = generated
    ? { image_id: row.cover_image_id ?? null, url: `/v1/covers/${row.repo_id}.svg`, width: GENERATED_COVER_WIDTH, height: GENERATED_COVER_HEIGHT, aspect_ratio: GENERATED_COVER_ASPECT, storage_mode: 'generated' }
    : { image_id: row.cover_image_id, url: row.source_url!, width: row.cover_width, height: row.cover_height, aspect_ratio: row.cover_aspect, storage_mode: row.storage_mode ?? 'external' };
  const category = CATEGORY_BY_SLUG[row.category_slug];
  const reasons: string[] = [];
  if (row.quality_score >= 75) reasons.push('quality_high');
  if (row.popularity_score >= 60) reasons.push('popular');
  if (row.published_at && now - row.published_at <= 7 * 86_400_000) reasons.push('fresh');
  if (row.lifecycle === 'emerging') reasons.push('emerging');
  if (reasons.length === 0) reasons.push('quality');
  return {
    repo_id: row.repo_id,
    full_name: row.full_name,
    title_zh: row.title_zh,
    tagline_zh: row.tagline_zh,
    category: row.category_name ?? category?.nameZh ?? row.category_slug,
    category_slug: row.category_slug,
    language: null,
    stars: Number(row.stars ?? 0),
    forks: Number(row.forks ?? 0),
    topics: parseJson<string[]>(row.topics_json, []),
    cover,
    images_count: Number(row.images_count ?? 0),
    license_spdx: row.license_spdx,
    repo_pushed_at: isoFromMs(row.repo_pushed_at),
    rank_reason: reasons,
  };
}

function cardRowWithLanguage(row: CardRow & { language?: string | null }, now: number): FeedCard {
  const card = mapCard(row, now);
  card.language = row.language ?? null;
  return card;
}

export interface FeedQuery {
  channel?: 'recommend' | 'hot' | 'new' | string | null;
  category?: string | null;
  language?: string | null;
  cursor?: string | null;
  limit?: number;
  excludeRepoId?: string | null;
}

export async function listFeedCards(db: Db, query: FeedQuery, now: number = nowMs()): Promise<{ items: FeedCard[]; cursor: string | null; has_more: boolean }> {
  const channel = query.channel ?? 'recommend';
  if (!['recommend', 'hot', 'new'].includes(channel)) throw new ApiError('INVALID_REQUEST', 'channel 仅支持 recommend/hot/new', 400);
  const limit = Math.max(1, Math.min(Number(query.limit ?? 20) || 20, MAX_FEED_LIMIT));
  const signature = `${channel}|${query.category ?? ''}|${query.language ?? ''}|${query.excludeRepoId ?? ''}`;
  const decoded = decodeCursor(query.cursor);
  if (query.cursor && !decoded) throw new ApiError('INVALID_REQUEST', 'cursor 无效', 400);
  if (decoded && decoded.k !== signature) throw new ApiError('INVALID_REQUEST', 'cursor 与当前筛选条件不匹配', 400);
  const offset = decoded?.o ?? 0;
  let where = 'WHERE 1 = 1';
  const params: unknown[] = [];
  if (query.category) {
    where += ' AND fp.category_slug = ?';
    params.push(query.category);
  }
  if (query.language) {
    where += ' AND r.language = ? COLLATE NOCASE';
    params.push(query.language);
  }
  if (query.excludeRepoId) {
    where += ' AND fp.repo_id <> ?';
    params.push(query.excludeRepoId);
  }
  const order =
    channel === 'hot'
      ? 'ORDER BY fp.popularity_score DESC, fp.quality_score DESC, fp.repo_id ASC'
      : channel === 'new'
        ? 'ORDER BY fp.published_at DESC, fp.quality_score DESC, fp.repo_id ASC'
        : 'ORDER BY fp.quality_score DESC, fp.popularity_score DESC, fp.repo_id ASC';
  const rows = await db
    .prepare(`SELECT ${CARD_SELECT}, r.language ${CARD_FROM} ${where} ${order} LIMIT ? OFFSET ?`)
    .bind(...params, limit + 1, offset)
    .all<CardRow & { language: string | null }>();
  const hasMore = rows.results.length > limit;
  const items = rows.results.slice(0, limit).map((row) => cardRowWithLanguage(row, now));
  const nextCursor = hasMore ? encodeCursor({ v: 1, o: offset + limit, k: signature }) : null;
  return { items, cursor: nextCursor, has_more: hasMore };
}

// ---- Detail ----

export interface ImageRow {
  id: string;
  repo_id: string;
  source_url: string;
  source_page: string;
  storage_mode: string;
  kind: string;
  alt_text: string | null;
  width: number | null;
  height: number | null;
  aspect_ratio: number | null;
  priority: number;
  is_cover: number;
  status: string;
  attribution_text: string | null;
}

function mapImage(row: ImageRow): Record<string, unknown> {
  const generated = row.storage_mode === 'generated';
  return {
    image_id: row.id,
    url: generated ? `/v1/covers/${row.repo_id}.svg` : row.source_url,
    width: generated ? GENERATED_COVER_WIDTH : row.width,
    height: generated ? GENERATED_COVER_HEIGHT : row.height,
    aspect_ratio: generated ? GENERATED_COVER_ASPECT : row.aspect_ratio,
    type: row.kind,
    source: row.source_page,
    storage_mode: row.storage_mode,
    alt: row.alt_text,
    attribution: row.attribution_text,
  };
}

function mapContent(row: ContentRow): Record<string, unknown> {
  const category = CATEGORY_BY_SLUG[row.category_slug];
  return {
    content_id: row.id,
    content_version: row.content_version,
    title_zh: row.title_zh,
    tagline_zh: row.tagline_zh,
    summary_zh: row.summary_zh,
    features: parseJson(row.features_json, []),
    highlights: parseJson(row.highlights_json, []),
    use_cases: parseJson(row.use_cases_json, []),
    audience: parseJson(row.audience_json, []),
    tech_stack: parseJson(row.tech_stack_json, []),
    category: category?.nameZh ?? row.category_slug,
    category_slug: row.category_slug,
    topics: parseJson(row.topics_json, []),
    reason_zh: row.reason_zh,
    value_evidence: parseJson(row.evidence_json, []),
    generated_at: isoFromMs(row.generated_at),
    model_id: row.model_id,
    prompt_version: row.prompt_version,
    confidence: row.confidence,
  };
}

async function listCardsByIds(db: Db, repoIds: string[], now: number): Promise<FeedCard[]> {
  if (repoIds.length === 0) return [];
  const placeholders = repoIds.map(() => '?').join(', ');
  const rows = await db
    .prepare(`SELECT ${CARD_SELECT}, r.language ${CARD_FROM} WHERE fp.repo_id IN (${placeholders})`)
    .bind(...repoIds)
    .all<CardRow & { language: string | null }>();
  const byId = new Map(rows.results.map((row) => [row.repo_id, cardRowWithLanguage(row, now)]));
  return repoIds.map((id) => byId.get(id)).filter((card): card is FeedCard => Boolean(card));
}

async function similarCards(
  db: Db,
  repoId: string,
  categorySlug: string,
  now: number,
  semantic?: SemanticSimilarityOptions,
): Promise<FeedCard[]> {
  if (semantic?.enabled) {
    try {
      const ranked = await rankSimilarRepoIds(db, repoId, { ...semantic, now });
      if (ranked && ranked.repo_ids.length > 0) {
        const semanticCards = await listCardsByIds(db, ranked.repo_ids, now);
        if (semanticCards.length > 0) return semanticCards;
      }
    } catch (error) {
      console.warn('[similar] semantic ranking failed, falling back to rules:', error instanceof Error ? error.message : String(error));
    }
  }
  const primary = await listFeedCards(db, { channel: 'recommend', category: categorySlug, limit: 8, excludeRepoId: repoId }, now);
  if (primary.items.length >= 4) return primary.items;
  const fallback = await listFeedCards(db, { channel: 'recommend', limit: 12, excludeRepoId: repoId }, now);
  const seen = new Set(primary.items.map((item) => item.repo_id));
  for (const item of fallback.items) {
    if (seen.has(item.repo_id)) continue;
    primary.items.push(item);
    seen.add(item.repo_id);
    if (primary.items.length >= 8) break;
  }
  return primary.items;
}

export async function getRepoDetail(
  db: Db,
  owner: string,
  name: string,
  auth: AuthContext | null,
  now: number = nowMs(),
  options: { semantic?: SemanticSimilarityOptions } = {},
): Promise<Record<string, unknown>> {
  const repo = await db.prepare('SELECT * FROM repositories WHERE full_name_lower = ?').bind(`${owner}/${name}`.toLowerCase()).first<RepoRow>();
  if (!repo || repo.deleted_at) throw new ApiError('NOT_FOUND', '项目不存在或已下架', 404);
  const content = await db.prepare("SELECT * FROM project_contents WHERE repo_id = ? AND status = 'approved' ORDER BY content_version DESC LIMIT 1").bind(repo.id).first<ContentRow>();
  if (!content) throw new ApiError('NOT_FOUND', '项目内容尚未发布', 404);
  const score = await db.prepare('SELECT * FROM quality_scores WHERE repo_id = ? ORDER BY computed_at DESC, id DESC LIMIT 1').bind(repo.id).first<QualityRow>();
  const images = (await db.prepare("SELECT * FROM project_images WHERE repo_id = ? AND status = 'valid' ORDER BY is_cover DESC, priority ASC").bind(repo.id).all<ImageRow>()).results;
  const releases = (
    await db.prepare('SELECT tag, name, html_url, published_at, body_excerpt, is_prerelease FROM repository_releases WHERE repo_id = ? ORDER BY published_at DESC LIMIT 10').bind(repo.id).all<Record<string, unknown>>()
  ).results.map((row) => ({
    tag: row.tag,
    name: row.name,
    published_at: isoFromMs(row.published_at as number | null),
    html_url: row.html_url,
    body_excerpt: row.body_excerpt,
    is_prerelease: Boolean(row.is_prerelease),
  }));
  const viewer = { liked: false, bookmarked: false, followed: false, bookmark_collection_ids: [] as string[] };
  if (auth) {
    const userId = auth.user.id;
    const liked = await db.prepare('SELECT 1 AS ok FROM user_likes WHERE user_id = ? AND repo_id = ?').bind(userId, repo.id).first();
    const followed = await db.prepare('SELECT 1 AS ok FROM user_follows WHERE user_id = ? AND repo_id = ?').bind(userId, repo.id).first();
    const collections = await db.prepare('SELECT collection_id FROM user_bookmarks WHERE user_id = ? AND repo_id = ?').bind(userId, repo.id).all<{ collection_id: string }>();
    viewer.liked = Boolean(liked);
    viewer.followed = Boolean(followed);
    viewer.bookmark_collection_ids = collections.results.map((row) => row.collection_id);
    viewer.bookmarked = viewer.bookmark_collection_ids.length > 0;
  }
  const similar = await similarCards(db, repo.id, content.category_slug, now, options.semantic);
  const breakdown = score ? parseJson<Record<string, unknown>>(score.breakdown_json, {}) : {};
  const scoringConfig = await getScoringConfig(db);
  const scoreExplanations: Record<string, string> = {
    quality: `综合质量：按配置版本 v${scoringConfig.version} 的权重，对实用价值、近期活跃、社区、信息完整度、成长与文档呈现加权计算。`,
    value: '实用价值：结合项目解决的问题、功能清晰度与文档证据给出的 AI 评估分（无 AI 评估时为中性基线）。',
    popularity: '人气：根据 Star 与 Fork 规模换算的社区关注度，对数压缩避免头部项目独占。',
    activity: '近期活跃：根据最近提交时间与最近版本发布节奏评估维护活跃程度。',
    community: '社区：根据贡献者数量与协作情况评估社区参与度。',
    completeness: '信息完整度：README、许可证、项目主页、Topics、版本发布与简介等基础信息的齐全程度。',
    growth: '成长：根据近 7 天 Star 增长与项目阶段评估上升趋势。',
    presentation: '文档呈现：根据项目截图、演示内容、主页与 AI 对 README 表达质量的评估综合计算。',
  };
  return {
    repo_id: repo.id,
    full_name: repo.full_name,
    html_url: repo.html_url,
    default_branch: repo.default_branch || 'main',
    owner: { login: repo.owner_login, avatar_url: `https://github.com/${repo.owner_login}.png?size=200` },
    description: repo.description,
    license: { spdx_id: repo.license_spdx, name: repo.license_name },
    stats: {
      stars: repo.stars,
      forks: repo.forks,
      watchers: repo.subscribers,
      language: repo.language,
      open_issues: repo.open_issues,
      pushed_at: isoFromMs(repo.repo_pushed_at),
      created_at: isoFromMs(repo.repo_created_at),
      contributors_count: repo.contributors_count,
    },
    lifecycle: score?.eligibility === 'emerging' ? 'emerging' : repo.lifecycle,
    content: mapContent(content),
    scores: score
      ? {
          quality: score.quality_score,
          popularity: score.popularity_score,
          value: score.value_score,
          activity: score.activity_score,
          community: score.community_score,
          completeness: score.completeness_score,
          growth: score.growth_score,
          presentation: score.presentation_score,
          eligibility: score.eligibility,
          breakdown,
          weights: scoringConfig.weights,
          thresholds: scoringConfig.thresholds,
          formula_notes: scoringConfig.formulaNotes,
          explanations: scoreExplanations,
        }
      : null,
    images: images.map(mapImage),
    releases,
    links: {
      github: repo.html_url,
      homepage: repo.homepage,
      license: repo.license_url,
    },
    readme: {
      sha256: repo.readme_sha256,
      path: repo.readme_path,
      bytes: repo.readme_bytes,
      has_excerpt: Boolean(repo.readme_excerpt),
    },
    viewer,
    similar,
  };
}

export interface RepoReadmeOptions {
  lang?: string | null;
  retry?: boolean;
  github?: (GitHubFallbackClient & Partial<ReadmeDocumentClient>) | null;
  translator?: AiProvider | null;
  translationModelId?: string | null;
  translateDisabled?: boolean;
  dailyLimit?: number;
  maxChars?: number;
  maxChunks?: number;
}

export async function getRepoReadme(
  db: Db,
  owner: string,
  name: string,
  now: number = nowMs(),
  options: RepoReadmeOptions = {},
): Promise<Record<string, unknown>> {
  let repo = await db.prepare('SELECT * FROM repositories WHERE full_name_lower = ?').bind(`${owner}/${name}`.toLowerCase()).first<RepoRow>();
  if (!repo || repo.deleted_at) throw new ApiError('NOT_FOUND', '项目不存在或已下架', 404);
  const content = await db.prepare("SELECT * FROM project_contents WHERE repo_id = ? AND status = 'approved' ORDER BY content_version DESC LIMIT 1").bind(repo.id).first<ContentRow>();
  if (!content) throw new ApiError('NOT_FOUND', '项目内容尚未发布', 404);

  const githubDocClient = options.github && typeof options.github.getReadme === 'function' ? (options.github as GitHubFallbackClient & ReadmeDocumentClient) : null;
  if (repo.readme_markdown_updated_at == null && githubDocClient) {
    try {
      repo = await hydrateRepositoryReadme(db, githubDocClient, repo, now);
    } catch (error) {
      console.warn('[readme] lazy hydrate failed:', error instanceof Error ? error.message : String(error));
    }
  }

  const originalMarkdown = repo.readme_markdown ?? '';
  const excerpt = repo.readme_excerpt ?? '';
  const hasRaw = originalMarkdown.trim().length > 0;
  const hasContent = hasRaw || excerpt.trim().length > 0;
  const sourceLanguage = repo.readme_language || fallbackReadmeLanguage(hasRaw ? originalMarkdown : excerpt);
  const nativeZhMarkdown = repo.readme_native_zh_markdown && repo.readme_native_zh_markdown.trim() ? repo.readme_native_zh_markdown : null;
  const nativeChinese = nativeZhMarkdown
    ? {
        path: repo.readme_native_zh_path ?? repo.readme_path,
        sha256: repo.readme_native_zh_sha256 ?? repo.readme_sha256,
        markdown: nativeZhMarkdown,
        language: 'zh',
      }
    : sourceLanguage === 'zh' && hasRaw
      ? { path: repo.readme_path, sha256: repo.readme_sha256, markdown: originalMarkdown, language: 'zh' }
      : null;

  const requestedLangRaw = (options.lang ?? '').trim().toLowerCase();
  const wantsZh = requestedLangRaw === 'zh' || requestedLangRaw === 'zh-cn' || requestedLangRaw === 'zh-hans';
  const translationRequested = requestedLangRaw.length > 0;

  let display: Record<string, unknown>;
  let translation: Record<string, unknown>;
  let retryable = false;

  if (wantsZh) {
    if (nativeChinese) {
      display = {
        language: 'zh',
        source: 'native_zh',
        source_label: '原生中文',
        markdown: nativeChinese.markdown,
        partial: false,
        provider: null,
        model_id: null,
      };
      translation = {
        requested_language: 'zh',
        status: 'not_needed',
        target_language: 'zh',
        error_code: null,
        retryable: false,
        partial: false,
        strategy_version: README_TRANSLATION_STRATEGY_VERSION,
      };
    } else if (hasRaw && sourceLanguage !== 'zh') {
      const sourceSha = repo.readme_sha256 || (await sha256Hex(originalMarkdown));
      const outcome = await getOrTranslateReadme(
        db,
        {
          repoId: repo.id,
          sourcePath: repo.readme_path,
          branch: repo.default_branch || 'main',
          sourceMarkdown: originalMarkdown,
          sourceSha256: sourceSha,
          sourceLanguage,
        },
        {
          translator: options.translator,
          cacheModelId: options.translationModelId ?? options.translator?.modelId ?? null,
          disabled: options.translateDisabled,
          dailyLimit: options.dailyLimit,
          maxChars: options.maxChars,
          maxChunks: options.maxChunks,
          now,
          retry: Boolean(options.retry),
        },
      );
      retryable = outcome.retryable;
      if (outcome.status === 'ready' && outcome.markdown != null) {
        display = {
          language: 'zh',
          source: 'ai_translation',
          source_label: outcome.partial ? 'AI 翻译（部分）' : 'AI 翻译',
          markdown: outcome.markdown,
          partial: outcome.partial,
          provider: outcome.provider,
          model_id: outcome.model_id,
        };
      } else {
        display = {
          language: sourceLanguage === 'unknown' ? 'en' : sourceLanguage,
          source: 'original_fallback',
          source_label: '原文（翻译暂不可用）',
          markdown: originalMarkdown,
          partial: false,
          provider: outcome.provider,
          model_id: outcome.model_id,
          fallback_reason: outcome.status === 'limited' ? 'daily_limit' : outcome.error_code ?? 'translation_unavailable',
        };
      }
      translation = {
        requested_language: 'zh',
        status: outcome.status,
        target_language: 'zh',
        error_code: outcome.error_code,
        retryable: outcome.retryable,
        partial: outcome.partial,
        cache_key: outcome.cache_key,
        chunks_translated: outcome.chunks_translated,
        chunks_total: outcome.chunks_total,
        strategy_version: outcome.strategy_version,
      };
    } else {
      display = {
        language: sourceLanguage,
        source: hasContent ? 'fallback_excerpt' : 'empty',
        source_label: hasContent ? '摘要（原文 Markdown 暂不可用）' : '暂无 README',
        markdown: hasContent ? excerpt : '',
        partial: false,
        provider: null,
        model_id: null,
      };
      translation = {
        requested_language: 'zh',
        status: 'unavailable',
        target_language: 'zh',
        error_code: hasContent ? 'readme_raw_unavailable' : 'readme_missing',
        retryable: true,
        partial: false,
        strategy_version: README_TRANSLATION_STRATEGY_VERSION,
      };
      retryable = true;
    }
  } else {
    display = {
      language: sourceLanguage,
      source: hasRaw ? 'original' : hasContent ? 'fallback_excerpt' : 'empty',
      source_label: sourceLanguage === 'zh' ? '原文（中文）' : '原文',
      markdown: hasRaw ? originalMarkdown : excerpt,
      partial: false,
      provider: null,
      model_id: null,
    };
    translation = {
      requested_language: requestedLangRaw || null,
      status: translationRequested ? 'not_needed' : 'not_requested',
      target_language: null,
      error_code: null,
      retryable: false,
      partial: false,
      strategy_version: README_TRANSLATION_STRATEGY_VERSION,
    };
  }

  const languages: { code: string; label: string; source: string; available: boolean }[] = [];
  if (nativeChinese) {
    languages.push({ code: 'zh', label: '中文', source: 'native_zh', available: true });
  } else if (sourceLanguage !== 'zh' && hasRaw) {
    languages.push({ code: 'zh', label: '中文', source: 'ai_translation', available: true });
  }
  if (hasRaw || excerpt) {
    languages.push({
      code: 'original',
      label: sourceLanguage === 'en' ? 'English 原文' : sourceLanguage === 'zh' ? '中文原文' : '原文',
      source: 'original',
      available: true,
    });
  }

  return {
    repo_id: repo.id,
    summary_zh: content.summary_zh,
    excerpt,
    sha256: repo.readme_sha256,
    path: repo.readme_path,
    bytes: repo.readme_bytes,
    html_allowed: false,
    markdown: hasRaw ? originalMarkdown : excerpt,
    source_language: sourceLanguage,
    source_path: repo.readme_path,
    branch: repo.default_branch || 'main',
    native_chinese: nativeChinese ? { path: nativeChinese.path, sha256: nativeChinese.sha256 } : null,
    languages,
    display,
    translation,
    retryable,
  };
}

export async function getRepoReleases(db: Db, owner: string, name: string): Promise<Record<string, unknown>[]> {
  const repo = await db.prepare('SELECT * FROM repositories WHERE full_name_lower = ?').bind(`${owner}/${name}`.toLowerCase()).first<RepoRow>();
  if (!repo || repo.deleted_at) throw new ApiError('NOT_FOUND', '项目不存在或已下架', 404);
  const content = await db.prepare("SELECT 1 AS ok FROM project_contents WHERE repo_id = ? AND status = 'approved' LIMIT 1").bind(repo.id).first();
  if (!content) throw new ApiError('NOT_FOUND', '项目内容尚未发布', 404);
  const rows = await db.prepare('SELECT tag, name, html_url, published_at, body_excerpt, is_prerelease FROM repository_releases WHERE repo_id = ? ORDER BY published_at DESC LIMIT 10').bind(repo.id).all<Record<string, unknown>>();
  return rows.results.map((row) => ({
    tag: row.tag,
    name: row.name,
    published_at: isoFromMs(row.published_at as number | null),
    html_url: row.html_url,
    body_excerpt: row.body_excerpt,
    is_prerelease: Boolean(row.is_prerelease),
  }));
}

export async function getRepoSimilar(
  db: Db,
  owner: string,
  name: string,
  now: number = nowMs(),
  options: { semantic?: SemanticSimilarityOptions } = {},
): Promise<FeedCard[]> {
  const repo = await db.prepare('SELECT * FROM repositories WHERE full_name_lower = ?').bind(`${owner}/${name}`.toLowerCase()).first<RepoRow>();
  if (!repo || repo.deleted_at) throw new ApiError('NOT_FOUND', '项目不存在或已下架', 404);
  const content = await db.prepare("SELECT category_slug FROM project_contents WHERE repo_id = ? AND status = 'approved' ORDER BY content_version DESC LIMIT 1").bind(repo.id).first<{ category_slug: string }>();
  if (!content) throw new ApiError('NOT_FOUND', '项目内容尚未发布', 404);
  return similarCards(db, repo.id, content.category_slug, now, options.semantic);
}

export async function getRepoStats(db: Db, owner: string, name: string, now: number = nowMs()): Promise<Record<string, unknown>[]> {
  const repo = await db.prepare('SELECT * FROM repositories WHERE full_name_lower = ?').bind(`${owner}/${name}`.toLowerCase()).first<RepoRow>();
  if (!repo || repo.deleted_at) throw new ApiError('NOT_FOUND', '项目不存在或已下架', 404);
  const rows = await db.prepare('SELECT captured_at, stars, forks FROM repository_snapshots WHERE repo_id = ? ORDER BY captured_at DESC LIMIT 200').bind(repo.id).all<{ captured_at: number; stars: number; forks: number }>();
  const byWeek = new Map<string, { week_start: string; stars: number; forks: number; captured_at: number }>();
  for (const row of rows.results) {
    const date = new Date(row.captured_at);
    const day = date.getUTCDay();
    const diff = (day + 6) % 7;
    const weekStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - diff);
    const key = new Date(weekStart).toISOString().slice(0, 10);
    if (!byWeek.has(key)) byWeek.set(key, { week_start: key, stars: row.stars, forks: row.forks, captured_at: row.captured_at });
  }
  const weekly = [...byWeek.values()].sort((a, b) => (a.week_start < b.week_start ? 1 : -1)).slice(0, 12).reverse();
  void now;
  return weekly.map((row) => ({ week_start: row.week_start, stars: row.stars, forks: row.forks, captured_at: isoFromMs(row.captured_at) }));
}

// ---- Search ----

export interface SearchQuery {
  q?: string | null;
  category?: string | null;
  language?: string | null;
  min_stars?: number | null;
  max_stars?: number | null;
  created_days?: number | null;
  sort?: string | null;
  cursor?: string | null;
  limit?: number | null;
}

export interface GitHubSearchFallbackClient {
  searchRepositories(
    query: string,
    options?: { perPage?: number; sort?: 'stars' | 'updated' | 'best-match'; page?: number },
  ): Promise<SearchResultItem[]>;
}

export interface GitHubFallbackClient extends GitHubSearchFallbackClient {
  getRepo?: (owner: string, name: string) => Promise<GitHubRepo>;
  getReadme?: (owner: string, name: string) => Promise<{ path: string | null; sha: string | null; text: string; bytes: number } | null>;
  listRootContents?: (owner: string, name: string, ref?: string | null) => Promise<{ name?: string; path?: string; type?: string }[]>;
  getFile?: (owner: string, name: string, path: string, ref?: string | null) => Promise<{ path: string | null; sha: string | null; text: string; bytes: number } | null>;
}

export interface SearchFallbackOptions {
  github?: GitHubSearchFallbackClient | null;
  cacheTtlMs?: number;
}

export interface SearchResult {
  items: FeedCard[];
  cursor: string | null;
  has_more: boolean;
  mode: string;
  fallback?: 'github' | 'cache' | 'error' | null;
  fallback_reason?: string | null;
}

interface SlimGithubSearchItem {
  id: number;
  full_name: string;
  name: string;
  description: string | null;
  language: string | null;
  license: { spdx_id: string | null; name: string | null } | null;
  topics: string[];
  stargazers_count: number;
  forks_count: number;
  pushed_at: string | null;
}

function slimGithubItem(item: SearchResultItem): SlimGithubSearchItem {
  return {
    id: Number(item.id),
    full_name: item.full_name,
    name: item.name,
    description: item.description ?? null,
    language: item.language ?? null,
    license: item.license ? { spdx_id: item.license.spdx_id ?? null, name: item.license.name ?? null } : null,
    topics: Array.isArray(item.topics) ? item.topics.filter((topic): topic is string => typeof topic === 'string') : [],
    stargazers_count: Number(item.stargazers_count ?? 0),
    forks_count: Number(item.forks_count ?? 0),
    pushed_at: item.pushed_at ?? null,
  };
}

function cleanGithubText(value: string): string {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
}

function buildGithubSearchQuery(q: string, query: SearchQuery, now: number): string {
  const parts = [q.trim()];
  if (query.language) {
    const language = cleanGithubText(String(query.language)).replace(/"/g, '').slice(0, 60);
    if (language) parts.push(`language:${/\s/.test(language) ? `"${language}"` : language}`);
  }
  if (query.category) {
    const category = CATEGORY_BY_SLUG[String(query.category).toLowerCase()];
    if (category) parts.push(`topic:${category.topics[0] ?? category.slug}`);
  }
  const minStars = Number(query.min_stars);
  if (query.min_stars !== null && query.min_stars !== undefined && Number.isFinite(minStars)) parts.push(`stars:>=${minStars}`);
  const maxStars = Number(query.max_stars);
  if (query.max_stars !== null && query.max_stars !== undefined && Number.isFinite(maxStars)) parts.push(`stars:<=${maxStars}`);
  const createdDays = Number(query.created_days);
  if (query.created_days !== null && query.created_days !== undefined && Number.isFinite(createdDays) && createdDays > 0) {
    parts.push(`created:>=${new Date(now - createdDays * 86_400_000).toISOString().slice(0, 10)}`);
  }
  if (!/\barchived:/i.test(q)) parts.push('archived:false');
  return parts.join(' ').slice(0, 256);
}

function githubItemToCard(item: SlimGithubSearchItem): FeedCard {
  const topics = item.topics.map((topic) => topic.trim().toLowerCase()).filter(Boolean).slice(0, 10);
  const categorySlug = inferCategorySlug({ topics, language: item.language });
  const category = CATEGORY_BY_SLUG[categorySlug];
  const license = item.license?.spdx_id && item.license.spdx_id !== 'NOASSERTION' ? item.license.spdx_id : null;
  const repoId = `gh_${item.id}`;
  const description = cleanGithubText(item.description ?? '').slice(0, 200);
  const fallbackTagline = `${item.language || '开源'} 项目`;
  return {
    repo_id: repoId,
    full_name: item.full_name,
    title_zh: cleanGithubText(item.name || item.full_name).slice(0, 60),
    tagline_zh: (description || fallbackTagline).slice(0, 200),
    category: category?.nameZh ?? categorySlug,
    category_slug: categorySlug,
    language: item.language,
    stars: Number(item.stargazers_count ?? 0),
    forks: Number(item.forks_count ?? 0),
    topics,
    cover: {
      image_id: null,
      url: `/v1/covers/${repoId}.svg`,
      width: GENERATED_COVER_WIDTH,
      height: GENERATED_COVER_HEIGHT,
      aspect_ratio: GENERATED_COVER_ASPECT,
      storage_mode: 'generated',
    },
    images_count: 0,
    license_spdx: license,
    repo_pushed_at: item.pushed_at,
    rank_reason: ['github_live'],
  };
}

async function readGithubSearchCache(db: Db, cacheKey: string, now: number): Promise<SlimGithubSearchItem[] | null> {
  const row = await db
    .prepare('SELECT items_json, expires_at FROM github_search_cache WHERE cache_key = ?')
    .bind(cacheKey)
    .first<{ items_json: string; expires_at: number }>();
  if (!row) return null;
  if (row.expires_at <= now) {
    await db.prepare('DELETE FROM github_search_cache WHERE cache_key = ?').bind(cacheKey).run();
    return null;
  }
  const parsed = parseJson<unknown>(row.items_json, []);
  if (!Array.isArray(parsed)) return null;
  return parsed.filter((item): item is SlimGithubSearchItem => {
    return Boolean(item && typeof item === 'object' && typeof (item as { full_name?: unknown }).full_name === 'string');
  });
}

async function writeGithubSearchCache(
  db: Db,
  cacheKey: string,
  queryText: string,
  page: number,
  items: SlimGithubSearchItem[],
  now: number,
  ttlMs: number,
): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM github_search_cache WHERE expires_at <= ?').bind(now),
    db
      .prepare('INSERT OR REPLACE INTO github_search_cache (cache_key, query_text, page, items_json, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(cacheKey, queryText.slice(0, 300), page, JSON.stringify(items), now + ttlMs, now),
  ]);
}

async function rememberGithubSearchItems(db: Db, items: SlimGithubSearchItem[], now: number): Promise<void> {
  if (items.length === 0) return;
  const statements = items.map((item) =>
    db
      .prepare(
        `INSERT INTO github_search_items (full_name_lower, github_id, item_json, first_seen_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(full_name_lower) DO UPDATE SET github_id = excluded.github_id, item_json = excluded.item_json, last_seen_at = excluded.last_seen_at`,
      )
      .bind(item.full_name.toLowerCase(), item.id, JSON.stringify(item), now, now),
  );
  await db.batch(statements);
}

async function fetchGithubFallbackPage(
  db: Db,
  github: GitHubSearchFallbackClient,
  cacheKey: string,
  githubQuery: string,
  sort: 'stars' | 'updated' | 'best-match',
  page: number,
  perPage: number,
  now: number,
  ttlMs: number,
): Promise<{ items: SlimGithubSearchItem[]; source: 'github' | 'cache' }> {
  const cached = await readGithubSearchCache(db, cacheKey, now);
  if (cached) return { items: cached, source: 'cache' };
  const fetched = await github.searchRepositories(githubQuery, { perPage, page: page - 1, sort });
  const items = fetched.map(slimGithubItem);
  await writeGithubSearchCache(db, cacheKey, githubQuery, page, items, now, ttlMs);
  await rememberGithubSearchItems(db, items, now);
  return { items, source: 'github' };
}

async function existingRepositoryNames(db: Db, names: string[]): Promise<Set<string>> {
  const unique = [...new Set(names.map((name) => name.toLowerCase()))];
  const found = new Set<string>();
  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50);
    if (chunk.length === 0) continue;
    const rows = await db
      .prepare(`SELECT full_name_lower FROM repositories WHERE full_name_lower IN (${chunk.map(() => '?').join(',')})`)
      .bind(...chunk)
      .all<{ full_name_lower: string }>();
    for (const row of rows.results) found.add(row.full_name_lower);
  }
  return found;
}

export async function searchCards(
  db: Db,
  query: SearchQuery,
  now: number = nowMs(),
  options: SearchFallbackOptions = {},
): Promise<SearchResult> {
  const q = (query.q ?? '').trim();
  if (!q) throw new ApiError('INVALID_REQUEST', '搜索关键词 q 不能为空', 400);
  if (q.length > 100) throw new ApiError('INVALID_REQUEST', '搜索关键词不能超过 100 个字符', 400);
  const sort = query.sort ?? 'relevance';
  if (!['relevance', 'stars', 'updated'].includes(sort)) throw new ApiError('INVALID_REQUEST', 'sort 仅支持 relevance/stars/updated', 400);
  const limit = Math.max(1, Math.min(Number(query.limit ?? 20) || 20, MAX_FEED_LIMIT));
  const prepared = prepareSearchQuery(q);
  const signature = `search|${q}|${query.category ?? ''}|${query.language ?? ''}|${query.min_stars ?? ''}|${query.max_stars ?? ''}|${query.created_days ?? ''}|${sort}`;
  const decoded = decodeCursor(query.cursor);
  if (query.cursor && !decoded) throw new ApiError('INVALID_REQUEST', 'cursor 无效', 400);
  if (decoded && decoded.k !== signature) throw new ApiError('INVALID_REQUEST', 'cursor 与当前搜索条件不匹配', 400);
  const offset = decoded?.o ?? 0;
  const cursorGithubPage = typeof decoded?.gp === 'number' && Number.isFinite(decoded.gp) ? Math.trunc(decoded.gp) : 0;
  let nextGithubPage = cursorGithubPage < 0 ? -1 : cursorGithubPage;
  const githubPerPage = typeof decoded?.pp === 'number' && decoded.pp > 0 ? Math.min(Math.trunc(decoded.pp), MAX_FEED_LIMIT) : limit;
  const filters: string[] = [];
  const filterParams: unknown[] = [];
  if (query.category) {
    filters.push('fp.category_slug = ?');
    filterParams.push(query.category);
  }
  if (query.language) {
    filters.push('r.language = ? COLLATE NOCASE');
    filterParams.push(query.language);
  }
  if (query.min_stars !== null && query.min_stars !== undefined && Number.isFinite(Number(query.min_stars))) {
    filters.push('fp.stars >= ?');
    filterParams.push(Number(query.min_stars));
  }
  if (query.max_stars !== null && query.max_stars !== undefined && Number.isFinite(Number(query.max_stars))) {
    filters.push('fp.stars <= ?');
    filterParams.push(Number(query.max_stars));
  }
  if (query.created_days !== null && query.created_days !== undefined && Number.isFinite(Number(query.created_days)) && Number(query.created_days) > 0) {
    filters.push('r.repo_created_at >= ?');
    filterParams.push(now - Number(query.created_days) * 86_400_000);
  }
  const filterSql = filters.length > 0 ? ` AND ${filters.join(' AND ')}` : '';
  let rows: (CardRow & { language: string | null })[] = [];
  if (prepared.mode === 'fts' && prepared.ftsExpr) {
    const order =
      sort === 'stars'
        ? 'ORDER BY fp.stars DESC, fp.quality_score DESC, fp.repo_id ASC'
        : sort === 'updated'
          ? 'ORDER BY r.repo_pushed_at DESC, fp.quality_score DESC, fp.repo_id ASC'
          : 'ORDER BY rank_score ASC, fp.quality_score DESC, fp.repo_id ASC';
    const result = await db
      .prepare(
        `SELECT ${CARD_SELECT}, r.language, bm25(search_fts) AS rank_score
         FROM search_fts JOIN feed_pool fp ON fp.repo_id = search_fts.repo_id
         JOIN repositories r ON r.id = fp.repo_id AND r.deleted_at IS NULL
         LEFT JOIN topics c ON c.slug = fp.category_slug
         LEFT JOIN project_images pi ON pi.id = fp.cover_image_id
         WHERE search_fts MATCH ?${filterSql} ${order} LIMIT ? OFFSET ?`,
      )
      .bind(prepared.ftsExpr, ...filterParams, limit + 1, offset)
      .all<CardRow & { language: string | null; rank_score: number }>();
    rows = result.results;
  } else if (prepared.likePattern) {
    const pattern = prepared.likePattern;
    const order =
      sort === 'stars'
        ? 'ORDER BY fp.stars DESC, fp.quality_score DESC, fp.repo_id ASC'
        : sort === 'updated'
          ? 'ORDER BY r.repo_pushed_at DESC, fp.quality_score DESC, fp.repo_id ASC'
          : 'ORDER BY fp.quality_score DESC, fp.popularity_score DESC, fp.repo_id ASC';
    const result = await db
      .prepare(
        `SELECT ${CARD_SELECT}, r.language
         FROM search_fts JOIN feed_pool fp ON fp.repo_id = search_fts.repo_id
         JOIN repositories r ON r.id = fp.repo_id AND r.deleted_at IS NULL
         LEFT JOIN topics c ON c.slug = fp.category_slug
         LEFT JOIN project_images pi ON pi.id = fp.cover_image_id
         WHERE (search_fts.title_zh LIKE ? ESCAPE '\\' OR search_fts.tagline_zh LIKE ? ESCAPE '\\' OR search_fts.full_name LIKE ? ESCAPE '\\' OR search_fts.search_tokens LIKE ? ESCAPE '\\')${filterSql}
         ${order} LIMIT ? OFFSET ?`,
      )
      .bind(pattern, pattern, pattern, pattern, ...filterParams, limit + 1, offset)
      .all<CardRow & { language: string | null }>();
    rows = result.results;
  }
  const localHasMore = rows.length > limit;
  const localRows = rows.slice(0, limit);
  const localItems = localRows.map((row) => cardRowWithLanguage(row, now));
  const localFullNames = new Set(localRows.map((row) => row.full_name.toLowerCase()));
  if (localHasMore) {
    const nextCursor = encodeCursor({ v: 1, o: offset + limit, k: signature, gp: nextGithubPage, pp: githubPerPage });
    return { items: localItems, cursor: nextCursor, has_more: true, mode: prepared.mode, fallback: null };
  }

  const github = options.github ?? null;
  const cacheTtlMs = Math.max(30_000, Math.min(Number(options.cacheTtlMs ?? 600_000) || 600_000, 3_600_000));
  let remaining = limit - localItems.length;
  const collected: FeedCard[] = [];
  const collectedFullNames = new Set<string>();
  let fallback: 'github' | 'cache' | 'error' | null = null;
  let fallbackReason: string | null = null;
  let githubAttempted = false;

  if (remaining > 0 && github && nextGithubPage !== -1) {
    const githubSort: 'stars' | 'updated' | 'best-match' = sort === 'stars' ? 'stars' : sort === 'updated' ? 'updated' : 'best-match';
    const githubQuery = buildGithubSearchQuery(q, query, now);
    const maxPage = Math.max(1, Math.min(50, Math.floor(1000 / githubPerPage)));
    let page = nextGithubPage > 0 ? nextGithubPage : 1;
    let attempts = 0;
    try {
      while (remaining > 0 && page <= maxPage && attempts < 2) {
        attempts++;
        githubAttempted = true;
        const cacheKey = await sha256Hex(`github-search:v1|${githubSort}|${githubPerPage}|${page}|${githubQuery.toLowerCase()}`);
        const fetched = await fetchGithubFallbackPage(db, github, cacheKey, githubQuery, githubSort, page, githubPerPage, now, cacheTtlMs);
        if (fetched.source === 'github' || fallback === null) fallback = fetched.source;
        const existingNames = await existingRepositoryNames(db, fetched.items.map((item) => item.full_name));
        for (const item of fetched.items) {
          const lower = item.full_name.toLowerCase();
          if (localFullNames.has(lower) || collectedFullNames.has(lower) || existingNames.has(lower)) continue;
          collected.push(githubItemToCard(item));
          collectedFullNames.add(lower);
          remaining--;
          if (remaining <= 0) break;
        }
        const rawFull = fetched.items.length >= githubPerPage;
        if (!rawFull) {
          nextGithubPage = -1;
          break;
        }
        page++;
        if (collected.length > 0) {
          nextGithubPage = page;
          break;
        }
        nextGithubPage = page;
      }
      if (page > maxPage) nextGithubPage = -1;
    } catch (error) {
      fallback = 'error';
      fallbackReason = error instanceof Error ? error.message.slice(0, 160) : 'github_search_failed';
      nextGithubPage = -1;
    }
  }

  const items = [...localItems, ...collected];
  const maxPage = Math.max(1, Math.min(50, Math.floor(1000 / githubPerPage)));
  let hasMore = false;
  if (nextGithubPage > 0 && nextGithubPage <= maxPage) {
    hasMore = true;
  } else if (nextGithubPage === 0 && github && !fallbackReason && localItems.length === limit && !localHasMore) {
    hasMore = true;
  }
  let nextCursor: string | null = null;
  if (hasMore) {
    nextCursor = encodeCursor({
      v: 1,
      o: offset + localItems.length,
      k: signature,
      gp: nextGithubPage,
      pp: githubPerPage,
    });
  }
  let mode: string = prepared.mode;
  if (githubAttempted || collected.length > 0) {
    mode = localItems.length === 0 ? 'github' : `${prepared.mode}+github`;
  }
  return {
    items,
    cursor: nextCursor,
    has_more: hasMore,
    mode,
    fallback,
    fallback_reason: fallbackReason,
  };
}

async function wasSeenInFallbackSearch(db: Db, fullNameLower: string, now: number): Promise<boolean> {
  const direct = await db.prepare('SELECT 1 AS ok FROM github_search_items WHERE full_name_lower = ?').bind(fullNameLower).first();
  if (direct) return true;
  const escaped = fullNameLower.replace(/[\\%_]/g, '\\$&');
  const cached = await db
    .prepare("SELECT 1 AS ok FROM github_search_cache WHERE expires_at > ? AND lower(items_json) LIKE ? ESCAPE '\\' LIMIT 1")
    .bind(now, `%"full_name":"${escaped}"%`)
    .first();
  return Boolean(cached);
}

export async function importFallbackRepo(
  db: Db,
  github: GitHubFallbackClient,
  owner: string,
  name: string,
  now: number = nowMs(),
): Promise<{ repoId: string; created: boolean } | null> {
  const fullNameLower = `${owner}/${name}`.toLowerCase();
  const existing = await db.prepare('SELECT * FROM repositories WHERE full_name_lower = ?').bind(fullNameLower).first<RepoRow>();
  if (existing?.deleted_at) return null;
  if (existing) {
    const approved = await db.prepare("SELECT 1 AS ok FROM project_contents WHERE repo_id = ? AND status = 'approved' LIMIT 1").bind(existing.id).first();
    if (approved) return { repoId: existing.id, created: false };
  }
  if (!github.getRepo) return null;
  if (!(await wasSeenInFallbackSearch(db, fullNameLower, now))) return null;

  let detail: GitHubRepo;
  try {
    detail = await github.getRepo(owner, name);
  } catch (error) {
    if (error instanceof GitHubError) {
      if (error.status === 404) return null;
      if (error.rateLimited || error.status === 429) {
        throw new ApiError('UPSTREAM_LIMITED', 'GitHub 暂时限流，请稍后重试', 503, {
          retryAfter: error.retryAfterMs ? Math.max(1, Math.ceil(error.retryAfterMs / 1000)) : undefined,
        });
      }
    }
    throw new ApiError('UPSTREAM_ERROR', 'GitHub 项目加载失败，请稍后重试', 502);
  }

  const [detailOwner, detailName] = detail.full_name.split('/');
  const spdx = detail.license?.spdx_id && detail.license.spdx_id !== 'NOASSERTION' ? detail.license.spdx_id : null;
  const topics = (detail.topics ?? []).map((topic) => String(topic).toLowerCase()).filter(Boolean);
  const repoInput: RepoInput = {
    github_id: detail.id,
    owner_login: detail.owner?.login || detailOwner || owner,
    name: detail.name || detailName || name,
    full_name: detail.full_name,
    html_url: detail.html_url,
    description: detail.description ?? null,
    homepage: detail.homepage ?? null,
    language: detail.language ?? null,
    license_spdx: spdx,
    license_name: detail.license?.name ?? null,
    license_url: spdx ? `https://github.com/${detail.full_name}/blob/${detail.default_branch ?? 'main'}/LICENSE` : null,
    topics,
    default_branch: detail.default_branch ?? 'main',
    stars: detail.stargazers_count,
    forks: detail.forks_count,
    watchers: detail.watchers_count ?? detail.stargazers_count,
    open_issues: detail.open_issues_count,
    subscribers: detail.subscribers_count ?? 0,
    archived: Boolean(detail.archived),
    is_fork: Boolean(detail.fork),
    is_template: Boolean(detail.is_template),
    repo_created_at: msFromIso(detail.created_at),
    repo_updated_at: msFromIso(detail.updated_at),
    repo_pushed_at: msFromIso(detail.pushed_at),
    last_synced_at: now,
  };
  const upserted = await upsertRepository(db, repoInput, {
    source: 'github_search',
    now,
    id: existing?.id ?? `gh_${detail.id}`,
  });
  const categoryHint = inferCategorySlug({ topics, language: detail.language });
  const template = buildTemplateContent({
    repo: {
      full_name: detail.full_name,
      description: detail.description ?? null,
      homepage: detail.homepage ?? null,
      language: detail.language ?? null,
      topics,
      license_spdx: spdx,
      stars: detail.stargazers_count,
      forks: detail.forks_count,
      created_at: detail.created_at ?? null,
      pushed_at: detail.pushed_at ?? null,
      archived: Boolean(detail.archived),
      default_branch: detail.default_branch ?? 'main',
    },
    readme_excerpt: '',
    release_excerpt: '',
    files_summary: [],
    image_notes: [],
    category_hint: categoryHint,
  });
  const inserted = await insertProjectContent(
    db,
    {
      repoId: upserted.id,
      sourceFingerprint: `github-live:${detail.id}:${now}`,
      status: 'draft',
      modelId: 'template-v1',
      promptVersion: PROMPT_VERSION,
      schemaVersion: SCHEMA_VERSION,
      content: template.normalized,
      generatedAt: now,
    },
    now,
  );
  await approveContent(db, inserted.id, 'github_search_on_demand', now);
  return { repoId: upserted.id, created: upserted.isNew };
}

export interface BrowseQuery {
  channel?: 'recommend' | 'hot' | 'new' | string | null;
  category?: string | null;
  language?: string | null;
  min_stars?: number | null;
  max_stars?: number | null;
  created_days?: number | null;
  sort?: string | null;
  cursor?: string | null;
  limit?: number | null;
}

export async function browseCards(db: Db, query: BrowseQuery, now: number = nowMs()): Promise<{ items: FeedCard[]; cursor: string | null; has_more: boolean; mode: string }> {
  const channel = query.channel ?? 'recommend';
  if (!['recommend', 'hot', 'new'].includes(channel)) throw new ApiError('INVALID_REQUEST', 'channel 仅支持 recommend/hot/new', 400);
  const sort = query.sort ?? 'relevance';
  if (!['relevance', 'stars', 'updated'].includes(sort)) throw new ApiError('INVALID_REQUEST', 'sort 仅支持 relevance/stars/updated', 400);
  const limit = Math.max(1, Math.min(Number(query.limit ?? 20) || 20, MAX_FEED_LIMIT));
  const signature = `discover|${channel}|${query.category ?? ''}|${query.language ?? ''}|${query.min_stars ?? ''}|${query.max_stars ?? ''}|${query.created_days ?? ''}|${sort}`;
  const decoded = decodeCursor(query.cursor);
  if (query.cursor && !decoded) throw new ApiError('INVALID_REQUEST', 'cursor 无效', 400);
  if (decoded && decoded.k !== signature) throw new ApiError('INVALID_REQUEST', 'cursor 与当前筛选条件不匹配', 400);
  const offset = decoded?.o ?? 0;
  const filters: string[] = [];
  const filterParams: unknown[] = [];
  if (query.category) {
    filters.push('fp.category_slug = ?');
    filterParams.push(query.category);
  }
  if (query.language) {
    filters.push('r.language = ? COLLATE NOCASE');
    filterParams.push(query.language);
  }
  if (query.min_stars !== null && query.min_stars !== undefined && Number.isFinite(Number(query.min_stars))) {
    filters.push('fp.stars >= ?');
    filterParams.push(Number(query.min_stars));
  }
  if (query.max_stars !== null && query.max_stars !== undefined && Number.isFinite(Number(query.max_stars))) {
    filters.push('fp.stars <= ?');
    filterParams.push(Number(query.max_stars));
  }
  if (query.created_days !== null && query.created_days !== undefined && Number.isFinite(Number(query.created_days)) && Number(query.created_days) > 0) {
    filters.push('r.repo_created_at >= ?');
    filterParams.push(now - Number(query.created_days) * 86_400_000);
  }
  const filterSql = filters.length > 0 ? ` AND ${filters.join(' AND ')}` : '';
  const order =
    sort === 'stars'
      ? 'ORDER BY fp.stars DESC, fp.quality_score DESC, fp.repo_id ASC'
      : sort === 'updated'
        ? 'ORDER BY r.repo_pushed_at DESC, fp.quality_score DESC, fp.repo_id ASC'
        : channel === 'hot'
          ? 'ORDER BY fp.popularity_score DESC, fp.quality_score DESC, fp.repo_id ASC'
          : channel === 'new'
            ? 'ORDER BY fp.published_at DESC, fp.quality_score DESC, fp.repo_id ASC'
            : 'ORDER BY fp.quality_score DESC, fp.popularity_score DESC, fp.repo_id ASC';
  const result = await db
    .prepare(
      `SELECT ${CARD_SELECT}, r.language
       FROM search_fts JOIN feed_pool fp ON fp.repo_id = search_fts.repo_id
       JOIN repositories r ON r.id = fp.repo_id AND r.deleted_at IS NULL
       LEFT JOIN topics c ON c.slug = fp.category_slug
       LEFT JOIN project_images pi ON pi.id = fp.cover_image_id
       WHERE 1 = 1${filterSql} ${order} LIMIT ? OFFSET ?`,
    )
    .bind(...filterParams, limit + 1, offset)
    .all<CardRow & { language: string | null }>();
  const hasMore = result.results.length > limit;
  const items = result.results.slice(0, limit).map((row) => cardRowWithLanguage(row, now));
  const nextCursor = hasMore ? encodeCursor({ v: 1, o: offset + limit, k: signature }) : null;
  return { items, cursor: nextCursor, has_more: hasMore, mode: 'browse' };
}

// ---- Bookmarks ----

export interface CollectionRow {
  id: string;
  user_id: string;
  name: string;
  icon: string | null;
  sort_order: number;
  is_default: number;
  created_at: number;
  updated_at: number;
}

export async function listCollections(db: Db, userId: string): Promise<Record<string, unknown>[]> {
  const rows = await db
    .prepare(
      `SELECT bc.id, bc.name, bc.icon, bc.sort_order, bc.is_default, bc.created_at,
        (SELECT COUNT(DISTINCT ub.repo_id) FROM user_bookmarks ub WHERE ub.collection_id = bc.id AND ub.user_id = bc.user_id) AS repo_count
       FROM bookmark_collections bc WHERE bc.user_id = ? ORDER BY bc.sort_order ASC, bc.created_at ASC`,
    )
    .bind(userId)
    .all<CollectionRow & { repo_count: number }>();
  return rows.results.map((row) => ({
    id: row.id,
    name: row.name,
    icon: row.icon,
    sort_order: row.sort_order,
    is_default: Boolean(row.is_default),
    repo_count: Number(row.repo_count ?? 0),
    created_at: isoFromMs(row.created_at),
  }));
}

export async function createCollection(db: Db, userId: string, body: { name?: unknown; icon?: unknown }, now: number = nowMs()): Promise<Record<string, unknown>> {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name.length < 1 || name.length > 30) throw new ApiError('INVALID_REQUEST', '收藏夹名称长度需为 1~30 个字符', 400);
  const icon = typeof body.icon === 'string' ? body.icon.slice(0, 32) : null;
  const count = await db.prepare('SELECT COUNT(*) AS n FROM bookmark_collections WHERE user_id = ?').bind(userId).first<{ n: number }>();
  if ((count?.n ?? 0) >= 30) throw new ApiError('CONFLICT', '收藏夹数量已达上限', 409);
  const duplicate = await db.prepare('SELECT id FROM bookmark_collections WHERE user_id = ? AND name = ?').bind(userId, name).first();
  if (duplicate) throw new ApiError('CONFLICT', '已存在同名收藏夹', 409);
  const id = ulid(now);
  const maxSort = await db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM bookmark_collections WHERE user_id = ?').bind(userId).first<{ m: number }>();
  await db
    .prepare('INSERT INTO bookmark_collections (id, user_id, name, icon, sort_order, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)')
    .bind(id, userId, name, icon, (maxSort?.m ?? 0) + 1, now, now)
    .run();
  return { id, name, icon, sort_order: (maxSort?.m ?? 0) + 1, is_default: false, repo_count: 0, created_at: isoFromMs(now) };
}

export async function updateCollection(db: Db, userId: string, id: string, body: { name?: unknown; sort_order?: unknown }, now: number = nowMs()): Promise<Record<string, unknown>> {
  const current = await db.prepare('SELECT * FROM bookmark_collections WHERE id = ? AND user_id = ?').bind(id, userId).first<CollectionRow>();
  if (!current) throw new ApiError('NOT_FOUND', '收藏夹不存在', 404);
  let name = current.name;
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || body.name.trim().length < 1 || body.name.trim().length > 30) throw new ApiError('INVALID_REQUEST', '收藏夹名称长度需为 1~30 个字符', 400);
    name = body.name.trim();
    const duplicate = await db.prepare('SELECT id FROM bookmark_collections WHERE user_id = ? AND name = ? AND id <> ?').bind(userId, name, id).first();
    if (duplicate) throw new ApiError('CONFLICT', '已存在同名收藏夹', 409);
  }
  let sortOrder = current.sort_order;
  if (body.sort_order !== undefined) {
    const value = Number(body.sort_order);
    if (!Number.isFinite(value)) throw new ApiError('INVALID_REQUEST', 'sort_order 必须为数字', 400);
    sortOrder = Math.trunc(value);
  }
  await db.prepare('UPDATE bookmark_collections SET name = ?, sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ?').bind(name, sortOrder, now, id, userId).run();
  return { id, name, icon: current.icon, sort_order: sortOrder, is_default: Boolean(current.is_default), created_at: isoFromMs(current.created_at) };
}

export async function deleteCollection(db: Db, userId: string, id: string): Promise<void> {
  const current = await db.prepare('SELECT * FROM bookmark_collections WHERE id = ? AND user_id = ?').bind(id, userId).first<CollectionRow>();
  if (!current) throw new ApiError('NOT_FOUND', '收藏夹不存在', 404);
  if (current.is_default) throw new ApiError('FORBIDDEN', '默认收藏夹不可删除', 403);
  await db.prepare('DELETE FROM bookmark_collections WHERE id = ? AND user_id = ?').bind(id, userId).run();
}

export async function setBookmarks(db: Db, userId: string, repoId: string, body: { collection_ids?: unknown }, now: number = nowMs()): Promise<Record<string, unknown>> {
  if (!Array.isArray(body.collection_ids)) throw new ApiError('INVALID_REQUEST', 'collection_ids 必须为数组', 400);
  const ids = [...new Set(body.collection_ids.filter((item): item is string => typeof item === 'string' && item.length > 0))];
  if (ids.length === 0) throw new ApiError('INVALID_REQUEST', '至少选择一个收藏夹', 400);
  if (ids.length > 30) throw new ApiError('INVALID_REQUEST', '收藏夹数量超出限制', 400);
  const repo = await db.prepare('SELECT id FROM repositories WHERE id = ? AND deleted_at IS NULL').bind(repoId).first<{ id: string }>();
  if (!repo) throw new ApiError('NOT_FOUND', '项目不存在或已下架', 404);
  const owned = await db.prepare('SELECT id FROM bookmark_collections WHERE user_id = ?').bind(userId).all<{ id: string }>();
  const ownedIds = new Set(owned.results.map((row) => row.id));
  for (const id of ids) {
    if (!ownedIds.has(id)) throw new ApiError('FORBIDDEN', '收藏夹不存在或不属于当前用户', 403);
  }
  const statements = [db.prepare('DELETE FROM user_bookmarks WHERE user_id = ? AND repo_id = ?').bind(userId, repoId)];
  for (const collectionId of ids) {
    statements.push(
      db
        .prepare('INSERT INTO user_bookmarks (user_id, repo_id, collection_id, note, created_at) VALUES (?, ?, ?, NULL, ?)')
        .bind(userId, repoId, collectionId, now),
    );
  }
  await db.batch(statements);
  return { repo_id: repoId, collection_ids: ids };
}

export async function removeBookmark(db: Db, userId: string, repoId: string, collectionId: string | null): Promise<{ removed: number }> {
  if (collectionId) {
    const result = await db.prepare('DELETE FROM user_bookmarks WHERE user_id = ? AND repo_id = ? AND collection_id = ?').bind(userId, repoId, collectionId).run();
    return { removed: result.meta.changes ?? 0 };
  }
  const result = await db.prepare('DELETE FROM user_bookmarks WHERE user_id = ? AND repo_id = ?').bind(userId, repoId).run();
  return { removed: result.meta.changes ?? 0 };
}

export async function listBookmarks(
  db: Db,
  userId: string,
  options: { collectionId?: string | null; sort?: string | null; cursor?: string | null; limit?: number | null },
  now: number = nowMs(),
): Promise<{ items: FeedCard[]; cursor: string | null; has_more: boolean }> {
  const sort = options.sort ?? 'created';
  if (sort !== 'created' && sort !== 'stars') throw new ApiError('INVALID_REQUEST', 'sort 仅支持 created/stars', 400);
  const limit = Math.max(1, Math.min(Number(options.limit ?? 20) || 20, MAX_FEED_LIMIT));
  const signature = `bookmarks|${userId}|${options.collectionId ?? ''}|${sort}`;
  const decoded = decodeCursor(options.cursor);
  if (options.cursor && !decoded) throw new ApiError('INVALID_REQUEST', 'cursor 无效', 400);
  if (decoded && decoded.k !== signature) throw new ApiError('INVALID_REQUEST', 'cursor 与当前筛选条件不匹配', 400);
  const offset = decoded?.o ?? 0;
  const params: unknown[] = [userId];
  let collectionFilter = '';
  if (options.collectionId) {
    const owned = await db.prepare('SELECT id FROM bookmark_collections WHERE id = ? AND user_id = ?').bind(options.collectionId, userId).first();
    if (!owned) throw new ApiError('NOT_FOUND', '收藏夹不存在', 404);
    collectionFilter = ' AND ub.collection_id = ?';
    params.push(options.collectionId);
  }
  const order = sort === 'stars' ? 'ORDER BY sub.stars DESC, sub.repo_id ASC' : 'ORDER BY sub.row_created_at DESC, sub.repo_id ASC';
  const rows = await db
    .prepare(
      `SELECT * FROM (
         SELECT ${CARD_SELECT}, r.language, MAX(ub.created_at) OVER (PARTITION BY ub.repo_id) AS row_created_at
         FROM user_bookmarks ub
         JOIN feed_pool fp ON fp.repo_id = ub.repo_id
         JOIN repositories r ON r.id = fp.repo_id AND r.deleted_at IS NULL
         LEFT JOIN topics c ON c.slug = fp.category_slug
         LEFT JOIN project_images pi ON pi.id = fp.cover_image_id
         WHERE ub.user_id = ?${collectionFilter}
       ) sub
       GROUP BY sub.repo_id
       ${order} LIMIT ? OFFSET ?`,
    )
    .bind(...params, limit + 1, offset)
    .all<CardRow & { language: string | null; row_created_at: number }>();
  const hasMore = rows.results.length > limit;
  const items = rows.results.slice(0, limit).map((row) => cardRowWithLanguage(row, now));
  const nextCursor = hasMore ? encodeCursor({ v: 1, o: offset + limit, k: signature }) : null;
  return { items, cursor: nextCursor, has_more: hasMore };
}

export async function listLikedCards(db: Db, userId: string, now: number = nowMs()): Promise<FeedCard[]> {
  const rows = await db
    .prepare(
      `SELECT ${CARD_SELECT}, r.language ${CARD_FROM}
       JOIN user_likes ul ON ul.repo_id = fp.repo_id AND ul.user_id = ?
       ORDER BY ul.created_at DESC LIMIT 50`,
    )
    .bind(userId)
    .all<CardRow & { language: string | null }>();
  return rows.results.map((row) => cardRowWithLanguage(row, now));
}

export async function setLike(db: Db, userId: string, repoId: string, liked: boolean, now: number = nowMs()): Promise<{ liked: boolean }> {
  if (liked) {
    const repo = await db.prepare('SELECT id FROM repositories WHERE id = ? AND deleted_at IS NULL').bind(repoId).first();
    if (!repo) throw new ApiError('NOT_FOUND', '项目不存在或已下架', 404);
    await db.prepare('INSERT OR IGNORE INTO user_likes (user_id, repo_id, created_at) VALUES (?, ?, ?)').bind(userId, repoId, now).run();
  } else {
    await db.prepare('DELETE FROM user_likes WHERE user_id = ? AND repo_id = ?').bind(userId, repoId).run();
  }
  return { liked };
}

export async function setFollow(db: Db, userId: string, repoId: string, followed: boolean, now: number = nowMs()): Promise<{ followed: boolean }> {
  if (followed) {
    const repo = await db.prepare('SELECT id FROM repositories WHERE id = ? AND deleted_at IS NULL').bind(repoId).first();
    if (!repo) throw new ApiError('NOT_FOUND', '项目不存在或已下架', 404);
    await db.prepare('INSERT OR IGNORE INTO user_follows (user_id, repo_id, created_at) VALUES (?, ?, ?)').bind(userId, repoId, now).run();
  } else {
    await db.prepare('DELETE FROM user_follows WHERE user_id = ? AND repo_id = ?').bind(userId, repoId).run();
  }
  return { followed };
}

export async function listFollows(db: Db, userId: string, now: number = nowMs()): Promise<FeedCard[]> {
  const rows = await db
    .prepare(
      `SELECT ${CARD_SELECT}, r.language ${CARD_FROM}
       JOIN user_follows uf ON uf.repo_id = fp.repo_id AND uf.user_id = ?
       ORDER BY uf.created_at DESC LIMIT 100`,
    )
    .bind(userId)
    .all<CardRow & { language: string | null }>();
  return rows.results.map((row) => cardRowWithLanguage(row, now));
}


const INTERACTION_TYPES = new Set(['open', 'read', 'like', 'unlike', 'bookmark', 'unbookmark', 'hide', 'github_click', 'share', 'follow', 'unfollow']);

export async function recordInteractions(db: Db, userId: string, body: Record<string, unknown>, now: number = nowMs()): Promise<{ accepted: number; duplicates: number }> {
  if (!Array.isArray(body.events)) throw new ApiError('INVALID_REQUEST', 'events 必须为数组', 400);
  if (body.events.length === 0) return { accepted: 0, duplicates: 0 };
  if (body.events.length > 50) throw new ApiError('INVALID_REQUEST', '单次最多上报 50 条事件', 400);
  const statements: ReturnType<Db['prepare']>[] = [];
  let valid = 0;
  for (const raw of body.events) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ApiError('INVALID_REQUEST', '事件格式错误', 400);
    const event = raw as Record<string, unknown>;
    const id = typeof event.client_event_id === 'string' ? event.client_event_id.trim() : '';
    const type = typeof event.type === 'string' ? event.type : '';
    if (!id || id.length > 80) throw new ApiError('INVALID_REQUEST', 'client_event_id 无效', 400);
    if (!INTERACTION_TYPES.has(type)) throw new ApiError('INVALID_REQUEST', `不支持的事件类型: ${type}`, 400);
    const repoId = typeof event.repo_id === 'string' && event.repo_id.length <= 80 ? event.repo_id : null;
    const dwell = event.dwell_ms === undefined || event.dwell_ms === null ? null : Math.max(0, Math.min(3_600_000, Math.trunc(Number(event.dwell_ms) || 0)));
    const sourcePage = typeof event.source_page === 'string' ? event.source_page.slice(0, 32) : null;
    const sessionId = typeof event.session_id === 'string' ? event.session_id.slice(0, 64) : null;
    const tsRaw = Number(event.ts);
    const ts = Number.isFinite(tsRaw) && tsRaw > 0 ? Math.min(now + 300_000, Math.max(0, Math.trunc(tsRaw))) : now;
    statements.push(
      db
        .prepare("INSERT OR IGNORE INTO user_interactions (id, user_id, repo_id, event_type, dwell_ms, source_page, session_id, tags_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?)")
        .bind(id, userId, repoId, type, dwell, sourcePage, sessionId, ts),
    );
    valid++;
  }
  const results = await db.batch(statements);
  const accepted = results.reduce((sum, result) => sum + (result.meta.changes ?? 0), 0);
  return { accepted, duplicates: valid - accepted };
}

export async function recordImpressions(db: Db, userId: string, body: Record<string, unknown>, now: number = nowMs()): Promise<{ accepted: number; day_key: string }> {
  const sessionId = typeof body.session_id === 'string' ? body.session_id.slice(0, 64) : '';
  if (!sessionId) throw new ApiError('INVALID_REQUEST', 'session_id 必填', 400);
  if (!Array.isArray(body.items)) throw new ApiError('INVALID_REQUEST', 'items 必须为数组', 400);
  if (body.items.length === 0) return { accepted: 0, day_key: dayKeyUtc(now) };
  if (body.items.length > 50) throw new ApiError('INVALID_REQUEST', '单次最多上报 50 条曝光', 400);
  const day = dayKeyUtc(now);
  const existingRow = await db.prepare('SELECT items_json FROM feed_impressions WHERE user_id = ? AND day_key = ?').bind(userId, day).first<{ items_json: string }>();
  const existing = parseJson<Record<string, unknown>[]>(existingRow?.items_json, []);
  const incoming: Record<string, unknown>[] = [];
  for (const raw of body.items) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.repo_id !== 'string' || !item.repo_id) continue;
    incoming.push({
      repo_id: item.repo_id.slice(0, 80),
      position: Number.isFinite(Number(item.position)) ? Math.max(0, Math.trunc(Number(item.position))) : null,
      rank_reason: Array.isArray(item.rank_reason) ? item.rank_reason.filter((value): value is string => typeof value === 'string').slice(0, 6) : [],
      shown_at: Number.isFinite(Number(item.shown_at)) ? Math.max(0, Math.trunc(Number(item.shown_at))) : now,
      session_id: sessionId,
    });
  }
  if (incoming.length === 0) throw new ApiError('INVALID_REQUEST', 'items 中没有有效曝光项', 400);
  const merged = [...existing, ...incoming].slice(-300);
  await db
    .prepare('INSERT INTO feed_impressions (user_id, day_key, items_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, day_key) DO UPDATE SET items_json = excluded.items_json, updated_at = excluded.updated_at')
    .bind(userId, day, JSON.stringify(merged), now)
    .run();
  return { accepted: incoming.length, day_key: day };
}

export async function getCoverSeed(db: Db, repoId: string): Promise<{ name: string; fullName: string; language: string | null; category: string | null } | null> {
  const row = await db.prepare('SELECT name, full_name, language FROM repositories WHERE id = ?').bind(repoId).first<{ name: string; full_name: string; language: string | null }>();
  if (!row) return null;
  const content = await db.prepare("SELECT category_slug FROM project_contents WHERE repo_id = ? AND status = 'approved' ORDER BY content_version DESC LIMIT 1").bind(repoId).first<{ category_slug: string }>();
  return { name: row.name, fullName: row.full_name, language: row.language, category: content?.category_slug ?? null };
}
