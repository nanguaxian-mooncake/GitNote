# GitNote

GitNote 是一个面向中文用户的 GitHub 开源项目发现与收藏应用：用更轻松的方式浏览值得关注的开源项目、理解项目能做什么、收藏并持续追踪更新。

当前版本 **0.3.0** · Android 6.0+（minSdk 23）· Kotlin + Jetpack Compose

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
- **兴趣偏好**：首次启动可选择感兴趣的领域（AI、效率工具、开发工具、数据库等），信息流优先展示相关分类，同时保留探索内容。
- **不感兴趣**：对不想看到的项目可一键隐藏，后续信息流会减少同类内容。
- **离线缓存**：浏览过的信息流、详情与收藏会缓存到本地，弱网或离线时仍可查看。
- **刷新与分页**：下拉刷新、滚动加载更多、骨架屏占位与明确的空态/错误重试。

### 看懂一个项目

- **项目详情**：按「基础信息 → 项目介绍（项目简介/为什么值得看）→ 项目特色（核心亮点/主要功能）→ 技术信息 → 近期版本 → README 入口」组织内容；展示多图轮播、标题与中文简介、Star / Fork / 语言 / 贡献者统计、许可证与外部链接；不展示质量评分。
- **README 独立阅读页**：详情页提供 README 入口进入独立二级页，完整渲染标题、列表、任务项、表格、引用、代码块（可复制）、链接与图片；解析 README 相对图片/链接路径，徽章以紧凑标签排版，HTML 只保留安全文本、图片与链接，不执行脚本；返回详情页保持原滚动位置。
- **README 中文显示**：详情页进入 README 二级页时优先展示仓库自带的中文 README（如 `README.zh-CN.md`）；无原生中文时默认展示原文，也支持按需切换到服务端 AI 翻译的中文并缓存；翻译失败、额度用尽或未配置时回退原文并明确提示，不伪造译文。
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

1. 打开 [Releases](https://github.com/wzhdgithub/GitNote/releases/latest) 下载最新 `app-release.apk`（当前为 `0.3.0`，`versionCode=5`）。
2. 允许浏览器/文件管理器安装未知来源应用后安装。
3. 应用会把项目数据同步到 GitNote 后端服务；当前公共 API 入口为 `https://gitnote.pwapi.cn`。
4. **从 0.1.0 升级需手动安装一次 0.2.x**；安装 0.2.0 及之后版本后，可在应用内「我的 → 检查更新」下载并安装后续版本（需在系统中允许 GitNote 安装未知应用）。

- 当前 APK 使用内部发布证书签名（SHA-256：`5fce00903aa91ab7704355f3bcdd1f4a51c1b48ce9be7b9b148455e47a165c43`）。后续正式版本保持同一签名，才能覆盖升级并保留本地数据。
- 0.3.0 APK SHA-256：`e995e0d8f19c3a27daa6a89eedfb40fd2b6f88aff4f1a2eb313cfa5e17d9fc61`（12,366,800 字节；完整校验值见 Release 附件）。上一版本 0.2.2（`65b89dd2...`，12,334,027 字节）保留在 GitHub Release `v0.2.2`。
- 如从早期内部测试包（`0.2.0-phase2`，版本号 2000）升级，需要先卸载旧测试包；普通用户直接安装 `0.3.0` 即可；0.2.0 / 0.2.1 / 0.2.2 用户可在应用内「我的 → 检查更新」升级到 0.3.0。

---

## 技术概览

- **Android**：Kotlin、Jetpack Compose、Mochi Compose 设计系统、OkHttp、kotlinx.serialization、Coil（含 GIF）、DataStore、SQLite 离线缓存、Android Keystore 会话存储、自定义 Markdown 解析/渲染。
- **后端**：Cloudflare Workers + D1；API Worker 处理 `/v1/*`、匿名认证、内容、收藏、偏好、事件、Android 版本检查与 APK 中转下载；Engine Worker 负责发现任务、内容加工与 Workers AI 中文整理。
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

当前为 **0.3.0 版本**：重做项目详情页信息架构并移除质量评分；README 改为独立二级页，支持原生中文优先与完整 Markdown 渲染；AI 项目介绍按四模块生成并去重；Release 版本卡与更新说明折叠重排；首页推荐升级为动态模块；核心浏览、搜索、详情、收藏、关注与应用内更新流程已可用，但仍有以下限制：

- 公共 API 使用免费社区子域 `gitnote.pwapi.cn`（CNAME 到 Cloudflare Pages），无 SLA、可能调整或回收，也不提供备案；`gitnote-api-edge.pages.dev` 作为技术回退入口保留。
- 中国大陆部分蜂窝网络到 Cloudflare 的 IPv6 路径存在 TLS 重置，应用会回退 IPv4，可能增加请求耗时；`pwdns` 解析修改后如遇旧缓存，需要刷新 DNS 或重连网络。
- 目前只在 Redmi K20 Pro（Android 14）和临时 Android 15 模拟器做过验证；Android 10~11 低端真机、联通/电信网络、多设备连续运行稳定性与后端长时间稳定性仍待验证。
- 后端暂未实现公网限流与 Web CORS；当前入口主要服务 Android 客户端。
- Release 暂未开启代码混淆（后续版本改进）。
- 搜索优先返回后端已收录并发布的中文项目目录；本地结果不足时，会通过 GitHub 实时搜索兜底补充结果（结果缓存并受限流影响）。实时兜底结果只有 GitHub 原始信息，首次点击详情时会按需抓取并生成模板中文详情后进入本地目录，之后可正常点赞、收藏与关注；它们不会立即拥有 AI 精修摘要与实拍封面。
- 首页推荐来自后端已发布目录，不是 GitHub 全站实时榜单；新项目由后端发现任务持续补充。
- README 中文 AI 翻译依赖服务端 AI 服务：优先使用硅基流动（SiliconFlow）官方标价免费的翻译模型 `tencent/Hunyuan-MT-7B`（需服务端配置 `SILICONFLOW_API_KEY`，API Key 不进入 Android 客户端）；未配置或调用失败时沿用现有 Cloudflare Workers AI 兜底（免费计划每日 10,000 neurons，额度有限），再失败则回退原文并提示原因，不伪造译文。收费模型默认禁用，免费模型限流/失效时不会自动切换到收费模型。翻译结果按仓库、README 路径、分支、原文 SHA-256、目标语言、模型与策略版本缓存，并做相同任务去重；重复打开不重复调用，原文变化后重新翻译。翻译按 Markdown 结构分块（默认最多 8 块、每块约 1800 字符，单日调用与 Token 有上限），超长 README 可能仅翻译前部并标记为未完成，机器翻译质量以原文为准。
- 相似项目当前仍使用原有分类/质量规则推荐；BGE-M3 向量检索与 bge-reranker-v2-m3 重排序已提供服务端 Provider、缓存表、内部测试接口与质量评估脚本，但默认关闭（`AI_EMBEDDING_ENABLED=0`、`AI_RERANK_ENABLED=0`、`AI_SIMILARITY_ENABLED=0`），需在真实接口评估通过后才考虑启用，原有规则算法保留为降级方案。
- **用户自定义 API Key（2026-12-29 新增）**：在 Android「我的 → AI 与翻译 → 我的翻译 API Key」中可填写自己的硅基流动 API Key；保存前服务端会真实校验，Key 仅通过 HTTPS 传输并使用 AES-256-GCM 加密保存在 D1（`0006_user_ai_keys.sql`），接口不回显、不写日志、不写入 Android 本机。用户 Key 同样只允许免费白名单模型，并受每用户每日 60 次调用 / 60,000 tokens 与并发 1 的限制；接口为 `GET/PUT/DELETE /v1/me/ai-key`，全部需要匿名登录态。未配置或 Key 失效时回退服务端默认免费翻译链路与原文回退，不会自动使用收费模型。
- 硅基流动三个目标模型的免费状态核对日期为 2026-12-28，平台价格可能调整；服务端采用人工核验的模型白名单 + 每日请求/Token/并发/熔断/缓存与降级保护，不提供伪造的实时价格检测，调用前不会自动使用 Pro/ 等收费版本。
- 应用内更新采用“检查版本 → 下载完整 APK → 校验 SHA-256/签名/版本 → 系统安装器确认”的方式，不是静默安装或代码热补丁；需要系统允许 GitNote 安装未知应用，部分定制系统可能额外要求确认。更新依赖 GitHub Release 与后端版本接口可用，且后续安装包必须保持同一签名证书。
- 项目内容由公开 GitHub 信息与 AI/模板整理生成，仅供发现与参考；具体以项目官方仓库为准。如项目作者希望下架内容，可通过 Issue 联系处理。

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
