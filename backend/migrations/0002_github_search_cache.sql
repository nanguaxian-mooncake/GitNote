CREATE TABLE IF NOT EXISTS github_search_cache (
  cache_key TEXT PRIMARY KEY,
  query_text TEXT NOT NULL,
  page INTEGER NOT NULL,
  items_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_github_search_cache_expires ON github_search_cache (expires_at);
