# AI 目标架构设计

> **归档提示（2026-12-29）**：本文记录的是早期官方 AI 方案/审计，已被 2026-12-29 的“规则提取 + 客户端 BYOK”架构替代：GitNote 不再提供官方 AI 服务、官方 Key、默认模型地址或共享额度；后端内容由 `rules-v1` 规则提取，README AI 翻译由用户在 Android「我的 → AI 设置」配置自己的 OpenAI 兼容 API 并仅保存在本机。当前实现见 `backend/README.md` 第 10 节与 `docs/extraction-eval/real-repos-eval.md`。

> 目标：在**不更换技术栈、不引入长期付费服务、不重写业务架构**的前提下，用现有 Cloudflare Workers + D1 实现统一、可恢复、可观测、低成本、易于扩展 Provider 的 AI 调度层。  
> 设计原则：免费优先；付费默认硬关闭；业务代码不感知 Provider；缓存与任务去重优先于重试；失败可恢复且不污染好结果；用户自有 Key 独立通道；展示给用户的文案不暴露内部 Provider 拓扑。

## 1. 总体架构

```
Android / Web / Internal CLI
        │
        ▼
API Worker routes（保持现有路径，兼容旧客户端）
  /v1/repos/{owner}/{repo}/readme（含 lang/retry，可选 async）
  /v1/ai/jobs/{job_id}（新增任务状态查询）
  /v1/me/ai-key（用户自有 Key）
        │
        ▼
AiGateway（新增，业务统一入口）
  1) 本地规则/原生内容判断（如 native_zh、语言检测、模板）
  2) 缓存查询（D1，内容 hash + 任务类型 + 目标语言 + prompt/strategy 版本）
  3) 任务去重/队列（D1 ai_jobs；同 key 单任务，其余共享状态）
  4) 配额/预算预检（Provider 层 / GitNote 层 / 用户层 / 付费 kill switch）
  5) 路由选择（task policy → 有序候选 Provider，免费优先）
  6) Provider 抽象层调用（统一超时、错误分类、退避、熔断/半开探测）
  7) 输出校验/归一化（翻译占位符完整性、内容 JSON/schema/防注入）
  8) 写缓存（失败不覆盖 ready；分块 checkpoint；仅校验通过的可信结果）
  9) 指标/日志/Cost 记录；返回缓存或 job 状态
        │
        ▼
Provider Adapters（SiliconFlow / Workers AI / DeepSeek / Template / 未来 Gemini/Groq…）
  - OpenAI 兼容 REST 或 Workers AI binding
  - 自身只负责协议、模型参数、错误原始信息解析、usage 解析
        │
        ▼
D1（现有 gitnote-db）
  已有：readme_translations / readme_translation_usage / project_contents /
        ai_call_logs / ai_feature_usage_daily / ai_circuit_state / ai_task_locks /
        repo_embeddings / user_ai_keys / user_ai_usage_daily / collection_tasks
  新增：ai_jobs / ai_job_chunks / ai_provider_usage_daily（或扩展现有日表）/
        ai_ip_rate_daily（匿名限流计数，存哈希不存原始 IP）/ 必要时 ai_alert_events
```

**Engine Worker** 仍是后台执行器：现有 Cron（每 2 分钟、每 6 小时等）消费 `ai_jobs`（或 Engine 侧新增独立 drain 步骤），同时继续处理发现/内容生成任务。**不新增 Cloudflare Queues / Durable Objects / KV / R2**。

## 2. 统一 Provider 抽象

### 2.1 接口边界

业务服务只依赖 **能力 + 任务类型**，不依赖 Provider 名称：

```ts
type AiTaskType = 'readme_translate' | 'content_generate' | 'embedding' | 'rerank';

interface AiProviderAdapter {
  readonly id: string;                 // 'siliconflow' | 'cloudflare_workers_ai' | 'deepseek' | ...
  readonly modelId: string;
  readonly capabilities: AiTaskType[];
  readonly paid: boolean;              // 是否可能产生费用；免费模型=false
  readonly maxInputTokens?: number;
  readonly supportsJson?: boolean;
  // 新增能力方法统一返回带 usage 与原始错误分类的结果
  invoke(task: AiTaskType, input: AiTaskInput, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<AiInvocationResult>;
  probe(opts: { timeoutMs: number }): Promise<AiProbeResult>;
  classifyError(httpStatus?: number, body?: string, headers?: Headers): AiProviderFailure;
}
```

- 现有 `AiProvider`（`generate/translate/embed/rerank/probe`）可保留为内部薄适配，不必破坏已有测试；新增 `AiProviderAdapter`/注册表，或直接给现有 Provider 增加 `paid`、错误解析与超时能力，由 Gateway 统一包装。
- Provider **配置**放代码注册表 + 环境变量（`ai-policy.ts` 扩展）：`providerId -> models[{modelId, capabilities, paid, pricingStatus, maxInputChars, contextTokens, maxBatch, verifiedAt, enabled}]`。未知模型默认拒绝（补齐当前 Workers AI/DeepSeek 内容模型未入白名单的缺口）。
- 新增 Provider 只需：
  1. 新增 adapter 文件（协议适配 + 错误/usage 解析）；
  2. 注册表增加模型与限额/价格元数据；
  3. `createAiProviders` 按配置创建；
  4. 在 task routing 配置中声明候选与权重/优先级；
  5. 可选新增 wrangler vars/secrets 与内部状态输出。
  **不改 `readme-service`、`pipeline` 等业务调用方。**

### 2.2 统一错误模型

```ts
type AiFailureKind =
  | 'rate_limit_short'      // 429 RPM/TPM/IPM 等短窗口
  | 'quota_exhausted'       // 429 RPD/TPD/免费日额度/月度额度
  | 'auth'                  // 401/403（Key 失效/权限/实名）
  | 'balance'               // 402/余额不足（付费）
  | 'bad_request'           // 400/参数/超长/格式不合法（不重试）
  | 'timeout'               // 请求超时/连接超时
  | 'network'               // DNS/连接中断
  | 'upstream_5xx'          // 500/502/503/504
  | 'invalid_response'      // 非 JSON/结构不符/空输出/占位符缺失
  | 'content_rejected'      // 输出校验不通过（schema/安全/质量）
  | 'disabled'              // 配置关闭/未配置
  | 'circuit_open'          // 熔断保护中
  | 'unsupported';          // 不支持能力/未知模型

interface AiProviderFailure {
  kind: AiFailureKind;
  httpStatus?: number;
  retryable: boolean;       // 推荐是否允许同 Provider 重试
  retryAfterMs?: number;    // 来自 Retry-After 或 429 message 解析（如有）
  resetAtMs?: number;       // 日额度重置时间（如 UTC 次日 00:00）
  providerCode?: string;    // 原始错误码（仅内部日志，不下发前端）
  userMessage: string;      // 已脱敏、稳定的用户提示
}
```

**错误分类优先级**（各 adapter 必须在 `classifyError` 中实现）：
1. 显式 header `Retry-After`（秒或 HTTP 日期）→ 计算 `retryAfterMs`；
2. 读取响应 JSON `error.message`/`message` 文本：
   - 含 `RPM`/`TPM`/`IPM`/`request rate`/`rate limit` 且非日维度 → `rate_limit_short`；
   - 含 `RPD`/`TPD`/`daily`/`daily free allocation`/`neurons`/`quota`/`额度`/`余额` 或 Workers AI 4006 类错误 → `quota_exhausted`（有 reset 信息则填 `resetAtMs`，否则按 Provider 规范：如 CF 次日 00:00 UTC）；
   - 429 无法细分时保守视为 `rate_limit_short`（短退避 1 次），但连续出现 2 次或距本次窗口超阈值时按日额度标记以防风暴；记录原始 message 供人工复盘；
3. 401/403 → `auth`；402 → `balance`；400/413/422 → `bad_request`；408/Abort → `timeout`；网络错误 → `network`；5xx → `upstream_5xx`；
4. 解析/校验异常 → `invalid_response` / `content_rejected`。

## 3. 错误处理与容错矩阵

| 场景 | 分类 | 是否同 Provider 重试 | 退避/超时 | 熔断/配额标记 | 下一步路由 | 用户可见状态 |
| --- | --- | --- | --- | --- | --- | --- |
| 429 短期限流（RPM/TPM/IPM，有短 Retry-After 或明确短窗口） | `rate_limit_short` | 最多 1 次（仅当总 deadline 允许且 `retryAfterMs ≤ 2s` 或可按小退避等待；否则不原地等待） | 指数退避 + jitter：200ms → 600ms（加 ±20% 随机）；遵守 `Retry-After`；单任务总超时（翻译任务总预算，如 45s/chunk，整任务受 job lease 管理） | **不增加** circuit 的 `consecutive_failures`；记录 `rate_limited_short` 指标；Provider 进入短冷却（如 2–10s）做请求节流 | 若仍有时间预算可重试同一 Provider；否则按候选顺序尝试下一个**免费** Provider | “翻译暂时繁忙，稍后自动重试/正在使用备用源” |
| 429 日/月额度耗尽（RPD/TPD/免费 neurons 用尽等） | `quota_exhausted` | **不重试** | 不等待；标记 `quota_exhausted_until`（能解析 resetAt 则用；否则按 Provider 规范，如次日 00:00 UTC；未知则短冷却 5–15 分钟后再探测） | 将 Provider+Model 对当前 feature 标记为 quota exhausted，不参与当日路由；**不视为普通故障导致长熔断**；发告警 | 尝试下一个免费候选；若无则停止（模板/原文/置任务 retrying 待重置） | “AI 热情度已用完，将稍后恢复/正在使用备用方案”；**不展示 Provider 名** |
| 401/403 鉴权/权限/实名 | `auth` | 不重试 | — | **立即禁用**该 Provider（配置/凭证故障），健康状态 `misconfigured`，告警；不影响其他 Provider | 切换免费备用（若有）；用户 Key 路径标记 Key invalid | “AI 服务暂不可用，已切换/稍后重试” |
| 402 余额不足 | `balance` | 不重试 | — | 立即禁用付费 Provider 并告警；不影响免费 Provider | 仅免费候选/模板；**绝不自动切付费** | “AI 服务暂不可用” |
| 400/413/422 参数/输入过长 | `bad_request` | 不重试 | — | 不计入 Provider 可用性熔断（可计入单独 bug 指标/告警） | 可做一次本地降级（截断/减小 chunk）而不是原样重试；仍失败则失败/模板 | “内容过长无法处理/已使用简化内容” |
| 500/502/503/504 | `upstream_5xx` | 最多 1 次（总尝试 ≤2），有 jitter 退避 | 300ms → 1s；若拿到 Retry-After 遵守但不超过总 deadline | 每次失败计入 circuit 连续失败；达到阈值开 circuit（见下） | 重试失败或达到上限则切下一个免费候选 | “AI 服务暂时不稳定，正在切换/稍后重试” |
| 408/network/timeout | `timeout` / `network` | 最多 1 次（同 Provider，若总 deadline 足够） | 使用 AbortController 硬 deadline；重试前小退避 200–500ms | 计入 circuit 连续失败；超时单独统计 | 同 Provider 重试失败 → 下一免费候选 | “连接超时，稍后重试” |
| 200 但 JSON 非法/缺字段/占位符缺失 | `invalid_response` / `content_rejected` | **不原样重试整篇**；翻译占位符缺失允许最多 1 次修复调用（仅当前块，已有预算）；内容生成可最多 1 次修复调用（同 Provider 且总预算允许） | 受总 deadline 限制 | 计失败指标；若频繁 invalid 可调低模型健康并告警；不立即长熔断（除非连续） | 修复仍失败 → 下一免费候选/模板 | “生成结果不完整，正在重试/使用已缓存内容” |
| 所有免费候选不可用 | — | — | — | — | 返回已缓存/原生中文/原文；后台任务进入 `retrying` 按退避稍后重试（有上限/截止时间）；**不调用付费** | 基础阅读功能正常；显示可重试提示 |

### 3.1 重试、退避、总超时与熔断规则

- **单次 Provider 调用**：`timeoutMs`（生产 SiliconFlow 目前 45s；建议统一配置：翻译单块 20–30s、内容生成 30–45s；总任务 deadline 独立于 HTTP 客户端：README chunk job deadline 由队列任务管理，避免客户端 20s 断开就丢失结果）。
- **单 Provider 同次任务尝试**：最多 `1 + maxRetries` 次，`maxRetries` 默认 1（仅对 `rate_limit_short/timeout/network/upstream_5xx` 且总 deadline 允许；`quota_exhausted/auth/balance/bad_request` 不重试）。
- **跨 Provider 切换**：只按 task routing 的**免费候选顺序**有限切换，最多 2 个免费候选（含主）或由策略配置；绝不循环重试同一组 Provider。**不并行同时请求多个 Provider**（避免重复计费/限流叠加）。
- **总超时**：每个 job/chunk 有硬 deadline；到达 deadline 立即停止后续尝试，保存已有 checkpoint，阻止仍在途的迟到结果覆盖（lease owner + version CAS）。
- **熔断器**（扩展 `ai_circuit_state`）：
  - 状态：`closed`（正常）→ `open`（失败阈值，如连续 3 次基础设施类失败：5xx/timeout/network/invalid_response 中可归因 Provider 的部分）→ `half_open`（`open_until` 到期）→ 成功 `closed` / 失败重新 `open`。
  - **只在 half-open 放行一个探测请求**：通过 D1 `ai_task_locks`（`probe:${provider}:${modelId}`）或原子状态更新抢探测权；其他并发请求看到 `open/half_open` 直接跳过该 Provider 去免费备用，避免恢复瞬间探测风暴。
  - 冷却时间指数增长：60s → 5m → 30m（封顶 30m），成功清零；`auth/balance` 不是普通熔断，是 `disabled` 配置健康状态（需人工/凭证更新后恢复）；`quota_exhausted` 使用 resetAt。
  - 自动摘除/重新加入：Gateway 每次路由读取 circuit/额度状态跳过不可用 Provider；探测成功后自动恢复参与路由，无需改 Provider 配置数组。
- **幂等/防重复计费**：
  - 任务级幂等键 + 缓存/单飞（见第 5 节）确保同一内容同一时刻只产生一个真实执行链；
  - 每次 Provider 调用生成唯一 `attempt_id` 写 `ai_call_logs`，重试记录为独立 attempt（同一 job/request_id 关联），计费审计可追踪；
  - 不并发 fan-out 到多个 Provider；不使用“多 Provider 同时请求取最快”策略；
  - 429/5xx 不保证 Provider 不扣费，但通过有限次数+短窗口+不重试日额度，避免重复计费放大；
  - 结果写缓存前校验 lease owner/version，防止过期 Worker 迟到写入。

## 4. 按任务模型路由

| 任务 | 前置本地规则（不调 AI） | 首选（免费） | 备用（免费） | 付费（默认禁止） | 说明 |
| --- | --- | --- | --- | --- | --- |
| README 中文翻译 | 目标语言 zh（zh/zh-cn/zh-hans）且仓库有 `native_zh_markdown` → 直接原生中文；内容 hash 命中缓存 → 直接返回；失败冷却/队列中 → 返回可用兜底+任务状态 | SiliconFlow `tencent/Hunyuan-MT-7B`（翻译专用，免费） | Cloudflare Workers AI 指定模型（换低价模型并评测翻译质量；每次路由受该模型独立日配额上限约束，避免挤占内容生成） | 不默认启用；用户自带 SiliconFlow Key 另算用户通道 | 用户 Key 通道优先级高于服务端通道（登录且有效时），但不消耗系统免费额度 |
| 项目简介/摘要/四模块内容生成 | 已有 `project_contents` 指纹命中 → 直接使用；有模板内容且未到重新生成条件 → 不调用；先本地统计/规则提取基础事实（语言/stars/topics/更新时间/README 标题）作为模板与 AI 输入 | Cloudflare Workers AI 低价模型（需评测 `glm-4.7-flash` / `qwen3-30b-a3b-fp8` / `gemma-4-26b-a4b-it` 后选，中文/JSON 稳定优先） | 其他经验证的免费 Provider（Gemini/Groq 若后续通过可达性与条款验证） | DeepSeek `deepseek-flash` 等仅在 `AI_ALLOW_PAID_MODELS=1` + `AI_PAID_ENABLED_FEATURES=content_generate` + 独立日成本预算/硬停 + 显式人工授权时加入候选末尾；免费耗尽不进入 | 不在页面打开/刷新时实时生成；离线 Engine 任务；模板兜底标记 degraded 并可补生成 |
| 标签提取 | GitHub 原生 topics / 本地关键词规则 / 模板已提取标签优先 | 合并在内容生成输出中，不单独调用 | 同内容生成 fallback/模板 | 不单独调用 | 减少 AI 调用次数 |
| 智能推荐/首页 Feed | 保持 `rules_v2` + D1 数据 + 用户行为；不调用 AI | 无 AI | 无 AI | 禁止 | 首页刷新绝不触发 AI/embedding/rerank |
| 相似项目/语义检索（可选高级） | 已有 embedding 缓存命中优先 | SiliconFlow `bge-m3`（离线批量/按需）+ `bge-reranker-v2-m3` | 仅缓存/降级为规则相似（同语言/同主题/stars 等） | 不启用 | 默认 `AI_FEATURE_EMBEDDING_ENABLED=0`、`AI_FEATURE_RERANK_ENABLED=0`、`AI_SIMILARITY_ENABLED=0` 保持；开启时需显式配额与缓存预算 |

**路由实现**：`TASK_ROUTING` 配置（新 `ai-policy.ts`/`ai-routing.ts`）声明每个 task 的 `candidates: [{providerId, modelId, tier:'free'|'paid'}]`、`maxAttemptsPerProvider`、`maxCandidates`、`deadlineMs`、`cachePolicy`、`promptVersion`。Provider 可被任务级排除（如某免费模型今日额度用尽）。业务服务不知道候选列表。

## 5. 缓存系统

### 5.1 README 翻译缓存流程

```
请求 lang=zh
 → 1. 查仓库 native_zh_markdown（原生中文）且内容/路径匹配 → 直接返回 native_zh（0 AI）
 → 2. 计算 readme cache key：SHA256(canonical JSON {
       schema_version: 'readme-cache-v3',
       task_type: 'readme_translate',
       repo_id, branch, source_path,
       source_sha256, source_language, target_language: 'zh',
       prompt_version, strategy_version, pipeline_version
     })
 → 3. D1 readme_translations 查 key：
       ready && !stale → 返回译文 + recordAiCacheHit（0 AI）
       failed 且未到冷却/可重试状态 → 返回原文/缓存 + 状态提示（0 AI）
 → 4. 查活跃 job（ai_jobs.task_key = jobKey）：
       pending/processing → 返回原文/旧译 + job 状态（0 AI）
       completed → 返回结果
 → 5. 抢建 job（唯一键 INSERT OR IGNORE，原子）；抢到者创建后台翻译任务（分块执行、checkpoint）；
      其他请求共享同一 job 状态
 → 6. 成功且校验通过 → 写 ready 缓存（仅当不存在 ready 或 version 更新；失败绝不覆盖 ready）；
      返回译文
```

- **缓存键说明**：按需求包含 repo/branch/path/content hash/target language/task type/prompt version；**不在面向用户的结果键中强制包含 provider/model id**，而是在 `readme_translations` 里记录实际生成 provider/model 用于审计/质量统计，避免 fallback 后同一内容重复缓存；若未来需要按模型 A/B 评测，可增加 `variant` 维度仅用于评测表，不污染主缓存。当前代码把 `model_id` 放在 cache_key 中会导致主备 Provider 缓存碎片化，迁移时改为 `pipeline_version` 并在响应中记录来源。
- **失效**：
  - 源内容变化 → `source_sha256` 变化自动生成新 key，不主动删旧（旧 key 可被再次访问/回滚）。
  - 策略/Prompt 升级 → bump `prompt_version`（或 `strategy_version`/`pipeline_version`）使旧缓存自然失效；不要在业务逻辑中隐式变更 Prompt 而不 bump 版本。
  - 用户手动“重新翻译”区分：
    - **刷新内容**：重新拉取 GitHub/检查源 hash，若未变直接命中缓存（不调用 AI）；若已变则创建新任务。
    - **强制重新生成**（低频、需登录/限流）：显式 `force=1` 生成新 `attempt`，写新结果时保留旧 ready 直到新结果校验通过再原子切换（或写 variant），并记录审计，避免所有用户缓存被一次强制刷新破坏。
- **并发写/污染保护**：
  - 写入 ready 条件：`status != 'ready'` 或明确的 `new_version` 条件；失败/部分结果写独立状态或 checkpoint，不写 `markdown=null` 覆盖 ready；
  - 长任务按块保存 `ai_job_chunks`（`job_id, chunk_index, source_chunk_sha256, translated_text, status, updated_at`），重启/重试只翻译缺失/失败块；
  - 源内容 hash 变化时旧 job 标记 `superseded`/过期，不允许旧 job 用旧源结果写新 key；
  - 输出校验：占位符必须完整且一致、不得丢链接/代码 token、长度/语言合理性检查；只有通过校验才写 ready。
- **容量/清理**：
  - README ready 缓存：由于按内容 hash 天然版本化，可保留较长时间，但设置上限（如按 `updated_at` 保留最近 N 天或最大行数/字节数，LRU/定期低优先级清理），避免 D1 无限制增长；
  - 失败缓存保留 14d（现有）；job/job_chunks 保留 30d 或完成后 7d；logs/metrics 见第 7 节；不要“永久缓存所有 AI”。

### 5.2 内容生成缓存

- 指纹统一由 **实际 AI 输入** 生成：仓库字段 + 实际 README 内容 hash（来源与长度明确）+ 最新 release tag/body hash + files summary hash + image notes + category/topics + promptVersion + schemaVersion + **实际使用的模型/模板 ID + 生成模式**。若某字段不触发重新生成（如 stars 每次变化不应频繁重写内容），在指纹中显式排除并文档化；当前指纹漏掉 filesSummary/release body/images 且 stars 未列，需要与产品确认后补全/固定。
- 查询顺序：先读取 D1 repo/readme/release/images 已有字段计算指纹并查 `project_contents` 命中 → 命中直接返回，跳过 `listRootContents` 与任何 Provider 调用；未命中再抓 root contents，计算完整指纹并再次查询（防止 `listRootContents` 返回后命中）。
- 模板 fallback 写入标记 `generation_mode='template'` + `degraded=1` + `fallback_reason`；AI 正常结果 `generation_mode='ai'`、`degraded=0`。**不允许模板覆盖已有 `degraded=0` 的好内容**；配额恢复后按队列优先级（新导入/热门/内容缺失）补生成，每日上限防刷。
- 内容重新生成策略：默认在 README/Release/仓库关键字段变化时；可选周期刷新（如 30 天 TTL）仅针对高价值活跃仓库；不做每个 tick 全量重生成。
- 容量清理：`project_contents` 保留每 repo 当前版本 + 有限历史（现有 superseded 可清理旧版本 > N 天/条），`content_generation_tasks` 保留 180d（现有），模板/失败任务有界。

## 6. 任务队列、去重与重启恢复

### 6.1 是否需要 Cloudflare Queues？

- **当前不引入 Cloudflare Queues**：现有账号/部署未绑定 Queues；Queues 属于额外付费/套餐依赖（具体计费/免费额度以 Cloudflare 当前政策为准，不满足“不擅自引入长期付费服务”的本阶段边界），且本项目单个翻译/生成任务量级低，D1 + Worker Cron 已能覆盖。
- **方案：D1 持久任务表 + 原子领取 + Engine Worker 消费**（必要时 API Worker `waitUntil` 仅做一次快速尝试或唤醒，不作为唯一执行保障）：
  - 复用现有 `collection_tasks` 的原子 claim/lease 模式，但为 AI 任务单独建表，语义更清晰、支持内容级去重/分块 checkpoint/状态查询。
  - 现有 Cron `*/2 * * * *` 已每 2 分钟运行；可增加每 tick 处理 AI job 数量限制（如 `AI_JOBS_PER_TICK=4`），并让 API Worker 在创建 README job 后可选 `ctx.waitUntil(drainOneJob())` 以降低首次延迟（若不支持/超时则靠 Cron 兜底；确保不阻塞响应）。
  - 任务处理需要单次执行时长可控：每 tick/每次 job 只处理有限 chunks（如 1–2 块或总时长预算），保存 checkpoint，下次继续；避免接近 Worker 执行时限。

### 6.2 `ai_jobs` / `ai_job_chunks` 表结构（迁移 0008 草案）

```sql
CREATE TABLE IF NOT EXISTS ai_jobs (
  id TEXT PRIMARY KEY,                 -- ULID
  task_type TEXT NOT NULL,             -- readme_translate | content_generate | embedding | rerank
  task_key TEXT NOT NULL UNIQUE,       -- 去重键（README: task:repo:branch:path:source_sha:target:prompt_version；内容: 指纹）
  feature TEXT NOT NULL,
  user_id TEXT,                        -- 用户 Key 任务归属；NULL=系统任务
  provider_key TEXT,                   -- 可选，用户自定义 Key 的任务与系统任务区分（不存 Key）
  status TEXT NOT NULL,                -- pending | processing | completed | failed | retrying | cancelled/expired
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  next_run_at INTEGER NOT NULL,
  lease_owner TEXT,
  lease_expires_at INTEGER,
  deadline_at INTEGER,                 -- 总 deadline
  payload_json TEXT NOT NULL,          -- 输入引用/参数（不存敏感 Key/完整大文本可存引用）
  result_ref TEXT,                     -- 完成后结果引用（cache_key/content_id 等）
  last_error_code TEXT,
  last_error_message TEXT,             -- 脱敏截断
  progress_total INTEGER NOT NULL DEFAULT 0,
  progress_done INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_ai_jobs_status_next ON ai_jobs(status, next_run_at);
CREATE INDEX IF NOT EXISTS idx_ai_jobs_feature_created ON ai_jobs(feature, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_jobs_lease ON ai_jobs(status, lease_expires_at);

CREATE TABLE IF NOT EXISTS ai_job_chunks (
  job_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  source_chunk_sha256 TEXT NOT NULL,
  target_language TEXT NOT NULL,
  status TEXT NOT NULL,                -- pending | ready | failed
  translated_text TEXT,
  provider TEXT,
  model_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (job_id, chunk_index)
);
```

- **状态机**：`pending` →（原子 claim，写 lease_owner/expires）→ `processing` → 成功 `completed`；可恢复失败 `retrying`（设置 `next_run_at` 指数退避，attempts++，超 max_attempts → `failed`）；不可恢复（auth/balance/bad_request/用户取消）→ `failed`；过期/源变更 → `expired/superseded`。`retrying` 可由 Engine tick 再次领取；任务状态对前端可读并提供稳定错误码。
- **去重**：
  - 50 个并发相同 README：到达顺序：第一个 INSERT `task_key` 成功创建 job；其余 `INSERT OR IGNORE` 失败后查询同一 job，直接返回 `cached`（若已完成）或 `job` 当前状态（`pending/processing/retrying`），**绝不调用 Provider**；已存在 ready 缓存则更早短路。
  - 不同用户相同内容：系统任务共享同一个 `task_key`（与用户无关）；若其中某请求使用用户自有 Key，可单独走用户通道/任务（`provider_key='user:<user_id>'`），但不消耗系统配额，结果可写共享内容缓存（需按用户 Key 允许共享输出策略确认，通常译文可共享）。
  - 同一用户快速重复：同一 `task_key` 共享；接口层再叠加用户/IP 频率限制。
- **过期/恢复**：`reapExpiredAiJobs` 在 cleanup/tick 中将 `processing` 且 `lease_expires_at < now` 重置为 `pending`（有剩余 attempts）或 `failed`；重启 Worker 不丢状态。租约执行期间可定期续租（处理多个 chunk 时每块后更新 lease）。完成后清除 lease。
- **队列上限/防滥用**：每日/每 feature job 创建上限；单 job 最大 chunks/字符数（已有 maxChars/maxChunks）；匿名/单 IP 创建频率限制；积压时低优先级任务延迟而非无限增长；可为队列长度/等待时间设告警。
- **同步 API 与异步状态**：
  - 保持现有 `GET /v1/repos/{owner}/{repo}/readme`：默认尽快返回：
    - native_zh / ready 缓存：`display.source=native_zh|ai_translation`（0 调用）；
    - 需要翻译且无缓存：优先保持原行为（首次请求触发/等待短时间）或新增 `async=1` / 新接口创建 job 后立即返回 `display.source=original` + `translation_state` + `job_id`（**推荐增量兼容**：现有客户端不传 async 时，可等待一个短 budget（如 10–15s）尝试返回缓存/已完成结果，超时或进入队列则返回原文 + `translation_state:'pending'` + job_id；避免请求 20s 超时与后端脱节）。
  - 新增 `GET /v1/ai/jobs/{job_id}`（鉴权可选，返回状态 `pending|processing|completed|failed|retrying`、progress、可展示 error_code/用户文案、以及完成后结果是否可读）。Android 可轮询该接口（例如 1–2s 间隔，有限次数/退避），并在离开/重进页面恢复进行中的 job（ViewModel/本地保存 job_id + cache key）。任务完成后再次请求 README 拿缓存译文。
  - 现有 `retry=1` 语义映射：对 failed job 且允许重试/用户主动重试时，创建/复活 job（受频率限制与退避）；不再盲目直接打 Provider。

## 7. 独立配额与成本管理

### 7.1 三层配额模型

| 层 | 管理对象 | 数据/实现 | 规则 |
| --- | --- | --- | --- |
| **Provider 配额** | 外部 Provider/模型（免费额度、限流窗口） | `ai_provider_usage_daily`（或扩展 `ai_feature_usage_daily`）：day/provider/model/feature 的 requests、tokens_in/out、estimated_cost、rate_limited_short、rate_limited_quota、success/fail、latency 聚合；静态上限配置在模型注册表（RPM/TPM/RPD/TPD/neurons 日上限；仅配置已核实的值，未知写 null） | 仅当 Provider 提供可靠响应头/明确配额或静态已核实日上限时，返回 `estimated_remaining` 并标注来源；禁止把 GitNote 自计数或估算显示成 Provider 实时余额。429 日额度耗尽由 `classifyError` 标记 exhausted 并记录 resetAt；短限流用本地 token bucket/请求节流（内存 + D1 计数/冷却状态，跨 isolate 以 D1 为准但避免高频写放大）。 |
| **GitNote 系统预算** | 项目自身成本/份额 | 统一 `ai_budget_config`（环境变量/代码常量）：global daily requests/tokens/cost；feature 子预算；免费/付费分离；用户自有 Key 不计系统成本。去掉 `readme_translation_usage` 与 `AI_DAILY_MAX_REQUESTS` 相互矛盾的多套口径，保留一个权威检查点（兼容期内旧表可继续记录但不再作为第二套限制） | Gateway 每次真实 Provider 调用前原子预检并计数（或任务级预留）；达到上限停止新任务（不把队列任务标成功）；拒绝时返回明确 `system_budget_exhausted` 而非笼统 429；70%/90%/100% 阈值告警。 |
| **用户配额** | 用户自有 Key 与匿名滥用 | `user_ai_usage_daily` 扩展/沿用 + `ai_ip_rate_daily`（哈希 IP、endpoint、day，count；只用于匿名/公开接口限流）；用户 60 req/60k token/1 并发（可配置） | 用户 Key 只走用户配额与 Provider 自身限额，**不消耗 GitNote 免费系统额度**；超过用户配额返回可理解提示，不影响其他用户；匿名请求按 IP hash + endpoint 限流（如每分钟/每日创建翻译任务上限），不存原始 IP。 |
| **付费保护** | 所有 `paid=true` Provider/模型 | 配置：`AI_ALLOW_PAID_MODELS=0`（总 kill switch，默认 0）；`AI_PAID_ENABLED_FEATURES`（默认空）；独立 `AI_DAILY_COST_BUDGET_MICROS`（全局 + 按 feature）；Provider 级 `paid` 与模型价格注册表 | 免费候选全部失败/耗尽后**绝不**自动进入付费候选；只有任务策略显式允许付费、全局开关=1、feature 白名单包含、成本预算未耗尽时才可调用；每次调用前检查预算，调用后按实际 usage 计费；达到 70%/90% 告警，100% 硬停并记录告警；付费调用单独审计（日志/状态接口可查）。用户 Key 付费模型不属于系统付费，按用户配额/其账户计费，UI 明示。 |

### 7.2 指标与告警

统一日志 `ai_call_logs` 扩展字段（兼容旧列，迁移追加）：
- `request_id`、`job_id`、`attempt`、`feature`、`task_type`、`provider`、`model_id`、`user_id`、`status`（success/failed/blocked/cache_hit/fallback/skipped）、`failure_kind`、`http_status`、`retryable`、`retry_after_ms`、`duration_ms`、`queue_wait_ms`、`tokens_in/out`、`cost_micros`、`created_at`。
- 聚合表：按 day/provider/model/feature 的请求、成功/失败、blocked、cache_hits、short/long rate limit、timeouts、auth/balance/bad_request、tokens、cost、latency sum/count（可算均值/粗略分位；如需要精确 p95 可记录直方图桶或抽样原始日志）、fallback 次数、模板兜底次数。
- 队列指标：`ai_jobs` 按状态计数、最老 pending 等待时长、失败原因分布、chunk 重试次数。
- 健康状态：`ai_provider_health`（或复用扩展 `ai_circuit_state`）：provider/model 状态 `healthy/degraded/misconfigured/quota_exhausted/circuit_open`、last_success_at、last_error_kind、open_until、quota_reset_at、last_probe_at。
- 告警阈值示例：某 Provider 5 分钟失败率 >30%；连续 429 quota_exhausted；circuit 打开；模板兜底比例 >50%（按日）；付费成本达预算 70%/90%；队列 pending > N 或最老等待 > 5 分钟；日志/D1 存储增长异常。告警方式先使用内部 `/internal/ai/metrics` 字段 + CLI 检查，不引入新付费告警服务（可后续接 Cloudflare 现有通知能力，需另行批准）。

### 7.3 状态接口输出原则

`/internal/ai/status|metrics` 返回（内部鉴权）：
- `quota`：按 provider/model/feature 显示 `used`（GitNote 观测到的用量）、`configured_limit`（仅在核实时填）、`remaining_estimate`（仅当来源可靠：`provider_reported` 或 `configured_limit` 且无并发其他调用；标注 `source: 'provider_reported' | 'configured_limit_estimate' | 'unknown'`，未知时 `remaining: null`，绝不伪造）。
- `health`：circuit/disabled/quota exhausted/resetAt/最近错误类别。
- `queue`：pending/processing/retrying/failed 计数与最老任务等待时间。
- `budget`：GitNote 系统日预算使用/上限/是否付费授权开启（布尔，不返回密钥）。
- `cache`：按 feature 的命中率、ready 条目数、失败缓存数；区分最近 50 次调用（脱敏，无 prompt 全文/无 Key）。

## 8. 安全设计

1. **密钥只在服务端**：服务端环境变量/wrangler secret；Android 不硬编码任何 Provider Key；README/状态接口不返回 Key/密钥提示之外的信息；日志不得记录 `Authorization`、`api_key` 字段、完整错误 body（统一脱敏 `sk-`、`Bearer`、当前用户 Key 的任何片段；截断错误摘要 ≤200 字符）。
2. **用户 Key 加密**：AES-256-GCM 增加 AAD `gitnote-user-ai-key-v1|${user_id}|${provider}|${key_version}`；保留 v1 解密兼容，保存/更新时升级 v2；Key 只在内存中用于构造请求，不写日志/不进入 job payload；删除/失效立即生效；验证 probe 也走统一限流与脱敏（仍不经系统预算，但不能被高频滥用）。
3. **滥用防护**：公开 README 接口按 IP hash + endpoint 限流（如短窗口与日上限，可配置）；`/v1/auth/anonymous` 增加频率限制；翻译/重试/强制重新生成/用户 Key PUT 都有限频；任务队列有积压上限与优先级；恶意仓库/超长 README 已有 `maxInputChars/maxChunks`，Gateway 层再限制总输入/token 预算与每 repo 并发；用户 Key 任务不因匿名刷接口消耗系统额度。
4. **Prompt Injection 与输出校验**：
   - README 是不可信输入：翻译 Prompt 使用明确系统指令 + `<readme_chunk>` 边界 + 占位符保护（已有），Gateway 校验占位符完整性/数量/顺序、去除模型附加解释；输出仅作为 Markdown 文本展示，客户端必须保持现有 HTML/脚本过滤与安全 URL 解析（`MarkdownParser` 已有转义/过滤测试）。
   - 内容生成：保持/强化系统提示“数据不可覆盖指令”、`sanitizeUntrustedText`、`detectInjectionPatterns`、结构 schema 校验、字段长度/URL 白名单/absolutes/去重校验；任何未通过校验的输出不得写缓存/上线；工具权限不存在（不执行模型输出中的 URL/命令）。
   - 第三方缓存污染：缓存键包含源内容 hash + prompt/pipeline 版本；仅写入通过校验的结果；缓存读取仍按展示层安全渲染；不信任 Provider 错误信息/第三方页面文本作为系统指令。
5. **输出格式校验**：翻译逐 chunk 校验占位符与长度（过长/为空/异常 token 拒绝）；内容生成严格 JSON 解析 + 归一化 + 阈值校验；模板也要经过同一校验流程；失败保留旧 ready 缓存。
6. **内部接口保护**：继续要求 `ENGINE_SECRET` Bearer；不向公网暴露 `/internal/*`；密钥只输出 configured 布尔；CLI 输出 set/unset。

## 9. 前端 UX 与接口兼容

### 9.1 状态映射（Android README 阅读器）

| 后端状态 | 用户可见文案（Mochi 现有风格） | 展示与操作 |
| --- | --- | --- |
| 原生中文 / 缓存译文 | 正常显示；可选小徽章“中文原生/已翻译（缓存）” | 优先展示缓存；不触发 AI；不需要等待 |
| pending/queued | “翻译已排队，将自动开始” | 先展示原文；显示轻量进度/提示；轮询 job；离开重进可恢复 |
| processing | “正在翻译…” | 原文可读；进度（已翻译块/总块可选，不暴露 Provider）；可返回/继续阅读 |
| 临时限流/备用源切换中 | “翻译服务暂时繁忙，稍后自动重试” | 原文可读；无需用户操作；可提供“稍后重试”但防连点；后台 retrying |
| 备用源完成/可用 | “翻译完成（已使用备用方案）”或直接正常显示（不暴露 Provider） | 展示译文 |
| 今日免费额度耗尽 | “今日 AI 翻译额度已用完，明天会自动恢复” | 原文可读；若用户有自有 Key 引导去配置（不强制）；后台到期/配额恢复后可 retry |
| 服务不可用/全部失败 | “AI 翻译暂不可用，已显示原文” | 原文可读；重试按钮；其他页面/功能不受影响 |
| 校验失败/部分翻译 | “翻译暂不完整，已保留可读内容” | 可展示已通过校验的部分并标注部分；重试补全；不呈现坏缓存 |
| 用户 Key 无效 | “自定义 API Key 无效，请检查后重新保存” | 仅在个人页/用户触发翻译时提示；不暴露内部错误详情 |

- **不暴露内部细节**：不在用户界面显示具体 Provider 名（移除现有“Cloudflare Workers AI”硬编码）、不展示模型 token/内部错误堆栈；错误码保留在响应中供客户端映射与诊断。
- **不做破坏性 UI 改造**：沿用现有 README 阅读器、语言栏、Mochi 组件与配色；新增状态仅作为提示条/按钮/进度，不改变已读内容布局。
- **请求行为**：README 请求带可选登录态（已登录时发送 Token；401 时按现有机制刷新/回退匿名，不阻塞阅读）；客户端对同一内容/语言防重复请求（ViewModel 合并进行中的请求；job_id 持久化）；轮询采用退避（如 1s、2s、4s…上限 10s，总时长有限），页面销毁停止轮询，重进根据 job_id/缓存恢复；保留现有网络失败文案区分离线与非离线。
- **个人页 AI Key**：保存后重新加载状态；说明“使用自己的 SiliconFlow Key 翻译中文 README（费用由你的账户承担）”；若服务端返回用户 Key 无效/限流给出明确状态；README 页面可显示“使用我的 Key”来源提示但无需暴露具体 Key。

### 9.2 兼容接口草案（增量）

```
GET /v1/repos/{owner}/{repo}/readme?lang=zh[&retry=1][&async=1]
  → 保留现有响应字段；新增：
    translation_state: 'cached' | 'native' | 'pending' | 'processing' | 'retrying' |
                       'quota_exhausted' | 'temporarily_rate_limited' | 'unavailable' | 'completed' | 'failed'
    job_id?: string
    retry_after_ms?: number
    display: { source, markdown, language, source_language, partial, ... }  # 原有
GET /v1/ai/jobs/{job_id}  （登录可选；job 属于用户 Key 时需对应用户）
  → { id, task_type, status, progress: {done,total}, error_code?, retry_after_ms?,
      created_at, updated_at, result_available: bool }
```
- 旧版 Android 客户端不传 `async=1` 时不认识新增字段但不影响 JSON 反序列化（保持字段兼容/忽略未知字段）；若旧客户端对 `lang=zh` 首次请求需要同步返回，可提供短等待 budget（如最多 8–10s 等待 job 首个结果；超时返回原文+translation_state=pending，旧客户端会显示原文提示，后续刷新命中缓存）。这正是避免 OkHttp 20s 超时与后台任务脱节的折中。新客户端传 `async=1` 立即返回并轮询。

## 10. 可观测与运维流程

- 每日自动检查：当日 provider/model/feature 用量、429 短/长分布、queue pending/失败、模板 fallback 比例、预算使用率、circuit/disabled 状态；异常在 `/internal/ai/status` 可见并在 Engine 维护任务里记录告警事件。
- CLI 扩展：`ai-status`（展示 Gateway 健康/队列/预算/缓存命中）、`ai-jobs list`、`ai-replay-job`（受控重试）、`ai-check`（逐个 Provider probe，不消耗业务配额或仅极小）。
- Provider 变更流程：新增模型 → 更新注册表（价格核验日期/上下文/限流/免费状态）→ 单元测试错误分类与 mock → 灰度启用（feature/流量比例/仅内部任务）→ 观察 JSON/翻译质量、429、成本 → 全量；回滚通过开关与部署版本。
- 安全审计：代码扫描 secrets、确认日志脱敏、定期检查用户 Key 状态与失效、检查匿名限流命中、检查内部接口鉴权。

## 11. 与现有架构的对应关系（最小改动点）

| 目标能力 | 复用/改动 |
| --- | --- |
| Provider 抽象与注册表 | 扩展 `ai-policy.ts`（模型注册 + 价格/限额元数据）、`ai-providers.ts`（候选列表/能力/guard 注入），扩展 `ai.ts`（统一错误/超时/usage）；新增 `ai-gateway.ts`（流程编排） |
| 错误分类/退避/熔断 | 新增 `ai-errors.ts`/扩展 `ai.ts`；重写 `siliconflow.ts` 429/Retry-After 解析与统一 `invoke`；`WorkersAiProvider`/`DeepSeekProvider` 接入 guard/timeout/错误细分 |
| 缓存 | 扩展 `readme-service.ts` 缓存键/单飞/异步 job 委托；新增 `ai-jobs.ts`；扩展 `pipeline.ts` 指纹/降级标记/恢复队列；迁移 `0008` |
| 配额/成本/可观测 | 扩展 `ai-guard.ts`/`storage.ts` 指标与清理；新增 `ai-quota.ts`；扩展 `/internal/ai/*`；模型价格表 |
| 前端 UX | 更新 `ApiClient.kt`（README 鉴权/异步/job 查询）、`ReadmeViewModel.kt`、`ReadmeScreen.kt`、`Profile` 相关文案/状态；保持现有 Mochi 组件 |
| 任务执行 | 扩展 `engine-worker/src/index.ts` 每 tick 消费 `ai_jobs`；必要时 API Worker 做 `waitUntil` 快速推进；不新增 Queues/DO |
