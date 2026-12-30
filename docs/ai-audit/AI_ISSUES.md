# AI 问题清单（代码与生产证据）

> **归档提示（2026-12-29）**：本文记录的是早期官方 AI 方案/审计，已被 2026-12-29 的“规则提取 + 客户端 BYOK”架构替代：GitNote 不再提供官方 AI 服务、官方 Key、默认模型地址或共享额度；后端内容由 `rules-v1` 规则提取，README AI 翻译由用户在 Android「我的 → AI 设置」配置自己的 OpenAI 兼容 API 并仅保存在本机。当前实现见 `backend/README.md` 第 10 节与 `docs/extraction-eval/real-repos-eval.md`。

> 审计日期：2026-12-29  
> 严重级别定义：**P0** = 直接导致当前限流/额度失败、核心 AI 路径不可用或存在明显额度滥用/费用风险；**P1** = 显著增加重复调用、恢复能力差、观测/配额失真、缓存不可靠；**P2** = 体验、维护性、安全加固或边界问题。  
> 所有结论均来自当前仓库代码或 2026-12-29 生产只读数据，不以推测代替证据。

## 1. P0 问题（直接导致 429 / 额度耗尽 / 核心路径失效）

### P0-1 README 只使用 `translators[0]`，配置了 Workers AI 备用却永远不会切换
- **证据**：`ai-providers.ts:95-109` 将 Workers AI 加入 `translators`，`131-135` 将 SiliconFlow unshift 到首位；`http-app.ts:145-149` 仅取 `aiProviders.translators[0]`；`readme-service.ts:197-360` 接收单个 `translator` 并调用 `translator.translate!()`，没有任何候选列表或 fallback 逻辑。生产 `/internal/ai/status` 显示 `translators` 有 2 项，但 `ai_call_logs` 中只有 SiliconFlow（无 Workers AI 调用）。
- **影响**：SiliconFlow 429 时整条翻译链路直接失败，即便 Workers AI 可用；`AI_PROVIDER=auto` 的名称与实际单供应商行为不符。
- **方向**：Gateway 按 `AiProviderCandidate[]` 顺序调度（免费优先，有限次数），或至少在 `readme-service` 对 `rate_limit/quota/timeout/5xx` 做候选遍历；不能只取下标 0。

### P0-2 SiliconFlow 429 不重试、不退避、不解析 `Retry-After`，也不区分 RPM/TPM 与 RPD/TPD
- **证据**：`siliconflow.ts:113-130` `mapHttpError` 将 429 统一映射 `rate_limit`，消息来自 `extractErrorDetail(text)` 且不解析子类型；`requestWithGuard` `235-294` 只对 `wrapped.code === 'network'` 与 `status >= 500` 重试；429 执行 `finish(failedOutcome(...))` 后立即 `throw`。全仓库检索 `retry-after` 未发现用于 Provider 响应（仅 API 自身错误头）。`readme-service.ts:128-146` `errorCodeFrom` 仅按 message 中含 `daily free allocation`/`neurons`/`4006` 或 code `quota` 判断额度耗尽。
- **影响**：短期限流（RPM/TPM、几秒后可恢复）被当成失败并写入成长冷却/熔断失败计数；连续失败触发 `ai_circuit_state` 打开，后续正常请求被 `blocked circuit_open`（生产日志大量出现），进一步掩盖真实恢复窗口。生产快照 SiliconFlow 9 次 rate_limited、5 次累计失败；`readme_translations` 中有 11 条 SiliconFlow failed。
- **方向**：按错误 body/header 分类 `rate_limit_short`（RPM/TPM/IPM）与 `quota_exhausted`（RPD/TPD/月额度），短限流做带 jitter 的指数退避（有 `Retry-After` 遵守），不消耗熔断计数；日额度耗尽立即标记该 provider/model 当日不可用，切换免费备用，不反复重试。

### P0-3 内容生成在 auto 下只有 Workers AI `qwen3.8-27b` 一个模型，单价高且与全账户共享 10k neurons/天
- **证据**：`ai-providers.ts:61,95-110` 中 `workersMode` 将 Workers AI push 到 `primary`；`siliconflowMode` 只创建 translate/embed/rerank，没有内容生成模型；生产 Engine vars `WORKERS_AI_MODEL=@cf/qwen/qwen3.8-27b`、`AI_PROVIDER=auto`。官方定价页（2026-12-29 抓取）显示 `@cf/qwen/qwen3.8-27b` 为 40,909 neurons/1M input tokens、290,909 neurons/1M output tokens，免费额度 10,000 neurons/day 账户级共享、00:00 UTC 重置。
- **影响**：一次约 2k input + 1k output 的内容生成约 372k neurons 级别（按官方单价估算，实际按平台计费为准），10k/day 只能支撑极少次调用；其他使用同一 Cloudflare 账户的 AI 调用也共享该配额。生产 `content_generation_tasks` 中 `template_fallback:daily_request_cap 292`、`upstream/@cf/qwen/qwen3.8-27b 86`，AI 生成 approved 仅 1 条，模板 approved 366 条。
- **方向**：为内容生成建立独立模型策略与更便宜免费模型候选（需评测 JSON/中文稳定性），做优先级/队列与每日配额预算；不要把高单价模型设成全局默认。

### P0-4 Workers AI 与 DeepSeek 完全绕过 AiGuard/熔断/日志，内容生成缺少统一配额与并发保护
- **证据**：`ai.ts` 中 `WorkersAiProvider`（344 行起）与 `DeepSeekProvider`（157 行起）构造函数均不接受 `guard`；`ai-providers.ts` 只在 `buildSiliconFlow` 传入 `guard`；`pipeline.ts:937-1000` 直接 `provider.generate(aiInput)`，只调用 `recordAiUsage`（写日用量）而无 `guard.begin/finish`、无 `ai_call_logs`、无 circuit、无 `AI_MAX_CONCURRENCY`。生产 `ai_call_logs` 全量只有 `readme_translate`，无内容生成行。
- **影响**：内容生成既没有 token/并发硬限、没有熔断退避，也无法在统一面板观测失败/延迟/额度；Workers AI binding 路径甚至没有超时控制（`ai.ts:388-394` 直接 `await this.aiBinding.run`），失败异常一律包装为 retryable `upstream`，429/额度耗尽与普通 5xx 无法区分。
- **方向**：所有 Provider 必须经过统一 Gateway/Guard（或在 Provider 内部强制 guard + timeout），统一记录 `ai_call_logs`/日聚合/circuit；binding 调用加总超时（若 binding 不支持 AbortController，需用外层超时竞速并限制任务时长，注意 Worker 挂起语义）。

### P0-5 内容生成失败被模板兜底吞掉，任务标成功，不按恢复策略重试；好 AI 内容与模板无法区分恢复
- **证据**：`pipeline.ts:937-1008` 循环 provider 失败后 `continue`，循环结束到 `1002-1012` 始终调用 `buildTemplateContent` 并 `finishWithContent`；`runOneTask` 只捕获抛出的异常进入重试，模板成功返回不会重试；`content_generation_tasks` 记录 `template_fallback:daily_request_cap` 但状态成功/skipped，之后只能等下一次 `AI_GENERATE` 入队（每日幂等键限制为 `ai:${repoId}:${sha}:${tag}:${day}`）。模板 `confidence=0.3` ≥ 生产 `AUTO_APPROVE_MIN_CONFIDENCE=0.25`（`content.ts` / engine vars），因此自动上线。
- **影响**：临时 429/Worker AI 额度用尽会导致模板内容长期成为该仓库的正式内容；免费额度恢复后不会自动替换；生产 366 条 template approved 对比仅 1 条 qwen approved，解释了大量 AI 失败被静默转为模板。
- **方向**：模板兜底加 `degraded/fallback_reason` 标记与低优先级恢复队列（例如配额重置后、按仓库优先级重试，限制每日重试数）；不让模板覆盖已有 AI 好内容；模板自动发布阈值可单独控制（或标记 `needs_retry`），并把重试纳入网关任务状态而非 `collection_tasks` 成功结束。

### P0-6 公开 README 翻译接口无 IP/用户限流，全局额度可能被匿名请求滥用；失败也扣额度
- **证据**：`http-app.ts:598-647` `/readme` 使用 `optionalAuth`（不强制登录），未登录也可触发翻译；路由无通用 IP/用户限流中间件（`/v1/auth/anonymous` 也是开放的）。`readme-service.ts:282` `consumeTranslationBudget` 在抢锁后立即递增 `readme_translation_usage` 日计数（默认/prod 60），无论最终成功失败、无论是否使用用户自有 Key；`config` 中另有 `README_TRANSLATE_DAILY_LIMIT=60` 与 AiGuard readme 请求 120 不一致。
- **影响**：任何脚本或大量用户访问未缓存英文 README 都会消耗共享 60 次日额度；失败尝试、用户自己出钱的 Key 调用也扣系统额度，导致正常用户更快看到 `daily_limit`；被恶意刷接口可耗尽额度并触发 Provider 429。
- **方向**：对公开 README 翻译加 IP 哈希/会话级限流与仓库级去重；用户自有 Key 路径不消耗系统免费额度（只受用户级限流）；额度扣减应以真实 Provider 调用计（或预留-结算），失败短限流可按策略不计日额度；统一为单一配额配置源。

### P0-7 Android README 请求不带鉴权，用户自有 Key 在 App 内完全未生效
- **证据**：`ApiClient.kt:311-322` 的 `readme(...)` 调用 `request(..., authenticated = false)`；`http-app.ts:619-634` 只有在 `optionalAuth` 成功且请求 `lang` 以 zh 开头时才 `createUserKeyTranslator`。生产 `user_ai_keys active=0`，且即使配置后，README 请求仍是匿名的。
- **影响**：个人页让用户配置 SiliconFlow Key 但不生效，用户仍受服务端免费额度/429 影响；影响用户信任与“自带 Key 降低服务端成本”的预期。
- **方向**：README 请求支持“已登录则附带 Token”（失败时可回退匿名，不应阻断阅读）；服务端对用户 Key 路径独立计量并返回明确来源标记（前端不要暴露内部 provider 细节）；补充端到端测试确认配置后翻译走用户 Key。

## 2. P1 问题（并发/缓存/恢复/配额/可观测性）

### P1-1 并发去重不完整：单飞仅在单个 isolate 内，锁失败直接返回错误而不是共享后台任务
- **证据**：`readme-service.ts:82` `const inflight = new Map<string, Promise<...>>()` 是模块级内存（按 Worker isolate 隔离）；`249-254` 抢 D1 锁 `ai_task_locks` TTL 120s；`254-275` 未抢到锁时仅轮询 5×100ms，然后 `recordAiBlockedCall` 并返回 `status='unavailable', error_code='translation_in_progress'`。无租约续期；翻译 8 块顺序可能超过 120s，过期后另一个请求可重复翻译。锁失败不加入等待队列，不共享最终结果。
- **影响**：50 个并发相同 README 请求在多个 Worker isolate 上可能产生多次 Provider 调用/多次计费（跨 isolate 仅靠 D1 锁，失败者报错后可能由客户端重试再次竞争）；锁过期会重复执行；用户看到“翻译进行中”但没有可恢复任务可查询。
- **方向**：用 D1 持久任务表（`task_key` 唯一、状态机、租约、续租/回收）实现跨 isolate singleflight：一个真实任务，其余返回同一 job 状态；锁 TTL 与任务执行时长匹配并可续约；异步任务可查询/恢复。详见架构文档。

### P1-2 分块翻译任一块失败就整篇失败，已翻译块白费；无断点续传与部分结果
- **证据**：`readme-translate.ts:143-220` 顺序循环 `for index ...` 调用 `translateStrict`；任意异常向上传播，`readme-service.ts:315-340` 捕获后保存 `status='failed', markdown=null, chunks_translated=0`。`translateStrict` 169-180 对缺占位符额外调用一次 Provider；长块拆分重译（189-204）会再发生多次调用；块间无延迟。
- **影响**：8 块 README 第 7 块遇到 429，前 6 块成功调用全部浪费并可能已计费；用户重试又从头开始，进一步放大限流；无法展示已翻译部分（除 `maxChunks` 截断的 partial）。
- **方向**：按块建立持久化 checkpoint（任务子表或 JSON），成功后保存块结果并按源块 hash 复用；失败重试只补未完成块；单块限流退避后继续；允许返回“部分翻译+可重试”状态而不是整体失败；块间/请求间做 Provider 级节流。

### P1-3 多套配额口径互相矛盾，无法反映 Provider 真实剩余额度
- **证据**：
  - `readme_translation_usage`（60/日，`README_TRANSLATE_DAILY_LIMIT`）由 `readme-service` 扣减；
  - `ai_feature_usage_daily`（prod readme 120 次/150k tokens，`AI_DAILY_MAX_REQUESTS=200` etc）由 `AiGuard` 控制 SiliconFlow；
  - `user_ai_usage_daily` 用户 60 次/60k tokens（仅用户 Key）；
  - `pipeline` 使用 `getAiUsageDay` + `AI_DAILY_MAX_REQUESTS=60`（Engine Worker）控制内容生成；DeepSeek 另有 `aiDailyBudgetMicros`；
  - `readme-service.ts:282` 用户 Key 也扣系统 `readme_translation_usage`。
  - 观测接口只返回 GitNote 自己的计数，没有 Provider 剩余额度字段；`getAiObservability` 的 `cache_hit_rate` 仅基于 `ai_call_logs`（且内容生成/Workers AI 不进入日志），容易失真。
- **影响**：运维不知道到底哪层额度卡住；调整一个 env 可能被另一层更小 cap 覆盖（如 60 readme usage vs 120 guard vs 200 global）；无法准确区分“GitNote 限额耗尽”与“Provider 免费额度耗尽”。
- **方向**：分三层：Provider 配额（配置静态上限 + 可观测使用量 + 仅在可靠时显示估算剩余）、GitNote 系统预算（全局/feature/日 token+请求+成本）、用户配额；统一扣费点；明确区分 `provider_reported / configured_limit_estimate / unknown`，禁止把估算值伪装成 Provider 实时余额。

### P1-4 缓存键/失效与写入保护存在缺口，失败结果污染与容量清理不足
- **证据**：
  - README cache key（`readme-service.ts:93-110`）含 `cache_version/strategy_version/repo_id/source_path/branch/target_language/source_language/source_sha256/model_id`；**没有 prompt hash/模型实现版本**，依赖手工 bump `strategy_version/cache_version`；含 `model_id` 会让 fallback Provider 生成不同缓存键，同一内容按模型重复存储；没有 chunk 级缓存。
  - 失败行冷却 5 分钟（`README_TRANSLATION_COOLDOWN_MS=5min`），全局复用（同一 cache_key）；`retry=true` 可绕过。
  - `saveTranslationRow` 具体 upsert 未做“失败绝不覆盖 ready”条件保护（需要补充 CAS/条件；至少当前流程在 ready 提前 return，但并发/租约过期场景可能例外）。
  - 内容指纹（`pipeline.ts:830-857`）漏掉 `filesSummary`、release body、images、stars/forks/pushed_at；这些输入变化时不会重新生成。`handleAiGenerate:815` 在指纹命中检查之前先调用 `listRootContents` 每次消耗 GitHub 请求。
  - 清理只删 failed 翻译（14d）和 usage（35d），**不删旧 ready 翻译、不清理 `ai_call_logs`/日聚合/`ai_task_locks`/`repo_embeddings`**，长期增长无上限。
  - 没有 content generation 的 TTL/重新生成策略/队列上限；内容按 model 指纹插入新版本，可能同一仓库出现多个模型/模板版本（生产 superseded 行可见）。
- **影响**：无法通过缓存减少已变化/未变化的重复 AI 调用；跨 Provider fallback 缓存碎片化；失败 5 分钟内阻止其他用户重试（可接受但应只针对可重试类型）；日志表长期膨胀增加 D1 存储成本与查询延迟。
- **方向**：统一缓存键规范（内容 hash + 任务类型 + 目标语言 + prompt/策略版本 + branch/path；是否含 provider 由缓存层决定：用户结果缓存按内容版本，provider 尝试日志单独记录）；失败不写 ready；chunk checkpoint；内容指纹补齐输入或把可变字段剔除策略写清；先查指纹再访问 GitHub；按 TTL/容量/访问时间清理；内容 generation 要显式重新生成策略与降级标记。

### P1-5 错误分类与熔断策略粗糙：认证/余额/参数错误也累计熔断；恢复探测无并发保护
- **证据**：`ai-guard.ts:153-230`（失败分支 159-167）任何 `failed` outcome 都递增 `consecutive_failures`，达到 3 后 `open_until=now+60s`；不区分 `auth/balance/400` 与 `429/5xx/timeout`。`open_until` 过期后既无 half-open 状态也无探测单飞，所有并发请求同时把它当探测；没有指数退避/冷却上限；没有自动摘除/重新加入配置列表（只靠 circuit 行）。
- **影响**：一次 Key 配置错误或接口参数 bug 会把 Provider 熔断 60s；免费额度恢复瞬间多个并发请求同时冲击 Provider（retry storm）；多个功能共用 `(provider, model)` circuit（如嵌入/翻译同 Provider 不同 model 分开，但未来共享模型会互相影响）；429 日额度耗尽仍每 60s 被探测一次浪费请求。
- **方向**：明确分类矩阵：`auth/balance` 视为配置故障→禁用 Provider + 告警（不参与普通重试/熔断重试）；`bad_request` 不重试不计入可用性熔断（可单独错误率告警）；`429 short` 只短退避+限速不立刻开长熔断；`429 quota exhausted` 标记到下次重置时间；`5xx/timeout/network` 才参与熔断。熔断器三态 closed/open/half-open，只允许单个探测（D1 锁/任务队列），成功恢复、失败按指数延长 cooldown（如 60s→5m→30m，封顶）；避免并发探测风暴。

### P1-6 免费额度耗尽时缺少安全降级路径，付费保护只有局部开关
- **证据**：`createAiProviders`：`allowPaidModels` 控制 DeepSeek 加入；DeepSeek 仅在 `deepseekMode` 且 key 才加入；`AI_PROVIDER=auto` 时即使配置了 DeepSeek Key 也会忽略（`ai-providers.ts:112-129`），这在一定程度上避免付费误触，但当显式 `deepseekMode` 时 `primary` 只含 DeepSeek；`pipeline.ts:938-943` 在 provider 循环前只检查 `dayUsage.requests` 与 DeepSeek cost；没有全局付费总开关（除部署变量）、没有 provider 级付费标记校验（仅 SiliconFlow 模型白名单），内容生成 provider 顺序无法表达“免费候选→模板；仅当明确允许时→付费候选”；`DeepSeekProvider` 绕过 Guard 也没有独立硬预算终止。
- **影响**：要么付费路径保护不足（显式开启后无统一 kill switch/全局限额/审计），要么为了安全完全不用；免费服务 429 时不能按预期“有限免费 fallback + 明确停止”，容易反复撞墙或误用付费。
- **方向**：Provider registry 标注 `paid`、白名单/模型上限；Gateway 路由策略区分 `freeOnly`（默认）、`allowPaidExplicit`；`AI_ALLOW_PAID_MODELS` 作为最高级 kill switch，默认关闭并在每次调用前检查；付费 Provider 每日成本硬上限（全局+feature）、预算 70%/90% 告警、超限硬停；免费候选耗尽即进入模板/原文/待重试状态，永不自动串联付费候选。

### P1-7 观测与运维盲区：无内容生成调用日志/延迟、无告警、无任务指标、表无清理
- **证据**：`ai_call_logs` 只有 SiliconFlow 写入；`WorkersAiProvider`/`DeepSeekProvider`/用户 Key 保存 probe 不写；`getAiObservability` 只聚合 `ai_call_logs`/`ai_feature_usage_daily`/`ai_circuit_state`/recent 50，无队列长度、无 job 成功率、无 provider 延迟分位、无缓存命中按 feature 的准确分母；`runCleanup` 不清理这些 AI 表；没有告警机制/阈值。
- **影响**：无法回答“哪种任务在消耗免费额度”“429 是 RPM 还是 RPD”“模板兜底率多少”“是否有重复计费”；日志/计数无限增长增加成本；故障发现依赖人工看状态。
- **方向**：扩展统一指标模型（见架构文档）：requests/success/fail/blocked/cache_hit/fallback/429短/429长/401/403/402/5xx/timeout/invalid、tokens、cost、latency p50/p95、queue_wait、attempts、provider health；按 provider/model/feature/user 聚合；设置告警阈值与内部接口/CLI 输出；对日志与日聚合按保留期清理。

### P1-8 前端状态不完整且存在错误文案/请求行为问题
- **证据**：
  - `ReadmeScreen.kt` `readmeErrorReasonLabel` 中 `ai_quota` 文案硬编码 “Cloudflare Workers AI”，实际服务器默认是 SiliconFlow；用户看到错误供应商信息。
  - 没有 queued/pending/后台任务查询/恢复入口；后端同步长任务（最多 8 块×45s 超时理论上可达很久），客户端 OkHttp readTimeout 20s，可能客户端先超时而后端继续扣额度；服务端锁失败返回 `translation_in_progress` 而不是可恢复 job。
  - `ReadmeViewModel.selectLanguage` force=true 每次切语言都发请求（服务端缓存命中尚可，但未命中即计入尝试）；已阅读 README 在请求失败时保留旧内容（好行为），但没有显式“原文可用+翻译稍后”状态。
  - `ProfileScreen` 向未登录/已登录用户展示 Key 配置，但因 P0-7 配置不生效。
  - 没有本地持久缓存，离线/进程重建需要重新请求（服务端缓存可兜底，但首次/网络失败体验差）。
- **影响**：用户对限流/额度/备份模型无感知，遇到失败只能反复点重试；错误文案误导；同步超时可能造成“客户端失败、服务端扣额度/继续任务”的不一致。
- **方向**：客户端与服务端状态对齐（见架构文档 UX），基础内容永远优先展示（原生中文/已缓存译文/原文），翻译作为可恢复后台任务；文案只描述用户可理解状态（翻译中/临时限流稍后重试/今日额度已用尽/暂不可用/已完成缓存）；不显示内部 Provider 细节；重试按钮有退避/禁重复点击；README 请求带鉴权可选。

## 3. P2 问题（安全加固、维护性、体验细节）

### P2-1 用户 Key 加密缺少 AAD 绑定，错误脱敏不彻底
- **证据**：`user-ai-keys.ts` AES-GCM 仅用 `v1:iv:ciphertext`，无 AAD（未绑定 user_id/provider/version）；`siliconflow.ts:287-289` 仅在错误 message 包含完整 apiKey 时替换为 `[REDACTED]`；`extractErrorDetail` 截断长度需确认（最多很短，但可能部分泄露 Key 前缀/后缀）；`user_ai_keys.key_hint` 仅后 4 位（合理）。
- **影响**：理论上密文可在不同 user/provider 之间重放（若 DB 被写），错误日志若含部分 Key 无通用脱敏；属于安全加固项。
- **方向**：新版本加密加入 AAD `user_id|provider|key_version`，保留旧格式解密兼容并在下次保存时升级；错误日志统一对 `sk-...` 模式/Authorization 头脱敏，不只匹配完整 Key。

### P2-2 公开接口/内部接口安全与滥用面
- **证据**：`/v1/repos/.../readme` 公开且可触发 AI；`/v1/auth/anonymous` 开放无频率限制（创建匿名用户/会话可能被刷）；`/v1/me/ai-key` PUT 无速率限制（每用户但可重复探测 Provider `/models`，消耗用户自己或上游请求配额）；内部接口有 `requireInternal` Bearer `ENGINE_SECRET`（`http-app.ts:802` 附近），这点是好的；CLI/env 日志只打印 set/unset，未发现打印 secret 的代码。
- **影响**：恶意脚本可创建大量匿名账号/请求 README/重复保存 Key 探测，放大 Provider 配额消耗或 D1 写入；不是直接数据泄露，但属于拒绝服务/额度滥用面。
- **方向**：对匿名/用户/IP 维度增加轻量速率限制（D1 计数或现有限流基建；注意避免新增付费服务）；README 翻译触发需有缓存/仓库级单飞；对 ai-key PUT 每用户低频限制；限制 README 翻译接口请求并发与队列长度；对恶意仓库/大小做上限（已有 maxInputChars/chunks，保持）。

### P2-3 DeepSeek 价格配置过时且内容生成模型白名单缺失
- **证据**：`ai.ts:120-155` 硬编码 USD 价格（peak 0.3/1.2 等，明显基于早期 DeepSeek 价格）；官方 DeepSeek 2026-12-29 定价页为人民币计价且模型为 `deepseek-flash` / `deepseek-v4-pro`，价格不同（见 Provider 调研文档）；`AI_MODEL_REGISTRY` 无 content_generation 模型条目，内容生成当前跳过白名单/价格校验；`pricingStatus` 机制只有 SiliconFlow 三个模型。
- **影响**：如果未来启用 DeepSeek，成本统计/预算会错误，可能低估或高估；模型变更无保护。
- **方向**：统一价格注册表（provider/model/币种/输入输出/缓存命中/峰谷时段/验证日期），未验证模型拒绝启用；默认不启用任何付费模型；预算以微美元/微人民币统一换算并测试。

### P2-4 内容指纹/输入采集顺序造成额外 GitHub 请求
- **证据**：`pipeline.ts:815` 在指纹缓存检查（`937`）之前调用 `listRootContents`；即使已有相同 fingerprint 的内容，仍访问 GitHub。`readmeForAi` 取 `readme_markdown || readme_excerpt`，与 fingerprint 使用的 `repo.readme_sha256` 可能不完全等价（若摘要被截断，内容变化可能不改变 sha 但 AI 输入变了，或相反）。
- **影响**：浪费 GitHub API 配额与延迟；指纹与真实输入不一致可能跳过必要 regenerate。
- **方向**：指纹先由 D1 已有廉价字段计算并查缓存，命中即跳过外部调用；未命中再抓 root contents；明确 AI 输入版本 hash（以实际送入 Prompt 的内容计算，而非仅 repo 字段）。

### P2-5 模板兜底的可观测语义与质量边界
- **证据**：`content.ts` 模板 `confidence=0.3`，生产 `AUTO_APPROVE_MIN_CONFIDENCE=0.25`；`pipeline` template fallback 自动 approved；`content_generation_tasks` error_code 截断 120 字符；模板字段缺失（无 features/highlights 等）但仍作为正常内容展示。
- **影响**：首页/详情可能大量展示信息量较低的模板内容，用户难以区分“AI 生成”与“自动模板”；质量分可能因模板内容被抬高。
- **方向**：模板内容与 AI 内容在数据层明确标记 `generation_mode='template'|'ai'`；模板自动发布阈值与展示策略单独配置；保留 fallback_reason 供内部观测；配额恢复后按优先级异步补生成；避免模板覆盖已有更优 AI 版本。

### P2-6 现有测试与文档未覆盖 AI 调度/限流关键路径
- **证据**：现有后端测试 97 个通过（审计前基线），但代码中 `readme-service` 的 lock 竞争、429/Retry-After、translator fallback、用户 Key 端到端、内容生成 provider 失败重试、Android 鉴权 README 等场景缺少对应自动化覆盖（实现后需补）。`android/README.md` 中仍有部分历史版本描述（本审计不修改）。
- **影响**：回归风险高，尤其是后续改 Gateway 时容易破坏现有缓存/降级语义。
- **方向**：按 [AI_MIGRATION_PLAN.md](./AI_MIGRATION_PLAN.md) 测试矩阵补单元/集成测试与模拟 Provider 测试，先固化现状基线再改造。
