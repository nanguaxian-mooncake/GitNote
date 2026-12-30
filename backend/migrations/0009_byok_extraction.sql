-- BYOK migration: store deterministic extraction trace and remove server-stored user API keys.
ALTER TABLE project_contents ADD COLUMN extraction_meta_json TEXT;
DROP TABLE IF EXISTS user_ai_keys;
