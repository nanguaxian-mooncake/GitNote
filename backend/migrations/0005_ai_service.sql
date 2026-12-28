-- 0005: SiliconFlow AI service guard, observability, task locks and embedding cache.
ALTER TABLE readme_translations ADD COLUMN cache_version TEXT;

CREATE TABLE IF NOT EXISTS ai_call_logs (
  id TEXT PRIMARY KEY,
  day_key TEXT NOT NULL,
  feature TEXT NOT NULL,
  task_type TEXT NOT NULL,
  provider TEXT NOT NULL,
  model_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('success', 'failed', 'blocked', 'cache_hit')),
  http_status INTEGER,
  error_code TEXT,
  retryable INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  cost_micros INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_call_logs_day ON ai_call_logs (day_key, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_call_logs_feature ON ai_call_logs (feature, day_key, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_feature_usage_daily (
  day_key TEXT NOT NULL,
  feature TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  blocked INTEGER NOT NULL DEFAULT 0,
  cache_hits INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  rate_limited INTEGER NOT NULL DEFAULT 0,
  timeouts INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day_key, feature)
);

CREATE TABLE IF NOT EXISTS ai_circuit_state (
  provider TEXT NOT NULL,
  model_id TEXT NOT NULL,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  open_until INTEGER,
  last_error_code TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (provider, model_id)
);

CREATE TABLE IF NOT EXISTS ai_task_locks (
  lock_key TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS repo_embeddings (
  repo_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_sha256 TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  vector_json TEXT NOT NULL,
  provider TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (repo_id, model_id, source_kind)
);
CREATE INDEX IF NOT EXISTS idx_repo_embeddings_model ON repo_embeddings (model_id, source_kind);
