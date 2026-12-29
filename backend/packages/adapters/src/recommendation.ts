import type { Db } from './db.ts';
import type { FeedCard } from '../../domain/src/types.ts';
import { CATEGORIES, CATEGORY_BY_SLUG } from '../../domain/src/config.ts';
import { decodeCursor, encodeCursor } from '../../domain/src/cursor.ts';
import { dayKeyUtc, isoFromMs, nowMs } from '../../domain/src/time.ts';
import { CARD_FROM, CARD_SELECT, cardRowWithLanguage } from './cards.ts';
import type { CardRow } from './cards.ts';
import { parseJson } from './storage.ts';

const POOL_QUERY_LIMIT = 800;
const RECOMMENDATION_VERSION = 'rules_v2';

export type HomeLayout = 'grid' | 'compact' | 'featured' | 'horizontal';

export interface HomeModule {
  id: string;
  title: string;
  subtitle: string;
  layout: HomeLayout;
  items: FeedCard[];
}

export interface HomeCollection {
  slug: string;
  title: string;
  description: string;
  layout: 'horizontal';
  items: FeedCard[];
}

export interface HomeFeedResult {
  modules: HomeModule[];
  collections: HomeCollection[];
  items: FeedCard[];
  cursor: string | null;
  has_more: boolean;
  personalization: 'personalized' | 'cold_start';
  generated_at: string;
  algorithms: { personalization: string; ranking: string };
}

interface PoolRow extends CardRow {
  language: string | null;
  growth_score: number;
  star_delta_7d: number;
  stars_7d_ago: number | null;
  first_published_at: number | null;
  owner_login: string;
  repo_created_at: number | null;
  repo_pushed_at: number | null;
  first_seen_at: number;
}

interface PoolCandidate {
  repoId: string;
  owner: string;
  category: string;
  topics: string[];
  stars: number;
  forks: number;
  language: string | null;
  quality: number;
  popularity: number;
  growth: number;
  starDelta7d: number;
  publishedAt: number;
  firstPublishedAt: number;
  repoCreatedAt: number | null;
  repoPushedAt: number | null;
  firstSeenAt: number;
  lifecycle: string;
  card: FeedCard;
}

interface UserSignals {
  hasSignals: boolean;
  personalized: boolean;
  weights: { interest: number; popularity: number; discovery: number };
  interestWeights: Map<string, number>;
  topCategories: Set<string>;
  hidden: Set<string>;
  consumed: Set<string>;
  exposureCount: Map<string, number>;
  lastExposureAt: Map<string, number>;
}

function emptySignals(): UserSignals {
  return {
    hasSignals: false,
    personalized: true,
    weights: { interest: 0.5, popularity: 0.3, discovery: 0.2 },
    interestWeights: new Map(),
    topCategories: new Set(),
    hidden: new Set(),
    consumed: new Set(),
    exposureCount: new Map(),
    lastExposureAt: new Map(),
  };
}

function categoryForTopic(topic: string): string | null {
  const normalized = topic.trim().toLowerCase();
  if (!normalized) return null;
  if (CATEGORY_BY_SLUG[normalized]) return normalized;
  for (const category of CATEGORIES) {
    if (category.topics.includes(normalized)) return category.slug;
  }
  return normalized;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function normalizeWeights(weights: { interest: number; popularity: number; discovery: number }): { interest: number; popularity: number; discovery: number } {
  const total = weights.interest + weights.popularity + weights.discovery;
  if (!Number.isFinite(total) || total <= 0) return { interest: 0.5, popularity: 0.3, discovery: 0.2 };
  return { interest: weights.interest / total, popularity: weights.popularity / total, discovery: weights.discovery / total };
}

function bucketFor(now: number): number {
  return Math.floor(now / (6 * 3_600_000));
}

function stableNoise(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 1000 / 1000;
}

async function loadUserSignals(db: Db, userId: string | null, now: number): Promise<UserSignals> {
  const signals = emptySignals();
  if (!userId) return signals;
  const prefs = await db
    .prepare('SELECT weights_json, onboarding_topics_json, personalized FROM user_preferences WHERE user_id = ?')
    .bind(userId)
    .first<{ weights_json: string; onboarding_topics_json: string; personalized: number }>();
  if (prefs) {
    const rawWeights = parseJson<Record<string, unknown>>(prefs.weights_json, {});
    signals.weights = {
      interest: Number.isFinite(Number(rawWeights.interest)) ? clamp01(Number(rawWeights.interest)) : 0.5,
      popularity: Number.isFinite(Number(rawWeights.popularity)) ? clamp01(Number(rawWeights.popularity)) : 0.3,
      discovery: Number.isFinite(Number(rawWeights.discovery)) ? clamp01(Number(rawWeights.discovery)) : 0.2,
    };
    signals.personalized = Boolean(prefs.personalized);
    for (const topic of parseJson<string[]>(prefs.onboarding_topics_json, [])) {
      const cat = categoryForTopic(topic);
      signals.interestWeights.set(topic.toLowerCase(), 1);
      if (cat && CATEGORY_BY_SLUG[cat]) {
        signals.interestWeights.set(cat, Math.max(signals.interestWeights.get(cat) ?? 0, 0.9));
        signals.topCategories.add(cat);
      }
      signals.hasSignals = true;
    }
  }
  const interests = (
    await db
      .prepare('SELECT topic_key, score, explicit FROM user_interests WHERE user_id = ? AND removed = 0 ORDER BY score DESC LIMIT 60')
      .bind(userId)
      .all<{ topic_key: string; score: number; explicit: number }>()
  ).results;
  for (const row of interests) {
    const key = row.topic_key.toLowerCase();
    const value = Math.max(0, Math.min(2, Number(row.score ?? 0)));
    if (value <= 0) continue;
    signals.interestWeights.set(key, Math.max(signals.interestWeights.get(key) ?? 0, Math.min(1, value)));
    const cat = categoryForTopic(key);
    if (cat && CATEGORY_BY_SLUG[cat]) {
      signals.interestWeights.set(cat, Math.max(signals.interestWeights.get(cat) ?? 0, Math.min(1, value * 0.85)));
      signals.topCategories.add(cat);
    }
    signals.hasSignals = true;
  }

  const interactions = (
    await db
      .prepare(
        `SELECT ui.repo_id, ui.event_type, ui.created_at, fp.category_slug, fp.topics_json
         FROM user_interactions ui LEFT JOIN feed_pool fp ON fp.repo_id = ui.repo_id
         WHERE ui.user_id = ? AND ui.created_at >= ? ORDER BY ui.created_at DESC LIMIT 600`,
      )
      .bind(userId, now - 120 * 86_400_000)
      .all<{ repo_id: string | null; event_type: string; created_at: number; category_slug: string | null; topics_json: string | null }>()
  ).results;
  const behaviorDeltas = new Map<string, number>();
  const addAffinity = (key: string, delta: number) => {
    behaviorDeltas.set(key, (behaviorDeltas.get(key) ?? 0) + delta);
  };
  for (const row of interactions) {
    const days = Math.max(0, (now - Number(row.created_at)) / 86_400_000);
    const decay = Math.exp(-days / 45);
    if (row.event_type === 'hide') {
      if (row.repo_id && now - Number(row.created_at) <= 180 * 86_400_000) signals.hidden.add(row.repo_id);
      if (row.category_slug) addAffinity(row.category_slug, -0.35 * decay);
      signals.hasSignals = true;
      continue;
    }
    if (row.repo_id && ['open', 'read', 'github_click'].includes(row.event_type)) {
      const prev = signals.lastExposureAt.get(row.repo_id) ?? 0;
      signals.lastExposureAt.set(row.repo_id, Math.max(prev, Number(row.created_at)));
    }
    if (row.repo_id && ['like', 'bookmark', 'follow'].includes(row.event_type)) {
      signals.consumed.add(row.repo_id);
      signals.hasSignals = true;
    }
    const weights: Record<string, number> = {
      bookmark: 0.9,
      like: 0.9,
      follow: 0.8,
      open: 0.25,
      read: 0.35,
      github_click: 0.35,
      share: 0.4,
      unbookmark: -0.5,
      unlike: -0.5,
      unfollow: -0.6,
    };
    const base = weights[row.event_type];
    if (!base) continue;
    signals.hasSignals = true;
    if (row.category_slug) addAffinity(row.category_slug, base * decay);
    const topics = parseJson<string[]>(row.topics_json ?? '[]', []);
    for (const topic of topics.slice(0, 6)) addAffinity(topic.toLowerCase(), base * decay * 0.5);
  }
  for (const [key, delta] of behaviorDeltas) {
    if (Math.abs(delta) < 0.01) continue;
    const cat = categoryForTopic(key);
    if (cat && CATEGORY_BY_SLUG[cat] && delta > 0) signals.topCategories.add(cat);
    const current = signals.interestWeights.get(key) ?? 0;
    signals.interestWeights.set(key, clamp01(current + delta));
  }

  const likedRows = (
    await db
      .prepare('SELECT ul.repo_id, fp.category_slug, fp.topics_json FROM user_likes ul LEFT JOIN feed_pool fp ON fp.repo_id = ul.repo_id WHERE ul.user_id = ?')
      .bind(userId)
      .all<{ repo_id: string; category_slug: string | null; topics_json: string | null }>()
  ).results;
  for (const row of likedRows) {
    signals.consumed.add(row.repo_id);
    signals.hasSignals = true;
    if (row.category_slug) signals.interestWeights.set(row.category_slug, clamp01((signals.interestWeights.get(row.category_slug) ?? 0) + 0.35));
  }
  const bookmarkRows = (
    await db
      .prepare('SELECT ub.repo_id, fp.category_slug, fp.topics_json FROM user_bookmarks ub LEFT JOIN feed_pool fp ON fp.repo_id = ub.repo_id WHERE ub.user_id = ?')
      .bind(userId)
      .all<{ repo_id: string; category_slug: string | null; topics_json: string | null }>()
  ).results;
  for (const row of bookmarkRows) {
    signals.consumed.add(row.repo_id);
    signals.hasSignals = true;
    if (row.category_slug) signals.interestWeights.set(row.category_slug, clamp01((signals.interestWeights.get(row.category_slug) ?? 0) + 0.35));
  }
  const followRows = (
    await db
      .prepare('SELECT uf.repo_id, fp.category_slug, fp.topics_json FROM user_follows uf LEFT JOIN feed_pool fp ON fp.repo_id = uf.repo_id WHERE uf.user_id = ?')
      .bind(userId)
      .all<{ repo_id: string; category_slug: string | null; topics_json: string | null }>()
  ).results;
  for (const row of followRows) {
    signals.consumed.add(row.repo_id);
    signals.hasSignals = true;
    if (row.category_slug) signals.interestWeights.set(row.category_slug, clamp01((signals.interestWeights.get(row.category_slug) ?? 0) + 0.3));
  }

  const exposures = (
    await db
      .prepare('SELECT repo_id, COUNT(*) AS n, MAX(shown_at) AS last_at FROM feed_exposures WHERE user_id = ? AND shown_at >= ? GROUP BY repo_id')
      .bind(userId, now - 14 * 86_400_000)
      .all<{ repo_id: string; n: number; last_at: number }>()
  ).results;
  for (const row of exposures) {
    signals.exposureCount.set(row.repo_id, Number(row.n ?? 0));
    signals.lastExposureAt.set(row.repo_id, Math.max(signals.lastExposureAt.get(row.repo_id) ?? 0, Number(row.last_at ?? 0)));
  }
  return signals;
}

const POOL_EXTRA_COLUMNS = `
  r.language, fp.growth_score, fp.star_delta_7d, fp.stars_7d_ago,
  COALESCE(fp.first_published_at, fp.published_at) AS first_published_at,
  r.owner_login AS owner_login, r.repo_created_at, r.repo_pushed_at, r.first_seen_at
`;

function toPoolCandidate(row: PoolRow, now: number): PoolCandidate {
  const firstPublished = Number(row.first_published_at ?? row.published_at ?? now);
  const card = cardRowWithLanguage(row, now);
  return {
    repoId: row.repo_id,
    owner: String(row.owner_login ?? row.full_name.split('/')[0] ?? ''),
    category: row.category_slug,
    topics: parseJson<string[]>(row.topics_json, []).map((topic) => topic.toLowerCase()),
    stars: Number(row.stars ?? 0),
    forks: Number(row.forks ?? 0),
    language: row.language,
    quality: Number(row.quality_score ?? 0),
    popularity: Number(row.popularity_score ?? 0),
    growth: Number(row.growth_score ?? 0),
    starDelta7d: Number(row.star_delta_7d ?? 0),
    publishedAt: Number(row.published_at ?? firstPublished),
    firstPublishedAt: firstPublished,
    repoCreatedAt: row.repo_created_at,
    repoPushedAt: row.repo_pushed_at,
    firstSeenAt: Number(row.first_seen_at ?? firstPublished),
    lifecycle: row.lifecycle,
    card,
  };
}

async function loadPoolCandidates(
  db: Db,
  options: { category?: string | null; language?: string | null; signals: UserSignals },
  now: number,
): Promise<PoolCandidate[]> {
  const baseFilters = ["r.deleted_at IS NULL", 'r.archived = 0', 'fp.repo_id IS NOT NULL', "COALESCE(r.candidate_status, 'recommended') <> 'archived'"];
  const baseParams: unknown[] = [];
  if (options.category) {
    baseFilters.push('fp.category_slug = ?');
    baseParams.push(options.category);
  }
  if (options.language) {
    baseFilters.push('r.language = ? COLLATE NOCASE');
    baseParams.push(options.language);
  }
  const whereSql = baseFilters.join(' AND ');
  const countRow = await db
    .prepare(`SELECT COUNT(*) AS n FROM feed_pool fp JOIN repositories r ON r.id = fp.repo_id WHERE ${whereSql}`)
    .bind(...baseParams)
    .first<{ n: number }>();
  const total = Number(countRow?.n ?? 0);
  const rowsById = new Map<string, PoolRow>();
  const addRows = (rows: PoolRow[]) => {
    for (const row of rows) rowsById.set(row.repo_id, row);
  };
  if (total <= POOL_QUERY_LIMIT) {
    const rows = await db
      .prepare(`SELECT ${CARD_SELECT}, ${POOL_EXTRA_COLUMNS} ${CARD_FROM} WHERE ${whereSql} ORDER BY fp.quality_score DESC, fp.popularity_score DESC, fp.published_at DESC LIMIT ${POOL_QUERY_LIMIT}`)
      .bind(...baseParams)
      .all<PoolRow>();
    addRows(rows.results);
  } else {
    const recall = async (extra: string, params: unknown[], orderBy: string, limit: number) => {
      const rows = await db
        .prepare(`SELECT ${CARD_SELECT}, ${POOL_EXTRA_COLUMNS} ${CARD_FROM} WHERE ${whereSql}${extra} ${orderBy} LIMIT ?`)
        .bind(...baseParams, ...params, limit)
        .all<PoolRow>();
      addRows(rows.results);
    };
    await recall('', [], 'ORDER BY fp.quality_score DESC, fp.published_at DESC', 180);
    await recall('', [], 'ORDER BY fp.growth_score DESC, fp.popularity_score DESC, fp.published_at DESC', 120);
    await recall('', [], 'ORDER BY fp.published_at DESC, fp.quality_score DESC', 120);
    await recall('', [], 'ORDER BY fp.popularity_score DESC, fp.quality_score DESC', 100);
    await recall(' AND (fp.lifecycle = ? OR r.repo_created_at >= ? OR COALESCE(fp.first_published_at, fp.published_at) >= ?)', ['emerging', now - 90 * 86_400_000, now - 21 * 86_400_000], 'ORDER BY fp.quality_score DESC, fp.growth_score DESC', 120);
    await recall(' AND fp.stars <= 1000', [], 'ORDER BY fp.quality_score DESC, fp.growth_score DESC', 100);
    const interestCategories = [...options.signals.topCategories].filter((slug) => CATEGORY_BY_SLUG[slug]);
    if (interestCategories.length > 0) {
      const placeholders = interestCategories.map(() => '?').join(', ');
      await recall(` AND fp.category_slug IN (${placeholders})`, interestCategories, 'ORDER BY fp.quality_score DESC, fp.published_at DESC', 120);
    }
  }
  return [...rowsById.values()].map((row) => toPoolCandidate(row, now));
}

function affinityFor(candidate: PoolCandidate, signals: UserSignals): number {
  if (!signals.personalized) return 0;
  let value = 0;
  const categoryWeight = signals.interestWeights.get(candidate.category) ?? 0;
  value = Math.max(value, categoryWeight);
  for (const topic of candidate.topics) {
    const w = signals.interestWeights.get(topic) ?? 0;
    if (w > 0) value = Math.max(value, w * 0.85);
  }
  return clamp01(value);
}

function exposurePenalty(candidate: PoolCandidate, signals: UserSignals, now: number): number {
  const count = signals.exposureCount.get(candidate.repoId) ?? 0;
  const lastAt = signals.lastExposureAt.get(candidate.repoId) ?? 0;
  let penalty = Math.min(24, count * 7);
  if (lastAt > 0) {
    const hours = (now - lastAt) / 3_600_000;
    if (hours <= 24) penalty += 12;
    else if (hours <= 72) penalty += 7;
    else if (hours <= 168) penalty += 3;
  }
  return penalty;
}

function baseScore(candidate: PoolCandidate, signals: UserSignals, now: number): number {
  const quality = candidate.quality / 100;
  const popularity = candidate.popularity / 100;
  const growth = candidate.growth / 100;
  const freshDays = Math.max(0, (now - Math.min(candidate.publishedAt, candidate.firstPublishedAt)) / 86_400_000);
  const fresh = freshDays <= 7 ? 1 : freshDays <= 30 ? 0.75 : freshDays <= 90 ? 0.45 : 0.15;
  const ageDays = candidate.repoCreatedAt ? Math.max(0, (now - candidate.repoCreatedAt) / 86_400_000) : 3650;
  const newness = ageDays <= 90 || freshDays <= 21 ? 1 : ageDays <= 180 ? 0.6 : 0.1;
  const affinity = affinityFor(candidate, signals);
  const w = normalizeWeights(signals.weights);
  const interestPart = signals.personalized ? affinity : 0;
  const score =
    100 *
    ((w.interest * (0.45 * interestPart + 0.25 * quality + 0.15 * popularity + 0.15 * fresh)
      + w.popularity * (0.45 * popularity + 0.35 * growth + 0.2 * quality)
      + w.discovery * (0.45 * quality + 0.25 * fresh + 0.2 * newness + 0.1 * growth)) );
  return score;
}

type ScoreMode = 'for_you' | 'trending' | 'emerging' | 'hidden_gem' | 'explore' | 'continuation';

function scoreCandidate(candidate: PoolCandidate, signals: UserSignals, now: number, mode: ScoreMode, bucket: number, userId: string | null): number {
  const quality = candidate.quality / 100;
  const popularity = candidate.popularity / 100;
  const growth = candidate.growth / 100;
  const freshDays = Math.max(0, (now - Math.min(candidate.publishedAt, candidate.firstPublishedAt)) / 86_400_000);
  const fresh = freshDays <= 7 ? 1 : freshDays <= 30 ? 0.75 : freshDays <= 90 ? 0.45 : 0.15;
  const ageDays = candidate.repoCreatedAt ? Math.max(0, (now - candidate.repoCreatedAt) / 86_400_000) : 3650;
  const newness = ageDays <= 90 || freshDays <= 21 ? 1 : ageDays <= 180 ? 0.6 : 0.1;
  const affinity = affinityFor(candidate, signals);
  const exposure = exposurePenalty(candidate, signals, now);
  const noise = stableNoise(`${candidate.repoId}|${userId ?? 'anon'}|${bucket}`) * 3;
  const w = normalizeWeights(signals.weights);
  const interestWeight = signals.personalized ? w.interest : 0;
  const consumedPenalty = signals.consumed.has(candidate.repoId) ? 35 : 0;
  let score: number;
  if (mode === 'trending') {
    score = 100 * (0.52 * growth + 0.24 * popularity + 0.14 * quality + 0.1 * fresh) + 10 * affinity * interestWeight;
  } else if (mode === 'emerging') {
    score = 100 * (0.4 * quality + 0.27 * growth + 0.18 * fresh + 0.15 * newness) + 10 * affinity * interestWeight;
  } else if (mode === 'hidden_gem') {
    const lowStarBonus = candidate.stars <= 200 ? 1 : candidate.stars <= 500 ? 0.75 : 0.35;
    score = 100 * (0.58 * quality + 0.18 * growth + 0.14 * lowStarBonus + 0.1 * fresh) + 8 * affinity * interestWeight;
  } else if (mode === 'explore') {
    const outsideInterests = signals.topCategories.size > 0 && !signals.topCategories.has(candidate.category) ? 1 : 0;
    const lowFamiliarity = 1 - popularity * 0.6;
    score = 100 * (0.46 * quality + 0.22 * fresh + 0.16 * growth + 0.16 * lowFamiliarity) + 22 * outsideInterests;
  } else if (mode === 'continuation') {
    score = baseScore(candidate, signals, now);
  } else {
    score = baseScore(candidate, signals, now) + 10 * affinity * interestWeight + 4 * fresh;
  }
  return score - exposure - consumedPenalty + noise;
}

function isEmergingCandidate(candidate: PoolCandidate, now: number): boolean {
  const ageDays = candidate.repoCreatedAt ? (now - candidate.repoCreatedAt) / 86_400_000 : 3650;
  const firstPublishedAge = (now - candidate.firstPublishedAt) / 86_400_000;
  return candidate.lifecycle === 'emerging' || ageDays <= 90 || firstPublishedAge <= 21;
}

function isHiddenGemCandidate(candidate: PoolCandidate): boolean {
  return candidate.stars <= 1000 && candidate.quality >= 52 && candidate.lifecycle !== 'archived';
}

function diversify(candidates: PoolCandidate[], signals: UserSignals, now: number, mode: ScoreMode, bucket: number, userId: string | null, limit: number, options: { maxPerCategory?: number; maxPerOwner?: number } = {}): PoolCandidate[] {
  const scored = candidates
    .filter((candidate) => !signals.hidden.has(candidate.repoId))
    .map((candidate) => ({ candidate, score: scoreCandidate(candidate, signals, now, mode, bucket, userId) }))
    .sort((a, b) => b.score - a.score || b.candidate.quality - a.candidate.quality || a.candidate.repoId.localeCompare(b.candidate.repoId));
  const maxPerCategory = options.maxPerCategory ?? Math.max(2, Math.ceil(limit * 0.4));
  const maxPerOwner = options.maxPerOwner ?? 2;
  const out: PoolCandidate[] = [];
  const categoryCount = new Map<string, number>();
  const ownerCount = new Map<string, number>();
  const deferred: { candidate: PoolCandidate; score: number }[] = [];
  let lastCategory: string | null = null;
  const tryTake = (entry: { candidate: PoolCandidate; score: number }, enforceAdjacency: boolean): boolean => {
    const c = entry.candidate;
    if ((categoryCount.get(c.category) ?? 0) >= maxPerCategory) return false;
    if ((ownerCount.get(c.owner.toLowerCase()) ?? 0) >= maxPerOwner) return false;
    if (enforceAdjacency && lastCategory && c.category === lastCategory && categoryCount.size > 1) return false;
    out.push(c);
    categoryCount.set(c.category, (categoryCount.get(c.category) ?? 0) + 1);
    ownerCount.set(c.owner.toLowerCase(), (ownerCount.get(c.owner.toLowerCase()) ?? 0) + 1);
    lastCategory = c.category;
    return true;
  };
  for (const entry of scored) {
    if (out.length >= limit) break;
    if (!tryTake(entry, true)) deferred.push(entry);
  }
  for (const entry of deferred) {
    if (out.length >= limit) break;
    tryTake(entry, false);
  }
  return out;
}

function cardWithReasons(candidate: PoolCandidate, reasons: string[], now: number): FeedCard {
  const card = { ...candidate.card, rank_reason: reasons.slice(0, 6) };
  void now;
  return card;
}

function buildModules(
  candidates: PoolCandidate[],
  signals: UserSignals,
  now: number,
  bucket: number,
  userId: string | null,
): { modules: HomeModule[]; collections: HomeCollection[]; used: Set<string> } {
  const used = new Set<string>();
  const available = candidates.filter((candidate) => !signals.hidden.has(candidate.repoId) && !signals.consumed.has(candidate.repoId));
  const moduleSpecs: { id: string; title: string; subtitle: string; layout: HomeLayout; mode: ScoreMode; min: number; limit: number; reasons: string[]; filter?: (candidate: PoolCandidate) => boolean }[] = [
    {
      id: 'for_you',
      title: '为你发现',
      subtitle: signals.hasSignals ? '结合你的兴趣与行为动态推荐' : '综合质量与近期新鲜度推荐',
      layout: 'grid',
      mode: 'for_you',
      min: 3,
      limit: 10,
      reasons: ['for_you', 'personalized'],
    },
    {
      id: 'trending',
      title: '正在快速增长',
      subtitle: '关注近期 Star 增长与活跃度，而非累计热度',
      layout: 'compact',
      mode: 'trending',
      min: 3,
      limit: 8,
      reasons: ['trending', 'growth'],
      filter: (candidate) => candidate.growth >= 20 || candidate.starDelta7d > 0,
    },
    {
      id: 'just_discovered',
      title: '刚刚发现',
      subtitle: '新进入推荐池的优质开源项目',
      layout: 'featured',
      mode: 'emerging',
      min: 2,
      limit: 8,
      reasons: ['just_discovered', 'new'],
      filter: (candidate) => isEmergingCandidate(candidate, now),
    },
    {
      id: 'hidden_gems',
      title: '冷门宝藏',
      subtitle: 'Star 不多但文档与实用性出色的项目',
      layout: 'grid',
      mode: 'hidden_gem',
      min: 2,
      limit: 6,
      reasons: ['hidden_gem'],
      filter: (candidate) => isHiddenGemCandidate(candidate),
    },
    {
      id: 'explore',
      title: '探索更多',
      subtitle: signals.topCategories.size > 0 ? '走出兴趣舒适区，发现新的领域' : '跨领域发现不同类型的开源项目',
      layout: 'grid',
      mode: 'explore',
      min: 2,
      limit: 8,
      reasons: ['explore', 'cross_domain'],
    },
  ];
  const order = signals.hasSignals && (signals.topCategories.size > 0 || (signals.interestWeights.size > 0))
    ? ['for_you', 'trending', 'just_discovered', 'hidden_gems', 'explore']
    : ['trending', 'for_you', 'just_discovered', 'hidden_gems', 'explore'];
  if (signals.weights.discovery >= Math.max(signals.weights.interest, signals.weights.popularity)) {
    const idx = order.indexOf('explore');
    if (idx > 1) {
      order.splice(idx, 1);
      order.splice(1, 0, 'explore');
    }
  }
  const modules: HomeModule[] = [];
  for (const id of order) {
    const spec = moduleSpecs.find((item) => item.id === id);
    if (!spec) continue;
    const pool = available.filter((candidate) => !used.has(candidate.repoId) && (!spec.filter || spec.filter(candidate)));
    const picked = diversify(pool, signals, now, spec.mode, bucket, userId, spec.limit);
    if (picked.length < spec.min) continue;
    for (const candidate of picked) used.add(candidate.repoId);
    const items = picked.map((candidate) => {
      const extra = spec.mode === 'trending' && candidate.starDelta7d > 0 ? `growth:+${candidate.starDelta7d}` : spec.mode === 'for_you' && affinityFor(candidate, signals) > 0.2 ? `interest:${candidate.category}` : null;
      return cardWithReasons(candidate, extra ? [...spec.reasons, extra] : spec.reasons, now);
    });
    modules.push({ id: spec.id, title: spec.title, subtitle: spec.subtitle, layout: spec.layout, items });
  }

  const remaining = available.filter((candidate) => !used.has(candidate.repoId));
  const collectionSpecs: { slug: string; title: string; description: string; filter: (candidate: PoolCandidate) => boolean; limit: number }[] = [
    {
      slug: 'weekly_picks',
      title: '本周值得关注',
      description: '最近进入推荐池且综合质量较高的项目',
      filter: (candidate) => now - candidate.firstPublishedAt <= 21 * 86_400_000 && candidate.quality >= 55,
      limit: 8,
    },
    {
      slug: 'rising_tools',
      title: '新兴开发与效率工具',
      description: '近期出现、增长较快的开发与效率工具',
      filter: (candidate) => ['developer-tools', 'productivity', 'automation', 'design'].includes(candidate.category) && isEmergingCandidate(candidate, now),
      limit: 8,
    },
    {
      slug: 'indie_projects',
      title: '独立开发与冷门宝藏',
      description: 'Star 规模不大但质量扎实的项目',
      filter: (candidate) => candidate.stars <= 2000 && candidate.quality >= 52,
      limit: 8,
    },
    {
      slug: 'selfhosted_picks',
      title: '高质量自托管与基础设施',
      description: '可以自己部署运行的服务与基础设施工具',
      filter: (candidate) => ['self-hosted', 'infrastructure', 'networking', 'database', 'system-tools'].includes(candidate.category) && candidate.quality >= 50,
      limit: 8,
    },
    {
      slug: 'productivity_picks',
      title: '值得收藏的效率工具',
      description: '文档完整、维护活跃的效率与自动化工具',
      filter: (candidate) => ['productivity', 'automation', 'design', 'developer-tools', 'education'].includes(candidate.category) && candidate.quality >= 52,
      limit: 8,
    },
  ];
  const collections: HomeCollection[] = [];
  const collectionUsed = new Set<string>();
  for (const spec of collectionSpecs) {
    if (collections.length >= 3) break;
    const pool = remaining.filter((candidate) => !collectionUsed.has(candidate.repoId) && spec.filter(candidate));
    if (pool.length < 4) continue;
    const picked = diversify(pool, signals, now, 'hidden_gem', bucket, userId, spec.limit, { maxPerCategory: 4 });
    if (picked.length < 4) continue;
    for (const candidate of picked) {
      used.add(candidate.repoId);
      collectionUsed.add(candidate.repoId);
    }
    collections.push({
      slug: spec.slug,
      title: spec.title,
      description: spec.description,
      layout: 'horizontal',
      items: picked.map((candidate) => cardWithReasons(candidate, ['collection', spec.slug], now)),
    });
  }
  return { modules, collections, used };
}

function rankContinuation(candidates: PoolCandidate[], signals: UserSignals, now: number, bucket: number, userId: string | null, limit: number): PoolCandidate[] {
  return diversify(candidates, signals, now, 'continuation', bucket, userId, limit, { maxPerCategory: Math.max(3, Math.ceil(limit * 0.35)), maxPerOwner: 2 });
}

export interface RecommendedFeedQuery {
  channel?: 'recommend' | 'hot' | 'new' | string | null;
  category?: string | null;
  language?: string | null;
  cursor?: string | null;
  limit?: number | null;
  excludeRepoId?: string | null;
}

export async function listRecommendedCards(
  db: Db,
  userId: string | null,
  query: RecommendedFeedQuery,
  now: number = nowMs(),
): Promise<{ items: FeedCard[]; cursor: string | null; has_more: boolean; mode: string; personalization: 'personalized' | 'cold_start' }> {
  const channel = (query.channel ?? 'recommend') as 'recommend' | 'hot' | 'new';
  const limit = Math.max(1, Math.min(Number(query.limit ?? 20) || 20, 50));
  const signature = `${channel}|${query.category ?? ''}|${query.language ?? ''}|${query.excludeRepoId ?? ''}`;
  const decoded = decodeCursor(query.cursor);
  if (query.cursor && !decoded) {
    const { ApiError } = await import('./api-store.ts');
    throw new ApiError('INVALID_REQUEST', 'cursor 无效', 400);
  }
  if (decoded && decoded.k !== signature) {
    const { ApiError } = await import('./api-store.ts');
    throw new ApiError('INVALID_REQUEST', 'cursor 与当前筛选条件不匹配', 400);
  }
  const signals = await loadUserSignals(db, userId, now);
  const cold = !signals.hasSignals || !signals.personalized;
  let candidates = await loadPoolCandidates(db, { category: query.category ?? null, language: query.language ?? null, signals }, now);
  if (query.excludeRepoId) candidates = candidates.filter((candidate) => candidate.repoId !== query.excludeRepoId);
  if (cold) {
    // Preserve deterministic catalog ordering for brand-new / anonymous users while still honoring filters.
    const sorted = [...candidates].sort((a, b) => {
      if (channel === 'hot') return b.popularity - a.popularity || b.stars - a.stars || b.quality - a.quality || a.repoId.localeCompare(b.repoId);
      if (channel === 'new') return b.publishedAt - a.publishedAt || b.quality - a.quality || a.repoId.localeCompare(b.repoId);
      return b.quality - a.quality || b.popularity - a.popularity || a.repoId.localeCompare(b.repoId);
    });
    const offset = decoded?.o ?? 0;
    const page = sorted.slice(offset, offset + limit);
    const hasMore = offset + limit < sorted.length;
    return {
      items: page.map((candidate) => candidate.card),
      cursor: hasMore ? encodeCursor({ v: 1, o: offset + limit, k: signature }) : null,
      has_more: hasMore,
      mode: 'catalog',
      personalization: 'cold_start',
    };
  }
  const bucket = typeof decoded?.b === 'number' ? decoded.b : bucketFor(now);
  const offset = decoded?.o ?? 0;
  const visible = candidates.filter((candidate) => !signals.hidden.has(candidate.repoId));
  const maxNeeded = Math.min(500, visible.length);
  const rankedAll = rankContinuation(visible, signals, now, bucket, userId, maxNeeded);
  const ordered = channel === 'hot'
    ? diversify(visible, signals, now, 'trending', bucket, userId, maxNeeded, { maxPerCategory: Math.ceil(maxNeeded * 0.5), maxPerOwner: 3 })
    : channel === 'new'
      ? diversify(visible.filter((candidate) => isEmergingCandidate(candidate, now)), signals, now, 'emerging', bucket, userId, maxNeeded, { maxPerCategory: Math.ceil(maxNeeded * 0.5), maxPerOwner: 3 })
      : rankedAll;
  const page = ordered.slice(offset, offset + limit);
  const hasMore = offset + limit < ordered.length;
  return {
    items: page.map((candidate) => candidate.card),
    cursor: hasMore ? encodeCursor({ v: 1, o: offset + limit, k: signature, b: bucket }) : null,
    has_more: hasMore,
    mode: 'personalized',
    personalization: 'personalized',
  };
}

export interface HomeFeedQuery {
  category?: string | null;
  language?: string | null;
  cursor?: string | null;
  limit?: number | null;
}

export async function buildHomeFeed(
  db: Db,
  userId: string | null,
  query: HomeFeedQuery,
  now: number = nowMs(),
): Promise<HomeFeedResult> {
  const signature = `home|${query.category ?? ''}|${query.language ?? ''}`;
  const decoded = decodeCursor(query.cursor);
  if (query.cursor && !decoded) {
    const { ApiError } = await import('./api-store.ts');
    throw new ApiError('INVALID_REQUEST', 'cursor 无效', 400);
  }
  if (decoded && decoded.k !== signature) {
    const { ApiError } = await import('./api-store.ts');
    throw new ApiError('INVALID_REQUEST', 'cursor 与当前筛选条件不匹配', 400);
  }
  const limit = Math.max(1, Math.min(Number(query.limit ?? 12) || 12, 30));
  const signals = await loadUserSignals(db, userId, now);
  const candidates = await loadPoolCandidates(db, { category: query.category ?? null, language: query.language ?? null, signals }, now);
  const bucket = typeof decoded?.b === 'number' ? decoded.b : bucketFor(now);
  if (decoded) {
    const excluded = new Set<string>(Array.isArray(decoded.x) ? (decoded.x as unknown[]).filter((value): value is string => typeof value === 'string') : []);
    for (const id of signals.consumed) excluded.add(id);
    const pool = candidates.filter((candidate) => !signals.hidden.has(candidate.repoId) && !excluded.has(candidate.repoId));
    const offset = decoded.o;
    const ranked = rankContinuation(pool, signals, now, bucket, userId, Math.min(500, pool.length));
    const page = ranked.slice(offset, offset + limit);
    const nextExcluded = [...excluded, ...page.map((candidate) => candidate.repoId)];
    const hasMore = offset + limit < ranked.length;
    const cursor = hasMore
      ? encodeCursor({ v: 1, o: offset + limit, k: signature, b: bucket, x: nextExcluded.slice(-80) })
      : null;
    return {
      modules: [],
      collections: [],
      items: page.map((candidate) => candidate.card),
      cursor,
      has_more: hasMore,
      personalization: signals.hasSignals && signals.personalized ? 'personalized' : 'cold_start',
      generated_at: isoFromMs(now) ?? '',
      algorithms: { personalization: RECOMMENDATION_VERSION, ranking: 'multi_channel_diversified' },
    };
  }
  const { modules, collections, used } = buildModules(candidates, signals, now, bucket, userId);
  const continuationPool = candidates.filter((candidate) => !signals.hidden.has(candidate.repoId) && !used.has(candidate.repoId));
  const continuation = rankContinuation(continuationPool, signals, now, bucket, userId, Math.min(500, continuationPool.length));
  const hasMore = continuation.length > 0;
  const cursor = hasMore
    ? encodeCursor({ v: 1, o: 0, k: signature, b: bucket, x: [...used].slice(-80) })
    : null;
  return {
    modules,
    collections,
    items: [],
    cursor,
    has_more: hasMore,
    personalization: signals.hasSignals && signals.personalized ? 'personalized' : 'cold_start',
    generated_at: isoFromMs(now) ?? '',
    algorithms: { personalization: RECOMMENDATION_VERSION, ranking: 'multi_channel_diversified' },
  };
}

export async function applyInteractionSignals(
  db: Db,
  userId: string,
  events: { type: string; repo_id: string | null }[],
  now: number = nowMs(),
): Promise<void> {
  const weights: Record<string, number> = {
    bookmark: 0.6,
    like: 0.6,
    follow: 0.5,
    open: 0.15,
    read: 0.2,
    github_click: 0.2,
    share: 0.25,
    hide: -0.6,
    unbookmark: -0.3,
    unlike: -0.3,
    unfollow: -0.3,
  };
  const statements = [];
  for (const event of events) {
    const delta = weights[event.type];
    if (!delta || !event.repo_id) continue;
    const repo = await db
      .prepare(
        `SELECT COALESCE(fp.category_slug, q.category_slug) AS category_slug, COALESCE(fp.topics_json, r.topics_json) AS topics_json
         FROM repositories r
         LEFT JOIN feed_pool fp ON fp.repo_id = r.id
         LEFT JOIN project_contents q ON q.repo_id = r.id AND q.status = 'approved'
         WHERE r.id = ?`,
      )
      .bind(event.repo_id)
      .first<{ category_slug: string | null; topics_json: string | null }>();
    if (!repo) continue;
    const keys = new Set<string>();
    if (repo.category_slug) keys.add(repo.category_slug.toLowerCase());
    const topics = parseJson<string[]>(repo.topics_json ?? '[]', []);
    for (const topic of topics.slice(0, 6)) keys.add(topic.toLowerCase());
    for (const key of keys) {
      statements.push(
        db
          .prepare(
            `INSERT INTO user_interests (user_id, topic_key, score, explicit, evidence_json, ai_adjust, removed, updated_at)
             VALUES (?, ?, ?, 0, ?, 0, 0, ?)
             ON CONFLICT(user_id, topic_key) DO UPDATE SET
               score = MAX(-2, MIN(2, user_interests.score + excluded.score)),
               updated_at = excluded.updated_at`,
          )
          .bind(userId, key, delta, JSON.stringify({ source: 'interaction', event: event.type }), now),
      );
    }
  }
  if (statements.length > 0) await db.batch(statements);
}

export async function recommendationSummary(db: Db, userId: string | null, now: number = nowMs()): Promise<Record<string, unknown>> {
  const signals = await loadUserSignals(db, userId, now);
  return {
    has_signals: signals.hasSignals,
    personalized: signals.personalized,
    top_categories: [...signals.topCategories],
    interest_keys: [...signals.interestWeights.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([key, score]) => ({ key, score })),
    hidden_count: signals.hidden.size,
    consumed_count: signals.consumed.size,
    exposed_recently: signals.exposureCount.size,
    weights: signals.weights,
    day_key: dayKeyUtc(now),
  };
}

export function reasonForModule(card: FeedCard, moduleId: string): string[] {
  return Array.from(new Set([...(card.rank_reason ?? []), moduleId])).slice(0, 6);
}
