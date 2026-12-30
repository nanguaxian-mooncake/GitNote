package com.gitnote.app.feature.featured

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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.gitnote.app.core.common.ExternalLinks
import com.gitnote.app.core.common.TextFormat
import com.gitnote.app.core.designsystem.EmptyStateView
import com.gitnote.app.core.designsystem.ErrorState
import com.gitnote.app.core.designsystem.LocalToastState
import com.gitnote.app.core.designsystem.RepoRow
import com.gitnote.app.core.designsystem.SkeletonBox
import com.gitnote.app.core.designsystem.TagPill
import com.gitnote.app.core.designsystem.appViewModel
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.core.model.FeaturedCollectionGroupDto
import com.gitnote.app.core.model.FeaturedCollectionSummaryDto
import com.gitnote.app.core.model.FeaturedEntryDto
import com.gitnote.app.core.model.FeaturedSourceRefDto
import kotlinx.coroutines.launch
import ui.feice.mochi.basic.MochiChip
import ui.feice.mochi.basic.MochiChipGroup
import ui.feice.mochi.basic.MochiSheet
import ui.feice.mochi.basic.MochiSheetHeader
import ui.feice.mochi.basic.Text
import ui.feice.mochi.basic.mochiSheetBackdrop
import ui.feice.mochi.basic.rememberMochiSheetState
import ui.feice.mochi.icons.MochiLucideIcon
import ui.feice.mochi.list.MochiLoadMore
import ui.feice.mochi.list.MochiLoadMoreState
import ui.feice.mochi.navigation.MochiBackButton
import ui.feice.mochi.navigation.MochiLazyCompactTitleScaffold
import ui.feice.mochi.shape.MochiRoundedRectangle
import ui.feice.mochi.theme.MochiTheme

private const val DEFAULT_ATTRIBUTION = "内容来源：HelloGitHub（hellogithub.com）。这里只索引其推荐的 GitHub 仓库并保留原文链接，项目信息以 GitHub 官方数据为准。"

@Composable
fun FeaturedScreen(
    titleForRoute: (String) -> String,
    onOpenDetail: (CardDto) -> Unit,
    modifier: Modifier = Modifier,
) {
    val vm = appViewModel<FeaturedViewModel> { FeaturedViewModel(it.repository) }
    val state by vm.state.collectAsStateWithLifecycle()
    val colors = MochiTheme.colorScheme
    val listState = rememberLazyListState()
    val sheet = rememberMochiSheetState()
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val toast = LocalToastState.current
    var showIssuesSheet by remember { mutableStateOf(false) }
    val bottomInset = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()

    fun openExternal(url: String?) {
        val resolved = ExternalLinks.normalizeUrl(url)
        if (resolved == null) {
            toast.show("链接无效")
            return
        }
        if (!ExternalLinks.openUrl(context, resolved)) toast.show("无法打开链接")
    }

    val nearEnd by remember {
        derivedStateOf {
            val info = listState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()?.index ?: -1
            info.totalItemsCount > 0 && last >= info.totalItemsCount - 4
        }
    }
    LaunchedEffect(nearEnd, state.hasMore, state.loading, state.loadingMore, state.collections.size) {
        if (nearEnd && state.hasMore && !state.loading && !state.loadingMore && state.collections.isNotEmpty()) {
            vm.loadMore()
        }
    }

    val loadMoreState: MochiLoadMoreState = when {
        state.loadingMore -> MochiLoadMoreState.Loading
        state.loadMoreFailed -> MochiLoadMoreState.Failed(state.loadMoreError.ifBlank { "加载失败" })
        !state.hasMore && state.collections.isNotEmpty() -> MochiLoadMoreState.End
        else -> MochiLoadMoreState.Idle
    }

    Box(modifier = modifier.fillMaxSize().background(colors.background).mochiSheetBackdrop(sheet)) {
        MochiLazyCompactTitleScaffold(
            title = "精选月刊",
            modifier = Modifier.fillMaxSize(),
            listState = listState,
            navigationIcon = { MochiBackButton(history = titleForRoute) },
        ) {
            item(key = "featured_header") {
                FeaturedHeader(
                    state = state,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                )
            }

            item(key = "featured_filters") {
                MochiChipGroup(
                    wrap = true,
                    contentPadding = PaddingValues(horizontal = 16.dp),
                ) {
                    FeaturedFilter.entries.forEach { filter ->
                        MochiChip(
                            label = filter.label,
                            selected = state.filter == filter,
                            showCheck = true,
                            onClick = { vm.selectFilter(filter) },
                        )
                    }
                }
            }

            if (state.filter == FeaturedFilter.MONTHLY) {
                item(key = "featured_monthly_picker") {
                    MonthlyIssuePicker(
                        state = state,
                        onSelectIssue = { vm.selectIssue(it) },
                        onOpenAllIssues = {
                            showIssuesSheet = true
                            scope.launch { sheet.show() }
                        },
                    )
                }
            }

            when {
                state.loading && state.collections.isEmpty() -> {
                    items(count = 4, key = { "featured_skeleton_$it" }) { FeaturedRowSkeleton() }
                }
                state.error.isNotBlank() && state.collections.isEmpty() -> {
                    item(key = "featured_error") {
                        ErrorState(
                            message = state.error,
                            onRetry = { vm.retry() },
                            title = if (state.errorOffline) "网络不可用" else "加载失败",
                        )
                    }
                }
                state.collections.isEmpty() && state.loadedOnce -> {
                    item(key = "featured_empty") {
                        val selectedIssue = state.selectedIssue
                        if (state.filter == FeaturedFilter.MONTHLY && selectedIssue != null && selectedIssue.pendingCount > 0) {
                            EmptyStateView(
                                title = "该期项目正在同步",
                                message = "本期收录的 ${selectedIssue.pendingCount} 个项目正在从 GitHub 补充官方资料，稍后再来看看；也可以先查看 HelloGitHub 原文。",
                                iconName = "clock",
                                actionLabel = "查看原文",
                                onAction = { openExternal(selectedIssue.url) },
                            )
                        } else {
                            EmptyStateView(
                                title = if (state.filter == FeaturedFilter.MONTHLY) "暂无月刊" else "暂无内容",
                                message = if (state.issuesError.isNotBlank()) state.issuesError else "来源暂未同步到内容，稍后再来看看，或切换其他来源。",
                                iconName = "sparkles",
                                actionLabel = "重试",
                                onAction = { vm.retry() },
                            )
                        }
                    }
                }
                else -> {
                    state.collections.forEach { collection ->
                        item(key = "collection_header_${collection.id}") {
                            CollectionHeader(
                                collection = collection,
                                onOpenExternal = { openExternal(collection.url) },
                            )
                        }
                        if (collection.items.isEmpty()) {
                            item(key = "collection_pending_${collection.id}") {
                                PendingNotice(
                                    pendingCount = collection.pendingCount,
                                    onOpenExternal = { openExternal(collection.url) },
                                )
                            }
                        } else {
                            items(
                                items = collection.items,
                                key = { entry -> "${collection.id}_${entry.card.repoId}" },
                            ) { entry ->
                                FeaturedEntryRow(
                                    entry = entry,
                                    onOpenDetail = onOpenDetail,
                                )
                            }
                            if (collection.pendingCount > 0) {
                                item(key = "collection_more_pending_${collection.id}") {
                                    Text(
                                        text = "本期还有 ${collection.pendingCount} 个项目正在同步 GitHub 资料",
                                        modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 4.dp),
                                        style = MochiTheme.textStyles.footnote,
                                        color = colors.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                    }
                    item(key = "featured_footer") {
                        if (state.filter != FeaturedFilter.MONTHLY) {
                            MochiLoadMore(
                                state = loadMoreState,
                                onLoadMore = { vm.loadMore() },
                                retryText = "重试",
                                loadingText = "加载中…",
                                endText = "没有更多了",
                                modifier = Modifier.padding(top = 4.dp, bottom = bottomInset + 20.dp),
                            )
                        } else {
                            Spacer(Modifier.height(bottomInset + 24.dp))
                        }
                    }
                }
            }

            if (state.loading || (state.collections.isEmpty() && state.error.isBlank())) {
                item(key = "featured_bottom_space") {
                    Spacer(Modifier.height(bottomInset + 24.dp))
                }
            }
        }

        MochiSheet(
            state = sheet,
            hideNavigationBar = false,
            onDismiss = { showIssuesSheet = false },
        ) {
            MochiSheetHeader(title = "历史期数")
            if (showIssuesSheet) {
                androidx.compose.foundation.lazy.LazyColumn(
                    modifier = Modifier.fillMaxWidth().heightIn(max = 520.dp),
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp),
                ) {
                    items(state.issues, key = { it.id }) { issue ->
                        IssueRow(
                            issue = issue,
                            selected = issue.id == state.selectedIssue?.id,
                            onClick = {
                                vm.selectIssue(issue)
                                showIssuesSheet = false
                                sheet.hide()
                            },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun FeaturedHeader(
    state: FeaturedUiState,
    modifier: Modifier = Modifier,
) {
    val colors = MochiTheme.colorScheme
    val meta = state.meta
    val notice = state.attribution.notice.takeIf { it.isNotBlank() } ?: DEFAULT_ATTRIBUTION
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(MochiRoundedRectangle(20.dp))
            .background(colors.surfaceContainerLow)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            MochiLucideIcon("sparkles", size = 18.dp, tint = colors.primary)
            Text(
                text = "来自 HelloGitHub 的精选开源项目",
                style = MochiTheme.textStyles.body.copy(fontWeight = FontWeight.SemiBold),
                color = colors.onSurface,
            )
        }
        Text(
            text = notice,
            style = MochiTheme.textStyles.footnote,
            color = colors.onSurfaceVariant,
        )
        if (meta != null && meta.totalCollections > 0) {
            val sourceStats = meta.sources.associateBy { it.kind }
            val parts = buildList {
                sourceStats["monthly"]?.let { if (it.collectionsCount > 0) add("月刊 ${it.collectionsCount} 期") }
                sourceStats["weekly_hot"]?.let { if (it.collectionsCount > 0) add("每周热点 ${it.collectionsCount} 篇") }
                sourceStats["explainer"]?.let { if (it.collectionsCount > 0) add("项目讲解 ${it.collectionsCount} 篇") }
            }
            if (parts.isNotEmpty()) {
                Text(
                    text = parts.joinToString(" · "),
                    style = MochiTheme.textStyles.labelSmall,
                    color = colors.primary,
                )
            }
            val syncText = buildString {
                val latest = TextFormat.formatDate(meta.latestSuccessAt)
                append(if (latest.isNotBlank()) "最近同步 $latest" else "尚未完成同步")
                if (meta.pendingRepos > 0) append(" · 待补充 GitHub 资料 ${meta.pendingRepos} 个仓库")
            }
            Text(
                text = syncText,
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
            )
        } else {
            Text(
                text = "内容每日自动检查更新，项目详情与 GitHub 官方数据保持一致",
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun MonthlyIssuePicker(
    state: FeaturedUiState,
    onSelectIssue: (FeaturedCollectionSummaryDto) -> Unit,
    onOpenAllIssues: () -> Unit,
) {
    val colors = MochiTheme.colorScheme
    Column(modifier = Modifier.fillMaxWidth().padding(top = 6.dp, bottom = 2.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = state.selectedIssue?.let { issueLabel(it) } ?: "按期数浏览",
                style = MochiTheme.textStyles.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                color = colors.onSurface,
                modifier = Modifier.weight(1f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = if (state.issues.isEmpty()) "加载中…" else "全部 ${state.issues.size} 期",
                modifier = Modifier.clickable(enabled = state.issues.isNotEmpty()) { onOpenAllIssues() }.padding(6.dp),
                style = MochiTheme.textStyles.footnote.copy(fontWeight = FontWeight.Medium),
                color = if (state.issues.isNotEmpty()) colors.primary else colors.onSurfaceVariant,
            )
        }
        if (state.issues.isNotEmpty()) {
            LazyRow(
                contentPadding = PaddingValues(horizontal = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                items(state.issues.take(10), key = { it.id }) { issue ->
                    MochiChip(
                        label = formatIssueChip(issue),
                        selected = issue.id == state.selectedIssue?.id,
                        onClick = { onSelectIssue(issue) },
                    )
                }
            }
        }
    }
}

@Composable
private fun CollectionHeader(
    collection: FeaturedCollectionGroupDto,
    onOpenExternal: () -> Unit,
) {
    val colors = MochiTheme.colorScheme
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(top = 14.dp, bottom = 4.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TagPill(
                text = sourceBadge(collection),
                background = colors.primary.copy(alpha = 0.14f),
                contentColor = colors.primary,
            )
            val date = TextFormat.formatDate(collection.publishedAt)
            if (date.isNotBlank()) {
                Text(
                    text = date,
                    style = MochiTheme.textStyles.labelSmall,
                    color = colors.onSurfaceVariant,
                )
            }
            Spacer(Modifier.weight(1f))
            if (collection.items.isNotEmpty()) {
                Text(
                    text = "原文",
                    modifier = Modifier
                        .clip(MochiRoundedRectangle(8.dp))
                        .clickable { onOpenExternal() }
                        .padding(horizontal = 6.dp, vertical = 2.dp),
                    style = MochiTheme.textStyles.labelSmall.copy(fontWeight = FontWeight.Medium),
                    color = colors.primary,
                )
            }
        }
        Text(
            text = collection.title,
            style = MochiTheme.textStyles.body.copy(fontWeight = FontWeight.SemiBold),
            color = colors.onSurface,
        )
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                text = buildString {
                    append(collection.sourceName)
                    append(" · 收录 ${collection.entriesCount} 个项目")
                    if (collection.pendingCount > 0 && collection.items.isNotEmpty()) {
                        append("，${collection.pendingCount} 个待同步")
                    }
                },
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun PendingNotice(
    pendingCount: Int,
    onOpenExternal: () -> Unit,
) {
    val colors = MochiTheme.colorScheme
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp)
            .clip(MochiRoundedRectangle(16.dp))
            .background(colors.surfaceContainerLow)
            .clickable { onOpenExternal() }
            .padding(14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        MochiLucideIcon("clock", size = 18.dp, tint = colors.onSurfaceVariant)
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = "本期 ${if (pendingCount > 0) "$pendingCount " else ""}个项目正在同步 GitHub 官方资料",
                style = MochiTheme.textStyles.body,
                color = colors.onSurface,
            )
            Text(
                text = "稍后再来查看，或点击查看 HelloGitHub 原文",
                style = MochiTheme.textStyles.footnote,
                color = colors.onSurfaceVariant,
            )
        }
        Text(
            text = "原文",
            style = MochiTheme.textStyles.footnote.copy(fontWeight = FontWeight.Medium),
            color = colors.primary,
        )
    }
}

@Composable
private fun FeaturedEntryRow(
    entry: FeaturedEntryDto,
    onOpenDetail: (CardDto) -> Unit,
) {
    val colors = MochiTheme.colorScheme
    RepoRow(
        card = entry.card,
        onClick = { onOpenDetail(entry.card) },
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 5.dp),
        trailing = {
            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                TagPill(text = shortSourceLabel(entry.source))
                if (entry.sources.size > 1) {
                    Text(
                        text = "收录 ${entry.sources.size}",
                        style = MochiTheme.textStyles.labelSmall,
                        color = colors.primary,
                    )
                }
            }
        },
    )
}

@Composable
private fun IssueRow(
    issue: FeaturedCollectionSummaryDto,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val colors = MochiTheme.colorScheme
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 3.dp)
            .clip(MochiRoundedRectangle(14.dp))
            .background(if (selected) colors.primary.copy(alpha = 0.12f) else colors.surfaceContainerLow)
            .clickable { onClick() }
            .padding(horizontal = 14.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = issue.title,
                style = MochiTheme.textStyles.body.copy(fontWeight = FontWeight.Medium),
                color = colors.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val date = TextFormat.formatDate(issue.publishedAt)
            val metaText = buildString {
                if (date.isNotBlank()) append(date)
                if (issue.resolvedCount > 0) {
                    if (isNotEmpty()) append(" · ")
                    append("可浏览 ${issue.resolvedCount} 个")
                } else if (issue.pendingCount > 0) {
                    if (isNotEmpty()) append(" · ")
                    append("待同步 ${issue.pendingCount} 个")
                }
            }
            if (metaText.isNotBlank()) {
                Text(
                    text = metaText,
                    style = MochiTheme.textStyles.footnote,
                    color = colors.onSurfaceVariant,
                )
            }
        }
        if (selected) {
            MochiLucideIcon("check", size = 16.dp, tint = colors.primary)
        }
    }
}

@Composable
private fun FeaturedRowSkeleton() {
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        SkeletonBox(modifier = Modifier.width(96.dp).height(72.dp), shape = MochiRoundedRectangle(14.dp))
        Column(modifier = Modifier.weight(1f)) {
            SkeletonBox(modifier = Modifier.fillMaxWidth(0.75f).height(16.dp))
            Spacer(Modifier.height(8.dp))
            SkeletonBox(modifier = Modifier.fillMaxWidth(0.5f).height(12.dp))
            Spacer(Modifier.height(10.dp))
            SkeletonBox(modifier = Modifier.fillMaxWidth(0.6f).height(12.dp))
        }
    }
}

private fun issueLabel(issue: FeaturedCollectionSummaryDto): String {
    val number = issue.issueNumber
    return if (number != null) "第 $number 期" else issue.title
}

private fun formatIssueChip(issue: FeaturedCollectionSummaryDto): String = issue.issueNumber?.let { "第 $it 期" } ?: issue.title

private fun sourceBadge(collection: FeaturedCollectionGroupDto): String = when (collection.sourceKind) {
    "monthly" -> collection.issueNumber?.let { "月刊 · 第 $it 期" } ?: "月刊"
    "weekly_hot" -> "每周热点"
    "explainer" -> "项目讲解"
    else -> collection.sourceName
}

private fun shortSourceLabel(source: FeaturedSourceRefDto): String = when (source.sourceKind) {
    "monthly" -> source.issueNumber?.let { "第 $it 期" } ?: "月刊"
    "weekly_hot" -> "热点"
    "explainer" -> "讲解"
    else -> "精选"
}
