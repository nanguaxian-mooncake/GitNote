# AI Provider 官方资料调研

> **归档提示（2026-12-29）**：本文记录的是早期官方 AI 方案/审计，已被 2026-12-29 的“规则提取 + 客户端 BYOK”架构替代：GitNote 不再提供官方 AI 服务、官方 Key、默认模型地址或共享额度；后端内容由 `rules-v1` 规则提取，README AI 翻译由用户在 Android「我的 → AI 设置」配置自己的 OpenAI 兼容 API 并仅保存在本机。当前实现见 `backend/README.md` 第 10 节与 `docs/extraction-eval/real-repos-eval.md`。

> 调研核验日期：**2026-12-29**（官方页面抓取/检索时间；平台价格、限流与免费政策可能变化，实施前必须按本文“复核要求”重新确认）。  
> 原则：只采纳官方定价页/官方限流文档/官方错误码文档；无法访问的官方页面明确标注“未直接核验”，不编造具体 RPM/TPM/RPD 数字。  
> 说明：免费额度条款与商业使用限制以各平台最新服务条款及模型许可证为准，本文不构成法律意见。

## 1. 候选 Provider 总表

| Provider | 官方入口/兼容接口 | 免费额度（官方口径） | 付费与计费 | 限流/错误特征 | 适合任务 | 当前 GitNote 集成状态 | 结论 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Cloudflare Workers AI | Worker binding `AI` / REST `https://api.cloudflare.com/client/v4/accounts/{account}/ai/run/{model}` | **10,000 Neurons/天**（账户级共享，所有限制 00:00 UTC 重置）；部分模型仅付费可用 | 超出免费额度按 **$0.011 / 1,000 Neurons**（Workers Paid）；模型 neurons 单价不同 | binding 抛错需解析具体原因；REST 有 429/401/403/5xx；绑定调用当前代码无超时；免费分配受限会返回额度相关错误（如 daily free allocation/neurons/4006，代码按字符串识别） | 内容生成主候选（换便宜模型）、翻译免费备用 | 已集成：内容生成唯一默认模型 `@cf/qwen/qwen3.8-27b`；翻译数组第二项但运行时不用；绕过 Guard | **保留**，但需更换内容模型、接入 Guard、加超时与错误细分 |
| SiliconFlow 硅基流动 | OpenAI 兼容 `/chat/completions`、`/embeddings`、`/rerank`；`https://api.siliconflow.cn`（代码可配置 baseUrl） | 定价页显示 `tencent/Hunyuan-MT-7B`、`BAAI/bge-m3`、`BAAI/bge-reranker-v2-m3` 标记免费（2026-12-29 核验）；免费模型有固定限流，**具体数值以模型广场/账户页为准** | 付费模型按 token/调用计费；账户层级（L0–L5）有不同 RPM/TPM；当前代码 `allowNonFree:false` | 限流维度含 **RPM/RPH/RPD/TPM/TPD/IPM/IPD**；**账户级而非单 API Key**，按模型分别限制；429 响应 message 会标识触发的具体限制；错误码：400 参数、401 鉴权、403 权限/可能需要实名、429 限流、500 服务端、503/504 负载 | README 翻译（专用翻译模型）、embedding、rerank | 已集成且是唯一真正被调用翻译 Provider；带 Guard 但 429 不重试；用户 Key 路径存在但 App 未使用 | **首选免费**：翻译/embedding/rerank；必须细化 429、加退避与多候选 |
| DeepSeek 深度求索 | OpenAI 兼容 `https://api.deepseek.com` `/chat/completions`，支持 JSON output | **无免费 API 层级**；需充值/赠金余额 | 官方人民币计价：`deepseek-flash` 与 `deepseek-v4-pro`；缓存命中/未命中、峰谷价不同（见下）；按 token 计费 | 按账户/模型并发限流（官方：flash 2500、pro 500 并发）；超并发返回 429；`user_id` 隔离；非流式有 keep-alive 空行；10 分钟未开始服务端关闭 | 中文内容生成/摘要的**显式付费应急**；模型能力强、1M 上下文 | 已集成 Provider 但默认禁用（`AI_PROVIDER=deepseek` + key + `AI_ALLOW_PAID_MODELS=1` 才启用）；价格硬编码过时 | **默认禁用**；仅审批后显式付费兜底 |
| Google Gemini API | Gemini API（官方文档 `ai.google.dev`；兼容接口需另行确认） | 有 free tier（按项目/模型 RPM/TPM/RPD，需在 AI Studio 查看实时限额）；免费层数据可能用于改进产品（官方口径摘要） | 有付费层按 token 计费 | 配额按项目+模型；429 限流；需考虑国内网络可达性 | 内容生成/翻译的可选免费备用（待验证） | 未集成 | **待验证候选**，首期不直接依赖 |
| Groq | OpenAI 兼容 API；官方文档 `console.groq.com/docs/rate-limits` | 有 free tier（按模型 RPM/RPD/TPM/TPD，组织级所有 Key 共享，具体在 console 查看；无需信用卡——搜索结果官方口径） | 有 Developer/付费层 | 429 限流按模型/组织；官方 Rate Limits 页面当前环境返回 403 | 高速内容生成/翻译备用（待验证） | 未集成 | **待验证候选**，需确认国内可达性、免费条款与中文质量 |
| OpenRouter/Cerebras/其他 | 多为聚合/推理平台 | 部分免费模型/额度，变动频繁 | 付费模型多 | 免费模型常有限速/无 SLA/数据条款差异 | 不建议首期 | 未集成 | **不纳入首期**，避免盲目接入 |

## 2. Cloudflare Workers AI

**官方来源（2026-12-29 访问）**
- 定价页：https://developers.cloudflare.com/workers-ai/platform/pricing/ （页面显示最后修改 2026-12-23）
- 核验到的事实：
  - 每日免费分配 **10,000 Neurons**；所有限制在 **00:00 UTC** 重置。
  - 超出后 Workers Paid 计费 **$0.011 / 1,000 Neurons**。
  - 部分模型需要付费账户才能使用（官方列表含若干新模型，接入前核对模型可用性）。
  - 官方模型单价（每 1M tokens 的 Neurons）示例（2026-12-29 页面）：
    - `@cf/qwen/qwen3.8-27b`：input **40,909**，output **290,909**（当前默认模型，输出单价非常高）
    - `@cf/qwen/qwen3-30b-a3b-fp8`：input 4,625，output 30,475
    - `@cf/zai-org/glm-4.7-flash`：input 5,500，output 36,400
    - `@cf/google/gemma-4-26b-a4b-it`：input 9,091，output 27,273
    - `@cf/openai/gpt-oss-20b`：input 18,182，output 27,273
    - `@cf/meta/llama-3.2-1b-instruct`：input 2,457，output 18,252
- **额度影响估算**（仅按官方单价的算术说明，不代表实际账单）：若一次生成约 2,000 input + 1,000 output tokens，按官方“每 1M tokens 的 neurons”单价计算：`2,000/1,000,000 × 40,909 + 1,000/1,000,000 × 290,909 ≈ 81.8 + 290.9 = 372.7` neurons/次；10,000 neurons/天约可支撑 26 次（未计账户内其他 Workers AI 调用）。若换 `glm-4.7-flash`，约 `11 + 36.4 ≈ 47.4` neurons/次，约 210 次/天。**这是基于官方单价的估算，实际以 Cloudflare 用量页为准。**
- **能力/限制**：Workers AI 提供 messages 风格 binding 接口；当前 GitNote 通过 Prompt 要求 JSON 并 `extractJsonObject` 解析，没有使用 JSON Schema/工具调用；不同模型中文与 JSON 稳定性需评测。`qwen3.8` 在代码里设置 `reasoning_effort:'low'` 以控制 token 预算。
- **当前集成问题**：绑定调用路径无超时、无 Guard、错误全归类 `upstream`；免费额度是 Cloudflare 账户级，与账户其他 Workers AI 使用共享；`qwen3.8-27b` 输出单价高是当前内容生成 429/额度失败的直接因素之一。
- **复核要求**：上线前在 Cloudflare 控制台核对账户当前剩余 neurons、模型可用性与单价；对比 `glm-4.7-flash` / `qwen3-30b-a3b-fp8` / `gemma-4-26b-a4b-it` 在 GitNote prompt 上的 JSON 合法率、中文质量、延迟后再切换。

## 3. SiliconFlow 硅基流动

**官方来源（2026-12-29 访问）**
- 限流文档：https://docs.siliconflow.com/cn/userguide/rate-limits/rate-limit-and-upgradation
- 错误码文档：https://docs.siliconflow.com/cn/faqs/error-code
- 定价页：https://siliconflow.cn/pricing （2026-12-29 抓取确认 `tencent/Hunyuan-MT-7B`、`BAAI/bge-m3`、`BAAI/bge-reranker-v2-m3` 标记免费；页面为动态渲染，具体以登录后模型广场为准）
- 模型广场：https://siliconflow.cn/models
- 核验到的事实：
  - 限流指标包括 RPM（每分钟请求）、RPH、RPD、TPM、TPD、IPM/IPD；**按账户而非单个 API Key 统计**；不同模型分别有限流；免费模型限额固定，具体数值需在模型广场/控制台查看（通用文档未逐模型列出）。
  - 付费模型有 L0–L5 等级：例如文档列出的 L0 为 1,000 RPM / 40,000 TPM，L5 为 10,000 RPM / 2,000,000 TPM；并非所有模型公布完整数字。
  - 429 响应消息会说明触发了 RPM/RPD/TPM/TPD/IPM/IPD 中的哪一类，处理时必须读取 message/header 区分短期与日额度限制。
  - 错误码：400 参数错误、401 Key 无效、403 权限不足（官方 FAQ 提到可能需要实名认证）、429 触发限流、500 服务异常、503/504 负载。
  - 免费模型可用性/是否需要实名认证以账户实际返回为准（官方 FAQ/文档口径，实施前用当前账户复核）。
- **能力/限制**：
  - `tencent/Hunyuan-MT-7B`：翻译专用模型，当前白名单记录 context 32768、maxInputChars 8000、maxBatch 1（`ai-policy.ts:29-40`，pricingVerifiedAt 2026-12-28）；中文翻译质量适合 README 场景。
  - `BAAI/bge-m3`：多语言 embedding，context 8192、maxInputChars 6000、batch 32。
  - `BAAI/bge-reranker-v2-m3`：rerank，context 8192、maxInputChars 4000、batch 50；`Pro/` 变体付费且不在白名单。
  - API 为 OpenAI 兼容（chat/embeddings/rerank）。
- **当前集成问题**：429 不重试、不解析 message 子类型、不读 Retry-After；单 Provider 无 fallback；用户 Key 路径未生效；系统每日 60 次限制与 Guard 120 次冲突；免费额度可能因账户内其他调用共享（同一 API Key/账户，若以后复用账户做其他任务会互相影响）。
- **复核要求**：登录控制台查看当前账户各免费模型实际 RPM/TPM/RPD 与余额/实名状态；不要写死未公布的限额；上线前用 `429` 响应样例编写分类测试。

## 4. DeepSeek 深度求索

**官方来源（2026-12-29 访问）**
- 定价：https://api-docs.deepseek.com/zh-cn/quick_start/pricing
- 限流：https://api-docs.deepseek.com/zh-cn/quick_start/rate_limit
- 核验到的事实：
  - **无免费 API 层级**，按充值/赠金余额计费。
  - 模型：`deepseek-flash`（对应 DeepSeek-V4.1-Flash-1214）、`deepseek-v4-pro`。
  - 上下文 1M，最大输出 384K。
  - 人民币每 1M tokens 价格（2026-12-29 页面）：
    - `deepseek-flash`：缓存命中 0.02（闲时）/0.04（高峰）；缓存未命中 1/2；输出 4/8。
    - `deepseek-v4-pro`：缓存命中 0.15/0.30；缓存未命中 4.5/9；输出 13.5/27。
    - 高峰为北京时间工作日 9–12 点、14–18 点（不含节假日），其余闲时半价。
  - 并发限制：`deepseek-flash` 2500、`deepseek-v4-pro` 500（按账户/模型）；超过并发返回 429。
  - 限流页说明 `user_id` 隔离、非流式请求可能返回空行 keep-alive、流式 SSE keepalive、服务端 10 分钟未开始会关闭连接。
- **能力**：中文理解与生成强、支持 JSON output、OpenAI 兼容；适合作为需要更强内容生成的显式付费应急，不适合默认开启。
- **当前集成问题**：`ai.ts:120-155` 硬编码价格过时且为美元口径；`DeepSeekProvider` 绕过 Guard/熔断/日志；显式开启后缺少统一全局 kill switch/硬预算中断。
- **结论**：**默认禁用**。仅当用户/项目明确接受付费、配置独立预算与全局付费 kill switch、且完成价格/调用日志验证后，才允许作为 `allowPaidExplicit` 候选；免费额度耗尽绝不能自动切到 DeepSeek。

## 5. Google Gemini / Groq / 其他（待验证）

### Google Gemini
- 官方文档地址：https://ai.google.dev/gemini-api/docs/rate-limits 、https://ai.google.dev/gemini-api/docs/pricing
- **核验限制**：2026-12-29 当前环境 WebFetch/curl 访问 `ai.google.dev` 失败（fetch failed/网络不可达），未能直接读取页面原文。以下为搜索到的官方口径摘要，**未直接核验**：
  - 免费层与付费层按项目/模型设 RPM/TPM/RPD 配额，具体数值需在 AI Studio 对应项目查看，不在文档中固定列出；
  - 免费层输入/输出数据可能被用于改进产品，商业/隐私敏感内容需注意；
  - 免费层通常无需绑定信用卡即可使用部分模型；可用模型和配额会变化。
- **能力/风险**：模型中文与结构化输出能力通常较强，但当前环境下服务可达性、账号资质、地区限制和免费条款需要实际验证；不能作为首期关键路径依赖。
- **复核要求**：在目标部署网络（Cloudflare Worker 出口）和开发环境分别验证 API 可达性、免费层实际配额、数据使用条款、OpenAI 兼容/原生 SDK 调用方式，并确认不会因免费层数据政策引入第三方仓库 README 合规问题。

### Groq
- 官方文档地址：https://console.groq.com/docs/rate-limits
- **核验限制**：2026-12-29 访问返回 **403 Forbidden**，未直接读取页面；以下来自搜索到的官方口径摘要，未直接核验：
  - 免费层按模型设 RPM/RPD/TPM/TPD，限制按组织统计（组织内所有 API Key 共享）；具体限额以 console 实时显示为准；
  - 免费层不需要信用卡；提供 OpenAI 兼容接口。
- **能力/风险**：推理速度快、OpenAI 兼容，但中文/JSON 依赖所选模型，国内访问可达性与免费政策稳定性需验证；暂不首期集成。

### 其他平台
- OpenRouter、Cerebras 及各类“免费 API”聚合：免费模型/额度变动快、条款与数据政策差异大、可能要求实名/绑卡或限制商业使用；本审计不以二手资料评估，**不纳入首期**，除非后续有明确官方页面核验与人工评测。

## 6. 推荐接入顺序与路由建议

1. **SiliconFlow 免费模型（翻译/embedding/rerank 首选）**
   - README 翻译：`tencent/Hunyuan-MT-7B` 为主；用户自带 Key 时走用户 Key 独立配额（App 需带鉴权）。
   - 优点：当前账号已配置、免费且翻译专用、中文友好；需修复 429 处理与额度口径。
2. **Cloudflare Workers AI（免费备用 + 内容生成主候选，但换便宜模型）**
   - 内容生成：先对比评测 `glm-4.7-flash` / `qwen3-30b-a3b-fp8` / `gemma-4-26b-a4b-it` 与当前 `qwen3.8-27b` 的 JSON 成功率、中文质量、tokens 与 neurons 成本；选定后写进模型白名单与 Provider 配置，再作为默认免费内容模型。
   - README 翻译备用：仅在 SiliconFlow 不可用/短限流退避后切换，且必须有独立每日配额上限与熔断，避免把账户 10k neurons 一天打光拖垮内容生成；可换便宜模型（需评测翻译质量）。
   - 必须纳入统一 Guard/观测/超时与错误细分。
3. **本地模板 / 原生中文 / 原文兜底**
   - 永远作为最终兜底，不依赖网络；模板与 AI 内容区分标记并支持配额恢复后补生成。
4. **Gemini / Groq（可选，必须人工验证后）**
   - 仅作为“免费内容生成备用”候选调研，不在首期默认启用；需验证官方免费条款、出口可达性与数据使用限制。
5. **DeepSeek（付费，默认关闭）**
   - 仅作为需要高质量生成时的显式付费应急；必须经过 `AI_ALLOW_PAID_MODELS` 全局授权 + 独立成本预算 + 告警/硬停开关；免费路径永不可自动路由到付费。

## 7. 免费与可能产生费用清单

| 项目 | 是否免费 | 边界/风险 |
| --- | --- | --- |
| Cloudflare Workers AI 10,000 neurons/天 | 免费额度 | 账户级共享；00:00 UTC 重置；部分模型需付费账户；超出后按 $0.011/1k neurons 计费 |
| SiliconFlow 三个指定免费模型 | 免费模型 | 免费模型有限流（RPM/TPM/RPD/TPD 等），按账户/模型；需以模型广场/控制台为准；平台政策可能调整 |
| SiliconFlow 付费模型 | 可能收费 | 当前代码禁止非免费模型（`allowNonFree:false`），未经授权不会调用 |
| DeepSeek API | **收费** | 无免费 API 层；当前默认禁用，仅显式配置才可启用 |
| Gemini 免费层 | 免费（受配额与条款约束） | 未直接核验；免费层数据可能用于改进产品；超额/付费层收费 |
| Groq 免费层 | 免费（受配额与条款约束） | 未直接核验；组织级限额；超额/付费层收费 |
| 用户自带 SiliconFlow Key | 对 GitNote 免费，对用户可能收费 | 由用户账户承担费用；GitNote 仅存储加密 Key 并调用；需在 UI 明示 |
| Cloudflare Queues / Durable Objects 等新服务 | 可能收费/需套餐 | 当前未引入；架构方案优先使用现有 D1 + Worker，避免新增付费依赖 |
