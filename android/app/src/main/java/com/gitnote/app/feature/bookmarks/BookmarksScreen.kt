package com.gitnote.app.feature.bookmarks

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
import androidx.compose.foundation.lazy.staggeredgrid.LazyVerticalStaggeredGrid
import androidx.compose.foundation.lazy.staggeredgrid.StaggeredGridCells
import androidx.compose.foundation.lazy.staggeredgrid.StaggeredGridItemSpan
import androidx.compose.foundation.lazy.staggeredgrid.itemsIndexed
import androidx.compose.foundation.lazy.staggeredgrid.rememberLazyStaggeredGridState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.gitnote.app.core.designsystem.EmptyStateView
import com.gitnote.app.core.designsystem.ErrorState
import com.gitnote.app.core.designsystem.LocalToastState
import com.gitnote.app.core.designsystem.OfflineCacheBadge
import com.gitnote.app.core.designsystem.RepoCard
import com.gitnote.app.core.designsystem.RepoCardSkeleton
import com.gitnote.app.core.designsystem.SkeletonBox
import com.gitnote.app.core.designsystem.TagPill
import com.gitnote.app.core.designsystem.appViewModel
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.core.model.CollectionDto
import com.gitnote.app.core.network.ApiResult
import kotlinx.collections.immutable.persistentListOf
import kotlinx.coroutines.launch
import ui.feice.mochi.basic.MochiBarIconButton
import ui.feice.mochi.basic.MochiButton
import ui.feice.mochi.basic.MochiButtonStyle
import ui.feice.mochi.basic.MochiChip
import ui.feice.mochi.basic.MochiChipGroup
import ui.feice.mochi.basic.MochiDialog
import ui.feice.mochi.basic.MochiDialogAction
import ui.feice.mochi.basic.MochiDialogActionRole
import ui.feice.mochi.basic.MochiRefreshIndicator
import ui.feice.mochi.basic.MochiSheet
import ui.feice.mochi.basic.MochiSheetContent
import ui.feice.mochi.basic.MochiSheetHeader
import ui.feice.mochi.basic.MochiTextField
import ui.feice.mochi.basic.Text
import ui.feice.mochi.basic.mochiRefreshHold
import ui.feice.mochi.basic.mochiSheetBackdrop
import ui.feice.mochi.basic.rememberMochiRefreshState
import ui.feice.mochi.basic.rememberMochiSheetState
import ui.feice.mochi.effect.glass.MochiGlassSurface
import ui.feice.mochi.effect.overscroll.rememberMochiOverscrollEffect
import ui.feice.mochi.icons.MochiLucideIcon
import ui.feice.mochi.list.MochiLoadMore
import ui.feice.mochi.list.MochiLoadMoreState
import ui.feice.mochi.navigation.MochiTabScaffoldDefaults
import ui.feice.mochi.shape.MochiRoundedRectangle
import ui.feice.mochi.theme.MochiTheme

@Composable
fun BookmarksScreen(
    isActive: Boolean,
    onOpenDetail: (CardDto, String) -> Unit,
    onGoDiscover: () -> Unit,
) {
    val vm = appViewModel<BookmarksViewModel> { BookmarksViewModel(it.repository) }
    val state by vm.state.collectAsStateWithLifecycle()
    val toast = LocalToastState.current
    val colors = MochiTheme.colorScheme
    val topInset = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    val bottomPadding = MochiTabScaffoldDefaults.contentBottomPadding()
    val gridState = rememberLazyStaggeredGridState()
    val overscroll = rememberMochiOverscrollEffect()
    val sheet = rememberMochiSheetState()
    val scope = rememberCoroutineScope()

    val refreshState = rememberMochiRefreshState(
        overscroll = overscroll,
        listState = null,
        onRefresh = { vm.refreshNow() },
    )

    var showManageSheet by remember { mutableStateOf(false) }
    var showCreateDialog by remember { mutableStateOf(false) }
    var renameTarget by remember { mutableStateOf<CollectionDto?>(null) }
    var deleteTarget by remember { mutableStateOf<CollectionDto?>(null) }
    var removeTarget by remember { mutableStateOf<CardDto?>(null) }
    var nameInput by remember { mutableStateOf("") }
    var dialogBusy by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        vm.messages.collect { message -> toast.show(message) }
    }
    LaunchedEffect(isActive) {
        if (isActive) vm.refresh()
    }

    val nearEnd by remember {
        derivedStateOf {
            val info = gridState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()?.index ?: -1
            info.totalItemsCount > 0 && last >= info.totalItemsCount - 4
        }
    }
    LaunchedEffect(nearEnd, state.hasMore, state.loading, state.refreshing, state.loadingMore, state.items.size) {
        if (nearEnd && state.hasMore && !state.loading && !state.refreshing && !state.loadingMore && state.items.isNotEmpty()) {
            vm.loadMore()
        }
    }

    val loadMoreState: MochiLoadMoreState = when {
        state.loading || state.refreshing -> MochiLoadMoreState.Loading
        state.loadingMore -> MochiLoadMoreState.Loading
        state.loadMoreFailed -> MochiLoadMoreState.Failed(state.loadMoreError.ifBlank { "加载失败" })
        !state.hasMore && state.items.isNotEmpty() -> MochiLoadMoreState.End
        else -> MochiLoadMoreState.Idle
    }

    fun openManageSheet() {
        showManageSheet = true
        scope.launch { sheet.show() }
    }

    fun openCreateDialog() {
        nameInput = ""
        showCreateDialog = true
    }

    Box(modifier = Modifier.fillMaxSize().mochiSheetBackdrop(sheet)) {
        Box(modifier = Modifier.fillMaxSize()) {
            when {
                state.loading && state.items.isEmpty() -> {
                    BookmarksSkeleton(topPadding = topInset + 68.dp)
                }
                state.error.isNotEmpty() && state.items.isEmpty() -> {
                    Box(
                        modifier = Modifier.fillMaxSize().padding(top = topInset + 64.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        ErrorState(
                            message = state.error,
                            onRetry = { vm.retry() },
                            title = if (state.errorOffline) "网络不可用" else "加载失败",
                        )
                    }
                }
                state.items.isEmpty() && !state.loading -> {
                    Box(
                        modifier = Modifier.fillMaxSize().padding(top = topInset + 64.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        val selectedCollection = state.collections.firstOrNull { it.id == state.selectedCollectionId }
                        EmptyStateView(
                            title = if (selectedCollection == null) "还没有收藏" else "「${selectedCollection.name}」还是空的",
                            message = "在项目详情页点击收藏按钮，就能在这里随时查看，离线也能打开已缓存的内容。",
                            iconName = "bookmark",
                            actionLabel = "去发现页逛逛",
                            onAction = onGoDiscover,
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
                        item(key = "bookmark_collections", span = StaggeredGridItemSpan.FullLine) {
                            MochiChipGroup(
                                wrap = true,
                                contentPadding = PaddingValues(vertical = 2.dp),
                            ) {
                                key("bookmark_all") {
                                    MochiChip(
                                        label = "全部",
                                        selected = state.selectedCollectionId == null,
                                        showCheck = true,
                                        onClick = { vm.selectCollection(null) },
                                    )
                                }
                                state.collections.forEach { collection ->
                                    key("bookmark_col_${collection.id}") {
                                        MochiChip(
                                            label = collection.name,
                                            selected = state.selectedCollectionId == collection.id,
                                            showCheck = true,
                                            onClick = { vm.selectCollection(collection.id) },
                                        )
                                    }
                                }
                            }
                        }
                        itemsIndexed(
                            items = state.items,
                            key = { _, card -> card.repoId },
                        ) { _, card ->
                            RepoCard(
                                card = card,
                                onClick = { onOpenDetail(card, "bookmarks") },
                                onRemoveBookmark = { removeTarget = card },
                            )
                        }
                        item(key = "bookmark_footer", span = StaggeredGridItemSpan.FullLine) {
                            MochiLoadMore(
                                state = loadMoreState,
                                onLoadMore = { vm.loadMore() },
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
                modifier = Modifier.align(Alignment.TopCenter).padding(top = topInset),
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
                    modifier = Modifier.fillMaxSize().padding(horizontal = 16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "收藏",
                        style = MochiTheme.textStyles.navTitle,
                        color = colors.onSurface,
                    )
                    Spacer(Modifier.weight(1f))
                    MochiBarIconButton(
                        onClick = { openManageSheet() },
                        navId = "bookmarks.manage",
                        contentKey = state.collections.size,
                    ) {
                        MochiLucideIcon("folder-pen", contentDescription = "管理收藏夹")
                    }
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

        MochiSheet(
            state = sheet,
            hideNavigationBar = false,
            onDismiss = { showManageSheet = false },
        ) {
            MochiSheetHeader(title = "管理收藏夹")
            if (showManageSheet) {
                MochiSheetContent {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        if (state.collections.isEmpty()) {
                            Text(
                                text = "还没有收藏夹，点击下方按钮创建一个。",
                                style = MochiTheme.textStyles.footnote,
                                color = colors.onSurfaceVariant,
                            )
                        }
                        state.collections.forEach { collection ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(MochiRoundedRectangle(16.dp))
                                    .background(colors.surfaceContainerLow)
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        Text(
                                            text = collection.name,
                                            style = MochiTheme.textStyles.body.copy(fontWeight = FontWeight.Medium),
                                            color = colors.onSurface,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        if (collection.isDefault) {
                                            TagPill(text = "默认")
                                        }
                                    }
                                    Text(
                                        text = "${collection.repoCount} 个项目",
                                        style = MochiTheme.textStyles.labelSmall,
                                        color = colors.onSurfaceVariant,
                                    )
                                }
                                Box(
                                    modifier = Modifier
                                        .size(34.dp)
                                        .clip(MochiRoundedRectangle(12.dp))
                                        .background(colors.surfaceContainerHigh)
                                        .clickable {
                                            renameTarget = collection
                                            nameInput = collection.name
                                            showCreateDialog = false
                                        },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    MochiLucideIcon("pencil", size = 16.dp, tint = colors.onSurface, contentDescription = "重命名")
                                }
                                if (!collection.isDefault) {
                                    Box(
                                        modifier = Modifier
                                            .size(34.dp)
                                            .clip(MochiRoundedRectangle(12.dp))
                                            .background(colors.surfaceContainerHigh)
                                            .clickable { deleteTarget = collection },
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        MochiLucideIcon("trash", size = 16.dp, tint = colors.error, contentDescription = "删除收藏夹")
                                    }
                                }
                            }
                        }
                        MochiButton(
                            onClick = { openCreateDialog() },
                            modifier = Modifier.fillMaxWidth(),
                            style = MochiButtonStyle.Tonal,
                        ) {
                            MochiLucideIcon("plus", size = 16.dp)
                            Spacer(Modifier.size(6.dp))
                            Text("新建收藏夹")
                        }
                        Text(
                            text = "默认收藏夹不可删除；重命名和删除会立即同步到服务端。",
                            style = MochiTheme.textStyles.labelSmall,
                            color = colors.onSurfaceVariant,
                            modifier = Modifier.padding(bottom = 6.dp),
                        )
                    }
                }
            }
        }
    }

    if (showCreateDialog) {
        MochiDialog(
            visible = true,
            onDismissRequest = { if (!dialogBusy) showCreateDialog = false },
            title = "新建收藏夹",
            message = "名称长度 1~30 个字符",
            actions = persistentListOf(
                MochiDialogAction(
                    label = "取消",
                    role = MochiDialogActionRole.Cancel,
                    onClick = { showCreateDialog = false },
                ),
                MochiDialogAction(
                    label = "创建",
                    role = MochiDialogActionRole.Primary,
                    enabled = nameInput.trim().isNotEmpty() && !dialogBusy,
                    onClick = {
                        val name = nameInput.trim()
                        if (!dialogBusy && name.isNotEmpty()) {
                            dialogBusy = true
                            showCreateDialog = false
                            scope.launch {
                                when (val result = vm.createCollection(name)) {
                                    is ApiResult.Success -> toast.show("已创建「${result.value.name}」")
                                    is ApiResult.Failure -> toast.show(result.message)
                                }
                                dialogBusy = false
                            }
                        }
                    },
                ),
            ),
        ) {
            MochiTextField(
                value = nameInput,
                onValueChange = { nameInput = it },
                placeholder = "收藏夹名称",
                singleLine = true,
                maxLength = 30,
            )
        }
    }

    renameTarget?.let { target ->
        MochiDialog(
            visible = true,
            onDismissRequest = { if (!dialogBusy) renameTarget = null },
            title = "重命名收藏夹",
            message = "名称长度 1~30 个字符",
            actions = persistentListOf(
                MochiDialogAction(
                    label = "取消",
                    role = MochiDialogActionRole.Cancel,
                    onClick = { renameTarget = null },
                ),
                MochiDialogAction(
                    label = "保存",
                    role = MochiDialogActionRole.Primary,
                    enabled = nameInput.trim().isNotEmpty() && !dialogBusy,
                    onClick = {
                        val name = nameInput.trim()
                        if (!dialogBusy && name.isNotEmpty()) {
                            dialogBusy = true
                            renameTarget = null
                            scope.launch {
                                when (val result = vm.renameCollection(target.id, name)) {
                                    is ApiResult.Success -> toast.show("已重命名为「${result.value.name}」")
                                    is ApiResult.Failure -> toast.show(result.message)
                                }
                                dialogBusy = false
                            }
                        }
                    },
                ),
            ),
        ) {
            MochiTextField(
                value = nameInput,
                onValueChange = { nameInput = it },
                placeholder = "收藏夹名称",
                singleLine = true,
                maxLength = 30,
            )
        }
    }

    deleteTarget?.let { target ->
        MochiDialog(
            visible = true,
            onDismissRequest = { deleteTarget = null },
            title = "删除收藏夹？",
            message = "「${target.name}」将从列表中移除，其中的项目仍会保留在其他收藏夹中。",
            actions = persistentListOf(
                MochiDialogAction(
                    label = "取消",
                    role = MochiDialogActionRole.Cancel,
                    onClick = { deleteTarget = null },
                ),
                MochiDialogAction(
                    label = "删除",
                    role = MochiDialogActionRole.Destructive,
                    onClick = {
                        deleteTarget = null
                        scope.launch {
                            when (val result = vm.deleteCollection(target.id)) {
                                is ApiResult.Success -> toast.show("已删除收藏夹「${target.name}」")
                                is ApiResult.Failure -> toast.show(result.message)
                            }
                        }
                    },
                ),
            ),
        )
    }

    removeTarget?.let { card ->
        MochiDialog(
            visible = true,
            onDismissRequest = { removeTarget = null },
            title = "取消收藏？",
            message = "「${card.titleZh}」将移出所有收藏夹。",
            actions = persistentListOf(
                MochiDialogAction(
                    label = "保留",
                    role = MochiDialogActionRole.Cancel,
                    onClick = { removeTarget = null },
                ),
                MochiDialogAction(
                    label = "取消收藏",
                    role = MochiDialogActionRole.Destructive,
                    onClick = {
                        removeTarget = null
                        scope.launch {
                            when (val result = vm.removeBookmark(card.repoId)) {
                                is ApiResult.Success -> toast.show("已取消收藏")
                                is ApiResult.Failure -> toast.show(result.message)
                            }
                        }
                    },
                ),
            ),
        )
    }
}

@Composable
private fun BookmarksSkeleton(topPadding: androidx.compose.ui.unit.Dp) {
    val rows = listOf(
        floatArrayOf(1.26f, 1.4f),
        floatArrayOf(1.5f, 1.26f),
        floatArrayOf(1.4f, 1.5f),
    )
    Column(
        modifier = Modifier
            .fillMaxSize()
            .clipToBounds()
            .padding(start = 12.dp, end = 12.dp, top = topPadding),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            SkeletonBox(modifier = Modifier.size(width = 64.dp, height = 30.dp), shape = MochiRoundedRectangle(15.dp))
            SkeletonBox(modifier = Modifier.size(width = 88.dp, height = 30.dp), shape = MochiRoundedRectangle(15.dp))
            SkeletonBox(modifier = Modifier.size(width = 76.dp, height = 30.dp), shape = MochiRoundedRectangle(15.dp))
        }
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
