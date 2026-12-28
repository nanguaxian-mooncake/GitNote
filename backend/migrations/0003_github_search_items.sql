CREATE TABLE IF NOT EXISTS github_search_items (
  full_name_lower TEXT PRIMARY KEY,
  github_id INTEGER NOT NULL,
  item_json TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_github_search_items_github_id ON github_search_items (github_id);
