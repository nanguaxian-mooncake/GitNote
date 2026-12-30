-- 0010: external curated discovery channel (HelloGitHub monthly, weekly hot articles, project explainer series).
-- Project entities stay in `repositories` (deduped by github_id / full_name_lower); source records live here.

CREATE TABLE IF NOT EXISTS featured_collections (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('monthly', 'weekly_hot', 'explainer')),
  source_name TEXT NOT NULL,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  issue_number INTEGER,
  published_at INTEGER,
  author TEXT,
  external_rev TEXT,
  etag TEXT,
  meta_json TEXT NOT NULL DEFAULT '{}',
  entries_count INTEGER NOT NULL DEFAULT 0,
  first_synced_at INTEGER NOT NULL,
  last_synced_at INTEGER NOT NULL,
  UNIQUE (provider, source_kind, external_id)
);
CREATE INDEX IF NOT EXISTS idx_featured_collections_kind ON featured_collections (source_kind, issue_number DESC, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_featured_collections_published ON featured_collections (published_at DESC);

CREATE TABLE IF NOT EXISTS featured_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  collection_id TEXT NOT NULL REFERENCES featured_collections(id) ON DELETE CASCADE,
  repo_id TEXT REFERENCES repositories(id) ON DELETE SET NULL,
  repo_full_name TEXT NOT NULL,
  repo_full_name_lower TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_name TEXT NOT NULL,
  source_category TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  UNIQUE (collection_id, repo_full_name_lower)
);
CREATE INDEX IF NOT EXISTS idx_featured_entries_collection ON featured_entries (collection_id, position);
CREATE INDEX IF NOT EXISTS idx_featured_entries_repo ON featured_entries (repo_id, source_kind);
CREATE INDEX IF NOT EXISTS idx_featured_entries_full_name ON featured_entries (repo_full_name_lower);
CREATE INDEX IF NOT EXISTS idx_featured_entries_pending ON featured_entries (repo_id, repo_full_name_lower);

CREATE TABLE IF NOT EXISTS featured_sync_state (
  provider TEXT PRIMARY KEY,
  source_kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'running', 'succeeded', 'failed')),
  last_run_at INTEGER,
  last_success_at INTEGER,
  last_error TEXT,
  etag TEXT,
  last_modified TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  next_run_at INTEGER,
  last_detail_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS featured_sync_runs (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'skipped')),
  collections_seen INTEGER NOT NULL DEFAULT 0,
  collections_new INTEGER NOT NULL DEFAULT 0,
  collections_updated INTEGER NOT NULL DEFAULT 0,
  entries_seen INTEGER NOT NULL DEFAULT 0,
  entries_new INTEGER NOT NULL DEFAULT 0,
  repos_resolved INTEGER NOT NULL DEFAULT 0,
  repos_pending INTEGER NOT NULL DEFAULT 0,
  http_requests INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  duration_ms INTEGER,
  detail_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_featured_runs_provider_time ON featured_sync_runs (provider, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_featured_runs_time ON featured_sync_runs (started_at DESC);
