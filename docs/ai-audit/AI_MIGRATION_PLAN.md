# AI 架构迁移计划

> **归档提示（2026-12-29）**：本文记录的是早期官方 AI 方案/审计，已被 2026-12-29 的“规则提取 + 客户端 BYOK”架构替代：GitNote 不再提供官方 AI 服务、官方 Key、默认模型地址或共享额度；后端内容由 `rules-v1` 规则提取，README AI 翻译由用户在 Android「我的 → AI 设置」配置自己的 OpenAI 兼容 API 并仅保存在本机。当前实现见 `backend/README.md` 第 10 节与 `docs/extraction-eval/real-repos-eval.md`。

> 本文件是实施蓝图，**当前尚未执行任何代码/数据库变更**；需评审确认后按阶段推进。  
> 约束：不重写现有业务架构；不改与 AI 无关页面功能；不删除已有 AI 功能；不换技术栈；不引入长期付费服务/不必要依赖；每一步可独立回滚。

## 1. 实施阶段总览

| 阶段 | 目标 | 预计范围 | 风险 | 前置条件 |
| --- | --- | --- | --- | --- |
| Phase 0 | 冻结基线与现状文档 | 完成（本审计文档）；保持现有测试基线 | 无 | 无 |
| Phase 1 | P0 止血：修 429 处理/多候选调度/Guard 覆盖/Android 鉴权/公开接口限流 | 后端约 6–8 文件 + Android 2–3 文件；不新增表或仅最小扩展 | 中（行为变化） | 评审确认、备份 D1 |
| Phase 2 | 数据模型与统一 AI Gateway 骨架（迁移 0008：`ai_jobs`/`ai_job_chunks`/指标列/价格注册） | 新迁移 + 新模块 + 重构 readme-service 调用边界 | 中 | Phase 1 回归通过 |
| Phase 3 | 异步任务队列/去重/checkpoint/重启恢复 + README 异步状态接口 + Android 状态 UX | 后端 job 消费 + API 响应增量 + Android 轮询/恢复 | 中高 | Phase 2 迁移验证 |
| Phase 4 | 独立配额/成本/健康/观测/告警 + 清理任务 + 付费 kill switch | guard/observability/storage/internal API/CLI | 中 | Phase 3 |
| Phase 5 | Provider 扩展与路由优化（Workers AI 低价内容模型评测切换、可选 Gemini/Groq 验证、用户 Key 独立通道完善） | adapter/注册表/配置/评测脚本 | 中 | 官方核验+人工评测 |
| Phase 6 | 收尾验证、压测/故障演练、文档与发布 | 生产灰度、回滚演练、Android 发布 | 低中 | Phase 1–5 验收 |

每阶段结束都应：后端 typecheck + 测试全绿、Android 单测通过（如有改动）、更新对应 README、记录部署版本与回滚点；未经批准不进入下一阶段。

## 2. Phase 1：P0 止血（先做到不继续大量 429/额度浪费）

### 2.1 必做项
1. **Android README 鉴权**（修 P0-7）：
   - `android/app/src/main/java/com/gitnote/app/core/network/ApiClient.kt`：`readme(...)` 改为“可选鉴权”请求（已登录携带 Authorization；401 时尝试刷新/匿名回退，失败不阻断阅读）；确认 `retry` 参数与新状态字段兼容。
   - 相应 `GitNoteRepository.kt` / `ReadmeViewModel.kt` 调整（若需要网络层区分）。
2. **翻译多候选与 429 细分**（修 P0-1/P0-2）：
   - `backend/packages/adapters/src/http-app.ts`：不再只传 `translators[0]`，改为把有序候选列表（`AiProvider[]`）交给翻译服务（或先做最小改动：遍历候选）。
   - `backend/packages/adapters/src/siliconflow.ts`：解析 429 响应 message/header，区分 `rate_limit_short` / `quota_exhausted`，解析 `Retry-After`；对短限流做有限退避重试（遵守总超时），日额度耗尽不重试并返回明确类型；保留脱敏。
   - `backend/packages/adapters/src/readme-service.ts`：支持候选遍历；`errorCodeFrom` 使用结构化错误类型而非仅字符串匹配；失败不写入 ready 缓存；修复错误类型映射。
   - `backend/packages/adapters/src/ai-guard.ts`：失败计数仅在基础设施/Provider 故障时累计；429 短限流不触发长熔断/或只记录独立计数；`auth/balance/bad_request` 不累计熔断。
3. **Guard 全覆盖 + 超时**（修 P0-4）：
   - `backend/packages/adapters/src/ai.ts`：`WorkersAiProvider`/`DeepSeekProvider` 接受 guard、签名与统一超时/错误分类；Workers AI binding 外层超时控制（至少 deadline 竞速/超时返回）；DeepSeek 对生成/翻译同样走 guard。
   - `backend/packages/adapters/src/pipeline.ts`：构建/传入 guard（Engine deps 需传递 guard）；捕获错误类型并正确写 `ai_call_logs`；保留现有模板兜底但写入降级标记。
4. **内容生成失败恢复基础**（修 P0-5 的最小子集）：
   - `pipeline.ts`：模板 fallback 写入 `error_code`/note 与 `generation_mode`（如项目内容表已有字段可复用，需迁移则放 Phase 2）；对可恢复错误不再永久视为最终结果——最小实现可创建一个延迟重试的 `AI_GENERATE` 任务（受幂等 key 限制）+ 配额恢复后重试；不要覆盖已有 `degraded=0` 的好内容。
   - 调整自动 approve：模板与 AI 使用不同阈值/策略（默认模板不自动覆盖好内容；是否 auto approve 需产品确认，保持现有展示兼容）。
   - 先移除“指纹命中仍调用 `listRootContents`”的浪费（将指纹预检提前；指纹字段若变更补齐放 Phase 2）。
5. **公开接口与额度口径**（修 P0-6 最小子集）：
   - 新增轻量限流（D1 计数表可放 Phase 2；Phase 1 可先使用 `ai_task_locks` 或内存 + 现有表最小实现）对匿名/IP 的 README 翻译创建/用户 Key PUT 限频；至少防止同一 IP 高频触发。
   - `readme_service` 的 `consumeTranslationBudget`：用户自有 Key 不扣系统 `readme_translation_usage`；失败尝试不扣日额度或采用预留-失败返还（需保证并发正确性）；统一 readme 日限额配置来源（暂时保持 env 兼容，但避免两层不一致的默认值）。
   - 前端文案修复：`ReadmeScreen.kt` 移除硬编码 “Cloudflare Workers AI”。

### 2.2 涉及文件（Phase 1）
- 后端：`backend/packages/adapters/src/http-app.ts`、`siliconflow.ts`、`ai.ts`、`ai-guard.ts`、`readme-service.ts`、`pipeline.ts`、`engine.ts`、`ai-providers.ts`、`storage.ts`（视是否加限流）、相关测试；如只改行为不需要迁移。
- Android：`ApiClient.kt`、`ReadmeViewModel.kt`、`ReadmeScreen.kt`、`GitNoteRepository.kt`（按需）。
- 测试：新增/更新 mock provider 测试；Android 单测（如新增逻辑）。

### 2.3 Phase 1 验收
- 单测模拟 SiliconFlow 429（短限流/日额度）、`Retry-After`、401/402；断言不会无限重试、日额度不重试、熔断计数符合预期。
- 模拟两个 translator：主 429 后自动使用第二候选（免费），并产生对应 `ai_call_logs`。
- Workers AI 内容生成经过 Guard（日志/日用量/超时）有记录；模板 fallback 不再造成永久成功无恢复。
- Android 单测/构建验证 README 带鉴权逻辑；手动验证用户 Key 配置后请求路径。
- 生产灰度前检查 D1 备份与部署版本；可回滚到旧 Worker 版本（DB 无破坏性变化）。

## 3. Phase 2：统一 Provider 注册与 AI Gateway 骨架（迁移 0008）

### 3.1 D1 迁移 `backend/migrations/0008_ai_gateway.sql`（草案）
新增/扩展（全部为加法式，向后兼容）：
- `ai_jobs`（字段见架构文档 6.2；含 `task_key UNIQUE`、状态/租约/进度/错误/时间）；索引按状态/next_run/feature/lease。
- `ai_job_chunks`（job_id + chunk_index 主键，源 chunk hash、状态、译文、provider/model、attempts、error、updated_at）。
- `ai_provider_usage_daily`（day_key + provider + model_id 主键：requests、successes、failures、rate_limited_short、quota_exhausted、auth_failures、balance_failures、timeouts、upstream_5xx、invalid_responses、tokens_in、tokens_out、cost_micros、latency_sum_ms、cache_hits、fallback_count、updated_at）或扩展现有 `ai_feature_usage_daily` 添加列；**优先新增 provider 维度表**，保留旧表兼容并最终由 Gateway 统一写入。
- `ai_call_logs` 增列（若 D1 ALTER 支持）：`job_id TEXT`、`attempt INTEGER DEFAULT 1`、`failure_kind TEXT`、`retry_after_ms INTEGER`、`queue_wait_ms INTEGER`、`request_id TEXT`；旧列保持。若迁移兼容性受限，可新增 `ai_call_attempts` 表替代增列，但优先简单 ALTER（需在远程 D1 测试 `wrangler d1 migrations apply --local` 后远程）。
- `ai_provider_health`（provider/model 主键：state、open_until、consecutive_failures、last_success_at、last_error_kind、quota_reset_at、last_probe_at、updated_at）或复用扩展 `ai_circuit_state`（推荐复用/扩展，减少表数量）。
- `ai_ip_rate_daily`（ip_hash、endpoint、day_key 主键、count、updated_at）用于匿名限流；不存原始 IP。
- 扩展 `project_contents`：`generation_mode TEXT DEFAULT 'unknown'`、`degraded INTEGER DEFAULT 0`、`fallback_reason TEXT`（若现有字段已有 error/note 可复用但需确认；否则迁移加法列）；`content_generation_tasks` 可能已有 error_code，无需大改。
- 清理相关索引（`ai_call_logs(created_at)`、`ai_feature_usage_daily(day_key)` 等）便于按保留期删除。
- 迁移执行要求：先本地 `--local`，再备份远程 D1（export/Time Travel 记录），远程 apply；记录 migration hash 与回滚点。**不删除任何旧表/列**。

### 3.2 代码结构
- 新增：
  - `backend/packages/adapters/src/ai-gateway.ts`：统一 `runTask`（缓存/去重/配额/路由/调用/校验/记录）；对外只暴露任务接口。
  - `backend/packages/adapters/src/ai-errors.ts`（或放 ai.ts）：统一 `AiProviderFailure` 分类/脱敏/错误码映射。
  - `backend/packages/adapters/src/ai-jobs.ts`：任务创建/原子 claim/续租/reap/完成/重试/chunk checkpoint/状态查询。
  - `backend/packages/adapters/src/ai-routing.ts`：任务 → 候选 Provider/参数路由表（可合并进 ai-policy.ts）。
  - `backend/packages/adapters/src/ai-quota.ts`：三层配额检查/记账/Provider 预算/付费 kill switch。
  - `backend/packages/adapters/src/ai-cache.ts`（可选，或保留在 readme-service/pipeline 内明确接口）。
- 修改：
  - `ai-policy.ts`：模型注册表补齐内容生成/备用模型；价格/限额/付费元数据；统一 env 解析与默认值；`AI_ALLOW_PAID_MODELS`/付费 feature/kill switch。
  - `ai-providers.ts`：按注册表与配置构造 adapter 列表，注入 guard；不再由业务层直接选 `translators[0]`；保留 `providers` 输出用于兼容诊断但通过 Gateway 使用。
  - `ai.ts` / `siliconflow.ts`：实现 `classifyError`/统一 `invoke` 或适配器包装；SiliconFlow 价格/用量/错误子类；Workers AI binding 超时与错误解析；DeepSeek 价格注册与 guard。
  - `ai-guard.ts`：扩展 provider 维度/健康/熔断三态探测；保留旧接口兼容测试或平滑替换。
  - `readme-service.ts`：改用 Gateway/Job 流程；移除业务内直接锁/单飞（由 ai-jobs 提供）；保留响应映射与原 `getRepoReadme` 读取字段。
  - `pipeline.ts`：内容生成调用 Gateway/Guard；先指纹后 GitHub；指纹字段按明确规范更新；降级标记/恢复队列。
  - `engine.ts` / `engine-worker/src/index.ts`：向 Gateway 提供 deps（guard/jobs/health/clock）；Cron tick 消费 `ai_jobs`（`runAiJobTick`）；维护任务扩展 cleanup。
  - `http-app.ts`：路由调整（translator 候选/async/job 状态/限流/internal 新指标）；保持旧响应字段兼容。
  - `storage.ts`：新增表访问函数或由新模块直接使用 Db；扩展 cleanup 清理 AI 日志/聚合/过期 job/chunks/locks/旧 ready 翻译/embeddings 策略。
  - `user-ai-keys.ts`：AES-GCM AAD v2（兼容 v1）；用户任务走独立配额；PUT 限频。
  - `cli/src/main.ts`：状态/任务/Provider 检查。

### 3.3 兼容策略
- 旧 API 响应字段全部保留；新增字段可选（客户端忽略未知 JSON 字段）。
- 旧表保留：Gateway 写入新表同时尽量写入原 `ai_call_logs`/`ai_feature_usage_daily` 的兼容列（或内部状态接口合并新旧来源），避免运维脚本/历史数据突然缺失。
- 配置默认值保持免费优先：`AI_PROVIDER=auto`、`AI_ALLOW_PAID_MODELS=0`；新开关默认关闭（`AI_GATEWAY_ASYNC=0` 阶段灰度）。
- 生产部署顺序：先部署兼容代码（新表存在但旧流程可运行）→ 迁移 D1 → 打开 Gateway 开关按 feature 灰度（先内部任务/README）→ 全量；每步观察 `ai_call_logs`/429/模板比例。

## 4. Phase 3：任务队列/异步状态与 Android UX

- 实现 `ai_jobs` 创建/去重/claim/续租/reap/重试/checkpoint：
  - README 翻译 job：入队时做 `INSERT OR IGNORE`；同一 `task_key` 只有一个真实执行；分块顺序执行，每块写入 `ai_job_chunks`；失败按分类：短限流退避（不丢弃已完成块）、日额度耗尽标记 `retrying` 到 resetAt 或 `quota_exhausted` 状态、永久错误 `failed`。
  - Engine Worker 每 tick 消费有限 job；API Worker 对新 job 可 `waitUntil` 快速推进一块/整短任务（受超时保护），不改变核心同步依赖；如果 `waitUntil` 不可用或失败由 Cron 兜底。
  - 为旧客户端提供短等待窗口（可配置，如 8–10s）：在窗口内完成则返回译文；否则返回原文 + `translation_state:pending/processing` + `job_id`；旧客户端仍读到原文，不会因 20s 超时误报；新客户端轮询 `/v1/ai/jobs/{job_id}`。
  - 源内容更新/强制重新生成：新 job key 或 version；旧 ready 保留到新结果通过校验；不覆盖好缓存。
- Android：
  - `ApiClient.kt` 增加 `GET /v1/ai/jobs/{job_id}` 与 README 响应新字段（`translation_state/job_id/retry_after_ms`）。
  - `ReadmeViewModel.kt`：状态机（idle/loading/cached/queued/processing/retrying/completed/partial/error）；轮询退避与停止；本地/内存保存 job_id；配置变化/重进恢复；防同内容并发请求；生命周期取消。
  - `ReadmeScreen.kt`：显示原文优先 + 轻量翻译状态条/重试按钮；移除硬编码 Provider 文案；完成/部分翻译徽章；个人页 Key 状态与实际请求一致。
- 验收：50 并发测试（后端集成/mock Provider 计数 = 1 真实任务链）、Worker 重启/租约过期恢复、Android 状态手动/UI 测试。

## 5. Phase 4：配额/成本/观测/付费保护/清理

- 实现 `ai-quota.ts` 与状态接口扩展：
  - 三层配额统一入口；Provider 用量/健康按 provider/model/feature；`quota_source` 区分可靠性和估算；付费 kill switch + feature 白名单 + 预算硬停/告警。
  - 告警阈值检查在 Engine 维护任务中计算并记录/内部接口返回；CLI 展示。
- 扩展 `storage.ts` cleanup：
  - `ai_call_logs`（如保留 30/90 天，需评估审计需求）、`ai_feature_usage_daily`/`ai_provider_usage_daily`（保留 90 天/长期汇总可选）、`user_ai_usage_daily`（保留 90 天）、过期 `ai_task_locks`（`expires_at < now`）、过期 `ai_jobs`（完成 30 天/失败 90 天）、`ai_job_chunks`（随 job 或 14 天后）、旧 ready `readme_translations`（按 LRU/最大行数或 1 年低优先级）、过期 `ai_ip_rate_daily`（保留 7 天）、`repo_embeddings` 冗余版本清理；删除前统计数量，可配置关闭。
- 测试：清理不误删活跃 job/好缓存；D1 行数控制在安全范围。

## 6. Phase 5：Provider 优化与扩展

- **Workers AI 内容模型评测**：用 GitNote 真实样本集（中英文 README、不同 stars/length）对比 `qwen3.8-27b`、`qwen3-30b-a3b-fp8`、`glm-4.7-flash`、`gemma-4-26b-a4b-it`：JSON 合法率、schema 校验通过率、中文质量人工评分、平均 tokens/neuron（官方单价计算）、延迟、429/额度错误表现；选定后更新 `AI_MODEL_REGISTRY`/`WORKERS_AI_MODEL`，先灰度内容任务。
- **SiliconFlow 翻译优化**：根据 429 响应改进分块/节流/限速配置；评估是否在免费模型范围内使用备用翻译模型（必须官方定价页核验免费且白名单）。
- **可选免费 Provider 调研**：仅当产品决定扩大免费冗余时，按 Provider 调研文档复核 Gemini/Groq 官方条款与出口可达性，再实现 adapter + 白名单 + 路由；不要同时集成多个未评测平台。
- **用户 Key 完善**：README 鉴权端到端验证；AAD v2 加密迁移；用户 Key 独立配额/状态；Key 保存 probe 限流与脱敏；不支持用户使用付费模型（当前白名单为免费模型）以控制用户额度风险。
- **内容生成恢复策略**：配额恢复后重生成降级模板的仓库，队列优先级、每日数量上限、避免覆盖已有 AI 好内容。

## 7. Phase 6：收尾与发布

- 文档更新：`README.md`/后端/Android 文档中 AI 行为与配置说明；审计文档关联实施状态（可加 changelog 但不修改审计结论）。
- 运行全套测试/构建；后端部署 API 与 Engine Worker（记录版本号）；D1 迁移确认无 pending；生产观测（`/internal/ai/status`）检查 429 分类、缓存命中、队列、模板 fallback 比例、付费关闭。
- 发布 Android 版本（如涉及客户端行为变化），按现有发布流程打包/签名/回滚留档；真机验证 README 翻译缓存/异步恢复/用户 Key。
- 若出现异常按回滚方案恢复旧 Worker 版本/关闭 feature 开关（见下节），不回滚 D1 加法迁移（可在新代码中忽略新表）。

## 8. 回滚策略

| 变更层 | 回滚方式 |
| --- | --- |
| 后端代码 | Cloudflare Worker 版本回滚到部署前版本（记录 API/Engine version id）；保留旧响应兼容字段；环境变量可关闭新 Gateway feature（新增 `AI_GATEWAY_ENABLED`/按 feature 开关，默认逐步开启） |
| D1 迁移 0008 | 仅加法表/列，旧代码可忽略；不执行 `DROP`；若需紧急降级，先回滚代码，保留新表不影响旧查询；迁移前做远程导出/记录 Time Travel 时间点 |
| Android | 旧版本 APK 仍可请求旧接口（响应兼容）；发布新版本保留回滚 APK 包；不强制升级；用户可卸载更新回退；UI 仅增量状态不改现有页面结构 |
| Provider/模型切换 | 路由配置表/环境变量切回原候选；`AI_ALLOW_PAID_MODELS=0` 立即禁止付费；`AI_CONTENT_ENABLED=0`/`AI_ENABLED=0` 可临时关闭内容/全部 AI（基础阅读/首页不受影响） |
| 数据 | 不删除旧 `readme_translations`/`project_contents`；新 job 失败可标记；不覆盖 ready 缓存；回滚后旧流程仍读旧缓存 |

## 9. 测试计划与验收矩阵

> 以下每项均需自动化测试（mock Provider/fake clock/fake D1 内存 DB 或本地 D1）覆盖；标 `[E2E]` 的需要真实 Worker/预览环境或生产只读观测配合。

| # | 场景 | 预期行为/验收标准 | 层级 |
| --- | --- | --- | --- |
| 1 | 主 Provider 正常 | 一次调用成功，写 ready 缓存 + `ai_call_logs` success，返回完整译文/内容；无备用调用 | 单元/集成 |
| 2 | 主 Provider 429 短期限流 | 识别 `rate_limit_short`（解析 message/Retry-After），有限退避（不无限重试）；不累计/不触发长熔断；成功恢复或有限切换免费备用；attempt 记录可审计 | 单元/集成 |
| 3 | 主 Provider 429 日额度耗尽 | 识别 `quota_exhausted`，**不重试**该 Provider；标记 exhausted/resetAt；仅尝试下一个免费候选；无则停止返回兜底/可重试状态；**不调用付费** | 单元/集成 |
| 4 | 主 Provider 401/403 | 不重试，标记 misconfigured/禁用并告警；不累计普通熔断重试；切换免费备用或返回原文/模板 | 单元/集成 |
| 5 | 主 Provider 超时/网络错误 | AbortController/总 deadline 生效；最多一次有限重试；不长时间挂起；记录 timeout；切换或兜底 | 单元/集成 |
| 6 | 所有 Provider 不可用 | 原文/原生中文/模板/已缓存正常展示；基础详情/首页/搜索不受影响；任务进入 retrying/failed 可查询；不产生付费调用 | 单元/集成 + [E2E] |
| 7 | 缓存命中/内容未变化 | 缓存 key 命中时 Provider 调用计数=0；README 内容 hash 不变再次打开/切语言 0 调用；内容指纹命中 0 调用且不调用 GitHub `listRootContents`；命中记录 cache_hit | 单元/集成 |
| 8 | 缓存失效 | README 源 hash 变化生成新 key 并重新翻译；prompt/pipeline 版本升级使旧缓存失效；失败结果不覆盖已有 ready；并发旧 job 迟到写入被 lease/version 拒绝；用户强制重新生成不影响其他用户缓存直到校验通过 | 单元/集成 |
| 9 | 50 并发相同内容 | 只有一个真实 AI job/调用链（mock 计数 1，chunk 数=实际块数）；其余 49 返回 cached/processing/job 状态；无重复计费；无 429 风暴 | 集成/负载模拟 |
| 10 | 不同用户相同内容 | 系统免费通道共享同一缓存/任务只调用一次；用户自有 Key 用户走独立通道但成功结果可写共享缓存，不扣系统额度 | 集成 |
| 11 | 同一用户快速重复 | 同 task_key 去重 + 接口频率限制；无并行重复调用；返回同一 job/缓存；匿名/I P 限流生效 | 集成 |
| 12 | 后台任务失败/Worker 重启恢复 | processing 租约过期被 reap 回 pending/retrying；已成功 chunk 复用不重调；总尝试上限/退避正确；重启后 job 可查询并继续完成 | 集成 + [E2E] |
| 13 | Provider 熔断与恢复探测 | 连续基础设施失败达到阈值开 circuit；并发请求直接走备用/兜底；到期后仅一个 half-open 探测（锁）；成功 closed 恢复路由；失败延长 cooldown；auth/balance 不按普通失败计数；429 short 不造成长熔断 | 单元/集成 |
| 14 | 付费额度保护 | 默认 `AI_ALLOW_PAID_MODELS=0` 时任何情况下无付费调用；免费额度耗尽无付费调用；显式开启+feature 白名单+预算内才调用付费；预算达 70%/90% 告警、100% 硬停；关闭 kill switch 立即停止后续付费调用 | 单元/集成 |
| 15 | README 内容更新重新翻译 | 源更新后新 hash 触发新翻译；旧缓存保留；前端刷新看到新译文；`retry=1`/强制重新生成语义符合（内容未变直接缓存、强制生成有频率限制且校验后切换） | 集成 + Android UI |
| 16 | 用户自有 Key 端到端 | App 登录后 README 请求带鉴权；保存用户 Key 后翻译使用用户通道（mock 断言 Authorization/Key 使用）；不消耗系统额度；用户配额限制/Key 无效处理；Key 脱敏日志、AES AAD 验证 | 单元/集成 + [E2E] |
| 17 | 安全/滥用 | 公开接口 IP/用户限频；匿名创建限频；README Prompt Injection 样本不改变系统行为/输出通过校验；HTML/脚本/危险 URL 在客户端仍被过滤；日志不含 Key/Authorization；内部接口无 Bearer 拒绝；超大 README/chunk 限制生效 | 单元/集成 + 安全用例 |
| 18 | 观测/清理/兼容 | 状态接口显示 provider/feature 用量、短/长 429、队列、预算、quota_source（未知不伪造剩余）；清理不删活跃数据/好缓存；旧客户端/旧响应字段仍可解析；后端原有 97+ 测试全通过、typecheck 通过；Android 单测/构建通过 | 集成/回归 |

## 10. 风险与缓解

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| D1 写入并发/延迟（job 队列、计数） | 高并发下 SQLite 锁等待或写入放大 | 限制单 job tick 数量；原子 `UPDATE ... RETURNING`/`INSERT OR IGNORE`；D1 计数器批量/节流；避免每请求高频写；必要时对公共读走缓存；监控 D1 查询时间 |
| Worker 执行时间/子请求限制 | 整篇翻译/长任务被平台终止、状态不一致 | 分块 checkpoint、每 tick 限时处理、job lease/续租/reap；不依赖单次请求完成整篇；异步状态接口 |
| 免费额度政策/模型可用性变化 | 免费模型下线/限流调整/需付费 | Provider 注册表带 verifiedAt/可禁配；错误分类快速降级；不把单一 Provider 作为唯一可能；付费默认关闭 |
| 免费共享账户配额耗尽（CF neurons） | 翻译备用与内容生成互相挤占 | 按任务独立日配额/优先级；内容/翻译模型换成低价模型；配额状态隔离与告警；不把翻译备用当无限免费 |
| 熔断误判/恢复风暴 | 正常请求被拦或恢复时雪崩 | 错误分类不把 auth/bad_request/短限流混入长熔断；half-open 单飞探测；指数冷却；监控 circuit 原因分布 |
| 队列被滥用/积压 | 额度消耗、延迟增加 | IP/用户限流、task_key 去重、队列上限/优先级、单 job 上限、匿名请求不无限入队、告警 |
| 迁移/兼容回归 | 旧客户端/旧数据失效 | 加法迁移、保留旧响应字段/旧表、feature flag 灰度、先本地/预览测试、生产备份与版本回滚；不改与 AI 无关模块 |
| 用户 Key 安全 | 密钥泄露/跨用户重放/滥用 | 服务端加密 + AAD v2 + 脱敏日志 + PUT 限频 + 独立配额 + UI 明示；不支持前端保存 Key |
| 付费误触 | 产生费用 | 默认 kill switch=0；路由层显式分层不串联；独立预算硬停；mock 测试断言零付费调用；审计日志单独记录付费调用 |
| 架构过度复杂/工期膨胀 | 维护成本、引入 bug | 复用现有 D1/Cron/Guard 结构；不引入 Queues/DO/新框架；每阶段可独立交付与回滚；先 P0 止血再 Gateway 渐进替换 |

## 11. 决策点（需评审确认）

1. 是否同意默认 `AI_PROVIDER=auto` 下内容生成改为“低价免费 Workers AI 模型”（具体模型由评测决定）并保留当前 `qwen3.8-27b` 作为可配置备选？
2. 模板 fallback 是否继续自动 approved（当前 0.25 阈值覆盖模板 0.3）？建议模板与 AI 区分展示/发布策略并配额恢复后补生成。
3. README 翻译首次未命中时，旧客户端短等待窗口设多少（建议 8–10s，与 OkHttp 20s 超时留余量）？新客户端是否默认走 `async=1` 立即返回原文+job 轮询？
4. 公开未登录用户是否允许触发 README 翻译（若允许，需接受匿名限流/队列成本；若只允许登录/用户 Key，可进一步保护免费额度，但可能影响当前未登录阅读体验——建议保留但加 IP/仓库级限流与每日/并发上限）。
5. 是否授权 Phase 5 做 Gemini/Groq 可达性与免费条款验证（仅调研/可选，不默认集成）？
6. 付费应急通道（DeepSeek）是否继续保留为“默认完全禁用、仅人工显式开启+预算硬停”的候选？
