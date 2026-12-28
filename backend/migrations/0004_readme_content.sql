ALTER TABLE repositories ADD COLUMN readme_markdown TEXT;
ALTER TABLE repositories ADD COLUMN readme_language TEXT;
ALTER TABLE repositories ADD COLUMN readme_native_zh_path TEXT;
ALTER TABLE repositories ADD COLUMN readme_native_zh_markdown TEXT;
ALTER TABLE repositories ADD COLUMN readme_native_zh_sha256 TEXT;
ALTER TABLE repositories ADD COLUMN readme_markdown_updated_at INTEGER;

CREATE TABLE IF NOT EXISTS readme_translations (
  cache_key TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL,
  source_path TEXT,
  source_sha256 TEXT NOT NULL,
  source_language TEXT NOT NULL,
  target_language TEXT NOT NULL,
  strategy_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ready', 'failed')),
  markdown TEXT,
  partial INTEGER NOT NULL DEFAULT 0,
  provider TEXT,
  model_id TEXT,
  error_code TEXT,
  chunks_translated INTEGER NOT NULL DEFAULT 0,
  chunks_total INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_readme_translations_repo ON readme_translations (repo_id, target_language, updated_at DESC);

CREATE TABLE IF NOT EXISTS readme_translation_usage (
  day_key TEXT PRIMARY KEY,
  translated_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
