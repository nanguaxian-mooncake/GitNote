# GitNote Backend（Phase 1 MVP + Phase 2 接口补充）

欢迎页之外的“内容引擎 + API”实现：采集 GitHub 开源项目 → 质量过滤 → 确定性规则提取中文图文内容（项目简介/核心亮点/主要功能/基本信息，不调用官方 AI）→ 图片流水线 → 审核/运维 CLI → 信息流/搜索/收藏 API。设计依据见 [`../research/`](../research/) 下的调研文档；当前生产入口与迁移运维见 [`../docs/architecture/API-ENTRY-ARCHITECTURE.md`](../docs/architecture/API-ENTRY-ARCHITECTURE.md)。

> 状态日期：2026-12-30。本目录是 Phase 1 新增代码，并在 Phase 2 补充了 Android 客户端所需的 `POST /v1/interactions`、`POST /v1/feed/impressions`、`GET /v1/discover` 与 `onboarding_topics → user_interests` 同步；Android 客户端位于 [`../android/`](../android/README.md)。未修改 `spikes/`、`research/` 中的既有调研产物。

## 1. 已验证与待验证

**当前状态（2026-12-30 精选频道生产收尾后）**

- 官方 AI 服务、Provider/Translator/用户服务端 Key 路由与配置已全部移除；`/v1/me/ai-key`、`/v1/ai/jobs/*`、`/internal/ai/*` 均返回 404；Engine 内容生成改为 `rules-v1` 规则引擎，测试覆盖原生中文优先、简介/亮点/功能分隔与去重。
- 本机后端 `npm run typecheck` 通过、`npm test` 90/90 通过（含精选频道水合暂停/恢复/重试/统计、Release/图片/贡献者水合、>100 仓库分页与内部批量同步测试）；Android `./gradlew testDebugUnitTest` 通过（含新增 `AiCoreTest` 与精选模型测试）；24 个真实 GitHub 仓库对比评估见 [`../docs/extraction-eval/real-repos-eval.md`](../docs/extraction-eval/real-repos-eval.md)。
- 生产环境迁移已应用到 `0011_featured_hydrate_control.sql`（无待应用迁移），API Worker / Engine Worker 已部署包含精选频道与水合控制的版本；`0009` 遗留清理与存量回填已按部署记录完成，生产状态以下方部署记录与架构文档为准。
- **精选月刊生产上线与验证（2026-12-30）**：生产 D1 在迁移前导出了核心表备份 `.backups/d1-pre-0010-core-20261230-121447.sql` 并记录 Time Travel 回滚书签；非破坏性应用 `0010_featured_hellogithub.sql` 与 `0011_featured_hydrate_control.sql`，迁移前后用户/收藏/偏好/关注等用户数据行数保持不变（随后 Android 模拟器首次启动新增 1 个匿名用户），新增表与 8 个索引已核对。导入全量来源元数据后生产有 217 个来源记录（月刊 129、每周热点 25、项目讲解 63）与 4585 条条目；生产真实 Cron 触发已验证（见 6.1 节与部署记录），Hydration 队列由每日预算 150 控制，截至 2026-12-30T06:45Z 已成功水合 151 个任务（233 个仓库已补全，其中 1 个 v2 任务已写入 10 个 Release 与 5 张外链图片），4275 个仓库待补全；`/v1/featured/feed?source=all&limit=6` 等分页接口已恢复 200，D1 免费版当日行写入额度用尽后剩余写入从 UTC 次日 00:00 自动继续，支持 `/internal/featured/hydration` 或 CLI `--pause/--resume` 暂停恢复。

**历史记录（旧官方 AI 阶段，已被上方架构替代）**

- `npx tsc --noEmit` 通过；`npm test` 110 个测试全部通过（`node --test`，内存 SQLite + Mock GitHub/AI，含 README 语言识别/嵌套与链接原生中文发现/翻译限额测试、Android 应用更新接口测试、SiliconFlow Provider/护栏/缓存/相似度测试与用户自定义 API Key 4 项测试）；真实 SiliconFlow 接口测试脚本 `npm run verify:siliconflow` 已使用真实 Key 执行并通过 11/11 项（见第 10 节，不伪造结果）。
- Phase 2 补充接口已验证：`POST /v1/interactions`（白名单/幂等/批量上限）、`POST /v1/feed/impressions`（按用户/日聚合）、`GET /v1/discover`（channel/分类/语言/Star/创建时间/排序/游标签名校验）以及偏好 `onboarding_topics` 同步显式兴趣（`/v1/me` 兴趣统计随之变化）。
- 本地 SQLite（`node:sqlite`）迁移幂等、外键级联、FTS5 中文二元组检索、单字 LIKE 回退（≤50 字节）。
- Wrangler 4.177.0：`d1:migrate` 本地 D1 应用成功且重复执行显示 `No migrations to apply`；`d1:seed` 成功；`worker:api`、`worker:engine` 本地 `wrangler dev` 启动并响应；两 Worker `wrangler deploy --dry-run` 打包通过。
- 真实 GitHub（未认证）：手动导入 `sindresorhus/slugify` 走通 FETCH_REPO → 评分 63.5（publish）→ 模板内容草稿 → 人工 approve 发布 → 本地备份/恢复校验；`topic_new_android` 的 SEARCH_TOPIC_NEW 发现任务真实返回 30 个项目并入队。GitHub 配额状态正确写入 `api_quota_state`。
- 本地 `serve`（Node HTTP 桥接同一 API Handler）、CLI 审核/下架/指标/备份/`verify-restore` 均有自动化测试覆盖。
- **Cloudflare 远程部署（2026-12-28）**：D1 `gitnote-db` 已建库并应用 `0001_init.sql`、写入 `seeds/seed-dev.sql`（61 topics / 41 sources）；API Worker `gitnote-api.gitnote-yjhsb.workers.dev` 与 Engine Worker `gitnote-engine.gitnote-yjhsb.workers.dev` 已部署；GitHub Token 认证配额实测 core 5000/hr（`/rate_limit` 200）；Cron 已实际触发（`*/2` 队列 Cron 处理任务、`0 */6` 发现 Cron 已配置）；API 经本机代理 HTTP 实测 `/v1/health`、`/v1/discover`、`/v1/search`、详情、`POST /v1/auth/anonymous`、`/v1/feed` 与 `/internal/content/review` 均正常。手动导入 30 个真实项目，已发布 28 个（3 个由 Workers AI `@cf/qwen/qwen3.8-27b` 生成并自动审核通过，25 个为模板兜底后人工审核通过；`gedoor/legado` 质量分 41.8 被拒，`duckduckgo/iOS` 因 archived 过滤）。
- **零成本 API 入口（2026-12-28）**：Cloudflare Pages 项目 `gitnote-api-edge`（`https://gitnote-api-edge.pages.dev`）通过 Advanced Mode `_worker.js` 固定 Service Binding `API -> gitnote-api` 转发到现有 API Worker；当前公网正式入口为 `https://gitnote.pwapi.cn`（pwdns 免费子域 CNAME -> Pages，Pages 自定义域已 `active`；`pages.dev` 保留为回退），不使用 `workers.dev` 公网链路，不复制业务代码。`smoke:edge` 在新域名 30/30 通过（含认证、偏好、收藏夹/收藏读写、错误分支与临时用户清理）；国内 WLAN IPv4 与真机中国移动 LTE/Wi-Fi 已实测通过，真机 IPv6 到 Cloudflare TLS 重置但 OkHttp 可回退 IPv4（风险与测试记录见架构文档；pwdns 无 SLA/条款限制商用，长期仍建议迁移到自有域名/`eu.org`）。详见 [`../docs/architecture/API-ENTRY-ARCHITECTURE.md`](../docs/architecture/API-ENTRY-ARCHITECTURE.md) 与 [`../docs/architecture/ADR-API-ENTRY.md`](../docs/architecture/ADR-API-ENTRY.md)。
- **Workers AI 真实调用（2026-12-28）**：`@cf/qwen/qwen3.8-27b` 经 AI binding 与 REST 均跑通；该模型为推理模型，默认 `reasoning_effort=xhigh` 会占满 token 导致 `content=null`，代码已对 qwen3.8 传 `reasoning_effort=low` 并把 `max_tokens` 调至 2400，实测可输出完整合法 JSON 并自动通过（confidence 0.92~0.95）。注意 Cloudflare Workers 免费计划每日仅 10,000 neurons，当日诊断与调用已耗尽；已将 25 个模板内容重新生成任务排期到 2026-12-29 / 2026-12-30 00:05 UTC（配额重置后）分批执行，AI 成功后会自动替换模板内容。
- **Android 应用内更新接口（2026-12-28，0.2.0 起；当前服务 0.5.1）**：`GET /v1/app/version` 读取 GitHub 最新 Release 的 `gitnote-update.json` 清单与 `app-release.apk` 资产，校验版本号、应用标识、SHA-256（优先清单、GitHub 资产 digest、`.sha256` 附件）、大小与 digest 一致性后返回版本元数据；`GET /v1/app/download?version_code=N` 由 API Worker 流式中转对应 Release APK（校验请求版本与上游 `Content-Length`），避免客户端直连 GitHub 不稳；仅代理当前最新 Release 的固定资产，不接受任意 URL。版本结果内存缓存 300 秒（不缓存空结果），响应 `Cache-Control: public, max-age=300` + ETag；无可用清单返回 404。环境变量 `APP_UPDATE_REPO`（默认 `wzhdgithub/GitNote`）、`APP_UPDATE_CACHE_SECONDS`（默认 300）；复用服务端 `GITHUB_TOKEN`，无新增密钥。生产 `/v1/app/version` 当前返回 0.5.1(10)（12,514,385 字节，SHA-256 `ec783160...`）；`/v1/app/download?version_code=10` 中转下载哈希与 GitHub Release 一致。
- **README Markdown 与中文翻译（2026-12-28）**：远程 D1 已应用 `0004_readme_content.sql`；采集时保存原始 README Markdown、语言，并自动识别原生中文 README（根目录如 `README.zh-CN.md`/`README_zh.md`，嵌套路径如 `support/readme/README_ZH.md`，以及默认 README 中中文链接指向的本地化目录如 `docs/zh-CN/README.md`；预检内容语言并跳过仅指路的存根文件、优先简体候选）优先使用。`GET /v1/repos/{owner}/{repo}/readme?lang=zh` 在原文非中文时调用服务端 AI 翻译（2026-12-29 代码起优先 SiliconFlow 免费模型 `tencent/Hunyuan-MT-7B`，未配置 Key 时沿用 Workers AI binding；见第 10 节），代码块/行内代码/图片/链接/URL/HTML 以占位符保护并按结构分块，结果按策略版本/目标语言/原文 SHA-256 缓存于 `readme_translations`，`readme_translation_usage` 限制每日翻译次数（默认 60），并发请求合并、失败 5 分钟冷却、`retry=1` 强制重试；迁移前导入的旧仓库首次访问时懒回填原始 README。翻译失败/额满/未配置时返回 `display.source=original_fallback` 与 `translation.error_code`（如 `ai_quota`），不伪造译文；`lang=original` 返回原文，不带 `lang` 保持旧版摘要响应。**线上限制**：2026-12-28 当日 Workers AI 免费 10,000 neurons 额度已耗尽，生产英文仓库 `toeverything/AFFiNE` 实测返回 `original_fallback` + `ai_quota`（`retryable=false`）且 `display.markdown` 为真实原始 Markdown；原生中文仓库 `krahets/hello-algo` 实测返回 `native_zh` 且不调用 AI。真实翻译成功路径当前由本地测试 translator 覆盖（真实占位符保护/分块/缓存/回退逻辑），2026-12-29 已配置 SiliconFlow 免费模型并完成线上真实翻译成功验证（见第 10 节）。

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
│  ├─ api-worker/src/index.ts      # Cloudflare Worker：API（DB + GitHub Token，无官方 AI binding/Key）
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
- 2026-12-29 AI Gateway 架构升级部署：远程 D1 应用 `0008_ai_gateway.sql`（19 条语句成功；迁移前已记录 Time Travel 书签 `00000333-00000124-00005150-ac2c0b85955c5de0501ef744fac03dd6` 与 `.backups/pre-0008-*` 关键表 JSON 快照；迁移前后核心行数一致：537 仓库 / 406 approved / 19 翻译 / 34 AI 日志 / 1403 任务）；API Worker 最新版本 `5fbcc7db-60b7-43dd-8c81-32d847f523e5`（上一版本 `9142e6ed-5219-4596-93cc-1242eadbac0b`），Engine Worker 最新版本 `322d5e1d-6449-4b02-92cc-271a9ace2073`（上一版本 `87087bc4-70c4-47bc-a1ca-ea3f7095ae37`）。生产验证：入口 smoke 30/30；`/internal/ai/status` 返回 7 个模型 / 2 个翻译候选（siliconflow + workers_ai，均 free）/ 1 个备用；异步 README 翻译任务实测成功（`elementary/wingpanel` 9.3s 完成 1 块、`consulo/consulo` 14.4s 完成 1 块、`joranemla/system-prompts-ai-tools` 多分块按 1/6 → 2/6 进度续跑并在 56.7s 完成 3/6 可翻译块），任务与 Provider 日指标写入 `ai_jobs` / `ai_provider_usage_daily`；Android 0.3.1(6) 发布后 `/v1/app/version` 返回 0.3.1(6)，`/v1/app/download?version_code=6` 下载 12,366,803 字节且 SHA-256 一致。
- 2026-12-29 原生中文 README 发现修复与回填：修复仅扫描根目录导致 `localsend/localsend`（`support/readme/README_ZH.md`）、`langgenius/dify`（`docs/zh-CN/README.md`）、`thtbee/nectarlink`（根目录存根 + `docs/README.zh-CN.md`）等仓库错误进入 AI 翻译的问题；默认 README 中的中文/本地化目录链接优先校验并优先简体，跳过非中文存根后再回退根目录候选。生产 D1 回填 23 个已存储仓库的 `readme_native_zh_path/markdown/sha256`。嵌套路径修复版本 API `4d60c687-c7c5-4836-9ba4-be0ccdfdb3ca` / Engine `5dfeb50f-3831-4f92-9cbc-548ed8f30b78`；随后链接优先/简体优先修复版本 API `5557ab98-73a3-4a7c-b78a-977606fa0d8e`（上一版本 `5fbcc7db-60b7-43dd-8c81-32d847f523e5`）/ Engine `7eff4072-fb94-4d6e-9f83-58e0e631757b`（上一版本 `322d5e1d-6449-4b02-92cc-271a9ace2073`）。生产验证 `localsend/localsend`、`langgenius/dify`、`thtbee/nectarlink`、`supabase/supabase` 的 `GET /v1/repos/{owner}/{repo}/readme?lang=zh` 均返回 `display.source=native_zh`、`translation.status=not_needed`、`display.provider=null`；本地 `npm run typecheck` 通过，`npm test` 110/110 通过。
- 2026-12-29 0.3.0 内容与接口升级部署：API Worker 版本 `9142e6ed-5219-4596-93cc-1242eadbac0b`、Engine Worker 版本 `87087bc4-70c4-47bc-a1ca-ea3f7095ae37`；远程 D1 无待应用迁移。详情接口移除 `scores` 与质量评分解释；README `lang=auto` 优先原生中文且无原生中文时返回原文、不自动触发 AI 翻译（`lang=zh` 翻译链路保持不变）；Release 按 `published_at` 倒序并返回正确的 `is_latest`（忽略草稿与预发布）；AI 项目介绍升级 `PROMPT_VERSION/SCHEMA_VERSION=v2`（结构化 highlights、四模块边界、跨模块去重、字段校验与元数据模板回退，AI 不再输出价值分/展示分）；生产验证 `/repos/henmedia/layerling/readme?lang=auto` 返回 `native_zh`、`/repos/anomalyco/blood` 无 `scores` 且 releases `is_latest` 正确。
- 2026-12-29 动态发现与首页推荐升级：远程 D1 应用 `0007_discovery_recommendation.sql`（非破坏性新增候选池/来源追踪/发现运行/Topic 扫描/曝光/API 用量/ETag 缓存表与列）；发现源扩展为 77 个（GitHub Search 多窗口、Topic 扫描与动态扩展、Trending、Public Events、Similar 扩展），Engine Worker 每 2 分钟在预算内连续调度来源/topic 并处理任务；新增分层质量评估 `rules-v2`、候选池生命周期与 14 天复评、Star 增长追踪与归档清理、推荐多路召回/曝光控制/多样性、`/v1/feed/home` 动态模块与专题、内部发现状态/手动触发/推荐指标接口；Android 推荐页接入 `/v1/feed/home` 混合布局（紧凑列表、整行精选、双列瀑布流、横向专题）。详细设计与限制见 [`../docs/architecture/DISCOVERY-RECOMMENDATION-UPGRADE.md`](../docs/architecture/DISCOVERY-RECOMMENDATION-UPGRADE.md)。

- D1：`gitnote-db`（`database_id` 已写入两个 Worker 的 `wrangler.jsonc`，`APP_ENV=production`）；远程已应用 `migrations/0001_init.sql`、`0002_github_search_cache.sql`、`0003_github_search_items.sql`、`0004_readme_content.sql` 并导入 `seeds/seed-dev.sql`（61 topics、41 discovery_sources）。
- API Worker：`gitnote-api` → `https://gitnote-api.gitnote-yjhsb.workers.dev`（默认地址仅保留，不作为国内生产入口）；仅绑定 `DB`；vars `APP_ENV=production`、`APP_UPDATE_REPO=wzhdgithub/GitNote`、`APP_UPDATE_CACHE_SECONDS=300` 等非 AI 配置；secrets `ENGINE_SECRET`、`GITHUB_TOKEN`（用于 `/v1/search` GitHub 实时搜索兜底与 Android 版本接口读取 Release，只读公开数据）。不再绑定 Workers AI、不配置任何官方 AI Key；2026-12-29 规则/BYOK 架构调整后需重新部署并通过迁移 `0009` 清除遗留 `user_ai_keys` 表。
- 搜索兜底（2026-12-28 新增）：`GET /v1/search` 保持“本地已发布目录优先”，当本页本地结果未填满 `limit` 时追加 GitHub Search API 实时结果（`repo_id` 形如 `gh_<id>`，排除本地已收录项目），默认由 API Worker 的 `GITHUB_TOKEN` 认证访问 GitHub（Search 30 次/分钟）；结果按查询条件 + 页码写入 D1 `github_search_cache`，默认缓存 600 秒（`GITHUB_SEARCH_CACHE_TTL_SECONDS`，范围 30~3600）；可用 `GITHUB_SEARCH_FALLBACK=0` 关闭，`GITHUB_SEARCH_TIMEOUT_MS` 控制上游超时（默认 6000ms）。响应 `data.mode` 为 `fts/like/none/github/fts+github/like+github`，`meta.fallback` 为 `github/cache/error`；GitHub 限流或超时时自动降级返回本地结果并附带 `meta.fallback_reason`，不会让搜索接口 500。实时兜底结果首次点击详情时按需收录：仅允许近期兜底搜索出现过的仓库（`github_search_items` / 未过期 `github_search_cache`），后端调用 GitHub Core API 抓取仓库信息并以固定 `gh_<id>` 写入 `repositories`，生成模板中文内容并发布（进入 feed_pool/search_fts），随后详情、README/Releases 摘要、点赞/收藏/关注均可用；上游限流返回 `503 UPSTREAM_LIMITED` + `Retry-After`，未出现过的仓库仍返回 404，避免被任意触发抓取。
- Pages 入口（2026-12-28 新增）：`gitnote-api-edge` → 默认 `https://gitnote-api-edge.pages.dev`，自定义域 `https://gitnote.pwapi.cn`（pwdns CNAME，已 `active`）；配置 `apps/api-edge/wrangler.jsonc`，函数 `apps/api-edge/public/_worker.js`；生产 Service Binding `API -> gitnote-api`；无 secret、无环境变量、无 KV/R2/D1 绑定；仅 production 部署（preview 未配置绑定，不使用）。重新部署：`npm run pages:deploy`；验证：`npm run smoke:edge` 或 `node scripts/smoke-api-edge.mjs https://gitnote.pwapi.cn`；部署/迁移/回滚详见 [`../docs/architecture/API-ENTRY-ARCHITECTURE.md`](../docs/architecture/API-ENTRY-ARCHITECTURE.md)。
- Engine Worker：`gitnote-engine` → `https://gitnote-engine.gitnote-yjhsb.workers.dev`（默认地址仅保留，国内不作为入口）；仅绑定 `DB`；vars `APP_ENV=production`、`TASKS_PER_TICK=4`、`DISCOVERY_SOURCES_PER_TICK=1`、`DISCOVERY_TOPICS_PER_TICK=1`、`MAX_IMAGES_PER_REPO=3`、`AUTO_APPROVE_MIN_CONFIDENCE=0.25`、`FEATURED_SYNC_ENABLED=1`、`FEATURED_VOLUMES_PER_RUN=8`、`FEATURED_ARTICLES_PER_RUN=8`、`FEATURED_EXPLAINER_DIRS_PER_RUN=4`、`FEATURED_HYDRATE_DAILY_BUDGET=150`、`FEATURED_HYDRATE_TASKS_PER_TICK=2`；secrets `ENGINE_SECRET`、`GITHUB_TOKEN`；Cron `*/2 * * * *`（处理队列，每次 4 个任务，并运行最多 2 个 `FEATURED_HYDRATE` 精选专用任务）、`0 3 * * *`（每日维护 + 到期精选同步 + 入队水合任务）、`0 */6 * * *`（发现 + 队列）、`30 4 * * 1`（周维护）。内容生成使用 `rules-v1` 规则引擎，不调用 AI。
- 内容目录与发现源（2026-12-28 补充）：已通过内部接口手动导入 24 个热门项目（23 个完成内容生成，`torvalds/linux` 因 Contributors API 对超大仓库返回 403 未生成；连同 `redis/redis` 与早期 30 个项目，当前 52+ 条已发布内容）。此前 41 个发现源全部 `enabled=0`，且模板兜底 confidence=0.3 低于默认自动发布阈值 0.7，导致新内容只进入 `draft`、搜索/信息流长期停留在初始目录。现已将 Engine Worker 的 `AUTO_APPROVE_MIN_CONFIDENCE` 调整为 `0.25`（模板兜底 0.3 可自动发布；AI 成功时仍按高分通过），并仅启用 7 个受控发现源：`trending_daily`（每 6 小时）以及 `topic_top_ai`、`topic_top_android`、`topic_top_developer-tools`、`topic_top_ios`、`topic_top_self-hosted`、`topic_top_windows`（`per_page=10`、`max_pages=1`、每周）。其余发现源仍保持 `enabled=0`，待观察队列与质量后再逐步开启。
- 密钥文件（均已被 `.gitignore` 忽略，**不得提交或打印**）：`backend/.dev.vars`、`apps/api-worker/.dev.vars`、`apps/engine-worker/.dev.vars`。GitHub Token 为细粒度 PAT，仅存在于 `backend/.dev.vars` 与 Engine Worker 远程 secret；它曾在对话中粘贴过，建议完成配置后轮换并同步更新 secret。
- DNS/域名（**当前状态**）：不购买域名、不接入自有 Zone；当前短期使用 pwdns 免费子域 `https://gitnote.pwapi.cn`（CNAME -> `gitnote-api-edge.pages.dev`，Pages 自定义域已 `active`；`*.pages.dev` 保留为回退；pwdns 无 SLA/条款禁止商用/不提供备案，不要将其当作长期正式主域名）。后续迁移到 `eu.org`、自有付费域名或腾讯 EdgeOne 备用入口时，只替换入口资源/DNS/TLS 与 Android 集中配置，不改 API 业务与 D1 数据；步骤见 [`../docs/architecture/API-ENTRY-ARCHITECTURE.md`](../docs/architecture/API-ENTRY-ARCHITECTURE.md) 第 12 节与 [`../docs/architecture/ADR-API-ENTRY.md`](../docs/architecture/ADR-API-ENTRY.md)。
- **AI / 翻译选项**：后端已无官方 AI 服务或翻译开关。README 接口只返回原生中文或 GitHub 原文；客户端未配置 AI 时仅展示原文。用户可在 Android「我的 → AI 设置」配置自己的 OpenAI 兼容 API 进行本机翻译；API Key 仅加密保存在设备本地。
- **生产切流清理**：部署新 Worker 前后需删除旧官方 AI secrets（如 `SILICONFLOW_API_KEY`、`AI_KEY_ENCRYPTION_SECRET`，使用 `wrangler secret delete` 且不打印值）、移除 Workers AI binding 与 `AI_*` vars，并应用 `0009_byok_extraction.sql`；生产部署记录与回滚版本应在操作后补充。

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
node apps/cli/src/main.ts featured status
node apps/cli/src/main.ts featured sync [monthly|articles|weekly_hot|explainer|all] [--all] [--volumes N] [--articles N] [--dirs N]
node apps/cli/src/main.ts featured hydrate [--limit N] [--full-name owner/repo] [--light] [--all] [--pause|--resume]
node apps/cli/src/main.ts serve [--port 8787]
```

`tick` 使用确定性规则引擎 `rules-v1` 生成项目简介、核心亮点、主要功能与分类（`generation_mode='rules'`），不调用任何 AI Provider；资料不足的模块会被隐藏并在 `extraction_meta_json.warnings` 中记录。Engine 设置 `AUTO_APPROVE_MIN_CONFIDENCE` 后，规则提取结果可自动审核发布并同步 `feed_pool`/`search_fts`；`import` 与 `tick` 可完成真实 GitHub 采集。

## 6. 内容引擎要点

- **发现源**（`discovery_sources`，41 条种子）：`TRENDING_PAGE`（daily/weekly）、`SEARCH_TOPIC_NEW`、`SEARCH_TOPIC_TOP`（17 个分类各 2 页）、`SEARCH_LANGUAGE_ACTIVE`（5 种语言）、`MANUAL`（CLI/内部接口）。到期调度由 Engine Cron（每 6 小时）或 `discover` 完成；同源同时间桶同页通过 `idempotency_key` 去重。
- **采集任务**（`collection_tasks`）：`DISCOVER → FETCH_REPO → AI_GENERATE`；支持 `CLEANUP`、`REFRESH_TRACKED`。认领使用 `UPDATE ... RETURNING` 原子更新并写入 180s lease；过期 lease 自动回收；失败退避 1m/5m/30m/2h/6h，超过 `max_attempts` 进入 `dead`；非重试错误（404/过滤）直接 dead。
- **过滤**：archived/fork 直接跳过；awesome/curated/template 判定为非项目跳过；blocklist 命中需人工复核（当前跳过）。
- **详情与评分**：抓取仓库详情、README（解析标题/安装/用法/功能/更新日志/文档/截图并计算 SHA-256 摘要）、最近 Releases（入库 + 12 个月数量）、Contributors 数量与 Top5；写入快照、`repository_topics`、`quality_scores`。六维评分权重 0.25/0.20/0.15/0.20/0.10/0.10，发布阈值 quality≥55 且 value≥50；新兴项目通道 quality≥48 & growth≥60 & completeness≥40（创建 <180 天或新话题/Trending 来源）；热度分按 stars/forks/7 日增量/trending 命中计算。评分后 `eligibility != reject` 才入队 `AI_GENERATE`。
- **规则内容提取**：`packages/engine-core/src/project-extract.ts` 解析原生中文优先的 README 标题层级/章节/列表/段落/表格，清洗徽章、图片、HTML 噪音、代码块与导航行；项目简介按中文说明/Intro/Overview/About 或 GitHub Description 提取，核心亮点从 Highlights/Advantages/核心特性等章节提取，主要功能从 Features/核心功能等章节提取并去重，资料不足时隐藏模块；结果写入 `project_contents`（`model_id='rules-v1'`），并把来源路径/章节/语言/警告写入 `extraction_meta_json`。内容按 `repoFields + readmeSha + releaseTag + rulesVersion` 指纹缓存；`eligibility != reject` 且 `confidence ≥ AUTO_APPROVE_MIN_CONFIDENCE` 自动 `approved` 并同步 `feed_pool` 与 `search_fts`。状态机：`draft/approved/rejected/superseded`。
- **图片**：README 图片 + GitHub og:image，过滤徽章/SVG/视频/内网/相对不安全地址；逐个探测（Content-Type 必须 image/*、非 SVG、≥4KB，Range 请求）；最多 5 张有效外链（记录来源、优先级、许可证快照、归因）；无有效图时写入确定性生成封面（`storage_mode=generated`），由 `/v1/covers/{repoId}.svg` 提供 1200×630 SVG（XML 转义、ETag 缓存）。
- **无官方 AI 依赖**：后端不持有官方 AI Key、不绑定 Workers AI、不设共享额度；旧 AI 用量/审计表仅作为历史数据保留，不再写入。
- **配额**：GitHub 响应头写入 `api_quota_state`（`github_core`/`github_search`）；调用前检查预留余量/封禁窗口，受限时任务延迟重试而非消耗配额。未认证实测：core 60/hr、search 10/min。

## 6.1 精选月刊频道（HelloGitHub 外部精选源）

独立于首页推荐/搜索目录的策展频道，复用 GitNote 的仓库实体、GitHub 元数据、详情页与封面系统，不把 HelloGitHub 内容混入推荐算法或 `feed_pool`/`search_fts`：

- **三类来源**：
  - `monthly` 月刊：`api.hellogithub.com/v1/periodical/` 索引 + 站点 SSR `__NEXT_DATA__` 按期号抓取，保存期号、发布时间、标题、原文链接、项目列表与期内的来源栏目名。
  - `weekly_hot` 每周热点 / `explainer` 项目讲解：`api.hellogithub.com/v1/article/`（`sort_by=last|hot` 与分页）发现站内文章，逐篇读取正文仅用于提取 GitHub 仓库链接、发布日期与文章分类（不保存正文）；另从 `HelloGitHub-Team/Article` 仓库按目录抓取历史讲解系列（2021~2023），通过 GitHub commits 取最早发布日期。站内文章 1 篇未识别到仓库会被跳过，讲解仓库 1 个目录未识别到仓库会被跳过。
  - 其他 HelloGitHub 栏目暂未接入，避免不稳定/重复来源。
- **数据模型**（`0010_featured_hellogithub.sql`、`0011_featured_hydrate_control.sql`）：`featured_collections`（来源记录：来源/类型/标题/原文 URL/发布时间/期号）、`featured_entries`（collection ↔ `repositories` 关联，唯一键 collection + 仓库名小写）、`featured_sync_state`（每 provider 上次成功/失败/错误/ETag/退避）、`featured_sync_runs`（每次同步运行日志）、`featured_hydrate_state`（水合暂停/恢复控制单行状态）。同一 GitHub 仓库只保留一个 `repositories` 实体，可被多个来源记录引用；详情接口返回 `featured_sources`，卡片返回 `source` 与 `sources`。
- **GitHub 数据优先**：精选仓库通过 `FEATURED_HYDRATE` 任务调用 GitHub API 获取名称、描述、Star/Fork、语言、许可证、README 与更新时间，并同步写入 `repository_releases`（最多 10 个非草稿 Release）、贡献者数量与前 5 贡献者、`project_images`（README 图片 + GitHub OG 图，并行探测校验，最多 `MAX_IMAGES_PER_REPO` 张，无有效图片时生成占位封面）与规则提取的已审核 `project_contents`；结果标记 `hydrated_version=2`，不使用 HelloGitHub 的 Star 或中文编辑简介覆盖 GitHub 数据。仅精选可见的仓库标记 `candidate_status='featured'`，不写入 `feed_pool`/`search_fts`，不影响首页推荐与搜索。
- **认证写入容错（2026-12-30 0.5.1 热修复）**：`authenticate` 中更新 `auth_sessions.last_used_at` 改为 best-effort；当 Cloudflare D1 免费版每日行写入额度用尽导致该非关键写入失败时，已登录用户的首页、详情、收藏等只读接口仍正常返回，不再被误判为网络错误。匿名注册、收藏/喜欢/关注/偏好修改、后台任务等写操作仍需等待额度恢复；新设备首次匿名登录同样受写入额度限制。
- **水合可靠性**：`FEATURED_HYDRATE` 每次任务前检查 `api_quota_state` 预留配额，遇到 GitHub 限流（429 + `retryAfterMs`）按任务退避重试而非消耗配额；最多 4 次尝试（1m/5m/30m/2h 指数退避），超过后进入 `dead` 并保留最后错误；403/404/410/451 等不可访问仓库按 `github_<status>` 记为跳过结果而非伪造成功；README 拉取的瞬时错误会抛出重试。`featured_entries` 的 `repo_full_name_lower` 与任务唯一幂等键避免重复入队/并发重复写入；已完成仓库不再重复请求；24 小时冷却后仅对 `dead` 任务按日幂等键重试。`POST /internal/featured/hydration`（内部鉴权，`{ "paused": true|false }`）或 CLI `featured hydrate --pause/--resume` 可暂停/恢复调度与队列认领（暂停时 `collection_tasks` 认领排除 `FEATURED_HYDRATE`）。
- **同步与调度**：`featured sync` 支持历史全量初始化与增量（按月 lastmod、文章标题+发布时间、讲解目录 git rev 判断未变更），使用 ETag/304、运行日志、指数退避（月刊/文章 15m 起最大 12h，讲解 30m 起最大 7d）与失败保留上次成功时间；解析失败抛出 `FeaturedParseError`（如 `volume_html_missing_next_data`、`article_index_invalid`），不会记为成功。Engine Worker 每日 cron `0 3 * * *` 运行到期精选同步（默认每轮月刊 8 期、文章 8 篇、讲解 4 目录以适配 Workers Free 50 子请求限制），并受每日预算（默认 150）调度队列水合任务，调度时优先 `weekly_hot`/`explainer` 并回填已解析但缺少 `hydrated_version=2` 的仓库；`*/2 * * * *` 额外运行最多 2 个 `FEATURED_HYDRATE` 专用任务，避免被首页发现任务低优先级饿死；`POST /run?featured=1` 或 `?featured=monthly|articles|weekly_hot|explainer` 可手动触发。
- **生产初始化与水合统计**：迁移 `0010_featured_hellogithub.sql`、`0011_featured_hydrate_control.sql` 后，先运行一次 `featured sync all --all` 导入全部历史元数据（本机一次性导入并校验后写入生产，实测约 308 次 HTTP 请求，建议在本机或一次性管理任务中执行），再用 `featured hydrate --all` 或日 cron 分批调用 GitHub API 补全仓库资料（受 GitHub 配额限制，CLI 遇限流自动停止，可分批继续）。生产当前共 217 个来源记录、4585 条条目；截至 2026-12-30T06:45Z 4508 个去重仓库中 233 个已完成官方资料补全、4275 个待补全（`hydrate_tasks`: pending 248、running 1、succeeded 151；`hydrate_skipped`: `github_404` 1；失败 0）；生产已验证 `alpha-liu-01/SpeedyNote` 详情返回 10 个 Release、5 张外链图片、8 位贡献者。Cloudflare D1 免费版账户当日 10 万行写入额度已被后台发现与水合任务共同用尽，剩余写入（含 230 个已排队每周热点/项目讲解任务）将在 UTC 次日 00:00 后由 Cron 自动恢复。`GET /internal/featured/status` 返回 `hydrate_control`、按状态统计的 `hydrate_tasks`、失败原因 `hydrate_failures` 与跳过原因 `hydrate_skipped`（例如 `github_404`），不把未完成仓库计入成功。
- **版权与归因**：仅保存 GitHub 仓库索引、标题、发布时间与 HelloGitHub 原文链接；不批量保存 HelloGitHub 中文编辑简介、文章正文或图片；`HelloGitHub-Team/Article` 仓库无明确开源许可证，因此同样只作为索引与链接。频道 API 返回 `attribution.notice`，客户端提供原文链接并展示来源说明。
- **实测覆盖（本地验证库）**：月刊 1~129 期（4345 条目）、站内文章 38 篇（weekly_hot 25 篇 152 条目、explainer 13 篇 29 条目）、讲解仓库 50 篇 58 条目，合计 217 个来源记录、4507 个去重仓库；热点速递在 2022-06~2025-03 期间部分文章仅存在于微信公众号，站内 API 无历史记录，讲解仓库自 2023-03 后未再更新，均为上游数据缺口。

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
  - 旧仓库无原始 Markdown 时在读取时懒回填 GitHub 原文与原生中文文件（失败则 `fallback_excerpt` + `unavailable`，不伪造内容）；原生中文发现会解析默认 README 中的中文链接与本地化目录、校验候选文件内容语言、跳过仅指路存根并优先简体候选，再兜底根目录候选文件。
  - 返回结构兼容旧字段（`excerpt/path/sha256/bytes/html_allowed` 等），新增 `markdown/source_language/source_path/branch/native_chinese/languages/display/translation/retryable`。
- 图片代理（公开只读）：`GET /v1/image?url=<URL编码后的HTTPS图片地址>` 仅允许 GitHub 图片域名（`raw.githubusercontent.com`、`github.com`、`*githubusercontent.com`、`*githubassets.com`、`github-production-user-asset-*.s3.amazonaws.com` 等），拒绝 HTTP/认证信息/非白名单域名；重定向逐跳校验，仅返回 `image/*` 且体积 ≤15MB，超时 15s；响应 `Cache-Control: public, max-age=86400`，不记录图片内容。
- **精选月刊（公开只读，缓存 `public, max-age=300` + ETag）**：
  - `GET /v1/featured/meta`：来源归因说明、三类来源统计（来源记录/条目/已补全/待补全/最新期号或时间）、各 provider 同步状态与最近成功时间。
  - `GET /v1/featured/collections?source=all|monthly|weekly_hot|explainer&limit=&cursor=`：来源记录列表（月刊按期号倒序，文章按发布时间倒序），含条目数与已补全/待补全计数。
  - `GET /v1/featured/feed?source=all|monthly|weekly_hot|explainer&collection=<id>&cursor=&limit=&items_limit=`：按来源记录分组的项目卡片（复用 FeedCard 与 GitHub 元数据，附 `source` 与 `sources` 多重收录）；未水合的来源记录仍返回并给出 `pending_count`，`collection` 不存在返回 404。
  - `GET /v1/repos/{owner}/{repo}` 新增 `featured_sources` 字段；`GET /v1/config` 返回 `features.featured_channel=true`。
- 内部接口（需 `Authorization: Bearer $ENGINE_SECRET`，未配置 `ENGINE_SECRET` 时全部 403）：`POST /internal/tasks/claim|complete|enqueue`、`POST /internal/content/review`（approve/reject/takedown）、`GET /internal/content/queue`、`GET /internal/tasks`、`GET /internal/metrics/daily`、`GET /internal/repos`、`GET /internal/featured/status`、`POST /internal/featured/hydration`（暂停/恢复精选水合）、`POST /internal/featured/hydration/schedule`（手动批量入队，受 `daily_budget`/`enqueue_limit` 控制）、`POST /internal/featured/hydration/run`（仅认领 `FEATURED_HYDRATE` 的 1–10 个任务并返回逐项结果）。旧 AI 管理/测试接口（`/internal/ai/*`）、用户密钥接口（`/v1/me/ai-key`）与翻译任务接口（`/v1/ai/jobs/*`）已移除并返回 404。

## 8. 备份、监控与运维

- 任务日志：`collection_tasks`（attempts、last_error、started_at/finished_at/duration_ms、result_json）；内容来源：`project_contents.extraction_meta_json`。旧 AI 审计表（`ai_usage_daily`、`ai_call_logs` 等）仅保留历史记录；`0009_byok_extraction.sql` 已删除遗留 `user_ai_keys` 表，并提供 `extraction_meta_json` 字段。
- 每日指标：`GET /internal/metrics/daily?day=YYYY-MM-DD` 或 `node apps/cli/src/main.ts metrics`，包含新增仓库、今日发布、信息流池、草稿队列、任务状态、AI 用量、GitHub 配额。
- Engine Cron（UTC）：`*/2 * * * *` 处理队列（`TASKS_PER_TICK` 默认 1）；`0 */6 * * *` 确保种子 + 入队到期发现源并处理；`0 3 * * *` 清理 + 指标日志 + 到期精选同步与精选水合任务入队（`FEATURED_*` 配置）；`30 4 * * 1` 周清理。`runCleanup` 清理过期 lease/旧任务/90 天前快照/过期会话等并保留近期数据。
- 本地备份：`node apps/cli/src/main.ts backup --out <file.sqlite>`（SQLite `VACUUM INTO`），`verify-restore <file>` 复制到临时目录检查 `PRAGMA integrity_check`、`foreign_key_check`、已应用迁移与核心表计数（实测通过）。
- 生产 D1 备份（**待验证**，需 Cloudflare 凭据）：`npm run d1:export`（`wrangler d1 export gitnote-db --remote ... --output=.backups/d1-export.sql`，需先创建 `.backups` 目录）；建议由本机 cron / CI 每日执行并保存。恢复前应先校验导出 SQL 与目标环境迁移版本。

## 9. 安全与合规要点

- 后端仅保留 GitHub Token、`ENGINE_SECRET` 等服务端凭据，不持有任何官方 AI Key；`/v1/image` 仅代理白名单 GitHub 图片域名并校验重定向/类型/大小，避免任意 URL 代理与 SSRF；API Worker 使用只读 `GITHUB_TOKEN` 做实时搜索兜底、读取 Release 与中转 APK。Android 客户端不内置任何服务端密钥；用户自行配置的 AI API Key 只加密保存在本机（Android Keystore AES-GCM），不进入 D1/KV/公开配置/URL/日志，删除配置时同步清除。
- App 更新接口仅代理最新 Release 中清单声明的 APK 资产 URL，不接受客户端传入的下载地址；下载返回固定 APK Content-Type，客户端安装前还会校验 SHA-256、包名、版本号与签名证书并调起系统安装器，不静默安装。
- README、仓库描述、Release 等外部内容视为不可信数据：规则引擎只做结构与文本清洗，不执行其中指令；客户端 README 翻译仅把原文作为用户消息发送到用户自配端点，要求保留 Markdown 占位符并在还原时校验占位符完整；出站链接仅允许 `http/https`；SVG 封面与 API 文本均转义输出，客户端 Markdown 渲染丢弃脚本/危险协议。
- 仓库数据来源遵循 GitHub 公开信息；图片默认外链原站并记录许可证快照/归因；版权投诉可 `review takedown` 下架并同步移除信息流与搜索。GitHub Trending 页面抓取条款风险见 `research/RISK_ASSESSMENT.md`（待确认）。
- 精选月刊接入 HelloGitHub 仅索引 GitHub 仓库与原文链接，不转载其中文编辑简介、文章正文或图片；`HelloGitHub-Team/Article` 仓库无许可证声明，仅使用标题/日期/链接等事实元数据。`robots.txt` 与 ToS 仍应以 HelloGitHub 官方最新说明为准（正式大范围公开前建议确认）。

## 10. AI 架构（规则提取 + 客户端 BYOK，无官方 AI 服务）

2026-12-29 起 GitNote 不再提供官方内置 AI 服务、官方 API Key、默认模型地址或共享额度：

- **后端**：`packages/engine-core/src/project-extract.ts` 为确定性规则引擎，从 GitHub Description、原生中文 README 的说明/特性章节提取项目简介、核心亮点、主要功能与分类，输出 `generation_mode='rules'`、`model_id='rules-v1'`，仅在 `project_contents.extraction_meta_json` 保存来源路径/章节/语言/警告，方便排查。不调用任何大模型，不编造资料不足的模块。
- **README 接口**：`GET /v1/repos/{owner}/{repo}/readme` 只返回 GitHub 原文与原生中文发现结果；无原生中文时返回 `display.source='original'`、`translation.status='client_ai'`、`fallback_reason='client_ai_required'`，不会在服务端调用 AI 或返回伪造译文。
- **已移除**：`SILICONFLOW_API_KEY`、`AI_KEY_ENCRYPTION_SECRET`、Workers AI binding 等官方 AI 配置；`/v1/me/ai-key`、`/v1/ai/jobs/*`、`/internal/ai/*` 路由；服务端用户密钥表（`0009_byok_extraction.sql` 中删除遗留 `user_ai_keys` 表）；旧 AI Provider/Translator 源码与验证脚本。
- **客户端 BYOK**：Android 端在「我的 → AI 设置」中由用户自行配置 OpenAI 兼容 API（Base URL、API Key、模型、协议与温度/最大输出/超时等参数），支持多配置新增/编辑/删除/切换。API Key 仅以 Android Keystore AES-GCM 加密保存在本机，不写入 D1/KV/公开配置/URL/日志，删除配置同步清除密钥；直连用户配置的端点，统一 `AiClient` 负责 URL 规范化、真实连接测试、错误分类（密钥错误/模型不存在/额度不足/HTTP 429/网络/超时/接口不兼容）、有限重试、并发限制与超时。
- **缓存与去重**：客户端 README 翻译缓存键包含仓库、原文 SHA-256、路径、目标语言、任务类型、配置 ID、协议、模型、端点与参数，不含 API Key；与本地配置/私有结果隔离。主动重新翻译绕过缓存；不提供官方 token/费用估算账单。
- **测试脚本**：真实仓库提取评估脚本为 `scripts/eval-extraction.ts`（本地缓存 `.tmp/eval-cache`，结果写入 `../docs/extraction-eval/`）。

## 11. 测试覆盖

当前（2026-12-30 0.5.1 修复后）`npm run typecheck` 通过，`npm test` 共 89 个测试全部通过：

- `tests/pipeline.test.ts`：规则流水线端到端 `approveContent`/feed/search 缓存、原生中文优先与亮点/功能分离、Releases、图片与封面、Trending、手动导入、重试/lease、GitHub 配额、下架、种子配置、发现任务。
- `tests/readme.test.ts`：README 语言与原生中文发现（含嵌套路径/链接/本地化目录/存根跳过/简体优先）、无原生中文返回 `client_ai` 且不调用 AI、旧 `/v1/me/ai-key` 与 `/v1/ai/jobs/*`、`/internal/ai/*` 路由返回 404 且无 `user_ai_keys` 表、懒回填。
- `tests/api.test.ts`：认证/偏好/信息流/详情/搜索/GitHub 实时兜底/收藏/关注/行为事件/内部接口/错误包络。
- `tests/engine.test.ts`、`tests/discovery-upgrade.test.ts`、`tests/recommendation.test.ts`、`tests/home.test.ts`、`tests/app-update.test.ts`、`tests/cli.test.ts`、`tests/db.test.ts` 等：评分与规则、发现/推荐/首页、更新下载、CLI、迁移与数据库。
- `tests/featured.test.ts`：HelloGitHub 月刊 HTML 解析与破损页面拒绝、仓库链接提取与文章分类、ETag/304 与文章去重、历史导入与多来源去重、精选仓库水合（含 Release/贡献者/外链图片）与详情/首页/搜索隔离、>100 个仓库 id 的分页来源查询、增量与解析失败退避恢复、仓库改名/删除处理、每日预算、水合暂停/恢复与过期任务按日重试、水合统计（成功/失败/跳过/待处理）、内部批量同步/调度接口、Engine Cron 与手动触发。
- Android：`app/src/test/java/com/gitnote/app/core/ai/AiCoreTest.kt` 覆盖 URL 规范化、错误分类与脱敏、缓存键隔离、Markdown 占位符保护/缺失拒绝/分块 partial。
