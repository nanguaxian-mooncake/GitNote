# Phase 0 技术验证报告

> 日期：2026-12-27
> 性质：Phase 0（技术验证）实测记录。**未创建正式 Android/后端工程，未部署任何云资源，未写入真实凭据。**
> 验证产物位于 [spikes/](../spikes/README.md)。

---

## 1. 结论摘要

- **Android 技术栈成立（已验证）**：`mochi-compose:0.8.1` + `mochi-icons:0.8.1` 在 Kotlin 2.3.21 / AGP 9.1.1 / Gradle 9.6.1 / JDK 21 / Compose BOM 2026.02.00 / compileSdk 36 / minSdk 23 下编译成功（14.8MB debug APK），并在 Android 15 x86_64 模拟器实际跑通：5 Tab 玻璃底栏、双列瀑布流、自定义加载更多、下拉刷新、卡片→详情共享元素转场、筛选 Sheet、Chip、空态、深色模式、玻璃开关、`MochiGraphics.level=Mid`。
- **D1 本地能力已验证**：FTS5（含 `bm25`）可用；外键约束与级联删除生效；`INSERT ... ON CONFLICT ... RETURNING`、任务认领 `UPDATE ... RETURNING`、JSON 函数、窗口函数可用；LIKE/GLOB pattern 50 字节上限生效（50 字节可用，62 字节报错）。
- **关键设计修正**：D1 FTS5 默认 `unicode61` 分词对中文子串检索无效，`trigram` 仅 3 字及以上有效；应采用“中文二元组预分词列 + FTS5”或短查询 LIKE 兜底。
- **GitHub 采集通道部分验证**：未认证限流确认（core 60/小时、search 10/分钟）；搜索 qualifiers `fork:false archived:false`、`created:`、`pushed:`、`topic:` 生效；README 图片可提取但徽章过滤必须加强；Trending HTML 可抓取但解析脆弱，只能作次要通道并需 Search API 兜底。
- **Phase 0 尚未完全关闭**：以下项目因缺少凭据/设备而**待验证**：V-01（生产 Worker CPU）、V-02（Cron 计数）、V-03（R2 开通）、V-09（低端真机玻璃性能）、V-11（Token 限流）、V-12/V-13/V-14（AI 模型质量与成本）。它们不阻塞 Phase 1 本地工程搭建，但阻塞“最终技术选型确认单”中运行器、图片方案与 AI 主备模型的最终拍板。

---

## 2. 验证环境与凭据状态

| 项 | 值 |
| --- | --- |
| 工作目录 | `D:\GitNote`（非 Git 仓库） |
| Android SDK | `C:\Users\yjhsb\AppData\Local\Android\Sdk`（platforms 34/35/36/36.1/37.0/37.2，build-tools 34~37，emulator，cmdline-tools） |
| JDK | Android Studio JBR 21.0.10（`D:\Android Studio\jbr`）；系统 `JAVA_HOME=D:\jdk-25` 未用于构建 |
| Gradle | 9.6.1（本机缓存）；另有 9.7.1、9.3.0 不完整缓存 |
| AGP 缓存版本 | 9.1.1 / 9.2.1 / 9.3.1 / 9.4.1（无 Mochi 示例的 9.0.1） |
| 物理设备 | `ab8a0317` Redmi K20 Pro，Android 14（API 34），1080×2340；处于**安全锁屏**（`secure=true`, `deviceLocked=1`），未尝试绕过 |
| 模拟器 | 新建临时 AVD `gitnote-mochi-probe`（Android 15 / API 35 / google_apis x86_64），无窗口 + SwiftShader/ANGLE 软件渲染；仅用于 smoke，性能数据无参考价值；验证后已删除 |
| wrangler | `npx wrangler@latest` = 4.177.0（未登录 Cloudflare） |
| Node | v24.20.0（本机需 `--use-system-ca` 才能通过 TLS 校验） |
| 凭据 | `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`GITHUB_TOKEN`/`GH_TOKEN`、`DEEPSEEK_API_KEY`、`GEMINI_API_KEY` **均未设置**；无 wrangler 登录态 |

> 清理记录：探针 APK 曾在物理设备完成安装/启动尝试（锁屏后不可见），随后已 `adb uninstall com.gitnote.probe`；临时模拟器 AVD 已删除，后台 wrangler dev 已停止。未在正式工程目录留下构建产物。

---

## 3. 待验证项（V-01 ~ V-18）最新状态

| 编号 | 原问题 | Phase 0 状态 | 结论 / 证据 |
| --- | --- | --- | --- |
| V-01 | Workers 免费 10ms CPU 下 D1 + JSON 解析 + 状态更新耗时 | **待验证（阻塞）** | 本地 `wrangler dev` 跑通 `/probe`（总耗时 112ms，含本地 D1，不等于线上 CPU time）；无 Cloudflare 凭据未部署，未取得线上 CPU time P50/P95 |
| V-02 | 免费 Cron 是否计入 100k 请求/天、高频稳定性 | **待验证（阻塞）** | 需要部署后看指标面板；本地无法验证账号级请求计数 |
| V-03 | R2 开通是否必须绑卡 | **待验证（阻塞）** | 需要用户登录 Cloudflare 走一遍 R2 checkout；本阶段未操作账户/支付 |
| V-04 | D1 是否支持 FTS5 与中文分词 | **本地已验证；线上复核待做** | FTS5 + `bm25()` 可用；`unicode61` 中文 2 字/4 字检索 0 命中，`trigram` 仅 ≥3 字命中且 2 字符 ASCII 不命中；预写二元组 token 列后 2 字/多字中文与 `ai` 均命中（详见 §4.2） |
| V-05 | D1 外键是否默认生效 | **本地已验证；线上复核待做** | 级联删除生效（1→0）；无效外键插入被拒绝 `SQLITE_CONSTRAINT_FOREIGNKEY` |
| V-06 | Mochi 0.8.1 与 Kotlin 2.3.21 / 可用 AGP 能否编译 | **已验证** | 组合：AGP 9.1.1 + Gradle 9.6.1 + JDK 21.0.10 + Kotlin 2.3.21 + Compose BOM 2026.02.00 + compileSdk 36 + minSdk 23，冷构建 3m18s 成功；增量 8~12s |
| V-07 | Mochi 与 Compose BOM 2026.12.00 是否兼容 | **已决策关闭（未测新版）** | 锁定 Mochi 要求的 BOM 2026.02.00（解析到 Compose 1.10.3、activity-compose 1.12.3）；未升级/未测试 2026.12.00 |
| V-08 | `MochiLoadMoreEffect` 是否支持 `LazyStaggeredGridState` | **已验证** | 源码与编译确认：`MochiLoadMoreEffect(listState: LazyListState, ...)` 不支持网格；Mochi 0.8.1 无 `MochiPullToRefreshBox`；自定义触发 + `MochiLoadMore` + `rememberMochiRefreshState(overscroll, listState = null, onRefresh)` + `mochiRefreshHold` + `MochiRefreshIndicator` 在模拟器实测可用 |
| V-09 | 低端真机（API 29~33）Liquid Glass 帧率与耗电 | **待验证（阻塞）** | 物理设备锁屏（Redmi K20 Pro Android 14，且非低端）；模拟器无 GPU 无性能参考；此外软件渲染模拟器在 `MochiSkeleton(loading = true)` 时模拟器进程崩溃（详见 §4.5），需真机确认 |
| V-10 | GitHub Trending HTML 抓取稳定性与 ToS 合规 | **部分验证** | HTML 200 可获取（约 554KB、约 3.4s），但简单解析只匹配 12 条且混入 `sponsors/explore`，结构脆弱；ToS/AUP 合规阅读未完成，仍待验证 |
| V-11 | Token 认证下搜索高频次级限流 | **待验证（阻塞）** | 无 `GITHUB_TOKEN`；未认证限流头已验证（core 60/h、search 10/min） |
| V-12 | DeepSeek 新账号赠送额度与有效期 | **待验证（阻塞）** | 无 `DEEPSEEK_API_KEY` |
| V-13 | Workers AI 免费模型中文质量与 JSON 稳定性 | **待验证（阻塞）** | 无 Cloudflare 账户凭据，未调用 Workers AI |
| V-14 | Gemini 免费层当前可用性与 RPM/RPD | **待验证（阻塞）** | 无 `GEMINI_API_KEY` |
| V-15 | Firebase Spark 2026 是否含 Cloud Storage / Functions 是否必须 Blaze | **待验证** | 本轮未验证 Firebase 控制台；不影响主方案 |
| V-16 | 图片重托管版权边界与 GitHub 素材条款 | **待验证** | 需条款/法律核实；本轮只做了技术可达性验证 |
| V-17 | 国内应用商店备案/软著/隐私合规 | **待验证** | 发布阶段处理 |
| V-18 | Mochi 0.8.x API 稳定性 | **持续跟踪** | Phase 0 按 0.8.1 锁定；后续升级必须重跑本报告中的编译/运行探针 |

---

## 4. 分项实测结果

### 4.1 P0-1 / P0-2：Cloudflare Worker 与 D1（本地验证）

运行方式见 [spikes/worker-probe/README.md](../spikes/worker-probe/README.md)。

- `wrangler d1 migrations apply gitnote-probe-db --local`：`0001_init.sql` **11 条命令执行成功**（含 FTS5 虚表、同步触发器、索引、CHECK、FK）。
- `wrangler dev` 本地 `GET /probe`：**200 OK，112ms**（总墙钟时间，含本地 D1，不代表线上 CPU time）。

| 探针 | 结果 |
| --- | --- |
| FTS5 检索 + `bm25()` + 外部内容表/触发器 | 通过；查询 `ai` 命中 `fast-ai`、`ai-notes` 两行，返回 `bm25` 排序值 |
| 外键级联删除 | 通过：删除仓库前关联内容 1 行，删除后 0 行 |
| 外键无效引用 | 通过：插入不存在 `repo_id` 被拒绝 `FOREIGN KEY constraint failed: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_FOREIGNKEY)` |
| UPSERT + RETURNING | 通过：`ON CONFLICT(owner,name) DO UPDATE ... RETURNING` 返回 `id=9002` |
| 任务认领 | 通过：`UPDATE ... WHERE id = (SELECT ... ORDER BY priority DESC ... LIMIT 1) RETURNING ...` 先认领 priority=5 的任务，`attempts=1` |
| JSON 函数 | 通过：`json_extract`、`json_each`、`json_group_array` 返回预期值 |
| 窗口函数 | 通过：`ROW_NUMBER() OVER (PARTITION BY owner ORDER BY stars DESC)` 正常 |
| LIKE 50 字节限制 | 通过：`%`+48 个 `x`+`%`（50 字节）可执行；62 字节 pattern 报 `LIKE or GLOB pattern too complex: SQLITE_ERROR` |

> 说明：以上为本地 `wrangler dev` 的 workerd SQLite 行为；生产 D1 应在首次部署后用同一探针复核一次（加入 P1-1 验收）。

### 4.2 P0-2：D1 FTS5 中文检索实测（重要设计输入）

样本：中文标题/正文 3 条。分别建立 `unicode61`、`trigram`、以及“预写二元组 token 列（unicode61）”三种 FTS5 表：

| 查询 | `unicode61` | `trigram` | 预写二元组 token |
| --- | --- | --- | --- |
| 中文 2 字（`笔记`） | 0 命中 | 0 命中 | **1 命中** |
| 中文 4 字（`笔记应用`） | 0 命中 | **1 命中** | **1 命中**（按 bigram AND） |
| 英文 `AI` / `ai` | 1 命中 | 0 命中（2 字符 < 3） | **1 命中**（原始英文词 + bigram 列） |
| 中文单字（`笔`） | — | — | 0 命中（需 LIKE 兜底或接受不搜单字） |
| `LIKE '%笔记%'` | 1 命中（pattern 8 字节） | — | — |

**结论与方案决定**：

1. 不使用 D1 默认 FTS5 直接索引原始中文文本（`unicode61` 不切分中文连续串）。
2. 写入内容时生成 `search_tokens`（中文按二元组切分、ASCII 按词切分并以空格连接），FTS5 索引 `title/summary/search_tokens`，查询时把中文查询拆成二元组做 AND 短语匹配；单字或超长查询用 LIKE 兜底，但 LIKE pattern 必须 ≤50 字节（注意 UTF-8 中文约 3 字节/字，`%关键词%` 安全上限约 14 个汉字）。
3. `trigram` 不作为主方案（2 字中文与 2 字符英文均无法命中）。

### 4.3 P0-3：R2 开通与免费层

**待验证（阻塞）**。本机无 Cloudflare 登录态；R2 开通需用户操作 Cloudflare 控制台（是否必须绑支付方式需实际 checkout 观察，不能凭文档确认）。请优先完成，以决定图片默认方案；在此之前按“外链图片 + GitHub opengraph 封面 + 本地生成兜底封面”推进。

### 4.4 P0-4：GitHub 未认证探针

脚本与原始结果：[spikes/github-probe/probe.mjs](../spikes/github-probe/probe.mjs)、[results.json](../spikes/github-probe/results.json)。运行命令：`node --use-system-ca probe.mjs`。

| 探针 | 结果（2026-12-27） |
| --- | --- |
| `/rate_limit` | core `limit=60, remaining=60`；search `limit=10, remaining=10` |
| Search + qualifiers | `stars:>5000 fork:false archived:false language:kotlin created:>2025-01-01 pushed:>=2026-01-01` → `total_count=33`、`incomplete_results=false`，top：`komi-store/komi-store`（27,260★）、`Droid-Deck/DroidDeck`（26,105★）、`google-ai-edge/gallery`（25,913★）；结果均 `fork=false archived=false` |
| Search `topic:` + `pushed:` | `topic:ai stars:>2000 fork:false archived:false pushed:>=2026-08-01` → `total_count=858` |
| `/repos/{owner}/{repo}` | 字段完整；**重要**：`watchers_count`（27,260）等于 `stargazers_count`，真正订阅者应取 `subscribers_count`（104）；`open_issues_count=149` |
| README API | 返回 `encoding=base64`、`size=8641`、`sha`；可解码；不同 repo 默认分支不同（`main` / `master`） |
| README 图片提取 | `komi-store/komi-store`：31 个图片引用、9 个 host（`raw.githubusercontent.com`、`img.shields.io`、第三方图床等）；相对路径需按 `download_url` 所在分支解析。`excalidraw/excalidraw`：23 个引用中 **21 个**被徽章规则识别，仅 2 个 banner 候选 → 徽章/图标过滤必须继续强化（SVG、shields、badgen、srcset 等） |
| 仓库页 `og:image` | 请求 `https://github.com/{owner}/{repo}`（约 360KB HTML，约 1.7s）可提取 `og:image=https://repository-images.githubusercontent.com/...`；HTML 抓取开销大且非 API 配额 |
| `opengraph.githubassets.com/1/{owner}/{repo}` | 200、`image/png`、约 70KB、`cache-control: public, max-age=21600, immutable`；可直接作为无 README 图时的备选封面（非官方 API，合规性需与 V-16 一并确认） |
| Trending HTML | `https://github.com/trending?since=daily` 200、约 554KB、约 3.4s；本次简易正则只匹配 12 条 `Box-row` 且混入 `sponsors/explore` → 解析必须按真实结构写单测，失败时回退 Search API |
| Raw README | `https://raw.githubusercontent.com/{owner}/{repo}/HEAD/README.md` 200、`text/plain; charset=utf-8`、带 `ETag` 与 `cache-control: max-age=300`，不占 API 配额，适合内容刷新检查 |

**采集规范建议（Phase 1 采用）**：

- 统一用 `X-RateLimit-*` 响应头驱动配额状态机；未认证阶段只用于开发调试，线上采集必须使用服务端 Token（`GITHUB_TOKEN`，只存 Cloudflare Secret，绝不进 APK）。
- 每次搜索都带 `fork:false archived:false`，按通道叠加 `created:`/`pushed:`/`topic:`/`language:`；记录 `incomplete_results`，为 true 时降低分页深度。
- README 图片候选：过滤 ≥ 阈值（域名/后缀/关键词），解析 Markdown/HTML/srcset，解析相对路径到 `raw.githubusercontent.com/{owner}/{repo}/{default_branch}/...`；优先取前 1~3 张；失败回退 social preview / opengraph 封面 / 本地生成封面。
- Trending 只作为“发现信号”，解析失败不影响主流程（Search 通道独立）。

### 4.5 P0-5 / P0-6：Mochi Android 探针

工程：[spikes/android-mochi-probe](../spikes/android-mochi-probe/README.md)。

**编译验证（通过）**：

- 锁定版本：Gradle 9.6.1、JDK 21.0.10、AGP 9.1.1、Kotlin 2.3.21、Compose BOM 2026.02.00（Compose 1.10.3）、`activity-compose:1.12.3`、`mochi-compose:0.8.1`、`mochi-icons:0.8.1`、`kotlinx-collections-immutable:0.5.2`、compileSdk 36 / minSdk 23 / targetSdk 35、Java 17。
- `MochiTheme` / `ThemeController` / `mochiGlassMaterials()` / `MochiMaterials()`、`MochiTabScaffold` + `MochiTabItem` + `MochiTabReselectHandler`、`MochiNavHost` + `rememberMochiNavigator` + `mochiNavSource` + `mochiNavSharedElement`、`MochiLazyCompactTitleScaffold` + `MochiBackButton`、`MochiGlassSurface`、`MochiSurface`、`MochiSheet` / `MochiSheetContent` / `MochiSheetHeader` / `rememberMochiSheetState` / `mochiSheetBackdrop`、`MochiChipGroup` / `MochiChip` / `MochiRemovableChip`、`MochiSkeleton`、`MochiEmptyState`、`MochiSwitch`、`MochiLoadMore` / `MochiLoadMoreState`、`rememberMochiRefreshState` / `mochiRefreshHold` / `MochiRefreshIndicator`、`MochiGraphics.level` 全部编译通过。
- 注意：Mochi 0.8.1 元数据**不携带传递性 Compose 依赖**，应用需显式声明 Compose BOM + `ui`/`foundation`/`runtime`/`animation` + `activity-compose` + `kotlinx-collections-immutable`。
- `android.builtInKotlin=false`、`android.newDsl=false` 与 `org.jetbrains.kotlin.android` 触发 AGP 9.1.1 弃用警告（AGP 10 将移除）；当前与 Mochi 示例保持一致，后续迁移需单独验证。

**运行验证（Android 15 x86_64 模拟器，headless，软件渲染）**：

| 场景 | 结果 |
| --- | --- |
| 首页 5 Tab + 双列瀑布流 + 玻璃底栏 + 浮动玻璃顶栏 | 通过，截图确认渲染正常 |
| 卡片 → 详情（`mochiNavSource` + `mochiNavSharedElement` + 顶栏标题/返回） | 通过；详情页底栏自动隐藏，返回后首页状态保留 |
| 发现页（ChipGroup / EmptyState）与筛选 `MochiSheet`（Header / 可移除 Chip / Switch / 按钮） | 通过；Sheet 圆角、遮罩、拖拽条正常 |
| 收藏空态、动态列表（`MochiSkeleton(loading = false)`） | 通过 |
| 我的：深色模式（MonetDark）、玻璃开/关、`MochiGraphics.level=Mid` | 通过；玻璃关闭后底栏/顶栏变纯色 |
| 加载更多（自定义触发 + `MochiLoadMore`） | 通过；从 12 条自动加载到 28+ 条 |
| 下拉刷新（`rememberMochiRefreshState(overscroll, null, onRefresh)` + `mochiRefreshHold` + `MochiRefreshIndicator`） | 通过；下拉时内容被 hold 下移，刷新结束后恢复 |
| `MochiSkeleton(loading = true)`（动态 Tab） | **模拟器进程崩溃两次**（swiftshader 与 swangle 各一次，exit 139，logcat 无应用 FATAL）；将 `loading` 固定为 `false` 后进入同一 Tab 正常。判断为无 GPU 模拟器的渲染/宿主崩溃，但**需真机复核** |

**其他发现**：

1. Mochi 0.8.1 无 `MochiPullToRefreshBox`（文档提及但源码不存在）；自定义页面使用 `rememberMochiRefreshState` 三件套。
2. `MochiLoadMoreEffect` 仅支持 `LazyListState`，不支持 `LazyStaggeredGridState`；瀑布流需自定义触发（`gridState.layoutInfo` + `derivedStateOf`）并复用 `MochiLoadMore` 展示。
3. `rememberMochiRefreshState(listState = null)` 在刷新后不会自动把列表钉在第 0 项；如刷新会向头部插入新内容，需自行处理滚动锚点或整体替换列表。
4. `MochiSheet` 默认 `hideNavigationBar = true`，在全新 Android 15 设备首次打开会弹出系统 "Viewing full screen" 确认层；业务代码建议 `hideNavigationBar = false`。
5. 自绘浮动顶栏若不覆盖状态栏，滚动内容会透到状态栏图标下方；正式页面应使用 Mochi 标题脚手架/滚动边缘模糊，或加状态栏底色（探针已加 scrim 修正）。
6. 模拟器首次冷启动/首帧很慢（约 6~9s），不代表真机性能。

### 4.6 P0-7：AI 方案验证

**待验证（阻塞）**：本机无 `DEEPSEEK_API_KEY`、`GEMINI_API_KEY` 与 Cloudflare 凭据，未调用任何 AI 服务。需要：

- `DEEPSEEK_API_KEY`：按 `CONTENT_ENGINE.md` 的 JSON 输出提示词生成 20 个项目内容，人工核对事实（stars/语言/许可证/功能）与 JSON 一次通过率；核对账单确认新账号是否赠送额度（V-12）。
- Cloudflare 凭据：Workers AI `@cf/qwen/qwen3-30b-a3b-fp8` 抽样 20 个项目评估中文质量与 JSON 稳定性（V-13）。
- `GEMINI_API_KEY`：确认当前网络/地区可用性与免费层限制（V-14，备选）。

预估预算不变（`deepseek-flash` 约 $0.0011/项目，30 项目/天约 $1/月；Workers AI 10,000 Neurons/天）。**AI 相关内容不得在未实测前直接上量。**

---

## 5. 最终技术选型确认单（Phase 0 版）

| 决策项 | 结论 | 状态 |
| --- | --- | --- |
| Android 构建链 | Gradle 9.6.1 + JDK 21 + AGP 9.1.1 + Kotlin 2.3.21 + Compose 插件 2.3.21 | 已验证锁定 |
| Android SDK | compileSdk 36 / minSdk 23 / targetSdk 35 / Java 17 | 已验证锁定 |
| Compose | Compose BOM 2026.02.00（Compose 1.10.3）+ activity-compose 1.12.3 | 已验证锁定，不升级 BOM |
| Mochi | `mochi-compose:0.8.1` + `mochi-icons:0.8.1`；显式引入 Compose 依赖与 `kotlinx-collections-immutable:0.5.2` | 已验证锁定 |
| 瀑布流 | `LazyVerticalStaggeredGrid` 双列 + 自定义加载更多触发 + `MochiLoadMore` 展示；下拉刷新用 `rememberMochiRefreshState(overscroll, null, onRefresh)` + `mochiRefreshHold` + `MochiRefreshIndicator`；不使用 Paging 3 驱动首屏 | 已验证 |
| Mochi 使用边界 | 顶栏优先用 `MochiLazyCompactTitleScaffold`/`MochiLazyLargeTitleScaffold` 获得滚动边缘与安全区；`MochiSheet(hideNavigationBar = false)`；玻璃默认开启但低端/省电可切 `MochiGraphics.level = Mid` 或纯色 `MochiMaterials()`；`MochiSkeleton` 真机复核前不作为阻断功能 | 已验证（V-09 待真机） |
| D1 | 外键默认开启；FTS5 + 预写二元组 token 中文检索；LIKE 仅用于 ≤50 字节 pattern；所有迁移在本地可重复执行 | 本地已验证 |
| 采集运行器 | Cloudflare 纯 Worker vs GitHub Actions 混合 | **待 V-01/V-02 后拍板**；Phase 1 按可替换 Runner 接口实现 |
| 图片方案 | 默认外链原图/README 图 + 过滤；无图回退 `opengraph.githubassets.com` 或本地生成封面；R2 缩略图缓存待 V-03 决定 | 待 V-03 |
| GitHub 采集 | Token 只存服务端 Secret；按限额表调度；Trending 为次要通道并需健壮解析 + Search 兜底；README 图片解析需强化徽章过滤 | 部分验证（V-10/V-11 待补） |
| AI 主/备模型 | DeepSeek 主、Workers AI 备、Gemini 备选 | **待 V-12/V-13/V-14** |
| 后端运行时 | Worker API + Engine + D1 + 可选 R2；本地 wrangler 4.177.0 开发 | 本地已验证 |

---

## 6. 需要用户提供/执行的事项（关闭 Phase 0）

1. **Cloudflare 凭据（非交互方式）**：设置 `CLOUDFLARE_API_TOKEN`（含 Workers Scripts/D1/R2 权限）与 `CLOUDFLARE_ACCOUNT_ID`，或先在本机执行 `npx wrangler login`。用于：部署 `worker-probe` 到免费计划实测 CPU time（V-01）、Cron 请求计数（V-02）、生产 D1 FTS5/FK 复核、Workers AI 抽样（V-13）。
2. **R2 开通**：在 Cloudflare 控制台完成 R2 checkout，记录是否要求绑卡（V-03）。如不接受绑卡，图片方案直接定为“外链 + 兜底封面”，R2 后置。
3. **GitHub Token**：细粒度 PAT，仅公开仓库只读（`Metadata: Read-only`、`Contents: Read-only` 等最小权限），仅通过环境变量/Cloudflare Secret 注入。用于 V-11（30 次/分钟边界与次级限流）。
4. **AI Key**：至少 `DEEPSEEK_API_KEY`（V-12）；可选 `GEMINI_API_KEY`（V-14）。
5. **真机验证**：解锁任意一台 Android 10~14 真机（或提供低端机）并保持 ADB 连接，用于 V-09 及 `MochiSkeleton` 真机复核；Redmi K20 Pro 解锁后即可先用它验证常规真机帧率/耗电（非低端基线）。

> 若希望立即进入 Phase 1：可先做不依赖云账户的部分（monorepo 骨架、领域模型/迁移、API 骨架与单测、采集器/评分/内容校验器代码、本地 wrangler 联调）；V-01/V-02/V-03/V-11/V-12/V-13/V-14 在凭据到位后按本报告探针继续关闭，不影响 Phase 1 本地开发。

---

## 7. 本地验证产物清单

```text
spikes/
├── README.md
├── .gitignore
├── android-mochi-probe/        # 可复现的最小 Android 验证工程（验证后可升格/复制为正式工程参考）
├── worker-probe/               # wrangler 配置、D1 迁移、探针 Worker、SQL 探针、seed
└── github-probe/               # probe.mjs + results.json（未认证公共数据）
```

- 所有步骤均未使用任何真实凭据、未产生付费调用。
- `research/ANDROID_ARCHITECTURE.md`、`research/DATABASE_AND_API.md`、`research/README.md` 已同步 Phase 0 实测结论；其余 Phase 1 文档保持不变。
