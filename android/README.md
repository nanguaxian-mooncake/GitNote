# GitNote Android（0.5.1）


> 2026-12-30 0.5.1 发布：修复精选频道「全部/月刊」接口 500 导致列表加载失败（分页来源查询分块，突破 D1 绑定参数上限）；修复精选后台水合未写入 GitHub Release、贡献者与真实封面图的问题；修复进入精选月刊有概率整屏灰色卡住（启动窗口/页面根背景改为浅色并增加入口防重复导航与显式页面转场）；优化精选同步优先级（每周热点/项目讲解优先、已解析仓库 v2 回填、并行图片校验），新增内部批量同步与调度接口。`testDebugUnitTest` 38 项通过、`assembleRelease` 通过；APK 12,514,385 字节、SHA-256 `ec783160cd4f2a7902fa524d3cce4915703252df493ae5f8c04e26b74541f76a`，证书 SHA-256 与 0.5.0 一致。已在 Redmi K20 Pro 覆盖升级 0.5.0(9) → 0.5.1(10)，验证发现页进入精选、全部/月刊/每周热点筛选与连续多次进入无灰屏；受 Cloudflare D1 免费版每日写入额度限制，剩余历史仓库水合从 UTC 次日 00:00 起自动继续。

> 2026-12-30 0.5.0 发布：新增「精选月刊」独立频道（发现页入口，不新增底部 Tab、不混入首页推荐；支持全部/月刊/每周热点/项目讲解筛选、月刊历史期数、真实原文链接、项目卡片与详情页「精选来源收录」）；精选仓库资料按 GitHub 官方数据异步分批水合，未水合项目显示同步中占位，不伪造内容；支持水合暂停/恢复、失败指数退避与 Cron 调度。`clean testDebugUnitTest assembleRelease` 通过（38 项单测），APK 12,514,253 字节、SHA-256 `5c7428921f42dbe32e4bd6de347c80c67bedc9caf0954f42fa3e20912c6a1aa1`，证书 SHA-256 与 0.4.1 一致；已发布 GitHub Release `v0.5.0`（id `503495265`），生产 `/v1/app/version` 返回 0.5.0(9)，`/v1/app/download?version_code=9` 下载 12,514,253 字节且哈希一致；已在 Redmi K20 Pro 覆盖升级 0.4.1(8) → 0.5.0(9) 并启动验证首页与精选频道，真机精选交互与截图见下方验证记录与 `../docs/screenshots/featured/`。

> 2026-12-30 精选月刊 Android 验证（0.4.1 versionCode 8 未改 UI）：在 Android 15 模拟器 `AccountingQuickEntryQa` 与 Redmi K20 Pro（Android 14 真机）连接生产 `https://gitnote.pwapi.cn` 验证发现页「精选月刊」入口、全部/月刊/每周热点/项目讲解筛选、月刊 128/129 期切换与「历史期数」Sheet、卡片信息、跳转详情（真实 GitHub 数据与「精选来源收录 HelloGitHub 第 129 期」）、长列表翻页滚动、返回保留筛选状态、骨架屏加载态、离线「网络不可用」错误态、恢复网络重试成功及未水合项目占位提示。真机截图保存在 `../docs/screenshots/featured/`（01~14）。本轮 `./gradlew testDebugUnitTest assembleRelease` 通过，APK 证书 SHA-256 保持 `5fce0090...`；OPPO Find X8 未连接，仍有待补真机验证。

> 2026-12-30 0.4.1 发布：修复 AI 设置表单 UI（temperature/max_tokens 单列、按钮不截断、移除冗余字数计数）；优化浏览历史（清理旧模板标题、分类/摘要/Star/时间/首字母图标）；新增安全白名单图片代理（仅 GitHub 图片域名）与 Coil 磁盘/HTTP 缓存、超时重试、淡入，README/详情图片超时 25 秒并提示失败可查看原图。`testDebugUnitTest` 38 项通过、`assembleRelease`、`apksigner` 校验通过（证书 SHA-256 与 0.4.0 一致），APK 12,448,712 字节、SHA-256 `71499ee60a8aeb47c533467da96b9a2f1529ed09ea1f3eef7e8daf11ffa6dddf`；GitHub Release `v0.4.1`（id `502779219`）已上传 APK/SHA-256/`gitnote-update.json`；生产 `/v1/app/version` 返回 0.4.1(8)；真机 Redmi K20 Pro 覆盖安装并验证首页图片、AI 设置表单、浏览历史、README 图片均正常显示。

> 2026-12-30 0.4.0 发布：项目介绍/亮点/功能改为后端 `rules-v1` 规则提取，不再依赖官方 AI；彻底移除官方 AI 服务与共享额度；新增「我的 → AI 设置」（BYOK）本地多配置、Keystore AES-GCM 加密、真实连接测试与错误分类；README AI 翻译改为设备本地按需分块调用并缓存，未配置不发请求；详情页清理旧版仓库元数据证据区块。`clean testDebugUnitTest assembleRelease`、`apksigner` 校验通过（证书 SHA-256 与 0.3.x 一致），APK 12,448,727 字节、SHA-256 `daf29ee13600b3877c50f4eeed9cda1159c5711f3c91d0a6ec8f7f41c150254a`；GitHub Release `v0.4.0`（id `502731932`）已上传 APK/SHA-256/`gitnote-update.json`；生产 `/v1/app/version` 返回 0.4.0(7)，`/v1/app/download?version_code=7` 下载哈希一致；Redmi K20 Pro 真机 `adb install -r` 覆盖升级 0.3.1 → 0.4.0，验证首页、我的、AI 设置页/模板表单/缺 Key 校验、项目详情页无崩溃。

> **2026-12-29 架构调整（BYOK）**：已移除服务端官方 AI 与用户服务端 API Key；新增「我的 → AI 设置」本地多配置管理（OpenAI 兼容协议，支持 DeepSeek/SiliconFlow/OpenAI/OpenRouter 无密钥模板），API Key 使用 Android Keystore AES-GCM 加密保存于本机，不落服务端、不写日志、不进入 URL；未配置 AI 时不发起任何 AI 请求，基础详情与原生中文 README 正常展示；README AI 翻译改为设备本地分块调用统一 `AiClient`，支持连接测试错误分类、缓存、并发去重、取消与超时重试。相关单测见 `app/src/test/java/com/gitnote/app/core/ai/AiCoreTest.kt`。
GitNote 的 Android 客户端：Kotlin + Jetpack Compose + Mochi Compose 0.8.1。首次启动自动匿名注册，无需登录即可浏览「推荐 → 发现 → 详情 → 收藏 / 动态 / 我的」。

> 状态日期：2026-12-28。本目录为 Phase 2 新增代码；未改动 `../research/` 与 `../backend/` 既有设计文档（仅在 `research/DEVELOPMENT_ROADMAP.md` 与 `research/README.md` 追加执行进度，并在 `../backend/` 补充 Phase 2 所需的行为上报接口与本地测试）。API 入口集中配置与迁移说明见 [`../docs/architecture/API-ENTRY-ARCHITECTURE.md`](../docs/architecture/API-ENTRY-ARCHITECTURE.md)。2026-12-28 追加 UI/README 优化轮次：详情与首页布局修复、README Markdown 渲染/原生中文优先/AI 翻译语言切换、交互状态一致性修复。2026-12-28 0.2.0/0.2.1 轮次：新增应用内更新（检查版本、代理下载、SHA-256/签名/版本校验、FileProvider 调起系统安装器、浏览器兜底）；0.2.1 修复点击“安装更新”后弹窗被 MochiDialog 自动关闭、授权返回后未自动继续安装的问题，并完成真机端到端更新验证。


> 2026-12-29 0.2.2 发布：新增「我的 → AI 与翻译 → 我的翻译 API Key」入口（内存输入、密码遮罩、HTTPS 提交；服务端加密保存、本地不落盘）。`./gradlew compileDebugKotlin testDebugUnitTest`、`assembleRelease`、`apksigner` 校验通过；APK 已发布在 GitHub Release `v0.2.2`，生产 `/v1/app/version` 已返回 0.2.2(4) 且中转下载哈希一致。本次未在真机执行 0.2.2 安装回归。

> 2026-12-29 0.3.1 发布：README 中文翻译升级为异步分块任务，支持排队/生成中进度、断点续译与完成分块复用；修复已登录用户自有硅基流动 API Key 在 README 翻译中未生效的问题；移除界面服务商名称并补充限流/熔断/额度/网络提示；后端部署 AI Gateway 任务续跑与限频保护。`./gradlew assembleRelease`、`apksigner` 校验通过（证书 SHA-256 与 0.3.0 一致），APK 12,366,803 字节、SHA-256 `1f66ba765ab21a12658bd6cc3a21cc2f172ee9e472ac32f121177c2c96a6bf9a`；GitHub Release `v0.3.1`（id `502503359`）已上传 APK/SHA-256/`gitnote-update.json`，生产 `/v1/app/version` 返回 0.3.1(6) 且 `/v1/app/download?version_code=6` 下载哈希一致；Redmi K20 Pro 真机 `adb install -r` 覆盖升级 0.3.0 → 0.3.1 并正常启动（本次未重复点击应用内更新弹窗）。
> 2026-12-29 AI 翻译异步状态与鉴权改进（随 0.3.1 发布）：README 请求改为可选鉴权（已登录携带 Token，401 回退匿名不阻断阅读），用户自有 Key 可通过详情页翻译生效；中文翻译请求使用 `async=1`，页面显示排队/生成中进度并退避轮询，保留原文可读，离开/重建页面自动取消轮询；请求状态新增 `job_id` / `translation_state` 模型字段；移除硬编码 Provider 文案，补充限流/熔断/网络异常等提示；`./gradlew testDebugUnitTest` 通过。
> 2026-12-30 首页动态模块升级（未发布新版本号）：推荐页改用 `GET /v1/feed/home`，按后端动态模块渲染紧凑趋势列表、整行精选、双列瀑布流与横向专题，支持游标续页、去重与离线缓存回退；`compileDebugKotlin`、`testDebugUnitTest` 通过，未在真机执行新首页 UI 回归。
> 2026-12-29 0.3.0 发布：重做项目详情页信息架构并移除质量评分；README 改为独立二级页（原生中文优先、完整 Markdown/相对路径/徽章/Alert、返回保持滚动位置）；AI 项目介绍 v2 按项目简介/为什么值得看/核心亮点/主要功能分模块生成并去重；Release 版本卡按发布时间倒序并支持更新说明折叠展开；首页推荐接入动态模块。后端 API/Engine Worker 已同步部署；`testDebugUnitTest`（25 项）、`assembleRelease`、`apksigner` 校验通过；APK 已发布在 GitHub Release `v0.3.0`，生产 `/v1/app/version` 返回 0.3.0(5) 且中转下载哈希一致；Redmi K20 Pro Android 14 真机完成 `0.2.2 → 0.3.0` 应用内更新端到端验证（下载、SHA-256/签名/版本校验、系统安装器、数据保留、启动进入新首页均通过）。

## 1. 已验证与待验证

**已验证（本机，2026-12-28；Android 15 / API 35 无窗口模拟器 `GitNotePhase2Qa`，软件渲染，本地 QA API `http://127.0.0.1:8787` + 临时种子 24 个演示项目）**

- 构建：`./gradlew assembleDebug` 成功（`./gradlew --version` 确认 Gradle 9.6.1 / Kotlin 2.3.21 / JDK 21.0.10）；`./gradlew testDebugUnitTest` 通过（`TextFormatTest` 8 项 + `MarkdownParserTest` 8 项 + `UpdateVersionTest` 4 项，共 20 项，覆盖数字/日期/标题格式化、Markdown 解析与更新版本号/强制更新/SHA-256/进度格式化）。
- Release 构建与签名（2026-12-28 0.2.1 更新）：现有内部发布密钥库 `keystore/gitnote-release.jks`（RSA 3072、PKCS12、有效期 10000 天、DN `CN=GitNote, OU=Internal, O=GitNote`）保持不变，密码等保存在被忽略的 `keystore.properties`；**请妥善保管这两个文件，禁止重新生成 JKS**（丢失后无法覆盖升级已安装的正式包）。当前正式版本为 **0.5.1（`versionCode=10`）**（12,514,385 字节，APK SHA-256 `ec783160cd4f2a7902fa524d3cce4915703252df493ae5f8c04e26b74541f76a`，证书 SHA-256 `5fce00903aa91ab7704355f3bcdd1f4a51c1b48ce9be7b9b148455e47a165c43` 不变；Redmi K20 Pro 已覆盖升级 0.5.0(9) → 0.5.1(10) 并验证）；上一正式版本 **0.5.0（`versionCode=9`）**（12,514,253 字节，APK SHA-256 `5c7428921f42dbe32e4bd6de347c80c67bedc9caf0954f42fa3e20912c6a1aa1`）；上一正式版本 **0.4.1（`versionCode=8`）**（12,448,712 字节，APK SHA-256 `71499ee60a8aeb47c533467da96b9a2f1529ed09ea1f3eef7e8daf11ffa6dddf`，GitHub Release `v0.4.1` 资产一致；真机验证首页图片、AI 设置表单、浏览历史和 README 图片）；上一正式版本 **0.4.0（`versionCode=7`）**（12,448,727 字节，APK SHA-256 `daf29ee13600b3877c50f4eeed9cda1159c5711f3c91d0a6ec8f7f41c150254a`）；上一正式版本 **0.3.1（`versionCode=6`）**（12,366,803 字节，APK SHA-256 `1f66ba765ab21a12658bd6cc3a21cc2f172ee9e472ac32f121177c2c96a6bf9a`，GitHub Release `v0.3.1` 资产一致）；上一正式版本 **0.3.0（`versionCode=5`）**（12,366,800 字节，APK SHA-256 `e995e0d8f19c3a27daa6a89eedfb40fd2b6f88aff4f1a2eb313cfa5e17d9fc61`，GitHub Release `v0.3.0` 资产一致）；上一正式版本 **0.2.2（`versionCode=4`）** `app/build/outputs/apk/release/app-release.apk`（12,334,027 字节，V1+V2 签名，证书 SHA-256 `5fce00903aa91ab7704355f3bcdd1f4a51c1b48ce9be7b9b148455e47a165c43` 不变，APK SHA-256 `65b89dd2518ff67f4edf26bed5196465588da0878d978c439913a8cdb8d8ba81`）；GitHub Release `v0.2.2`（id `501315119`）的 `app-release.apk`、`app-release.apk.sha256`、`gitnote-update.json` 与本地构建一致。上一正式版本 **0.2.1（`versionCode=3`）**（12,317,645 字节，APK SHA-256 `6f00478c0c95644c37ae31f4022fd75bb05e4e655e55597ecbc27a1b24589df0`）保留在 GitHub Release `v0.2.1` 与本地 `rollback/gitnote-release-0.2.1.apk`。此前 0.2.0 正式包（`versionCode=2`，12,317,653 字节，APK SHA-256 `488d96f51c87b5c00372227d1ea0e9873c771521f44cbf43b84793e064da7171`）保留在 GitHub Release `v0.2.0`，客户端可从 0.2.0 应用内升级到 0.2.1。更早 0.1.0 构建（初始版 `b1ae8c4e...`、UI/README 优化版 `ba47dd7b...`）保留在本地 `rollback/`，用于同签名回退/对照。`ALLOW_API_BASE_OVERRIDE=false`，Release 不能运行时改 API 地址；DEX 仅含 `https://gitnote.pwapi.cn`，无 `pages.dev`/开发地址/密钥。应用图标已采用 GitHub 风格 04（黑白猫脸徽章，`src/main/res/mipmap-*` + `mipmap-anydpi-v26` 自适应图标）。此前内部测试版本 `0.2.0-phase2(2000)`（APK SHA-256 `f56943881afbacce9311f4a719de7ee5e13dd5b1b984b6313f004c371a71dd44`）已备份到本地被忽略目录 `rollback/gitnote-release-0.2.0-phase2-pre-0.1.0.apk`，版本号 2000 高于 0.2.1 的 3，仅用于内部回退，不能覆盖安装。
- Release 真机验证（2026-12-28，Redmi K20 Pro，中国移动 LTE + 后续 Wi-Fi `S-GDPI`）：卸载旧 debug 包后安装签名 Release；冷启动 `am start -W TotalTime=485ms`；匿名登录/会话创建成功（D1 新增用户/会话）；完成隐私引导并选择 4 个兴趣（D1 `user_preferences`/`user_interests` 同步）；推荐瀑布流、发现页、详情页加载正常；收藏 AFFiNE 后 D1 `user_bookmarks` 出现记录，收藏页可见；我的页统计（1 收藏 / 4 兴趣）正确；“清除全部个人数据”后 D1 用户/会话/收藏清零并回到引导页；logcat 无崩溃。Wi-Fi 阶段扩展验证：搜索 `note` 打开 joplin 详情，点赞/关注写入 D1（`user_likes=1`/`user_follows=1`），主题切深色写入 D1 后恢复系统，横屏与 1.3 倍字体渲染正常并恢复系统设置，清除数据后账号清理，logcat 无崩溃。
- Release 模拟器验证（2026-12-28，临时 Android 15 AVD，已清理）：安装签名 Release，匿名登录在 D1 新增用户/会话；选择“仅浏览，不参与统计”并跳过兴趣后信息流正常加载，D1 `analytics_enabled=0`、`onboarding_topics_json=[]`；冷启动 `TotalTime=3603ms` 为软件渲染模拟器数据，不作为性能基线。
- Debug APK：`app/build/outputs/apk/debug/app-debug.apk`（约 17MB），`applicationId=com.gitnote.app`，`minSdk=23`、`targetSdk=35`、`compileSdk=36`。
- 冷启动引导：隐私摘要（含「查看完整隐私摘要」弹窗）→ 选择「仅浏览，不参与统计」或「同意并继续」→ 兴趣分类多选可跳过 → `POST /v1/me/preferences` 写入偏好并同步 `user_interests` → 进入首页；选择 AI 后首屏为 AI 内容 + 探索内容混排。
- 首页：5 Tab `MochiTabScaffold`；`LazyVerticalStaggeredGrid` 双列瀑布流；生成封面占位（首字母渐变）；推荐/热门/新兴切换；骨架屏；下拉刷新；隐藏（不感兴趣）；曝光与行为事件上报。
- 详情页：媒体 `HorizontalPager`（按内容区分 `Fit/Crop`、加载失败提示可点击看原图、12s 超时、GIF 支持）、完整标题换行、`FlowRow` 统计与许可证文案、标签/简介去重与完整换行、评分权重与后端解释、README 原生 Markdown 渲染（标题/列表/任务项/表格横滑/引用/代码块复制/图片/安全链接/HTML 清洗/徽章过滤/长文折叠，选题语言切换与翻译状态提示）、Releases（空态/日期/正文展开/预发布标记）、相似项目（排除当前项目）；底部工具栏点赞/收藏/分享/打开 GitHub，底部留白适配手势导航栏避免内容被遮挡；停留 ≥3s 上报 `read` 带 `dwell_ms`；关注/取消关注带 pending 防重复与失败回滚。
- 收藏：默认收藏夹不可删除；新建/重命名/删除自定义收藏夹；详情页收藏到收藏夹；取消收藏确认；空态「去发现页逛逛」可切换 Tab；离线缓存优先显示。
- 发现：搜索防抖（350ms）、搜索历史、空态、分类 Chips、热门/新兴列表（`GET /v1/discover`）、筛选 Sheet（语言/最低 Star/创建时间/排序）可组合、可移除、清除筛选；筛选结果与空态正常。
- 动态：关注项目列表（离线回退缓存；文案明确“GitNote 当前不发送推送通知，更新信息以 GitHub 仓库页面为准”）；「我的」：匿名昵称修改、收藏/喜欢/关注/兴趣统计、主题（系统/浅色/深色）、玻璃效果开关与功耗提示弹窗、省电图形模式、匿名统计与个性化开关、兴趣与偏好 Sheet（分类 + 权重滑杆）、浏览历史 Sheet（打开详情/删除/清空）、清除本地缓存、清除全部个人数据（`DELETE /v1/me` 服务端用户及其点赞/关注/兴趣级联清空，本地回到引导页并重新匿名注册）、**检查更新**、关于/开源许可、开发者选项（仅 debug：API 地址覆盖、重新观看引导）。
- 应用内更新（0.2.0 新增，0.2.1 修复）：启动后每 6 小时自动检查一次（首次发现新版本时自动弹窗，同一版本用户主动选择“稍后”后不自动打扰），也可在「我的 → 检查更新」手动检查；`GET /v1/app/version` 返回版本号/更新说明/SHA-256/大小/下载地址；下载优先走后端中转 `/v1/app/download?version_code=N`，失败回退 GitHub Release 直链；下载到应用私有目录 `filesDir/updates` 并显示进度、可取消；完成后校验 SHA-256、大小、包名、版本号与签名证书；通过 FileProvider + `ACTION_VIEW` 调起系统安装器，Android 8+ 自动检查并引导“安装未知应用”权限，开启权限返回应用后自动继续调起系统安装器；失败/权限步骤提供浏览器下载兜底；不静默安装、不执行动态下发代码。
- 离线：停止本地 API 后下拉刷新显示缓存内容与「离线缓存」角标；强制停止后重启仍可展示缓存信息流；离线打开已缓存详情正常。
- 行为上报：QA 数据库确认 `user_interactions`（open/like/follow/bookmark/read，`read.dwell_ms=190788`）与 `feed_impressions`（按用户/日聚合）落库；`analytics_enabled=0` 时不上报。
- 未观察到应用崩溃（logcat 无 `FATAL EXCEPTION` / `AndroidRuntime` 崩溃）。

**真机验证（2026-12-28；Redmi K20 Pro，Android 14 / SDK 34，8GB RAM，1080×2340，MIUI 开发者版；`adb reverse tcp:8787 tcp:8787` 连接本机 QA API + 临时种子 24 个项目）**

- UI/README 优化轮次（签名 Release `ba47...` 覆盖安装保留数据，连接生产 `https://gitnote.pwapi.cn`）：首页卡片内边距/间距与两行标题截断；`krahets/hello-algo` 详情页完整标题、FlowRow 统计（完整显示 `Python`）、未标注许可证文案、评分权重/解释、相似项目；原生中文 README 显示「README.md · 原生中文 / 中文 · 原生」，Markdown 标题、链接、头图与长文折叠正常；`toeverything/AFFiNE` 详情页标题/统计、评分解释、Releases 日期与展开、相似项目、图片轮播（GIF 支持、失败提示与点击原图）、英文 README 回退原文与「中文 · 翻译未完成 / English 原文」标签（后端当日 Workers AI 免费额度耗尽返回 `ai_quota`，UI 显示中文未完成原因，不是伪造译文）；滚到底部确认相似项目卡片完整位于悬浮工具栏上方（底部留白 `112dp + navigationBars`）；点赞/收藏/关注切换正常且状态互相同步，我的页统计 1 收藏/1 喜欢/1 关注，动态页显示 hello-algo 与不推送提示，收藏页默认收藏夹显示 1 个项目，分享拉起系统 `MiuiChooserActivity`；logcat 无崩溃。
- 应用内更新真机端到端验证（2026-12-28，Redmi K20 Pro Android 14，生产 `https://gitnote.pwapi.cn` + GitHub Release）：① 同签名临时 0.1.9(1) 测试包（含更新代码）启动自动弹窗发现 0.2.0 → 后端中转下载（11.7MB，进度 2%→98%）→ SHA-256/签名/版本校验通过 → 首次未授权跳转系统“安装未知应用”设置（MIUI 二次风险确认）→ 返回后点击继续安装 → 系统安装器 `0.1.9 -> 0.2.0` → 升级成功，启动直接进入首页（引导状态/浏览历史保留），我的页显示 0.2.0 已是最新，logcat 无崩溃；② 该轮发现并修复：点击“安装更新”后 MochiDialog 旧重载会自动触发 `onDismissRequest`，导致权限引导/等待安装阶段弹窗消失并误记忽略版本；0.2.1 改用带关闭原因的 `MochiDialog` 重载并忽略 Action 关闭，仅在用户点“稍后/关闭”或外部返回时关闭，且 READY/NEED_PERMISSION/INSTALLING 阶段不再记忽略版本；`Lifecycle.Event.ON_RESUME` 检测权限设置返回，已授权则自动继续调起系统安装器，未授权则保留弹窗；③ 正式 0.2.0 从「我的 → 检查更新」发现 0.2.1(3) → 下载校验 → 系统安装器 `0.2.0 -> 0.2.1` → 升级成功并保留浏览历史/引导状态，我的页显示 0.2.1 与「当前已是最新版本 0.2.1」，logcat 无崩溃；④ 修复后权限流程专项验证：卸载后安装同签名临时测试包（`versionCode=2`、`versionName=0.2.0-e2e`，含修复代码，仅本地 `rollback/` 不提交），`REQUEST_INSTALL_PACKAGES` 默认 deny → 下载校验 0.2.1 → 点击“安装更新”进入系统权限设置 → 开启权限并确认 → 返回 GitNote 后自动调起系统安装器（无需再次点击）→ 安装正式 0.2.1(3) → 启动保留引导跳过状态，我的页显示 0.2.1 与「已是最新版本」，logcat 无崩溃。
- 真机未验证：线上英文 README 的 AI 译文成功展示（受免费额度限制）；原生中文候选文件（如英文默认 README + `README.zh-CN.md`）的线上真机展示；真机跨网络下的长文档流畅度与 3 天真机稳定性仍未验证。

- 安装 debug APK 成功；首次启动 `am start -W TotalTime=1068ms`，完成引导后首页内容正常（动态取色跟随系统壁纸为暖橙色；Mochi 玻璃 Tab 栏/卡片/底部工具栏渲染正常）。
- 从系统桌面强制停止后再次启动：`TotalTime=400ms`；约 1.0s 时截图仍为骨架屏，约 2.0s 时已显示缓存信息流（首次点击启动到内容可见约 1.5~2s，未做多轮 P95 统计，仍标记待验证）。
- 真机跑通：引导（同意统计 + 选择 AI/效率工具，服务端 `onboarding_topics` 与 `user_interests` 同步、`analytics_enabled=1`）、首页瀑布流滚动加载全部 24 条至「没有更多了」、详情页（媒体翻页指示、点赞、关注、收藏到默认收藏夹）、发现页搜索「note」、深色主题切换。
- 行为落库：`user_interactions` 记录 open/like/follow/bookmark/read（`read.dwell_ms=76092`）、`feed_impressions` 1 行；收藏/喜欢/关注各 1 条；logcat 无 `FATAL EXCEPTION` / ANR。
- 真机发现并修复：**玻璃模式下滚动页面时 Mochi Tab 栏收起为左下角灰色圆形悬浮按钮**（真机同样复现，非模拟器渲染问题）→ `MochiTabScaffold(collapseOnScroll = false)`，滚动时 5 个 Tab 始终固定显示，重新安装验证正常。
- 待说明：该真机为 Android 14 + 8GB 内存，不满足「Android 10~11 低端机」覆盖要求；低端机/Android 10~11、3 天稳定性与 P95 仍为 **待验证**。
- 设备状态（2026-12-29 更新）：测试真机（Redmi K20 Pro Android 14）已通过应用内更新从签名 Release 0.2.2 升级到 **0.3.0（`versionCode=5`）**，APK SHA-256 `e995e0d8...`，安装后保留引导跳过状态并正常进入新版动态首页；此前 0.2.2 安装回归等价于该升级链路；因 MIUI 禁止同签名降级安装，权限流程专项验证前卸载了旧测试包并重装临时测试包，随后通过应用内更新升级到正式 0.2.1，当前本地数据为「已跳过引导（仅浏览、不参与统计）」且无收藏/喜欢/关注/浏览历史测试数据；旧 QA debug 包已卸载。旧 QA debug APK 与占位地址 Release APK 保留在 `rollback/gitnote-qa-debug-pre-edge.apk`、`rollback/gitnote-release-placeholder-pre-edge.apk`；本轮临时测试包 `rollback/gitnote-update-e2e-test-0.1.9.apk`、`rollback/gitnote-update-e2e-test-0.2.0-fixed.apk` 仅用于本地验证（`rollback/` 已加入 `.gitignore`，不提交版本库）。

**待验证（需要真机 / 正式后端 / 凭据）**

- 待验证：至少 3 台真机（含 Android 10~11 低端机）连续 3 天稳定性与崩溃率（Phase 2 出口条件）。
- 待验证：首屏 P95 < 2s（本地网络/中端机）；软件渲染模拟器冷启动到首帧约 1~9s（首次 JIT 波动大），不可作为真机性能结论。
- 待验证：玻璃效果（`mochiGlassMaterials()`）在真机上的耗电与低端机性能；Redmi K20 Pro（Android 14）上视觉与交互已验证正常。
- 已验证：正式后端入口 `https://gitnote.pwapi.cn`（pwdns CNAME -> Cloudflare Pages `gitnote-api-edge`）与 HTTPS 证书；Release 默认读取 `api-endpoints.properties` 的生产地址，在 PC 国内宽带 WLAN 通过 `smoke:edge` 30/30（含认证/偏好/收藏夹/收藏读写/错误分支/临时账号清理），在 Redmi K20 Pro 中国移动 LTE 与 Wi-Fi `S-GDPI` 下均通过匿名登录与信息流加载，D1 可查新增用户且测试后已清理；Release APK 仅含生产入口、不含开发地址或密钥。之前关于 `https://gitnote-api-edge.pages.dev` 的 30/30、中国网络与完整 QA 记录仍保留在架构文档第 8 节，作为回退入口历史验证。
- 已验证（网络/适配）：Release 在真机中国移动 LTE IPv4 与 Wi-Fi `S-GDPI` IPv4 下均通过健康检查、匿名登录、内容加载、搜索、详情、点赞/关注、收藏、主题、清除账号及 D1 读写（以上完整业务 QA 在 `pages.dev` 入口完成；切换 `gitnote.pwapi.cn` 后已完成 PC 30/30 与双网络登录/信息流实测）；PC 国内宽带 WLAN IPv4 也通过；横屏与 1.3 倍字体渲染正常；Android 15 模拟器安装/登录/浏览正常。
- 待验证（网络/长期）：中国移动 LTE 到 Cloudflare IPv6 TLS 重置，OkHttp 实测自动回退 IPv4 但会增加延迟（系统 curl 默认 IPv6 会失败）；真机 Wi-Fi `S-GDPI` 无全局 IPv6 地址，Wi-Fi IPv6 仍未测；其他运营商、Android 10~11 低端真机、多台真机连续 3 天/后端 24–48h 稳定性、pwdns 子域与 `*.pages.dev` 长期可用性仍待验证；修改 pwdns 记录后若手机缓存旧 `error.pwdns.org`，需刷新 DNS 或重连 Wi-Fi。
- 待验证：release 混淆（当前 `isMinifyEnabled=false`）；应用图标已接入 GitHub 风格 04（黑白猫脸徽章自适应图标，真机应用信息页已确认）；`versionCode` 已从 `0.1.0` 的 `1` 起步，后续正式发版按 `2, 3, ...` 递增。同签名覆盖升级已实测：旧占位 Release 与当前 Release 证书一致，`adb install -r` 旧包后再覆盖安装当前包均成功且无需卸载；0.1.0 已完成构建、签名校验、字符串扫描、图标展示与 `gitnote.pwapi.cn` 双网络真机安装验证（切换域名后未重跑完整业务回归，业务代码未变）；旧内部测试包 2000 因降级限制不可直接覆盖 0.1.0。
- 待验证：多语言/大字体/横屏/平板与折叠屏适配；未做专门的真机旋转回归。
- 待验证：README AI 翻译的线上成功译文（当日 Workers AI 免费 10,000 neurons 耗尽，应用显示原文与翻译未完成提示；本地单元测试覆盖占位符保护、分块、缓存与失败回退）；英文仓库中部分 GitHub 外链图片在真机网络下可能加载缓慢，已提供超时失败文案与点击查看原图。
- 关注语义：当前只维护关注列表并在动态页展示，不发送推送通知，也不生成服务端更新动态；应用内提示已如实说明。
- 待验证：Android Keystore 异常回退路径的真机覆盖（当前实现失败时退回内存 token）。

## 2. 目录结构

```
android/
├─ gradlew / gradlew.bat / gradle/wrapper/   # Gradle 9.6.1 Wrapper（离线可复用本机 gradle 缓存）
├─ settings.gradle.kts / build.gradle.kts / gradle.properties
├─ api-endpoints.properties                 # 集中 API 入口默认值：dev/staging/prod（无密钥）
├─ keystore/（被忽略）+ keystore.properties（被忽略） # 既有发布签名，禁止重建
├─ rollback/（被忽略）                       # 旧 APK 回滚备份
└─ app/
   ├─ build.gradle.kts                        # AGP 9.1.1、版本 0.2.1(3)、环境校验与 BuildConfig 注入
   └─ src/
      ├─ debug/AndroidManifest.xml + res/xml/network_security_config.xml   # 仅 debug 允许明文 HTTP（本地 API）
      ├─ main/res/xml/update_file_paths.xml     # FileProvider 仅暴露 filesDir/updates
      ├─ test/java/.../TextFormatTest.kt、core/markdown/MarkdownParserTest.kt、core/update/UpdateVersionTest.kt  # 纯函数、Markdown 解析与更新版本校验单元测试
      └─ main/java/com/gitnote/app/
         ├─ GitNoteApplication.kt              # AppContainer（手动 DI）、Coil ImageLoader、定时 flush 事件
         ├─ MainActivity.kt / GitNoteApp.kt    # 主题、作用域 ViewModelStore、MochiNavHost、5 Tab、路由、全局更新弹窗
         ├─ core/
         │  ├─ model/Models.kt                 # 与 /v1 API 对应的 @Serializable DTO（含 README 语言/翻译与 AppUpdateDto）
         │  ├─ markdown/MarkdownParser.kt      # 自定义 Markdown AST 解析、HTML 清洗、URL 解析与徽章过滤
         │  ├─ markdown/MarkdownRenderer.kt    # Compose Markdown 渲染（代码块复制/表格横滑/图片超时与点击原图）
         │  ├─ update/UpdateVersion.kt         # 版本比较、强制更新判断、SHA-256 规范化、进度/大小格式化
         │  ├─ update/AppUpdateManager.kt      # APK 下载/校验/签名检查/FileProvider 安装/权限设置
         │  ├─ common/TextFormat.kt            # 数字/日期时间/标签/摘要格式化（minSdk 23，无 java.time）
         │  ├─ common/ExternalLinks.kt         # 外链校验与 ACTION_VIEW / 分享
         │  ├─ datastore/SettingsStore.kt      # DataStore Preferences（主题、玻璃、开关、权重、设备 ID 等）
         │  ├─ datastore/TokenStore.kt         # Android Keystore AES-GCM 保存会话 token
         │  ├─ database/GitNoteDatabase.kt     # SQLiteOpenHelper：信息流/详情/收藏/历史/待上报/hidden 缓存
         │  ├─ network/ApiClient.kt            # OkHttp 4.12 + kotlinx.serialization；匿名注册、401 刷新重试、错误归类
         │  ├─ network/EventRecorder.kt        # 曝光与交互事件队列、去重、批量上报（≤50/批）
         │  └─ designsystem/Theme.kt + Components.kt  # GitNoteTheme、玻璃门控、RepoCard/RepoCover/骨架/空态等
         ├─ data/GitNoteRepository.kt          # 缓存优先仓库层（feed/detail/discover/search/bookmarks/history/me/prefs）
         └─ feature/
            ├─ feed/        FeedViewModel + FeedScreen
            ├─ detail/      DetailViewModel + DetailScreen
            ├─ discover/    DiscoverViewModel + DiscoverScreen
            ├─ bookmarks/   BookmarksViewModel + BookmarksScreen
            ├─ activity/    ActivityViewModel + ActivityScreen
            ├─ profile/     ProfileViewModel + ProfileScreen（含检查更新入口）
            ├─ update/      UpdateViewModel + UpdateDialog（检查、下载、校验、安装状态）
            └─ onboarding/  OnboardingViewModel + OnboardingScreen
```

## 3. 构建与运行

要求：JDK 17+（本机使用 `D:\Android Studio\jbr`，JDK 21.0.10）；Android SDK Platform 36 与 Build-Tools；`ANDROID_HOME` 指向 SDK。

```bash
cd android
export JAVA_HOME="/d/Android Studio/jbr"          # Git Bash 示例
export ANDROID_HOME="$LOCALAPPDATA/Android/Sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"

./gradlew assembleDebug
./gradlew testDebugUnitTest
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

配置后端地址（集中配置在 `android/api-endpoints.properties`，当前默认值）：

```properties
apiBaseUrl.dev=http://10.0.2.2:8787
apiBaseUrl.staging=
apiBaseUrl.prod=https://gitnote.pwapi.cn
```

```bash
# Development（debug，默认 10.0.2.2:8787；真机可传局域网地址）
./gradlew assembleDebug
./gradlew assembleDebug -Pgitnote.apiBaseUrl.dev=http://192.168.1.10:8787

# Staging（保留构建类型；必须显式提供 HTTPS，当前无独立 Staging 后端）
./gradlew assembleStaging -Pgitnote.apiBaseUrl.staging=https://staging.example

# Production（release，必须为 HTTPS；默认读取 api-endpoints.properties 的 prod 地址）
./gradlew assembleRelease
# 临时覆盖（会做 HTTPS 校验；最终生产地址仍以集中配置为准）
./gradlew assembleRelease -Pgitnote.apiBaseUrl.prod=https://api.example.com
```

优先级：`-Pgitnote.apiBaseUrl.<env>` > 旧参数 `-Pgitnote.apiBaseUrl` > `api-endpoints.properties`。Release/Staging 传入 `http://` 会直接构建失败；Debug 包在「我的 → 开发者选项 → API 地址」可运行时覆盖（仅 `ALLOW_API_BASE_OVERRIDE=true` 的 debug 构建显示），用于真机连接局域网后端；Release 中该覆盖被网络层与配置层双重禁用。未来更换域名只改 `api-endpoints.properties` 对应行或用构建参数，不需要改页面/Repository。

本地联调：启动后端 `cd backend && node apps/cli/src/main.ts serve --port 8787`（需先 `npm run db:migrate`、`npm run seed:config` 并通过 CLI `import` 或 `tick` 产生已发布内容）。

## 4. 依赖与工程决策（Phase 2 初始实现）

- **Mochi**：`io.github.feice11:mochi-compose:0.8.1` + `mochi-icons:0.8.1`（同调研锁定版本）；Compose BOM `2026.02.00`、`activity-compose 1.12.3`、Kotlin/Compose/Serialization 插件 `2.3.21`、AGP `9.1.1`、Gradle `9.6.1`。
- **OkHttp 4.12.0**（而非 5.x）：`okhttp-android:5.5.1` 要求 compileSdk 37，与锁定 compileSdk 36 冲突；4.12.0 亦满足 Coil 3.4.0 POM 约束。
- **DataStore Preferences 1.2.1**（而非 1.3.0）：`datastore-core:1.3.0` 的 manifest `minSdk=24`，与项目 `minSdk=23` 冲突。
- **Coil 3.4.0**（`coil-compose`/`coil-network-okhttp`/`coil-svg`/`coil-gif`）：只对非生成封面加载网络图；后端生成封面（`storageMode=generated` 或 `/v1/covers/`）在卡片上使用本地首字母渐变占位，避免 1200×630 SVG 在窄卡片中裁切失调；详情页仍加载完整 SVG；README 中的 GIF 与图片由 Coil 加载。
- **未引入 Retrofit / Room / Hilt**（减少 KSP/注解处理与版本风险）：网络层为 OkHttp + kotlinx.serialization 手写 `ApiClient`；本地缓存用 `SQLiteOpenHelper`（`gitnote_cache.db`）；依赖注入为 `AppContainer` + CompositionLocal + `appViewModel` 工厂。后续阶段如需迁移到 Room/Hilt，可保持 Repository 接口不变。
- **事件队列**：`pending_events`/`pending_impressions` 写入本地 SQLite，`EventRecorder` 600ms 去抖 + 应用级 30s 周期 flush，批量 ≤50，幂等 `client_event_id`；关闭匿名统计立即停止记录并清空待上报队列。
- **安全与 API 入口**：GitHub Token 与 AI Key 不进入 APK；仅保存匿名会话 token（Android Keystore AES-GCM）；debug 明文 HTTP 仅通过 debug 专属 `network_security_config.xml` 放行；Release 只允许构建期注入的 HTTPS 地址，`ApiClient`/`GitNoteApplication`/`GitNoteRepository` 拒绝运行时覆盖；APK 已扫描无开发地址与本地密钥值。应用内更新新增 `REQUEST_INSTALL_PACKAGES` 权限与仅暴露 `filesDir/updates` 的 `FileProvider`；下载的安装包必须通过 SHA-256、包名、版本号与签名证书校验后才会调起系统安装器，且明确不支持静默安装。域名迁移与回滚步骤见 [`../docs/architecture/API-ENTRY-ARCHITECTURE.md`](../docs/architecture/API-ENTRY-ARCHITECTURE.md)。

## 5. 已验证的 Mochi 0.8.1 用法与注意点

- `MochiText`/`Text` 无 `fontWeight` 参数，统一用 `style = MochiTheme.textStyles.xxx.copy(fontWeight = FontWeight.Y)`。
- `Modifier.mochiNavSharedElement` 需要 `CornerBasedShape`；`MochiRoundedRectangle`/`RoundedCornerShape` 可用。
- `MochiSheet` 的 `hideNavigationBar` 默认 `true` 会切系统栏，项目内统一传 `false`；关闭面板使用 `sheet.hide()` 并在 `onDismiss` 回调里清理 UI 状态与跳转，避免在隐藏动画未结束时导航导致转场卡住。
- 使用 `mochiGlassMaterials()`（玻璃）与 `MochiMaterials()`（纯色）切换；`MochiGraphics.level = MochiGraphicsLevel.Mid` 对应「省电图形模式」。
- `MochiTheme` 下切换玻璃/纯色材料会导致位于该主题内的 `rememberSaveable` 丢失，因此 5 Tab 选中状态（`rememberMochiTabScaffoldState`）已提升到 `GitNoteTheme` 外层。
- 从 `MochiLargeTitleScaffold` 页面（「我的」浏览历史）跳详情时，默认 `IosPush` 共享顶栏转场在模拟器上会卡在转场遮罩（整屏底色）；该入口显式使用 `MochiPageTransition.MochiDepthPush`，返回状态保留正常。其余卡片入口使用来源变形（`mochiNavSource`/`mochiNavSharedElement`）转场。
- 未使用 `MochiSkeleton`（Phase 0 记录其在无窗口模拟器崩溃），改为自定义 `SkeletonBox` 微光占位。
- `MochiDialog` 点击 action 后会自动调用 `onDismissRequest`（旧 `() -> Unit` 重载与带 `MochiDialogDismissReason` 的重载均如此）；需要按阶段保持打开的弹窗应使用带 `MochiDialogDismissReason` 的重载并忽略 `Action`，仅在用户点击“稍后/关闭”时由 action 回调关闭，或仅在 `OutsideTap`/`Back` 时关闭（更新弹窗即此实现）；`MochiTabScaffold` 的 `collapseOnScroll` 默认为 `true`，在玻璃模式下滚动会在左下角显示灰色圆形当前 Tab 按钮，真机观感不佳；项目显式传 `collapseOnScroll = false`，保持 5 Tab 常驻。

## 6. 页面与功能对应

| 任务 | 实现位置 | 说明 |
| --- | --- | --- |
| P2-1 工程与基础设施 | `AppContainer`、`ApiClient`、`EventRecorder`、`SettingsStore`、`TokenStore`、`GitNoteDatabase`、`GitNoteRepository` | 首次启动 `ensureSession()` 自动 `POST /v1/auth/anonymous`；401 自动刷新 token 重试一次；429/5xx/离线统一 `ApiResult.Failure` 文案；缓存优先 + 离线回退 |
| P2-2 设计系统 | `core/designsystem/Theme.kt`、`Components.kt` | `GitNoteTheme`、玻璃门控低端提示、主题切换、`RepoCard`/`RepoRow`/`RepoCover`/`GeneratedCover`/`SkeletonBox`/`EmptyStateView`/`ErrorState`/`TagPill`/`OfflineCacheBadge` |
| P2-3 首页瀑布流 | `feature/feed` | 双列交错瀑布流、频道切换、兴趣首屏混排（`forYou` 签名：兴趣分类 + 探索交错）、隐藏不感兴趣、曝光快照（900ms 去抖）与行为上报 |
| P2-4 详情页 | `feature/detail` | 媒体 Pager、完整标题、FlowRow 统计/许可证、标签与简介去重、评分权重/解释、Markdown README（原生中文优先 + AI 翻译语言切换/状态提示）、Releases、Similar、底部玻璃工具栏与安全留白、点赞/收藏/分享/关注、停留计时 |
| P2-5 发现页 | `feature/discover` | 搜索（`/v1/search`，防抖、历史、空态）+ 列表模式（`/v1/discover`，频道/分类/筛选）；筛选 Sheet 与可移除条件 Chips |
| P2-6 收藏 | `feature/bookmarks`、`DetailScreen` 收藏 Sheet | 收藏夹 CRUD、卡片取消收藏确认、离线缓存、空态跳发现 |
| P2-7 我的 | `feature/profile` | 匿名昵称、统计、主题/玻璃/省电、隐私开关、兴趣权重与分类、浏览历史、清除缓存/全部个人数据、检查更新、关于/许可、debug 开发者选项 |
| 应用内更新（0.2.0 起，0.2.1 修复） | `feature/update`、`core/update`、`GitNoteApp` | 自动/手动检查、更新弹窗与更新说明、下载进度/取消、SHA-256 与签名/版本校验、系统安装器与权限引导（授权返回自动继续）、浏览器兜底 |
| P2-8 冷启动引导 | `feature/onboarding` | 隐私摘要（可选统计）→ 兴趣分类（可跳过）→ 初始化偏好与兴趣，首屏按兴趣混排 |
| 动态（补充 Tab） | `feature/activity` | 关注项目列表（复用 `/v1/follows` + 缓存），空态回首页 |

## 7. 后端配合改动（同一阶段已落到 `../backend/`）

- 新增 `POST /v1/interactions`（事件类型白名单、`client_event_id` 幂等、≤50 条/批）与 `POST /v1/feed/impressions`（按用户/日聚合，最多 300 条）；`GET /v1/config` 的 `features.interactions=true`。
- 新增 `GET /v1/discover`（`channel=recommend|hot|new`、`category`、`language`、`min_stars`、`max_stars`、`created_days`、`sort=relevance|stars|updated`、游标分页、公开缓存 300s），供发现页非搜索列表使用；`/v1/search` 契约保持不变。
- `PUT /v1/me/preferences` 写入 `onboarding_topics` 时同步 `user_interests`（显式兴趣 `score=0.9`、取消的分类标记 `removed=1`），使 `/v1/me` 的 `stats.interests` 与后续推荐可用。
- 后端测试见 `../backend/README.md`（当前 62 项通过，含应用更新接口 5 项）。
- README 原文/语言/原生中文文件与 AI 翻译（`GET /v1/repos/{owner}/{repo}/readme?lang=zh|original&retry=1`，D1 `0004_readme_content.sql` 缓存表与每日限额），详见 `../backend/README.md`。
- 应用内更新接口（`GET /v1/app/version`、`GET /v1/app/download?version_code=N`）与 GitHub Release 清单 `gitnote-update.json` 配合，详见 `../backend/README.md`。

## 8. 已知限制（Phase 2 内部版）

- 事件上报仅在 `analytics_enabled=true` 时记录；关闭时本地待上报队列会被清空。
- 相似项目、浏览历史等无卡片来源入口的导航动画与卡片入口略有差异（见第 5 节）。
- 首次进入部分页面（如「我的」「发现」）在模拟器软件渲染下可能出现首帧点击被吞（JIT 编译期间），真机流畅度待验证。
- 首页离线角标位于头部下方，滚动时与卡片顶部轻微重叠；发现页空态按钮在首屏底部可能被玻璃 Tab 栏部分遮挡（可上滑点击），均为视觉细节问题，列入后续打磨。
- 从强制停止状态启动到缓存信息流可见在 Redmi K20 Pro 上约 1.5~2s（约 1s 时仍显示骨架屏），后续可通过同步读取缓存/预取进一步压缩。
- 未实现 Phase 3/4 功能：举报入口、关注动态内容更新流（当前关注仅展示列表，不推送）、服务端个性化排序、R2 图片等。
- README 翻译失败/超时/额度不足时展示原文和原因，不伪造中文译文；翻译由用户本机配置的 OpenAI 兼容 API 按需执行（BYOK），机器翻译可能有遗漏，超长文档可能标记部分翻译；未配置 AI 时仅展示原文并引导前往 AI 设置。
- 应用内更新下载完整 APK（约 12MB），不是增量补丁或静默热修复；依赖后端版本接口/GitHub Release 可用、系统允许安装未知应用且后续包保持同一签名证书。系统安装器仍会要求用户确认；部分定制系统（如 MIUI）可能增加二次确认或安全扫描步骤。0.1.0 客户端尚无检查更新代码，升级到 0.2.x 需手动安装一次；0.2.0 及之后版本支持应用内更新（已真机验证 0.2.0 → 0.2.1）。
