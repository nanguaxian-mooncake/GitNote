PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS repositories (
  id INTEGER PRIMARY KEY,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  stars INTEGER NOT NULL DEFAULT 0 CHECK (stars >= 0),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (owner, name)
);

CREATE TABLE IF NOT EXISTS project_contents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  locale TEXT NOT NULL DEFAULT 'zh-CN',
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'rejected')),
  UNIQUE (repo_id, locale)
);

CREATE INDEX IF NOT EXISTS idx_contents_repo ON project_contents (repo_id);

CREATE VIRTUAL TABLE IF NOT EXISTS repositories_fts USING fts5(
  owner,
  name,
  description,
  content = 'repositories',
  content_rowid = 'id',
  tokenize = 'unicode61'
);

CREATE TRIGGER IF NOT EXISTS repositories_ai AFTER INSERT ON repositories BEGIN
  INSERT INTO repositories_fts(rowid, owner, name, description)
  VALUES (new.id, new.owner, new.name, new.description);
END;

CREATE TRIGGER IF NOT EXISTS repositories_ad AFTER DELETE ON repositories BEGIN
  INSERT INTO repositories_fts(repositories_fts, rowid, owner, name, description)
  VALUES ('delete', old.id, old.owner, old.name, old.description);
END;

CREATE TRIGGER IF NOT EXISTS repositories_au AFTER UPDATE ON repositories BEGIN
  INSERT INTO repositories_fts(repositories_fts, rowid, owner, name, description)
  VALUES ('delete', old.id, old.owner, old.name, old.description);
  INSERT INTO repositories_fts(rowid, owner, name, description)
  VALUES (new.id, new.owner, new.name, new.description);
END;

CREATE TABLE IF NOT EXISTS collection_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_type TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed')),
  priority INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  next_run_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_tasks_claim ON collection_tasks (status, next_run_at, priority DESC);
