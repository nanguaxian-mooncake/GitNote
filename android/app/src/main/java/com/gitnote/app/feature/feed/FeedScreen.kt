package com.gitnote.app.feature.feed

import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.staggeredgrid.LazyVerticalStaggeredGrid
import androidx.compose.foundation.lazy.staggeredgrid.StaggeredGridCells
import androidx.compose.foundation.lazy.staggeredgrid.StaggeredGridItemSpan
import androidx.compose.foundation.lazy.staggeredgrid.itemsIndexed
import androidx.compose.foundation.lazy.staggeredgrid.rememberLazyStaggeredGridState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.gitnote.app.core.designsystem.EmptyStateView
import com.gitnote.app.core.designsystem.ErrorState
import com.gitnote.app.core.designsystem.LocalToastState
import com.gitnote.app.core.designsystem.OfflineCacheBadge
import com.gitnote.app.core.designsystem.RepoCard
import com.gitnote.app.core.designsystem.RepoCardSkeleton
import com.gitnote.app.core.designsystem.appViewModel
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.core.model.FeedChannel
import kotlinx.collections.immutable.persistentListOf
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import ui.feice.mochi.effect.glass.MochiGlassSurface
import ui.feice.mochi.basic.MochiRefreshIndicator
import ui.feice.mochi.basic.MochiSegmentedControl
import ui.feice.mochi.basic.Text
import ui.feice.mochi.basic.mochiRefreshHold
import ui.feice.mochi.basic.rememberMochiRefreshState
import ui.feice.mochi.effect.overscroll.rememberMochiOverscrollEffect
import ui.feice.mochi.list.MochiLoadMore
import ui.feice.mochi.list.MochiLoadMoreState
import ui.feice.mochi.navigation.MochiTabReselectHandler
import ui.feice.mochi.navigation.MochiTabScaffoldDefaults
import ui.feice.mochi.theme.MochiTheme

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
    LaunchedEffect(nearEnd, state.hasMore, state.loadingMore, state.loadingInitial, state.refreshing, state.items.size) {
        if (nearEnd && state.hasMore && !state.loadingMore && !state.loadingInitial && !state.refreshing && state.items.isNotEmpty()) {
            vm.loadMore()
        }
    }

    LaunchedEffect(gridState) {
        snapshotFlow {
            gridState.layoutInfo.visibleItemsInfo
                .filter { it.key is String && it.key != "feed_footer" }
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
        !state.hasMore && state.items.isNotEmpty() -> MochiLoadMoreState.End
        else -> MochiLoadMoreState.Idle
    }

    Box(modifier = Modifier.fillMaxSize()) {
        when {
            state.loadingInitial && state.items.isEmpty() -> {
                FeedSkeleton(topPadding = topInset + 68.dp)
            }
            state.error.isNotEmpty() && state.items.isEmpty() -> {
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
            state.items.isEmpty() && !state.loadingInitial -> {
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
                        start = 12.dp,
                        end = 12.dp,
                        top = topInset + 72.dp,
                        bottom = bottomPadding + 12.dp,
                    ),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalItemSpacing = 10.dp,
                ) {
                    itemsIndexed(
                        items = state.items,
                        key = { _, card -> card.repoId },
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

        if (state.fromCache && state.items.isNotEmpty()) {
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
    val rows = listOf(
        floatArrayOf(1.26f, 1.4f),
        floatArrayOf(1.5f, 1.26f),
        floatArrayOf(1.4f, 1.5f),
        floatArrayOf(1.26f, 1.4f),
    )
    Column(
        modifier = Modifier
            .fillMaxSize()
            .clipToBounds()
            .padding(start = 12.dp, end = 12.dp, top = topPadding),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        rows.forEach { pair ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                RepoCardSkeleton(aspect = pair[0], modifier = Modifier.weight(1f))
                RepoCardSkeleton(aspect = pair[1], modifier = Modifier.weight(1f))
            }
        }
    }
}
