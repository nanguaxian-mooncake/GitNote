# android-mochi-probe

Phase 0 最小 Android 验证工程，验证 Mochi Compose 0.8.1 与当前工具链能否编译、以及在 Android 15 模拟器上运行核心页面与交互。**不是 GitNote 正式工程。**

## 已验证版本

| 项 | 版本 |
| --- | --- |
| Gradle | 9.6.1（本机缓存） |
| JDK | Android Studio JBR 21.0.10 |
| AGP | 9.1.1（Mochi 示例使用 9.0.1，本机缓存无 9.0.1） |
| Kotlin / Compose 插件 | 2.3.21 |
| compileSdk / minSdk / targetSdk | 36 / 23 / 35 |
| Java target | 17 |
| Compose BOM | 2026.02.00（解析到 Compose 1.10.3） |
| activity-compose | 1.12.3 |
| Mochi | `io.github.feice11:mochi-compose:0.8.1`、`mochi-icons:0.8.1` |
| kotlinx-collections-immutable | 0.5.2（Mochi 的 `ImmutableList` 需要） |

Mochi 0.8.1 的模块元数据不携带 Compose 依赖（由应用显式提供），因此 `app/build.gradle.kts` 里必须声明 Compose BOM、`ui`、`foundation`、`runtime`、`animation` 与 `activity-compose`。

## 构建

```bash
export JAVA_HOME="/d/Android Studio/jbr"
export ANDROID_HOME="$LOCALAPPDATA/Android/Sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
# Gradle 9.6.1（本机缓存路径示例；也可用 Android Studio 或已安装的 gradle 9.6.1+）
~/.gradle/wrapper/dists/gradle-9.6.1-bin/4ticwg1pgcbps2hj28r8so764/gradle-9.6.1/bin/gradle assembleDebug
# 产物：app/build/outputs/apk/debug/app-debug.apk
```

`gradle.properties` 保留 `android.builtInKotlin=false` 与 `android.newDsl=false`（与 Mochi 官方示例一致）；AGP 9.1.1 会对这两项给出弃用警告（AGP 10 移除）。如需迁移到 AGP 9 内置 Kotlin，需要移除 `org.jetbrains.kotlin.android` 插件并重新验证 Mochi 兼容性。

## 验证内容（MainActivity.kt）

- 根主题：`MochiTheme(controller = ThemeController(ColorSchemeMode.MonetSystem), materials = mochiGlassMaterials() / MochiMaterials())`
- `MochiNavHost` + `rememberMochiNavigator` + `MochiTabScaffold` 5 Tab、`MochiTabReselectHandler`
- 首页：`LazyVerticalStaggeredGrid` 双列瀑布流；自定义加载更多触发（`gridState.layoutInfo` + `MochiLoadMore` / `MochiLoadMoreState`）；下拉刷新（`rememberMochiOverscrollEffect` + `rememberMochiRefreshState(overscroll, listState = null, onRefresh)` + `Modifier.mochiRefreshHold` + `MochiRefreshIndicator`）
- 卡片 → 详情：`Modifier.mochiNavSource` + `Modifier.mochiNavSharedElement` + `MochiLazyCompactTitleScaffold` + `MochiBackButton`
- 发现：`MochiChipGroup` / `MochiChip` / `MochiRemovableChip` / `MochiEmptyState` / `MochiSheet`（`hideNavigationBar = false`）/ `MochiSwitch`
- 动态：`MochiSkeleton`
- 我的：深色模式切换、玻璃开/关、`MochiGraphics.level = Mid/High` 切换
- 其余：`MochiGlassSurface` 浮动顶栏、`MochiSurface`、`MochiButton`、`MochiLucideIcon`、`MochiToastHost`

## 实测注意事项

- `MochiLoadMoreEffect` 只接受 `LazyListState`；瀑布流需自定义触发（本工程已实现）。
- Mochi 0.8.1 源码中**不存在** `MochiPullToRefreshBox`；自定义页面使用 `rememberMochiRefreshState` + `mochiRefreshHold` + `MochiRefreshIndicator`。
- `MochiSheet` 默认 `hideNavigationBar = true`，在新设备的首次使用会触发系统 "Viewing full screen" 弹层；建议业务里传 `false`。
- `rememberMochiRefreshState(listState = null)` 不会自动把下拉刷新后的列表钉在顶部；刷新时不要在前方插入新项，或自行处理滚动锚点。
- 浮动顶栏没有覆盖状态栏时，滚动内容会透到状态栏下方；正式页面应使用 Mochi 标题脚手架/滚动边缘模糊，或自行加状态栏底色。
- 在本机无 GPU 的 headless Android 15 x86_64 模拟器（swiftshader / swangle）上，进入 `MochiSkeleton(loading = true)` 页面（动态 Tab）会导致**模拟器进程**退出（exit 139，应用无 Java 崩溃）；把 `loading` 固定为 `false` 后同一操作正常。未在真机复现验证，需真机确认。
