# 后续开发路线图

> 日期：2026-12-27
> 说明：本阶段（调研与架构规划）到此为止，不创建工程、不安装依赖、不实现 UI。以下为获得确认后的阶段计划。
> 工期为粗略估算（人周），实际取决于团队规模与验证结果；每个阶段都有明确出口标准，未达标不进入下一阶段。

---

## 阶段总览

```mermaid
flowchart LR
    P0["Phase 0<br/>技术验证<br/>~1 周"] --> P1["Phase 1<br/>后端与内容引擎 MVP<br/>~2~3 周"]
    P1 --> P2["Phase 2<br/>Android 核心页面<br/>~2~3 周"]
    P2 --> P3["Phase 3<br/>内容规模化与质量<br/>~2 周"]
    P3 --> P4["Phase 4<br/>推荐与用户互动<br/>~2 周"]
    P4 --> P5["Phase 5<br/>安全/性能/上架<br/>~1~2 周"]
    P0 -.->|"若 V-06 不通过"| ALT["调整 UI 方案<br/>（保留 Mochi 或评估降级）"]
```

---

## Phase 0：技术验证（必须先做，约 1 周）

**目标**：消除所有会颠覆架构的不确定性。**只做最小实验，不做业务功能。**

| 任务 | 内容 | 产出 | 出口标准 |
| --- | --- | --- | --- |
| P0-1 Cloudflare 免费 Worker CPU 实测 | 部署最小 Worker：执行 1 次 GitHub Search（30 条）解析 + D1 batch 写入；执行一次 AI 内容生成（模拟 4k 输入/800 输出）解析校验；记录 CPU time P50/P95 | 实测数据记录（V-01） | 明确哪些任务可留在 Worker，哪些必须放 GitHub Actions |
| P0-2 Cloudflare Cron/请求/限额验证 | 验证 Cron 最小间隔调用是否计入 100k 请求/天（V-02）；D1 FTS5 是否可用（V-04）；D1 外键行为（V-05） | 验证记录 | 调度方案、搜索方案确定 |
| P0-3 R2 开通与免费层验证 | 尝试完成 R2 订阅（确认是否需绑卡 V-03）；确认 Class A/B 计费口径 | 结论 | 决定图片默认方案（外链 vs R2 缓存） |
| P0-4 GitHub API 实测 | 细粒度 PAT 认证、搜索并发与限流、Trending 抓取稳定性、README og:image 提取；验证 `fork:false` 等 qualifier 行为（V-10/V-11） | 采集器小脚本 + 实测报告 | 采集通道规范确定 |
| P0-5 Mochi 空工程编译 | 在独立临时目录新建空 Android 工程，引入 `mochi-compose:0.8.1` + `mochi-icons:0.8.1`，确认 Kotlin 2.3.21 / compileSdk 36 / AGP / Compose BOM 2026.02.00 可编译运行（V-06/V-07） | 可复现的最小工程模板 | 能编译运行 Hello World + MochiTabScaffold |
| P0-6 Mochi 关键交互验证 | 5 Tab + 主题/玻璃开关 + `MochiGraphics.level=Mid`；`LazyVerticalStaggeredGrid` + 刷新 + 加载更多 + 共享转场；低端真机帧率/耗电（V-08/V-09）；`mochi-markdown` 安全性 | 验证工程 + 性能数据 | 瀑布流与转场方案确定，必要时降级（不用飞行转场/玻璃默认关闭） |
| P0-7 AI 方案验证 | DeepSeek 小规模生成 20 个项目内容，人工评估准确性；Workers AI 免费模型抽样 20 个项目评估中文质量与 JSON 稳定性（V-12/V-13）；确认 Gemini 可用性（V-14） | 评测样本与结论 | 确定主/备模型与预算 |

> **Phase 0 执行进度（2026-12-27）**：见 [PHASE0_VALIDATION.md](./PHASE0_VALIDATION.md)。已完成：P0-2（本地 D1）、P0-4（未认证部分）、P0-5、P0-6（模拟器功能验证，V-09 真机待补）。阻塞中：P0-1/P0-2（线上 CPU 与 Cron 计数）、P0-3（R2 开通）、P0-4（Token 限流）、P0-7（AI Key）。V-04/V-05/V-06/V-07/V-08 已关闭，Phase 0 尚未满足全部出口条件。

**Phase 0 出口条件**：所有 V-01~V-09 有明确结论；形成一份“最终技术选型确认单”（含锁定的库版本、运行器选择、图片方案、Mochi 使用边界）。

---

## Phase 1：后端与内容引擎 MVP（约 2~3 周）

**目标**：在不依赖 Android 的情况下，跑通“采集 → 筛选 → AI 中文内容 → 图片 → API”的最小闭环，产出至少 100~300 个可用项目。

| 任务 | 内容 | 验收标准 |
| --- | --- | --- |
| P1-1 仓库与迁移 | 初始化 monorepo（或后端仓库）：`packages/domain`、`engine-core`、`adapters`、`apps/api-worker`、`apps/engine-worker`、`migrations/`；执行 `0001_init.sql`（核心表：repositories、snapshots、contents、images、topics、tasks、quota、ai_usage、users、sessions） | 本地 `wrangler dev` 启动成功；迁移可重复执行；无密钥入库 |
| P1-2 API 骨架 | `/v1/health`、`/v1/auth/anonymous`、`/v1/categories`、`/v1/feed`（先返回质量排序）、`/v1/repos/{owner}/{repo}`、`/v1/search`、`/v1/bookmarks` 基础版；统一错误体、分页游标、ETag | 接口可用；单测/Mock 通过；鉴权与用户隔离测试通过 |
| P1-3 采集器 | 实现 `TRENDING_PAGE`、`SEARCH_TOPIC_NEW`、`SEARCH_TOPIC_TOP`、`MANUAL`；配额状态表；任务队列认领/租约/重试；基础过滤与去重；分类/Topics 配置 | 连续运行 24h 无重复入库、无限流失控；任务失败可重试 |
| P1-4 详情与评分 | 获取 `/repos/{id}`、README（摘要+hash）、Releases、Contributors；计算六维质量分与热度分；写 `quality_scores`、`feed_pool` | 评分明细可复查；分布合理（抽样 20 个项目人工确认） |
| P1-5 AI 内容生成 | DeepSeek 主通道（JSON Output）+ 校验器 + 指纹缓存 + 失败回退 + 预算；确定性模板兜底；内容状态机（draft/approved/rejected） | 生成 50 个项目：≥80% 一次校验通过；抽检事实错误率为 0（明显错误）；重复项目不重复调用 |
| P1-6 图片流水线 | README 图片提取 + GitHub og:image 提取 + 过滤规则 + URL 校验（外链模式）；生成兜底封面方案（服务端 SVG 或客户端本地生成）；记录来源/许可 | 抽检 30 个项目封面有效、无徽章/图标；失败可回退 |
| P1-7 审核与运营 CLI | 审核队列（状态流转）、下架、手动种子导入（批量 `owner/repo`）、采集源配置查看/修改脚本 | 可手动导入 100 个项目并生成内容；可下架项目并确认 API 不再返回 |
| P1-8 备份与监控 | 每日导出 D1（本地/R2）、任务日志、指标摘要（新增/失败/配额/AI 成本） | 能恢复到空库；指标每日可查 |

**出口条件**：`GET /v1/feed` 能返回 ≥100 个带中文内容与有效封面的项目；连续运行 48 小时无不可恢复错误；AI 单项目成本与 GitHub 配额符合预算。

> **Phase 1 执行进度（2026-12-28）**：后端代码位于 `../backend/`，实现说明与验证记录见 [backend/README.md](../backend/README.md)。P1-1~P1-8 代码与本地测试已完成：44 个 `node --test` 测试通过、`tsc --noEmit` 通过；本地 wrangler D1 迁移/种子/两 Worker `wrangler dev` 与 `deploy --dry-run` 通过；真实 GitHub（未认证）跑通 `sindresorhus/slugify` 采集→评分→模板草稿→人工发布与 `topic_new_android` 搜索发现；本地 CLI 备份/`verify-restore` 通过。**尚未满足出口条件**：DeepSeek/Workers AI 真实调用（V-12/V-13）、GitHub Token 配额、Cloudflare 远程部署与远程 D1 export、feed ≥100 个真实项目与 48 小时连续运行均为 **待验证**（需凭据与持续采集数据）；公网限流、行为上报/推荐排序/R2 图片未在 Phase 1 实现。

---

## Phase 2：Android 核心页面（约 2~3 周）

> **Phase 2 执行进度（2026-12-28）**：Android 客户端代码位于 `../android/`，实现说明、依赖决策与测试记录见 [android/README.md](../android/README.md)。P2-1~P2-8 功能已全部实现（工程与基础设施、Mochi 设计系统、首页瀑布流、详情页、发现页、收藏、我的、冷启动引导）并通过 `./gradlew assembleDebug` 与 `./gradlew testDebugUnitTest`；在 Android 15 无窗口模拟器 + 本地 QA 后端（临时种子数据）验证了引导、瀑布流、详情、关注/点赞/收藏、收藏夹新建/重命名/删除、发现搜索与筛选、离线缓存、清除全部个人数据端到端、重新观看引导修正、事件上报落库等流程；后端同步补充 `/v1/interactions`、`/v1/feed/impressions`、`/v1/discover` 与 `onboarding_topics → user_interests` 同步，`npm test` 46 项通过。另在已连接真机 Redmi K20 Pro（Android 14，8GB）完成安装与核心流程验证（引导/瀑布流/详情/搜索/主题切换、事件与停留上报落库，无崩溃；冷启动 `am start -W` 首次 1068ms、二次 400ms，缓存内容约 1.5~2s 可见），并修复真机复现的玻璃模式滚动 Tab 栏收起为灰色圆形悬浮按钮问题（`collapseOnScroll = false`）。**Phase 2 出口条件尚未满足**：至少 3 台真机（含 Android 10~11 低端机）连续 3 天稳定使用、首屏 P95 < 2s、真机玻璃效果/性能、release 签名与正式后端地址均为 **待验证**（需真机与用户提供的后端信息）。**2026-12-28 部署进展**：后端已部署到用户 Cloudflare 账号（D1 `gitnote-db`、API/Engine Worker、Cron、GitHub Token、Workers AI Qwen 3.8），手动导入 30 个真实项目并发布 28 条（3 条 AI 内容 + 25 条模板内容，模板重生成任务已排期到免费 neuron 配额重置后）；Android release 已生成内部密钥库并签名构建成功。**API 入口阻塞已通过 Pages + Service Binding 解除（2026-12-28）**：新增 `https://gitnote-api-edge.pages.dev`（Pages 项目 `gitnote-api-edge` 固定转发到现有 `gitnote-api`），未购买域名；Android 集中配置 `../android/api-endpoints.properties` 已指向该地址并重建签名 Release，真机核心流程通过。**2026-12-28 晚域名更新**：已绑定 pwdns 免费子域自定义域 `https://gitnote.pwapi.cn`（CNAME -> `gitnote-api-edge.pages.dev`，Pages 自定义域 `active`），生产入口切换至新域名并重构建 0.1.0 Release（GitHub 风格 04 图标）；新域名 smoke 30/30、PC WLAN、真机 LTE 与 Wi-Fi 验证通过，`pages.dev` 保留回退；pwdns 无 SLA/条款限制商用，长期仍待迁移。`*.workers.dev` 国内仍不可达仅保留默认地址；`*.pages.dev` 无 SLA、移动 IPv6 到 Cloudflare TLS 重置（OkHttp 可回退 IPv4）、真机 Wi-Fi/长期稳定性仍待验证。架构、测试与迁移方案见 [`../docs/architecture/API-ENTRY-ARCHITECTURE.md`](../docs/architecture/API-ENTRY-ARCHITECTURE.md) 与 [`../docs/architecture/ADR-API-ENTRY.md`](../docs/architecture/ADR-API-ENTRY.md)。

**目标**：可安装的 MVP，完成“刷 → 发现 → 详情 → 收藏”核心体验。

| 任务 | 内容 | 验收标准 |
| --- | --- | --- |
| P2-1 工程与基础设施 | 按 [ANDROID_ARCHITECTURE.md](./ANDROID_ARCHITECTURE.md) 建模块/包结构；锁定依赖版本；网络层、Room、DataStore、Keystore Token、事件队列；Hilt 注入 | 首次启动自动匿名注册成功；401/429/离线有统一处理 |
| P2-2 设计系统 | `GitNoteTheme`（Mochi 封装、动态取色、浅/深色、玻璃门控与功耗提示弹窗、低端降级）；`RepoCard`、`RepoCover`/`GeneratedCover`、标签/骨架/空态组件；图标规范 | 组件在浅/深色与玻璃开/关下视觉一致；无 Material 3 样式泄露（使用 Mochi Text） |
| P2-3 首页瀑布流 | `MochiTabScaffold` 5 Tab；首页 `LazyVerticalStaggeredGrid` 双列；骨架屏、下拉刷新、加载更多、错误重试、不感兴趣；曝光与行为上报 | 首屏 P95 < 2s（本地网络/中端机）；滚动流畅；分页无重复；无图/破图不破版；杀掉进程重开可恢复基本状态 |
| P2-4 详情页 | 媒体 Pager、中文内容区、数据与许可证、GitHub/官网链接、README 摘要（可选原文）、Release、相似项目、底部操作栏（点赞/收藏/打开 GitHub/分享）；停留统计 | 卡片 → 详情转场正常；返回状态保留；所有链接用外部浏览器打开；无 HTML 执行 |
| P2-5 发现页 | `MochiSearchBar` 搜索（防抖、分页、空态）、分类 `MochiChipGroup`、热门/新兴榜单、筛选 `MochiSheet` | 筛选条件可组合与移除；搜索可用；分类切换正确 |
| P2-6 收藏 | 收藏夹列表/新建/重命名/删除；收藏卡片；详情页收藏到收藏夹 Sheet；离线缓存 | 收藏/取消/移动实时生效；默认收藏夹不可删；离线可看 |
| P2-7 我的（基础） | 匿名资料、浏览历史、主题/玻璃设置、隐私开关（关闭记录/个性化）、清除数据、关于/开源许可 | 清除数据后服务端与本地均清除（端到端测试） |
| P2-8 冷启动引导 | 隐私摘要 → 兴趣分类选择（可跳过）；初始化兴趣 | 新用户首屏内容符合已选分类且有探索内容 |

**出口条件**：内部安装包在至少 3 台真机（含 Android 10~11 低端机）稳定使用 3 天；核心路径无阻断 bug；崩溃率低；以上验收项通过。

---

## Phase 3：内容规模化与质量体系（约 2 周）

**目标**：把内容从“能跑”提升到“持续有质量地更新”。

| 任务 | 内容 | 验收标准 |
| --- | --- | --- |
| P3-1 采集通道扩展 | 全部分类 Topics/关键词配置；`language_active`、`release_watch`、`growth_detected`、`tracked_refresh`；生命周期状态机 | 17+ 分类均有内容；每日新增 20~50 个发布内容；稳定项目不被误淘汰 |
| P3-2 评分调优 | 人工标注样本（200~500）评估评分分布；调整权重/阈值并版本化；引入 `scoring_configs` 生效流程 | 人工抽检优质项目召回率/误判率达标（建议目标：高质召回 ≥85%，明显低质误入 ≤5%） |
| P3-3 图片增强（可选 R2） | 若 V-03 通过：GitHub 托管图片下载缩略图（WebP，≤150KB）存 R2、来源/授权记录、失效复检；否则维持外链 + 优化兜底封面 | 图片加载成功率 ≥95%；R2 存储与请求在免费额度内 |
| P3-4 审核与质量保障 | 提示注入回归测试集；AI 输出抽检；举报入口与下架流程；内容版本回滚 | 注入测试全部通过；举报可在后台处理；错误内容可 1 分钟内下架 |
| P3-5 运营工具 | 运营后台最小页面或 CLI（采集源管理、审核队列、指标看板导出） | 运营无需改代码即可调整采集源与审核内容 |
| P3-6 动态数据准备 | 采集 Release 与仓库关键事件，写入 `repository_events`/发布记录，为动态页与内容重生成提供数据 | 关注项目后能看到新 Release 事件（API 可查） |

**出口条件**：连续 7 天自动更新稳定；内容库存 ≥500；分类覆盖完整；图片有效率与内容抽检达标；D1 存储/读写与 Workers 请求在免费额度内（附额度日报）。

---

## Phase 4：推荐系统与用户互动（约 2 周）

**目标**：从“按质量/热度展示”升级为可解释的个性化信息流，并完成收藏夹/动态/兴趣迭代。

| 任务 | 内容 | 验收标准 |
| --- | --- | --- |
| P4-1 行为与兴趣 | 服务端事件入库（幂等）、兴趣增量更新（半衰期）、`/v1/me/interests`、手动移除/恢复；曝光聚合写入 | 事件重复上报不重复计分；兴趣可解释；关闭记录后不再写入 |
| P4-2 推荐 v1 | 多路召回 + 打分公式 + 多样性重排 + 探索配额 + 已看/隐藏过滤 + `rank_reason`；游标一致性 | 单次信息流 D1 行读 ≤300、Worker CPU 达标；无重复曝光；每页分类/作者多样性达标 |
| P4-3 冷启动与偏好 | 引导选择兴趣生效；权重滑块（兴趣/热门/探索）持久化；无偏好用户走通用流 | 新用户首日互动率不低于通用流基线；权重变化可见效果 |
| P4-4 动态页 | `/v1/activity`、关注/取消关注、动态时间线、未关注引导 | 关注新 Release 后动态出现；分页正常 |
| P4-5 收藏夹完善 | 多收藏夹管理、排序、收藏列表排序（时间/Star）、收藏夹内搜索（可选） | 验收通过 |
| P4-6 数据评估 | 指标上报/汇总：CTR、有效阅读率、收藏率、隐藏率、多样性、新兴占比、重复率；离线回放调参 | 每日可查看指标；参数调整有版本记录与回滚 |

**出口条件**：推荐指标相比 Phase 2 基线提升（如有效阅读率/收藏率提升，重复率下降）；信息流内容重复投诉为 0；免费额度仍可承受。

---

## Phase 5：安全、性能与发布准备（约 1~2 周）

**目标**：达到可公开发布质量。

| 任务 | 内容 | 验收标准 |
| --- | --- | --- |
| P5-1 安全审计 | 对照 [SECURITY_AND_COMPLIANCE.md](./SECURITY_AND_COMPLIANCE.md) 检查清单逐项验证；密钥轮换演练；越权/注入/限流测试；APK 无密钥扫描 | 所有检查项通过 |
| P5-2 性能与低端优化 | Baseline Profile、R8、图片降采样、内存/耗电/帧率测试、低端机降级验证 | 关键路径性能达标；无 OOM/明显 jank |
| P5-3 合规材料 | 隐私政策、用户协议、第三方开源许可页、举报/下架流程、应用商店所需材料（备案/软著按实际地区核实） | 材料齐全并经确认 |
| P5-4 发布流水线 | Android 签名/构建/版本管理；后端部署脚本、迁移流程、回滚方案、备份恢复演练 | 可重复发布；可回滚；备份可恢复 |
| P5-5 灰度与监控 | 内部/小范围测试、Crash 收集（如有）、服务端指标告警（配额、错误率、额度） | 试运行 1 周稳定 |

**出口条件**：满足发布检查清单，获得项目所有者确认后发布第一版。

---

## 后续（第一版之后，仅列出不排期）

- 账号体系（GitHub OAuth/邮箱）与跨设备同步。
- 用户投稿/推荐项目（需审核与激励）。
- 视觉理解（AI 看截图判断图片类型与质量）、多图智能裁剪。
- 更丰富的内容形态（专题合集、周报、项目对比）。
- 推荐模型化（Gorse/Metarank/向量召回）。
- 推送通知（新 Release/关注更新）。

---

## 任务依赖与关键路径

```text
Phase 0 (V-01/V-06/V-08/V-09)
   ├─→ Phase 1 后端（可与 Phase 0 的 P0-7 AI 验证部分并行准备配置）
   │      └─→ Phase 2 Android（依赖 API 契约；可先用 Mock 数据并行开发 UI 骨架）
   │             └─→ Phase 4 推荐（依赖 Phase 2 事件上报与 Phase 3 内容池）
   ├─→ Phase 3 内容规模化（依赖 Phase 1 引擎）
   └─→ Phase 5 发布（依赖 2/3/4 完成）
```

**关键路径建议**：Phase 0 → Phase 1 → Phase 2 → Phase 3/4（可部分并行：Phase 2 开发 UI 时 Phase 3 扩展内容，Phase 4 服务端推荐可与 Phase 2 后期并行）。

---

## 风险控制点（每阶段必查）

- 免费额度日报（Workers 请求、D1 读写行数、R2 操作、GitHub 配额、AI 成本）——超阈值即暂停新任务并评估升级。
- 内容抽检（每批 20~50 条）——事实错误立即修复提示词/校验并下架错误内容。
- 依赖升级冻结——除安全修复外，Phase 1~5 期间不随意升级 Mochi/Compose/Kotlin 版本；升级必须重跑 Phase 0 验证。
