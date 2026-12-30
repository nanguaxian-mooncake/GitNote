package com.gitnote.app.feature.discover

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.gitnote.app.core.designsystem.EmptyStateView
import com.gitnote.app.core.designsystem.ErrorState
import com.gitnote.app.core.designsystem.RepoRow
import com.gitnote.app.core.designsystem.SkeletonBox
import com.gitnote.app.core.designsystem.SectionTitle
import com.gitnote.app.core.designsystem.appViewModel
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.core.model.FeedChannel
import kotlinx.collections.immutable.persistentListOf
import kotlinx.coroutines.launch
import ui.feice.mochi.basic.MochiBarIconButton
import ui.feice.mochi.basic.MochiButton
import ui.feice.mochi.basic.MochiButtonStyle
import ui.feice.mochi.basic.MochiChip
import ui.feice.mochi.basic.MochiChipGroup
import ui.feice.mochi.basic.MochiRemovableChip
import ui.feice.mochi.basic.MochiSearchBar
import ui.feice.mochi.basic.MochiSegmentedControl
import ui.feice.mochi.basic.MochiSheet
import ui.feice.mochi.basic.MochiSheetContent
import ui.feice.mochi.basic.MochiSurface
import ui.feice.mochi.basic.MochiSheetHeader
import ui.feice.mochi.basic.Text
import ui.feice.mochi.basic.mochiSheetBackdrop
import ui.feice.mochi.basic.rememberMochiSheetState
import ui.feice.mochi.icons.MochiLucideIcon
import ui.feice.mochi.list.MochiLoadMore
import ui.feice.mochi.list.MochiLoadMoreState
import ui.feice.mochi.navigation.MochiLazyLargeTitleScaffold
import ui.feice.mochi.navigation.MochiTabScaffoldDefaults
import ui.feice.mochi.shape.MochiRoundedRectangle
import ui.feice.mochi.theme.MochiTheme

@Composable
fun DiscoverScreen(
    onOpenDetail: (CardDto, String) -> Unit,
    onOpenFeatured: () -> Unit,
) {
    val vm = appViewModel<DiscoverViewModel> { DiscoverViewModel(it.repository) }
    val state by vm.state.collectAsStateWithLifecycle()
    val colors = MochiTheme.colorScheme
    val listState = rememberLazyListState()
    val bottomPadding = MochiTabScaffoldDefaults.contentBottomPadding()
    val keyboard = LocalSoftwareKeyboardController.current
    val sheet = rememberMochiSheetState()
    val scope = rememberCoroutineScope()
    var filterSheetToken by remember { mutableIntStateOf(0) }
    var showFilterSheet by remember { mutableStateOf(false) }

    val activeFilterCount = listOfNotNull(
        state.selectedCategory,
        state.filters.language,
        state.filters.minStars,
        state.filters.createdDays,
        state.filters.sort.takeIf { it != "relevance" },
    ).size

    val nearEnd by remember {
        derivedStateOf {
            val info = listState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()?.index ?: -1
            info.totalItemsCount > 0 && last >= info.totalItemsCount - 4
        }
    }
    LaunchedEffect(nearEnd, state.hasMore, state.loading, state.loadingMore, state.items.size) {
        if (nearEnd && state.hasMore && !state.loading && !state.loadingMore && state.items.isNotEmpty()) {
            vm.loadMore()
        }
    }

    val loadMoreState: MochiLoadMoreState = when {
        state.loading -> MochiLoadMoreState.Loading
        state.loadingMore -> MochiLoadMoreState.Loading
        state.loadMoreFailed -> MochiLoadMoreState.Failed(state.loadMoreError.ifBlank { "加载失败" })
        !state.hasMore && state.items.isNotEmpty() -> MochiLoadMoreState.End
        else -> MochiLoadMoreState.Idle
    }

    fun openFilterSheet() {
        filterSheetToken++
        showFilterSheet = true
        scope.launch { sheet.show() }
    }

    Box(modifier = Modifier.fillMaxSize().mochiSheetBackdrop(sheet)) {
        MochiLazyLargeTitleScaffold(
            title = "发现",
            listState = listState,
            modifier = Modifier.fillMaxSize(),
            actions = {
                MochiBarIconButton(
                    onClick = { openFilterSheet() },
                    navId = "discover.filter",
                    contentKey = activeFilterCount,
                ) {
                    MochiLucideIcon("list-filter", contentDescription = "筛选")
                }
            },
            searchBar = {
                MochiSearchBar(
                    query = state.query,
                    onQueryChange = { vm.onQueryChange(it) },
                    placeholder = "搜索项目、场景或语言",
                    onSearch = {
                        keyboard?.hide()
                        vm.submitSearch(it, recordHistory = true)
                    },
                    onCancel = { vm.clearQuery() },
                )
            },
        ) {
            item(key = "featured_entry") {
                FeaturedChannelEntry(
                    onClick = onOpenFeatured,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                )
            }

            item(key = "categories") {
                MochiChipGroup(
                    wrap = true,
                    contentPadding = PaddingValues(horizontal = 16.dp),
                ) {
                    key("cat_all") {
                        MochiChip(
                            label = "全部",
                            selected = state.selectedCategory == null,
                            onClick = { vm.selectCategory(null) },
                        )
                    }
                    state.categories.forEach { category ->
                        key("cat_${category.slug}") {
                            MochiChip(
                                label = category.nameZh,
                                selected = state.selectedCategory == category.slug,
                                showCheck = true,
                                onClick = { vm.selectCategory(category.slug) },
                            )
                        }
                    }
                }
            }

            if (!state.filters.isDefault) {
                item(key = "active_filters") {
                    MochiChipGroup(
                        wrap = true,
                        contentPadding = PaddingValues(horizontal = 16.dp),
                    ) {
                        state.filters.language?.let { language ->
                            key("flt_lang") {
                                MochiRemovableChip(
                                    label = "语言 $language",
                                    onRemove = { vm.applyFilters(state.filters.copy(language = null)) },
                                )
                            }
                        }
                        state.filters.minStars?.let { minStars ->
                            key("flt_stars") {
                                MochiRemovableChip(
                                    label = "≥${if (minStars >= 10000) "${minStars / 10000}万" else minStars} Star",
                                    onRemove = { vm.applyFilters(state.filters.copy(minStars = null)) },
                                )
                            }
                        }
                        state.filters.createdDays?.let { days ->
                            key("flt_days") {
                                MochiRemovableChip(
                                    label = if (days >= 365) "近1年" else "近${days}天",
                                    onRemove = { vm.applyFilters(state.filters.copy(createdDays = null)) },
                                )
                            }
                        }
                        if (state.filters.sort != "relevance") {
                            key("flt_sort") {
                                MochiRemovableChip(
                                    label = sortLabel(state.filters.sort),
                                    onRemove = { vm.applyFilters(state.filters.copy(sort = "relevance")) },
                                )
                            }
                        }
                    }
                }
            }

            if (state.query.trim().isEmpty() && state.searchHistory.isNotEmpty()) {
                item(key = "history") {
                    Column(modifier = Modifier.fillMaxWidth().padding(top = 4.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            SectionTitle(title = "最近搜索", modifier = Modifier.weight(1f))
                            Text(
                                text = "清除",
                                modifier = Modifier
                                    .clickable { vm.clearHistory() }
                                    .padding(6.dp),
                                style = MochiTheme.textStyles.footnote.copy(fontWeight = FontWeight.Medium),
                                color = colors.primary,
                            )
                        }
                        MochiChipGroup(
                            wrap = true,
                            contentPadding = PaddingValues(horizontal = 16.dp),
                        ) {
                            state.searchHistory.forEach { query ->
                                key("hist_$query") {
                                    MochiChip(
                                        label = query,
                                        selected = false,
                                        leadingIcon = { MochiLucideIcon("clock", size = 13.dp) },
                                        onClick = {
                                            keyboard?.hide()
                                            vm.submitSearch(query, recordHistory = true)
                                        },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            if (state.query.trim().isEmpty()) {
                item(key = "list_channel") {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        MochiSegmentedControl(
                            selectedIndex = if (state.channel == FeedChannel.NEW) 1 else 0,
                            onSelect = { index ->
                                vm.selectListChannel(if (index == 0) FeedChannel.HOT else FeedChannel.NEW)
                            },
                            items = persistentListOf("热门", "新兴"),
                        )
                    }
                }
            } else if (state.searchResultFor.isNotBlank() && !state.loading) {
                item(key = "search_caption") {
                    Text(
                        text = "「${state.searchResultFor}」的搜索结果",
                        modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
                        style = MochiTheme.textStyles.footnote,
                        color = colors.onSurfaceVariant,
                    )
                }
            }

            when {
                state.loading && state.items.isEmpty() -> {
                    items(count = 4, key = { "discover_skeleton_$it" }) { DiscoverRowSkeleton() }
                }
                state.error.isNotEmpty() && state.items.isEmpty() -> {
                    item(key = "discover_error") {
                        ErrorState(
                            message = state.error,
                            onRetry = { vm.retry() },
                            title = if (state.errorOffline) "网络不可用" else "加载失败",
                        )
                    }
                }
                state.items.isEmpty() && !state.loading -> {
                    item(key = "discover_empty") {
                        Column(modifier = Modifier.fillMaxWidth()) {
                            EmptyStateView(
                                title = if (state.query.isNotBlank()) "没有找到相关项目" else "暂无内容",
                                message = if (state.query.isNotBlank()) "换个关键词，或放宽筛选条件试试" else "稍后再来看看，或调整分类与筛选条件",
                                iconName = "search",
                                actionLabel = if (activeFilterCount > 0) "清除筛选" else "重试",
                                onAction = {
                                    if (activeFilterCount > 0) vm.clearAllConditions() else vm.retry()
                                },
                            )
                            Spacer(Modifier.height(bottomPadding))
                        }
                    }
                }
                else -> {
                    items(items = state.items, key = { it.repoId }) { card ->
                        RepoRow(
                            card = card,
                            onClick = {
                                keyboard?.hide()
                                val source = if (state.query.isNotBlank()) "search" else "discover"
                                onOpenDetail(card, source)
                            },
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 5.dp),
                        )
                    }
                    item(key = "discover_footer") {
                        MochiLoadMore(
                            state = loadMoreState,
                            onLoadMore = { vm.loadMore() },
                            retryText = "重试",
                            loadingText = "加载中…",
                            endText = "没有更多了",
                            modifier = Modifier.padding(top = 4.dp, bottom = bottomPadding + 12.dp),
                        )
                    }
                }
            }

            if (state.loading || (state.items.isEmpty() && state.error.isEmpty())) {
                item(key = "discover_bottom_space") {
                    Spacer(Modifier.height(bottomPadding + 12.dp))
                }
            }
        }

        MochiSheet(
            state = sheet,
            hideNavigationBar = false,
            onDismiss = { showFilterSheet = false },
        ) {
            MochiSheetHeader(title = "筛选")
            if (showFilterSheet) {
                key(filterSheetToken) {
                    DiscoverFilterSheetContent(
                        initial = state.filters,
                        onApply = { filters ->
                            vm.applyFilters(filters)
                            showFilterSheet = false
                            sheet.hide()
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun FeaturedChannelEntry(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = MochiTheme.colorScheme
    MochiSurface(
        modifier = modifier.fillMaxWidth(),
        shape = MochiRoundedRectangle(20.dp),
        color = colors.surfaceContainerLow,
        onClick = onClick,
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            MochiLucideIcon("sparkles", size = 22.dp, tint = colors.primary)
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "精选月刊",
                    style = MochiTheme.textStyles.body.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.onSurface,
                )
                Text(
                    text = "来自 HelloGitHub 的精选开源项目 · 月刊 / 每周热点 / 项目讲解",
                    style = MochiTheme.textStyles.footnote,
                    color = colors.onSurfaceVariant,
                    maxLines = 2,
                )
            }
            Text(
                text = "进入",
                style = MochiTheme.textStyles.footnote.copy(fontWeight = FontWeight.Medium),
                color = colors.primary,
            )
        }
    }
}

@Composable
private fun DiscoverRowSkeleton() {
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        SkeletonBox(
            modifier = Modifier.width(96.dp).height(72.dp),
            shape = MochiRoundedRectangle(14.dp),
        )
        Column(modifier = Modifier.weight(1f)) {
            SkeletonBox(modifier = Modifier.fillMaxWidth(0.75f).height(16.dp))
            Spacer(Modifier.height(8.dp))
            SkeletonBox(modifier = Modifier.fillMaxWidth(0.5f).height(12.dp))
            Spacer(Modifier.height(10.dp))
            SkeletonBox(modifier = Modifier.fillMaxWidth(0.6f).height(12.dp))
        }
    }
}

private fun sortLabel(sort: String): String = when (sort) {
    "stars" -> "按 Star 排序"
    "updated" -> "最近更新"
    else -> "相关度排序"
}

@Composable
private fun DiscoverFilterSheetContent(
    initial: DiscoverFilters,
    onApply: (DiscoverFilters) -> Unit,
) {
    var language by remember { mutableStateOf(initial.language) }
    var minStars by remember { mutableStateOf(initial.minStars) }
    var createdDays by remember { mutableStateOf(initial.createdDays) }
    var sort by remember { mutableStateOf(initial.sort) }
    val colors = MochiTheme.colorScheme
    val languages = listOf(
        null to "不限",
        "Kotlin" to "Kotlin",
        "Java" to "Java",
        "Python" to "Python",
        "TypeScript" to "TypeScript",
        "JavaScript" to "JavaScript",
        "Go" to "Go",
        "Rust" to "Rust",
        "Swift" to "Swift",
        "Dart" to "Dart",
        "C++" to "C++",
    )
    val starOptions = listOf(
        null to "不限",
        100 to "≥100",
        1000 to "≥1k",
        5000 to "≥5k",
        10000 to "≥1万",
    )
    val dayOptions = listOf(
        null to "不限",
        30 to "近30天",
        90 to "近90天",
        365 to "近1年",
    )
    val sortOptions = listOf(
        "relevance" to "相关度",
        "stars" to "Star 最多",
        "updated" to "最近更新",
    )

    MochiSheetContent {
        Column(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            FilterGroup(title = "编程语言") {
                MochiChipGroup(wrap = true, contentPadding = PaddingValues(0.dp)) {
                    languages.forEach { (value, label) ->
                        key("lang_${label}") {
                            MochiChip(
                                label = label,
                                selected = language == value,
                                showCheck = language == value,
                                onClick = { language = value },
                            )
                        }
                    }
                }
            }
            FilterGroup(title = "最低 Star") {
                MochiChipGroup(wrap = true, contentPadding = PaddingValues(0.dp)) {
                    starOptions.forEach { (value, label) ->
                        key("stars_${label}") {
                            MochiChip(
                                label = label,
                                selected = minStars == value,
                                showCheck = minStars == value,
                                onClick = { minStars = value },
                            )
                        }
                    }
                }
            }
            FilterGroup(title = "创建时间") {
                MochiChipGroup(wrap = true, contentPadding = PaddingValues(0.dp)) {
                    dayOptions.forEach { (value, label) ->
                        key("days_${label}") {
                            MochiChip(
                                label = label,
                                selected = createdDays == value,
                                showCheck = createdDays == value,
                                onClick = { createdDays = value },
                            )
                        }
                    }
                }
            }
            FilterGroup(title = "排序") {
                MochiChipGroup(wrap = true, contentPadding = PaddingValues(0.dp)) {
                    sortOptions.forEach { (value, label) ->
                        key("sort_${value}") {
                            MochiChip(
                                label = label,
                                selected = sort == value,
                                showCheck = sort == value,
                                onClick = { sort = value },
                            )
                        }
                    }
                }
            }
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                MochiButton(
                    onClick = { onApply(DiscoverFilters()) },
                    modifier = Modifier.weight(1f),
                    style = MochiButtonStyle.Tonal,
                ) {
                    Text("重置")
                }
                MochiButton(
                    onClick = { onApply(DiscoverFilters(language, minStars, createdDays, sort)) },
                    modifier = Modifier.weight(1f),
                ) {
                    Text("应用筛选")
                }
            }
            Text(
                text = "当前条件可组合使用；清除后将恢复默认排序。",
                modifier = Modifier.padding(bottom = 8.dp),
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun FilterGroup(title: String, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            text = title,
            style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
            color = MochiTheme.colorScheme.onSurface,
        )
        content()
    }
}
