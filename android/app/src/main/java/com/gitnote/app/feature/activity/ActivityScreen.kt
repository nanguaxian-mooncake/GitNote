package com.gitnote.app.feature.activity

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.gitnote.app.core.designsystem.EmptyStateView
import com.gitnote.app.core.designsystem.ErrorState
import com.gitnote.app.core.designsystem.OfflineCacheBadge
import com.gitnote.app.core.designsystem.RepoRow
import com.gitnote.app.core.designsystem.SkeletonBox
import com.gitnote.app.core.designsystem.appViewModel
import com.gitnote.app.core.model.CardDto
import ui.feice.mochi.basic.Text
import ui.feice.mochi.shape.MochiRoundedRectangle
import ui.feice.mochi.theme.MochiTheme
import ui.feice.mochi.navigation.MochiLazyLargeTitleScaffold
import ui.feice.mochi.navigation.MochiTabScaffoldDefaults

@Composable
fun ActivityScreen(
    isActive: Boolean,
    onOpenDetail: (CardDto, String) -> Unit,
    onGoFeed: () -> Unit,
) {
    val vm = appViewModel<ActivityViewModel> { ActivityViewModel(it.repository) }
    val state by vm.state.collectAsStateWithLifecycle()
    val listState = rememberLazyListState()
    val bottomPadding = MochiTabScaffoldDefaults.contentBottomPadding()

    LaunchedEffect(isActive) {
        if (isActive) vm.refresh()
    }

    MochiLazyLargeTitleScaffold(
        title = "动态",
        subtitle = "集中查看你关注的项目",
        listState = listState,
        onRefresh = { vm.refreshNow() },
    ) {
        when {
            state.loading && state.items.isEmpty() -> {
                items(count = 4, key = { "activity_skeleton_$it" }) {
                    ActivityRowSkeleton()
                }
                item(key = "activity_bottom_space") { Spacer(Modifier.height(bottomPadding + 12.dp)) }
            }
            state.error.isNotEmpty() && state.items.isEmpty() -> {
                item(key = "activity_error") {
                    ErrorState(
                        message = state.error,
                        onRetry = { vm.refresh() },
                        title = if (state.errorOffline) "网络不可用" else "加载失败",
                    )
                }
                item(key = "activity_bottom_space") { Spacer(Modifier.height(bottomPadding + 12.dp)) }
            }
            state.items.isEmpty() && state.loadedOnce -> {
                item(key = "activity_empty") {
                    Column(modifier = Modifier.fillMaxWidth()) {
                        EmptyStateView(
                            title = "还没有关注的项目",
                            message = "在项目详情页点击「关注」，这里会展示你关注的项目；版本更新请前往项目 GitHub 页面查看。",
                            iconName = "bell",
                            actionLabel = "去首页看看",
                            onAction = onGoFeed,
                        )
                        Spacer(Modifier.height(bottomPadding))
                    }
                }
            }
            else -> {
                if (state.fromCache) {
                    item(key = "activity_offline") {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            OfflineCacheBadge()
                        }
                    }
                }
                item(key = "activity_section") {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "我关注的项目",
                            style = MochiTheme.textStyles.titleMedium,
                            color = MochiTheme.colorScheme.onSurface,
                        )
                    }
                }
                item(key = "activity_hint") {
                    Text(
                        text = "这里按关注时间展示项目列表；GitNote 当前不发送推送通知，更新信息以 GitHub 仓库页面为准。",
                        style = MochiTheme.textStyles.labelSmall,
                        color = MochiTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 2.dp),
                    )
                }
                items(items = state.items, key = { it.repoId }) { card ->
                    RepoRow(
                        card = card,
                        onClick = { onOpenDetail(card, "activity") },
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 5.dp),
                    )
                }
                item(key = "activity_bottom_space") {
                    Spacer(Modifier.height(bottomPadding + 12.dp))
                }
            }
        }
    }
}

@Composable
private fun ActivityRowSkeleton() {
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
            SkeletonBox(modifier = Modifier.fillMaxWidth(0.7f).height(16.dp))
            Spacer(Modifier.height(8.dp))
            SkeletonBox(modifier = Modifier.fillMaxWidth(0.45f).height(12.dp))
            Spacer(Modifier.height(10.dp))
            SkeletonBox(modifier = Modifier.fillMaxWidth(0.55f).height(12.dp))
        }
    }
}
