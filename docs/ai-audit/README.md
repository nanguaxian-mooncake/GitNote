# GitNote AI 系统专项审计与架构升级方案

> **归档提示（2026-12-29）**：本文记录的是早期官方 AI 方案/审计，已被 2026-12-29 的“规则提取 + 客户端 BYOK”架构替代：GitNote 不再提供官方 AI 服务、官方 Key、默认模型地址或共享额度；后端内容由 `rules-v1` 规则提取，README AI 翻译由用户在 Android「我的 → AI 设置」配置自己的 OpenAI 兼容 API 并仅保存在本机。当前实现见 `backend/README.md` 第 10 节与 `docs/extraction-eval/real-repos-eval.md`。

> 审计日期：2026-12-29  
> 审计范围：GitNote 后端（Cloudflare Workers / D1 / Pages Function）、Android 客户端 AI 相关链路、生产环境只读状态与统计数据、候选 AI Provider 官方资料。  
> 本阶段边界：**仅审计与方案设计，未修改任何业务代码、未新增迁移、未部署、未删除现有 AI 功能。** 所有代码改动留待方案评审通过后分阶段实施。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [AI_CURRENT_STATE.md](./AI_CURRENT_STATE.md) | 当前 AI 架构、全部 AI 功能与真实调用链、Provider/模型、缓存/限流/重试现状、Cloudflare 基础设施、生产运行快照 |
| [AI_ISSUES.md](./AI_ISSUES.md) | 按严重级别列出问题、代码证据、影响范围与修复优先级（含限流、额度、缓存、并发、安全、可观测性） |
| [AI_PROVIDER_RESEARCH.md](./AI_PROVIDER_RESEARCH.md) | Cloudflare Workers AI、SiliconFlow、DeepSeek、Gemini、Groq 等候选 Provider 的官方额度/限流/错误码/能力/费用与推荐顺序（核验日期 2026-12-29） |
| [AI_ARCHITECTURE.md](./AI_ARCHITECTURE.md) | 目标架构：Provider 抽象、AI Gateway、模型路由、错误处理矩阵、缓存、任务队列与去重、独立配额/成本、安全、前端 UX、接口设计 |
| [AI_MIGRATION_PLAN.md](./AI_MIGRATION_PLAN.md) | 分阶段迁移计划、预计改动文件、D1 迁移、兼容与回滚策略、测试验收矩阵、风险清单 |

## 核心结论（先看这里）

1. **当前 429/额度不足不是单一原因，而是多个架构缺陷叠加的结果。** 最关键的五条：
   - README 翻译虽然配置了 `[siliconflow, cloudflare_workers_ai]` 两个 translator，但 API Worker 实际只取下标 0（`aiProviders.translators[0]`），**运行时永远不会切换到 Workers AI 兜底**（`backend/packages/adapters/src/http-app.ts:145-149`）。
   - SiliconFlow 429 一律归类为 `rate_limit` 后**立即抛出**：不解析 `Retry-After`，不区分 RPM/TPM 短期限流与 RPD/TPD 日额度耗尽，也不做退避，仅在 network/5xx 时重试（`backend/packages/adapters/src/siliconflow.ts:113-130, 235-294`）。
   - 内容生成在 `AI_PROVIDER=auto` 下只使用 Workers AI `@cf/qwen/qwen3.8-27b` 一个模型，且该模型 neurons 单价高；**Workers AI 与 DeepSeek 完全绕过 AiGuard**（无每日 token/并发/熔断/观测），10,000 neurons/天免费额度又被整个 Cloudflare 账户共享。
   - 内容生成失败后自动降级为模板并标记任务成功（`template_fallback:*`），**不会把可恢复的 429/上游失败重新入队**；生产库里仅 1 条 AI 生成内容为 approved，而模板内容有 366 条 approved，292 条任务失败原因为 `template_fallback:daily_request_cap`。
   - Android 的 README 请求固定 `authenticated = false`（`ApiClient.kt:311-322`），用户即使保存了自己的 SiliconFlow Key，服务端 `optionalAuth` 也拿不到登录态，**“使用自己的 API Key” 路径在 App 内实际是死代码**；同时未登录的公共 README 接口可直接触发翻译，缺少 IP/用户级限流，可能被滥用消耗全局免费额度。

2. **哪些问题靠缓存即可解决：** 内容未变化的 README 重复翻译、重复打开详情页/切换语言产生的重复请求、同一内容被多用户重复请求、内容生成对未变化仓库的重复生成、embedding/rerank 重复计算。缓存需要补齐缓存键（prompt 版本、任务类型、内容 hash）、分块级断点、失败不污染好缓存、并发写保护与容量清理。

3. **哪些问题必须靠多 Provider 调度 + 网关：** 单 Provider 限流/日额度耗尽、429 短期抖动、401/403/402 凭证或余额故障、超时/5xx、熔断后恢复探测、免费额度耗尽时安全切换而不误触付费通道。当前“translators 数组”只有数据结构，没有调度语义。

4. **哪些功能不应再依赖实时 AI：**
   - 首页/刷新“智能推荐”：已由 `rules_v2` + GitHub 元数据/用户行为实现，应继续以非 AI 规则为主（`backend/packages/adapters/src/recommendation.ts` 无 AI 调用）。
   - 语言识别/原生中文优先：本地判断即可，原生中文 README 永不调用翻译。
   - 标签提取、项目摘要：合并为“内容生成”一次 AI 任务的输出，不单独发起多次 AI 调用；无高价值变化时走模板/已有缓存。
   - 相似项目与语义检索：embedding/rerank 仅作为显式开启的高级能力，缓存优先、离线批量回填，不随首页刷新或详情页默认触发。

5. **推荐 Provider 顺序（免费优先、付费显式授权）：**
   - 翻译：SiliconFlow `tencent/Hunyuan-MT-7B`（免费、翻译专用）优先 → Cloudflare Workers AI 作为免费备用（需换成更便宜的模型并独立配额）→ 原生中文/原文兜底。
   - 内容生成：Cloudflare Workers AI 换成更便宜的免费模型做候选（需评测中文/JSON 稳定性），先做本地模板与确定性信息兜底；DeepSeek 等付费模型仅在 `AI_ALLOW_PAID_MODELS=1` + 独立预算 + 全局付费开关下作为显式应急通道，默认永不调用。
   - Gemini/Groq 免费层作为待验证候选：当前环境无法直接访问官方页面（Gemini 文档抓取失败，Groq 文档 403），具体 RPM/TPM/RPD 不写死，实施前在官方控制台复核并评估国内访问可达性。

6. **免费 vs 可能产生费用：**
   - 免费额度：Cloudflare Workers AI 10,000 neurons/天（账户级共享，00:00 UTC 重置；部分模型仅付费可用）；SiliconFlow 免费模型（Hunyuan-MT-7B / bge-m3 / bge-reranker-v2-m3，免费模型有固定限流，具体以模型广场/账户为准）；Gemini/Groq 免费层（限额以官方控制台为准，条款各异）。
   - 可能产生费用：Cloudflare 超出 10,000 neurons/天后按 $0.011/1k neurons 计费；SiliconFlow 付费模型；DeepSeek 无免费 API 层，全部按 token 计费；Gemini/Groq 付费层；用户自带 Key 的费用由用户账户承担。
   - 所有免费服务商额度耗尽时，**绝不能自动尝试可能产生费用的 Provider**。

7. **推荐最终架构：** 在现有 Cloudflare Workers + D1 技术栈内增加一个“轻量 AI Gateway”层（不做重写、不引入长期付费服务）：
   - 业务层只调用 `aiGateway.run(task, input)`，不感知具体 Provider；
   - 统一流程：原生内容/本地规则判断 → 缓存查询 → 同内容任务去重（D1 持久任务表 + 原子锁/单飞）→ 配额与预算检查（Provider/GitNote/用户三层分离）→ 按任务路由候选 Provider → 统一错误分类、退避、熔断、半开探测、有限免费 fallback → 结果校验/归一化 → 写缓存（好结果不被失败覆盖）→ 观测与返回；
   - 长任务异步化：README 翻译以 D1 `ai_jobs` 任务队列 + Engine Worker 定时/后台消费；接口优先返回缓存或原文并带任务状态，客户端轮询恢复，不再让用户同步等待整篇翻译；
   - 付费与用户自有 Key 独立通道：付费默认硬关闭，免费额度耗尽即停，不跨入付费；用户 Key 需前端带鉴权、独立配额、AES-GCM 增加 user/provider AAD；
   - 所有 Provider 接入只新增 adapter + 配置条目，不改业务服务代码。

8. **预计改动范围与顺序：** 先做 P0 止血（Android README 鉴权、translator 多候选调度、429 细分与退避、所有 Provider 接入 Guard、公开接口限流、内容生成失败可恢复），再做统一 AI Gateway + 缓存/任务表/配额观测，最后接入更多免费 Provider 并完善前端异步状态。总共预计新增 1 个 D1 迁移（`0008`）、约 10–15 个后端模块/文件修改、4–6 个 Android 文件修改；不引入新付费服务或复杂依赖。

9. **下一步：** 请审阅本方案，确认范围与优先级后我再进入实施阶段。本审计在交付这些文档后停止，不会擅自改造业务代码。

---

## 实施状态（2026-12-29，已部署并发布 0.3.1）

> 用户确认方案后已按迁移计划进入实施；本节只记录当前代码落地状态，不修改上方审计结论与基线数据。

- **已完成（后端）**：原生中文 README 发现修正为支持根目录、嵌套路径（如 `support/readme/README_ZH.md`）、默认 README 中中文链接/本地化目录（如 `docs/zh-CN/README.md`），优先简体链接并跳过仅指路存根，已在生产回填 23 个仓库的原生中文内容；新增 `0008_ai_gateway.sql`（`ai_jobs`、`ai_job_chunks`、`ai_provider_usage_daily`、`ai_ip_rate_daily` 及 `ai_call_logs` / `project_contents` 增量列）；统一错误分类与脱敏（`ai-errors.ts`）；SiliconFlow 短 429 遵守 `Retry-After` 有界退避、日额度 429 不重试；多免费候选顺序切换且绝不自动切入付费候选；`AiGuard` 覆盖 Workers AI/DeepSeek，当日额度耗尽跳过、熔断半开单飞探测、付费成本预算硬停；README 翻译任务化（`ai_jobs` 去重、`ai_job_chunks` checkpoint 续译、`async=1` + `GET /v1/ai/jobs/{id}`、API `ctx.waitUntil` + Engine tick `AI_JOBS_PER_TICK` 消费、`retry=1` 复活任务）；匿名 README IP 限频与用户 Key PUT 限频；用户 Key AES-GCM v2 AAD（兼容 v1 解密）；内容生成降级元数据、保留已有 approved AI 内容、可恢复失败延迟重试、指纹预检提前；清理任务覆盖新增 AI 表；新环境变量接入 Worker 配置（`AI_DAILY_COST_BUDGET_MICROS`、`AI_PAID_ENABLED_FEATURES` 默认空、`AI_ANON_TRANSLATE_RATE_PER_MINUTE`、`AI_USER_KEY_PUT_RATE_PER_MINUTE`、`AI_RETRY_MAX_WAIT_MS`）。
- **已完成（Android）**：README 请求改为可选鉴权（401 自动匿名回退，不阻断阅读）；中文翻译使用异步任务并退避轮询，页面展示排队/生成中进度，保留原文可读，页面销毁取消轮询；模型补充 `job_id` / `translation_state`；移除硬编码服务商文案并补充限流/熔断/网络等状态提示。
- **验证**：`backend` `npm run typecheck` 通过；`npm test` 110/110 通过（含新增原生中文嵌套/链接发现与存根跳过/简体优先测试，以及 async 去重/状态、单块续跑、checkpoint 续译、免费候选切换与付费隔离、IP 限流、429/Retry-After、Guard 额度/半开/成本预算、Workers AI guard 超时、内容降级与保留好内容等测试）；`android` `./gradlew.bat testDebugUnitTest` 通过；`assembleRelease`、`apksigner`/`aapt`/DEX 扫描通过。
- **已执行部署（2026-12-29）**：远程 D1 已应用 `0008_ai_gateway.sql`（迁移前 Time Travel 书签 `00000333-00000124-00005150-ac2c0b85955c5de0501ef744fac03dd6`，关键表 JSON 快照位于 `backend/.backups/pre-0008-*`；前后行数一致）；API Worker 部署版本 `5fbcc7db-60b7-43dd-8c81-32d847f523e5`（回滚版本 `9142e6ed-5219-4596-93cc-1242eadbac0b`），Engine Worker 部署版本 `322d5e1d-6449-4b02-92cc-271a9ace2073`（回滚版本 `87087bc4-70c4-47bc-a1ca-ea3f7095ae37`）；生产入口 smoke 30/30、`/internal/ai/status` 正常；生产异步翻译实测通过（1 块任务 9.3s/14.4s 完成；多分块任务按 1/6 → 2/6 进度续跑并在 56.7s 完成 3/6 可翻译块，完成前原文可读）；Android 0.3.1（versionCode 6）已构建、签名校验、发布 GitHub Release `v0.3.1`（id `502503359`，APK SHA-256 `1f66ba765ab21a12658bd6cc3a21cc2f172ee9e472ac32f121177c2c96a6bf9a`），生产 `/v1/app/version` 返回 0.3.1(6) 且 `/v1/app/download?version_code=6` 哈希一致；真机 Redmi K20 Pro 已覆盖升级并启动正常。
- **补充修复部署（2026-12-29，原生中文 README）**：根因是原生中文发现只扫描根目录且嵌套匹配受限，`localsend/localsend`（`support/readme/README_ZH.md`）等仓库因此走了 AI 翻译；修复后解析主 README 中文链接/本地化目录、校验内容语言、跳过根目录存根并优先简体。生产 D1 回填 23 个已存储仓库的原生中文路径/内容/SHA-256；API Worker 最新版本 `5557ab98-73a3-4a7c-b78a-977606fa0d8e`（上一版本 `5fbcc7db-60b7-43dd-8c81-32d847f523e5`，中间嵌套修复版本 `4d60c687-c7c5-4836-9ba4-be0ccdfdb3ca`），Engine Worker 最新版本 `7eff4072-fb94-4d6e-9f83-58e0e631757b`（上一版本 `322d5e1d-6449-4b02-92cc-271a9ace2073`，中间版本 `5dfeb50f-3831-4f92-9cbc-548ed8f30b78`）；生产验证 `localsend/localsend`、`langgenius/dify`、`thtbee/nectarlink`、`supabase/supabase` 的 `GET /v1/repos/{owner}/{repo}/readme?lang=zh` 均返回 `display.source=native_zh`、`translation.status=not_needed`、`display.provider=null`。
- **回滚**：Worker 可回滚到上述上一版本；`AI_ALLOW_PAID_MODELS=0` 保持付费关闭；0008 为加法迁移，旧代码可忽略新表。本次未创建 git commit/未推送代码，工作区保留变更；GitHub Release tag 由发布 API 创建在远端 main 当前 HEAD。
