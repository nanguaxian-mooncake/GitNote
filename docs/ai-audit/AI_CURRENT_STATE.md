# AI 当前状态审计（As-Is）

> **归档提示（2026-12-29）**：本文记录的是早期官方 AI 方案/审计，已被 2026-12-29 的“规则提取 + 客户端 BYOK”架构替代：GitNote 不再提供官方 AI 服务、官方 Key、默认模型地址或共享额度；后端内容由 `rules-v1` 规则提取，README AI 翻译由用户在 Android「我的 → AI 设置」配置自己的 OpenAI 兼容 API 并仅保存在本机。当前实现见 `backend/README.md` 第 10 节与 `docs/extraction-eval/real-repos-eval.md`。

> 审计日期：2026-12-29  
> 审计方式：逐文件追踪真实调用链 + 生产只读检查（`/internal/ai/status`、D1 只读统计、当前 deployed Worker 配置）。  
> 说明：本文件只描述现状，不包含目标方案；问题分析与优先级见 [AI_ISSUES.md](./AI_ISSUES.md)。

## 1. 总览

GitNote 当前 AI 能力集中在后端 TypeScript monorepo 与 Android 客户端的 README 阅读器/个人设置页。没有独立的 AI Gateway 服务，AI 调用分散在三个位置：

1. **README 中文翻译**：API Worker 同步请求 → `readme-service` → `SiliconFlowProvider`（带 `AiGuard`）→ D1 缓存与日志。
2. **项目内容生成（简介/摘要/亮点/功能/标签等四模块）**：Engine Worker 定时任务 `AI_GENERATE` → `pipeline.handleAiGenerate` → `deps.providers`（auto 模式下是 Cloudflare Workers AI `@cf/qwen/qwen3.8-27b`）→ D1 模板/指纹缓存；**绕过 AiGuard**。
3. **用户自有 SiliconFlow Key 翻译 & 管理**：个人页配置 Key，服务端验证 `/models` 后加密保存；仅当 README 请求携带登录态且目标语言为 zh 时替换 translator。**Android README 请求未携带鉴权，该路径当前不会在 App 内生效。**

推荐/发现、语言识别、搜索、质量分等不直接调用 AI Provider（质量分已移除 AI 评分字段，见 `pipeline.ts` `finishWithContent` 排除 `aiValueScore` / `aiPresentationScore`）。

## 2. AI 功能清单与真实调用链

### 2.1 功能矩阵

| 功能 | 用户入口/前端位置 | 后端 API/入口 | 实际 Provider / 模型 | 当前触发方式 | 缓存 | 幂等/去重 | 超时/重试 | 频率限制 | 生产状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| README 中文翻译 | 详情页 README 标签；`ReadmeViewModel.init` 默认 `loadReadme("auto", force=true)`；`selectLanguage` force=true；重试按钮 `retry=true` | `GET /v1/repos/{owner}/{repo}/readme?lang=...&retry=...`（`http-app.ts:615-647`）→ `getRepoReadme` → `getOrTranslateReadme`（`readme-service.ts:197-360`） | 服务端：`aiProviders.translators[0]` = SiliconFlow `tencent/Hunyuan-MT-7B`（免费）；配置里还有 Cloudflare Workers AI 但不会被使用。用户 Key：同样模型，使用 `UserKeyAiGuard` | 打开详情/切换语言/重试；同步返回 | D1 `readme_translations` 按 `cache_key`（含 `model_id`）；失败缓存冷却 5 分钟 | 进程内 `inflight` Map；D1 `ai_task_locks` TTL 120s；抢锁失败轮询 5×100ms 后返回 `translation_in_progress` | 单请求超时 45s（prod `SILICONFLOW_TIMEOUT_MS=45000`）；`maxRetries=1` 仅 network/5xx；429 不重试 | 全局 `readme_translation_usage` 每日 60 次（`README_TRANSLATE_DAILY_LIMIT`），AiGuard 另有 feature 120 次/150k tokens、单并发 2、用户 60 次/60k/1；均在后端 | 近期 429 频繁，详情页时有 429 失败/兜底原文 |
| 项目内容生成（简介/摘要/亮点/功能/标签/技术栈等） | 详情页四模块与列表卡片读取 `project_contents`；无同步 AI 调用 | Engine 定时任务：Cron `*/2 * * * *`、`0 */6 * * *` 等 → `collection_tasks` 中 `AI_GENERATE` → `pipeline.ts:793-1013` | auto：Workers AI `@cf/qwen/qwen3.8-27b`（binding `AI`）；仅显式 `AI_PROVIDER=deepseek` + `DEEPSEEK_API_KEY` + `AI_ALLOW_PAID_MODELS=1` 才会加入 DeepSeek；无 SiliconFlow 内容模型。兜底 `TemplateProvider` (`template-v1`) | 仓库导入/刷新/定时调度入队，每 repo+readme+latest_Tag+UTC日 一条幂等键（`pipeline.ts:503-512`） | `project_contents` 按 `(repo_id, source_fingerprint)` 唯一；指纹含 repo 基础字段、readme_sha256、latest_release_tag、modelId、promptVersion、schemaVersion | `collection_tasks` 幂等键 + 原子 claim；重试最多 5 次（[60s,5m,30m,2h,6h]）但 AI 内部失败被吞掉转模板，不走重试 | Workers AI binding 路径无 AbortController/超时；REST 路径 30s；DeepSeek 30s、无 guard、无重试循环 | pipeline 每日请求上限 prod 60（`AI_DAILY_MAX_REQUESTS=60`）；DeepSeek 有 `aiDailyBudgetMicros=500000`（仅 DeepSeek）；无 token/并发硬限 | 大量 `template_fallback:daily_request_cap` / `upstream`；AI 生成 approved 极少 |
| 内容摘要 / 标签提取 / 技术栈 / 使用场景 | 非独立入口，属于内容生成输出字段 | 同上 `AI_GENERATE` | 同上 | 同上 | 同上 | 同上 | 同上 | 同上 | 无独立 AI 调用 |
| 智能推荐 / 首页 Feed | 首页 Feed（需登录） | `/v1/feed/home` 等；`recommendation.ts` / discovery | **无 AI**，`rules_v2` 规则 + D1 行为/GitHub 元数据 | 每次请求读 D1 计算 | 推荐/发现相关表 | — | — | — | 正常运行，与 AI 额度解耦 |
| 相似项目 / 语义检索 | 详情页相似项目 | `/v1/repos/{owner}/{repo}/similar`；仅当 `similarityEnabled` | SiliconFlow `BAAI/bge-m3` / `BAAI/bge-reranker-v2-m3`（`semanticOptions`） | 请求时；生产 `AI_SIMILARITY_ENABLED=0`，不启用 | `repo_embeddings` 按 repo/model/source_kind/source_sha256 | 由数据库唯一键 | `SiliconFlowProvider` 带 AiGuard、45s、maxRetries 1 | AiGuard embedding 200 次/100k/日；rerank 100 次/100k/日 | 生产关闭，内部接口存在 |
| 用户自有 API Key 管理 | 我的/个人页 AI Key 弹窗（`ProfileScreen.kt` / `ProfileViewModel.kt`） | `GET/PUT/DELETE /v1/me/ai-key`（`http-app.ts:686-713`）；`saveUserApiKey` 调 `probe()` | SiliconFlow，模型按白名单 `tencent/Hunyuan-MT-7B` | 用户保存 Key 时验证 | `user_ai_keys` 加密存储 | `user_id` 主键 | probe maxRetries 0，timeout ≤15s | 接口仅 `requireAuth`，无频率限制；`UserKeyAiGuard` 用户每日 60 次/60k/1 并发 | 生产活跃用户 Key 数 0；因 App README 未带鉴权，配置后也不会被使用 |
| AI 状态/探活/运维 | 运维调用 | `/internal/ai/status`、`/internal/ai/metrics`、`/internal/ai/probe`、`/internal/ai/embed|rerank|embeddings/backfill`；CLI `ai-check` | SiliconFlow probe `/models` | 人工/脚本 | 无 | 无 | probe timeout | 仅 `ENGINE_SECRET` Bearer 保护 | 可访问，内部接口不受 AiGuard |

### 2.2 README 翻译完整调用链

1. **Android**：
   - `ReadmeViewModel` 初始化 `loadReadme("auto", force = true)`，切换语言 `force = true`，错误重试 `retry = true`（`android/app/src/main/java/com/gitnote/app/feature/detail/ReadmeViewModel.kt:31-42`）。
   - `GitNoteRepository.fetchReadme`（`GitNoteRepository.kt:204`）→ `ApiClient.readme`（`ApiClient.kt:311-322`），请求 `GET /v1/repos/$owner/$name/readme`，固定 `authenticated = false`。
   - OkHttp 超时：connect 10s / read 20s / write 15s；无共享响应缓存；无本地 README 缓存。
   - `ReadmeScreen.kt` 根据响应 `source` 显示徽章：`native_zh`、`ai_translation`、`original_fallback`、`fallback_excerpt`、`empty`；错误文案 `readmeErrorReasonLabel` 中 `ai_quota` 硬编码为 “Cloudflare Workers AI”。页面没有 queued/异步任务状态。
2. **API Worker（`backend/packages/adapters/src/http-app.ts`）**：
   - 路由 `GET /v1/repos/{owner}/{repo}/readme` 在 `http-app.ts:615-647`；`auth = await optionalAuth(request, now)`，无登录态即 null。
   - 若 `auth && !translateDisabled && lang startsWith zh`，尝试 `createUserKeyTranslator` 替换 `requestTranslator` 与 `requestTranslationModelId`（`http-app.ts:619-634`）。
   - 服务端初始 translator 取 `aiProviders.translators[0]`（`http-app.ts:145-149`），**只取第一个**。
   - 传入 `getRepoReadme`：`translator`、`translationModelId`、`translateDisabled`、`dailyLimit`（prod `README_TRANSLATE_DAILY_LIMIT=60`）、`maxChars`（1800）、`maxChunks`（8）。
   - 响应缓存头：降级结果 `private, no-store`；非降级 `public, max-age=120`；`cachedJson` 只处理 ETag/304，不写 Cloudflare Cache API。
3. **翻译服务（`backend/packages/adapters/src/readme-service.ts`）**：
   - `getOrTranslateReadme`（197 行起）：计算 `cache_key`（`readmeTranslationCacheKey` 93 行：SHA-256 of `{cache_version, strategy_version, repo_id, source_path, branch, target_language, source_language, source_sha256, model_id}`；常量 `readme-zh-cache-v2` / `readme-zh-v1`）。
   - 先查 D1 `readme_translations`：`ready` 直接返回并 `recordAiCacheHit`；失败在 5 分钟冷却内且 `retry=false` 直接返回失败行；`disabled` 返回 disabled。
   - 无 translator 返回 `unavailable`（不写失败缓存、不抢锁）。
   - 进程内 `inflight` Map（82 行）按 cacheKey 复用 Promise；再通过 `acquireAiTaskLock` 抢 D1 锁（TTL 120,000ms）。抢锁失败轮询 5 次×100ms，仍未 ready 则记录 `blocked translation_in_progress` 并返回 `unavailable`，不等待后台完成。
   - 抢锁成功后：`consumeTranslationBudget` 对 `readme_translation_usage` 当日计数 +1（**每次尝试整篇翻译就扣，包括失败、包括用户自有 Key 请求**；默认/生产限 60）。随后 `translateMarkdownChunks` 逐块调用 `translator.translate!()`。
   - 成功写 `status='ready'`（provider/model_id 记录最后一次响应值）；异常 `errorCodeFrom` 映射错误码，写 `status='failed'`、`markdown=null`、`chunks=0`，5 分钟冷却。finally 释放锁。
   - `hydrateRepositoryReadme`（366 行起）在仓库 README 字段为空时懒抓 GitHub README，不调 AI。
4. **分块翻译（`backend/packages/engine-core/src/readme-translate.ts`）**：
   - `prepareMarkdownTranslation` 保护代码块/行内代码/链接等，替换占位符 `⟦B12⟧` 等，再按 ≤1800 字符切块（最大 8 块）。
   - `translateMarkdownChunks`（143 行起）顺序逐块调用；`translateStrict`（169 行）若占位符缺失会再调用一次 Provider（最多 1 次重译）；长块还会拆小重译（≥700 字符逻辑）。
   - **任一块失败整篇抛错**，前面已翻译块全部丢弃；无分块持久化/断点续传；块间无延迟/退避。
   - 超过 `maxChunks` 时返回 `partial=true`。
5. **AiGuard / SQL**：
   - `AiGuard.begin`（`ai-guard.ts:153`）：检查主开关、feature 开关、模型白名单、`ai_feature_usage_daily` 全局/feature 请求与 token 上限、`ai_circuit_state` 是否 open、进程内 `inflight >= maxConcurrency`；通过后条件 SQL 增加 requests。`finish`：记录 tokens/failures/rate_limited/timeouts、写 `ai_call_logs`、成功清零 circuit，失败递增 `consecutive_failures`，达到阈值（3）写入 `open_until = now + cooldown(60s)`。
   - 熔断键 `(provider, model_id)`；`open_until` 过期后不会主动探测，下一次真实请求充当探测；没有单飞探测锁。
6. **SiliconFlow Provider（`backend/packages/adapters/src/siliconflow.ts`）**：
   - `mapHttpError`：401/403→`auth`（不可重试）；402→`balance`（不可重试）；429→`rate_limit`（可重试但**不重试**）；408→`timeout`；≥500→`upstream`；其他→`upstream` 不可重试。
   - `requestWithGuard`（235 行起）：for attempt 0..maxRetries，`guard.begin`；`fetchAttempt` 用 AbortController 限制 `timeoutMs`；仅 `network` 且还有次数时重试，仅 `5xx upstream` 且还有次数时重试；**429 立即 throw**。每次尝试都 `finish` 一次（重试会重复计 requests）。
   - 错误消息仅在 `error.message.includes(this.apiKey)` 时字符串替换 `[REDACTED]`。
   - `translate` max_tokens = min(4096, max(512, ceil(len*1.6)))；`probe` 是 GET `/models`，`maxRetries` 受构造参数控制；`user-ai-keys` 保存 Key 时 `probe` 直接构造 Provider，不经过 AiGuard。
7. **Workers AI / DeepSeek Provider（`backend/packages/adapters/src/ai.ts`）**：
   - `DeepSeekProvider`（157 行起）：`/chat/completions`，`response_format=json_object`，timeout 30s，temperature 0.3，maxTokens 1200；402/401/403/429/5xx/400 映射；**不接受 guard，无重试循环，无成本 guard**；硬编码 USD 价格 `deepSeekPricing`。
   - `WorkersAiProvider`（344 行起）：binding 存在时直接 `aiBinding.run`，**无 AbortController/超时、无 guard**，异常一律包装成 `upstream` retryable（只靠 readme-service 事后检查 message 是否含 `daily free allocation`/`neurons`/`4006` 识别额度耗尽）；REST 路径有 30s 超时与 401/403/429 映射。
   - `TemplateProvider`（485 行）：本地确定性模板，不调用 AI。
8. **Provider 装配（`ai-providers.ts:45-145`）**：
   - `mode = AI_PROVIDER ?? 'auto'`；auto 同时启用 `siliconflowMode` 与 `workersMode`；DeepSeek 仅在 `deepseekMode` 且 key 且 `policy.allowPaidModels`。
   - Workers AI binding/ REST 配置存在时：若 `features.content_generate` push 到 `primary`；若 `features.readme_translate` push 到 `translators`。
   - SiliconFlow：translate model 白名单校验通过且 key 存在时 `translators.unshift(translator)`，最终数组顺序为 `[siliconflow, cloudflare_workers_ai]`；embedding/rerank 各自单独 push。
   - 生产 `AI_PROVIDER=auto`，因此 API Worker 的 `providers.translators = [siliconflow, cloudflare_workers_ai]`，Engine Worker 的 `providers.primary = [cloudflare_workers_ai qwen3.8-27b]`，但 README 只用 `[0]`。

### 2.3 内容生成完整调用链

1. **调度**：`backend/apps/engine-worker/src/index.ts` Cron：`*/2 * * * *` tick 确保种子、按 `DISCOVERY_SOURCES_PER_TICK=1` / `DISCOVERY_TOPICS_PER_TICK=1` 入队发现、执行 `runEngineQueue(db, deps, TASKS_PER_TICK=4)`；`0 */6 * * *` 刷新/评估/发现（各 2）/队列；`0 3 * * *` 日维护；`30 4 * * 1` 周期维护。`/run`、`/tick` 需 `ENGINE_SECRET` Bearer。
2. **任务**：`FETCH_REPO` 成功后如果 eligibility != reject，`enqueueTask` `AI_GENERATE`，幂等键 `ai:${repoId}:${readmeSha前16}:${latestTag}:${dayKeyUtc(now)}`（`pipeline.ts:503-512`），即同仓库同 README/Release 每天最多一条。
3. **生成（`pipeline.ts:793-1013`）**：
   - 读取 repo、最近 3 个 release（tag/name/body_excerpt）、图片（最多8）、category、topics；`readmeForAi` 取 `repo.readme_markdown || repo.readme_excerpt`。
   - **先调用 `deps.github.listRootContents(...)`** 取根目录文件摘要（失败置空），再构造 `buildAiContentInput`。
   - 计算指纹 `buildContentFingerprint({ repoFields(full_name, description, language, topics, license_spdx, default_branch, homepage), readmeSha256, latestReleaseTag, modelId, promptVersion:'v2', schemaVersion:'v2' })`。**不含 filesSummary、release body、images、stars/forks/pushed_at**。
   - `dayUsage = getAiUsageDay`（来自 `ai_feature_usage_daily` 载荷？实现读取 AI 使用日统计）；循环 `for provider of deps.providers`：
     - `dayUsage.requests >= aiDailyMaxRequests(60)` → push `daily_request_cap` 并 break；
     - DeepSeek 且 `cost_micros >= aiDailyBudgetMicros(500000)` → skip；
     - 指纹命中已有 content 直接返回 cached；
     - `provider.generate(aiInput)`：
       - 抛错 → failNotes 记录 `provider:code`，`recordAiUsage(failed)`，任务 upsert failed，`dayUsage.requests+1 failures+1`，continue 下一个 provider；
       - 校验失败 → `recordAiUsage`，失败记录，continue；
       - 成功 → `finishWithContent`：重算确定性质量分（排除 AI 分），校验 `confidence >= autoApproveMinConfidence(0.25)` 与 eligibility 决定 approved/draft，写入 `project_contents`、topics（`source='ai'` 或 `template`），upsert content task succeeded，返回。
   - 循环结束（全部失败或无 provider）：走确定性模板 `buildTemplateContent`，校验后 `finishWithContent`，`note = template_fallback:${failNotes}` 或 `template_no_provider`，`model_id='template-v1'`，返回 `fallback:true`。生产模板 confidence=0.3 ≥ 0.25，因此通常自动 approved。**`runOneTask` 看到成功，不会触发 collection_tasks 重试**。
   - 失败原因被截断到 120 字符写入 `content_generation_tasks.error_code`；生产可见 `template_fallback:daily_request_cap`、`upstream/@cf/qwen/qwen3.8-27b`、`template_fallback:cloudflare_workers_ai:upstream`、`template_no_provider`、`fingerprint_cache_hit/template-v1`、`invalid_response/qwen3.8` 等。
4. **AiGuard 缺失**：`WorkersAiProvider` 与 `DeepSeekProvider` 构造不接收 guard；`pipeline` 也不创建 guard；`recordAiUsage` 仅写 `ai_feature_usage_daily` 中的 provider/model/requests/tokens 统计（实现位于 storage，详见），**不写 `ai_call_logs`、不参与 circuit、不受 `AI_MAX_CONCURRENCY` 约束**。只有 SiliconFlow 在 API 侧受 guard 约束。
5. **DeepSeek 付费路径细节**：`AI_ALLOW_PAID_MODELS=1` 且 `AI_PROVIDER=deepseek` 且 `DEEPSEEK_API_KEY` 存在时，`primary` 加入 DeepSeek；`pipeline` 在调用前检查 `dayUsage.cost_micros < 500000`（单位 micros USD? `deepSeekPricing` 返回的 per M 微美元换算，代码见 `ai.ts:120-155`），该预算只对 deepseek 且基于 `getAiUsageDay` 聚合；没有独立全局付费总开关/Provider 级 kill switch（目前仅环境变量 `AI_ALLOW_PAID_MODELS` 与部署配置）。

### 2.4 用户自有 AI Key 调用链

- 前端：`ProfileScreen.kt` 输入框 `MochiTextField(secure=true, maxLength=256)`，仅内存保存；保存调用 `ProfileViewModel` → `GitNoteRepository.saveAiKey` → `ApiClient.putAiKey`（默认 authenticated=true）→ `PUT /v1/me/ai-key`。状态展示来自 `GET /v1/me/ai-key`。
- 后端 `saveUserApiKey`（`user-ai-keys.ts:129` 起）：
  - `validateUserApiKeyFormat`：长度 20–256、无空白/控制字符；
  - 要求 `AI_KEY_ENCRYPTION_SECRET` 可用、模型白名单通过；
  - 构造 `SiliconFlowProvider`（用户 Key），`probe()` GET `/models`，`maxRetries:0`，timeout ≤15s；**不经过 AiGuard/日志**；
  - 401/403/402 → 400 `INVALID_API_KEY`；429 → 503 `UPSTREAM_BUSY`；成功加密保存 `user_ai_keys`（AES-256-GCM，12 字节随机 IV，字符串 `v1:base64(iv):base64(ciphertext)`，无 AAD；key 由 SHA-256(`gitnote-user-ai-key-v1:${secret}`) 派生；`key_hint` 后四位）。
- 翻译使用：`createUserKeyTranslator`（`user-ai-keys.ts:397` 起）仅在 `auth` 存在、`translateEnabled`、`readme_translate` 开启、用户 Key `active` 且加密 secret 就绪时返回带 `UserKeyAiGuard` 的 `SiliconFlowProvider`。
  - `UserKeyAiGuard`（`user-ai-keys.ts:255` 起）：内存 inflight；D1 `user_ai_usage_daily`（requests/tokens 上限 60/60000）；失败 auth/balance 会把用户 Key 标 `invalid`；写 `ai_call_logs`（`task_type=user_key_${taskType}`、cost 0）；**不经过全局 readme 配额/circuit**，但 `readme-service` 仍调用 `consumeTranslationBudget`，会消耗系统 `readme_translation_usage` 每日 60 次额度。
- **死路径证据**：`ApiClient.readme` 第 320 行 `authenticated = false`，Android 请求不带 `Authorization`；`http-app.ts:619` `auth = optionalAuth(...)` 为 null，因此不会执行 `createUserKeyTranslator`。个人页显示“已配置”但翻译实际仍走服务端 Key。

### 2.5 标签/推荐/摘要等关联能力

- **标签提取**：`project_contents.topics` 与 `repository_topics` 由内容生成输出写入（AI 或模板）。`topics_json` 可能来自 GitHub 仓库 topics；详情页/推荐读取 D1。没有独立“提取标签”AI 任务。
- **智能推荐**：`recommendation.ts` / `discovery/*` 基于 `rules_v2`、仓库元数据、质量分、用户行为/标签权重等，无 AI 调用；首页刷新不会触发 AI。
- **项目摘要/简介**：全部是 `project_contents` 的 4 模块字段（title/tagline/summary/reason/highlights/features/...），由内容生成任务离线产出；详情页不实时调 AI。
- **相似项目**：`similarity-service.ts` 通过 embedding/rerank 调用 SiliconFlow（AiGuard，embedding 缓存 `repo_embeddings`）。生产 `AI_SIMILARITY_ENABLED=0`、`AI_FEATURE_EMBEDDING_ENABLED=0`、`AI_FEATURE_RERANK_ENABLED=0`，默认不触发；`/internal/ai/embed|rerank|embeddings/backfill` 仍存在。
- **GitHub 读取/缓存**：GitHub 客户端带 ETag 缓存 (`github_etag_cache`) 与日用量 (`github_api_usage_daily`)、搜索缓存 (`github_search_cache`/`github_search_items`)；但 `handleAiGenerate` 在指纹缓存命中之前仍无条件调用 `listRootContents`，会消耗 GitHub 请求并可能重复访问。

## 3. 基础设施与配置盘点

### 3.1 Cloudflare 资源与绑定

| 资源 | 现状 | 证据 |
| --- | --- | --- |
| API Worker `gitnote-api` | service binding `API -> gitnote-api`（Pages `gitnote-api-edge`）；D1 `gitnote-db`；Workers AI binding `AI`；无 KV/R2/Queues/DO | `backend/apps/api-worker/wrangler.jsonc`、`apps/api-edge/wrangler.jsonc` |
| Engine Worker `gitnote-engine` | 同样绑定 D1 `gitnote-db` 与 `AI`；Cron：`*/2 * * * *`、`0 3 * * *`、`0 */6 * * *`、`30 4 * * 1`；无 Queues/DO | `backend/apps/engine-worker/wrangler.jsonc`、`engine-worker/src/index.ts:56,66,98` |
| Pages Function `gitnote-api-edge` | 仅 service binding 到 `gitnote-api`，无独立 vars/secrets | `backend/apps/api-edge/wrangler.jsonc` |
| D1 `gitnote-db` | `database_id 46f0ef78-0c7f-4cd0-a774-23ca2c4623ad`，迁移 0001–0007 已应用 | wrangler 配置；远程迁移检查无 pending |
| AI 相关表 | `readme_translations`、`readme_translation_usage`、`ai_call_logs`、`ai_feature_usage_daily`、`ai_circuit_state`、`ai_task_locks`、`repo_embeddings`、`user_ai_keys`、`user_ai_usage_daily`、`project_contents`、`content_generation_tasks`、`collection_tasks` | `backend/migrations/0004_readme_content.sql`、`0005_ai_service.sql`、`0006_user_ai_keys.sql`、`0007_discovery_recommendation.sql` |
| 清理 | `runCleanup` 清理任务、快照、内容任务(180d)、失败翻译(14d)、usage(35d)、发现/曝光/GitHub 缓存等；**未清理** `ai_call_logs`、`ai_feature_usage_daily`、`user_ai_usage_daily`、过期 `ai_task_locks`、旧 ready `readme_translations`、`repo_embeddings` | `backend/packages/adapters/src/storage.ts:1948-1972` |

### 3.2 主要环境变量（生产生效，敏感值未在此列出）

- API Worker：`AI_PROVIDER=auto`、`AI_ENABLED=1`、`AI_ALLOW_PAID_MODELS=0`、`WORKERS_AI_MODEL=@cf/qwen/qwen3.8-27b`、`SILICONFLOW_TRANSLATE_MODEL=tencent/Hunyuan-MT-7B`、`SILICONFLOW_EMBED_MODEL=BAAI/bge-m3`、`SILICONFLOW_RERANK_MODEL=BAAI/bge-reranker-v2-m3`、`SILICONFLOW_TIMEOUT_MS=45000`、`SILICONFLOW_MAX_RETRIES=1`、`AI_DAILY_MAX_REQUESTS=200`、`AI_DAILY_MAX_TOKENS=300000`、`AI_FEATURE_READM...`（readme 120 次/150k token，content 60，embedding 200/100k，rerank 100/100k）、`AI_MAX_CONCURRENCY=2`、`AI_MAX_INPUT_CHARS=8000`、circuit 3 次/60s、用户 60 次/60k/1、`AI_FEATURE_EMBEDDING_ENABLED=0`、`AI_FEATURE_RERANK_ENABLED=0`、`AI_SIMILARITY_ENABLED=0`、`README_TRANSLATE_DAILY_LIMIT=60`、`README_TRANSLATE_MAX_CHARS=1800`、`README_TRANSLATE_MAX_CHUNKS=8`、应用更新 repo/cache 300。
- Engine Worker：`APP_ENV=production`、`TASKS_PER_TICK=4`、`DISCOVERY_SOURCES_PER_TICK=1`、`DISCOVERY_TOPICS_PER_TICK=1`、`MAX_IMAGES_PER_REPO=3`、`WORKERS_AI_MODEL=@cf/qwen/qwen3.8-27b`、`AUTO_APPROVE_MIN_CONFIDENCE=0.25`、`AI_PROVIDER=auto`、`AI_ENABLED=1`、`AI_ALLOW_PAID_MODELS=0`、`AI_CONTENT_ENABLED=1`、`AI_DAILY_MAX_REQUESTS=60`、`AI_DAILY_MAX_TOKENS=300000`、`SILICONFLOW_TIMEOUT_MS=45000`、`SILICONFLOW_MAX_RETRIES=1`、`AI_MAX_CONCURRENCY=2`、circuit 3/60。
- secrets（本地 `.dev.vars` 存在且被忽略；生产通过 `wrangler secret`）：`GITHUB_TOKEN`、`ENGINE_SECRET`、`SILICONFLOW_API_KEY`、`AI_KEY_ENCRYPTION_SECRET`（未打印值）。DeepSeek Key 当前未配置。
- `backend/packages/adapters/src/ai-policy.ts` 默认值与生产有差异：默认 `AI_DAILY_MAX_REQUESTS=200`、readme 120/content 60、maxConcurrency 3、timeout 45s、maxRetries 1、circuit 3/60s、readme daily 60；生产多项显式覆盖。模型白名单 `AI_MODEL_REGISTRY` 只有 3 个 SiliconFlow 免费模型（translate/embedding/rerank），**没有 content_generation 白名单项**；`isModelAllowedForFeature` 只对 SiliconFlow 强制，Workers AI 与 DeepSeek 的模型 ID 不受注册表/价格状态校验。

### 3.3 部署与环境

- 生产入口：`https://gitnote.pwapi.cn`（Cloudflare API Worker/Pages）。
- 当前已部署 API Worker 版本 `9142e6ed-5219-4596-93cc-1242eadbac0b`、Engine Worker 版本 `87087bc4-70c4-47bc-a1ca-ea3f7095ae37`（0.3.0 发布时记录；审计时未变更）。
- Android 发布版本 `0.3.0` (`versionCode 5`)；本审计未触碰发布物。

## 4. 生产运行快照（2026-12-29，只读）

来源：`GET /internal/ai/status`（`ENGINE_SECRET` 鉴权，仅查看未记录敏感值）+ 远程 D1 只读查询。

### 4.1 `/internal/ai/status`（day `2026-12-29`）

- totals：`requests=10`、`successes=1`、`failures=9`、`blocked=7`、`cache_hits=0`、`tokens_in=314`、`tokens_out=74`、`cost_micros=0`、`rate_limited=9`、`timeouts=0`、`cache_hit_rate=0`。
- feature_usage：只有 `readme_translate`：`requests=11, blocked=7, cache_hits=0, tokens_in=314, tokens_out=74, failures=9, rate_limited=9`。
- providers：`translators=[siliconflow tencent/Hunyuan-MT-7B, cloudflare_workers_ai @cf/qwen/qwen3.8-27b]`；`primary=[cloudflare_workers_ai @cf/qwen/qwen3.8-27b]`；`embedders=[]`；`rerankers=[]`；diagnostics 空。
- circuits：`siliconflow / tencent/Hunyuan-MT-7B` `consecutive_failures=5, open_until=..., last_error_code=rate_limit, open=false`（当前快照时已过 open_until；历史失败使熔断计数累计）。
- recent_calls：均为 `readme_translate`，SiliconFlow 429 `rate_limit` 失败（tokens 0，duration 287–1618ms），多条 `blocked circuit_open`，以及 1 条 03:41:39 成功（tokens 314/74）。时间戳覆盖 01:23、02:10–02:12、03:41、08:31–08:32、11:41、12:40、13:15。**没有 Workers AI 翻译调用记录**，印证仅使用 translators[0]。
- `user_ai_keys active=0`。

### 4.2 D1 统计

- `readme_translations`：`failed/siliconflow 11`、`failed/cloudflare_workers_ai 5`、`ready/siliconflow 3`。
- `project_contents`：`template-v1/v1/approved 366`、`template-v1/v1/superseded 31`、`template-v1/v1/draft 24`、`template-v1/v2/approved 14`、`template-v1/v2/draft 1`、`@cf/qwen/qwen3.8-27b/v1/superseded 2`、`@cf/qwen/qwen3.8-27b/v1/approved 1`。
- `content_generation_tasks` 失败原因分布：`template_fallback:daily_request_cap 292`、`upstream/@cf/qwen/qwen3.8-27b 86`、`template_fallback:cloudflare_workers_ai:upstream 69`、`template_no_provider 49`、`fingerprint_cache_hit/template-v1 16`、`upstream/@cf/qwen/qwen3-30b-a3b-fp8 5`、`invalid_response/qwen3.8 4`、`template_fallback:...invalid_response 4`、null/qwen3.8 3。
- `ai_call_logs` 全量分布：仅 `readme_translate` 行——siliconflow success 15、siliconflow failed rate_limit 12、siliconflow blocked circuit_open 7；**无内容生成、无 Workers AI 调用日志**，印证 Guard/观测覆盖缺口。
- `readme_translation_usage`：2026-12-29 `17`、2026-12-28 `22`（含失败尝试与用户 Key 尝试；实际成功翻译少于该数）。
- `user_ai_keys active: 0`。

## 5. 现有能力盘点（可复用基础）

- 已有统一 `AiProvider` 接口（`generate/translate/embed/rerank/probe`）与错误类型 `AiProviderError` 12 类 code（`ai.ts:5,91`）。
- 已有 SiliconFlow / Workers AI / DeepSeek / Template 四个 Provider 实现，以及 SiliconFlow 的模型白名单（免费/付费状态、上下文/字符上限、pricingVerifiedAt）。
- 已有 D1 表结构：日志、日聚合、熔断、任务锁、翻译缓存、内容指纹、embedding 缓存、用户加密 Key；已有 Engine 任务队列 `collection_tasks`（原子 claim、租约 180s、最多 5 次指数退避 `[60s,5m,30m,2h,6h]`）和每 2 分钟 Cron。
- 已有 README 占位符保护、分块翻译、失败冷却；内容生成已有系统 Prompt 防注入、未信任内容清洗、结构校验/去重/模板 fallback。
- 已有 Android 阅读器语言切换、错误提示、AI Key 配置 UI 与 Mochi 设计系统，但缺少异步任务态/本地缓存/鉴权 README 请求。
- 已有内部观测接口与 CLI 基础，可在此基础上扩展，不需要重写业务架构。
