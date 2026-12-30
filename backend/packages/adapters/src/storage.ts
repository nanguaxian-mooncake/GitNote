import type { Db, DbStatement } from './db.ts';
import type { GitHubRelease, ImageCandidate, ScoringConfig } from '../../domain/src/types.ts';
import {
  buildDiscoverySourceSeeds,
  buildTopicScanSeeds,
  CATEGORIES,
  CATEGORY_BY_SLUG,
  LANGUAGE_SEEDS,
  SCORING_CONFIG_V1,
} from '../../domain/src/config.ts';
import { dayKeyUtc, isoFromMs, msFromIso, nowMs } from '../../domain/src/time.ts';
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
    const existing = await db
      .prepare('SELECT id, source_type, category_slug, query_template, params_json, interval_minutes, priority, hourly_budget, enabled FROM discovery_sources WHERE id = ?')
      .bind(source.id)
      .first<{
        id: string;
        source_type: string;
        category_slug: string | null;
        query_template: string | null;
        params_json: string;
        interval_minutes: number;
        priority: number;
        hourly_budget: number;
        enabled: number;
      }>();
    const paramsJson = JSON.stringify(source.params);
    if (!existing) {
      await db
        .prepare(
          `INSERT INTO discovery_sources
            (id, source_type, category_slug, query_template, params_json, interval_minutes, priority, hourly_budget, enabled, next_run_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .bind(source.id, source.sourceType, source.categorySlug, source.queryTemplate, paramsJson, source.intervalMinutes, source.priority, source.hourlyBudget, now, now, now)
        .run();
      sourcesCount++;
      continue;
    }
    const changed =
      existing.source_type !== source.sourceType ||
      existing.category_slug !== source.categorySlug ||
      existing.query_template !== source.queryTemplate ||
      existing.params_json !== paramsJson ||
      Number(existing.interval_minutes) !== source.intervalMinutes ||
      Number(existing.priority) !== source.priority ||
      Number(existing.hourly_budget) !== source.hourlyBudget ||
      Number(existing.enabled) !== 1;
    if (changed) {
      await db
        .prepare(
          `UPDATE discovery_sources
           SET source_type = ?, category_slug = ?, query_template = ?, params_json = ?, interval_minutes = ?, priority = ?, hourly_budget = ?,
               enabled = 1,
               next_run_at = CASE WHEN enabled = 0 THEN ? ELSE COALESCE(next_run_at, ?) END,
               consecutive_failures = CASE WHEN enabled = 0 THEN 0 ELSE consecutive_failures END,
               updated_at = ?
           WHERE id = ?`,
        )
        .bind(source.sourceType, source.categorySlug, source.queryTemplate, paramsJson, source.intervalMinutes, source.priority, source.hourlyBudget, now, now, now, source.id)
        .run();
    }
  }
  for (const scan of buildTopicScanSeeds()) {
    const existing = await db.prepare('SELECT topic FROM github_topics WHERE topic = ?').bind(scan.topic).first();
    if (!existing) {
      await db
        .prepare(
          `INSERT INTO github_topics (topic, category_slug, enabled, priority, cursor_page, max_pages, interval_minutes, next_scan_at, source_origin, created_at, updated_at)
           VALUES (?, ?, 1, ?, 0, ?, ?, ?, 'seed', ?, ?)`,
        )
        .bind(scan.topic, scan.categorySlug, scan.priority, scan.maxPages, scan.intervalMinutes, now, now, now)
        .run();
    }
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
  candidate_status: string;
  evaluated_at: number | null;
  eval_version: string | null;
  eval_score: number | null;
  eval_verdict: string | null;
  eval_json: string | null;
  next_eval_at: number | null;
  discovery_count: number;
  last_discovered_at: number | null;
  last_expanded_at: number | null;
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
    candidate_status: 'discovered',
    evaluated_at: null,
    eval_version: null,
    eval_score: null,
    eval_verdict: null,
    eval_json: null,
    next_eval_at: null,
    discovery_count: 0,
    last_discovered_at: null,
    last_expanded_at: null,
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
  growth_score: number;
  value_score: number;
  activity_score: number;
  community_score: number;
  completeness_score: number;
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
  generation_mode?: string;
  degraded?: number;
  fallback_reason?: string | null;
  extraction_meta_json?: string | null;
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
    generationMode?: 'ai' | 'template' | 'rules';
    degraded?: boolean;
    fallbackReason?: string | null;
    extractionMeta?: Record<string, unknown> | null;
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
        confidence, evidence_json, tokens_in, tokens_out, cost_micros, generated_at, reviewed_at, created_at, updated_at,
        generation_mode, degraded, fallback_reason, extraction_meta_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id, input.repoId, version, input.sourceFingerprint, input.modelId, input.promptVersion, input.schemaVersion ?? 'v1', input.status,
      input.content.title_zh, input.content.tagline_zh, input.content.summary_zh, JSON.stringify(input.content.features), JSON.stringify(input.content.highlights),
      JSON.stringify(input.content.use_cases), JSON.stringify(input.content.audience), JSON.stringify(input.content.tech_stack), input.content.category_slug,
      JSON.stringify(input.content.topics), input.content.reason_zh, null, null, input.content.confidence,
      JSON.stringify(input.content.value_evidence), input.tokensIn ?? 0, input.tokensOut ?? 0, input.costMicros ?? 0, input.generatedAt ?? now,
      input.status === 'approved' ? now : null, now, now,
      input.generationMode ?? 'ai', input.degraded ? 1 : 0, input.fallbackReason ?? null,
      input.extractionMeta ? JSON.stringify(input.extractionMeta) : null,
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
  const growthScore = score?.growth_score ?? 0;
  const scoreInputs = parseJson<Record<string, unknown>>(score?.inputs_json ?? '{}', {});
  const stars7dAgoRaw = scoreInputs.stars7dAgo;
  const stars7dAgo = typeof stars7dAgoRaw === 'number' && Number.isFinite(stars7dAgoRaw) ? Math.max(0, Math.trunc(stars7dAgoRaw)) : null;
  const starDelta7d = stars7dAgo !== null ? Math.max(0, repo.stars - stars7dAgo) : 0;
  const lifecycle = score?.eligibility === 'emerging' ? 'emerging' : repo.lifecycle;
  const statements: DbStatement[] = [
    db.prepare("UPDATE project_contents SET status = 'superseded', updated_at = ? WHERE repo_id = ? AND status = 'approved' AND id <> ?").bind(now, content.repo_id, content.id),
    db.prepare("UPDATE project_contents SET status = 'superseded', updated_at = ? WHERE repo_id = ? AND status = 'draft' AND content_version < ? AND id <> ?").bind(now, content.repo_id, content.content_version, content.id),
    db.prepare("UPDATE project_contents SET status = 'approved', reviewed_at = ?, updated_at = ?, review_note = COALESCE(?, review_note) WHERE id = ?").bind(now, now, note, content.id),
    db
      .prepare(
        `INSERT INTO feed_pool (repo_id, category_slug, quality_score, popularity_score, lifecycle, published_at, cover_image_id, title_zh, tagline_zh, lang, stars, topics_json, freshness_bucket, growth_score, star_delta_7d, stars_7d_ago, first_published_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(repo_id) DO UPDATE SET
           category_slug = excluded.category_slug, quality_score = excluded.quality_score, popularity_score = excluded.popularity_score,
           lifecycle = excluded.lifecycle, published_at = COALESCE(feed_pool.published_at, excluded.published_at), cover_image_id = excluded.cover_image_id,
           title_zh = excluded.title_zh, tagline_zh = excluded.tagline_zh, lang = excluded.lang, stars = excluded.stars, topics_json = excluded.topics_json,
           freshness_bucket = excluded.freshness_bucket, growth_score = excluded.growth_score, star_delta_7d = excluded.star_delta_7d,
           stars_7d_ago = COALESCE(excluded.stars_7d_ago, feed_pool.stars_7d_ago),
           first_published_at = COALESCE(feed_pool.first_published_at, excluded.first_published_at), updated_at = excluded.updated_at`,
      )
      .bind(
        content.repo_id, content.category_slug, qualityScore, popularityScore, lifecycle, publishedAt, coverId, content.title_zh, content.tagline_zh, repo.language,
        repo.stars, content.topics_json, freshnessBucket(publishedAt, now), growthScore, starDelta7d, stars7dAgo, publishedAt, now,
      ),
    db
      .prepare(
        `UPDATE repositories SET candidate_status = 'recommended', evaluated_at = COALESCE(evaluated_at, ?),
           eval_score = COALESCE(?, eval_score), eval_verdict = COALESCE(?, eval_verdict), next_eval_at = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .bind(now, score?.quality_score ?? null, score?.eligibility ?? null, now, content.repo_id),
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
      db.prepare("UPDATE repositories SET candidate_status = 'not_recommended', next_eval_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL").bind(now + 7 * 86_400_000, now, content.repo_id),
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
    db.prepare("UPDATE repositories SET deleted_at = ?, candidate_status = 'archived', next_eval_at = NULL, updated_at = ? WHERE id = ?").bind(now, now, repoId),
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

export async function claimTask(
  db: Db,
  now: number = nowMs(),
  leaseMs: number = TASK_LEASE_MS,
  options: { excludeTaskTypes?: string[]; includeTaskTypes?: string[] } = {},
): Promise<TaskRow | null> {
  const exclude = [...new Set((options.excludeTaskTypes ?? []).filter(Boolean))];
  const include = [...new Set((options.includeTaskTypes ?? []).filter(Boolean))];
  const excludeSql = exclude.length > 0 ? `AND task_type NOT IN (${exclude.map(() => '?').join(',')})` : '';
  const includeSql = include.length > 0 ? `AND task_type IN (${include.map(() => '?').join(',')})` : '';
  const params: unknown[] = [now + leaseMs, now, now];
  if (exclude.length > 0) params.push(...exclude);
  if (include.length > 0) params.push(...include);
  const row = await db
    .prepare(
      `UPDATE collection_tasks
       SET status = 'running', attempts = attempts + 1, lease_until = ?, started_at = ?, finished_at = NULL
       WHERE id = (
         SELECT id FROM collection_tasks WHERE status = 'pending' AND run_after <= ? ${excludeSql} ${includeSql}
         ORDER BY priority DESC, run_after ASC, created_at ASC LIMIT 1
       ) AND status = 'pending'
       RETURNING *`,
    )
    .bind(...params)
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
  total_runs: number;
  total_discovered: number;
  total_new_repos: number;
  avg_yield: number;
  last_error: string | null;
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

export interface DiscoverySourceStatsPatch {
  ok: boolean;
  discovered: number;
  newRepos: number;
  apiCalls?: number;
  errorMessage?: string | null;
  now: number;
}

export async function finishDiscoverySourceRun(db: Db, sourceId: string, patch: DiscoverySourceStatsPatch): Promise<SourceRow | null> {
  const source = await getSource(db, sourceId);
  if (!source) return null;
  const failures = patch.ok ? 0 : source.consecutive_failures + 1;
  const runs = Number(source.total_runs ?? 0) + 1;
  const yieldRate = patch.discovered > 0 ? patch.newRepos / patch.discovered : 0;
  const previousAvg = Number(source.avg_yield ?? 0);
  const avgYield = runs <= 1 ? yieldRate : (previousAvg * (runs - 1) + yieldRate) / runs;
  const base = Math.max(30, Math.min(Number(source.interval_minutes ?? 1440), 10080));
  let factor = 1;
  if (!patch.ok) {
    factor = Math.min(6, 1 + failures * 0.75);
  } else if (yieldRate >= 0.25) {
    factor = 0.75;
  } else if (patch.discovered === 0 || patch.newRepos === 0) {
    factor = 1.5;
  }
  const effectiveInterval = Math.max(30, Math.min(10080, Math.round(base * factor)));
  const nextRunAt = patch.now + effectiveInterval * 60_000;
  await db
    .prepare(
      `UPDATE discovery_sources
       SET last_run_at = ?, next_run_at = ?, consecutive_failures = ?, total_runs = ?,
           total_discovered = total_discovered + ?, total_new_repos = total_new_repos + ?,
           avg_yield = ?, last_error = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      patch.now,
      nextRunAt,
      failures,
      runs,
      Math.max(0, Math.trunc(patch.discovered)),
      Math.max(0, Math.trunc(patch.newRepos)),
      Math.round(avgYield * 10000) / 10000,
      patch.ok ? null : (patch.errorMessage ?? 'discovery_failed').slice(0, 300),
      patch.now,
      sourceId,
    )
    .run();
  return getSource(db, sourceId);
}

export interface DiscoveryTaskOptions {
  maxSources?: number;
  maxTopics?: number;
  maxBacklog?: number;
}

function retryOffsetMinutes(source: SourceRow, now: number): number {
  const seed = [...source.id].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  return 5 + ((Math.floor(now / 60_000) + seed) % Math.max(5, Math.min(30, source.interval_minutes || 30)));
}

export async function enqueueDiscoveryTasks(
  db: Db,
  now: number = nowMs(),
  sourceIds?: string[],
  options: DiscoveryTaskOptions = {},
): Promise<{ created: number; sources: number; tasks: { id: string; source_id: string }[]; topics: number }> {
  if (!sourceIds) {
    const backlog = await db
      .prepare("SELECT COUNT(*) AS n FROM collection_tasks WHERE status IN ('pending', 'running')")
      .first<{ n: number }>();
    const maxBacklog = Math.max(10, Math.trunc(options.maxBacklog ?? 60));
    if (Number(backlog?.n ?? 0) >= maxBacklog) {
      return { created: 0, sources: 0, tasks: [], topics: 0 };
    }
  }
  const due = await getDueSources(db, now);
  const selectedCandidates = sourceIds ? due.filter((source) => sourceIds.includes(source.id)) : due;
  const maxSources = sourceIds ? selectedCandidates.length : Math.max(0, Math.min(Math.trunc(options.maxSources ?? 3), 50));
  const selected = selectedCandidates.slice(0, maxSources);
  let created = 0;
  let topicsQueued = 0;
  const tasks: { id: string; source_id: string }[] = [];
  for (const source of selected) {
    const params = parseJson<Record<string, unknown>>(source.params_json, {});
    const budget = Math.max(1, Number(source.hourly_budget ?? 4));
    const usedLastHour = await db
      .prepare("SELECT COUNT(*) AS n FROM collection_tasks WHERE task_type = 'DISCOVER' AND target_key = ? AND created_at >= ? AND created_at <= ?")
      .bind(source.id, now - 3_600_000, now)
      .first<{ n: number }>();
    if (Number(usedLastHour?.n ?? 0) >= budget) {
      await db
        .prepare('UPDATE discovery_sources SET next_run_at = ?, updated_at = ? WHERE id = ?')
        .bind(now + retryOffsetMinutes(source, now) * 60_000, now, source.id)
        .run();
      continue;
    }
    const isPageRotating = source.source_type !== 'TRENDING_PAGE';
    const maxPages = isPageRotating ? Math.max(1, Math.min(Number(params.max_pages ?? 1), 3)) : 1;
    const page = isPageRotating && params.rotate !== false ? Number(source.total_runs ?? 0) % maxPages : 0;
    const bucket = discoverySourceBucket(source.id, now, source.interval_minutes);
    const result = await enqueueTask(
      db,
      {
        taskType: 'DISCOVER',
        targetType: 'source',
        targetKey: source.id,
        payload: { source_id: source.id, source_type: source.source_type, params: { ...params, page }, page, category_slug: source.category_slug },
        priority: Math.max(1, Math.min(3, 4 - Math.floor(Number(source.priority ?? 4) / 2))),
        idempotencyKey: discoverIdempotencyKey(source.id, page, bucket),
      },
      now,
    );
    if (result.enqueued) {
      created++;
      tasks.push({ id: result.id, source_id: source.id });
    }
    // Reserve the source immediately so repeated scheduler ticks never enqueue duplicates before completion.
    await db
      .prepare('UPDATE discovery_sources SET last_run_at = ?, next_run_at = ?, updated_at = ? WHERE id = ?')
      .bind(now, now + source.interval_minutes * 60_000, now, source.id)
      .run();
  }
  if (!sourceIds) {
    const dueTopics = await getDueTopicScans(db, now, Math.max(0, Math.min(Math.trunc(options.maxTopics ?? 2), 10)));
    for (const topic of dueTopics) {
      const page = Number(topic.cursor_page ?? 0) % Math.max(1, Number(topic.max_pages ?? 1));
      const bucket = discoverySourceBucket(`topic_${topic.topic}`, now, topic.interval_minutes);
      const result = await enqueueTask(
        db,
        {
          taskType: 'DISCOVER',
          targetType: 'topic',
          targetKey: `topic:${topic.topic}`,
          payload: { source_id: `topic:${topic.topic}`, source_type: 'TOPIC_SCAN', topic: topic.topic, page, max_pages: topic.max_pages, category_slug: topic.category_slug },
          priority: Math.max(1, Math.min(3, 4 - Math.floor(Number(topic.priority ?? 4) / 2))),
          idempotencyKey: `topic:${topic.topic}:p${page}:${bucket}`,
        },
        now,
      );
      if (result.enqueued) {
        created++;
        topicsQueued++;
        tasks.push({ id: result.id, source_id: `topic:${topic.topic}` });
      }
      await db
        .prepare('UPDATE github_topics SET last_scanned_at = ?, next_scan_at = ?, updated_at = ? WHERE topic = ?')
        .bind(now, now + topic.interval_minutes * 60_000, now, topic.topic)
        .run();
    }
  }
  return { created, sources: selected.length, tasks, topics: topicsQueued };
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

// ---- Candidate pool, provenance & discovery observability ----

export async function recordRepositoryDiscovery(
  db: Db,
  input: { repoId: string; sourceId: string; sourceType: string; runId?: string | null; now?: number; isNew?: boolean },
): Promise<void> {
  const now = input.now ?? nowMs();
  const repo = await getRepositoryById(db, input.repoId);
  if (!repo) return;
  const nextStatus =
    repo.candidate_status === 'discovered' || !repo.candidate_status
      ? 'pending_eval'
      : repo.candidate_status === 'recommended' || repo.candidate_status === 'qualified'
        ? repo.candidate_status
        : repo.candidate_status;
  await db.batch([
    db
      .prepare(
        `INSERT INTO repository_discovery_sources (repo_id, source_id, source_type, first_seen_at, last_seen_at, seen_count, last_run_id)
         VALUES (?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(repo_id, source_id) DO UPDATE SET
           source_type = excluded.source_type, last_seen_at = excluded.last_seen_at,
           seen_count = repository_discovery_sources.seen_count + 1,
           last_run_id = COALESCE(excluded.last_run_id, repository_discovery_sources.last_run_id)`,
      )
      .bind(input.repoId, input.sourceId, input.sourceType, now, now, input.runId ?? null),
    db
      .prepare(
        `UPDATE repositories SET candidate_status = ?, discovery_count = discovery_count + 1,
           last_discovered_at = ?, updated_at = ? WHERE id = ?`,
      )
      .bind(nextStatus, now, now, input.repoId),
  ]);
  void input.isNew;
}

export interface CandidateEvaluationPatch {
  status: 'discovered' | 'pending_eval' | 'evaluating' | 'qualified' | 'recommended' | 'not_recommended' | 'recheck' | 'archived';
  verdict?: string | null;
  score?: number | null;
  version?: string | null;
  assessment?: Record<string, unknown> | null;
  evaluatedAt?: number | null;
  nextEvalAt?: number | null;
  now?: number;
}

export async function setCandidateEvaluation(db: Db, repoId: string, patch: CandidateEvaluationPatch): Promise<void> {
  const now = patch.now ?? nowMs();
  await db
    .prepare(
      `UPDATE repositories SET candidate_status = ?, eval_verdict = COALESCE(?, eval_verdict), eval_score = COALESCE(?, eval_score),
         eval_version = COALESCE(?, eval_version), eval_json = COALESCE(?, eval_json),
         evaluated_at = COALESCE(?, evaluated_at), next_eval_at = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      patch.status,
      patch.verdict ?? null,
      patch.score ?? null,
      patch.version ?? null,
      patch.assessment ? JSON.stringify(patch.assessment) : null,
      patch.evaluatedAt === undefined ? now : patch.evaluatedAt,
      patch.nextEvalAt === undefined ? null : patch.nextEvalAt,
      now,
      repoId,
    )
    .run();
}

export async function markCandidateStatus(
  db: Db,
  repoId: string,
  status: CandidateEvaluationPatch['status'],
  now: number = nowMs(),
  nextEvalAt: number | null = null,
): Promise<void> {
  await db
    .prepare('UPDATE repositories SET candidate_status = ?, next_eval_at = ?, updated_at = ? WHERE id = ?')
    .bind(status, nextEvalAt, now, repoId)
    .run();
}

export async function startDiscoveryRun(
  db: Db,
  input: { id: string; sourceId: string; sourceType: string; query?: string | null; page?: number | null; now?: number; detail?: Record<string, unknown> },
): Promise<void> {
  const now = input.now ?? nowMs();
  await db
    .prepare(
      `INSERT OR REPLACE INTO discovery_runs (id, source_id, source_type, started_at, status, query_text, page, detail_json)
       VALUES (?, ?, ?, ?, 'running', ?, ?, ?)`,
    )
    .bind(input.id, input.sourceId, input.sourceType, now, input.query ?? null, input.page ?? null, JSON.stringify(input.detail ?? {}))
    .run();
}

export async function finishDiscoveryRun(
  db: Db,
  runId: string,
  patch: {
    status: 'succeeded' | 'failed' | 'limited' | 'skipped';
    discovered?: number;
    newRepos?: number;
    duplicates?: number;
    filtered?: number;
    enqueued?: number;
    apiCalls?: number;
    errorCode?: string | null;
    errorMessage?: string | null;
    detail?: Record<string, unknown>;
    now?: number;
  },
): Promise<void> {
  const now = patch.now ?? nowMs();
  const existing = await db.prepare('SELECT started_at, detail_json FROM discovery_runs WHERE id = ?').bind(runId).first<{ started_at: number; detail_json: string }>();
  const startedAt = Number(existing?.started_at ?? now);
  const previousDetail = parseJson<Record<string, unknown>>(existing?.detail_json ?? '{}', {});
  const detail = { ...previousDetail, ...(patch.detail ?? {}) };
  await db
    .prepare(
      `UPDATE discovery_runs SET status = ?, finished_at = ?, discovered = ?, new_repos = ?, duplicates = ?, filtered = ?, enqueued = ?,
         api_calls = ?, error_code = ?, error_message = ?, duration_ms = ?, detail_json = ?
       WHERE id = ?`,
    )
    .bind(
      patch.status,
      now,
      Math.max(0, Math.trunc(patch.discovered ?? 0)),
      Math.max(0, Math.trunc(patch.newRepos ?? 0)),
      Math.max(0, Math.trunc(patch.duplicates ?? 0)),
      Math.max(0, Math.trunc(patch.filtered ?? 0)),
      Math.max(0, Math.trunc(patch.enqueued ?? 0)),
      Math.max(0, Math.trunc(patch.apiCalls ?? 0)),
      patch.errorCode ?? null,
      patch.errorMessage ? patch.errorMessage.slice(0, 500) : null,
      Math.max(0, now - startedAt),
      JSON.stringify(detail),
      runId,
    )
    .run();
}

export interface TopicScanRow {
  topic: string;
  category_slug: string | null;
  enabled: number;
  priority: number;
  cursor_page: number;
  max_pages: number;
  interval_minutes: number;
  last_scanned_at: number | null;
  next_scan_at: number | null;
  scanned_count: number;
  discovered_count: number;
  new_repo_count: number;
  consecutive_failures: number;
  avg_yield: number;
  source_origin: string;
  created_at: number;
  updated_at: number;
}

export async function listTopicScans(db: Db): Promise<TopicScanRow[]> {
  return (await db.prepare('SELECT * FROM github_topics ORDER BY priority ASC, topic ASC').all<TopicScanRow>()).results;
}

export async function getDueTopicScans(db: Db, now: number = nowMs(), limit = 2): Promise<TopicScanRow[]> {
  return (
    await db
      .prepare('SELECT * FROM github_topics WHERE enabled = 1 AND (next_scan_at IS NULL OR next_scan_at <= ?) ORDER BY priority ASC, COALESCE(last_scanned_at, 0) ASC, topic ASC LIMIT ?')
      .bind(now, Math.max(1, limit))
      .all<TopicScanRow>()
  ).results;
}

export async function finishTopicScanRun(
  db: Db,
  topic: string,
  patch: { ok: boolean; discovered: number; newRepos: number; nextPage: number; errorMessage?: string | null; now?: number },
): Promise<void> {
  const now = patch.now ?? nowMs();
  const row = await db.prepare('SELECT * FROM github_topics WHERE topic = ?').bind(topic).first<TopicScanRow>();
  if (!row) return;
  const failures = patch.ok ? 0 : Number(row.consecutive_failures ?? 0) + 1;
  const scanned = Number(row.scanned_count ?? 0) + 1;
  const yieldRate = patch.discovered > 0 ? patch.newRepos / patch.discovered : 0;
  const avgYield = scanned <= 1 ? yieldRate : (Number(row.avg_yield ?? 0) * (scanned - 1) + yieldRate) / scanned;
  const base = Math.max(360, Math.min(Number(row.interval_minutes ?? 4320), 10080));
  const factor = !patch.ok ? Math.min(6, 1 + failures * 0.75) : yieldRate >= 0.2 ? 0.7 : patch.newRepos === 0 ? 1.4 : 1;
  const interval = Math.max(360, Math.min(10080, Math.round(base * factor)));
  await db
    .prepare(
      `UPDATE github_topics SET cursor_page = ?, last_scanned_at = ?, next_scan_at = ?, scanned_count = ?,
         discovered_count = discovered_count + ?, new_repo_count = new_repo_count + ?,
         consecutive_failures = ?, avg_yield = ?, interval_minutes = ?, updated_at = ?
       WHERE topic = ?`,
    )
    .bind(
      Math.max(0, Math.trunc(patch.nextPage)) % Math.max(1, Number(row.max_pages ?? 1)),
      now,
      now + interval * 60_000,
      scanned,
      Math.max(0, Math.trunc(patch.discovered)),
      Math.max(0, Math.trunc(patch.newRepos)),
      failures,
      Math.round(avgYield * 10000) / 10000,
      interval,
      now,
      topic,
    )
    .run();
  void patch.errorMessage;
}

export async function addDynamicTopic(db: Db, topic: string, categorySlug: string | null, now: number = nowMs()): Promise<boolean> {
  const normalized = topic.trim().toLowerCase().replace(/[^a-z0-9+#.-]+/g, '-').slice(0, 48);
  if (!normalized || normalized.length < 2) return false;
  const existing = await db.prepare('SELECT topic FROM github_topics WHERE topic = ?').bind(normalized).first();
  if (existing) return false;
  const result = await db
    .prepare(
      `INSERT OR IGNORE INTO github_topics (topic, category_slug, enabled, priority, cursor_page, max_pages, interval_minutes, next_scan_at, source_origin, created_at, updated_at)
       VALUES (?, ?, 1, 20, 0, 1, 7200, ?, 'discovered', ?, ?)`,
    )
    .bind(normalized, categorySlug, now + 2 * 3_600_000, now, now)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function recordGithubApiUsage(
  db: Db,
  input: { resource: string; bucket: string; status: number; now?: number },
): Promise<void> {
  const now = input.now ?? nowMs();
  await db
    .prepare(
      `INSERT INTO github_api_usage_daily (day_key, resource, bucket, requests, errors, updated_at)
       VALUES (?, ?, ?, 1, ?, ?)
       ON CONFLICT(day_key, resource, bucket) DO UPDATE SET
         requests = requests + 1, errors = errors + excluded.errors, updated_at = excluded.updated_at`,
    )
    .bind(dayKeyUtc(now), input.resource, input.bucket, input.status === 0 || input.status >= 400 ? 1 : 0, now)
    .run();
}

export async function getGithubEtagCache(db: Db, cacheKey: string, now: number): Promise<{ etag: string; bodyJson: string } | null> {
  const row = await db.prepare('SELECT etag, body_json, expires_at FROM github_etag_cache WHERE cache_key = ?').bind(cacheKey).first<{ etag: string; body_json: string; expires_at: number }>();
  if (!row || Number(row.expires_at) <= now) return null;
  return { etag: row.etag, bodyJson: row.body_json };
}

export async function putGithubEtagCache(db: Db, cacheKey: string, etag: string, bodyJson: string, ttlMs: number, now: number): Promise<void> {
  await db
    .prepare('INSERT OR REPLACE INTO github_etag_cache (cache_key, etag, body_json, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(cacheKey, etag, bodyJson, now + Math.max(30_000, ttlMs), now)
    .run();
}

export async function recordExposures(
  db: Db,
  userId: string,
  items: { repo_id: string; slot?: string | null; position?: number | null; session_id?: string | null; shown_at?: number | null }[],
  now: number = nowMs(),
): Promise<void> {
  if (items.length === 0) return;
  const statements = items.slice(0, 50).map((item) =>
    db
      .prepare(
        `INSERT INTO feed_exposures (user_id, repo_id, slot, position, session_id, day_key, shown_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        userId,
        item.repo_id.slice(0, 80),
        item.slot ? item.slot.slice(0, 32) : null,
        item.position === null || item.position === undefined ? null : Math.max(0, Math.trunc(item.position)),
        item.session_id ? item.session_id.slice(0, 64) : null,
        dayKeyUtc(item.shown_at ?? now),
        item.shown_at ?? now,
      ),
  );
  await db.batch(statements);
}

export async function scheduleTrackedRefresh(
  db: Db,
  now: number = nowMs(),
  limit = 24,
): Promise<{ candidates: number; enqueued: number }> {
  const rows = await db
    .prepare(
      `SELECT r.id AS repo_id FROM repositories r
       LEFT JOIN feed_pool fp ON fp.repo_id = r.id
       WHERE r.deleted_at IS NULL AND r.archived = 0
         AND (fp.repo_id IS NOT NULL OR r.candidate_status IN ('recommended', 'qualified'))
         AND (r.last_synced_at IS NULL OR r.last_synced_at <= ?)
       ORDER BY CASE WHEN r.last_synced_at IS NULL THEN 0 ELSE r.last_synced_at END ASC
       LIMIT ?`,
    )
    .bind(now - 6 * 3_600_000, Math.max(1, Math.min(limit, 100)))
    .all<{ repo_id: string }>();
  let enqueued = 0;
  for (const row of rows.results) {
    const result = await enqueueTask(
      db,
      {
        taskType: 'REFRESH_TRACKED',
        targetType: 'repo',
        targetKey: row.repo_id,
        payload: { repo_id: row.repo_id },
        priority: 2,
        idempotencyKey: `refresh:${row.repo_id}:${dayKeyUtc(now)}`,
      },
      now,
    );
    if (result.enqueued) enqueued++;
  }
  return { candidates: rows.results.length, enqueued };
}

export async function scheduleCandidateReevaluations(
  db: Db,
  now: number = nowMs(),
  limit = 10,
): Promise<{ candidates: number; enqueued: number }> {
  const rows = await db
    .prepare(
      `SELECT id AS repo_id FROM repositories
       WHERE deleted_at IS NULL AND candidate_status IN ('not_recommended', 'recheck')
         AND (next_eval_at IS NULL AND evaluated_at IS NOT NULL AND evaluated_at <= ?
              OR next_eval_at IS NOT NULL AND next_eval_at <= ?)
       ORDER BY COALESCE(next_eval_at, evaluated_at) ASC
       LIMIT ?`,
    )
    .bind(now - 14 * 86_400_000, now, Math.max(1, Math.min(limit, 50)))
    .all<{ repo_id: string }>();
  let enqueued = 0;
  for (const row of rows.results) {
    await db.prepare("UPDATE repositories SET candidate_status = 'recheck', updated_at = ? WHERE id = ?").bind(now, row.repo_id).run();
    const result = await enqueueTask(
      db,
      {
        taskType: 'FETCH_REPO',
        targetType: 'repo',
        targetKey: row.repo_id,
        payload: { repo_id: row.repo_id, source: 'reevaluation', reevaluate: true },
        priority: 2,
        idempotencyKey: `reeval:${row.repo_id}:${dayKeyUtc(now)}`,
      },
      now,
    );
    if (result.enqueued) enqueued++;
  }
  return { candidates: rows.results.length, enqueued };
}

export async function schedulePendingEvaluations(
  db: Db,
  now: number = nowMs(),
  limit = 10,
): Promise<{ candidates: number; enqueued: number }> {
  const rows = await db
    .prepare(
      `SELECT r.id AS repo_id FROM repositories r
       WHERE r.deleted_at IS NULL AND r.candidate_status IN ('discovered', 'pending_eval') AND r.evaluated_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM collection_tasks ct
           WHERE ct.task_type = 'FETCH_REPO' AND ct.target_key = r.id AND ct.status IN ('pending', 'running')
         )
       ORDER BY r.first_seen_at ASC LIMIT ?`,
    )
    .bind(Math.max(1, Math.min(limit, 50)))
    .all<{ repo_id: string }>();
  let enqueued = 0;
  for (const row of rows.results) {
    const open = await db
      .prepare("SELECT id FROM collection_tasks WHERE task_type = 'FETCH_REPO' AND target_key = ? AND status IN ('pending', 'running') LIMIT 1")
      .bind(row.repo_id)
      .first<{ id: string }>();
    if (open) continue;
    const result = await enqueueTask(
      db,
      {
        taskType: 'FETCH_REPO',
        targetType: 'repo',
        targetKey: row.repo_id,
        payload: { repo_id: row.repo_id, source: 'pending_eval' },
        priority: 3,
        idempotencyKey: `pending:${row.repo_id}:${dayKeyUtc(now)}`,
      },
      now,
    );
    if (result.enqueued) enqueued++;
  }
  return { candidates: rows.results.length, enqueued };
}

export async function getDiscoveryStatus(db: Db, now: number = nowMs()): Promise<Record<string, unknown>> {
  const sources = await listSources(db);
  const topics = await listTopicScans(db);
  const recentRuns = (
    await db.prepare('SELECT * FROM discovery_runs ORDER BY started_at DESC LIMIT 30').all<Record<string, unknown>>()
  ).results;
  const candidateCounts = (
    await db.prepare('SELECT candidate_status AS status, COUNT(*) AS n FROM repositories WHERE deleted_at IS NULL GROUP BY candidate_status').all<{ status: string; n: number }>()
  ).results;
  const apiUsage = (
    await db.prepare('SELECT resource, bucket, SUM(requests) AS requests, SUM(errors) AS errors FROM github_api_usage_daily WHERE day_key = ? GROUP BY resource, bucket')
      .bind(dayKeyUtc(now))
      .all<Record<string, unknown>>()
  ).results;
  const quota = (await db.prepare('SELECT resource, remaining, limit_value, reset_at, blocked_until, updated_at FROM api_quota_state ORDER BY resource').all()).results;
  const pendingEval = await db.prepare("SELECT COUNT(*) AS n FROM repositories WHERE deleted_at IS NULL AND candidate_status IN ('discovered', 'pending_eval', 'evaluating', 'recheck')").first<{ n: number }>();
  const feedPool = await db.prepare('SELECT COUNT(*) AS n FROM feed_pool').first<{ n: number }>();
  return {
    generated_at: new Date(now).toISOString(),
    sources: sources.map((source) => ({
      id: source.id,
      source_type: source.source_type,
      category_slug: source.category_slug,
      enabled: Boolean(source.enabled),
      interval_minutes: source.interval_minutes,
      priority: source.priority,
      hourly_budget: source.hourly_budget,
      last_run_at: source.last_run_at ? isoFromMs(source.last_run_at) : null,
      next_run_at: source.next_run_at ? isoFromMs(source.next_run_at) : null,
      consecutive_failures: source.consecutive_failures,
      total_runs: source.total_runs,
      total_discovered: source.total_discovered,
      total_new_repos: source.total_new_repos,
      avg_yield: source.avg_yield,
      last_error: source.last_error,
    })),
    topics: topics.map((topic) => ({
      topic: topic.topic,
      category_slug: topic.category_slug,
      enabled: Boolean(topic.enabled),
      priority: topic.priority,
      cursor_page: topic.cursor_page,
      max_pages: topic.max_pages,
      interval_minutes: topic.interval_minutes,
      last_scanned_at: topic.last_scanned_at ? isoFromMs(topic.last_scanned_at) : null,
      next_scan_at: topic.next_scan_at ? isoFromMs(topic.next_scan_at) : null,
      scanned_count: topic.scanned_count,
      discovered_count: topic.discovered_count,
      new_repo_count: topic.new_repo_count,
      consecutive_failures: topic.consecutive_failures,
      avg_yield: topic.avg_yield,
      source_origin: topic.source_origin,
    })),
    recent_runs: recentRuns,
    candidate_counts: Object.fromEntries(candidateCounts.map((row) => [row.status, Number(row.n)])),
    pending_eval_count: Number(pendingEval?.n ?? 0),
    feed_pool_count: Number(feedPool?.n ?? 0),
    api_usage_today: apiUsage,
    quota,
  };
}

export async function getRecommendationMetrics(db: Db, dayKey: string): Promise<Record<string, unknown>> {
  const start = Date.parse(`${dayKey}T00:00:00.000Z`);
  const end = start + 86_400_000;
  const first = async <T>(sql: string, ...params: unknown[]): Promise<T | null> => db.prepare(sql).bind(...params).first<T>();
  const exposures = await first<{ n: number }>('SELECT COUNT(*) AS n FROM feed_exposures WHERE shown_at >= ? AND shown_at < ?', start, end);
  const uniqueExposed = await first<{ n: number }>('SELECT COUNT(DISTINCT repo_id) AS n FROM feed_exposures WHERE shown_at >= ? AND shown_at < ?', start, end);
  const newExposed = await first<{ n: number }>(
    `SELECT COUNT(DISTINCT e.repo_id) AS n FROM feed_exposures e
     JOIN feed_pool fp ON fp.repo_id = e.repo_id
     WHERE e.shown_at >= ? AND e.shown_at < ? AND fp.first_published_at >= ?`,
    start, end, start - 14 * 86_400_000,
  );
  const clicks = await first<{ n: number }>("SELECT COUNT(*) AS n FROM user_interactions WHERE event_type IN ('open', 'read', 'github_click') AND created_at >= ? AND created_at < ?", start, end);
  const bookmarks = await first<{ n: number }>("SELECT COUNT(*) AS n FROM user_interactions WHERE event_type = 'bookmark' AND created_at >= ? AND created_at < ?", start, end);
  const likes = await first<{ n: number }>("SELECT COUNT(*) AS n FROM user_interactions WHERE event_type = 'like' AND created_at >= ? AND created_at < ?", start, end);
  const hides = await first<{ n: number }>("SELECT COUNT(*) AS n FROM user_interactions WHERE event_type = 'hide' AND created_at >= ? AND created_at < ?", start, end);
  const duplicateExposure = await first<{ n: number }>(
    `SELECT COUNT(*) AS n FROM (
       SELECT user_id, repo_id, COUNT(*) AS c FROM feed_exposures
       WHERE shown_at >= ? AND shown_at < ? GROUP BY user_id, repo_id HAVING c > 1
     )`,
    start, end,
  );
  const categoryShare = (
    await db
      .prepare(
        `SELECT fp.category_slug AS category_slug, COUNT(*) AS exposures FROM feed_exposures e
         JOIN feed_pool fp ON fp.repo_id = e.repo_id
         WHERE e.shown_at >= ? AND e.shown_at < ? GROUP BY fp.category_slug ORDER BY exposures DESC`,
      )
      .bind(start, end)
      .all<{ category_slug: string; exposures: number }>()
  ).results;
  const totalExposures = Number(exposures?.n ?? 0);
  const discoveryRuns = await first<{ runs: number; succeeded: number; new_repos: number; discovered: number }>(
    `SELECT COUNT(*) AS runs, SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
            COALESCE(SUM(new_repos), 0) AS new_repos, COALESCE(SUM(discovered), 0) AS discovered
     FROM discovery_runs WHERE started_at >= ? AND started_at < ?`,
    start, end,
  );
  const newRepos = await first<{ n: number }>('SELECT COUNT(*) AS n FROM repositories WHERE first_seen_at >= ? AND first_seen_at < ?', start, end);
  const qualified = await first<{ n: number }>("SELECT COUNT(*) AS n FROM repositories WHERE evaluated_at >= ? AND evaluated_at < ? AND candidate_status IN ('qualified', 'recommended')", start, end);
  const evaluated = await first<{ n: number }>("SELECT COUNT(*) AS n FROM repositories WHERE evaluated_at >= ? AND evaluated_at < ?", start, end);
  const topSources = (
    await db
      .prepare(
        `SELECT source_id, source_type, COUNT(*) AS runs, SUM(new_repos) AS new_repos, SUM(discovered) AS discovered, SUM(enqueued) AS enqueued
         FROM discovery_runs WHERE started_at >= ? AND started_at < ?
         GROUP BY source_id, source_type ORDER BY new_repos DESC, discovered DESC LIMIT 10`,
      )
      .bind(start, end)
      .all<Record<string, unknown>>()
  ).results;
  return {
    day_key: dayKey,
    discovery: {
      runs_today: Number(discoveryRuns?.runs ?? 0),
      succeeded_today: Number(discoveryRuns?.succeeded ?? 0),
      new_repos_today: Number(newRepos?.n ?? 0),
      discovered_today: Number(discoveryRuns?.discovered ?? 0),
      evaluated_today: Number(evaluated?.n ?? 0),
      qualified_today: Number(qualified?.n ?? 0),
      pass_rate: Number(evaluated?.n ?? 0) > 0 ? Math.round((Number(qualified?.n ?? 0) / Number(evaluated?.n ?? 0)) * 1000) / 1000 : null,
      top_sources: topSources,
    },
    recommendation: {
      exposures: totalExposures,
      unique_exposed: Number(uniqueExposed?.n ?? 0),
      repeat_exposure_rate: totalExposures > 0 ? Math.round((Number(duplicateExposure?.n ?? 0) / Math.max(1, Number(uniqueExposed?.n ?? 0))) * 1000) / 1000 : 0,
      ctr: totalExposures > 0 ? Math.round((Number(clicks?.n ?? 0) / totalExposures) * 1000) / 1000 : 0,
      bookmark_rate: totalExposures > 0 ? Math.round((Number(bookmarks?.n ?? 0) / totalExposures) * 1000) / 1000 : 0,
      like_rate: totalExposures > 0 ? Math.round((Number(likes?.n ?? 0) / totalExposures) * 1000) / 1000 : 0,
      hide_rate: totalExposures > 0 ? Math.round((Number(hides?.n ?? 0) / totalExposures) * 1000) / 1000 : 0,
      new_project_exposure_ratio: Number(uniqueExposed?.n ?? 0) > 0 ? Math.round((Number(newExposed?.n ?? 0) / Number(uniqueExposed?.n ?? 0)) * 1000) / 1000 : 0,
      category_share: categoryShare.map((row) => ({
        category_slug: row.category_slug,
        exposures: Number(row.exposures),
        share: totalExposures > 0 ? Math.round((Number(row.exposures) / totalExposures) * 1000) / 1000 : 0,
      })),
    },
  };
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
  const candidates = await first<{ pending: number; qualified: number; recommended: number; rejected: number; archived: number }>(
    `SELECT
       SUM(CASE WHEN candidate_status IN ('discovered', 'pending_eval', 'evaluating', 'recheck') THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN candidate_status = 'qualified' THEN 1 ELSE 0 END) AS qualified,
       SUM(CASE WHEN candidate_status = 'recommended' THEN 1 ELSE 0 END) AS recommended,
       SUM(CASE WHEN candidate_status = 'not_recommended' THEN 1 ELSE 0 END) AS rejected,
       SUM(CASE WHEN candidate_status = 'archived' THEN 1 ELSE 0 END) AS archived
     FROM repositories WHERE deleted_at IS NULL`,
  );
  const discovery = await first<{ runs: number; new_repos: number; discovered: number }>(
    `SELECT COUNT(*) AS runs, COALESCE(SUM(new_repos), 0) AS new_repos, COALESCE(SUM(discovered), 0) AS discovered
     FROM discovery_runs WHERE started_at >= ? AND started_at < ?`,
    start,
    end,
  );
  return {
    day_key: dayKey,
    new_repositories: newRepos?.n ?? 0,
    approved_contents_today: approved?.n ?? 0,
    feed_pool_count: pool?.n ?? 0,
    approved_content_total: approvedTotal?.n ?? 0,
    draft_queue: drafts?.n ?? 0,
    repositories_total: repos?.n ?? 0,
    candidate_pool: {
      pending_eval: Number(candidates?.pending ?? 0),
      qualified: Number(candidates?.qualified ?? 0),
      recommended: Number(candidates?.recommended ?? 0),
      not_recommended: Number(candidates?.rejected ?? 0),
      archived: Number(candidates?.archived ?? 0),
    },
    discovery_runs_today: Number(discovery?.runs ?? 0),
    discovery_new_repos_today: Number(discovery?.new_repos ?? 0),
    discovery_discovered_today: Number(discovery?.discovered ?? 0),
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
    db.prepare('DELETE FROM readme_translations WHERE status = ? AND updated_at < ?').bind('ready', now - 365 * 86_400_000),
    db.prepare('DELETE FROM ai_call_logs WHERE created_at < ?').bind(now - 90 * 86_400_000),
    db.prepare('DELETE FROM ai_feature_usage_daily WHERE day_key < ?').bind(dayKeyUtc(now - 90 * 86_400_000)),
    db.prepare('DELETE FROM ai_provider_usage_daily WHERE day_key < ?').bind(dayKeyUtc(now - 90 * 86_400_000)),
    db.prepare('DELETE FROM user_ai_usage_daily WHERE day_key < ?').bind(dayKeyUtc(now - 90 * 86_400_000)),
    db.prepare('DELETE FROM ai_ip_rate_daily WHERE updated_at < ?').bind(now - 2 * 86_400_000),
    db.prepare('DELETE FROM ai_task_locks WHERE expires_at < ?').bind(now),
    db.prepare("DELETE FROM ai_job_chunks WHERE job_id IN (SELECT id FROM ai_jobs WHERE status IN ('completed', 'failed', 'expired') AND finished_at IS NOT NULL AND finished_at < ?)").bind(now - 30 * 86_400_000),
    db.prepare("DELETE FROM ai_jobs WHERE status IN ('completed', 'failed', 'expired') AND finished_at IS NOT NULL AND finished_at < ?").bind(now - 30 * 86_400_000),
    db.prepare('DELETE FROM discovery_runs WHERE started_at < ?').bind(now - 90 * 86_400_000),
    db.prepare('DELETE FROM feed_exposures WHERE shown_at < ?').bind(now - 30 * 86_400_000),
    db.prepare('DELETE FROM github_api_usage_daily WHERE day_key < ?').bind(dayKeyUtc(now - 60 * 86_400_000)),
    db.prepare('DELETE FROM github_etag_cache WHERE expires_at < ?').bind(now),
    db.prepare("DELETE FROM github_search_items WHERE last_seen_at < ?").bind(now - 90 * 86_400_000),
  ];
  const results = await db.batch(statements);
  const deleted = results.reduce((sum, result) => sum + (result.meta.changes ?? 0), 0);
  return { reaped_leases: reaped, deleted_rows: deleted };
}

export async function hashDeviceId(deviceId: string): Promise<string> {
  return sha256Hex(`gitnote-device:${deviceId}`);
}
