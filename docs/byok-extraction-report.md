# GitNote AI 架构调整与项目详情页优化交付报告

日期：2026-12-29

本次改造已完成代码实现、自动化测试、24 个真实 GitHub 仓库提取评估，以及生产 D1 迁移、Worker 部署、旧官方 AI secret 清理和存量内容回填。所有改动保留在工作区，未创建 git commit，也未推送代码或发布新的 Android APK。

## 1. 小Git书参考实现及借鉴内容

参考仓库：<https://github.com/bigww41/xiaogit>（Apache-2.0）。

核查到的实现要点（README、`server.mjs`、`public/app.js`）：

- 使用 OpenAI 兼容的 `/chat/completions` 协议与 Bearer Key；服务端仅向 DeepSeek 固定地址转发，自定义接口由用户自行填写并提示“只填信任的服务地址、允许浏览器跨域”。参考：`server.mjs`、`README.md`。
- 支持用户在设置页填写自己的 API Key，刷新后清除；也支持本地 Node 进程环境变量；没有内置官方共享密钥。参考：`README.md`、`public/app.js`。
- 在“设置 → 隐私与数据”中明确说明个性化推荐、浏览行为、AI 推荐默认关闭，数据保存在本机并可清除。参考：`README.md`、`NOTICE.md`。
- 未发现可复用的完整多配置/加密存储方案，因此 GitNote 只借鉴其“直连、自备 Key、明确隐私边界、不把用户密钥放入服务端”的产品思路，没有复制第三方代码。

GitNote 在此基础上补充了更完整的企业级边界：多配置增删改切换、Android Keystore AES-GCM 本地加密、真实连接测试与错误分类、统一 `AiClient`、URL 规范化、有限重试/并发/超时、Markdown 占位符保护、分块与缓存、未配置不发起请求。

## 2. 原有 AI 架构与新架构区别

| 维度 | 原有架构 | 新架构 |
| --- | --- | --- |
| 项目介绍/亮点/功能 | 调用 DeepSeek/Workers AI 生成中文 JSON，失败回退 `template-v1` | `rules-v1` 确定性规则引擎从 GitHub Description、原生 README 章节清洗提取；不调用官方 AI |
| README 中文 | 服务端异步 AI 翻译任务（SiliconFlow/Workers AI），服务端缓存与日限额；用户可上传服务端 Key | 后端只返回原生中文或原文；需要翻译时由 Android 用户配置的 OpenAI 兼容 API 直连翻译并本机缓存 |
| API Key 归属 | 官方密钥放在 Worker secrets；用户 Key 加密后存服务端 D1 `user_ai_keys` | 无官方密钥；用户 Key 只加密保存在本机 Android Keystore，不进入服务端任何存储 |
| AI 客户端 | 服务端多 Provider/Translator/Guard/Job 任务体系 | Android 统一 `AiClient`；服务端旧 AI 源码与路由删除 |
| 相似项目 | 可选 BGE embedding/rerank 服务端 AI | 纯规则推荐 |
| 未配置 AI | 默认走官方免费额度，可能限流/额度不足 | 不发起任何 AI 请求；基础详情/原生中文 README/搜索/收藏等完整可用；AI 入口提示前往设置 |
| 缓存键 | 服务端按策略/仓库/原文/模型缓存 | 客户端按仓库、原文 SHA-256、路径、目标语言、任务、配置 ID、协议、模型、端点、参数缓存；不含 Key；主动重译绕过缓存 |

## 3. 已移除的官方 AI 服务

后端已删除/切断：

- 官方 AI Provider/Translator/Guard/Policy/Job/User Key/Similarity 服务源码：`packages/adapters/src/{ai,ai-policy,ai-guard,ai-errors,ai-jobs,ai-providers,siliconflow,similarity-service,readme-service,user-ai-keys}.ts`、`packages/engine-core/src/{aiInput,readme-translate}.ts`、`scripts/verify-siliconflow.ts`、`tests/ai-siliconflow.test.ts`。
- API/Engine Worker 中的 Workers AI binding、官方 AI vars/secrets 引用；`.dev.vars` 已过滤官方 AI 配置（未打印密钥值）。
- 公开/内部路由 `/v1/me/ai-key`、`/v1/ai/jobs/*`、`/internal/ai/*`；迁移 `0009_byok_extraction.sql` 删除遗留 `user_ai_keys` 表。
- 引擎 `handleAiGenerate` 改为规则提取 + 指纹缓存 + 自动审核，不再调用任何模型 Provider。

生产清理记录：

- 远程 D1 已应用 `0009_byok_extraction.sql`；`user_ai_keys` 表已不存在。
- API Worker 已删除 `SILICONFLOW_API_KEY`、`AI_KEY_ENCRYPTION_SECRET` 两个旧 secret，剩余 secret 仅有 `ENGINE_SECRET`、`GITHUB_TOKEN`；Engine Worker 未持有 AI secret/binding。
- 生产 `/v1/me/ai-key`、`/v1/ai/jobs/test` 返回 404；无 secret 访问 `/internal/ai/status` 返回 403（不再存在该业务路由）。
- 生产 `GET /v1/repos/microsoft/vscode/readme?lang=zh` 返回 `display.source=original`、`translation.status=client_ai`，响应中无伪造译文。

## 4. API 配置与密钥安全实现

Android 端新增：

- `core/ai/AiModels.kt`：多配置模型与 DeepSeek/SiliconFlow/OpenAI/OpenRouter 无密钥模板。
- `core/ai/AiEndpoint.kt`：仅允许 HTTPS（本地 localhost/127.0.0.1/::1 例外），拒绝 userinfo/query/fragment；Base URL 规范化避免重复 `/v1`，统一补 `/chat/completions`。
- `core/ai/AiConfigStore.kt`：SharedPreferences 加密整包 JSON，使用 Android Keystore 独立 alias AES-GCM；支持新增/编辑/删除/切换；删除配置或清空时同步移除密钥；Keystore 不可用时仅保留内存并警告，不落明文。
- `core/ai/AiErrors.kt`：分类 `AUTH`/`MODEL_NOT_FOUND`/`QUOTA`/`RATE_LIMIT(429)`/`TIMEOUT`/`NETWORK`/`INCOMPATIBLE`/`UPSTREAM`/`INVALID_RESPONSE`；对错误详情与日志脱敏 Key/Bearer。
- `core/ai/AiClient.kt`：统一调用入口；`testConnection` 发送“只回复 OK”真实请求；校验配置；响应错误映射；最多 2 次有限重试与 `Retry-After` 上限 3s；`Semaphore(2)` 并发限制；超时 5–120s；Authorization 头不写日志。
- `feature/ai/AiSettingsScreen.kt` + `AiSettingsViewModel.kt`：融入现有 Mochi 风格；支持模板新建、配置列表/切换/编辑/删除确认、真实连接测试、错误原因与处理建议、隐私与“本机存储并非绝对安全”提示、未配置引导。
- 缓存 `AiCacheStore` / `AiCacheKeys`：不包含 API Key，不记录估算 token/费用账单；与配置 ID、端点、模型、原文哈希隔离。

隐私边界：GitNote 不提供任何官方 Key、默认模型或共享额度；不经过 Workers 代理；没有任意 URL 代理通道。API Key 不会写入 D1/KV/公开配置/URL/提交 GitHub/普通日志。

## 5. 项目简介/核心亮点/主要功能新提取机制

后端核心：`packages/engine-core/src/project-extract.ts`（`rules-v1`）。

- **结构化解析**：解析 Markdown ATX/Setext 标题树、章节正文、列表、段落与表格；保留标题层级与祖先上下文。
- **清理噪音**：移除徽章、图片、HTML 标签（保留真实正文）、代码块、导航/语言切换/社交链接/引用定义、CAUTION/WARNING 提示块；把 `<br>/<p>/<div>/<h*>` 等转为段落边界；过滤依赖/安装/构建/贡献/许可证/变更日志/FAQ/导航等非介绍章节。
- **项目简介**：原生中文 README 优先，按 Intro/Overview/About/关于/简介/概述等章节或开头说明提取；无中文时优先 GitHub Description，其次 intro/前言；跳过短且无标点的导航片段、链接列表、冒号引导句、免责声明与含元数据/统计的段落；第一句话直接说明项目做什么，不加“项目简介：”等前缀。
- **核心亮点**：从 Highlights/Advantages/Why/核心特性/特点/特色等章节提取官方表达并去重；没有独立章节时，若 intro 有至少 2 个子标题则用子标题+首段，或从主要功能前 1–2 项提升为亮点（并记录 `highlights_promoted_from_features`），不编造。
- **主要功能**：从 Features/Capabilities/主要功能/核心功能/功能列表/脑图式“能做什么”等章节提取，排除 Feature comparison/table、依赖/开发环境章节；清理链接与装饰后按名称/说明拆分，去重并与亮点交叉去重；不足 3 项且资料不足时允许隐藏模块。
- **可追溯**：`extraction_meta_json` 记录版本、是否原生中文、README 路径/语言、简介/亮点/功能来源章节、忽略的章节和警告（如 `summary_missing`、`highlights_missing`、`features_missing`、`highlights_promoted_from_features`）。
- **边界**：这是规则引擎不是语义大模型；不完整、无结构或纯描述型项目会简洁展示可信信息或隐藏模块，不补写功能。支持 Description 完整/README 短、Description 缺失/README 完整、仅英文 README、中英双语、介绍在中间、结构不规范、资料不足等场景。

详情页保留现有技术栈、首页信息流、GitHub 浏览/推荐、收藏/关注、README 独立页、Release 展示、已有用户数据；底部说明改为规则提取/可选 BYOK；README 原生中文优先，AI 翻译仅由用户按需配置且不覆盖原文。AI 设置页位于“我的 → AI 设置”，未配置时详情/README 提示原因并提供跳转。

## 6. 项目介绍优化前后对比（真实仓库摘录）

完整 24 仓库逐项对比见 [`docs/extraction-eval/real-repos-eval.md`](extraction-eval/real-repos-eval.md)。

| 仓库 | 修改前后对比 |
| --- | --- |
| localsend/localsend | 修改前：`localsend 是 localsend 维护的一个Dart开源项目。项目简介：An open-source cross-platform alternative to AirDrop。采用 Apache-2.0 许可证。当前获得 106844 Star、6292 Fork...`；修改后：`LocalSend 是一个跨平台应用程序，使用 REST API 和 HTTPS 加密实现设备之间的安全通信。与依赖外部服务器的其他消息应用程序不同，LocalSend 不需要互联网连接或第三方服务器，因此成为本地通信的快速可靠解决方案。`（来源原生中文 `support/readme/README_ZH.md`） |
| langgenius/dify | 修改前混入“langgenius 维护的 Python 开源项目、项目简介、Star/Fork/许可证”；修改后：`Dify 是开源的 AI 应用开发平台。用画布连接模型、工具和数据，发布 Web 应用或 API。`（2 条亮点 + 4 条主要功能，无重复） |
| rustdesk/rustdesk | 修改前：模板元数据 + 英文 description；修改后：`远程桌面软件，开箱即用，无需任何配置。您完全掌控数据，不用担心安全问题。您可以使用我们的注册/中继服务器，或者自己设置，亦或者开发您的版本。`（跳过导航、告警免责声明和徽章） |
| neovim/neovim | 修改前：元数据 + 英文 description 截断；修改后：`Vim-fork focused on extensibility and usability`，2 条亮点 + 4 条功能（不把 Features 列表拼成简介） |
| tw93/Mole | 修改前：`Mole 是 tw93 维护的 Shell 开源项目...` + 英文；修改后：`Mac 深度清理、应用卸载、系统优化、磁盘分析与状态监控，免费开源命令行，另有原生 Mac App`，2 条亮点 + 4 条功能 |
| yt-dlp/yt-dlp | 修改前元数据模板；修改后：`A feature-rich command-line audio/video downloader`；排除 `CHANGES FROM YOUTUBE-DL` 变更日志中的“New features”，避免把版本变化当主要功能 |
| flutter/flutter | 修改前截断英文简介；修改后：`Flutter makes it easy and fast to build beautiful apps for mobile and beyond`，从 Why Flutter 章节提取 4 条亮点且名称/详情完整 |
| supabase/supabase | 修改前中英拼接+元数据；修改后原生中文：`Supabase 是一个开源的 Firebase 替代品。我们正在使用企业级的开源工具构建 Firebase 的功能。` |

## 7. 真实仓库测试结果

评估脚本：`backend/scripts/eval-extraction.ts`；24 个真实 GitHub 仓库覆盖中文原生、英文、单文件/嵌套本地化 README、中英双语、Features/Highlights/Why/About 章节、HTML 导航、告警块、长列表、Changelog 干扰、资料不足等结构。

结果（`docs/extraction-eval/real-repos-eval.json` / `.md`）：

- 成功抓取并评估：24/24。
- 修改前简介含元数据/Star/Fork/许可证/“项目简介：”等噪音：24 个；修改后：0 个。
- 修改后亮点/主要功能重复条目的仓库：0 个。
- 识别并使用原生中文 README：7 个（LocalSend、Dify、Hello-Algo、Weekly、Supabase、RustDesk、Mole）。
- 提取到核心亮点：7 个仓库；提取到主要功能：4 个仓库（其余无对应可信章节则隐藏模块，不编造）。
- 生产回填后抽查 `langgenius/dify`、`rustdesk/rustdesk`、`neovim/neovim`、`tw93/Mole`、`localsend/localsend`、`microsoft/vscode` 均返回 `model_id=rules-v1`、`generation_mode=rules`，简介与评估一致；生产已发布内容 461 条全部为 `rules-v1`，`extraction_meta_json` 全覆盖，模板噪音片段 0 条。

## 8. 自动化测试和构建结果

- 后端：`npm run typecheck` 通过；`npm test` 75/75 通过（含规则提取、原生中文优先、无官方 AI 路由 404、旧 `user_ai_keys` 不存在、README 返回 `client_ai` 不调用 AI 等）。
- Android：`./gradlew.bat testDebugUnitTest assembleDebug --no-daemon` BUILD SUCCESSFUL；单元测试 36/36 通过（含 URL 规范化、错误分类与脱敏、缓存键隔离、Markdown 占位符保护/缺失拒绝/分块 partial、非法配置 0 网络请求）；debug APK 构建成功（`app/build/outputs/apk/debug/app-debug.apk`）。
- 生产部署：远程 D1 迁移 `0009_byok_extraction.sql` 成功；迁移前 Time Travel 书签 `00000351-00000016-00005150-e4a271697f62fb0726b60370b1050065`，项目内容快照保存在 `backend/.backups/pre-byok-project_contents.json`；API Worker 新版本 `b2fe7116-f8b3-4754-8408-3466141a60ca`，Engine Worker 新版本 `e4b83ee9-2197-4def-90d4-7b44001a3af4`；已部署验证 `/v1/health` 正常、旧 AI 路由 404、README `client_ai` 标记正常、详情/搜索返回新规则内容；存量 461 条已发布内容回填为 `rules-v1`。

## 9. 尚未解决或需要注意的问题

1. **Android 0.4.x 已发布**：0.4.0 修复规则内容旧证据后，0.4.1（versionCode 8，APK SHA-256 `71499ee60a8aeb47c533467da96b9a2f1529ed09ea1f3eef7e8daf11ffa6dddf`，12,448,712 字节，GitHub Release id `502779219`）进一步修复 AI 设置表单、浏览历史和图片加载，并已上传及通过生产 `/v1/app/version` 校验；真机 Redmi K20 Pro 已 `adb install -r` 覆盖升级并验证首页、我的、AI 设置页、模板表单与缺少 Key 校验、详情页无崩溃。源码改动仍未创建 git commit/推送，Release tag 按既有发布方式指向远端 main 当前 HEAD。
2. **真实 AI 服务商连接未使用用户密钥实测**：按安全原则未索取或使用真实 API Key 做线上调用测试；连接测试、鉴权/模型/额度/429/超时/接口不兼容分类由单测与模拟响应覆盖，建议用户在真机填入自己的 Key 后实测一次。
3. **规则提取的能力边界**：对没有 Intro/Features 等结构、仅一句 GitHub Description 或纯图片/代码仓库，简介可能有语言为英文或亮点/功能模块隐藏的情况；Dify 等长功能章节的说明文字可能偏长；规则引擎不做语义总结，不会把不完整信息补写成功能。
4. **旧历史表与历史文档**：旧 AI 审计表（如 `ai_usage_daily`、`ai_call_logs`、`ai_jobs`、`readme_translations`）未删除，仅不再读写，保留历史数据；`docs/ai-audit/` 保留为归档并已添加“已被替代”提示。
5. **首页/客户端真机交互本次未重新跑 UI 自动化**：Android 新 AI 设置页和 README 翻译状态机通过编译与单元测试，但本次未连接真机逐屏点击验证；后续发布前建议在真机回归未配置/已配置/错误/重试/删除配置等 UI 流程。
6. **生产回填脚本**：`backend/scripts/backfill-rules-content.ts` 在本地基于生产 D1 查询结果生成并执行 SQL；后续如规则版本升级，可复用该脚本（默认 dry-run，`--apply` 执行）做存量回填；新采集内容会自动走 Engine `rules-v1`。
