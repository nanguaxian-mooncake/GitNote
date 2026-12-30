# GitNote

GitNote 是一个面向中文用户的 GitHub 开源项目发现与收藏应用：用更轻松的方式浏览值得关注的开源项目、理解项目能做什么、收藏并持续追踪更新。

当前版本 **0.5.1** · Android 6.0+（minSdk 23）· Kotlin + Jetpack Compose

[下载 APK](https://github.com/wzhdgithub/GitNote/releases/latest) · [许可证 Apache-2.0](LICENSE) · [架构文档](docs/architecture/API-ENTRY-ARCHITECTURE.md) · [动态发现与推荐架构](docs/architecture/DISCOVERY-RECOMMENDATION-UPGRADE.md)

---

## 界面截图

以下均为 Redmi K20 Pro（Android 14）真机截图。

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/01-home-feed.png" width="250" alt="首页推荐信息流"><br><sub>首页 · 推荐信息流</sub></td>
    <td align="center"><img src="docs/screenshots/02-repo-detail.png" width="250" alt="项目详情页"><br><sub>项目详情与收藏/关注</sub></td>
    <td align="center"><img src="docs/screenshots/03-discover.png" width="250" alt="发现页分类与榜单"><br><sub>发现 · 分类与热门榜单</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/04-search.png" width="250" alt="搜索项目"><br><sub>搜索 · 关键词查找项目</sub></td>
    <td align="center"><img src="docs/screenshots/05-bookmarks.png" width="250" alt="收藏页"><br><sub>收藏 · 收藏夹管理</sub></td>
    <td align="center"><img src="docs/screenshots/06-activity.png" width="250" alt="动态页关注项目"><br><sub>动态 · 关注的项目列表</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/07-profile.png" width="250" alt="我的页面与主题设置"><br><sub>我的 · 统计、主题与隐私</sub></td>
    <td align="center"><img src="docs/screenshots/08-dark-home.png" width="250" alt="深色模式首页"><br><sub>深色模式</sub></td>
    <td></td>
  </tr>
</table>

---

## 功能特性

### 发现值得关注的开源项目

- **动态模块首页**：推荐页按后端动态模块展示紧凑趋势列表、整行精选、双列瀑布流与横向专题，支持「推荐 / 热门 / 新兴」切换。
- **精选月刊**：发现页新增独立「精选月刊」入口（不新增底部 Tab、不混入首页推荐），按「全部 / 月刊 / 每周热点 / 项目讲解」浏览来自 HelloGitHub 的精选开源项目；月刊按期号倒序并支持历史期数选择，热点与讲解按文章发布时间展示原文链接；项目卡片展示 GitHub 名称、语言、Star 与收录来源，同一仓库被多个来源收录只展示一张卡片并汇总来源；点击进入现有项目详情页，详情页展示「精选来源收录」与原站链接。仅索引仓库与原文链接，不转载 HelloGitHub 编辑简介、文章正文或图片。
- **兴趣偏好**：首次启动可选择感兴趣的领域（AI、效率工具、开发工具、数据库等），信息流优先展示相关分类，同时保留探索内容。
- **不感兴趣**：对不想看到的项目可一键隐藏，后续信息流会减少同类内容。
- **离线缓存**：浏览过的信息流、详情与收藏会缓存到本地，弱网或离线时仍可查看。
- **刷新与分页**：下拉刷新、滚动加载更多、骨架屏占位与明确的空态/错误重试。

### 看懂一个项目

- **项目详情**：按「基础信息 → 项目介绍（项目简介/为什么值得看）→ 项目特色（核心亮点/主要功能）→ 技术信息 → 近期版本 → README 入口」组织内容；展示多图轮播、标题与中文简介、Star / Fork / 语言 / 贡献者统计、许可证与外部链接；不展示质量评分。
- **README 独立阅读页**：详情页提供 README 入口进入独立二级页，完整渲染标题、列表、任务项、表格、引用、代码块（可复制）、链接与图片；解析 README 相对图片/链接路径，徽章以紧凑标签排版，HTML 只保留安全文本、图片与链接，不执行脚本；返回详情页保持原滚动位置。
- **README 中文显示**：详情页进入 README 二级页时优先展示仓库自带的中文 README（根目录如 `README.zh-CN.md`、嵌套路径如 `support/readme/README_ZH.md`，以及默认 README 中中文链接指向的本地化目录 `docs/zh-CN/README.md`）；无原生中文时默认展示原文，不进行任何官方 AI 翻译。用户可在「我的 → AI 设置」配置自己的 OpenAI 兼容 API（BYOK），由设备本地按需翻译并缓存；未配置、失败或超时均保留原文并提示原因，不伪造译文。
- **图片加载**：首页封面、详情图集、README 图片与头像通过安全图片代理（仅允许 GitHub 图片域名）和 Coil 本地磁盘/HTTP 缓存加载，支持超时保护、失败提示与点击查看原图；README/详情图片加载超时 25 秒。
- **更新与相似项目**：Release 版本卡展示版本号、Latest/预发布标识与发布时间，按发布时间倒序；更新说明支持 Markdown 排版与折叠展开，保留 GitHub 完整 Release 链接；相似项目推荐排除当前项目；关注项目后可在动态页集中查看，当前不发送推送通知，版本更新以 GitHub 仓库为准。
- **点赞 / 收藏 / 分享 / 关注**：底部工具栏一键操作，状态失败可回滚；收藏时可保存到默认收藏夹或自定义收藏夹；分享调用系统分享面板。

### 搜索与筛选

- **防抖搜索**：按项目名、简介、场景或语言搜索，带搜索历史记录。
- **分类与榜单**：按 AI、Android、iOS、Windows、macOS、Linux、Web、开发工具、音乐、视频、游戏、自动化、效率工具、数据库、网络工具、自托管服务等分类浏览。
- **组合筛选**：语言、最低 Star、创建时间与排序方式可组合筛选，也可一键清除。

### 收藏与持续追踪

- **收藏夹**：默认收藏夹 + 自定义收藏夹，支持新建、重命名、删除与按收藏夹查看。
- **动态**：集中查看已关注的项目列表；当前不发送更新推送通知，项目更新请以 GitHub 仓库页面为准。
- **我的**：匿名昵称修改、收藏 / 喜欢 / 关注 / 兴趣统计、浏览历史管理、缓存清理与清除全部个人数据。

### 应用内更新

- **自动检查更新**：进入首页后按 6 小时间隔自动检查，也可在「我的 → 检查更新」手动检查；显示当前版本、最新版本、更新说明与安装包大小。
- **下载与安全校验**：通过 GitNote 后端中转下载 GitHub Release 的 APK（失败时回退 GitHub 直链），显示进度并支持取消；下载后校验 SHA-256、应用包名、版本号与签名证书，必须与当前应用一致才允许安装。
- **系统安装**：校验通过后通过 FileProvider 调起 Android 系统安装器；首次安装若未授权，会引导开启「安装未知应用」，授权返回后自动继续调起系统安装器；也提供浏览器下载兜底。不静默安装、不动态下发或执行代码，升级保留本地数据。

### 隐私与个性化

- **无需注册**：首次使用自动创建匿名账号，用于同步收藏、喜欢、关注和兴趣偏好。
- **隐私引导**：首次启动说明数据范围与内容可信边界，可选择「仅浏览，不参与统计」或「同意并继续」。
- **匿名统计开关**：曝光、点击与停留时长等匿名事件可按需关闭，关闭后立即清空待上报队列。
- **主题与性能**：系统 / 浅色 / 深色主题、玻璃效果开关、省电图形模式，适配不同设备性能。
- **数据掌控**：可随时清空本地缓存、浏览历史，或在「我的」中删除全部个人数据（服务端级联删除）。

---

## 下载与安装

1. 打开 [Releases](https://github.com/wzhdgithub/GitNote/releases/latest) 下载最新 `app-release.apk`（当前为 `0.5.1`，`versionCode=10`）。
2. 允许浏览器/文件管理器安装未知来源应用后安装。
3. 应用会把项目数据同步到 GitNote 后端服务；当前公共 API 入口为 `https://gitnote.pwapi.cn`。
4. **从 0.1.0 升级需手动安装一次 0.2.x**；安装 0.2.0 及之后版本后，可在应用内「我的 → 检查更新」下载并安装后续版本（需在系统中允许 GitNote 安装未知应用）。

- 当前 APK 使用内部发布证书签名（SHA-256：`5fce00903aa91ab7704355f3bcdd1f4a51c1b48ce9be7b9b148455e47a165c43`）。后续正式版本保持同一签名，才能覆盖升级并保留本地数据。
- 0.5.1 APK SHA-256：`ec783160cd4f2a7902fa524d3cce4915703252df493ae5f8c04e26b74541f76a`（12,514,385 字节；完整校验值见 Release 附件）。上一版本 0.5.0（`5c742892...`，12,514,253 字节）、0.4.1（`71499ee6...`，12,448,712 字节）、0.4.0（`daf29ee1...`，12,448,727 字节）、0.3.1（`1f66ba76...`）、0.3.0（`e995e0d8...`）与 0.2.2（`65b89dd2...`）保留在 GitHub Release。
- 如从早期内部测试包（`0.2.0-phase2`，版本号 2000）升级，需要先卸载旧测试包；普通用户直接安装 `0.5.1` 即可；0.2.0 及以上用户可在应用内「我的 → 检查更新」升级到 `0.5.1`。

---

## 技术概览

- **Android**：Kotlin、Jetpack Compose、Mochi Compose 设计系统、OkHttp、kotlinx.serialization、Coil（含 GIF）、DataStore、SQLite 离线缓存、Android Keystore 会话存储、自定义 Markdown 解析/渲染。
- **后端**：Cloudflare Workers + D1；API Worker 处理 `/v1/*`、匿名认证、内容、收藏、偏好、事件、Android 版本检查与 APK 中转下载；Engine Worker 负责发现任务与确定性规则提取（iOS/Android 概览、项目简介、核心亮点、主要功能、基本信息均由 GitHub 元数据与原生 README 规则清洗生成，不调用任何官方 AI 服务）。
- **边缘入口**：Cloudflare Pages Functions + Service Binding 固定转发到 API Worker，不复制业务代码、不经过 `workers.dev`；当前通过自定义域 `https://gitnote.pwapi.cn` 提供 HTTPS 入口。
- **API 协议**：统一响应包络 `{ data, meta }` / `{ error }`，请求体上限 64KB，支持 ETag 缓存与匿名会话 token。

开发与运维文档：

- [API 入口架构、部署、中国网络测试与迁移回滚](docs/architecture/API-ENTRY-ARCHITECTURE.md)
- [API 入口决策记录 ADR](docs/architecture/ADR-API-ENTRY.md)
- [后端开发、部署与 API 概览](backend/README.md)
- [Android 构建、签名、QA 记录与已知限制](android/README.md)
- [调研与设计资料](research/README.md)

---

## 当前版本说明与已知限制

当前为 **0.5.1 版本**：修复精选频道「全部/月刊」加载失败、精选水合未写入 GitHub Release/贡献者/封面图，以及进入精选月刊偶发整屏灰色卡住的问题；「精选月刊」独立频道（发现页入口、HelloGitHub 来源筛选、历史期数、详情页「精选来源收录」，仅索引 GitHub 仓库与原文链接）；AI 架构已调整为规则提取 + 客户端 BYOK（无任何官方 AI 服务、共享额度或服务端用户密钥）：项目简介、核心亮点、主要功能、基本信息、README 与 Release 直接由 GitHub 数据与原生 README 规则清洗生成；README 独立二级页支持原生中文优先（含嵌套路径与 README 内中文链接）与完整 Markdown 渲染；需要 AI 翻译时由用户在自己的设备上配置 OpenAI 兼容 API，经统一客户端直连并本地缓存；Release 版本卡与更新说明折叠重排；首页推荐升级为动态模块；核心浏览、搜索、详情、收藏、关注与应用内更新流程已可用，但仍有以下限制：

- 公共 API 使用免费社区子域 `gitnote.pwapi.cn`（CNAME 到 Cloudflare Pages），无 SLA、可能调整或回收，也不提供备案；`gitnote-api-edge.pages.dev` 作为技术回退入口保留。
- 中国大陆部分蜂窝网络到 Cloudflare 的 IPv6 路径存在 TLS 重置，应用会回退 IPv4，可能增加请求耗时；`pwdns` 解析修改后如遇旧缓存，需要刷新 DNS 或重连网络。
- 目前只在 Redmi K20 Pro（Android 14）和临时 Android 15 模拟器做过验证；Android 10~11 低端真机、联通/电信网络、多设备连续运行稳定性与后端长时间稳定性仍待验证。
- 后端暂未实现公网限流与 Web CORS；当前入口主要服务 Android 客户端。
- Release 暂未开启代码混淆（后续版本改进）。
- 搜索优先返回后端已收录并发布的中文项目目录；本地结果不足时，会通过 GitHub 实时搜索兜底补充结果（结果缓存并受限流影响）。实时兜底结果只有 GitHub 原始信息，首次点击详情时会按需抓取并按规则生成中文详情后进入本地目录，之后可正常点赞、收藏与关注；它们不会立即拥有 AI 精修摘要与实拍封面。
- 首页推荐来自后端已发布目录，不是 GitHub 全站实时榜单；新项目由后端发现任务持续补充。
- 项目介绍默认完全由确定性规则引擎生成：简介优先取原生中文 README 的 Introduction/Overview/About 等章节或开头说明，无原生中文时使用 GitHub Description；亮点与主要功能从 Features/Highlights/核心特性/主要功能等章节提取并去重；资料不足时隐藏对应模块，不编造能力。清单中不混入项目名、语言、Star、Fork、许可证、更新时间或“项目简介：”等模板噪音。
- AI 功能全部可选且采用 BYOK：在 Android「我的 → AI 设置」中可新增、编辑、删除、切换多个 OpenAI 兼容 API 配置（DeepSeek/SiliconFlow/OpenAI/OpenRouter 仅提供无密钥模板），支持真实连接测试并区分密钥错误、模型不存在、额度不足、HTTP 429、网络异常、超时与接口不兼容。API Key 仅加密保存在用户本机（Android Keystore AES-GCM），不写入 GitNote D1/KV/公开配置/URL/日志；删除配置会同步清除密钥。GitNote 不提供官方密钥、默认模型或共享额度，未配置 AI 时不发起任何 AI 请求，基础资料照常展示。
- 设备本地 README 翻译按 Markdown 结构分块（默认最多 8 块、每块约 1800 字符），保护代码块/图片/链接占位符，结果按仓库、原文 SHA-256、路径、目标语言、模型与参数缓存（不缓存 API Key，不估算或冒充真实费用账单）；主动“重新翻译”可绕过缓存。超长 README 可能仅翻译前部并标记为部分翻译，机器翻译质量以原文为准。
- 相似项目使用后端规则推荐，不依赖官方 AI 嵌入或重排序服务。
- 应用内更新采用“检查版本 → 下载完整 APK → 校验 SHA-256/签名/版本 → 系统安装器确认”的方式，不是静默安装或代码热补丁；需要系统允许 GitNote 安装未知应用，部分定制系统可能额外要求确认。更新依赖 GitHub Release 与后端版本接口可用，且后续安装包必须保持同一签名证书。
- 精选月刊（HelloGitHub）生产 D1 已应用 `0010_featured_hellogithub.sql` 与 `0011_featured_hydrate_control.sql`，当前 217 个来源记录（月刊 129 期、每周热点 25 篇、项目讲解 63 篇）、4585 条来源条目；截至 2026-12-30T06:45Z，4508 个去重仓库中 233 个已补全官方资料，其余 4275 个待补全。当前实现已为水合写入真实 GitHub Release、贡献者和经过校验的 README/OG 图片，并优先排队「每周热点 / 项目讲解」；但 Cloudflare D1 免费版账户当日行写入额度（由后台发现与水合任务共同消耗）已用完，剩余 230 个每周热点/项目讲解任务及后续月刊任务将在 UTC 次日 00:00（北京时间 08:00）配额恢复后由 Engine Cron 的精选专用通道自动继续，未水合来源仍如实显示「正在同步」，不伪造项目卡片。全量历史仓库需按免费配额持续多日分批补齐。HelloGitHub 站内热点速递在 2022-06~2025-03 期间部分内容仅发布在微信公众号、讲解仓库 2023-03 后未更新，属于上游历史缺口；仅索引元数据与原文链接，不转载编辑正文或图片。
- 项目内容由公开 GitHub 元数据与 README 规则清洗生成，AI 翻译仅由用户自带 API 按需触发，仅供发现与参考；具体以项目官方仓库为准。如项目作者希望下架内容，可通过 Issue 联系处理。

---

## 许可证与署名

本项目采用 **Apache License 2.0** 开源，允许修改、再分发与商用，但需要遵守许可证的署名与声明要求：

- 保留 [LICENSE](LICENSE)、[NOTICE](NOTICE) 以及原作者版权与归属信息；
- 修改后的版本需注明已做变更，不得暗示原作者为你的修改背书；
- 保留第三方组件的版权、许可证与 NOTICE（应用内「关于 → 开源许可」与依赖清单中提供）。

Copyright 2026 wzhdgithub · [https://github.com/wzhdgithub/GitNote](https://github.com/wzhdgithub/GitNote)

---

## 安全与反馈

- 仓库不包含任何服务端密钥、签名密钥或 `.dev.vars`；请不要在 Issue/PR 中粘贴 Token、密钥或签名文件。
- 问题反馈与功能建议：请使用 GitHub Issues。
- 安全问题：请避免公开披露利用细节，先通过 GitHub 私下联系维护者。
