import type { Db, DbStatement } from './db.ts';
import type { GitHubRelease, ImageCandidate, ScoringConfig } from '../../domain/src/types.ts';
import {
  buildDiscoverySourceSeeds,
  CATEGORIES,
  CATEGORY_BY_SLUG,
  LANGUAGE_SEEDS,
  SCORING_CONFIG_V1,
} from '../../domain/src/config.ts';
import { dayKeyUtc, msFromIso, nowMs } from '../../domain/src/time.ts';
import { sha256Hex, ulid } from '../../domain/src/id.ts';
import { buildSearchDocumentFields } from '../../engine-core/src/search.ts';
import { GENERATED_COVER_ASPECT, GENERATED_COVER_HEIGHT, GENERATED_COVER_WIDTH } from '../../engine-core/src/images.ts';
import { discoverIdempotencyKey, discoverySourceBucket, retryDelayMs, TASK_LEASE_MS } from '../../engine-core/src/tasks.ts';
import { sanitizeUntrustedText } from '../../engine-core/src/content.ts';
import type { NormalizedContent } from '../../engine-core/src/content.ts';

export function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || !value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export async function seedConfig(db: Db, now: number = nowMs()): Promise<{ categories: number; topics: number; sources: number }> {
  let topicsCount = 0;
  for (const category of CATEGORIES) {
    await db
      .prepare(
        `INSERT INTO topics (slug, name_zh, kind, aliases_json, keywords_json, enabled, sort_order, created_at)
         VALUES (?, ?, 'category', '[]', ?, 1, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET name_zh = excluded.name_zh, keywords_json = excluded.keywords_json, enabled = 1, sort_order = excluded.sort_order`,
      )
      .bind(category.slug, category.nameZh, JSON.stringify(category.keywords), category.sortOrder, now)
      .run();
    const categoryRow = await db.prepare('SELECT id FROM topics WHERE slug = ?').bind(category.slug).first<{ id: number }>();
    if (!categoryRow) continue;
    for (const topic of category.topics) {
      const existing = await db.prepare('SELECT id FROM topics WHERE slug = ?').bind(topic).first<{ id: number }>();
      if (existing) {
        await db.prepare('UPDATE topics SET category_id = COALESCE(category_id, ?), enabled = 1 WHERE id = ?').bind(categoryRow.id, existing.id).run();
      } else {
        await db
          .prepare(`INSERT INTO topics (slug, name_zh, kind, category_id, enabled, sort_order, created_at) VALUES (?, ?, 'topic', ?, 1, 100, ?)`)
          .bind(topic, topic, categoryRow.id, now)
          .run();
        topicsCount++;
      }
    }
  }
  for (const language of LANGUAGE_SEEDS) {
    const existing = await db.prepare('SELECT id FROM topics WHERE slug = ?').bind(`lang:${language.slug}`).first();
    if (!existing) {
      await db
        .prepare(`INSERT INTO topics (slug, name_zh, kind, enabled, sort_order, created_at) VALUES (?, ?, 'language', 1, 200, ?)`)
        .bind(`lang:${language.slug}`, language.nameZh, now)
        .run();
      topicsCount++;
    }
  }
  await db
    .prepare(
      `INSERT OR IGNORE INTO scoring_configs (version, weights_json, thresholds_json, formula_notes, created_by, created_at, active)
       VALUES (?, ?, ?, ?, 'system', ?, 1)`,
    )
    .bind(
      SCORING_CONFIG_V1.version,
      JSON.stringify(SCORING_CONFIG_V1.weights),
      JSON.stringify(SCORING_CONFIG_V1.thresholds),
      SCORING_CONFIG_V1.formulaNotes,
      now,
    )
    .run();
  let sourcesCount = 0;
  for (const source of buildDiscoverySourceSeeds()) {
    const result = await db
      .prepare(
        `INSERT OR IGNORE INTO discovery_sources
          (id, source_type, category_slug, query_template, params_json, interval_minutes, priority, hourly_budget, enabled, next_run_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .bind(
        source.id,
        source.sourceType,
        source.categorySlug,
        source.queryTemplate,
        JSON.stringify(source.params),
        source.intervalMinutes,
        source.priority,
        source.hourlyBudget,
        now,
        now,
        now,
      )
      .run();
    sourcesCount += result.meta.changes ?? 0;
  }
  return { categories: CATEGORIES.length, topics: topicsCount, sources: sourcesCount };
}

export async function getScoringConfig(db: Db, version?: number): Promise<ScoringConfig> {
  const row = version
    ? await db.prepare('SELECT * FROM scoring_configs WHERE version = ?').bind(version).first<Record<string, unknown>>()
    : await db.prepare('SELECT * FROM scoring_configs WHERE active = 1 ORDER BY version DESC LIMIT 1').first<Record<string, unknown>>();
  if (!row) return SCORING_CONFIG_V1;
  return {
    version: Number(row.version),
    weights: parseJson(row.weights_json, SCORING_CONFIG_V1.weights),
    thresholds: parseJson(row.thresholds_json, SCORING_CONFIG_V1.thresholds),
    formulaNotes: String(row.formula_notes ?? ''),
  };
}

export interface RepoRow {
  id: string;
  github_id: number;
  owner_login: string;
  name: string;
  full_name: string;
  full_name_lower: string;
  html_url: string;
  description: string | null;
  homepage: string | null;
  language: string | null;
  license_spdx: string | null;
  license_name: string | null;
  license_url: string | null;
  topics_json: string;
  default_branch: string;
  stars: number;
  forks: number;
  watchers: number;
  open_issues: number;
  subscribers: number;
  archived: number;
  is_fork: number;
  is_template: number;
  lifecycle: string;
  readme_sha256: string | null;
  readme_excerpt: string | null;
  readme_path: string | null;
  readme_bytes: number;
  readme_markdown: string | null;
  readme_language: string | null;
  readme_native_zh_path: string | null;
  readme_native_zh_markdown: string | null;
  readme_native_zh_sha256: string | null;
  readme_markdown_updated_at: number | null;
  latest_release_tag: string | null;
  latest_release_published_at: number | null;
  releases_count_12m: number;
  contributors_count: number;
  top_contributors_json: string;
  source: string;
  first_seen_at: number;
  repo_created_at: number | null;
  repo_updated_at: number | null;
  repo_pushed_at: number | null;
  last_synced_at: number | null;
  deleted_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface RepoInput {
  github_id: number;
  owner_login: string;
  name: string;
  full_name: string;
  html_url: string;
  description?: string | null;
  homepage?: string | null;
  language?: string | null;
  license_spdx?: string | null;
  license_name?: string | null;
  license_url?: string | null;
  topics?: string[];
  default_branch?: string;
  stars?: number;
  forks?: number;
  watchers?: number;
  open_issues?: number;
  subscribers?: number;
  archived?: boolean;
  is_fork?: boolean;
  is_template?: boolean;
  repo_created_at?: number | null;
  repo_updated_at?: number | null;
  repo_pushed_at?: number | null;
  last_synced_at?: number | null;
}

export async function getRepositoryByGithubId(db: Db, githubId: number): Promise<RepoRow | null> {
  return db.prepare('SELECT * FROM repositories WHERE github_id = ?').bind(githubId).first<RepoRow>();
}

export async function getRepositoryById(db: Db, id: string): Promise<RepoRow | null> {
  return db.prepare('SELECT * FROM repositories WHERE id = ?').bind(id).first<RepoRow>();
}

export async function getRepositoryByFullName(db: Db, fullName: string): Promise<RepoRow | null> {
  return db.prepare('SELECT * FROM repositories WHERE full_name_lower = ?').bind(fullName.toLowerCase()).first<RepoRow>();
}

export async function upsertRepository(db: Db, input: RepoInput, opts: { source?: string; now?: number; id?: string } = {}): Promise<{ id: string; isNew: boolean; row: RepoRow }> {
  const now = opts.now ?? nowMs();
  let existing = await getRepositoryByGithubId(db, input.github_id);
  if (!existing) existing = await getRepositoryByFullName(db, input.full_name);
  const topicsJson = input.topics ? JSON.stringify([...new Set(input.topics.map((t) => t.toLowerCase()))]) : existing?.topics_json ?? '[]';
  const lifecycle = existing?.lifecycle ?? 'active';
  if (existing) {
    const next = {
      github_id: input.github_id,
      owner_login: input.owner_login,
      name: input.name,
      full_name: input.full_name,
      full_name_lower: input.full_name.toLowerCase(),
      html_url: input.html_url,
      description: input.description === undefined ? existing.description : input.description,
      homepage: input.homepage === undefined ? existing.homepage : input.homepage,
      language: input.language === undefined ? existing.language : input.language,
      license_spdx: input.license_spdx === undefined ? existing.license_spdx : input.license_spdx,
      license_name: input.license_name === undefined ? existing.license_name : input.license_name,
      license_url: input.license_url === undefined ? existing.license_url : input.license_url,
      topics_json: topicsJson,
      default_branch: input.default_branch ?? existing.default_branch ?? 'main',
      stars: input.stars ?? existing.stars,
      forks: input.forks ?? existing.forks,
      watchers: input.watchers ?? existing.watchers,
      open_issues: input.open_issues ?? existing.open_issues,
      subscribers: input.subscribers ?? existing.subscribers,
      archived: input.archived === undefined ? existing.archived : input.archived ? 1 : 0,
      is_fork: input.is_fork === undefined ? existing.is_fork : input.is_fork ? 1 : 0,
      is_template: input.is_template === undefined ? existing.is_template : input.is_template ? 1 : 0,
      lifecycle,
      repo_created_at: input.repo_created_at === undefined ? existing.repo_created_at : input.repo_created_at,
      repo_updated_at: input.repo_updated_at === undefined ? existing.repo_updated_at : input.repo_updated_at,
      repo_pushed_at: input.repo_pushed_at === undefined ? existing.repo_pushed_at : input.repo_pushed_at,
      last_synced_at: input.last_synced_at === undefined ? existing.last_synced_at : input.last_synced_at,
      updated_at: now,
    };
    await db
      .prepare(
        `UPDATE repositories SET github_id=?, owner_login=?, name=?, full_name=?, full_name_lower=?, html_url=?, description=?, homepage=?, language=?,
          license_spdx=?, license_name=?, license_url=?, topics_json=?, default_branch=?, stars=?, forks=?, watchers=?, open_issues=?, subscribers=?,
          archived=?, is_fork=?, is_template=?, lifecycle=?, repo_created_at=?, repo_updated_at=?, repo_pushed_at=?, last_synced_at=?, updated_at=?
         WHERE id=?`,
      )
      .bind(
        next.github_id, next.owner_login, next.name, next.full_name, next.full_name_lower, next.html_url, next.description, next.homepage, next.language,
        next.license_spdx, next.license_name, next.license_url, next.topics_json, next.default_branch, next.stars, next.forks, next.watchers, next.open_issues,
        next.subscribers, next.archived, next.is_fork, next.is_template, next.lifecycle, next.repo_created_at, next.repo_updated_at, next.repo_pushed_at,
        next.last_synced_at, next.updated_at, existing.id,
      )
      .run();
    return {
      id: existing.id,
      isNew: false,
      row: {
        ...existing,
        readme_markdown: existing.readme_markdown ?? null,
        readme_language: existing.readme_language ?? null,
        readme_native_zh_path: existing.readme_native_zh_path ?? null,
        readme_native_zh_markdown: existing.readme_native_zh_markdown ?? null,
        readme_native_zh_sha256: existing.readme_native_zh_sha256 ?? null,
        readme_markdown_updated_at: existing.readme_markdown_updated_at ?? null,
        ...next,
      },
    };
  }
  const id = opts.id && opts.id.trim() ? opts.id.trim() : ulid(now);
  const row: RepoRow = {
    id,
    github_id: input.github_id,
    owner_login: input.owner_login,
    name: input.name,
    full_name: input.full_name,
    full_name_lower: input.full_name.toLowerCase(),
    html_url: input.html_url,
    description: input.description ?? null,
    homepage: input.homepage ?? null,
    language: input.language ?? null,
    license_spdx: input.license_spdx ?? null,
    license_name: input.license_name ?? null,
    license_url: input.license_url ?? null,
    topics_json: topicsJson,
    default_branch: input.default_branch ?? 'main',
    stars: input.stars ?? 0,
    forks: input.forks ?? 0,
    watchers: input.watchers ?? 0,
    open_issues: input.open_issues ?? 0,
    subscribers: input.subscribers ?? 0,
    archived: input.archived ? 1 : 0,
    is_fork: input.is_fork ? 1 : 0,
    is_template: input.is_template ? 1 : 0,
    lifecycle,
    readme_sha256: null,
    readme_excerpt: null,
    readme_path: null,
    readme_bytes: 0,
    readme_markdown: null,
    readme_language: null,
    readme_native_zh_path: null,
    readme_native_zh_markdown: null,
    readme_native_zh_sha256: null,
    readme_markdown_updated_at: null,
    latest_release_tag: null,
    latest_release_published_at: null,
    releases_count_12m: 0,
    contributors_count: 0,
    top_contributors_json: '[]',
    source: opts.source ?? 'unknown',
    first_seen_at: now,
    repo_created_at: input.repo_created_at ?? null,
    repo_updated_at: input.repo_updated_at ?? null,
    repo_pushed_at: input.repo_pushed_at ?? null,
    last_synced_at: input.last_synced_at ?? null,
    deleted_at: null,
    created_at: now,
    updated_at: now,
  };
  await db
    .prepare(
      `INSERT INTO repositories (id, github_id, owner_login, name, full_name, full_name_lower, html_url, description, homepage, language, license_spdx, license_name, license_url,
        topics_json, default_branch, stars, forks, watchers, open_issues, subscribers, archived, is_fork, is_template, lifecycle, source, first_seen_at,
        repo_created_at, repo_updated_at, repo_pushed_at, last_synced_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.id, row.github_id, row.owner_login, row.name, row.full_name, row.full_name_lower, row.html_url, row.description, row.homepage, row.language,
      row.license_spdx, row.license_name, row.license_url, row.topics_json, row.default_branch, row.stars, row.forks, row.watchers, row.open_issues,
      row.subscribers, row.archived, row.is_fork, row.is_template, row.lifecycle, row.source, row.first_seen_at, row.repo_created_at, row.repo_updated_at,
      row.repo_pushed_at, row.last_synced_at, row.created_at, row.updated_at,
    )
    .run();
  return { id, isNew: true, row };
}

export function repoInputFromGitHub(repo: {
  id: number;
  full_name: string;
  name: string;
  owner: { login: string };
  html_url: string;
  description: string | null;
  homepage: string | null;
  language: string | null;
  license: { spdx_id: string | null; name: string | null } | null;
  topics?: string[];
  default_branch?: string;
  stargazers_count: number;
  forks_count: number;
  subscribers_count?: number;
  watchers_count?: number;
  open_issues_count: number;
  archived: boolean;
  fork?: boolean;
  is_template?: boolean;
  created_at: string;
  updated_at: string;
  pushed_at: string | null;
}, now: number = nowMs()): RepoInput {
  const spdx = repo.license?.spdx_id && repo.license.spdx_id !== 'NOASSERTION' ? repo.license.spdx_id : null;
  return {
    github_id: repo.id,
    owner_login: repo.owner.login,
    name: repo.name,
    full_name: repo.full_name,
    html_url: repo.html_url,
    description: repo.description,
    homepage: repo.homepage,
    language: repo.language,
    license_spdx: spdx,
    license_name: repo.license?.name ?? null,
    license_url: spdx ? `https://github.com/${repo.full_name}/blob/${repo.default_branch ?? 'main'}/LICENSE` : null,
    topics: repo.topics ?? [],
    default_branch: repo.default_branch ?? 'main',
    stars: repo.stargazers_count,
    forks: repo.forks_count,
    watchers: repo.watchers_count ?? 0,
    open_issues: repo.open_issues_count,
    subscribers: repo.subscribers_count ?? 0,
    archived: repo.archived,
    is_fork: repo.fork ?? false,
    is_template: repo.is_template ?? false,
    repo_created_at: msFromIso(repo.created_at),
    repo_updated_at: msFromIso(repo.updated_at),
    repo_pushed_at: msFromIso(repo.pushed_at),
    last_synced_at: now,
  };
}

export interface RepositoryReadmeUpdate {
  sha256: string;
  excerpt: string;
  path: string | null;
  bytes: number;
  markdown?: string | null;
  language?: string | null;
  nativeZhPath?: string | null;
  nativeZhMarkdown?: string | null;
  nativeZhSha256?: string | null;
  markdownUpdatedAt?: number | null;
}

const README_MARKDOWN_MAX_CHARS = 120_000;

export async function updateRepositoryReadme(
  db: Db,
  repoId: string,
  data: RepositoryReadmeUpdate,
  now: number = nowMs(),
): Promise<void> {
  const markdown = data.markdown === undefined ? undefined : data.markdown === null ? null : data.markdown.slice(0, README_MARKDOWN_MAX_CHARS);
  const nativeZh = data.nativeZhMarkdown === undefined ? undefined : data.nativeZhMarkdown === null ? null : data.nativeZhMarkdown.slice(0, README_MARKDOWN_MAX_CHARS);
  if (markdown !== undefined || data.language !== undefined || data.nativeZhPath !== undefined || data.nativeZhMarkdown !== undefined || data.nativeZhSha256 !== undefined || data.markdownUpdatedAt !== undefined) {
    await db
      .prepare(
        `UPDATE repositories SET readme_sha256=?, readme_excerpt=?, readme_path=?, readme_bytes=?,
           readme_markdown=?, readme_language=?, readme_native_zh_path=?, readme_native_zh_markdown=?,
           readme_native_zh_sha256=?, readme_markdown_updated_at=?, updated_at=? WHERE id=?`,
      )
      .bind(
        data.sha256,
        data.excerpt.slice(0, 6000),
        data.path,
        data.bytes,
        markdown ?? null,
        data.language ?? null,
        data.nativeZhPath ?? null,
        nativeZh ?? null,
        data.nativeZhSha256 ?? null,
        data.markdownUpdatedAt ?? null,
        now,
        repoId,
      )
      .run();
    return;
  }
  await db
    .prepare('UPDATE repositories SET readme_sha256=?, readme_excerpt=?, readme_path=?, readme_bytes=?, updated_at=? WHERE id=?')
    .bind(data.sha256, data.excerpt.slice(0, 6000), data.path, data.bytes, now, repoId)
    .run();
}

export async function replaceRepositoryReleases(
  db: Db,
  repoId: string,
  releases: GitHubRelease[],
  now: number = nowMs(),
): Promise<{ count: number; latestTag: string | null; releases12m: number }> {
  const top = releases
    .filter((release) => !release.draft)
    .sort((a, b) => (msFromIso(b.published_at) ?? 0) - (msFromIso(a.published_at) ?? 0))
    .slice(0, 10);
  const statements: DbStatement[] = [db.prepare('DELETE FROM repository_releases WHERE repo_id = ?').bind(repoId)];
  for (const release of top) {
    const publishedAt = msFromIso(release.published_at);
    statements.push(
      db
        .prepare(
          `INSERT OR REPLACE INTO repository_releases (repo_id, tag, name, html_url, published_at, body_excerpt, is_prerelease, fetched_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(repoId, release.tag_name, release.name ?? release.tag_name, release.html_url, publishedAt, sanitizeUntrustedText(release.body ?? '', 1200), release.prerelease ? 1 : 0, now),
    );
  }
  const yearAgo = now - 365 * 86_400_000;
  const releases12m = top.filter((release) => (msFromIso(release.published_at) ?? 0) >= yearAgo).length;
  const latest = top[0];
  statements.push(
    db
      .prepare('UPDATE repositories SET latest_release_tag=?, latest_release_published_at=?, releases_count_12m=?, updated_at=? WHERE id=?')
      .bind(latest?.tag_name ?? null, msFromIso(latest?.published_at), releases12m, now, repoId),
  );
  await db.batch(statements);
  return { count: top.length, latestTag: latest?.tag_name ?? null, releases12m };
}

export async function getLatestSnapshotBefore(db: Db, repoId: string, beforeMs: number): Promise<{ stars: number; captured_at: number } | null> {
  return db
    .prepare('SELECT stars, captured_at FROM repository_snapshots WHERE repo_id = ? AND captured_at <= ? ORDER BY captured_at DESC LIMIT 1')
    .bind(repoId, beforeMs)
    .first<{ stars: number; captured_at: number }>();
}

export async function insertRepositorySnapshot(
  db: Db,
  repoId: string,
  snapshot: { stars: number; forks: number; open_issues: number; releases_count: number; contributors_count: number; pushed_at: number | null; latest_release_tag: string | null },
  now: number = nowMs(),
): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO repository_snapshots (repo_id, captured_at, stars, forks, watchers, open_issues, releases_count, contributors_count, pushed_at, latest_release_tag)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
    )
    .bind(repoId, now, snapshot.stars, snapshot.forks, snapshot.open_issues, snapshot.releases_count, snapshot.contributors_count, snapshot.pushed_at, snapshot.latest_release_tag)
    .run();
}

export async function upsertRepositoryTopics(
  db: Db,
  repoId: string,
  topics: string[],
  source: string,
  categorySlug: string | null,
  now: number = nowMs(),
): Promise<void> {
  const statements: DbStatement[] = [];
  for (const raw of topics) {
    const slug = raw.trim().toLowerCase();
    if (!slug) continue;
    let row = await db.prepare('SELECT id FROM topics WHERE slug = ?').bind(slug).first<{ id: number }>();
    if (!row) {
      await db.prepare(`INSERT OR IGNORE INTO topics (slug, name_zh, kind, enabled, sort_order, created_at) VALUES (?, ?, 'topic', 0, 999, ?)`).bind(slug, slug, now).run();
      row = await db.prepare('SELECT id FROM topics WHERE slug = ?').bind(slug).first<{ id: number }>();
    }
    if (row) statements.push(db.prepare('INSERT OR IGNORE INTO repository_topics (repo_id, topic_id, source, confidence, created_at) VALUES (?, ?, ?, 1.0, ?)').bind(repoId, row.id, source, now));
  }
  if (categorySlug) {
    const category = await db.prepare('SELECT id FROM topics WHERE slug = ?').bind(categorySlug).first<{ id: number }>();
    if (category) statements.push(db.prepare('INSERT OR IGNORE INTO repository_topics (repo_id, topic_id, source, confidence, created_at) VALUES (?, ?, ?, 1.0, ?)').bind(repoId, category.id, 'ai', now));
  }
  if (statements.length > 0) await db.batch(statements);
}

export async function replaceRepoImages(
  db: Db,
  repoId: string,
  candidates: ImageCandidate[],
  meta: { licenseSpdx: string | null },
  now: number = nowMs(),
): Promise<{ imageId: string; generated: boolean; count: number }> {
  const statements: DbStatement[] = [db.prepare('DELETE FROM project_images WHERE repo_id = ?').bind(repoId)];
  const limited = candidates.slice(0, 5);
  if (limited.length === 0) {
    const id = ulid(now);
    statements.push(
      db
        .prepare(
          `INSERT INTO project_images (id, repo_id, source_url, source_page, storage_mode, kind, width, height, aspect_ratio, priority, is_cover, status, license_snapshot, attribution_text, created_at, updated_at)
           VALUES (?, ?, 'generated', 'generated', 'generated', 'generated', ?, ?, ?, 1000, 1, 'valid', ?, 'GitNote 生成封面', ?, ?)`,
        )
        .bind(id, repoId, GENERATED_COVER_WIDTH, GENERATED_COVER_HEIGHT, GENERATED_COVER_ASPECT, meta.licenseSpdx, now, now),
    );
    await db.batch(statements);
    return { imageId: id, generated: true, count: 1 };
  }
  let coverId = '';
  limited.forEach((candidate, index) => {
    const id = ulid(now);
    if (index === 0) coverId = id;
    const attribution =
      candidate.source_page === 'readme' ? '图片来源：项目 README' : candidate.source_page === 'github_og' ? '图片来源：GitHub 社交预览' : candidate.source_page === 'generated' ? 'GitNote 生成封面' : '图片来源：项目官网';
    statements.push(
      db
        .prepare(
          `INSERT INTO project_images (id, repo_id, source_url, source_page, storage_mode, kind, alt_text, priority, is_cover, status, license_snapshot, attribution_text, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'external', ?, ?, ?, ?, 'valid', ?, ?, ?, ?)`,
        )
        .bind(id, repoId, candidate.url, candidate.source_page, candidate.kind, candidate.alt ?? null, candidate.priority, index === 0 ? 1 : 0, meta.licenseSpdx, attribution, now, now),
    );
  });
  await db.batch(statements);
  return { imageId: coverId, generated: false, count: limited.length };
}

export async function recordQualityScore(
  db: Db,
  input: {
    repoId: string;
    configVersion: number;
    qualityScore: number;
    popularityScore: number;
    subScores: { value: number; activity: number; community: number; completeness: number; growth: number; presentation: number };
    eligibility: string;
    inputs: Record<string, unknown>;
    breakdown: Record<string, unknown>;
  },
  now: number = nowMs(),
): Promise<number> {
  const result = await db
    .prepare(
      `INSERT INTO quality_scores (repo_id, config_version, quality_score, popularity_score, value_score, activity_score, community_score, completeness_score, growth_score, presentation_score, eligibility, inputs_json, breakdown_json, computed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.repoId, input.configVersion, input.qualityScore, input.popularityScore, input.subScores.value, input.subScores.activity, input.subScores.community,
      input.subScores.completeness, input.subScores.growth, input.subScores.presentation, input.eligibility, JSON.stringify(input.inputs), JSON.stringify(input.breakdown), now,
    )
    .run();
  return result.meta.last_row_id ?? 0;
}

export interface QualityRow {
  quality_score: number;
  popularity_score: number;
  value_score: number;
  activity_score: number;
  community_score: number;
  completeness_score: number;
  growth_score: number;
  presentation_score: number;
  eligibility: string;
  inputs_json: string;
  breakdown_json: string;
  config_version: number;
  computed_at: number;
}

export async function getLatestQualityScore(db: Db, repoId: string): Promise<QualityRow | null> {
  return db.prepare('SELECT * FROM quality_scores WHERE repo_id = ? ORDER BY computed_at DESC, id DESC LIMIT 1').bind(repoId).first<QualityRow>();
}

export interface ContentRow {
  id: string;
  repo_id: string;
  content_version: number;
  source_fingerprint: string;
  model_id: string;
  prompt_version: string;
  schema_version: string;
  status: string;
  title_zh: string;
  tagline_zh: string;
  summary_zh: string;
  features_json: string;
  highlights_json: string;
  use_cases_json: string;
  audience_json: string;
  tech_stack_json: string;
  category_slug: string;
  topics_json: string;
  reason_zh: string | null;
  value_score: number | null;
  presentation_score: number | null;
  confidence: number | null;
  evidence_json: string;
  tokens_in: number;
  tokens_out: number;
  cost_micros: number;
  generated_at: number | null;
  reviewed_at: number | null;
  review_note: string | null;
  created_at: number;
  updated_at: number;
}

export async function getContentById(db: Db, id: string): Promise<ContentRow | null> {
  return db.prepare('SELECT * FROM project_contents WHERE id = ?').bind(id).first<ContentRow>();
}

export async function findContentByFingerprint(db: Db, repoId: string, fingerprint: string): Promise<ContentRow | null> {
  return db.prepare('SELECT * FROM project_contents WHERE repo_id = ? AND source_fingerprint = ?').bind(repoId, fingerprint).first<ContentRow>();
}

export async function getLatestApprovedContent(db: Db, repoId: string): Promise<ContentRow | null> {
  return db.prepare("SELECT * FROM project_contents WHERE repo_id = ? AND status = 'approved' ORDER BY content_version DESC LIMIT 1").bind(repoId).first<ContentRow>();
}

export async function insertProjectContent(
  db: Db,
  input: {
    repoId: string;
    sourceFingerprint: string;
    status: 'draft' | 'approved' | 'rejected';
    modelId: string;
    promptVersion: string;
    schemaVersion?: string;
    content: NormalizedContent;
    tokensIn?: number;
    tokensOut?: number;
    costMicros?: number;
    generatedAt?: number;
  },
  now: number = nowMs(),
): Promise<{ id: string; version: number }> {
  const versionRow = await db
    .prepare('SELECT COALESCE(MAX(content_version), 0) + 1 AS next FROM project_contents WHERE repo_id = ?')
    .bind(input.repoId)
    .first<{ next: number }>();
  const version = Number(versionRow?.next ?? 1);
  const id = ulid(now);
  await db
    .prepare(
      `INSERT INTO project_contents (id, repo_id, content_version, source_fingerprint, model_id, prompt_version, schema_version, status, title_zh, tagline_zh, summary_zh,
        features_json, highlights_json, use_cases_json, audience_json, tech_stack_json, category_slug, topics_json, reason_zh, value_score, presentation_score,
        confidence, evidence_json, tokens_in, tokens_out, cost_micros, generated_at, reviewed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id, input.repoId, version, input.sourceFingerprint, input.modelId, input.promptVersion, input.schemaVersion ?? 'v1', input.status,
      input.content.title_zh, input.content.tagline_zh, input.content.summary_zh, JSON.stringify(input.content.features), JSON.stringify(input.content.highlights),
      JSON.stringify(input.content.use_cases), JSON.stringify(input.content.audience), JSON.stringify(input.content.tech_stack), input.content.category_slug,
      JSON.stringify(input.content.topics), input.content.reason_zh, input.content.value_score, input.content.presentation_score, input.content.confidence,
      JSON.stringify(input.content.value_evidence), input.tokensIn ?? 0, input.tokensOut ?? 0, input.costMicros ?? 0, input.generatedAt ?? now,
      input.status === 'approved' ? now : null, now, now,
    )
    .run();
  return { id, version };
}

function freshnessBucket(publishedAt: number, now: number): number {
  const days = (now - publishedAt) / 86_400_000;
  if (days < 3) return 0;
  if (days < 7) return 1;
  if (days < 14) return 2;
  if (days < 30) return 3;
  return 4;
}

async function getCoverImageId(db: Db, repoId: string): Promise<string | null> {
  const row =
    (await db.prepare('SELECT id FROM project_images WHERE repo_id = ? AND is_cover = 1 ORDER BY priority ASC LIMIT 1').bind(repoId).first<{ id: string }>()) ??
    (await db.prepare("SELECT id FROM project_images WHERE repo_id = ? AND status = 'valid' ORDER BY priority ASC LIMIT 1").bind(repoId).first<{ id: string }>());
  return row?.id ?? null;
}

export async function approveContent(db: Db, contentId: string, note: string | null = null, now: number = nowMs()): Promise<{ ok: boolean; repoId?: string }> {
  const content = await getContentById(db, contentId);
  if (!content) return { ok: false };
  const repo = await getRepositoryById(db, content.repo_id);
  if (!repo) return { ok: false };
  const score = await getLatestQualityScore(db, content.repo_id);
  const coverId = await getCoverImageId(db, content.repo_id);
  const existingPool = await db.prepare('SELECT published_at FROM feed_pool WHERE repo_id = ?').bind(content.repo_id).first<{ published_at: number | null }>();
  const publishedAt = existingPool?.published_at ?? content.generated_at ?? now;
  const topics = parseJson<string[]>(content.topics_json, []);
  const category = CATEGORY_BY_SLUG[content.category_slug];
  const searchFields = buildSearchDocumentFields({
    title_zh: content.title_zh,
    tagline_zh: content.tagline_zh,
    summary_zh: content.summary_zh,
    full_name: repo.full_name,
    category: category?.nameZh ?? content.category_slug,
    topics,
  });
  const qualityScore = score?.quality_score ?? 0;
  const popularityScore = score?.popularity_score ?? 0;
  const lifecycle = score?.eligibility === 'emerging' ? 'emerging' : repo.lifecycle;
  const statements: DbStatement[] = [
    db.prepare("UPDATE project_contents SET status = 'superseded', updated_at = ? WHERE repo_id = ? AND status = 'approved' AND id <> ?").bind(now, content.repo_id, content.id),
    db.prepare("UPDATE project_contents SET status = 'superseded', updated_at = ? WHERE repo_id = ? AND status = 'draft' AND content_version < ? AND id <> ?").bind(now, content.repo_id, content.content_version, content.id),
    db.prepare("UPDATE project_contents SET status = 'approved', reviewed_at = ?, updated_at = ?, review_note = COALESCE(?, review_note) WHERE id = ?").bind(now, now, note, content.id),
    db
      .prepare(
        `INSERT INTO feed_pool (repo_id, category_slug, quality_score, popularity_score, lifecycle, published_at, cover_image_id, title_zh, tagline_zh, lang, stars, topics_json, freshness_bucket, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(repo_id) DO UPDATE SET
           category_slug = excluded.category_slug, quality_score = excluded.quality_score, popularity_score = excluded.popularity_score,
           lifecycle = excluded.lifecycle, published_at = COALESCE(feed_pool.published_at, excluded.published_at), cover_image_id = excluded.cover_image_id,
           title_zh = excluded.title_zh, tagline_zh = excluded.tagline_zh, lang = excluded.lang, stars = excluded.stars, topics_json = excluded.topics_json,
           freshness_bucket = excluded.freshness_bucket, updated_at = excluded.updated_at`,
      )
      .bind(
        content.repo_id, content.category_slug, qualityScore, popularityScore, lifecycle, publishedAt, coverId, content.title_zh, content.tagline_zh, repo.language,
        repo.stars, content.topics_json, freshnessBucket(publishedAt, now), now,
      ),
    db.prepare('DELETE FROM search_fts WHERE repo_id = ?').bind(content.repo_id),
    db
      .prepare('INSERT INTO search_fts (repo_id, title_zh, tagline_zh, summary_zh, full_name, search_tokens) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(content.repo_id, content.title_zh, content.tagline_zh, content.summary_zh, repo.full_name, searchFields.search_tokens),
  ];
  await db.batch(statements);
  return { ok: true, repoId: content.repo_id };
}

export async function rejectContent(db: Db, contentId: string, note: string | null = null, now: number = nowMs()): Promise<{ ok: boolean; repoId?: string }> {
  const content = await getContentById(db, contentId);
  if (!content) return { ok: false };
  await db.prepare("UPDATE project_contents SET status = 'rejected', reviewed_at = ?, updated_at = ?, review_note = COALESCE(?, review_note) WHERE id = ?").bind(now, now, note, contentId).run();
  const remaining = await db.prepare("SELECT id FROM project_contents WHERE repo_id = ? AND status = 'approved' LIMIT 1").bind(content.repo_id).first();
  if (!remaining) {
    await db.batch([
      db.prepare('DELETE FROM feed_pool WHERE repo_id = ?').bind(content.repo_id),
      db.prepare('DELETE FROM search_fts WHERE repo_id = ?').bind(content.repo_id),
    ]);
  }
  return { ok: true, repoId: content.repo_id };
}

export async function takedownRepository(db: Db, repoId: string, note = '运营下架', now: number = nowMs()): Promise<{ ok: boolean }> {
  const repo = await getRepositoryById(db, repoId);
  if (!repo) return { ok: false };
  await db.batch([
    db.prepare("UPDATE project_contents SET status = 'rejected', reviewed_at = ?, updated_at = ?, review_note = COALESCE(review_note, ?) WHERE repo_id = ? AND status IN ('approved', 'draft')").bind(now, now, note, repoId),
    db.prepare('DELETE FROM feed_pool WHERE repo_id = ?').bind(repoId),
    db.prepare('DELETE FROM search_fts WHERE repo_id = ?').bind(repoId),
    db.prepare('UPDATE repositories SET deleted_at = ?, updated_at = ? WHERE id = ?').bind(now, now, repoId),
  ]);
  return { ok: true };
}

export async function listReviewQueue(db: Db, status = 'draft', limit = 50): Promise<ContentRow[]> {
  const result = await db.prepare('SELECT * FROM project_contents WHERE status = ? ORDER BY created_at ASC LIMIT ?').bind(status, limit).all<ContentRow>();
  return result.results;
}

// ---- Task queue ----

export interface TaskRow {
  id: string;
  task_type: string;
  target_type: string | null;
  target_key: string | null;
  payload_json: string;
  priority: number;
  status: string;
  attempts: number;
  max_attempts: number;
  run_after: number;
  lease_until: number | null;
  last_error: string | null;
  result_json: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  duration_ms: number | null;
  idempotency_key: string | null;
}

export async function enqueueTask(
  db: Db,
  input: {
    taskType: string;
    targetType?: string | null;
    targetKey?: string | null;
    payload?: Record<string, unknown>;
    priority?: number;
    maxAttempts?: number;
    runAfter?: number;
    idempotencyKey?: string | null;
  },
  now: number = nowMs(),
): Promise<{ id: string; enqueued: boolean }> {
  const id = ulid(now);
  const result = await db
    .prepare(
      `INSERT OR IGNORE INTO collection_tasks (id, task_type, target_type, target_key, payload_json, priority, status, attempts, max_attempts, run_after, created_at, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?)`,
    )
    .bind(
      id, input.taskType, input.targetType ?? null, input.targetKey ?? null, JSON.stringify(input.payload ?? {}), input.priority ?? 0,
      input.maxAttempts ?? 5, input.runAfter ?? now, now, input.idempotencyKey ?? null,
    )
    .run();
  if ((result.meta.changes ?? 0) > 0) return { id, enqueued: true };
  const existing = await db.prepare('SELECT id FROM collection_tasks WHERE idempotency_key = ?').bind(input.idempotencyKey).first<{ id: string }>();
  return { id: existing?.id ?? id, enqueued: false };
}

export async function reapExpiredTasks(db: Db, now: number = nowMs(), leaseMs: number = TASK_LEASE_MS): Promise<number> {
  const expired = await db.prepare("SELECT * FROM collection_tasks WHERE status = 'running' AND lease_until IS NOT NULL AND lease_until < ?").bind(now).all<TaskRow>();
  let count = 0;
  for (const task of expired.results) {
    if (task.attempts >= task.max_attempts) {
      await db
        .prepare("UPDATE collection_tasks SET status = 'dead', lease_until = NULL, finished_at = ?, last_error = COALESCE(last_error, 'lease_expired') WHERE id = ? AND status = 'running'")
        .bind(now, task.id)
        .run();
    } else {
      await db
        .prepare("UPDATE collection_tasks SET status = 'pending', lease_until = NULL, run_after = ?, last_error = 'lease_expired' WHERE id = ? AND status = 'running'")
        .bind(now + retryDelayMs(task.attempts), task.id)
        .run();
    }
    count++;
  }
  void leaseMs;
  return count;
}

export async function claimTask(db: Db, now: number = nowMs(), leaseMs: number = TASK_LEASE_MS): Promise<TaskRow | null> {
  const row = await db
    .prepare(
      `UPDATE collection_tasks
       SET status = 'running', attempts = attempts + 1, lease_until = ?, started_at = ?, finished_at = NULL
       WHERE id = (
         SELECT id FROM collection_tasks WHERE status = 'pending' AND run_after <= ?
         ORDER BY priority DESC, run_after ASC, created_at ASC LIMIT 1
       ) AND status = 'pending'
       RETURNING *`,
    )
    .bind(now + leaseMs, now, now)
    .first<TaskRow>();
  return row ?? null;
}

export async function completeTask(db: Db, taskId: string, result: Record<string, unknown>, now: number = nowMs()): Promise<void> {
  const task = await db.prepare('SELECT started_at FROM collection_tasks WHERE id = ?').bind(taskId).first<{ started_at: number | null }>();
  await db
    .prepare("UPDATE collection_tasks SET status = 'succeeded', result_json = ?, last_error = NULL, lease_until = NULL, finished_at = ?, duration_ms = ? WHERE id = ?")
    .bind(JSON.stringify(result), now, Math.max(0, now - (task?.started_at ?? now)), taskId)
    .run();
}

export async function failTask(db: Db, task: TaskRow, errorMessage: string, options: { retryable?: boolean; retryAfterMs?: number; now?: number } = {}): Promise<'pending' | 'dead'> {
  const now = options.now ?? nowMs();
  const retryable = options.retryable ?? true;
  if (!retryable || task.attempts >= task.max_attempts) {
    await db
      .prepare("UPDATE collection_tasks SET status = 'dead', last_error = ?, lease_until = NULL, finished_at = ? WHERE id = ?")
      .bind(errorMessage.slice(0, 1000), now, task.id)
      .run();
    return 'dead';
  }
  const delay = options.retryAfterMs ?? retryDelayMs(task.attempts, 0.1);
  await db
    .prepare("UPDATE collection_tasks SET status = 'pending', last_error = ?, run_after = ?, lease_until = NULL WHERE id = ?")
    .bind(errorMessage.slice(0, 1000), now + delay, task.id)
    .run();
  return 'pending';
}

export async function getTask(db: Db, id: string): Promise<TaskRow | null> {
  return db.prepare('SELECT * FROM collection_tasks WHERE id = ?').bind(id).first<TaskRow>();
}

export async function listTasks(db: Db, status?: string, limit = 50): Promise<TaskRow[]> {
  if (status) {
    return (await db.prepare('SELECT * FROM collection_tasks WHERE status = ? ORDER BY created_at DESC LIMIT ?').bind(status, limit).all<TaskRow>()).results;
  }
  return (await db.prepare('SELECT * FROM collection_tasks ORDER BY created_at DESC LIMIT ?').bind(limit).all<TaskRow>()).results;
}

// ---- Content generation task audit ----

export async function upsertContentTask(
  db: Db,
  input: {
    repoId: string;
    stage: 'score' | 'content';
    fingerprint: string;
    status: 'pending' | 'running' | 'succeeded' | 'failed' | 'dead' | 'skipped';
    modelId?: string | null;
    promptVersion?: string | null;
    attempts?: number;
    tokensIn?: number;
    tokensOut?: number;
    costMicros?: number;
    errorCode?: string | null;
    errorMessage?: string | null;
  },
  now: number = nowMs(),
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO content_generation_tasks (id, repo_id, stage, source_fingerprint, status, priority, attempts, model_id, prompt_version, run_after, tokens_in, tokens_out, cost_micros, error_code, error_message, created_at, finished_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(repo_id, source_fingerprint, stage) DO UPDATE SET
         status = excluded.status, model_id = COALESCE(excluded.model_id, content_generation_tasks.model_id),
         prompt_version = COALESCE(excluded.prompt_version, content_generation_tasks.prompt_version), attempts = excluded.attempts,
         tokens_in = excluded.tokens_in, tokens_out = excluded.tokens_out, cost_micros = excluded.cost_micros,
         error_code = excluded.error_code, error_message = excluded.error_message, finished_at = excluded.finished_at`,
    )
    .bind(
      ulid(now), input.repoId, input.stage, input.fingerprint, input.status, input.attempts ?? 1, input.modelId ?? null, input.promptVersion ?? null, now,
      input.tokensIn ?? 0, input.tokensOut ?? 0, input.costMicros ?? 0, input.errorCode ?? null, input.errorMessage ?? null, now,
      input.status === 'succeeded' || input.status === 'failed' || input.status === 'dead' || input.status === 'skipped' ? now : null,
    )
    .run();
}

// ---- Quota & AI usage ----

export async function getQuotaState(db: Db, resource: string): Promise<import('../../engine-core/src/quota.ts').QuotaState | null> {
  return db.prepare('SELECT * FROM api_quota_state WHERE resource = ?').bind(resource).first();
}

export async function saveQuotaState(
  db: Db,
  resource: string,
  patch: Partial<import('../../engine-core/src/quota.ts').QuotaState>,
  now: number = nowMs(),
): Promise<void> {
  const current = await getQuotaState(db, resource);
  const next = {
    resource,
    remaining: patch.remaining === undefined ? current?.remaining ?? null : patch.remaining,
    limit_value: patch.limit_value === undefined ? current?.limit_value ?? null : patch.limit_value,
    reset_at: patch.reset_at === undefined ? current?.reset_at ?? null : patch.reset_at,
    blocked_until: patch.blocked_until === undefined ? current?.blocked_until ?? null : patch.blocked_until,
    used_today: patch.used_today ?? current?.used_today ?? 0,
    day_key: patch.day_key ?? current?.day_key ?? null,
    updated_at: now,
  };
  await db
    .prepare(
      `INSERT INTO api_quota_state (resource, remaining, limit_value, reset_at, blocked_until, used_today, day_key, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(resource) DO UPDATE SET remaining=excluded.remaining, limit_value=excluded.limit_value, reset_at=excluded.reset_at,
         blocked_until=excluded.blocked_until, used_today=excluded.used_today, day_key=excluded.day_key, updated_at=excluded.updated_at`,
    )
    .bind(next.resource, next.remaining, next.limit_value, next.reset_at, next.blocked_until, next.used_today, next.day_key, next.updated_at)
    .run();
}

export async function recordAiUsage(
  db: Db,
  usage: { provider: string; model_id: string; tokens_in: number; tokens_out: number; cost_micros: number; failed?: boolean },
  now: number = nowMs(),
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ai_usage_daily (day_key, provider, model_id, requests, tokens_in, tokens_out, cost_micros, failures, updated_at)
       VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)
       ON CONFLICT(day_key, provider, model_id) DO UPDATE SET requests = requests + 1, tokens_in = tokens_in + excluded.tokens_in,
         tokens_out = tokens_out + excluded.tokens_out, cost_micros = cost_micros + excluded.cost_micros, failures = failures + excluded.failures, updated_at = excluded.updated_at`,
    )
    .bind(dayKeyUtc(now), usage.provider, usage.model_id, usage.tokens_in, usage.tokens_out, usage.cost_micros, usage.failed ? 1 : 0, now)
    .run();
}

export async function getAiUsageDay(db: Db, dayKey: string): Promise<{ requests: number; tokens_in: number; tokens_out: number; cost_micros: number; failures: number }> {
  const row = await db
    .prepare('SELECT COALESCE(SUM(requests), 0) AS requests, COALESCE(SUM(tokens_in), 0) AS tokens_in, COALESCE(SUM(tokens_out), 0) AS tokens_out, COALESCE(SUM(cost_micros), 0) AS cost_micros, COALESCE(SUM(failures), 0) AS failures FROM ai_usage_daily WHERE day_key = ?')
    .bind(dayKey)
    .first<{ requests: number; tokens_in: number; tokens_out: number; cost_micros: number; failures: number }>();
  return row ?? { requests: 0, tokens_in: 0, tokens_out: 0, cost_micros: 0, failures: 0 };
}

// ---- Discovery sources ----

export interface SourceRow {
  id: string;
  source_type: string;
  category_slug: string | null;
  query_template: string | null;
  params_json: string;
  interval_minutes: number;
  priority: number;
  hourly_budget: number;
  enabled: number;
  last_run_at: number | null;
  next_run_at: number | null;
  consecutive_failures: number;
  created_at: number;
  updated_at: number;
}

export async function listSources(db: Db): Promise<SourceRow[]> {
  return (await db.prepare('SELECT * FROM discovery_sources ORDER BY priority ASC, id ASC').all<SourceRow>()).results;
}

export async function getSource(db: Db, id: string): Promise<SourceRow | null> {
  return db.prepare('SELECT * FROM discovery_sources WHERE id = ?').bind(id).first<SourceRow>();
}

export async function updateSource(
  db: Db,
  id: string,
  patch: { enabled?: boolean; intervalMinutes?: number; priority?: number; hourlyBudget?: number; params?: Record<string, unknown>; queryTemplate?: string },
  now: number = nowMs(),
): Promise<boolean> {
  const current = await getSource(db, id);
  if (!current) return false;
  await db
    .prepare('UPDATE discovery_sources SET enabled=?, interval_minutes=?, priority=?, hourly_budget=?, params_json=?, query_template=?, next_run_at=?, updated_at=? WHERE id=?')
    .bind(
      patch.enabled === undefined ? current.enabled : patch.enabled ? 1 : 0,
      patch.intervalMinutes ?? current.interval_minutes,
      patch.priority ?? current.priority,
      patch.hourlyBudget ?? current.hourly_budget,
      patch.params ? JSON.stringify(patch.params) : current.params_json,
      patch.queryTemplate ?? current.query_template,
      patch.enabled ? now : current.next_run_at,
      now,
      id,
    )
    .run();
  return true;
}

export async function getDueSources(db: Db, now: number = nowMs()): Promise<SourceRow[]> {
  return (await db.prepare('SELECT * FROM discovery_sources WHERE enabled = 1 AND (next_run_at IS NULL OR next_run_at <= ?) ORDER BY priority ASC, id ASC').bind(now).all<SourceRow>()).results;
}

export async function markSourceRun(db: Db, source: SourceRow, ok: boolean, now: number = nowMs()): Promise<void> {
  const nextRunAt = now + source.interval_minutes * 60_000;
  await db
    .prepare('UPDATE discovery_sources SET last_run_at = ?, next_run_at = ?, consecutive_failures = ?, updated_at = ? WHERE id = ?')
    .bind(now, nextRunAt, ok ? 0 : source.consecutive_failures + 1, now, source.id)
    .run();
}

export async function enqueueDiscoveryTasks(db: Db, now: number = nowMs(), sourceIds?: string[]): Promise<{ created: number; sources: number; tasks: { id: string; source_id: string }[] }> {
  const due = await getDueSources(db, now);
  const selected = sourceIds ? due.filter((source) => sourceIds.includes(source.id)) : due;
  let created = 0;
  const tasks: { id: string; source_id: string }[] = [];
  for (const source of selected) {
    const params = parseJson<Record<string, unknown>>(source.params_json, {});
    const bucket = discoverySourceBucket(source.id, now, source.interval_minutes);
    if (source.source_type === 'TRENDING_PAGE') {
      const result = await enqueueTask(
        db,
        { taskType: 'DISCOVER', targetType: 'source', targetKey: source.id, payload: { source_id: source.id, source_type: source.source_type, params }, priority: source.priority, idempotencyKey: discoverIdempotencyKey(source.id, 0, bucket) },
        now,
      );
      if (result.enqueued) {
        created++;
        tasks.push({ id: result.id, source_id: source.id });
      }
      await markSourceRun(db, source, true, now);
      continue;
    }
    const maxPages = Math.max(1, Math.min(Number(params.max_pages ?? 1), 3));
    for (let page = 0; page < maxPages; page++) {
      const result = await enqueueTask(
        db,
        {
          taskType: 'DISCOVER',
          targetType: 'source',
          targetKey: source.id,
          payload: { source_id: source.id, source_type: source.source_type, params: { ...params, page }, category_slug: source.category_slug },
          priority: source.priority,
          idempotencyKey: discoverIdempotencyKey(source.id, page, bucket),
        },
        now,
      );
      if (result.enqueued) {
        created++;
        tasks.push({ id: result.id, source_id: source.id });
      }
    }
    await markSourceRun(db, source, true, now);
  }
  return { created, sources: selected.length, tasks };
}

export async function enqueueManualRepo(db: Db, fullName: string, priority = 0, now: number = nowMs()): Promise<{ id: string; enqueued: boolean; owner: string; name: string }> {
  const cleaned = fullName.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  const [owner, name] = cleaned.split('/');
  if (!owner || !name) throw new Error(`Invalid repo identifier: ${fullName}`);
  const targetKey = `${owner}/${name}`.toLowerCase();
  const existing = await db.prepare("SELECT id FROM collection_tasks WHERE target_key = ? AND task_type = 'FETCH_REPO' AND status IN ('pending', 'running') LIMIT 1").bind(targetKey).first<{ id: string }>();
  if (existing) return { id: existing.id, enqueued: false, owner, name };
  const result = await enqueueTask(
    db,
    { taskType: 'FETCH_REPO', targetType: 'repo', targetKey, payload: { owner, name, manual: true, force: true }, priority: priority || 10, idempotencyKey: `manual:${targetKey}:${now}` },
    now,
  );
  return { ...result, owner, name };
}

// ---- Metrics & cleanup ----

export async function getDailyMetrics(db: Db, dayKey: string): Promise<Record<string, unknown>> {
  const start = Date.parse(`${dayKey}T00:00:00.000Z`);
  const end = start + 86_400_000;
  const first = async <T>(sql: string, ...params: unknown[]): Promise<T | null> => db.prepare(sql).bind(...params).first<T>();
  const newRepos = await first<{ n: number }>('SELECT COUNT(*) AS n FROM repositories WHERE first_seen_at >= ? AND first_seen_at < ?', start, end);
  const approved = await first<{ n: number }>("SELECT COUNT(*) AS n FROM project_contents WHERE status = 'approved' AND COALESCE(reviewed_at, generated_at) >= ? AND COALESCE(reviewed_at, generated_at) < ?", start, end);
  const tasks = await first<{ pending: number; running: number; succeeded: number; failed: number; dead: number }>(
    `SELECT
      SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN status='running' THEN 1 ELSE 0 END) AS running,
      SUM(CASE WHEN status='succeeded' AND finished_at >= ? AND finished_at < ? THEN 1 ELSE 0 END) AS succeeded,
      SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN status='dead' THEN 1 ELSE 0 END) AS dead
     FROM collection_tasks`,
    start, end,
  );
  const pool = await first<{ n: number }>('SELECT COUNT(*) AS n FROM feed_pool');
  const approvedTotal = await first<{ n: number }>("SELECT COUNT(*) AS n FROM project_contents WHERE status = 'approved'");
  const repos = await first<{ n: number }>('SELECT COUNT(*) AS n FROM repositories WHERE deleted_at IS NULL');
  const drafts = await first<{ n: number }>("SELECT COUNT(*) AS n FROM project_contents WHERE status = 'draft'");
  const quota = (await db.prepare('SELECT resource, remaining, limit_value, reset_at, blocked_until, updated_at FROM api_quota_state ORDER BY resource').all()).results;
  const aiUsage = await getAiUsageDay(db, dayKey);
  return {
    day_key: dayKey,
    new_repositories: newRepos?.n ?? 0,
    approved_contents_today: approved?.n ?? 0,
    feed_pool_count: pool?.n ?? 0,
    approved_content_total: approvedTotal?.n ?? 0,
    draft_queue: drafts?.n ?? 0,
    repositories_total: repos?.n ?? 0,
    tasks: { pending: tasks?.pending ?? 0, running: tasks?.running ?? 0, succeeded_today: tasks?.succeeded ?? 0, failed: tasks?.failed ?? 0, dead: tasks?.dead ?? 0 },
    ai_usage: aiUsage,
    quota,
  };
}

export async function runCleanup(db: Db, now: number = nowMs()): Promise<Record<string, number>> {
  const reaped = await reapExpiredTasks(db, now);
  const statements: DbStatement[] = [
    db.prepare("DELETE FROM collection_tasks WHERE status = 'succeeded' AND finished_at IS NOT NULL AND finished_at < ?").bind(now - 14 * 86_400_000),
    db.prepare("DELETE FROM collection_tasks WHERE status = 'dead' AND finished_at IS NOT NULL AND finished_at < ?").bind(now - 90 * 86_400_000),
    db.prepare("DELETE FROM collection_tasks WHERE status = 'failed' AND finished_at IS NOT NULL AND finished_at < ?").bind(now - 30 * 86_400_000),
    db.prepare('DELETE FROM repository_snapshots WHERE captured_at < ?').bind(now - 90 * 86_400_000),
    db.prepare('DELETE FROM content_generation_tasks WHERE finished_at IS NOT NULL AND finished_at < ?').bind(now - 180 * 86_400_000),
    db.prepare('DELETE FROM auth_sessions WHERE expires_at < ? OR revoked_at IS NOT NULL').bind(now - 30 * 86_400_000),
    db.prepare('DELETE FROM user_interactions WHERE created_at < ?').bind(now - 90 * 86_400_000),
    db.prepare('DELETE FROM feed_impressions WHERE updated_at < ?').bind(now - 14 * 86_400_000),
    db.prepare('DELETE FROM github_search_cache WHERE expires_at < ?').bind(now),
    db.prepare('DELETE FROM github_search_items WHERE last_seen_at < ?').bind(now - 90 * 86_400_000),
    db.prepare("DELETE FROM readme_translations WHERE status = 'failed' AND updated_at < ?").bind(now - 14 * 86_400_000),
    db.prepare('DELETE FROM readme_translation_usage WHERE day_key < ?').bind(dayKeyUtc(now - 35 * 86_400_000)),
  ];
  const results = await db.batch(statements);
  const deleted = results.reduce((sum, result) => sum + (result.meta.changes ?? 0), 0);
  return { reaped_leases: reaped, deleted_rows: deleted };
}

export async function hashDeviceId(deviceId: string): Promise<string> {
  return sha256Hex(`gitnote-device:${deviceId}`);
}
