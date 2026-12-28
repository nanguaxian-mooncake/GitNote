SELECT 'unicode_2char' AS test, COUNT(*) AS n FROM zh_fts_unicode WHERE zh_fts_unicode MATCH '笔记';
SELECT 'unicode_4char' AS test, COUNT(*) AS n FROM zh_fts_unicode WHERE zh_fts_unicode MATCH '笔记应用';
SELECT 'unicode_ai' AS test, COUNT(*) AS n FROM zh_fts_unicode WHERE zh_fts_unicode MATCH 'AI';
SELECT 'unicode_github' AS test, COUNT(*) AS n FROM zh_fts_unicode WHERE zh_fts_unicode MATCH 'GitHub';
SELECT 'trigram_2char' AS test, COUNT(*) AS n FROM zh_fts_trigram WHERE zh_fts_trigram MATCH '笔记';
SELECT 'trigram_3char' AS test, COUNT(*) AS n FROM zh_fts_trigram WHERE zh_fts_trigram MATCH '笔记应用';
SELECT 'trigram_ai' AS test, COUNT(*) AS n FROM zh_fts_trigram WHERE zh_fts_trigram MATCH 'AI';
SELECT 'trigram_like_cn' AS test, COUNT(*) AS n FROM zh_docs WHERE body LIKE '%笔记%';
