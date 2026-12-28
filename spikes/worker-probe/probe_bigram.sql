DROP TABLE IF EXISTS zh_fts_bigram;
CREATE VIRTUAL TABLE zh_fts_bigram USING fts5(title, body, bigrams, content='zh_docs', content_rowid='id', tokenize='unicode61');
INSERT INTO zh_fts_bigram(rowid, title, body, bigrams) VALUES
  (1, '开源笔记工具', '一个支持 Markdown 的中文笔记应用，适合知识管理',
   '开源 源笔 笔记 记工 工具 一个 个支 支持 持 markdown 的 中文 文笔 笔记 记应 应用 适合 合知 知识 识管 管理'),
  (2, 'AI 图像生成器', '本地运行的开源图像生成工具',
   'ai 图像 像生 生成 成器 本地 地运 运行 行的 的开 开源 源图 图像 像生 生成 成工 工具'),
  (3, 'GitHub 阅读器', '刷 GitHub 开源项目的瀑布流应用',
   'github 阅读 读器 开源 源项 项目 目的 的瀑 瀑布 布流 流应 应用');
SELECT 'bigram_2char' AS test, COUNT(*) AS n FROM zh_fts_bigram WHERE zh_fts_bigram MATCH '笔记';
SELECT 'bigram_4char_and' AS test, COUNT(*) AS n FROM zh_fts_bigram WHERE zh_fts_bigram MATCH '"笔记" AND "记应" AND "应用"';
SELECT 'bigram_1char' AS test, COUNT(*) AS n FROM zh_fts_bigram WHERE zh_fts_bigram MATCH '笔';
SELECT 'bigram_ai' AS test, COUNT(*) AS n FROM zh_fts_bigram WHERE zh_fts_bigram MATCH 'ai';
