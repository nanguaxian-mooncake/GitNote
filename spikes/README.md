# Phase 0 本地验证产物

这些目录只包含最小验证工程与脚本，不是 GitNote 正式工程；验证结论见 [research/PHASE0_VALIDATION.md](../research/PHASE0_VALIDATION.md)。

- `android-mochi-probe/`：Mochi Compose 0.8.1 + Kotlin 2.3.21 + Compose BOM 2026.02.00 最小验证工程。
- `worker-probe/`：Cloudflare Worker + 本地 D1（wrangler 4.177.0）D1 能力验证（FTS5 / 外键 / RETURNING / 任务认领 / LIKE 50 字节限制 / 中文分词）。
- `github-probe/`：GitHub 未认证 API 与页面抓取探针（搜索 qualifier、README 图片提取、og:image、Trending HTML）。

不要把任何 Token、API Key、`.dev.vars` 或真实 `database_id` 写入这些目录。
