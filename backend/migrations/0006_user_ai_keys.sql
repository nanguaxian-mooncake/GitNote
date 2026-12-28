-- 0006: per-user encrypted AI provider keys (never stored in plaintext) and per-user usage guards.
CREATE TABLE IF NOT EXISTS user_ai_keys (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'siliconflow',
  model_id TEXT NOT NULL,
  encrypted_key TEXT NOT NULL,
  key_hint TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invalid')),
  last_verified_at INTEGER,
  last_error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_ai_usage_daily (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day_key TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  blocked INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, day_key)
);

ALTER TABLE ai_call_logs ADD COLUMN user_id TEXT;
CREATE INDEX IF NOT EXISTS idx_ai_call_logs_user_day ON ai_call_logs(user_id, day_key);
