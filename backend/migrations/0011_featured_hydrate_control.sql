-- 0011: operational pause/resume control for featured repository hydration.
CREATE TABLE IF NOT EXISTS featured_hydrate_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  paused INTEGER NOT NULL DEFAULT 0,
  paused_at INTEGER,
  resumed_at INTEGER,
  updated_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO featured_hydrate_state (id, paused, updated_at) VALUES (1, 0, 0);
