-- 0008: AI gateway jobs, chunk checkpoints, provider quota metrics, anonymous rate limits and content degradation metadata.

CREATE TABLE IF NOT EXISTS ai_jobs (
  id TEXT PRIMARY KEY,
  task_type TEXT NOT NULL,
  task_key TEXT NOT NULL UNIQUE,
  feature TEXT NOT NULL,
  user_id TEXT,
  provider_key TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'retrying', 'expired')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  next_run_at INTEGER NOT NULL,
  lease_owner TEXT,
  lease_expires_at INTEGER,
  deadline_at INTEGER,
  payload_json TEXT NOT NULL DEFAULT '{}',
  result_ref TEXT,
  last_error_code TEXT,
  last_error_message TEXT,
  progress_total INTEGER NOT NULL DEFAULT 0,
  progress_done INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_ai_jobs_status_next ON ai_jobs (status, next_run_at);
CREATE INDEX IF NOT EXISTS idx_ai_jobs_feature_created ON ai_jobs (feature, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_jobs_lease ON ai_jobs (status, lease_expires_at);

CREATE TABLE IF NOT EXISTS ai_job_chunks (
  job_id TEXT NOT NULL REFERENCES ai_jobs(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  source_chunk_sha256 TEXT NOT NULL,
  target_language TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'failed')),
  translated_text TEXT,
  provider TEXT,
  model_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (job_id, chunk_index)
);

CREATE TABLE IF NOT EXISTS ai_provider_usage_daily (
  day_key TEXT NOT NULL,
  provider TEXT NOT NULL,
  model_id TEXT NOT NULL,
  feature TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  successes INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  rate_limited_short INTEGER NOT NULL DEFAULT 0,
  quota_exhausted INTEGER NOT NULL DEFAULT 0,
  auth_failures INTEGER NOT NULL DEFAULT 0,
  balance_failures INTEGER NOT NULL DEFAULT 0,
  bad_requests INTEGER NOT NULL DEFAULT 0,
  timeouts INTEGER NOT NULL DEFAULT 0,
  upstream_5xx INTEGER NOT NULL DEFAULT 0,
  invalid_responses INTEGER NOT NULL DEFAULT 0,
  cache_hits INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  cost_micros INTEGER NOT NULL DEFAULT 0,
  latency_sum_ms INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day_key, provider, model_id, feature)
);
CREATE INDEX IF NOT EXISTS idx_ai_provider_usage_day ON ai_provider_usage_daily (day_key, feature);

CREATE TABLE IF NOT EXISTS ai_ip_rate_daily (
  ip_hash TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  day_key TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (ip_hash, endpoint, day_key)
);
CREATE INDEX IF NOT EXISTS idx_ai_ip_rate_day ON ai_ip_rate_daily (day_key, updated_at);

ALTER TABLE ai_call_logs ADD COLUMN job_id TEXT;
ALTER TABLE ai_call_logs ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1;
ALTER TABLE ai_call_logs ADD COLUMN failure_kind TEXT;
ALTER TABLE ai_call_logs ADD COLUMN retry_after_ms INTEGER;
ALTER TABLE ai_call_logs ADD COLUMN queue_wait_ms INTEGER;
CREATE INDEX IF NOT EXISTS idx_ai_call_logs_created ON ai_call_logs (created_at);

ALTER TABLE project_contents ADD COLUMN generation_mode TEXT NOT NULL DEFAULT 'ai';
ALTER TABLE project_contents ADD COLUMN degraded INTEGER NOT NULL DEFAULT 0;
ALTER TABLE project_contents ADD COLUMN fallback_reason TEXT;
