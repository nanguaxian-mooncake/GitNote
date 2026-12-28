DROP TABLE IF EXISTS zh_docs;
DROP TABLE IF EXISTS zh_fts_unicode;
DROP TABLE IF EXISTS zh_fts_trigram;
CREATE TABLE zh_docs (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL
);
INSERT INTO zh_docs (id, title, body) VALUES
  (1, '开源笔记工具', '一个支持 Markdown 的中文笔记应用，适合知识管理'),
  (2, 'AI 图像生成器', '本地运行的开源图像生成工具'),
  (3, 'GitHub 阅读器', '刷 GitHub 开源项目的瀑布流应用');
CREATE VIRTUAL TABLE zh_fts_unicode USING fts5(title, body, content='zh_docs', content_rowid='id', tokenize='unicode61');
INSERT INTO zh_fts_unicode(rowid, title, body) SELECT id, title, body FROM zh_docs;
CREATE VIRTUAL TABLE zh_fts_trigram USING fts5(title, body, content='zh_docs', content_rowid='id', tokenize='trigram');
INSERT INTO zh_fts_trigram(rowid, title, body) SELECT id, title, body FROM zh_docs;

SELECT 'like_50_ok' AS test, COUNT(*) AS n FROM repositories WHERE name LIKE '%xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx%';
