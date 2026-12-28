# Android 客户端架构设计

> 日期：2026-12-27
> 技术路线：Kotlin + Jetpack Compose + **Mochi Compose 0.8.1**（核心 UI 组件库，不再使用 Miuix）。
> 版本核实说明：Mochi Compose 版本/API 来自官方 v0.8.1 文档与 Maven Central POM；其他库版本来自 Maven Central / Google Maven 元数据（2026-12-27 查询）。
> **Phase 0 实测更新（2026-12-27）**：已用最小工程 [spikes/android-mochi-probe](../spikes/android-mochi-probe/README.md) 验证 Mochi 0.8.1 可编译（V-06 关闭）并锁定 Compose BOM 2026.02.00（V-07 决策关闭）；已在 Android 15 x86_64 模拟器跑通 5 Tab、瀑布流、自定义加载更多、下拉刷新、共享元素转场、Sheet、深色/玻璃开关。**AGP 9.1.1 + Gradle 9.6.1 + JDK 21** 为实测可用组合（Mochi 示例的 AGP 9.0.1 本机无缓存未测）。低端真机性能（V-09）与 `mochi-markdown` 安全性仍待验证；完整报告见 [PHASE0_VALIDATION.md](./PHASE0_VALIDATION.md)。

---

## 1. 目标与约束

- 以 Mochi Compose 为核心组件与视觉基础，实现现代 iOS 风格、Liquid Glass 点缀、浅色/深色/动态取色，同时兼顾 Android 原生体验与低端设备性能。
- 首页是小红书式双列瀑布流：项目图片为视觉主体、卡片高度自然变化、分页加载、图片懒加载、下拉刷新、去重。
- 采用现代 Android 架构（UDF/MVVM、Repository、离线缓存、依赖注入），但**不为使用技术而使用技术**：第一版不引入机器学习/复杂导航框架，Paging 3 需评估后决定。
- 不照搬 Mochi 示例应用；GitNote 有自有内容卡片与页面设计。

## 2. 技术栈与版本（2026-12-27 查询）

| 组件 | 选择 | 版本/依据 | 备注 |
| --- | --- | --- | --- |
| 语言 | Kotlin | 2.3.21（Mochi 0.8.1 要求） | Mochi POM 依赖 `kotlin-stdlib:2.3.21` |
| UI | Jetpack Compose | Compose BOM `2026.02.00`（解析到 Compose 1.10.3；Phase 0 实测）+ `androidx.activity:activity-compose:1.12.3` | **已决定第一版锁 2026.02.00，不升级 2026.12.00**（V-07）；Mochi 元数据不携带传递性 Compose 依赖，应用需显式声明 BOM + `ui`/`foundation`/`runtime`/`animation` |
| UI 组件库 | Mochi Compose | `io.github.feice11:mochi-compose:0.8.1`、`mochi-icons:0.8.1` | Maven Central 最新 0.8.1；可选 `mochi-markdown:0.8.1` |
| Android 构建 | AGP / Gradle / compileSdk / minSdk / targetSdk / Java | **AGP 9.1.1 + Gradle 9.6.1 + JDK 21**（Phase 0 实测）；compileSdk 36、minSdk 23、targetSdk 35、Java 17（Mochi 要求） | AGP 9.1.1 下保留 `android.builtInKotlin=false`、`android.newDsl=false` 与 `org.jetbrains.kotlin.android` 会产生弃用警告（AGP 10 移除）；迁移到内置 Kotlin 需重跑探针 |
| 网络 | Retrofit + OkHttp | Retrofit `3.0.0`，OkHttp `5.5.1` | 均已在 Maven Central 核实为当前 release；需验证与 Kotlin 2.3.21 的兼容性 |
| 序列化 | Kotlinx Serialization | `kotlinx-serialization-json:1.13.0` | 与 Retrofit converter 搭配（使用对应 serialization converter 或手写 Converter） |
| 图片 | Coil 3 | `io.coil-kt.coil3:coil-compose:3.7.0`、`coil-network-okhttp:3.7.0`，可选 `coil-svg:3.7.0` | Maven Central 最新 release 已核实 |
| 本地数据库 | Room | `androidx.room:room-runtime/ktx:2.8.5`（Google Maven 最新版本序列） | 需使用与 Kotlin 2.3.21 兼容的 KSP 版本（待验证） |
| 依赖注入 | Hilt | `com.google.dagger:hilt-android:2.61`，`androidx.hilt:hilt-navigation-compose:1.4.0` | 需验证 Hilt 2.61 与 Kotlin 2.3.21/KSP 兼容性 |
| 分页 | Paging 3 | 最新稳定 `3.5.3`（`3.6.0-alpha01` 为预览） | **第一版信息流不使用 Paging 3**（见 6.3）；收藏/搜索后续可选 |
| 偏好存储 | DataStore Preferences | `androidx.datastore:datastore-preferences` | 具体版本 Phase 0 按 Google Maven 锁定 |
| Token 存储 | Android Keystore + 加密存储 | 方案：Keystore AES-GCM 加密后存 DataStore/SharedPreferences | `androidx.security:security-crypto` 的状态/替代需 Phase 0 核实，避免使用已废弃库 |
| 异步/状态 | Kotlin Coroutines + Flow + ViewModel | 随 Compose/AndroidX Lifecycle | 不引入额外 MVI 框架 |
| 后台任务 | WorkManager（可选） | 仅用于行为事件补传/清理缓存 | 若简单协程重试足够可暂不引入 |
| 测试 | JUnit、MockWebServer、Compose UI Test、Turbine（可选） | Phase 1 引入 | 不引入重量级测试框架 |

> Mochi 可选模块：`mochi-markdown`（Markdown 渲染，用于 README 中文/原文展示，需验证不执行 HTML）、`mochi-nav-typed`（类型安全路由，可选）、`mochi-navigation3`（不需要，GitNote 使用 MochiNavHost 即可）。**不要混用 desktop/web 制品**，只使用 `io.github.feice11:mochi-compose`（Android AAR）及对应的 `mochi-icons`。

---

## 3. 模块划分

```mermaid
flowchart TB
    APP[":app<br/>Activity / 根导航 / DI 入口"]
    subgraph core["core 模块（与业务无关）"]
        MODEL[":core:model<br/>纯数据模型"]
        DS[":core:designsystem<br/>Mochi 主题封装 / 通用组件"]
        NET[":core:network<br/>Retrofit API / DTO / 拦截器"]
        DB[":core:database<br/>Room 实体与 DAO"]
        PREF[":core:datastore<br/>设置 / Token 加密存储"]
        COMMON[":core:common<br/>Result / 分页 / 事件总线 / 工具"]
    end
    subgraph feature["feature 模块（按页面/业务）"]
        FEED[":feature:feed<br/>首页瀑布流"]
        DISC[":feature:discover<br/>搜索/分类/榜单"]
        DET[":feature:detail<br/>项目详情"]
        BOOK[":feature:bookmarks<br/>收藏/收藏夹"]
        ACT[":feature:activity<br/>动态"]
        PROF[":feature:profile<br/>我的/设置/隐私"]
        ONB[":feature:onboarding<br/>冷启动兴趣选择"]
    end
    APP --> FEED & DISC & DET & BOOK & ACT & PROF & ONB
    FEED & DISC & DET & BOOK & ACT & PROF --> NET & DB & PREF & MODEL & DS & COMMON
    NET --> MODEL
    DB --> MODEL
    DS --> MODEL
```

- 依赖方向严格单向：feature → core；feature 之间不直接依赖（跨页面跳转通过 `:app` 的路由/回调或共享的导航契约）。
- 第一版为控制复杂度可先合并为 `:app` + `:core` + 少量 feature；但**从第一天按上述边界组织包与接口**，后续拆分成本低。
- 命名包：`com.gitnote.app` 或团队域名反写（Phase 1 确定）。

### 3.1 核心模块职责

| 模块 | 职责 | 关键接口/类 |
| --- | --- | --- |
| `:core:model` | 纯 Kotlin 不可变数据类（`@Immutable`），无 Android 依赖 | `RepoCard`、`RepoDetail`、`ProjectContent`、`ProjectImage`、`Category`、`Topic`、`BookmarkCollection`、`FeedPage`、`InteractionEvent`、`UserPreferences` |
| `:core:network` | Retrofit 接口、DTO 映射、认证/错误拦截、`DeviceIdProvider` | `GitNoteApi`、`AuthApi`、`FeedApi`、`RepoApi`、`BookmarkApi`、`InteractionApi`、`ApiError`、`AuthInterceptor` |
| `:core:database` | Room 实体与 DAO：缓存卡片、详情、收藏、待上传事件、搜索历史 | `RepoCacheEntity`、`RepoDetailEntity`、`PendingEventEntity`、`FeedDao`、`DetailDao`、`EventDao` |
| `:core:datastore` | 设置与安全存储 | `UserPreferencesRepository`、`TokenStore`（Keystore 加密） |
| `:core:designsystem` | Mochi 封装、GitNote 自有卡片/封面/标签/骨架/空态组件、主题与玻璃门控 | `GitNoteTheme`、`GlassGate`、`RepoCard`、`RepoCover`、`GeneratedCover`、`StarBadge`、`CategoryChip`、`FeedSkeleton` |
| `:core:common` | 分页加载器、事件队列、结果封装、时间/数字格式化 | `CursorPager`、`InteractionQueue`、`AppResult`、`Formatters` |
| feature 模块 | ViewModel + UiState + 页面 Composable + Repository（注入 core 能力） | `FeedViewModel`、`DiscoverViewModel`、`DetailViewModel` 等 |

---

## 4. Mochi Compose 集成方案

### 4.1 已核实的 Mochi 能力与 API（v0.8.1 官方文档）

| 能力 | 实际 API | GitNote 用法 |
| --- | --- | --- |
| 主题与动态取色 | `MochiTheme(controller = ThemeController(...))`、`remember { ThemeController(...) }`、`MochiTheme(materials = ...)` | 根部一次接入；浅色/深色/壁纸动态色 |
| 玻璃材质 | `MochiGlass(style, tint, adaptive, spacing, fallback)`、`mochiGlassMaterials(glass, menu, scrollEdge)`、`MochiMaterials` | 仅用于 Tab 栏、工具栏、Sheet、菜单、对话框；用户可开关 |
| 图形等级 | `MochiGraphics.level = MochiGraphicsLevel.Mid/High/Extra`、`MochiGraphics.shaders`、`blur` | 低端设备降级（`Mid` 关闭 shader、玻璃改纯色） |
| 根页面 Tab | `MochiTabScaffold(items = tabs, state = tabState, onSelect = ...) { index -> ... }`、`rememberMochiTabScaffoldState()`、`MochiTabItem(label, selectedIcon, icon)`、`MochiTabScaffoldDefaults.contentBottomPadding()` | 5 个底部入口：首页/发现/收藏/动态/我的 |
| 标题与页面骨架 | `MochiLargeTitleScaffold`、`MochiLazyLargeTitleScaffold`、`MochiCompactTitleScaffold`、`MochiLazyCompactTitleScaffold`、`MochiSearchBar` | 首页/发现/收藏等用大标题；详情/设置用紧凑标题 |
| 导航与共享转场 | `rememberMochiNavigator("home")`、`MochiNavHost(nav) { route -> }`、`nav.push(route, from = key)`、`nav.pop()`、`Modifier.mochiNavSource(key, cornerRadius, color)`、`Modifier.mochiNavSharedElement(key, shape, contentScale)`、`MochiBackButton` | 列表卡片进入详情使用 source-card 转场；封面图可共享元素飞行 |
| 底部工具栏 | `MochiToolbarScaffold(toolbar = { ... })`、`MochiBottomToolbar`、`MochiFloatingToolbar`、`MochiBarGroup`、`MochiBarIconButton` | 详情页底部操作条（点赞/收藏/分享/打开 GitHub） |
| 搜索与筛选 | `MochiSearchBar`、`MochiChipGroup(wrap = true)`、`MochiChip(label, selected, onClick, showCheck)`、`MochiRemovableChip`、`MochiSheet(state = rememberMochiSheetState())` + `MochiSheetHeader` / `MochiSheetContent` / `MochiSheetScaffold` | 发现页搜索、分类与筛选面板（Mochi Sheet） |
| 列表与设置 | `MochiListSection`、`MochiListRow`、`MochiListCard`、`MochiListPickerRow`、`MochiSwitch`、`MochiListSliderRow`、`MochiListDisclosure` | 收藏夹、设置、兴趣偏好、隐私设置 |
| 加载与反馈 | `MochiSkeleton(loading, shape)`、`MochiEmptyState(title, message, icon, action)`、`MochiActivityIndicator`、`MochiLoadMore(state, onLoadMore)`、`MochiLoadMoreEffect(listState, loadState, onLoadMore)`、`MochiPullToRefreshBox` / `rememberMochiRefreshState` / `MochiRefreshIndicator`、`MochiDialog` / `MochiConfirmationDialog`、`MochiToastHost` | 骨架屏、空状态、错误重试、加载更多、下拉刷新、确认弹窗、Toast |
| 图标 | `io.github.feice11:mochi-icons`、`MochiLucideIcon("star")` | 全部界面图标使用 Mochi Lucide 图标 |
| 文本 | `ui.feice.mochi.basic.Text` | 避免误用 Material 3 的同名 `Text`（Mochi 文档明确提醒） |
| Markdown（可选） | `io.github.feice11:mochi-markdown:0.8.1` | README 渲染；确认不执行 HTML/脚本 |

> **重要提醒**：
> - Mochi 0.8.x 已经**替换玻璃引擎并删除/搁置旧 iOS 26/27 liquid glass API**（`MochiLiquidGlass` 等已移除，CHANGELOG 有记录），GitNote 只使用当前公开 API（`MochiGlass` / `mochiGlassMaterials()`），不要参考旧版教程。
> - `mochiSharedElement` 已废弃且无效，必须使用 `mochiNavSource`（容器）与 `mochiNavSharedElement`（内部元素）。
> - Mochi 不提供瀑布流组件；`MochiLoadMoreEffect` 只接受 `LazyListState`，**不支持 `LazyStaggeredGridState`**（Phase 0 源码 + 编译 + 模拟器验证，V-08）：瀑布流用 `gridState.layoutInfo` + `derivedStateOf` 自定义触发，展示复用 `MochiLoadMore(state, onLoadMore)`。
> - Mochi 0.8.1 **不存在 `MochiPullToRefreshBox`**（源码确认）；自定义滚动页面下拉刷新统一用 `rememberMochiOverscrollEffect()` + `rememberMochiRefreshState(overscroll, listState = null, onRefresh)` + `Modifier.mochiRefreshHold(state)` + `MochiRefreshIndicator(state)`（Phase 0 模拟器实测可用）。注意 `listState = null` 时刷新后不会自动锚定第 0 项，刷新若向头部插入新项需自行处理滚动位置。
> - `MochiSheet` 默认 `hideNavigationBar = true`，新设备首次打开会触发系统 "Viewing full screen" 确认弹层；业务代码建议传 `hideNavigationBar = false`（Phase 0 实测）。
> - 页面滚动顶栏优先用 `MochiLazyCompactTitleScaffold` / `MochiLazyLargeTitleScaffold`（自带滚动边缘与顶部安全区）；若自绘浮动顶栏，必须为状态栏区域加底色/模糊，否则滚动内容会透到状态栏图标下方。

### 4.2 应用根部接线（设计示意，不是实现代码）

```text
Activity.onCreate:
  mochiEnableEdgeToEdge()            // 必须在 super.onCreate() 之前
  super.onCreate()
  setContent { GitNoteTheme { GitNoteApp() } }

GitNoteTheme:
  - ThemeController：支持 System / Light / Dark / 壁纸动态色（Android 12+）
  - materials：
      if (glassEnabled && !isLowRamDevice && Build.VERSION.SDK_INT >= 31)
          mochiGlassMaterials(MochiGlass(style = Regular), scrollEdge = ...)
      else MochiMaterials(scrollEdge = ...)
  - MochiTheme(controller, materials) { ... }
  - 首次开启玻璃前用带警示图标的 MochiDialog 说明 GPU/耗电影响（官方建议）
  - 低端机：MochiGraphics.level = Mid（关闭 shader/玻璃融合，保留支持模糊/阴影）

GitNoteApp:
  ProvideMochiOverscroll {
    val nav = rememberMochiNavigator("home")
    val toast = rememberMochiToastState()
    MochiNavHost(nav) { route ->
      when {
        route == "home" -> RootTabs(nav)
        route.startsWith("repo/") -> RepoDetailScreen(route, nav)
        ...
      }
    }
    MochiToastHost(toast)   // 在 NavHost 外层，返回后仍可见
  }
```

Manifest 要点：`android:enableOnBackInvokedCallback="true"`；Activity `windowSoftInputMode="adjustResize"`；主题使用无 ActionBar 的透明系统栏主题；不要在页面外层重复加 `safeDrawingPadding()`（Mochi 标题骨架已处理，避免双重安全区）。

### 4.3 底部五个 Tab

`MochiTabScaffold` + `MochiTabItem`：

| 顺序 | 标签 | 图标（Lucide 名称示例） | 页面 |
| --- | --- | --- | --- |
| 0 | 首页 | `house` / `house`（选中可填充） | `FeedScreen`（双列瀑布流） |
| 1 | 发现 | `compass` | `DiscoverScreen`（搜索/分类/榜单/Topics） |
| 2 | 收藏 | `bookmark` | `BookmarksScreen`（收藏夹） |
| 3 | 动态 | `bell` / `activity` | `ActivityScreen`（已关注项目更新） |
| 4 | 我的 | `user-round` / `circle-user-round` | `ProfileScreen` |

- 5 个标签在底部栏宽度足够；Mochi 在可用宽度 ≥600dp 时自动切换为侧边导航栏（`MochiNavigationRail`），无需额外适配。
- 使用 `MochiTabScaffoldDefaults.contentBottomPadding()` 作为自定义列表底部间距，禁止硬编码 `Spacer(112.dp)`。
- 再次点击当前 Tab 回顶：标题骨架页面自动支持；瀑布流页面用 `MochiTabReselectHandler { gridState.animateScrollToItem(0) }`（探针已编译接入，模拟器渲染过慢未能确认交互效果，真机需复核）。
- 每个 Tab 保留独立滚动位置与状态（MochiTabScaffold 自带）。

### 4.4 首页双列瀑布流（核心页面）

```text
FeedScreen
├─ 自绘页面容器（Phase 0 结论：Mochi 标题骨架只支持 LazyList/LazyGrid，不支持 LazyVerticalStaggeredGrid）
│   方案 A（已实测可行）：Box + MochiGlassSurface 浮动顶栏 + 状态栏 scrim + LazyVerticalStaggeredGrid；
│     正式实现应将顶栏与状态栏作为滚动边缘模糊区域，避免滚动内容透到状态栏图标下方
│   方案 B：标题栏样式复用 MochiTitleBar 组件 + LazyVerticalStaggeredGrid（自管滚动折叠）
├─ 顶部筛选/频道切换：MochiChipGroup（推荐 / 热门 / 新兴；分类快捷入口）
├─ 内容：LazyVerticalStaggeredGrid(
│      columns = StaggeredGridCells.Fixed(2),
│      state = rememberLazyStaggeredGridState(),
│      contentPadding = PaddingValues(horizontal=12.dp, top=8.dp, bottom = MochiTabScaffoldDefaults.contentBottomPadding()),
│      horizontalArrangement = Arrangement.spacedBy(10.dp),
│      verticalItemSpacing = 10.dp
│   ) {
│      items(feedItems, key = { it.repoId }, contentType = { "repo_card" }) { card ->
│          RepoCard(card, onClick = { nav.push("repo/${card.fullName}", from = "card_${card.repoId}") })
│      }
│      item(span = StaggeredGridItemSpan.FullLine) { FeedFooter(...) }  // 加载更多/错误/到底
│   }
├─ 下拉刷新：MochiPullToRefreshBox / rememberMochiRefreshState（对 staggered grid 的支持待验证）
├─ 首次加载：FeedSkeleton（8 张卡片，使用 MochiSkeleton 形状占位，避免布局跳动）
├─ 空状态/错误：MochiEmptyState（无网络/加载失败/暂无内容，带重试按钮）
└─ 不感兴趣：卡片右上角图标按钮（长按或点击菜单）→ 立即本地移除并上报 hide
```

**RepoCard 设计（GitNote 自有设计语言，不用 MochiListCard 套整卡）**：

- 外层：`Modifier.mochiNavSource("card_${repoId}", cornerRadius = 20.dp, color = ...)`（G2 连续圆角），背景 `MochiTheme.colorScheme` 分组容器色；**卡片本身不使用玻璃/模糊**。
- 封面：固定宽高比容器（使用服务端返回的 `aspect_ratio` 并 clamp 到 0.7~1.5 后居中 `ContentScale.Crop`，卡片高度随图片比例变化），`Modifier.clip(MochiRoundedRectangle(...))`；Coil `AsyncImage` 加载 `cover.url`，加载中显示渐变色占位，失败显示 `GeneratedCover`（仓库名 + 语言色/图标），绝不出现空白。
- 信息区：中文标题（`MochiTheme.textStyles.titleLarge/ headlineSmall`，最多 2 行省略）、一句话介绍（`subhead`，最多 1~2 行）、底部一行：Star 数（等宽数字 `tnum`）+ 语言圆点/名称 + 分类小标签（`MochiCapsule` 或轻量标签，非可点击 Chip）。
- 不显示冗长仓库名（可在详情页显示）；不显示大段描述。
- 按压反馈使用 Mochi 列表高亮色或 `mochiPressGlow`，不做每卡片循环动画。

**图片比例与布局抖动控制**：

- 服务端 `cover.width/height/aspect_ratio` 必填；客户端在数据到达时即可确定每张卡片高度，不等待图片解码。
- 若图片无宽高（旧数据）使用比例桶默认 1:1；不要用随机比例（xiaogit 的固定伪随机比例仅作兜底，不采用）。
- 限制卡片总高度范围（例如封面高 140dp~260dp 之间按比例换算），避免极端长图破坏版面。

**加载更多与刷新**：

- 使用自管理分页（见 6.3），当 `lastVisibleItem.index >= totalCount - 4` 时触发 `loadMore()`（`derivedStateOf` 避免频繁重组）；并发锁防重复请求。
- 底部 Footer 使用 `MochiLoadMore(state, onLoadMore, retryText, loadingText, endText)` 组件 + 自定义触发（`MochiLoadMoreEffect` 仅支持 `LazyListState`，已确认 V-08）。状态：Idle / Loading / End / Failed（错误可点击重试，样式保持固定高度避免跳动）。
- 下拉刷新：成功后重置游标与列表（使用 `rememberMochiRefreshState(overscroll, listState = null, onRefresh)` + `mochiRefreshHold` + `MochiRefreshIndicator`，已实测）；失败显示 `MochiToast`/错误条，保留旧列表。
- 频道切换（推荐/热门/新兴）：各自保留独立分页状态（内存），切换不重新请求可接受；下拉刷新重新请求。

### 4.5 发现页

- 顶部 `MochiSearchBar`（点击进入搜索页或内联搜索，支持历史/热词）。
- 分类：`MochiChipGroup` 横向滚动（`contentPadding` 对齐 `MochiListDefaults.RowPadding`），点击切换分类；第二行子筛选（语言/时间/Star）用 `MochiRemovableChip` 展示已生效条件，点击移除。
- 榜单 Tab：热门（24h/7d/30d）、新兴、分类榜（用 `MochiSegmentedControl` 或 `MochiChipGroup` 单选样式）；列表项复用 `RepoCard` 或紧凑列表行（榜单需要排名序号，可用双列瀑布流或单列紧凑行——建议榜单用单列 `MochiListCard` 行以突出排名，信息流用双列瀑布流）。
- 筛选面板：`MochiSheet(state = rememberMochiSheetState(detents = listOf(Medium, Large)), hideNavigationBar = false)`（避免首次打开触发系统全屏确认弹层），内含 `MochiChipGroup(wrap = true)` 语言/分类/时间/Star 区间（`MochiChip(showCheck = true)`），底部 `MochiButton` 应用/重置；多页流程可内嵌 `MochiNavHost`（Mochi 文档支持）。
- 搜索：输入防抖 300ms，结果分页；空结果用 `MochiEmptyState`。

### 4.6 项目详情页

- 入参：`owner/name` 或 `repo_id`；使用 `MochiLazyCompactTitleScaffold(title = repoName, navigationIcon = { MochiBackButton() })` + `MochiToolbarScaffold`（底部操作栏）或标题骨架自带顶栏。
- 顶部媒体区：`HorizontalPager` 展示封面/截图（最多 5 张），页码指示；点击全屏预览（可选 `MochiSpotlight`/Lightbox 组件，v0.8.1 文档存在 `spotlight.md`，Phase 1 验证 API）；封面图可 `mochiNavSharedElement` 从卡片飞行（Phase 0 验证性能，失败则关闭飞行只保留容器转场）。
- 内容区：中文标题、tagline、推荐理由徽章、分类/Topics `MochiChip`（点击跳搜索/Topic）、核心功能（列表卡片 `MochiListSection`/自定义卡片）、亮点、使用场景、适用人群、技术栈标签。
- 数据区：Star/Fork/语言/最近更新（等宽数字）、生命周期标签（新兴/活跃/稳定/归档）、许可证（带链接，未知显示“未声明”）、GitHub 仓库链接（外部浏览器 + 上报 `github_click`）、官网链接（如有，标注“外部链接”）。
- README 摘要：默认展示 AI 中文摘要；原文可展开（`MochiListDisclosure` 或独立 Sheet/页面，使用 `mochi-markdown` 渲染，**不执行 HTML/脚本**，外链图片按策略加载）。
- Release：最近 3~5 条（`MochiListSection` 行，点击跳 GitHub Release 页）。
- 开发者信息：Owner 头像（`MochiAvatar`/`MochiBadge` 或标准 Coil 圆形图）+ 名称 + 可选关注作者（第一版关注项目即可，作者关注不做）。
- 相似项目：横向 `LazyRow` 小卡片或“更多类似项目”列表。
- 操作栏：`MochiBottomToolbar` / `MochiFloatingToolbar`（`MochiBarGroup` + 图标按钮）：点赞、收藏（弹 `MochiSheet` 选择收藏夹）、分享（系统分享/复制链接）、打开 GitHub。
- 加载：骨架屏；错误：`MochiEmptyState` + 重试；阅读停留计时（进入页面到离开/后台，≥3 秒计有效阅读，上报 `read` 带 `dwell_ms`）。

### 4.7 收藏页

- 顶部收藏夹切换：`MochiChipGroup`（全部/默认收藏夹/自定义）；新建收藏夹按钮（`MochiDialog` 输入名称）。
- 列表：双列瀑布流（复用 `RepoCard`）或单列列表；支持下拉刷新、删除（滑动/长按菜单 + `MochiConfirmationDialog` 确认）。
- 收藏夹管理：进入“管理收藏夹”页（`MochiListSection` + 重命名/删除/排序）；删除默认收藏夹禁止。
- 离线：收藏列表缓存 Room，离线可查看已缓存卡片与详情。

### 4.8 动态页

- 数据：`GET /v1/activity`（已关注项目的新 Release / 重要变化）；未关注任何项目时 `MochiEmptyState` 引导去发现页。
- 列表：时间线样式（Mochi 列表行/自定义 timeline 卡片），每条显示项目封面缩略图、中文标题、变化类型（新版本/更新）、时间、跳转详情或 Release 链接。
- 分页与下拉刷新同上。

### 4.9 我的页

- 顶部：头像区（匿名默认头像 + 显示名，可编辑）、统计（收藏/关注/兴趣项数）。
- 分组（`MochiListSection` + `MochiListRow`）：
  - 浏览历史（独立页，按时间倒序，支持单条删除/清空）；
  - 兴趣偏好（独立页：展示兴趣标签与来源说明，可删除/恢复；推荐权重滑块 `MochiListSliderRow`：兴趣匹配/热门程度/探索新领域；`MochiSwitch` 开启/关闭个性化）；
  - 主题设置（外观：跟随系统/浅色/深色；动态取色；**Liquid Glass 开关**，首次开启弹功耗提示 `MochiDialog`；图形等级低端自动 `Mid`）；
  - 隐私设置（是否记录浏览行为/个性化、清除本地缓存、清除全部个人数据——二次确认 `MochiConfirmationDialog`，调用 `DELETE /v1/me`）；
  - 关于页面（版本、开源协议/第三方声明（含 Mochi 的 Apache-2.0 与第三方 notices）、隐私政策、用户协议、内容反馈/下架申请入口、GitHub 仓库地址）。
- 设置项使用 `MochiListPickerRow`（单选）、`MochiSwitch`（布尔）、`MochiListDisclosure`（展开说明）。

### 4.10 新手引导 / 冷启动

- 首次启动：隐私与个性化选择（参考 xiaogit 的首次选择体验，但采用更清晰的 Mochi Sheet/Dialog 流程）；随后选择 3~8 个兴趣分类/Topics（用于初始化 `user_interests` 与冷启动推荐）。
- 不强制登录；匿名身份在后台自动创建。若需跨设备，可在后续版本增加账号绑定（第一版不做复杂登录）。

---

## 5. 数据层与状态管理

### 5.1 网络层

```text
OkHttpClient（超时：连接 10s、读 20s、写 15s；仅 Debug 日志拦截器；Release 无日志）
 ├─ AuthInterceptor：读取 TokenStore，添加 Authorization: Bearer；无 Token 时先匿名注册（同步串行，防并发重复注册）
 ├─ DeviceInterceptor：X-Client-Platform / X-App-Version / X-Device-Id-hash（不含隐私硬件标识）
 └─ Retrofit 3.0.0 + Kotlinx Serialization
      GitNoteApi: feed(), trending(), newRepos(), categories(), topics(), search(),
                  repoDetail(), readme(), releases(), similar(), stats(),
                  bookmarks(), collections(), like(), follow(), activity(),
                  postInteractions(), postImpressions(), preferences(), interests(), deleteMe(), report()
```

- 统一 `ApiResult<T>`（Success/HttpError/NetworkError/ParseError），错误映射为友好中文文案；`429` 读取 `Retry-After` 并在 UI 提示；`401` 自动重新匿名注册（仅匿名 token 过期场景）。
- 请求去重：同一页面并发相同请求合并（如详情页进入时同时取详情/相似，不重复）。
- 不使用明文 HTTP；`network_security_config` 仅允许 HTTPS；不信任用户证书（发布版）。

### 5.2 本地存储（Room）

| 表 | 内容 | 说明 |
| --- | --- | --- |
| `cached_repo_cards` | 卡片 DTO + 排序位置 + 缓存时间 | 首页/发现/搜索离线浏览；按 repo_id 主键 |
| `cached_repo_details` | 详情 JSON/字段 + 缓存时间 | 1 小时 TTL，过期先展示旧数据再刷新 |
| `cached_bookmarks` | 收藏关系 + 收藏夹 | 离线查看收藏 |
| `pending_events` | 待上传行为事件（client_event_id、type、repo_id、dwell_ms、ts、retry_count） | 网络可用时批量上传，成功后删除；幂等 |
| `search_history` | 搜索词（最多 20 条） | 本地隐私数据，可清除 |
| `feed_meta` | 当前游标、频道、刷新时间 | 仅内存/短期持久化（恢复体验参考 xiaogit，但默认不保存完整列表） |

- 数据库不存 Token、不存 README 全文；不缓存图片二进制（交给 Coil 磁盘缓存）。
- 清除个人数据时清空上述所有表 + TokenStore + DataStore + Coil 缓存。

### 5.3 分页策略（不引入 Paging 3 的理由）

第一版信息流采用**自管理游标分页**：

- 原因：① 信息流需要服务端个性化排序、曝光去重与 `rank_reason`，Paging 3 的 `RemoteMediator` 与 LazyVerticalStaggeredGrid + Mochi 加载组件组合增加复杂度；② 需要精确控制会话去重、下拉刷新重置、频道独立状态；③ 代码量小、可测试。
- 实现：`CursorPager<T>` 通用类管理 `items: StateFlow<List<T>>`、`cursor`、`endReached`、`loading`、`error`、`refresh()`、`loadMore()`；`FeedViewModel` 持有 `FeedUiState`。`LazyVerticalStaggeredGrid` 用 `rememberLazyStaggeredGridState()` + `snapshotFlow { layoutInfo.visibleItemsInfo.lastOrNull()?.index }` 触底加载。
- 列表 key 使用 `repo_id`，重复返回的卡片在客户端再次去重（防止游标边界重复）。
- 入库缓存：每次响应 upsert `cached_repo_cards`，详情页先读缓存。
- 收藏/搜索后续如需要可再评估 Paging 3，不影响现有架构。

### 5.4 行为事件队列

- 事件产生：打开详情（`open`）、详情退出/后台且停留 ≥3s（`read` + dwell_ms）、点赞/取消（`like/unlike`）、收藏/取消（`bookmark/unbookmark`）、不感兴趣（`hide`）、点击 GitHub/官网（`github_click`）、分享（`share`）。
- 写入 `pending_events`（立即本地落库，保证进程被杀不丢）→ 触发上传（前台每 10s 或每满 20 条、页面切后台时立即）→ 批量 `POST /v1/interactions`（≤50 条）→ 成功删除；失败保留重试（指数退避，`retry_count` 上限 10 后丢弃低价值事件）。
- 曝光上报：信息流每次新展示一批卡片时，将可见 ≥1s 的卡片按会话聚合，在页面离开或每 30s 批量 `POST /v1/feed/impressions`（每批 ≤50）；只上报 `repo_id/position/rank_reason/shown_at`，不上报任何硬件信息。
- 尊重隐私设置：关闭“记录浏览行为”后停止产生/上传行为与曝光事件（保留点赞/收藏等主动操作所需的最小记录，并明确告知）。

---

## 6. 界面与组件使用原则

### 6.1 Liquid Glass 使用边界（遵循 Mochi 官方建议）

- **使用**：底部 Tab 栏（通过主题 `materials.bar`）、浮动操作工具栏（详情页）、筛选/收藏夹底部 Sheet（`MochiSheet` 自动随主题）、少量悬浮控件/菜单。
- **不使用**：项目卡片、列表行、正文内容、大图片上方叠加玻璃；不做全屏模糊背景。
- **性能门控**：
  - 用户可在设置中开关玻璃；首次开启通过 `MochiDialog`（警示图标）说明 GPU/耗电影响；
  - 默认值建议：`Build.VERSION.SDK_INT >= 31` 且非低端机（`ActivityManager.isLowRamDevice == false`）时默认开启，否则默认关闭；可在 Phase 0 真机验证后调整（V-09）；
  - 低端机设置 `MochiGraphics.level = MochiGraphicsLevel.Mid`（关闭 shader/玻璃融合，玻璃回退纯色/毛玻璃）；
  - API 33+：AGSL 完整效果；API 31~32：系统模糊；API 29~30：默认毛玻璃；API 23~28：纯色回退（Mochi 自动处理，见 compatibility.md）；
  - 避免在滚动列表每项上挂载 backdrop/玻璃。

### 6.2 图标与文案

- 图标统一 `mochi-icons` 的 `MochiLucideIcon`，不混用 Material Icons/emoji/文字符号。
- 图标按钮提供 `contentDescription`（无障碍），点击热区 ≥44dp。
- 文案使用 `MochiTheme.textStyles`，不在页面零散 `.copy(fontSize=...)`；正文左右边距对齐 `MochiListDefaults.RowPadding`（16dp），从设计系统统一取。

### 6.3 组件边界

- 优先用 Mochi 现成组件（TabScaffold、Sheet、Chip、Skeleton、EmptyState、Dialog、ListSection/Row、SearchBar、Refresh）；GitNote 只自定义 Mochi 没有的内容组件：瀑布流布局（Compose Foundation）、`RepoCard`、`RepoCover`/`GeneratedCover`、详情媒体 Pager 包装、时间线条目、README 容器。
- 自定义滚动容器继承 `ProvideMochiOverscroll` 并传入 `MochiScrollDefaults.flingBehavior()`，保证滚动手感统一。

---

## 7. 性能与低端设备策略

| 措施 | 说明 |
| --- | --- |
| 图片尺寸与格式 | 服务端返回缩略图/外链；Coil 指定 `size(600.dp)` 级别按显示尺寸解码，开启内存/磁盘缓存；封面 `ContentScale.Crop` + `precision` 降采样 |
| 列表性能 | `LazyVerticalStaggeredGrid` + 稳定 key + `contentType`；数据类 `@Immutable` + `kotlinx.collections.immutable` 列表；避免在 item 内做耗时格式化/正则 |
| 避免布局抖动 | 服务端返回宽高比；图片容器先占位；加载更多底部固定高度；骨架屏与真实卡片结构一致 |
| 玻璃与模糊 | 仅限少量浮层；列表项无阴影无玻璃；低端机 `MochiGraphics.level = Mid`；外链图片不叠加 `blur` |
| 动画 | 共享元素转场只在卡片→详情使用；列表滚动不启动每项入场动画；遵循系统减弱动画设置 |
| 启动与首屏 | 首屏先展示 Room 缓存 + 骨架，再发网络请求；无大体积本地初始化；Hilt 懒加载 |
| 构建 | Release 开启 R8 混淆/资源压缩；引入 Baseline Profile（可参考 Mochi example 的 `baseline-prof.txt` 做法）；Debug 与 Release 分别测试 |
| 内存 | Coil 内存缓存上限（如 25% 可用内存）；列表图片不保留原图；详情页离开释放 Pager 大图 |
| 网络 | 响应精简（卡片 <30KB/页）；行为批量上报；图片不经过 API Worker |
| 验证设备 | 至少覆盖：Android 13/14 中端机、Android 10~11 低端机（API 29~30）、Android 16 旗舰（API 36）；记录滚动 jank、内存、耗电 |

---

## 8. 错误处理与边界场景

| 场景 | 行为 |
| --- | --- |
| 首次启动无网络 | 展示 `MochiEmptyState` + 重试；已有缓存则展示缓存内容并标注离线 |
| 匿名注册失败 | 使用本地临时 ID 继续游览（只读公共接口？目前均需 Token；改为提供公共只读 fallback 或提示重试）；**设计决策：`/v1/feed` 允许匿名无 Token 访问默认频道（不个性化）**，减少注册失败阻塞（在 API 文档中明确） |
| Token 失效（401） | 自动重新匿名注册并重试一次；保护个人数据需提示（匿名 token 丢失即无法找回收藏，后续版本提供账号绑定） |
| 429 限流 | 指数退避；UI 提示“操作过于频繁”；不阻塞本地缓存内容 |
| 详情页项目已删除/私有（404） | 展示友好提示 + 返回；服务端标记 `deleted_at` 并从推荐移除 |
| 图片加载失败 | `GeneratedCover` 占位 + 记录失败；不显示破图 |
| AI 内容缺失（项目刚收录） | 卡片显示“内容生成中”或使用英文描述摘要（服务端不应发布未生成内容的项目到推荐池，详情页可能短暂未生成） |
| 进程重建/旋转 | ViewModel 保存状态；滚动位置由 Compose `rememberSaveable`/Mochi 骨架处理；分页游标保存在 ViewModel/SavedState |
| 玻璃切换 | 立即生效（主题参数变化），遵循减弱动画；不重启页面 |

---

## 9. 测试与验收

- **单元测试**：`CursorPager` 分页/去重/错误；事件队列重试与批量；网络 DTO 映射；格式化工具。
- **Repository 测试**：MockWebServer 模拟 `/v1/feed`、`/v1/repos/...`、分页、429/401、空响应。
- **Compose UI 测试**：首页骨架→卡片展示→加载更多→空态；详情页；收藏夹弹窗；设置页玻璃开关与警告弹窗。
- **手工/性能测试**：低端真机滚动帧率、冷启动时间、内存峰值、玻璃开关前后耗电对比；弱网（3G/断网）切换。
- **验收标准（建议）**：首页首屏 P95 < 2s（中端机/Wi-Fi），列表滚动无明显掉帧，图片加载失败不破版，5 个 Tab 状态保留，详情封面过渡流畅，发布版无明文密钥/无调试日志。

## 10. Android Phase 0 验证清单（含执行结果）

1. ✅ 已在 `spikes/android-mochi-probe` 引入 `mochi-compose:0.8.1` + `mochi-icons:0.8.1`，在 AGP 9.1.1 / Gradle 9.6.1 / JDK 21 / Kotlin 2.3.21 下编译通过；
2. ✅ 已测试 `MochiTabScaffold` 5 个 Tab + `mochiGlassMaterials` 玻璃开关 + `MochiGraphics.level=Mid` 降级（Android 15 模拟器）；
3. ✅ 已测试 `LazyVerticalStaggeredGrid` + 自定义加载更多触发 + `MochiLoadMore` + `rememberMochiRefreshState` / `mochiRefreshHold` / `MochiRefreshIndicator`（`MochiPullToRefreshBox` 在 0.8.1 不存在）；使用 Mochi 标题骨架的详情页已验证，瀑布流首页需自绘顶栏（见 §6.1 注意事项）；
4. ⚠️ `mochiNavSource` + `mochiNavSharedElement` 卡片→详情转场已在模拟器功能验证；低端机帧率待真机；
5. ⏳ `mochi-markdown` 的 HTML/恶意链接安全性尚未验证（Phase 0 未引入该模块）；
6. ⏳ 低端真机玻璃开/关帧时间与耗电未验证（V-09，物理设备锁屏/无低端机）；另模拟器（无 GPU）在 `MochiSkeleton(loading = true)` 时模拟器进程崩溃（exit 139），需真机复核；
7. ✅ 版本锁定记录在 `spikes/android-mochi-probe/app/build.gradle.kts` 与 [PHASE0_VALIDATION.md](./PHASE0_VALIDATION.md) §5。
