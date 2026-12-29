-- 0007: dynamic discovery candidate pool, topic scan state, source provenance,
-- discovery observability, exposure tracking and recommendation signals.

ALTER TABLE repositories ADD COLUMN candidate_status TEXT NOT NULL DEFAULT 'discovered';
ALTER TABLE repositories ADD COLUMN evaluated_at INTEGER;
ALTER TABLE repositories ADD COLUMN eval_version TEXT;
ALTER TABLE repositories ADD COLUMN eval_score REAL;
ALTER TABLE repositories ADD COLUMN eval_verdict TEXT;
ALTER TABLE repositories ADD COLUMN eval_json TEXT;
ALTER TABLE repositories ADD COLUMN next_eval_at INTEGER;
ALTER TABLE repositories ADD COLUMN discovery_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE repositories ADD COLUMN last_discovered_at INTEGER;
ALTER TABLE repositories ADD COLUMN last_expanded_at INTEGER;

UPDATE repositories SET
  candidate_status = CASE
    WHEN archived = 1 THEN 'archived'
    WHEN id IN (SELECT repo_id FROM feed_pool) THEN 'recommended'
    WHEN id IN (SELECT repo_id FROM project_contents WHERE status = 'approved') THEN 'qualified'
    WHEN id IN (SELECT repo_id FROM quality_scores WHERE eligibility = 'reject') THEN 'not_recommended'
    ELSE 'pending_eval'
  END,
  evaluated_at = COALESCE((SELECT MAX(computed_at) FROM quality_scores q WHERE q.repo_id = repositories.id), NULL),
  discovery_count = 1,
  last_discovered_at = COALESCE(last_discovered_at, first_seen_at);

CREATE INDEX IF NOT EXISTS idx_repos_candidate_status ON repositories (candidate_status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_repos_next_eval ON repositories (next_eval_at, candidate_status);
CREATE INDEX IF NOT EXISTS idx_repos_last_discovered ON repositories (last_discovered_at DESC);

CREATE TABLE IF NOT EXISTS repository_discovery_sources (
  repo_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  source_type TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  seen_count INTEGER NOT NULL DEFAULT 1,
  last_run_id TEXT,
  PRIMARY KEY (repo_id, source_id)
);
CREATE INDEX IF NOT EXISTS idx_repo_sources_source ON repository_discovery_sources (source_id, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_repo_sources_type ON repository_discovery_sources (source_type, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS discovery_runs (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  source_type TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'failed', 'limited', 'skipped')),
  query_text TEXT,
  page INTEGER,
  discovered INTEGER NOT NULL DEFAULT 0,
  new_repos INTEGER NOT NULL DEFAULT 0,
  duplicates INTEGER NOT NULL DEFAULT 0,
  filtered INTEGER NOT NULL DEFAULT 0,
  enqueued INTEGER NOT NULL DEFAULT 0,
  api_calls INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  duration_ms INTEGER,
  detail_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_discovery_runs_source_time ON discovery_runs (source_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_discovery_runs_time ON discovery_runs (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_discovery_runs_status ON discovery_runs (status, started_at DESC);

-- Rebuild discovery_sources so the supported source_type set can grow without code hacks.
CREATE TABLE IF NOT EXISTS discovery_sources_v2 (
  id TEXT PRIMARY KEY,
  source_type TEXT NOT NULL CHECK (source_type IN (
    'TRENDING_PAGE', 'SEARCH_TOPIC_NEW', 'SEARCH_TOPIC_TOP', 'SEARCH_LANGUAGE_ACTIVE', 'SEARCH_KEYWORD',
    'SEARCH_GROWTH', 'TOPIC_SCAN', 'PUBLIC_EVENTS', 'SIMILAR_REPO', 'MANUAL'
  )),
  category_slug TEXT,
  query_template TEXT,
  params_json TEXT NOT NULL DEFAULT '{}',
  interval_minutes INTEGER NOT NULL DEFAULT 1440,
  priority INTEGER NOT NULL DEFAULT 5,
  hourly_budget INTEGER NOT NULL DEFAULT 10,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at INTEGER,
  next_run_at INTEGER,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  total_runs INTEGER NOT NULL DEFAULT 0,
  total_discovered INTEGER NOT NULL DEFAULT 0,
  total_new_repos INTEGER NOT NULL DEFAULT 0,
  avg_yield REAL NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
INSERT INTO discovery_sources_v2
  (id, source_type, category_slug, query_template, params_json, interval_minutes, priority, hourly_budget, enabled, last_run_at, next_run_at, consecutive_failures, created_at, updated_at)
SELECT id, source_type, category_slug, query_template, params_json, interval_minutes, priority, hourly_budget, enabled, last_run_at, next_run_at, consecutive_failures, created_at, updated_at
FROM discovery_sources;
DROP TABLE discovery_sources;
ALTER TABLE discovery_sources_v2 RENAME TO discovery_sources;
CREATE INDEX IF NOT EXISTS idx_sources_due ON discovery_sources (enabled, next_run_at, priority);
CREATE INDEX IF NOT EXISTS idx_sources_type ON discovery_sources (source_type, enabled);

CREATE TABLE IF NOT EXISTS github_topics (
  topic TEXT PRIMARY KEY,
  category_slug TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 10,
  cursor_page INTEGER NOT NULL DEFAULT 0,
  max_pages INTEGER NOT NULL DEFAULT 2,
  interval_minutes INTEGER NOT NULL DEFAULT 4320,
  last_scanned_at INTEGER,
  next_scan_at INTEGER,
  scanned_count INTEGER NOT NULL DEFAULT 0,
  discovered_count INTEGER NOT NULL DEFAULT 0,
  new_repo_count INTEGER NOT NULL DEFAULT 0,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  avg_yield REAL NOT NULL DEFAULT 0,
  source_origin TEXT NOT NULL DEFAULT 'seed',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_github_topics_due ON github_topics (enabled, next_scan_at, priority);

ALTER TABLE feed_pool ADD COLUMN growth_score REAL NOT NULL DEFAULT 0;
ALTER TABLE feed_pool ADD COLUMN star_delta_7d INTEGER NOT NULL DEFAULT 0;
ALTER TABLE feed_pool ADD COLUMN stars_7d_ago INTEGER;
ALTER TABLE feed_pool ADD COLUMN first_published_at INTEGER;
UPDATE feed_pool SET first_published_at = COALESCE(published_at, updated_at);
CREATE INDEX IF NOT EXISTS idx_feed_growth ON feed_pool (growth_score DESC, quality_score DESC);
CREATE INDEX IF NOT EXISTS idx_feed_lifecycle_published ON feed_pool (lifecycle, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_feed_stars_quality ON feed_pool (stars, quality_score DESC);

CREATE TABLE IF NOT EXISTS feed_exposures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repo_id TEXT NOT NULL,
  slot TEXT,
  position INTEGER,
  session_id TEXT,
  day_key TEXT NOT NULL,
  shown_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_exposures_user_time ON feed_exposures (user_id, shown_at DESC);
CREATE INDEX IF NOT EXISTS idx_exposures_repo_time ON feed_exposures (repo_id, shown_at DESC);
CREATE INDEX IF NOT EXISTS idx_exposures_day ON feed_exposures (day_key);

CREATE INDEX IF NOT EXISTS idx_interactions_user_type_repo ON user_interactions (user_id, event_type, repo_id, created_at DESC);

CREATE TABLE IF NOT EXISTS github_api_usage_daily (
  day_key TEXT NOT NULL,
  resource TEXT NOT NULL,
  bucket TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day_key, resource, bucket)
);

CREATE TABLE IF NOT EXISTS github_etag_cache (
  cache_key TEXT PRIMARY KEY,
  etag TEXT NOT NULL,
  body_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_github_etag_expires ON github_etag_cache (expires_at);
