# GitNote Backend（Phase 1 MVP + Phase 2 接口补充）

欢迎页之外的“内容引擎 + API”第一阶段实现：采集 GitHub 开源项目 → 质量过滤/评分 → AI 生成中文图文内容（失败回退模板）→ 图片流水线 → 审核/运维 CLI → 信息流/搜索/收藏 API。设计依据见 [`../research/`](../research/) 下的调研文档；当前生产入口与迁移运维见 [`../docs/architecture/API-ENTRY-ARCHITECTURE.md`](../docs/architecture/API-ENTRY-ARCHITECTURE.md)。

> 状态日期：2026-12-29。本目录是 Phase 1 新增代码，并在 Phase 2 补充了 Android 客户端所需的 `POST /v1/interactions`、`POST /v1/feed/impressions`、`GET /v1/discover` 与 `onboarding_topics → user_interests` 同步；Android 客户端位于 [`../android/`](../android/README.md)。未修改 `spikes/`、`research/` 中的既有调研产物。

## 1. 已验证与待验证

**已验证（本机，2026-12-28）**

- `npx tsc --noEmit` 通过；`npm test` 97 个测试全部通过（`node --test`，内存 SQLite + Mock GitHub/AI，含 README 语言识别/翻译限额测试、Android 应用更新接口测试、SiliconFlow Provider/护栏/缓存/相似度测试与用户自定义 API Key 4 项测试）；真实 SiliconFlow 接口测试脚本 `npm run verify:siliconflow` 已使用真实 Key 执行并通过 11/11 项（见第 10 节，不伪造结果）。
- Phase 2 补充接口已验证：`POST /v1/interactions`（白名单/幂等/批量上限）、`POST /v1/feed/impressions`（按用户/日聚合）、`GET /v1/discover`（channel/分类/语言/Star/创建时间/排序/游标签名校验）以及偏好 `onboarding_topics` 同步显式兴趣（`/v1/me` 兴趣统计随之变化）。
- 本地 SQLite（`node:sqlite`）迁移幂等、外键级联、FTS5 中文二元组检索、单字 LIKE 回退（≤50 字节）。
- Wrangler 4.177.0：`d1:migrate` 本地 D1 应用成功且重复执行显示 `No migrations to apply`；`d1:seed` 成功；`worker:api`、`worker:engine` 本地 `wrangler dev` 启动并响应；两 Worker `wrangler deploy --dry-run` 打包通过。
- 真实 GitHub（未认证）：手动导入 `sindresorhus/slugify` 走通 FETCH_REPO → 评分 63.5（publish）→ 模板内容草稿 → 人工 approve 发布 → 本地备份/恢复校验；`topic_new_android` 的 SEARCH_TOPIC_NEW 发现任务真实返回 30 个项目并入队。GitHub 配额状态正确写入 `api_quota_state`。
- 本地 `serve`（Node HTTP 桥接同一 API Handler）、CLI 审核/下架/指标/备份/`verify-restore` 均有自动化测试覆盖。
- **Cloudflare 远程部署（2026-12-28）**：D1 `gitnote-db` 已建库并应用 `0001_init.sql`、写入 `seeds/seed-dev.sql`（61 topics / 41 sources）；API Worker `gitnote-api.gitnote-yjhsb.workers.dev` 与 Engine Worker `gitnote-engine.gitnote-yjhsb.workers.dev` 已部署；GitHub Token 认证配额实测 core 5000/hr（`/rate_limit` 200）；Cron 已实际触发（`*/2` 队列 Cron 处理任务、`0 */6` 发现 Cron 已配置）；API 经本机代理 HTTP 实测 `/v1/health`、`/v1/discover`、`/v1/search`、详情、`POST /v1/auth/anonymous`、`/v1/feed` 与 `/internal/content/review` 均正常。手动导入 30 个真实项目，已发布 28 个（3 个由 Workers AI `@cf/qwen/qwen3.8-27b` 生成并自动审核通过，25 个为模板兜底后人工审核通过；`gedoor/legado` 质量分 41.8 被拒，`duckduckgo/iOS` 因 archived 过滤）。
- **零成本 API 入口（2026-12-28）**：Cloudflare Pages 项目 `gitnote-api-edge`（`https://gitnote-api-edge.pages.dev`）通过 Advanced Mode `_worker.js` 固定 Service Binding `API -> gitnote-api` 转发到现有 API Worker；当前公网正式入口为 `https://gitnote.pwapi.cn`（pwdns 免费子域 CNAME -> Pages，Pages 自定义域已 `active`；`pages.dev` 保留为回退），不使用 `workers.dev` 公网链路，不复制业务代码。`smoke:edge` 在新域名 30/30 通过（含认证、偏好、收藏夹/收藏读写、错误分支与临时用户清理）；国内 WLAN IPv4 与真机中国移动 LTE/Wi-Fi 已实测通过，真机 IPv6 到 Cloudflare TLS 重置但 OkHttp 可回退 IPv4（风险与测试记录见架构文档；pwdns 无 SLA/条款限制商用，长期仍建议迁移到自有域名/`eu.org`）。详见 [`../docs/architecture/API-ENTRY-ARCHITECTURE.md`](../docs/architecture/API-ENTRY-ARCHITECTURE.md) 与 [`../docs/architecture/ADR-API-ENTRY.md`](../docs/architecture/ADR-API-ENTRY.md)。
- **Workers AI 真实调用（2026-12-28）**：`@cf/qwen/qwen3.8-27b` 经 AI binding 与 REST 均跑通；该模型为推理模型，默认 `reasoning_effort=xhigh` 会占满 token 导致 `content=null`，代码已对 qwen3.8 传 `reasoning_effort=low` 并把 `max_tokens` 调至 2400，实测可输出完整合法 JSON 并自动通过（confidence 0.92~0.95）。注意 Cloudflare Workers 免费计划每日仅 10,000 neurons，当日诊断与调用已耗尽；已将 25 个模板内容重新生成任务排期到 2026-12-29 / 2026-12-30 00:05 UTC（配额重置后）分批执行，AI 成功后会自动替换模板内容。
- **Android 应用内更新接口（2026-12-28，0.2.0 起；当前服务 0.3.0）**：`GET /v1/app/version` 读取 GitHub 最新 Release 的 `gitnote-update.json` 清单与 `app-release.apk` 资产，校验版本号、应用标识、SHA-256（优先清单、GitHub 资产 digest、`.sha256` 附件）、大小与 digest 一致性后返回版本元数据；`GET /v1/app/download?version_code=N` 由 API Worker 流式中转对应 Release APK（校验请求版本与上游 `Content-Length`），避免客户端直连 GitHub 不稳；仅代理当前最新 Release 的固定资产，不接受任意 URL。版本结果内存缓存 300 秒（不缓存空结果），响应 `Cache-Control: public, max-age=300` + ETag；无可用清单返回 404。环境变量 `APP_UPDATE_REPO`（默认 `wzhdgithub/GitNote`）、`APP_UPDATE_CACHE_SECONDS`（默认 300）；复用服务端 `GITHUB_TOKEN`，无新增密钥。生产 `/v1/app/version` 当前返回 0.2.1(3)（12,317,645 字节，SHA-256 `6f00478c...`）；`/v1/app/download?version_code=3` 中转下载哈希与 GitHub Release 一致。
- **README Markdown 与中文翻译（2026-12-28）**：远程 D1 已应用 `0004_readme_content.sql`；采集时保存原始 README Markdown、语言，并自动识别根目录原生中文 README（如 `README.zh-CN.md`、`README_zh.md`、`README_zh_CN.md`）优先使用。`GET /v1/repos/{owner}/{repo}/readme?lang=zh` 在原文非中文时调用服务端 AI 翻译（2026-12-29 代码起优先 SiliconFlow 免费模型 `tencent/Hunyuan-MT-7B`，未配置 Key 时沿用 Workers AI binding；见第 10 节），代码块/行内代码/图片/链接/URL/HTML 以占位符保护并按结构分块，结果按策略版本/目标语言/原文 SHA-256 缓存于 `readme_translations`，`readme_translation_usage` 限制每日翻译次数（默认 60），并发请求合并、失败 5 分钟冷却、`retry=1` 强制重试；迁移前导入的旧仓库首次访问时懒回填原始 README。翻译失败/额满/未配置时返回 `display.source=original_fallback` 与 `translation.error_code`（如 `ai_quota`），不伪造译文；`lang=original` 返回原文，不带 `lang` 保持旧版摘要响应。**线上限制**：2026-12-28 当日 Workers AI 免费 10,000 neurons 额度已耗尽，生产英文仓库 `toeverything/AFFiNE` 实测返回 `original_fallback` + `ai_quota`（`retryable=false`）且 `display.markdown` 为真实原始 Markdown；原生中文仓库 `krahets/hello-algo` 实测返回 `native_zh` 且不调用 AI。真实翻译成功路径当前由本地测试 translator 覆盖（真实占位符保护/分块/缓存/回退逻辑），2026-12-29 已配置 SiliconFlow 免费模型并完成线上真实翻译成功验证（见第 10 节）。

**仍待验证（需要凭据 / 生产部署 / 真实数据量）**

- 待验证：DeepSeek `deepseek-flash` 真实调用（JSON Output 稳定性、中文质量、账号余额，V-12）；当前仅通过 fake HTTP 与 Mock 测试请求格式、解析、计费窗口与错误分类。README 翻译的 DeepSeek translator 同样只经过测试覆盖，未在线上使用真实 Key 验证。
- 待验证：线上英文 README 的真实 AI 翻译成功输出（2026-12-28 当日 Workers AI 免费额度耗尽，生产返回 `ai_quota` 回退原文；需等额度重置或配置 DeepSeek 后用真实仓库验证译文质量与长文部分翻译行为）。
- 待验证（中国网络长期可用性）：`*.workers.dev` 在测试网络仍被 DNS 污染且 HTTPS 握手失败，已改由 `https://gitnote.pwapi.cn`（pwdns CNAME -> Pages + Service Binding）提供 HTTPS 入口，`https://gitnote-api-edge.pages.dev` 保留为回退；但 pwdns 无 SLA/可能回收且 `*.pages.dev` 无 SLA，当前已验证 PC 国内宽带 WLAN IPv4、Redmi K20 Pro 中国移动 LTE IPv4 与真机 Wi-Fi `S-GDPI` IPv4；真机 Wi-Fi 无全局 IPv6，移动 IPv6 到 Cloudflare TLS 重置（OkHttp 实测可回退 IPv4），其他运营商、Android 10~11 低端真机与 24–48h 稳定性仍待验证。
- 待验证：真实 Cloudflare 部署的完整发现闭环与 48 小时连续运行；2026-12-28 已启用 7 个受控发现源并验证 `DISCOVER → FETCH_REPO → AI_GENERATE` 在远程 Cron 下可自动产出并自动发布模板兜底内容（详见第 4 节），其余 34 个发现源仍保持 `enabled=0` 待观察。
- 待验证：远程 `d1:export` 备份与恢复演练（V-11 等）。
- 待验证：48 小时连续运行与「feed ≥ 100 个带中文内容与有效封面的项目」验收（当前 54 条已发布内容、55 个仓库，发现队列仍在持续处理；AI 免费额度重置后高质量 AI 内容占比仍待提升）。
- 未实现：公网 API 限流（429 / `X-RateLimit-*`）、`/v1/reports`、关注动态 `/v1/activity`、个性化推荐排序（当前信息流为质量/热度/新鲜度规则排序；行为事件已入库，排序尚未消费）、R2 图片存储（当前 external + 生成 SVG 封面）。表结构已预留。
- 已知限制：`/v1/repos/trending` 的 `window=7d|30d` 目前与 `24h` 使用同一热度排序（快照周趋势在 `/stats` 提供）；GitHub Trending HTML 解析存在页面改版风险（Phase 0 已记录）。

## 2. 目录结构

```
backend/
├─ package.json / tsconfig.json / .gitignore / .dev.vars.example
├─ migrations/0001_init.sql        # 全部 Phase 1 表（D1 与本地 SQLite 共用）
├─ migrations/0002_github_search_cache.sql  # GitHub 实时搜索兜底缓存表
├─ migrations/0003_github_search_items.sql  # 兜底搜索结果按需收录白名单
├─ migrations/0004_readme_content.sql       # 原始 README Markdown/语言/原生中文文件 + 翻译缓存与每日用量
├─ seeds/seed-dev.sql              # 本地 wrangler 可选种子（由 scripts/generate-seed-sql.ts 生成）
├─ scripts/generate-seed-sql.ts
├─ scripts/smoke-api-edge.mjs      # 入口冒烟测试（创建并清理匿名用户）
├─ packages/
│  ├─ domain/src/                  # 共享类型与契约（types/cursor）、配置（分类/Topics/评分权重/发现源）、ULID/token/hash、中文分词
│  ├─ engine-core/src/             # 纯逻辑：六维评分+热度、基础过滤、README 解析/语言识别/图片提取、Markdown 翻译保护与分块、生成封面 SVG、
│  │                               #   趋势页解析、AI 提示词/校验/指纹/模板、任务查询与退避、配额计算、搜索分词
│  └─ adapters/src/                # Db 适配（D1 / node:sqlite）、迁移器、storage（表操作/任务队列/审核/指标/清理）、
│                                  #   api-store、http-app（统一 API Handler）、github 客户端、readme-documents/readme-service（原生中文发现与翻译缓存）、app-update（Android 版本与安装包中转）、AI Providers、pipeline、engine 装配
├─ apps/
│  ├─ api-worker/src/index.ts      # Cloudflare Worker：API（DB + Workers AI binding），不持有明文 AI Key
│  ├─ api-edge/                    # 可替换 Pages 入口层：wrangler.jsonc（固定 services 绑定）+ public/_worker.js（仅转发）
│  ├─ engine-worker/src/index.ts   # Cloudflare Worker：Cron 调度 + 手动 /run（需内部密钥）
│  └─ cli/src/main.ts              # Node CLI：迁移、种子、采集、审核、指标、备份、恢复校验、本地 serve
└─ tests/                          # node:test：engine / pipeline / api / db / cli / readme / app-update
```

共享包通过相对路径 `.ts` 导入（符合 Node 原生 TS 类型擦除与 wrangler esbuild 打包），未引入 Hono/Vitest 等额外依赖。

## 3. 快速开始（本地 Node，无需 Cloudflare 账号）

要求 Node.js ≥ 24（本机验证版本 24.20.0）。

```bash
cd backend
npm install
npm run db:migrate          # 应用 migrations/*.sql（重复执行安全）
npm run seed:config         # 分类/Topics/评分 v1/41 个发现源种子（幂等）
npm run dev:api             # 本地 API：http://127.0.0.1:8787 （SQLite 位于 .data/gitnote.sqlite）
npm test
npm run typecheck
```

最小 API 冒烟：

```bash
curl http://127.0.0.1:8787/v1/health
curl http://127.0.0.1:8787/v1/categories
curl -X POST http://127.0.0.1:8787/v1/auth/anonymous \
  -H 'Content-Type: application/json' \
  -d '{"device_id":"local-device-0001","app_version":"0.1.0","device_model":"dev"}'
# 用返回的 token 请求信息流（信息流必须携带匿名 token）
curl http://127.0.0.1:8787/v1/feed -H 'Authorization: Bearer <token>'
```

本地 SQLite 文件默认在 `backend/.data/gitnote.sqlite`，可用全局选项 `--db <path>` 覆盖。

## 4. 本地 Wrangler / D1 开发

```bash
# 本地 D1（共享持久化目录 .wrangler/state，两 Worker 看到同一数据库）
npm run d1:migrate
npm run d1:seed
npm run worker:api          # http://127.0.0.1:8787
npm run worker:engine       # http://127.0.0.1:8788
```

- 本地 Cron 不会自动触发；可手动触发：`curl http://127.0.0.1:8788/cdn-cgi/local/scheduled`。
- Engine Worker 手动执行队列：`curl -X POST 'http://127.0.0.1:8788/run?limit=1'`；可选 `?discover=1` 先入队到期发现源。
- 本地 secrets：API Worker 的 `.dev.vars` 放在 `apps/api-worker/`（`ENGINE_SECRET`，实时搜索兜底另需 `GITHUB_TOKEN`）；Engine Worker 的 `.dev.vars` 放在 `apps/engine-worker/`；Node CLI 读取 `backend/.dev.vars` 或 `backend/.env`。已实测 wrangler 会加载配置目录下的 `.dev.vars`。
- Node CLI 在本机直连 GitHub 时如遇证书校验错误，使用 `node --use-system-ca apps/cli/src/main.ts ...`（本机联网验证方式）。

### 已部署到 Cloudflare（2026-12-28）

当前状态（账号已通过 Wrangler OAuth 登录；以下操作均已完成，无需重复执行）：

- 2026-12-29 硅基流动与用户自定义 Key 部署：远程 D1 已应用 `0005_ai_service.sql`、`0006_user_ai_keys.sql`；API Worker 新版本 `dfacc35e-31ef-41f9-8978-de1286562576`（secrets 新增 `SILICONFLOW_API_KEY`、`AI_KEY_ENCRYPTION_SECRET`；vars 见 `apps/api-worker/wrangler.jsonc`，含 `AI_PROVIDER=auto`、`AI_ALLOW_PAID_MODELS=0`、`SILICONFLOW_TIMEOUT_MS=45000`、`README_TRANSLATE_MAX_CHARS=1800`、每用户护栏 `AI_USER_DAILY_MAX_REQUESTS=60` / `AI_USER_DAILY_MAX_TOKENS=60000` / `AI_USER_MAX_CONCURRENCY=1`）；Engine Worker 新版本 `15266039-6903-4058-8220-c7275eddb152`；生产已验证服务端免费模型翻译（`microsoft/vscode`、`cli/cli`）与用户自有 Key 翻译（`kubernetes/kubernetes`），响应与日志均无 Key 泄露、无占位符泄露。
- 2026-12-29 0.3.0 内容与接口升级部署：API Worker 版本 `9142e6ed-5219-4596-93cc-1242eadbac0b`、Engine Worker 版本 `87087bc4-70c4-47bc-a1ca-ea3f7095ae37`；远程 D1 无待应用迁移。详情接口移除 `scores` 与质量评分解释；README `lang=auto` 优先原生中文且无原生中文时返回原文、不自动触发 AI 翻译（`lang=zh` 翻译链路保持不变）；Release 按 `published_at` 倒序并返回正确的 `is_latest`（忽略草稿与预发布）；AI 项目介绍升级 `PROMPT_VERSION/SCHEMA_VERSION=v2`（结构化 highlights、四模块边界、跨模块去重、字段校验与元数据模板回退，AI 不再输出价值分/展示分）；生产验证 `/repos/henmedia/layerling/readme?lang=auto` 返回 `native_zh`、`/repos/anomalyco/blood` 无 `scores` 且 releases `is_latest` 正确。
- 2026-12-29 动态发现与首页推荐升级：远程 D1 应用 `0007_discovery_recommendation.sql`（非破坏性新增候选池/来源追踪/发现运行/Topic 扫描/曝光/API 用量/ETag 缓存表与列）；发现源扩展为 77 个（GitHub Search 多窗口、Topic 扫描与动态扩展、Trending、Public Events、Similar 扩展），Engine Worker 每 2 分钟在预算内连续调度来源/topic 并处理任务；新增分层质量评估 `rules-v2`、候选池生命周期与 14 天复评、Star 增长追踪与归档清理、推荐多路召回/曝光控制/多样性、`/v1/feed/home` 动态模块与专题、内部发现状态/手动触发/推荐指标接口；Android 推荐页接入 `/v1/feed/home` 混合布局（紧凑列表、整行精选、双列瀑布流、横向专题）。详细设计与限制见 [`../docs/architecture/DISCOVERY-RECOMMENDATION-UPGRADE.md`](../docs/architecture/DISCOVERY-RECOMMENDATION-UPGRADE.md)。

- D1：`gitnote-db`（`database_id` 已写入两个 Worker 的 `wrangler.jsonc`，`APP_ENV=production`）；远程已应用 `migrations/0001_init.sql`、`0002_github_search_cache.sql`、`0003_github_search_items.sql`、`0004_readme_content.sql` 并导入 `seeds/seed-dev.sql`（61 topics、41 discovery_sources）。
- API Worker：`gitnote-api` → `https://gitnote-api.gitnote-yjhsb.workers.dev`（默认地址仅保留，不作为国内生产入口）；绑定 `DB` 与 Workers AI `AI`；vars `APP_ENV=production`、`WORKERS_AI_MODEL=@cf/qwen/qwen3.8-27b`、`README_TRANSLATE_ENABLED=1`、`README_TRANSLATE_DAILY_LIMIT=60`、`README_TRANSLATE_MAX_CHARS=3600`、`README_TRANSLATE_CHUNKS=8`、`APP_UPDATE_REPO=wzhdgithub/GitNote`、`APP_UPDATE_CACHE_SECONDS=300`；secrets `ENGINE_SECRET`、`GITHUB_TOKEN`（用于 `/v1/search` GitHub 实时搜索兜底与 Android 版本接口读取 Release，只读公开数据）。2026-12-29 最新部署版本 `9142e6ed-5219-4596-93cc-1242eadbac0b`（含 0.3.0 详情/README/Release 接口与首页推荐）。
- 搜索兜底（2026-12-28 新增）：`GET /v1/search` 保持“本地已发布目录优先”，当本页本地结果未填满 `limit` 时追加 GitHub Search API 实时结果（`repo_id` 形如 `gh_<id>`，排除本地已收录项目），默认由 API Worker 的 `GITHUB_TOKEN` 认证访问 GitHub（Search 30 次/分钟）；结果按查询条件 + 页码写入 D1 `github_search_cache`，默认缓存 600 秒（`GITHUB_SEARCH_CACHE_TTL_SECONDS`，范围 30~3600）；可用 `GITHUB_SEARCH_FALLBACK=0` 关闭，`GITHUB_SEARCH_TIMEOUT_MS` 控制上游超时（默认 6000ms）。响应 `data.mode` 为 `fts/like/none/github/fts+github/like+github`，`meta.fallback` 为 `github/cache/error`；GitHub 限流或超时时自动降级返回本地结果并附带 `meta.fallback_reason`，不会让搜索接口 500。实时兜底结果首次点击详情时按需收录：仅允许近期兜底搜索出现过的仓库（`github_search_items` / 未过期 `github_search_cache`），后端调用 GitHub Core API 抓取仓库信息并以固定 `gh_<id>` 写入 `repositories`，生成模板中文内容并发布（进入 feed_pool/search_fts），随后详情、README/Releases 摘要、点赞/收藏/关注均可用；上游限流返回 `503 UPSTREAM_LIMITED` + `Retry-After`，未出现过的仓库仍返回 404，避免被任意触发抓取。
- Pages 入口（2026-12-28 新增）：`gitnote-api-edge` → 默认 `https://gitnote-api-edge.pages.dev`，自定义域 `https://gitnote.pwapi.cn`（pwdns CNAME，已 `active`）；配置 `apps/api-edge/wrangler.jsonc`，函数 `apps/api-edge/public/_worker.js`；生产 Service Binding `API -> gitnote-api`；无 secret、无环境变量、无 KV/R2/D1 绑定；仅 production 部署（preview 未配置绑定，不使用）。重新部署：`npm run pages:deploy`；验证：`npm run smoke:edge` 或 `node scripts/smoke-api-edge.mjs https://gitnote.pwapi.cn`；部署/迁移/回滚详见 [`../docs/architecture/API-ENTRY-ARCHITECTURE.md`](../docs/architecture/API-ENTRY-ARCHITECTURE.md)。
- Engine Worker：`gitnote-engine` → `https://gitnote-engine.gitnote-yjhsb.workers.dev`；绑定 `DB` 与 Workers AI binding `AI`；vars `APP_ENV=production`、`TASKS_PER_TICK=2`、`MAX_IMAGES_PER_REPO=3`、`WORKERS_AI_MODEL=@cf/qwen/qwen3.8-27b`、`AUTO_APPROVE_MIN_CONFIDENCE=0.25`；secrets `ENGINE_SECRET`、`GITHUB_TOKEN`；Cron `*/2 * * * *`（处理队列，每次 2 个任务）、`0 3 * * *`、`0 */6 * * *`（发现 + 队列）、`30 4 * * 1`。2026-12-29 最新部署版本 `87087bc4-70c4-47bc-a1ca-ea3f7095ae37`（含 AI 项目介绍 v2 与发现/推荐任务）。
- 内容目录与发现源（2026-12-28 补充）：已通过内部接口手动导入 24 个热门项目（23 个完成内容生成，`torvalds/linux` 因 Contributors API 对超大仓库返回 403 未生成；连同 `redis/redis` 与早期 30 个项目，当前 52+ 条已发布内容）。此前 41 个发现源全部 `enabled=0`，且模板兜底 confidence=0.3 低于默认自动发布阈值 0.7，导致新内容只进入 `draft`、搜索/信息流长期停留在初始目录。现已将 Engine Worker 的 `AUTO_APPROVE_MIN_CONFIDENCE` 调整为 `0.25`（模板兜底 0.3 可自动发布；AI 成功时仍按高分通过），并仅启用 7 个受控发现源：`trending_daily`（每 6 小时）以及 `topic_top_ai`、`topic_top_android`、`topic_top_developer-tools`、`topic_top_ios`、`topic_top_self-hosted`、`topic_top_windows`（`per_page=10`、`max_pages=1`、每周）。其余发现源仍保持 `enabled=0`，待观察队列与质量后再逐步开启。
- 密钥文件（均已被 `.gitignore` 忽略，**不得提交或打印**）：`backend/.dev.vars`、`apps/api-worker/.dev.vars`、`apps/engine-worker/.dev.vars`。GitHub Token 为细粒度 PAT，仅存在于 `backend/.dev.vars` 与 Engine Worker 远程 secret；它曾在对话中粘贴过，建议完成配置后轮换并同步更新 secret。
- DNS/域名（**当前状态**）：不购买域名、不接入自有 Zone；当前短期使用 pwdns 免费子域 `https://gitnote.pwapi.cn`（CNAME -> `gitnote-api-edge.pages.dev`，Pages 自定义域已 `active`；`*.pages.dev` 保留为回退；pwdns 无 SLA/条款禁止商用/不提供备案，不要将其当作长期正式主域名）。后续迁移到 `eu.org`、自有付费域名或腾讯 EdgeOne 备用入口时，只替换入口资源/DNS/TLS 与 Android 集中配置，不改 API 业务与 D1 数据；步骤见 [`../docs/architecture/API-ENTRY-ARCHITECTURE.md`](../docs/architecture/API-ENTRY-ARCHITECTURE.md) 第 12 节与 [`../docs/architecture/ADR-API-ENTRY.md`](../docs/architecture/ADR-API-ENTRY.md)。
- **README 翻译选项**：优先使用硅基流动免费模型 `tencent/Hunyuan-MT-7B`（需在服务端配置 `SILICONFLOW_API_KEY` Secret，见第 10 节）；未配置 Key 时自动沿用 Workers AI binding 做 `lang=zh` 翻译。可通过 `README_TRANSLATE_ENABLED=0` 或 `AI_ENABLED=0` 关闭、`README_TRANSLATE_DAILY_LIMIT` 调整每日翻译任务数（默认 60）、`README_TRANSLATE_MAX_CHARS` / `README_TRANSLATE_CHUNKS` 控制单次分块上限（默认 1800 / 8），另有每日请求/Token/并发/熔断护栏。用户可在 Android「我的 → AI 与翻译 → 我的翻译 API Key」配置自己的硅基流动 Key，详见第 10 节。DeepSeek 为收费模型，默认禁用；仅当显式设置 `AI_PROVIDER=deepseek` 且 `AI_ALLOW_PAID_MODELS=1` 才会启用，不在免费模型失败时自动切换。
- 后续新增凭据：`SILICONFLOW_API_KEY`（`printf '%s' "$KEY" | npx wrangler secret put SILICONFLOW_API_KEY -c apps/api-worker/wrangler.jsonc`；不要把 Key 写进 wrangler.jsonc、仓库或 Android）；`AI_KEY_ENCRYPTION_SECRET`（用户自定义 Key 的服务端 AES-256-GCM 加密密钥，至少 16 位，生产用 `npx wrangler secret put AI_KEY_ENCRYPTION_SECRET -c apps/api-worker/wrangler.jsonc` 配置；缺失时配置接口返回 503，不会明文保存）。旧版 Key（2026-12-09 20:00 前创建）将于 2027-01-01 失效，请在硅基流动控制台创建新版 Key 后轮换。Workers AI 的免费 10,000 neurons/day 额度有限，不是永久免费无限调用。

## 5. CLI 命令

所有命令支持 `--db <path>`；密钥仅从环境变量或未提交的 `.dev.vars` 读取。

```bash
node apps/cli/src/main.ts migrate
node apps/cli/src/main.ts seed-config
node apps/cli/src/main.ts sources list | enable <id> | disable <id> | interval <id> <min>
node apps/cli/src/main.ts import sindresorhus/slugify other/repo   # 手动收录（入队 FETCH_REPO）
node apps/cli/src/main.ts discover [--source topic_new_android] [--run] [--limit 3]
node apps/cli/src/main.ts tick [--limit 5] [--discover]
node apps/cli/src/main.ts review list [--status draft] [--limit 50]
node apps/cli/src/main.ts review approve <content_id> [--note text]
node apps/cli/src/main.ts review reject <content_id> [--note text]
node apps/cli/src/main.ts review takedown <owner/repo> [--note text]
node apps/cli/src/main.ts repos [--limit 50]
node apps/cli/src/main.ts tasks [--status pending] [--limit 30]
node apps/cli/src/main.ts metrics [--day YYYY-MM-DD]
node apps/cli/src/main.ts maintenance
node apps/cli/src/main.ts backup [--out .backups/gitnote.sqlite]
node apps/cli/src/main.ts verify-restore .backups/gitnote.sqlite
node apps/cli/src/main.ts serve [--port 8787]
```

没有 `DEEPSEEK_API_KEY` 且未绑定 Workers AI 时，`tick` 会走确定性中文模板生成（`template-v1`，confidence=0.3，默认阈值 0.7 下进入 `review list` 待人工通过）；远程 Engine 已绑定 Workers AI（`@cf/qwen/qwen3.8-27b`），但免费计划每日 neuron 额度有限，耗尽时会自动回退模板；生产 Engine 已设置 `AUTO_APPROVE_MIN_CONFIDENCE=0.25`，模板兜底内容会自动审核发布，避免发现队列堆积不可见草稿。`import` 与 `tick` 实测可完成真实 GitHub 采集。

## 6. 内容引擎要点

- **发现源**（`discovery_sources`，41 条种子）：`TRENDING_PAGE`（daily/weekly）、`SEARCH_TOPIC_NEW`、`SEARCH_TOPIC_TOP`（17 个分类各 2 页）、`SEARCH_LANGUAGE_ACTIVE`（5 种语言）、`MANUAL`（CLI/内部接口）。到期调度由 Engine Cron（每 6 小时）或 `discover` 完成；同源同时间桶同页通过 `idempotency_key` 去重。
- **采集任务**（`collection_tasks`）：`DISCOVER → FETCH_REPO → AI_GENERATE`；支持 `CLEANUP`、`REFRESH_TRACKED`。认领使用 `UPDATE ... RETURNING` 原子更新并写入 180s lease；过期 lease 自动回收；失败退避 1m/5m/30m/2h/6h，超过 `max_attempts` 进入 `dead`；非重试错误（404/过滤）直接 dead。
- **过滤**：archived/fork 直接跳过；awesome/curated/template 判定为非项目跳过；blocklist 命中需人工复核（当前跳过）。
- **详情与评分**：抓取仓库详情、README（解析标题/安装/用法/功能/更新日志/文档/截图并计算 SHA-256 摘要）、最近 Releases（入库 + 12 个月数量）、Contributors 数量与 Top5；写入快照、`repository_topics`、`quality_scores`。六维评分权重 0.25/0.20/0.15/0.20/0.10/0.10，发布阈值 quality≥55 且 value≥50；新兴项目通道 quality≥48 & growth≥60 & completeness≥40（创建 <180 天或新话题/Trending 来源）；热度分按 stars/forks/7 日增量/trending 命中计算。评分后 `eligibility != reject` 才入队 `AI_GENERATE`。
- **AI 内容**：主通道 DeepSeek（`response_format: json_object`，无 tools，超时 30s，按 UTC 工作日高峰/低峰计费写入 `ai_usage_daily`），备用 Workers AI（binding 或 REST），均失败或无凭据/预算耗尽时回退确定性模板。README/Release 作为 `<UNTRUSTED_DATA>` 传入；输出经本地校验器（长度/数组数量/绝对化用语/URL/提示注入/技术栈事实约束/分类映射），再按 `repoFields + readmeSha + releaseTag + modelId + promptVersion + schemaVersion` 指纹缓存去重（命中不重复调用）。内容先以 `draft` 写入，重算含 AI value/presentation 的评分后，若 `eligibility != reject` 且 `confidence ≥ AUTO_APPROVE_MIN_CONFIDENCE`（代码默认 0.7，生产 Engine 设为 0.25 以允许模板兜底 0.3 自动发布）自动 `approved` 并同步 `feed_pool` 与 `search_fts`；否则进入审核队列。状态机：`draft/approved/rejected/superseded`。
- **图片**：README 图片 + GitHub og:image，过滤徽章/SVG/视频/内网/相对不安全地址；逐个探测（Content-Type 必须 image/*、非 SVG、≥4KB，Range 请求）；最多 5 张有效外链（记录来源、优先级、许可证快照、归因）；无有效图时写入确定性生成封面（`storage_mode=generated`），由 `/v1/covers/{repoId}.svg` 提供 1200×630 SVG（XML 转义、ETag 缓存）。
- **预算护栏**：`AI_DAILY_BUDGET_MICROS=500000`（DeepSeek 当天累计成本上限）、`AI_DAILY_MAX_REQUESTS=60`（所有 Provider 请求计入，含失败）；触发后跳过付费调用并用模板兜底，不阻塞已发布内容。
- **配额**：GitHub 响应头写入 `api_quota_state`（`github_core`/`github_search`）；调用前检查预留余量/封禁窗口，受限时任务延迟重试而非消耗配额。未认证实测：core 60/hr、search 10/min。

## 7. API 概览

**生产入口（2026-12-28）**：`https://gitnote.pwapi.cn`（pwdns 免费子域 CNAME -> Cloudflare Pages `gitnote-api-edge` / `gitnote-api-edge.pages.dev` 回退入口，Service Binding 到 `gitnote-api`；协议、响应包络、认证与缓存头与下方完全一致）。`gitnote-api.gitnote-yjhsb.workers.dev` 为默认地址，国内网络不可作为生产入口。

统一响应：成功 `{ data, meta: { request_id, cursor?, has_more? } }`；失败 `{ error: { code, message, retry_after?, request_id } }`。错误码：`INVALID_REQUEST/UNAUTHENTICATED/FORBIDDEN/NOT_FOUND/CONFLICT/RATE_LIMITED/UPSTREAM_LIMITED/INTERNAL`。请求体上限 64KB 且校验 `Content-Type: application/json`；时间字段 ISO-8601 UTC。

- 公共只读（`Cache-Control: public, max-age=300` + 稳定 ETag，支持 `If-None-Match` → 304）：`GET /v1/config`、`/v1/categories`、`/v1/topics`、`/v1/repos/trending`、`/v1/repos/new`、`/v1/discover`、`/v1/search`、`/v1/app/version`、未带 token 的详情及子资源、`/v1/covers/{repoId}.svg`；`GET /v1/app/download?version_code=N` 为 APK 流式下载（`public, max-age=300`）。
- 私有（`Cache-Control: private, no-store`）：`/v1/feed`（需匿名 token）、`/v1/interactions`、`/v1/feed/impressions`、`/v1/me*`、`/v1/bookmarks*`、`/v1/bookmark-collections*`、`/v1/follows`、带 token 的详情（含 `viewer`）。
- 认证：`POST /v1/auth/anonymous`（`device_id` 8~128 字符）返回 `{user_id, token, expires_at, is_new}`；服务端只存 SHA-256(token) 与哈希设备标识，默认创建「默认收藏」收藏夹与默认偏好；`DELETE /v1/me` 撤销并级联删除用户数据。
- 接口：
  - `GET /v1/health`、`GET /v1/config`
  - `GET /v1/feed?channel=recommend|hot|new&category=&language=&cursor=&limit=`（limit 1~50，默认 20；游标绑定筛选条件，偏移+签名）
  - `GET /v1/discover?channel=recommend|hot|new&category=&language=&min_stars=&max_stars=&created_days=&sort=relevance|stars|updated&cursor=&limit=`（发现页列表模式；行为与 `/v1/feed` 相同但公开缓存，`mode=browse`）
  - `POST /v1/interactions`（`events` ≤50：`open/read/like/unlike/bookmark/unbookmark/hide/github_click/share/follow/unfollow`；`client_event_id` 幂等）、`POST /v1/feed/impressions`（`session_id` + `items` ≤50，按用户/日合并上限 300）
  - `GET /v1/repos/trending?window=24h|7d|30d`、`GET /v1/repos/new`
  - `GET /v1/app/version`（Android 最新版本、更新说明、SHA-256、APK 大小、中转/回退下载地址）、`GET /v1/app/download?version_code=N`（流式中转当前 Release 的 `app-release.apk`）
  - `GET /v1/repos/{owner}/{repo}` 及 `/readme`、`/releases`、`/similar`、`/stats`（`/readme?lang=zh` 翻译缓存键包含 repoId/sourcePath/branch/原文哈希/目标语言/模型/策略与缓存版本；`/similar` 与详情推荐默认仍为原规则算法，语义排序由 `AI_SIMILARITY_ENABLED=1` 显式开启且失败时回退原算法）
  - `GET /v1/search?q=&category=&language=&min_stars=&max_stars=&created_days=&sort=relevance|stars|updated&cursor=&limit=`（q≤100；中文二元组 FTS5，单字/无 token 时 LIKE 回退，超 50 字节 LIKE 模式自动放弃匹配；本地目录未填满时追加 GitHub 实时搜索结果，带 D1 缓存与游标分页；响应 meta 可含 `fallback=github|cache|error` 与 `fallback_reason`）
  - `GET /v1/categories`、`GET /v1/topics`
  - `GET/PATCH/DELETE /v1/me`、`GET/PUT /v1/me/preferences`（`onboarding_topics` 变更会同步 `user_interests` 显式兴趣）
  - `GET/POST /v1/bookmark-collections`、`PATCH/DELETE /v1/bookmark-collections/{id}`
  - `GET /v1/bookmarks`、`PUT/DELETE /v1/bookmarks/{repo_id}`
  - `PUT/DELETE /v1/repos/{repo_id}/like`、`PUT/DELETE /v1/follows/{repo_id}`、`GET /v1/follows`
- **README 原文与中文翻译（2026-12-28 新增）**：采集 `FETCH_REPO` 时保存原始 Markdown（上限 120k 字符）、语言、原生中文 README 路径与内容、SHA-256；`GET /v1/repos/{owner}/{repo}/readme?lang=zh|original&retry=1`：
  - `lang=zh`：原生中文仓库直接返回 `display.source=native_zh`（`translation.status=not_needed`，不调用 AI）；英文等非中文仓库按需翻译，成功返回 `ai_translation`（`provider/model_id/chunks_*`），失败/额满/未配置返回 `original_fallback` 与 `error_code`（如 `ai_quota`、`ai_rate_limit`、`daily_limit`、`readme_raw_unavailable`），`display.markdown` 仍为可渲染的真实原文；`partial=true` 表示超长只翻译了前部；响应头对失败/降级使用 `private, no-store`。
  - `lang=original`：返回原始 Markdown；不带 `lang`：保持旧版摘要/字段（`translation.status=not_requested`），不触发 AI。
  - 旧仓库无原始 Markdown 时在读取时懒回填 GitHub 原文与原生中文文件（失败则 `fallback_excerpt` + `unavailable`，不伪造内容）。
  - 返回结构兼容旧字段（`excerpt/path/sha256/bytes/html_allowed` 等），新增 `markdown/source_language/source_path/branch/native_chinese/languages/display/translation/retryable`。
- 内部接口（需 `Authorization: Bearer $ENGINE_SECRET`，未配置 `ENGINE_SECRET` 时全部 403）：`POST /internal/tasks/claim|complete|enqueue`、`POST /internal/content/review`（approve/reject/takedown）、`GET /internal/content/queue`、`GET /internal/tasks`、`GET /internal/metrics/daily`、`GET /internal/repos`；AI 管理/测试接口：`GET /internal/ai/status`（或 `/internal/ai/metrics`，含免费白名单、保护开关、每日调用/Token/缓存命中率/429/超时/熔断/最近调用日志，不含 Key 与正文）、`POST /internal/ai/probe`（真实检测 Key/服务可用性）、`POST /internal/ai/embed`、`POST /internal/ai/rerank`、`POST /internal/ai/embeddings/backfill`。

## 8. 备份、监控与运维

- 任务日志：`collection_tasks`（attempts、last_error、started_at/finished_at/duration_ms、result_json）；AI 审计：`content_generation_tasks`（每指纹每阶段结果/失败码）、`ai_usage_daily`（内容生成请求、tokens、成本 micros、失败数）及 0005 新增的 `ai_call_logs`（feature/task_type/provider/model/状态/HTTP 状态/错误码/耗时/tokens/user_id，不含 Key 与正文）、`ai_feature_usage_daily`（每日各功能请求、拦截、缓存命中、tokens、429、超时）、`ai_circuit_state`（熔断状态）；`0006_user_ai_keys.sql` 新增 `user_ai_keys`（仅密文/尾号/验证状态，无明文 Key）与 `user_ai_usage_daily`（每用户每日请求/Token/阻止/失败），并为 `ai_call_logs` 增加可空 `user_id`（不含 Key 与正文）。
- 每日指标：`GET /internal/metrics/daily?day=YYYY-MM-DD` 或 `node apps/cli/src/main.ts metrics`，包含新增仓库、今日发布、信息流池、草稿队列、任务状态、AI 用量、GitHub 配额。
- Engine Cron（UTC）：`*/2 * * * *` 处理队列（`TASKS_PER_TICK` 默认 1）；`0 */6 * * *` 确保种子 + 入队到期发现源并处理；`0 3 * * *` 清理 + 指标日志；`30 4 * * 1` 周清理。`runCleanup` 清理过期 lease/旧任务/90 天前快照/过期会话等并保留近期数据。
- 本地备份：`node apps/cli/src/main.ts backup --out <file.sqlite>`（SQLite `VACUUM INTO`），`verify-restore <file>` 复制到临时目录检查 `PRAGMA integrity_check`、`foreign_key_check`、已应用迁移与核心表计数（实测通过）。
- 生产 D1 备份（**待验证**，需 Cloudflare 凭据）：`npm run d1:export`（`wrangler d1 export gitnote-db --remote ... --output=.backups/d1-export.sql`，需先创建 `.backups` 目录）；建议由本机 cron / CI 每日执行并保存。恢复前应先校验导出 SQL 与目标环境迁移版本。

## 9. 安全与合规要点

- GitHub Token 与 AI Key 仅保存在服务端环境变量/Worker secrets；API Worker 持有只读 `GITHUB_TOKEN` 用于实时搜索兜底、读取最新 GitHub Release 的更新清单并中转 APK，并通过服务端 SiliconFlow Key（优先免费模型）或 Workers AI binding 执行 README 中文翻译，Android 客户端永不内置任何密钥、不包含 SiliconFlow 配置或请求参数。
- App 更新接口仅代理最新 Release 中清单声明的 APK 资产 URL，不接受客户端传入的下载地址；下载返回固定 APK Content-Type，客户端安装前还会校验 SHA-256、包名、版本号与签名证书并调起系统安装器，不静默安装。
- README、仓库描述、Release 等外部内容视为不可信数据：仅在提示词 `<UNTRUSTED_DATA>` 内提供，不执行其中指令；AI 输出禁止 URL，校验器拦截提示注入与绝对化用语；README 翻译使用受保护占位符并校验占位符未丢失，出站链接仅允许 `http/https`；SVG 封面与 API 文本均转义输出，客户端 Markdown 渲染丢弃脚本/危险协议。
- 仓库数据来源遵循 GitHub 公开信息；图片默认外链原站并记录许可证快照/归因；版权投诉可 `review takedown` 下架并同步移除信息流与搜索。GitHub Trending 页面抓取条款风险见 `research/RISK_ASSESSMENT.md`（待确认）。

## 10. 硅基流动 AI 服务（SiliconFlow，2026-12-29 新增）

- **统一接口**：`packages/adapters/src/ai.ts` 定义 `AiProvider`（`generate` / `translate?` / `embed?` / `rerank?` / `probe?`）与 `AiErrorCode`；`ai-policy.ts` 为服务端静态模型白名单与能力/免费状态；`ai-providers.ts` 负责按 `AI_PROVIDER` 组装 Provider；`siliconflow.ts` 为独立 SiliconFlow Provider（Bearer 鉴权、请求封装、超时、错误映射、有界重试、Token 用量、可用性检测、按模型能力路由）；`ai-guard.ts` 负责服务端费用保护与可观测性；`similarity-service.ts` 负责向量缓存、cosine 候选与可选 rerank；`user-ai-keys.ts` 负责用户自有 API Key 的 AES-256-GCM 加密存储、保存前校验、每用户护栏与动态 Provider 创建。
- **模型白名单与价格状态（人工核验官方价格页 2026-12-28，平台可能调整）**：
  - `tencent/Hunyuan-MT-7B`：`translate`，输入/输出均显示免费；仅作为 README 分块翻译模型（Chat Completions）。
  - `BAAI/bge-m3`：`embedding`，显示免费；调用 `/v1/embeddings`，不传 `dimensions`（模型固定维度）。
  - `BAAI/bge-reranker-v2-m3`：`rerank`，显示免费；调用 `/v1/rerank`。
  - 同名 `Pro/` 版本为收费模型且不在白名单，无法配置启用；未知模型永远拒绝；收费模型默认禁用且不由免费模型失败自动切换。平台无可靠实时价格 API，本服务不伪造自动价格检测，价格变化需人工复核白名单。
- **API Key 配置（仅服务端，禁止发给他人/提交 GitHub/写入 Android/wrangler.jsonc）**：
  1. 登录 `https://cloud.siliconflow.cn/account/ak` 创建新版 API Key（2026-12-09 20:00 前创建的旧版 Key 将于 2027-01-01 失效）。
  2. 本地：把 Key 写入 `backend/.dev.vars` 的 `SILICONFLOW_API_KEY=`（被 `.gitignore` 忽略），运行 `npm run ai:check` 做真实可用性检测。
  3. 生产：`cd backend && printf '%s' "$KEY" | npx wrangler secret put SILICONFLOW_API_KEY -c apps/api-worker/wrangler.jsonc`（不要写进 vars/仓库；Engine Worker 目前不调用 SiliconFlow，无需重复配置，除非未来把翻译/向量任务迁到 Engine）。
  4. 部署前应用 D1 迁移 `0005_ai_service.sql` 与 `0006_user_ai_keys.sql`，再部署 API Worker：`npx wrangler d1 migrations apply gitnote-db --remote -c apps/api-worker/wrangler.jsonc`、`npx wrangler deploy -c apps/api-worker/wrangler.jsonc`（详见 `docs/architecture/API-ENTRY-ARCHITECTURE.md`）。
  5. 用户自定义 Key 加密密钥：`printf '%s' "$AI_KEY_ENCRYPTION_SECRET" | npx wrangler secret put AI_KEY_ENCRYPTION_SECRET -c apps/api-worker/wrangler.jsonc`；本地写入 `backend/.dev.vars` 同名变量（`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` 生成）。
- **费用保护与缓存**：`AI_ENABLED` 总开关；`AI_README_TRANSLATE_ENABLED` / `AI_CONTENT_ENABLED` / `AI_EMBEDDING_ENABLED` / `AI_RERANK_ENABLED` 功能开关；每日请求（总/分功能）与 Token 上限；并发上限；超时；重试上限（仅网络/5xx 有界重试，429/超时不自动重试）；单次输入上限；模型白名单与免费状态；熔断（连续失败阈值 + 冷却）；D1 任务锁 + 进程内 inflight 去重；README 翻译缓存键包含 repoId/sourcePath/branch/原文 SHA-256/目标语言/模型/策略版本/缓存版本 `readme-zh-cache-v2`，原文或模型/策略变化才重算；失败缓存 5 分钟冷却；达到限制优先返回已有缓存，无缓存回退原文并写入 `error_code`；AI 关闭时仍可读取已有缓存但不发新请求。
- **相似度与重排序（默认关闭）**：`repo_embeddings` 存项目卡片/README 摘要向量（含来源 SHA-256，README 或内容更新后重算），`POST /internal/ai/embeddings/backfill` 分批生成缓存向量，`/v1/repos/{owner}/{repo}/similar` 与详情 `similar` 仅在 `AI_SIMILARITY_ENABLED=1` 且存在可用向量时启用 cosine 候选，`AI_RERANK_ENABLED=1` 才追加 Reranker；任何失败/缺失都回退原分类与质量规则算法。当前 D1 无原生向量索引，默认按候选上限在 Worker 内存计算余弦；规模增大前不建议盲目引入付费向量数据库。
- **用户自定义 API Key（2026-12-29 新增，仅白名单免费模型）**：
  - 接口（均需匿名登录 Bearer Token，`Cache-Control: private, no-store`）：`GET /v1/me/ai-key` 返回 `configured/status/key_hint/last_verified_at/encryption_ready/free_only` 与每用户限额，不回显 Key；`PUT /v1/me/ai-key` 接收 `{api_key}`，先在服务端用真实 SiliconFlow `/v1/models` 校验（错误/失效 Key 返回 400，网络不可用返回 503），成功后将 Key 用 AES-256-GCM 加密保存到 `user_ai_keys`（仅存密文与尾号 4 位，`AI_KEY_ENCRYPTION_SECRET` 未配置时拒绝保存且不落明文）；`DELETE /v1/me/ai-key` 清除配置。
  - 翻译链路：Android 端 README 请求携带匿名登录态；服务端若发现当前用户有状态为 `active` 的自有 Key，则动态创建 SiliconFlow Provider（模型固定为免费白名单 `tencent/Hunyuan-MT-7B`）用于本次翻译，否则使用服务端默认翻译链。用户 Key 使用独立的 `UserKeyAiGuard`：每用户每日 60 次请求 / 60,000 tokens、并发 1、仅免费白名单模型；运行时遇到 401/余额不足会把该用户 Key 标记为 `invalid` 并停止继续调用，失败/限额回退原文；不会触发全局服务端 Key 的熔断状态。
  - Android 入口：`我的 → AI 与翻译 → 我的翻译 API Key`，输入框为密码遮罩且仅保存在 Compose 内存，提交后清空，不写 DataStore/SharedPreferences/日志，不内置任何密钥；仅显示已配置状态与尾号。
- **验证命令**：
  - `npm run typecheck` / `npm test`：离线单测（16 个新增测试覆盖真实 Provider 协议级模拟、护栏、缓存、embedding/rerank、内部接口、相似度回退、安全扫描，以及用户 Key 加密存储/真实校验/失效标记/每用户护栏/注销账号清理）。
  - `npm run ai:check`：用真实 Key 检测 SiliconFlow `/v1/models` 可用性（缺失 Key 明确报错）。
  - `npm run verify:siliconflow`：真实接口验证脚本（正确 Key、错误 Key、真实 GitHub README 翻译结构与缓存、更新失效、日限额、关闭开关、BGE-M3 embedding、Reranker、质量测试集 `tests/fixtures/similarity-quality-cases.json` 并输出是否建议启用 embedding/rerank）；2026-12-29 真实 Key 结果 11/11 通过（默认 README 为 `microsoft/vscode`，BGE-M3 维度 1024、cosine 0.755 vs 0.444，Reranker top1 0.9978；embedding/rerank 质量集基线同为 1.0，无提升，故默认仍全部关闭）。未配置 Key 时以退出码 2 明确失败，不会伪造成功结果。

## 11. 测试覆盖

`tests/app-update.test.ts`（Android 版本清单解析与 ETag/缓存、APK 中转与 version_code 校验、清单 SHA-256/digest/sidecar 一致性、缺失/草稿/非法清单拒绝、上游失败与长度异常处理）、`tests/readme.test.ts`（README 语言识别与原生中文文件选择、占位符保护/分块/占位符丢失拒绝、真实翻译路径缓存与旁路 `lang=original`、内容哈希变化使旧翻译失效并重新生成、失败降级/冷却/`retry=1`、免费额度错误映射为非重试 `ai_quota`、每日限额与旧仓库懒回填、无 GitHub 时旧摘要回退）、`tests/engine.test.ts`（评分、过滤、README/图片解析、Trending 解析、SVG、校验/模板/指纹、分词、配额）、`tests/pipeline.test.ts`（端到端 Mock 流水线、图片校验与生成封面、模板回退、预算/请求上限、Provider 错误、Trending、手动导入、重试/dead/lease、配额保护、下架、DeepSeek/Workers AI Provider、发现源调度）、`tests/api.test.ts`（认证/哈希/注销、偏好与兴趣同步、信息流排序分页过滤、详情/子资源/封面/ETag/评分解释元数据、中文与单字搜索、GitHub 实时搜索兜底与缓存/去重/分页/降级、兜底结果按需收录与详情/收藏/关注交互、发现页浏览筛选分页、收藏夹与严格用户隔离、点赞关注、行为事件与曝光聚合、内部接口、错误包络）、`tests/db.test.ts`（迁移幂等/种子/FK/任务队列/清理）、`tests/cli.test.ts`（CLI 全命令、审核流、备份恢复、本地 HTTP serve）、`tests/ai-siliconflow.test.ts`（SiliconFlow Provider 鉴权/能力/错误映射/有界重试/超时、模型白名单与收费模型禁用、README Markdown 结构保护与缓存/并发去重/更新失效/关闭与限额降级、费用护栏（日请求/Token/并发/熔断）与可观测性、embedding/rerank 真实协议模拟、内部 AI 接口、相似度缓存与 rerank 降级、Android/公开响应无 Key 泄露、用户自定义 Key 加密存储/真实校验/失效标记/每用户每日请求与 Token 及并发护栏/用户隔离）。
