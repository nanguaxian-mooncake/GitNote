package com.gitnote.app.feature.feed

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.staggeredgrid.LazyVerticalStaggeredGrid
import androidx.compose.foundation.lazy.staggeredgrid.StaggeredGridCells
import androidx.compose.foundation.lazy.staggeredgrid.StaggeredGridItemSpan
import androidx.compose.foundation.lazy.staggeredgrid.itemsIndexed
import androidx.compose.foundation.lazy.staggeredgrid.rememberLazyStaggeredGridState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.gitnote.app.core.designsystem.EmptyStateView
import com.gitnote.app.core.designsystem.ErrorState
import com.gitnote.app.core.designsystem.LocalToastState
import com.gitnote.app.core.designsystem.OfflineCacheBadge
import com.gitnote.app.core.designsystem.RepoCard
import com.gitnote.app.core.designsystem.RepoCardSkeleton
import com.gitnote.app.core.designsystem.RepoRow
import com.gitnote.app.core.designsystem.appViewModel
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.core.model.FeedChannel
import kotlinx.collections.immutable.persistentListOf
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import ui.feice.mochi.basic.MochiRefreshIndicator
import ui.feice.mochi.basic.MochiSegmentedControl
import ui.feice.mochi.basic.Text
import ui.feice.mochi.basic.mochiRefreshHold
import ui.feice.mochi.basic.rememberMochiRefreshState
import ui.feice.mochi.effect.glass.MochiGlassSurface
import ui.feice.mochi.effect.overscroll.rememberMochiOverscrollEffect
import ui.feice.mochi.icons.MochiLucideIcon
import ui.feice.mochi.list.MochiLoadMore
import ui.feice.mochi.list.MochiLoadMoreState
import ui.feice.mochi.navigation.MochiTabReselectHandler
import ui.feice.mochi.navigation.MochiTabScaffoldDefaults
import ui.feice.mochi.theme.MochiTheme

@Composable
private fun HomeSectionHeader(title: String, subtitle: String) {
    val colors = MochiTheme.colorScheme
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 4.dp, end = 4.dp, top = 6.dp, bottom = 2.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Box(
                modifier = Modifier
                    .width(3.dp)
                    .height(16.dp)
                    .clip(CircleShape)
                    .background(colors.primary),
            )
            Text(
                text = title,
                style = MochiTheme.textStyles.titleMedium.copy(fontWeight = FontWeight.Bold),
                color = colors.onSurface,
            )
        }
        if (subtitle.isNotBlank()) {
            Spacer(Modifier.height(2.dp))
            Text(
                text = subtitle,
                style = MochiTheme.textStyles.footnote,
                color = colors.onSurfaceVariant,
                modifier = Modifier.padding(start = 9.dp),
            )
        }
    }
}

@Composable
private fun CompactHideButton(onHide: () -> Unit) {
    Box(
        modifier = Modifier
            .size(30.dp)
            .clip(CircleShape)
            .background(MochiTheme.colorScheme.surfaceContainerHigh)
            .clickable(onClick = onHide),
        contentAlignment = Alignment.Center,
    ) {
        MochiLucideIcon("eye-off", size = 15.dp, tint = MochiTheme.colorScheme.onSurfaceVariant, contentDescription = "不感兴趣")
    }
}

@Composable
fun FeedScreen(
    onOpenDetail: (CardDto, String) -> Unit,
) {
    val vm = appViewModel<FeedViewModel> { FeedViewModel(it.repository, it.settingsStore) }
    val state by vm.state.collectAsStateWithLifecycle()
    val toast = LocalToastState.current
    val colors = MochiTheme.colorScheme
    val topInset = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    val bottomPadding = MochiTabScaffoldDefaults.contentBottomPadding()
    val gridState = rememberLazyStaggeredGridState()
    val overscroll = rememberMochiOverscrollEffect()
    val scope = rememberCoroutineScope()
    val hasContent = state.modules.isNotEmpty() || state.collections.isNotEmpty() || state.items.isNotEmpty()

    val refreshState = rememberMochiRefreshState(
        overscroll = overscroll,
        listState = null,
        onRefresh = { vm.refreshNow() },
    )

    LaunchedEffect(Unit) {
        vm.syncWithSettings()
        vm.messages.collect { message -> toast.show(message) }
    }

    MochiTabReselectHandler {
        scope.launch { gridState.animateScrollToItem(0) }
    }

    val nearEnd by remember {
        derivedStateOf {
            val info = gridState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()?.index ?: -1
            info.totalItemsCount > 0 && last >= info.totalItemsCount - 4
        }
    }
    LaunchedEffect(nearEnd, state.hasMore, state.loadingMore, state.loadingInitial, state.refreshing, hasContent) {
        if (nearEnd && state.hasMore && !state.loadingMore && !state.loadingInitial && !state.refreshing && hasContent) {
            vm.loadMore()
        }
    }

    LaunchedEffect(gridState) {
        snapshotFlow {
            gridState.layoutInfo.visibleItemsInfo
                .filter { (it.key as? String)?.startsWith("card_") == true }
                .map { it.index to (it.key as String) }
        }
            .distinctUntilChanged()
            .collectLatest { entries ->
                if (entries.isNotEmpty()) {
                    delay(900)
                    vm.reportVisibleKeys(entries)
                }
            }
    }

    val loadMoreState: MochiLoadMoreState = when {
        state.loadingInitial -> MochiLoadMoreState.Loading
        state.refreshing -> MochiLoadMoreState.Loading
        state.loadingMore -> MochiLoadMoreState.Loading
        state.loadMoreFailed -> MochiLoadMoreState.Failed(state.loadMoreError.ifBlank { "加载失败" })
        !state.hasMore && hasContent -> MochiLoadMoreState.End
        else -> MochiLoadMoreState.Idle
    }

    Box(modifier = Modifier.fillMaxSize()) {
        when {
            state.loadingInitial && !hasContent -> {
                FeedSkeleton(topPadding = topInset + 72.dp)
            }
            state.error.isNotEmpty() && !hasContent -> {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(top = topInset + 64.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    ErrorState(
                        message = state.error,
                        onRetry = vm::retry,
                        title = if (state.errorOffline) "网络不可用" else "加载失败",
                    )
                }
            }
            !hasContent && !state.loadingInitial -> {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(top = topInset + 64.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    EmptyStateView(
                        title = "暂时没有推荐内容",
                        message = "下拉刷新试试，或到发现页探索更多项目",
                        iconName = "compass",
                        actionLabel = "重新加载",
                        onAction = vm::retry,
                    )
                }
            }
            else -> {
                LazyVerticalStaggeredGrid(
                    columns = StaggeredGridCells.Fixed(2),
                    state = gridState,
                    overscrollEffect = overscroll,
                    modifier = Modifier
                        .fillMaxSize()
                        .mochiRefreshHold(refreshState),
                    contentPadding = PaddingValues(
                        start = 10.dp,
                        end = 10.dp,
                        top = topInset + 72.dp,
                        bottom = bottomPadding + 12.dp,
                    ),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalItemSpacing = 8.dp,
                ) {
                    if (state.homeMode) {
                        state.modules.forEach { module ->
                            item(key = "header:module:${module.id}", span = StaggeredGridItemSpan.FullLine) {
                                HomeSectionHeader(module.title, module.subtitle)
                            }
                            if (module.layout == "compact") {
                                module.items.forEach { card ->
                                    item(key = "card_${card.repoId}", span = StaggeredGridItemSpan.FullLine) {
                                        RepoRow(
                                            card = card,
                                            onClick = { onOpenDetail(card, "feed") },
                                            trailing = {
                                                CompactHideButton(onHide = {
                                                    vm.hideCard(card)
                                                    toast.show("已隐藏「${card.titleZh.take(12)}」")
                                                })
                                            },
                                        )
                                    }
                                }
                            } else if (module.layout == "featured") {
                                module.items.forEachIndexed { index, card ->
                                    if (index < 2) {
                                        item(key = "card_${card.repoId}", span = StaggeredGridItemSpan.FullLine) {
                                            RepoCard(
                                                card = card,
                                                onClick = { onOpenDetail(card, "feed") },
                                                onHide = {
                                                    vm.hideCard(card)
                                                    toast.show("已隐藏「${card.titleZh.take(12)}」")
                                                },
                                            )
                                        }
                                    } else {
                                        item(key = "card_${card.repoId}") {
                                            RepoCard(
                                                card = card,
                                                onClick = { onOpenDetail(card, "feed") },
                                                onHide = {
                                                    vm.hideCard(card)
                                                    toast.show("已隐藏「${card.titleZh.take(12)}」")
                                                },
                                            )
                                        }
                                    }
                                }
                            } else {
                                module.items.forEach { card ->
                                    item(key = "card_${card.repoId}") {
                                        RepoCard(
                                            card = card,
                                            onClick = { onOpenDetail(card, "feed") },
                                            onHide = {
                                                vm.hideCard(card)
                                                toast.show("已隐藏「${card.titleZh.take(12)}」")
                                            },
                                        )
                                    }
                                }
                            }
                        }
                        state.collections.forEach { collection ->
                            item(key = "header:collection:${collection.slug}", span = StaggeredGridItemSpan.FullLine) {
                                HomeSectionHeader(collection.title, collection.description)
                            }
                            item(key = "collection_row_${collection.slug}", span = StaggeredGridItemSpan.FullLine) {
                                LazyRow(
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    contentPadding = PaddingValues(bottom = 2.dp),
                                ) {
                                    items(collection.items, key = { it.repoId }) { card ->
                                        Box(modifier = Modifier.width(200.dp)) {
                                            RepoCard(
                                                card = card,
                                                onClick = { onOpenDetail(card, "feed") },
                                                onHide = {
                                                    vm.hideCard(card)
                                                    toast.show("已隐藏「${card.titleZh.take(12)}」")
                                                },
                                            )
                                        }
                                    }
                                }
                            }
                        }
                        if (state.items.isNotEmpty()) {
                            item(key = "header:more", span = StaggeredGridItemSpan.FullLine) {
                                HomeSectionHeader("继续发现", "根据你的浏览与收藏反馈持续更新")
                            }
                        }
                    }
                    itemsIndexed(
                        items = state.items,
                        key = { _, card -> "card_${card.repoId}" },
                    ) { _, card ->
                        RepoCard(
                            card = card,
                            onClick = { onOpenDetail(card, "feed") },
                            onHide = {
                                vm.hideCard(card)
                                toast.show("已隐藏「${card.titleZh.take(12)}」")
                            },
                        )
                    }
                    item(key = "feed_footer", span = StaggeredGridItemSpan.FullLine) {
                        MochiLoadMore(
                            state = loadMoreState,
                            onLoadMore = vm::loadMore,
                            retryText = "重试",
                            loadingText = "加载中…",
                            endText = "没有更多了",
                            modifier = Modifier.padding(vertical = 6.dp),
                        )
                    }
                }
            }
        }

        MochiRefreshIndicator(
            state = refreshState,
            modifier = Modifier
                .align(Alignment.TopCenter)
                .padding(top = topInset),
        )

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
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "GitNote",
                    style = MochiTheme.textStyles.navTitle,
                    color = colors.onSurface,
                )
                Spacer(Modifier.weight(1f))
                MochiSegmentedControl(
                    selectedIndex = state.channel.ordinal,
                    onSelect = { index -> vm.selectChannel(FeedChannel.values()[index]) },
                    items = persistentListOf("推荐", "热门", "新兴"),
                )
            }
        }

        if (state.fromCache && hasContent) {
            OfflineCacheBadge(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .padding(top = topInset + 64.dp),
            )
        }
    }
}

@Composable
private fun FeedSkeleton(topPadding: androidx.compose.ui.unit.Dp) {
    val aspects = remember {
        listOf(
            floatArrayOf(1.26f, 1.4f),
            floatArrayOf(1.5f, 1.26f),
            floatArrayOf(1.4f, 1.5f),
            floatArrayOf(1.26f, 1.4f),
        )
    }
    Column(
        modifier = Modifier
            .fillMaxSize()
            .clipToBounds()
            .padding(start = 10.dp, end = 10.dp, top = topPadding),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        aspects.forEach { pair ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                RepoCardSkeleton(aspect = pair[0], modifier = Modifier.weight(1f))
                RepoCardSkeleton(aspect = pair[1], modifier = Modifier.weight(1f))
            }
        }
    }
}
