# 其他成熟开源项目调研

> 调研日期：2026-12-27
> 数据来源：GitHub REST API `/repos/{owner}/{repo}` 实测（stars、license、最近 push 时间）、GitHub 搜索 API、各项目官方文档。
> 选取原则：仍在维护、有实际代码、许可证清晰、架构或规则对 GitNote 有直接参考价值。不堆砌无关项目。

## 1. 结论摘要

- **没有找到“开箱即用”的 GitNote 替代品或可直接集成的内容引擎。** 接近的 `gitrec` 是推荐引擎 Demo；RSSHub 是通用 RSS 路由集合；GitHubDaily 是人工内容栏目。
- **最值得借鉴的四类参考**：
  1. **采集配置化**：RSSHub 的“路由 = 站点 + 参数”思路、Miniflux/FreshRSS 的抓取-去重-定时模型。
  2. **推荐工程模型**：Gorse（交互事件、物品/用户/反馈三类数据、多路召回+排序）、gitrec（GitHub 仓库推荐的落地形态）。
  3. **自动化编排**：Huginn 的“Agent = 监听源 + 条件 + 动作”任务模型。
  4. **Android UI 与生态**：Mochi Compose（UI 核心）、android/compose-samples（官方 Compose 实践）；Compose 瀑布流无成熟第三方库，使用官方 Foundation `LazyVerticalStaggeredGrid`。
- **许可证红线**：RSSHub、FreshRSS 为 AGPL-3.0；Gorse、Miniflux、Metarank 为 Apache-2.0；Huginn、star-history、GitHubTrendingRSS 为 MIT；gitrec 为 WTFPL。AGPL 项目只做架构/规则阅读，不复制代码；Apache/MIT 项目如需复用也需保留版权与声明。

## 2. 重点参考项目

### 2.1 RSSHub

| 项 | 内容 |
| --- | --- |
| 地址 | https://github.com/DIYgod/RSSHub |
| 许可证 | AGPL-3.0 |
| 数据（2026-12-27） | 47,830 stars，TypeScript，最近 push 2026-12-27，活跃维护 |
| 技术栈 | Node.js / TypeScript，路由模块化，大量站点路由 |
| 核心功能 | 把数千个站点与平台（含 GitHub Trending、仓库 Release、用户动态等路由）转为 RSS/Atom/JSON Feed |
| 可复用的设计 | ① 每个采集源是独立路由模块，有 `path`、`name`、`description`、`example`、`parameters` 等元数据，天然适合做“采集源配置表”；② 路由级缓存与请求去重；③ 对 GitHub 站点的多种路由划分（trending、repos、releases、issues、stars）可对照 GitNote 采集通道；④ 统一限流/错误处理中间件思路 |
| 不足 | AGPL 许可不利于闭源产品直接复用；路由面向“输出 Feed”，不含质量评估、AI 中文内容、图片处理与推荐；自托管资源开销大 |
| 对 GitNote 参考价值 | **高（仅设计参考）**：把“采集源”做成可配置、可启停、可观测的独立模块；按 GitHub 页面类型拆分路由 |

### 2.2 GitHubTrendingRSS

| 项 | 内容 |
| --- | --- |
| 地址 | https://github.com/mshibanami/GitHubTrendingRSS |
| 许可证 | MIT |
| 数据（2026-12-27） | 374 stars，HTML/JS，最近 push 2026-12-27，活跃维护 |
| 核心功能 | 非官方 GitHub Trending RSS 生成器，抓取 github.com/trending 页面生成 Feed |
| 可复用的设计 | 说明“Trending 无官方 API，社区普遍通过 HTML 抓取实现”；可参考其解析字段（仓库、描述、语言、Star 增量、周期）与失败容错 |
| 不足 | 依赖页面结构，GitHub 改版即失效；非官方接口存在条款与稳定性风险 |
| 对 GitNote 参考价值 | **中**：Trending 作为“发现信号”之一，不作为唯一来源；必须有多通道兜底与解析失败告警 |

### 2.3 github-trending-api

| 项 | 内容 |
| --- | --- |
| 地址 | https://github.com/huchenme/github-trending-api |
| 许可证 | MIT |
| 数据（2026-12-27） | 841 stars，JavaScript，最近 push 2023-01-06（**已停止维护**） |
| 核心功能 | 为 GitHub Trending 提供 JSON API |
| 可复用的设计 | 数据模型（repo、author、language、stars、forks、currentPeriodStars）适合参考 |
| 不足 | 3 年未更新，不建议依赖；同样依赖页面抓取 |
| 对 GitNote 参考价值 | **低**：仅作字段与接口形态参考 |

### 2.4 GitHubDaily（GitHubDaily/GitHubDaily）

| 项 | 内容 |
| --- | --- |
| 地址 | https://github.com/GitHubDaily/GitHubDaily |
| 许可证 | 无（未声明 License） |
| 数据（2026-12-27） | 48,804 stars，最近 push 2025-12-31 |
| 核心功能 | 人工运营的 GitHub 项目推荐栏目（每日精选中文介绍） |
| 可复用的设计 | 选题角度、中文介绍的写法、栏目化运营（每日精选/分类合集）；验证“中文图文介绍开源项目”的需求存在 |
| 不足 | 纯人工内容，无代码、无许可证，不可复用素材/文案 |
| 对 GitNote 参考价值 | **中**：内容风格与栏目运营参考，提醒 GitNote 需要“AI + 审核”才能稳定达到同类质量 |

### 2.5 Gorse（gorse-io/gorse）

| 项 | 内容 |
| --- | --- |
| 地址 | https://github.com/gorse-io/gorse |
| 许可证 | Apache-2.0 |
| 数据（2026-12-27） | 9,977 stars，Go，最近 push 2026-12-27，活跃维护 |
| 核心功能 | 开源推荐系统引擎，支持传统/LLM 排序器与多模态推荐；提供 REST API，支持插入用户/物品/反馈、多路召回（热门、最新、相似、协同过滤等）与排序 |
| 可复用的设计 | ① 明确区分 `users`、`items`、`feedback`（行为）与 `recommend` 缓存；② 多路召回 + 规则/模型排序的分层架构；③ 词条/主题（topics）与物品标签加权；④ 提供“推荐解释/来源”的思路 |
| 不足 | 需要自托管 Go 服务 + 数据库，免费后端约束下运维成本高；对 GitNote 第一版过重；其模型推荐需数据量支撑 |
| 对 GitNote 参考价值 | **高（架构参考）**：第一版规则推荐可视为“多路召回（热门/新兴/兴趣/关注）+ 规则排序”的轻量实现，表结构预留未来接入 Gorse 的可能 |

### 2.6 gitrec（gorse-io/gitrec）

| 项 | 内容 |
| --- | --- |
| 地址 | https://github.com/gorse-io/gitrec |
| 许可证 | WTFPL |
| 数据（2026-12-27） | 482 stars，JavaScript，最近 push 2026-12-25 |
| 核心功能 | 基于 Gorse 的 GitHub 仓库推荐系统，为 GitHub 用户提供个性化仓库推荐（浏览器扩展/Web） |
| 可复用的设计 | ① 以 Star/Fork/浏览/收藏等信号构建 GitHub 仓库推荐；② 物品侧特征（语言、Topics、描述）与用户侧行为的映射；③ 可直接观察“GitHub 项目推荐”的数据模型与效果评估指标 |
| 不足 | 依赖 GitHub OAuth 与自建 Gorse；偏开发者个人使用，不是内容信息流；图片/中文内容能力缺失 |
| 对 GitNote 参考价值 | **中高**：验证了“GitHub 仓库可推荐”的可行性；交互事件类型与推荐理由可参考 |

### 2.7 Metarank

| 项 | 内容 |
| --- | --- |
| 地址 | https://github.com/Metarank/metarank |
| 许可证 | Apache-2.0 |
| 数据（2026-12-27） | 2,472 stars，Scala，最近 push 2026-12-24 |
| 核心功能 | 低代码个性化排序服务（文章、商品、搜索结果），基于事件流在线学习/排序 |
| 可复用的设计 | 事件模型（impression、click、bookmark 等）、特征存储与在线排序的分层，适合 GitNote 中后期参考 |
| 不足 | JVM 服务自托管成本高；第一版数据量不足，不需要 ML 排序 |
| 对 GitNote 参考价值 | **低（第一版）/中（长期）**：为未来推荐迭代提供事件字段设计参考 |

### 2.8 Miniflux（miniflux/v2）

| 项 | 内容 |
| --- | --- |
| 地址 | https://github.com/miniflux/v2 |
| 许可证 | Apache-2.0 |
| 数据（2026-12-27） | 10,086 stars，Go，最近 push 2026-12-27，活跃维护 |
| 核心功能 | 极简 RSS 阅读器：定时抓取 Feed、去重、全文抓取、已读状态、API |
| 可复用的设计 | ① 抓取调度与单 Feed 失败重试/退避；② 条目去重与更新时间判定；③ 抓取日志与错误隔离；④ 简洁的 REST API 与 Token 认证 |
| 不足 | RSS 中心化模型，不含内容生成/图片/推荐 |
| 对 GitNote 参考价值 | **中**：采集任务状态机、失败重试、抓取日志的设计参考 |

### 2.9 FreshRSS（FreshRSS/FreshRSS）

| 项 | 内容 |
| --- | --- |
| 地址 | https://github.com/FreshRSS/FreshRSS |
| 许可证 | AGPL-3.0 |
| 数据（2026-12-27） | 16,895 stars，PHP，最近 push 2026-12-27 |
| 核心功能 | 自托管 RSS 聚合器，支持多用户、标签、过滤规则、全文抓取 |
| 可复用的设计 | 用户级过滤规则（关键词包含/排除）、条目状态管理 |
| 不足 | AGPL；PHP 自托管；与图文信息流定位不同 |
| 对 GitNote 参考价值 | **低**：只参考过滤规则的产品形态 |

### 2.10 Huginn（huginn/huginn）

| 项 | 内容 |
| --- | --- |
| 地址 | https://github.com/huginn/huginn |
| 许可证 | MIT |
| 数据（2026-12-27） | 50,922 stars，Ruby，最近 push 2026-12-26 |
| 核心功能 | “Agent”自动化：监听网站/API 变化，按条件触发通知或动作 |
| 可复用的设计 | 采集源 → 条件 → 动作的配置化任务模型；事件去重与节流 |
| 不足 | 自托管 Rails 应用，重；不适合作为 GitNote 组件 |
| 对 GitNote 参考价值 | **低中**：任务/规则配置化的设计灵感 |

### 2.11 star-history

| 项 | 内容 |
| --- | --- |
| 地址 | https://github.com/star-history/star-history |
| 许可证 | MIT |
| 数据（2026-12-27） | 9,913 stars，TypeScript，最近 push 2026-12-20 |
| 核心功能 | GitHub Star 历史曲线生成 |
| 可复用的设计 | Star 增长曲线的价值证明；GitNote 可在详情页展示 Star 趋势（基于自身 `repository_snapshots`，无需依赖第三方） |
| 不足 | 单一功能 |
| 对 GitNote 参考价值 | **低中**：`repository_snapshots` + 增长率评分的产品化参考 |

### 2.12 OSSInsight（pingcap/ossinsight）

| 项 | 内容 |
| --- | --- |
| 地址 | https://github.com/pingcap/ossinsight |
| 许可证 | Apache-2.0 |
| 数据（2026-12-27） | 2,544 stars，TypeScript，仓库描述注明 **2026-12-04 已关停并归档** |
| 核心功能 | 基于海量 GitHub 事件数据的开源项目分析/榜单/趋势 |
| 启示 | 第三方 GitHub 数据平台可能突然关停；GitNote 的采集与数据必须自有、可迁移，不依赖单一外部榜单服务 |
| 对 GitNote 参考价值 | **风险警示 + 数据维度参考**（活跃度、贡献者、增长） |

## 3. Android / UI 相关参考

### 3.1 Mochi Compose（feice11/mochi-compose）

| 项 | 内容 |
| --- | --- |
| 地址 | https://github.com/feice11/mochi-compose |
| 许可证 | Apache-2.0（第三方组件见 THIRD_PARTY_NOTICES.md） |
| 数据（2026-12-27） | 421 stars，38 forks，Kotlin；创建 2026-10-19，最新 Release v0.8.1（2026-12-27），当日仍持续提交 |
| 核心功能 | Android Jetpack Compose 组件库：Mochi/Material 3/iOS/Nothing 外观、动态取色、G2 连续圆角、AGSL Liquid Glass、导航宿与共享转场、Tab Bar、Toolbar、Sheet、Chip、Refresh、Skeleton、EmptyState、Icons、Markdown 等 |
| 可复用的设计 | 直接作为 GitNote UI 核心依赖（详见 [ANDROID_ARCHITECTURE.md](./ANDROID_ARCHITECTURE.md)） |
| 不足 | 非常新（2 个月）、0.8.x 有破坏性 API 调整、公开第三方使用案例少（以 GitHub 搜索 `mochi in:name language:kotlin` 未发现成熟第三方应用，依赖使用情况需代码搜索认证后才能完全确认 — **待验证**）、无瀑布流组件、玻璃效果有性能成本 |
| 对 GitNote 参考价值 | **核心依赖**：组件与视觉基础；但需锁版本、包装 Design System、先做编译与性能验证 |

### 3.2 android/compose-samples

| 项 | 内容 |
| --- | --- |
| 地址 | https://github.com/android/compose-samples |
| 许可证 | Apache-2.0 |
| 数据（2026-12-27） | 23,617 stars，Kotlin，最近 push 2026-12-21 |
| 核心功能 | Google 官方 Jetpack Compose 示例集合（含列表、Paging、架构、Material 等） |
| 可复用的设计 | 官方架构组织、状态管理、Paging/Room/Coil 使用范式、测试写法 |
| 不足 | 使用 Material 3 风格，与 Mochi 外观不同；不含瀑布流业务 |
| 对 GitNote 参考价值 | **中**：作为 Compose 工程实践与代码规范的对照，不直接照搬 UI |

### 3.3 Jetpack Compose 瀑布流

- Compose Foundation 官方提供 `LazyVerticalStaggeredGrid`（自 Compose 1.4 起稳定），支持固定列数、`StaggeredGridCells.Fixed(2)`、item key、内容 padding、滚动状态 `LazyStaggeredGridState`。
- 第三方“瀑布流”库调研：GitHub 搜索 `waterfall in:name,description language:kotlin`、`staggeredgrid in:name,description language:kotlin` 结果多为小项目/示例（如 `SingularityIndonesia/Waterfall` 3 stars、Apache-2.0；`AdamMc331/StaggeredGridCompose` 9 stars、无 License、2024 年停更），**没有成熟的、值得作为核心依赖的 Compose 瀑布流库**。
- 结论：GitNote 使用官方 `LazyVerticalStaggeredGrid`，配合 Coil 与服务端返回的图片宽高比；不引入小众瀑布流库。

### 3.4 Mochi 实际使用案例

- 官方仓库自带 `example`（组件目录与 `MochiAppStarter.kt` 骨架）与在线 Demo（Alpha）。
- GitHub 搜索 `mochi-compose`（名称/描述）与 `mochi in:name language:kotlin` 未发现其他成熟第三方应用；代码级依赖搜索需要认证的 Code Search API，本阶段未认证，**实际生态采用情况待验证**。
- 结论：不能假设 Mochi 已经过大量生产验证；GitNote 应将其视为“设计精良但年轻”的依赖，配合版本锁定与降级方案（关闭玻璃、必要时用标准 Compose 实现关键页面）。

## 4. 许可证与复用边界

| 项目 | 许可证 | 能否复制代码到 GitNote（假设闭源/自有服务） | 说明 |
| --- | --- | --- | --- |
| xiaogit | MIT | 可以（需保留版权声明） | 建议只借鉴思路，避免维护两套代码 |
| RSSHub | AGPL-3.0 | **不建议** | 网络服务使用 AGPL 代码有开源义务；只读设计 |
| FreshRSS | AGPL-3.0 | **不建议** | 同上 |
| miniflux/v2 | Apache-2.0 | 可以（保留 NOTICE） | 第一版无需引入 Go |
| gorse / gitrec | Apache-2.0 / WTFPL | 可以（gitrec 注意 WTFPL 声明） | 第一版不引入自建服务 |
| Metarank | Apache-2.0 | 可以 | 第一版不引入 |
| Huginn / star-history / GitHubTrendingRSS | MIT | 可以 | 借鉴为主 |
| android/compose-samples | Apache-2.0 | 可以 | 保留版权声明 |
| Mochi Compose | Apache-2.0 | 可以（含第三方声明） | 发布时保留 LICENSE/NOTICE/THIRD_PARTY_NOTICES |
| GitHubDaily | 无许可证 | **不可复用内容/代码** | 默认保留所有权利 |

> 说明：以上为工程判断，不构成法律意见；涉及 AGPL 或素材版权时请在上线前确认。

## 5. 对 GitNote 的可复用程度总览

```mermaid
flowchart TB
    A["开源项目调研"] --> B["直接作为依赖"]
    A --> C["借鉴设计/规则"]
    A --> D["不采用"]
    B --> B1["Mochi Compose 0.8.1<br/>UI 核心"]
    B --> B2["Compose Foundation<br/>LazyVerticalStaggeredGrid"]
    C --> C1["RSSHub：采集源路由配置化"]
    C --> C2["Miniflux：抓取重试/去重/日志"]
    C --> C3["Gorse/gitrec：用户-物品-反馈模型<br/>多路召回+排序"]
    C --> C4["GitHubDaily：中文栏目写法与运营"]
    C --> C5["star-history：Star 趋势展示"]
    C --> C6["Huginn：Agent 任务编排模型"]
    D --> D1["RSSHub/FreshRSS 代码（AGPL）"]
    D --> D2["github-trending-api（停更）"]
    D --> D3["OSSInsight（已关停）"]
    D --> D4["自建 Gorse/Metarank 服务（第一版过重）"]
```
