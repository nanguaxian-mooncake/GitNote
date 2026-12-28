package com.gitnote.probe

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.staggeredgrid.LazyVerticalStaggeredGrid
import androidx.compose.foundation.lazy.staggeredgrid.StaggeredGridCells
import androidx.compose.foundation.lazy.staggeredgrid.StaggeredGridItemSpan
import androidx.compose.foundation.lazy.staggeredgrid.items
import androidx.compose.foundation.lazy.staggeredgrid.rememberLazyStaggeredGridState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.collections.immutable.persistentListOf
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import ui.feice.mochi.basic.MochiBarIconButton
import ui.feice.mochi.basic.MochiButton
import ui.feice.mochi.basic.MochiChip
import ui.feice.mochi.basic.MochiChipGroup
import ui.feice.mochi.basic.MochiEmptyState
import ui.feice.mochi.basic.MochiRefreshIndicator
import ui.feice.mochi.basic.MochiRemovableChip
import ui.feice.mochi.basic.MochiSheet
import ui.feice.mochi.basic.MochiSheetContent
import ui.feice.mochi.basic.MochiSheetHeader
import ui.feice.mochi.basic.MochiSkeleton
import ui.feice.mochi.basic.MochiSurface
import ui.feice.mochi.basic.MochiSwitch
import ui.feice.mochi.basic.MochiTabItem
import ui.feice.mochi.basic.MochiToastHost
import ui.feice.mochi.basic.Text
import ui.feice.mochi.basic.mochiSheetBackdrop
import ui.feice.mochi.basic.mochiRefreshHold
import ui.feice.mochi.basic.rememberMochiRefreshState
import ui.feice.mochi.basic.rememberMochiSheetState
import ui.feice.mochi.basic.rememberMochiToastState
import ui.feice.mochi.effect.glass.MochiGlassSurface
import ui.feice.mochi.effect.overscroll.ProvideMochiOverscroll
import ui.feice.mochi.effect.overscroll.rememberMochiOverscrollEffect
import ui.feice.mochi.icons.MochiLucideIcon
import ui.feice.mochi.list.MochiLoadMore
import ui.feice.mochi.list.MochiLoadMoreState
import ui.feice.mochi.navigation.MochiBackButton
import ui.feice.mochi.navigation.MochiLazyCompactTitleScaffold
import ui.feice.mochi.navigation.MochiNavHost
import ui.feice.mochi.navigation.MochiNavigator
import ui.feice.mochi.navigation.MochiTabReselectHandler
import ui.feice.mochi.navigation.MochiTabScaffold
import ui.feice.mochi.navigation.MochiTabScaffoldDefaults
import ui.feice.mochi.navigation.mochiNavSharedElement
import ui.feice.mochi.navigation.mochiNavSource
import ui.feice.mochi.navigation.rememberMochiNavigator
import ui.feice.mochi.shape.MochiCapsule
import ui.feice.mochi.shape.MochiRoundedRectangle
import ui.feice.mochi.theme.ColorSchemeMode
import ui.feice.mochi.theme.MochiGraphics
import ui.feice.mochi.theme.MochiGraphicsLevel
import ui.feice.mochi.theme.MochiMaterials
import ui.feice.mochi.theme.MochiTheme
import ui.feice.mochi.theme.ThemeController
import ui.feice.mochi.theme.mochiGlassMaterials
import ui.feice.mochi.utils.mochiEnableEdgeToEdge

private const val HomeRoute = "home"
private const val DetailPrefix = "detail/"

data class ProbeItem(
    val id: Int,
    val title: String,
    val desc: String,
    val category: String,
    val stars: String,
    val ratio: Float,
    val colorA: Color,
    val colorB: Color,
)

private fun probeItem(id: Int): ProbeItem {
    val palettes = listOf(
        Color(0xFF3B5BDB) to Color(0xFF9C36B5),
        Color(0xFF0B7285) to Color(0xFF2F9E44),
        Color(0xFFC2255C) to Color(0xFFF08C00),
        Color(0xFF5F3DC4) to Color(0xFF1098AD),
        Color(0xFF2B8A3E) to Color(0xFF66A80F),
        Color(0xFF862E9C) to Color(0xFFE64980),
    )
    val (a, b) = palettes[id % palettes.size]
    return ProbeItem(
        id = id,
        title = "项目 ${id + 1}：开源工具示例",
        desc = "用于验证 Mochi Compose 0.8.1 瀑布流卡片、共享元素转场与加载更多的占位内容。",
        category = listOf("开发工具", "AI", "效率", "设计")[id % 4],
        stars = "${(12.3 + id * 2.1).toString().take(4)}k",
        ratio = listOf(0.82f, 1.12f, 0.68f, 1.32f, 0.94f, 1.2f)[id % 6],
        colorA = a,
        colorB = b,
    )
}

private fun buildItems(start: Int, count: Int): List<ProbeItem> = List(count) { probeItem(start + it) }

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        mochiEnableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent { ProbeApp() }
    }
}

private fun probeTitle(route: String): String = when {
    route == HomeRoute -> "首页"
    route.startsWith(DetailPrefix) -> "项目详情"
    else -> route
}

@Composable
private fun ProbeApp() {
    val controller = remember { ThemeController(ColorSchemeMode.MonetSystem) }
    var glassOn by rememberSaveable { mutableStateOf(true) }
    var midGraphics by rememberSaveable { mutableStateOf(false) }
    MochiTheme(
        controller = controller,
        materials = if (glassOn) mochiGlassMaterials() else MochiMaterials(),
    ) {
        val nav = rememberMochiNavigator(HomeRoute)
        val toast = rememberMochiToastState()
        ProvideMochiOverscroll {
            MochiNavHost(nav, modifier = Modifier.fillMaxSize()) { route ->
                if (route.startsWith(DetailPrefix)) {
                    val id = route.removePrefix(DetailPrefix).toIntOrNull() ?: 0
                    DetailScreen(id = id)
                } else {
                    val tabs = remember {
                        persistentListOf(
                            MochiTabItem(label = "首页", icon = { tint -> MochiLucideIcon("house", tint = tint) }),
                            MochiTabItem(label = "发现", icon = { tint -> MochiLucideIcon("compass", tint = tint) }),
                            MochiTabItem(label = "收藏", icon = { tint -> MochiLucideIcon("bookmark", tint = tint) }),
                            MochiTabItem(label = "动态", icon = { tint -> MochiLucideIcon("bell", tint = tint) }),
                            MochiTabItem(label = "我的", icon = { tint -> MochiLucideIcon("user", tint = tint) }),
                        )
                    }
                    MochiTabScaffold(items = tabs, modifier = Modifier.fillMaxSize()) { index ->
                        when (index) {
                            0 -> HomeTab(nav = nav)
                            1 -> DiscoverTab(toast = { message -> toast.show(message) })
                            2 -> BookmarksTab()
                            3 -> ActivityTab()
                            else -> ProfileTab(
                                controller = controller,
                                glassOn = glassOn,
                                onGlassChange = { glassOn = it },
                                midGraphics = midGraphics,
                                onMidGraphicsChange = {
                                    midGraphics = it
                                    MochiGraphics.level = if (it) MochiGraphicsLevel.Mid else MochiGraphicsLevel.High
                                },
                                onOpenDetail = { nav.push("$DetailPrefix${it.id}") },
                            )
                        }
                    }
                }
            }
            MochiToastHost(toast)
        }
    }
}

@Composable
private fun HomeTab(nav: MochiNavigator) {
    val colors = MochiTheme.colorScheme
    val overscroll = rememberMochiOverscrollEffect()
    val gridState = rememberLazyStaggeredGridState()
    val scope = rememberCoroutineScope()
    var items by remember { mutableStateOf(buildItems(0, 12)) }
    var loadState by remember { mutableStateOf<MochiLoadMoreState>(MochiLoadMoreState.Idle) }
    val refreshState = rememberMochiRefreshState(
        overscroll = overscroll,
        listState = null,
        onRefresh = {
            delay(900)
            items = buildItems(0, 12)
            loadState = MochiLoadMoreState.Idle
        },
    )
    val bottomPadding = MochiTabScaffoldDefaults.contentBottomPadding()
    val topInset = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()

    MochiTabReselectHandler { gridState.animateScrollToItem(0) }

    fun loadMore() {
        if (loadState != MochiLoadMoreState.Idle) return
        loadState = MochiLoadMoreState.Loading
        scope.launch {
            delay(700)
            val nextStart = items.size
            if (nextStart >= 48) {
                loadState = MochiLoadMoreState.End
            } else {
                items = items + buildItems(nextStart, 10)
                loadState = MochiLoadMoreState.Idle
            }
        }
    }

    val nearEnd by remember {
        derivedStateOf {
            val info = gridState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()?.index ?: -1
            info.totalItemsCount > 0 && last >= info.totalItemsCount - 4
        }
    }
    LaunchedEffect(nearEnd, loadState) {
        if (nearEnd && loadState == MochiLoadMoreState.Idle) loadMore()
    }

    Box(modifier = Modifier.fillMaxSize()) {
        LazyVerticalStaggeredGrid(
            columns = StaggeredGridCells.Fixed(2),
            state = gridState,
            overscrollEffect = overscroll,
            modifier = Modifier.fillMaxSize().mochiRefreshHold(refreshState),
            contentPadding = PaddingValues(
                start = 12.dp,
                end = 12.dp,
                top = topInset + 68.dp,
                bottom = bottomPadding + 16.dp,
            ),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalItemSpacing = 10.dp,
        ) {
            items(items = items, key = { it.id }) { item ->
                RepoCard(
                    item = item,
                    onClick = { nav.push("$DetailPrefix${item.id}", from = "card-${item.id}") },
                )
            }
            item(key = "load-more", span = StaggeredGridItemSpan.FullLine) {
                MochiLoadMore(
                    state = loadState,
                    onLoadMore = ::loadMore,
                    retryText = "重试",
                    loadingText = "加载中…",
                    endText = "没有更多了",
                )
            }
        }

        MochiRefreshIndicator(
            state = refreshState,
            modifier = Modifier.align(Alignment.TopCenter).padding(top = topInset),
        )

        // Production pages should use Mochi's title scaffold for scroll-edge blur instead of a floating header with a gap.
        Box(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .fillMaxWidth()
                .height(topInset)
                .background(colors.background),
        )

        MochiGlassSurface(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .statusBarsPadding()
                .padding(start = 12.dp, end = 12.dp, top = 6.dp)
                .fillMaxWidth()
                .height(50.dp),
            cornerRadius = 25.dp,
        ) {
            Row(
                modifier = Modifier.fillMaxSize().padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "GitNote",
                    style = MochiTheme.textStyles.navTitle,
                    color = colors.onSurface,
                )
                Spacer(Modifier.weight(1f))
                MochiBarIconButton(
                    onClick = { nav.push("$DetailPrefix${items.firstOrNull()?.id ?: 0}", from = "header") },
                    navId = "home.primary",
                    contentKey = "sparkles",
                ) { MochiLucideIcon("sparkles", contentDescription = "精选") }
            }
        }
    }
}

@Composable
private fun RepoCard(item: ProbeItem, onClick: () -> Unit) {
    val colors = MochiTheme.colorScheme
    val imageKey = "img-${item.id}"
    MochiSurface(
        modifier = Modifier.fillMaxWidth().mochiNavSource("card-${item.id}", 20.dp, colors.surfaceContainerLow),
        shape = MochiRoundedRectangle(20.dp),
        color = colors.surfaceContainerLow,
        onClick = onClick,
    ) {
        Column {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .aspectRatio(item.ratio)
                    .mochiNavSharedElement(
                        key = imageKey,
                        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
                    )
                    .background(Brush.linearGradient(listOf(item.colorA, item.colorB))),
            ) {
                Text(
                    text = item.category,
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .padding(8.dp)
                        .background(Color.Black.copy(alpha = 0.35f), MochiCapsule)
                        .padding(horizontal = 8.dp, vertical = 3.dp),
                    style = MochiTheme.textStyles.labelSmall,
                    color = Color.White,
                )
            }
            Column(modifier = Modifier.padding(horizontal = 11.dp, vertical = 10.dp)) {
                Text(
                    text = item.title,
                    style = MochiTheme.textStyles.titleMedium,
                    color = colors.onSurface,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    text = item.desc,
                    style = MochiTheme.textStyles.footnote,
                    color = colors.onSurfaceVariant,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    MochiLucideIcon("star", size = 14.dp, tint = colors.onSurfaceVariant)
                    Text(
                        text = item.stars,
                        style = MochiTheme.textStyles.footnote,
                        color = colors.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@Composable
private fun DetailScreen(id: Int) {
    val colors = MochiTheme.colorScheme
    val item = remember(id) { probeItem(id) }
    MochiLazyCompactTitleScaffold(
        title = probeTitle("$DetailPrefix$id"),
        navigationIcon = { MochiBackButton(history = ::probeTitle) },
        actions = {
            MochiBarIconButton(
                onClick = {},
                navId = "detail.primary",
                contentKey = "bookmark",
            ) { MochiLucideIcon("bookmark", contentDescription = "收藏") }
        },
    ) {
        item {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
                    .height(280.dp)
                    .mochiNavSharedElement(key = "img-${item.id}", shape = MochiRoundedRectangle(24.dp))
                    .background(Brush.linearGradient(listOf(item.colorA, item.colorB)), MochiRoundedRectangle(24.dp)),
                contentAlignment = Alignment.BottomStart,
            ) {
                Text(
                    text = item.category,
                    modifier = Modifier
                        .padding(16.dp)
                        .background(Color.Black.copy(alpha = 0.35f), MochiCapsule)
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                    style = MochiTheme.textStyles.labelSmall,
                    color = Color.White,
                )
            }
        }
        item {
            Column(modifier = Modifier.padding(horizontal = 16.dp)) {
                Text(item.title, style = MochiTheme.textStyles.largeTitle, color = colors.onSurface)
                Spacer(Modifier.height(8.dp))
                Text(item.desc, style = MochiTheme.textStyles.body, color = colors.onSurfaceVariant)
                Spacer(Modifier.height(12.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    MochiChip(label = "开源", selected = true, onClick = {})
                    MochiChip(label = "收藏 ${item.stars}", selected = false, onClick = {})
                }
            }
        }
    }
}

@Composable
private fun DiscoverTab(toast: (String) -> Unit) {
    val colors = MochiTheme.colorScheme
    val sheet = rememberMochiSheetState()
    var selected by rememberSaveable { mutableStateOf(setOf("AI")) }
    val categories = listOf("AI", "开发工具", "效率", "设计", "移动端", "数据")
    Box(modifier = Modifier.fillMaxSize().mochiSheetBackdrop(sheet)) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .padding(top = 16.dp),
        ) {
            Text(
                text = "发现",
                modifier = Modifier.padding(horizontal = 16.dp),
                style = MochiTheme.textStyles.largeTitle,
                color = colors.onSurface,
            )
            Spacer(Modifier.height(12.dp))
            MochiChipGroup(wrap = true, contentPadding = PaddingValues(horizontal = 16.dp)) {
                categories.forEach { category ->
                    key(category) {
                        MochiChip(
                            label = category,
                            selected = category in selected,
                            showCheck = true,
                            onClick = {
                                selected = if (category in selected) selected - category else selected + category
                            },
                        )
                    }
                }
            }
            Spacer(Modifier.height(12.dp))
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                MochiButton(onClick = { sheet.show() }) { Text("筛选") }
                MochiButton(onClick = { toast("已应用筛选") }) { Text("应用") }
            }
            Spacer(Modifier.height(16.dp))
            MochiEmptyState(
                title = "暂无搜索结果",
                message = "试试更换分类或关键词",
                icon = { MochiLucideIcon("search", size = 40.dp) },
                action = { MochiButton(onClick = { toast("已重置") }) { Text("重置筛选") } },
            )
        }
        MochiSheet(state = sheet, hideNavigationBar = false) {
            MochiSheetHeader(title = "筛选")
            MochiSheetContent {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("仅看中文内容", style = MochiTheme.textStyles.body, color = colors.onSurface)
                    Spacer(Modifier.weight(1f))
                    var checked by rememberSaveable { mutableStateOf(true) }
                    MochiSwitch(checked = checked, onCheckedChange = { checked = it })
                }
                MochiChipGroup(
                    wrap = true,
                    contentPadding = PaddingValues(horizontal = 20.dp),
                ) {
                    key("remove-ai") {
                        MochiRemovableChip(label = "AI", onRemove = { selected = selected - "AI" })
                    }
                    key("remove-mobile") {
                        MochiRemovableChip(label = "移动端", onRemove = {})
                    }
                }
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    MochiButton(onClick = { sheet.hide(); toast("已重置筛选") }) { Text("重置") }
                    MochiButton(onClick = { sheet.hide(); toast("筛选已应用") }) { Text("应用筛选") }
                }
            }
        }
    }
}

@Composable
private fun BookmarksTab() {
    val colors = MochiTheme.colorScheme
    Box(modifier = Modifier.fillMaxSize().statusBarsPadding()) {
        Column(modifier = Modifier.fillMaxSize().padding(top = 16.dp)) {
            Text(
                text = "收藏",
                modifier = Modifier.padding(horizontal = 16.dp),
                style = MochiTheme.textStyles.largeTitle,
                color = colors.onSurface,
            )
            Spacer(Modifier.height(8.dp))
            MochiEmptyState(
                title = "还没有收藏",
                message = "在详情页点击收藏，把项目放到这里",
                icon = { MochiLucideIcon("bookmark", size = 44.dp) },
                action = { MochiButton(onClick = {}) { Text("去逛逛") } },
            )
        }
    }
}

@Composable
private fun ActivityTab() {
    val colors = MochiTheme.colorScheme
    var loading by remember { mutableStateOf(true) }
    LaunchedEffect(Unit) {
        delay(1800)
        loading = false
    }
    Column(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .padding(horizontal = 16.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("动态", style = MochiTheme.textStyles.largeTitle, color = colors.onSurface)
        listOf("版本更新", "新晋项目", "关注动态").forEach { title ->
            MochiSkeleton(
                loading = loading,
                modifier = Modifier.fillMaxWidth().height(78.dp),
                shape = MochiRoundedRectangle(16.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Box(
                        Modifier
                            .size(44.dp)
                            .background(colors.secondaryContainer, MochiCapsule),
                        contentAlignment = Alignment.Center,
                    ) {
                        MochiLucideIcon("bell", size = 20.dp, tint = colors.onSecondaryContainer)
                    }
                    Column {
                        Text(title, style = MochiTheme.textStyles.body, color = colors.onSurface)
                        Text(
                            "2 小时前 · 示例事件",
                            style = MochiTheme.textStyles.footnote,
                            color = colors.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ProfileTab(
    controller: ThemeController,
    glassOn: Boolean,
    onGlassChange: (Boolean) -> Unit,
    midGraphics: Boolean,
    onMidGraphicsChange: (Boolean) -> Unit,
    onOpenDetail: (ProbeItem) -> Unit,
) {
    val colors = MochiTheme.colorScheme
    Column(
        modifier = Modifier.fillMaxSize().statusBarsPadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Text("我的", style = MochiTheme.textStyles.largeTitle, color = colors.onSurface)
        SettingRow(title = "深色模式", subtitle = "使用系统墙纸动态取色") {
            MochiSwitch(
                checked = controller.colorSchemeMode == ColorSchemeMode.MonetDark,
                onCheckedChange = { dark ->
                    controller.colorSchemeMode = if (dark) ColorSchemeMode.MonetDark else ColorSchemeMode.MonetLight
                },
            )
        }
        SettingRow(title = "液态玻璃", subtitle = "关闭后栏与面板使用纯色") {
            MochiSwitch(checked = glassOn, onCheckedChange = onGlassChange)
        }
        SettingRow(title = "省电图形档位", subtitle = "MochiGraphics.level = Mid") {
            MochiSwitch(checked = midGraphics, onCheckedChange = onMidGraphicsChange)
        }
        MochiButton(onClick = { onOpenDetail(probeItem(7)) }) {
            Text("打开示例详情（无卡片来源转场）")
        }
    }
}

@Composable
private fun SettingRow(title: String, subtitle: String, trailing: @Composable () -> Unit) {
    val colors = MochiTheme.colorScheme
    MochiSurface(
        modifier = Modifier.fillMaxWidth(),
        shape = MochiRoundedRectangle(16.dp),
        color = colors.surfaceContainer,
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(title, style = MochiTheme.textStyles.body, color = colors.onSurface)
                Text(subtitle, style = MochiTheme.textStyles.footnote, color = colors.onSurfaceVariant)
            }
            Spacer(Modifier.width(8.dp))
            trailing()
        }
    }
}
