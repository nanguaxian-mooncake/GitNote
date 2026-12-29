import type { FeedCard } from '../../domain/src/types.ts';
import { CATEGORY_BY_SLUG } from '../../domain/src/config.ts';
import { isoFromMs, nowMs } from '../../domain/src/time.ts';
import { GENERATED_COVER_ASPECT, GENERATED_COVER_HEIGHT, GENERATED_COVER_WIDTH } from '../../engine-core/src/images.ts';
import { parseJson } from './storage.ts';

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

export const CARD_SELECT = `
  fp.repo_id, r.full_name, fp.title_zh, fp.tagline_zh, fp.category_slug, c.name_zh AS category_name,
  fp.stars, r.forks, fp.topics_json, r.license_spdx, r.repo_pushed_at,
  pi.id AS cover_image_id, pi.source_url, pi.storage_mode, pi.width AS cover_width, pi.height AS cover_height, pi.aspect_ratio AS cover_aspect,
  (SELECT COUNT(*) FROM project_images p2 WHERE p2.repo_id = fp.repo_id AND p2.status = 'valid') AS images_count,
  fp.quality_score, fp.popularity_score, fp.published_at, fp.lifecycle
`;

export const CARD_FROM = `
  FROM feed_pool fp
  JOIN repositories r ON r.id = fp.repo_id AND r.deleted_at IS NULL
  LEFT JOIN topics c ON c.slug = fp.category_slug
  LEFT JOIN project_images pi ON pi.id = fp.cover_image_id
`;

export function mapCard(row: CardRow, now: number = nowMs(), reasonsOverride?: string[]): FeedCard {
  const generated = !row.cover_image_id || row.storage_mode === 'generated' || !row.source_url;
  const cover = generated
    ? { image_id: row.cover_image_id ?? null, url: `/v1/covers/${row.repo_id}.svg`, width: GENERATED_COVER_WIDTH, height: GENERATED_COVER_HEIGHT, aspect_ratio: GENERATED_COVER_ASPECT, storage_mode: 'generated' }
    : { image_id: row.cover_image_id, url: row.source_url!, width: row.cover_width, height: row.cover_height, aspect_ratio: row.cover_aspect, storage_mode: row.storage_mode ?? 'external' };
  const category = CATEGORY_BY_SLUG[row.category_slug];
  const reasons: string[] = reasonsOverride ? [...reasonsOverride] : [];
  if (reasons.length === 0) {
    if (row.quality_score >= 75) reasons.push('quality_high');
    if (row.popularity_score >= 60) reasons.push('popular');
    if (row.published_at && now - row.published_at <= 7 * 86_400_000) reasons.push('fresh');
    if (row.lifecycle === 'emerging') reasons.push('emerging');
  }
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

export function cardRowWithLanguage(row: CardRow & { language?: string | null }, now: number, reasonsOverride?: string[]): FeedCard {
  const card = mapCard(row, now, reasonsOverride);
  card.language = row.language ?? null;
  return card;
}
