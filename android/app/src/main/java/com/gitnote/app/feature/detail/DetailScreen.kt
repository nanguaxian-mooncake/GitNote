package com.gitnote.app.feature.detail

import android.os.SystemClock
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.compose.AsyncImage
import com.gitnote.app.core.common.ExternalLinks
import com.gitnote.app.core.common.TextFormat
import com.gitnote.app.core.designsystem.ErrorState
import com.gitnote.app.core.designsystem.GeneratedCover
import com.gitnote.app.core.designsystem.LocalAppContainer
import com.gitnote.app.core.designsystem.LocalToastState
import com.gitnote.app.core.designsystem.OfflineCacheBadge
import com.gitnote.app.core.designsystem.SkeletonBox
import com.gitnote.app.core.designsystem.TagPill
import com.gitnote.app.core.designsystem.appViewModel
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.core.model.ImageDto
import com.gitnote.app.core.model.ReleaseDto
import com.gitnote.app.core.model.RepoDetailDto
import com.gitnote.app.core.model.ScoresDto
import com.gitnote.app.core.network.ApiResult
import kotlinx.collections.immutable.persistentListOf
import kotlinx.coroutines.launch
import ui.feice.mochi.basic.MochiBarIconButton
import ui.feice.mochi.basic.MochiButton
import ui.feice.mochi.basic.MochiButtonStyle
import ui.feice.mochi.basic.MochiDialog
import ui.feice.mochi.basic.MochiDialogAction
import ui.feice.mochi.basic.MochiDialogActionRole
import ui.feice.mochi.basic.MochiFloatingToolbar
import ui.feice.mochi.basic.MochiSheet
import ui.feice.mochi.basic.MochiSheetContent
import ui.feice.mochi.basic.MochiSheetHeader
import ui.feice.mochi.basic.MochiSurface
import ui.feice.mochi.basic.MochiTextField
import ui.feice.mochi.basic.MochiToolbarScaffold
import ui.feice.mochi.basic.Text
import ui.feice.mochi.basic.mochiSheetBackdrop
import ui.feice.mochi.basic.rememberMochiSheetState
import ui.feice.mochi.icons.MochiLucideIcon
import ui.feice.mochi.list.MochiListDisclosure
import ui.feice.mochi.list.MochiListRow
import ui.feice.mochi.list.MochiListSection
import ui.feice.mochi.navigation.MochiBackButton
import ui.feice.mochi.navigation.MochiLazyCompactTitleScaffold
import ui.feice.mochi.navigation.mochiNavSharedElement
import ui.feice.mochi.navigation.mochiNavSource
import ui.feice.mochi.shape.MochiCapsule
import ui.feice.mochi.shape.MochiRoundedRectangle
import ui.feice.mochi.theme.MochiTheme

@Composable
fun DetailScreen(
    repoId: String,
    owner: String,
    name: String,
    titleForRoute: (String) -> String,
    onOpenRepo: (repoId: String, owner: String, name: String) -> Unit,
) {
    val container = LocalAppContainer.current
    val vm = appViewModel<DetailViewModel>(key = "detail_${owner}_${name}") {
        DetailViewModel(repoId, owner, name, it.repository)
    }
    val state by vm.state.collectAsStateWithLifecycle()
    val toast = LocalToastState.current
    val context = LocalContext.current
    val colors = MochiTheme.colorScheme
    val sheet = rememberMochiSheetState()
    val scope = rememberCoroutineScope()
    var showBookmarkSheet by remember { mutableStateOf(false) }
    var bookmarkSheetToken by remember { mutableIntStateOf(0) }
    var readmeExpanded by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        vm.messages.collect { message -> toast.show(message) }
    }

    val latestRepoId by rememberUpdatedState(state.detail?.repoId)
    DisposableEffect(Unit) {
        val startedAt = SystemClock.elapsedRealtime()
        onDispose {
            val dwell = SystemClock.elapsedRealtime() - startedAt
            val id = latestRepoId
            if (id != null && dwell >= 3000) {
                vm.recordRead(dwell)
            }
        }
    }

    val detail = state.detail
    val barTitle = detail?.content?.titleZh ?: state.cachedCard?.titleZh ?: "$owner/$name"

    fun openExternal(url: String?, isGithub: Boolean) {
        val resolved = ExternalLinks.normalizeUrl(url)
        if (resolved == null) {
            toast.show("链接无效")
            return
        }
        if (isGithub) vm.recordGithubClick()
        if (!ExternalLinks.openUrl(context, resolved)) toast.show("无法打开链接")
    }

    fun openShare() {
        detail ?: return
        vm.recordShare()
        val text = "${detail.content.titleZh}：${detail.content.taglineZh}\n${detail.htmlUrl}"
        if (!ExternalLinks.shareText(context, text)) toast.show("无法调起分享")
    }

    fun openBookmarkSheet() {
        bookmarkSheetToken++
        showBookmarkSheet = true
        vm.loadCollections()
        scope.launch { sheet.show() }
    }

    Box(modifier = Modifier.fillMaxSize().mochiSheetBackdrop(sheet)) {
        MochiToolbarScaffold(
            modifier = Modifier.fillMaxSize(),
            toolbar = {
                if (detail != null) {
                    MochiFloatingToolbar(modifier = Modifier.align(Alignment.BottomCenter)) {
                        MochiBarIconButton(
                            onClick = { vm.toggleLike() },
                            navId = "detail.like",
                            contentKey = state.liked,
                        ) {
                            MochiLucideIcon(
                                "heart",
                                tint = if (state.liked) colors.error else colors.onSurface,
                                contentDescription = if (state.liked) "取消喜欢" else "喜欢",
                            )
                        }
                        MochiBarIconButton(
                            onClick = { openBookmarkSheet() },
                            navId = "detail.bookmark",
                            contentKey = state.bookmarked,
                        ) {
                            MochiLucideIcon(
                                "bookmark",
                                tint = if (state.bookmarked) colors.primary else colors.onSurface,
                                contentDescription = "收藏",
                            )
                        }
                        MochiBarIconButton(
                            onClick = { openShare() },
                            navId = "detail.share",
                            contentKey = "share",
                        ) {
                            MochiLucideIcon("share-2", tint = colors.onSurface, contentDescription = "分享")
                        }
                        MochiBarIconButton(
                            onClick = { openExternal(detail.links.github ?: detail.htmlUrl, isGithub = true) },
                            navId = "detail.github",
                            contentKey = "github",
                        ) {
                            MochiLucideIcon("git-branch", tint = colors.onSurface, contentDescription = "在 GitHub 打开")
                        }
                    }
                }
            },
        ) {
            MochiLazyCompactTitleScaffold(
                title = barTitle,
                modifier = Modifier.fillMaxSize(),
                navigationIcon = { MochiBackButton(history = titleForRoute) },
            ) {
                when {
                    detail == null && state.loading -> {
                        item(key = "detail_skeleton") { DetailSkeleton() }
                    }
                    detail == null && state.error.isNotEmpty() -> {
                        item(key = "detail_error") {
                            ErrorState(
                                message = state.error,
                                onRetry = { vm.retry() },
                                title = if (state.errorOffline) "网络不可用" else "加载失败",
                                modifier = Modifier.padding(top = 80.dp),
                            )
                        }
                    }
                    detail != null -> {
                        item(key = "detail_media") {
                            DetailMediaPager(
                                detail = detail,
                                cachedCard = state.cachedCard,
                                onOpen = onOpenRepo,
                                fromCache = state.fromCache,
                            )
                        }
                        item(key = "detail_header") {
                            DetailHeader(
                                detail = detail,
                                liked = state.liked,
                                followed = state.followed,
                                onToggleFollow = { vm.toggleFollow() },
                            )
                        }
                        item(key = "detail_sections") {
                            DetailSections(
                                detail = detail,
                                readmeExpanded = readmeExpanded,
                                readmeText = state.readmeText,
                                readmeLoading = state.readmeLoading,
                                readmeError = state.readmeError,
                                onReadmeExpandedChange = { expanded ->
                                    readmeExpanded = expanded
                                    if (expanded) vm.loadReadme()
                                },
                                onOpenExternal = { url, isGithub -> openExternal(url, isGithub) },
                            )
                        }
                        if (detail.similar.isNotEmpty()) {
                            item(key = "detail_similar") {
                                SimilarSection(
                                    items = detail.similar,
                                    onOpenRepo = onOpenRepo,
                                )
                            }
                        }
                        item(key = "detail_bottom_space") {
                            Spacer(Modifier.height(104.dp))
                        }
                    }
                }
            }
        }

        MochiSheet(
            state = sheet,
            hideNavigationBar = false,
            onDismiss = { showBookmarkSheet = false },
        ) {
            MochiSheetHeader(title = "保存到收藏夹")
            if (showBookmarkSheet) {
                key(bookmarkSheetToken) {
                    BookmarkSheetContent(
                        state = state,
                        onCreateCollection = { name -> vm.createCollection(name) },
                        onSave = { selected ->
                            val result = vm.saveBookmarks(selected)
                            if (result is ApiResult.Success) {
                                toast.show(if (result.value.isEmpty()) "已取消收藏" else "已保存到收藏夹")
                                showBookmarkSheet = false
                                sheet.hide()
                            } else if (result is ApiResult.Failure) {
                                toast.show(result.message)
                            }
                        },
                        onHide = {
                            showBookmarkSheet = false
                            sheet.hide()
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun DetailSkeleton() {
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)) {
        SkeletonBox(modifier = Modifier.fillMaxWidth().aspectRatio(1.7f), shape = MochiRoundedRectangle(22.dp))
        Spacer(Modifier.height(20.dp))
        SkeletonBox(modifier = Modifier.fillMaxWidth(0.45f).height(22.dp))
        Spacer(Modifier.height(12.dp))
        SkeletonBox(modifier = Modifier.fillMaxWidth(0.85f).height(16.dp))
        Spacer(Modifier.height(8.dp))
        SkeletonBox(modifier = Modifier.fillMaxWidth().height(16.dp))
        Spacer(Modifier.height(8.dp))
        SkeletonBox(modifier = Modifier.fillMaxWidth(0.7f).height(16.dp))
        Spacer(Modifier.height(20.dp))
        SkeletonBox(modifier = Modifier.fillMaxWidth().height(120.dp), shape = MochiRoundedRectangle(20.dp))
        Spacer(Modifier.height(12.dp))
        SkeletonBox(modifier = Modifier.fillMaxWidth().height(160.dp), shape = MochiRoundedRectangle(20.dp))
    }
}

@Composable
private fun DetailMediaPager(
    detail: RepoDetailDto,
    cachedCard: CardDto?,
    onOpen: (String, String, String) -> Unit,
    fromCache: Boolean,
) {
    val container = LocalAppContainer.current
    val pages: List<ImageDto> = remember(detail.images) {
        if (detail.images.isNotEmpty()) detail.images else listOf(ImageDto(url = "", alt = detail.content.titleZh))
    }
    val pagerState = rememberPagerState(initialPage = 0, pageCount = { pages.size })
    val aspect = remember(pages) { TextFormat.clampDetailAspect(pages.firstOrNull()?.aspectRatio) }
    val shape = MochiRoundedRectangle(22.dp)
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(aspect)
                .clip(shape),
        ) {
            HorizontalPager(state = pagerState, modifier = Modifier.fillMaxSize()) { pageIndex ->
                val image = pages[pageIndex]
                val url = container.repository.resolveUrl(image.url)
                val sharedModifier = if (pageIndex == 0) {
                    Modifier.mochiNavSharedElement(key = "cover_${detail.repoId}", shape = shape)
                } else {
                    Modifier
                }
                Box(modifier = Modifier.fillMaxSize().then(sharedModifier)) {
                    GeneratedCover(
                        seed = "${detail.repoId}|${detail.fullName}",
                        label = detail.fullName,
                        modifier = Modifier.fillMaxSize(),
                        shape = shape,
                    )
                    if (!url.isNullOrBlank()) {
                        AsyncImage(
                            model = url,
                            contentDescription = image.alt ?: detail.content.titleZh,
                            modifier = Modifier.fillMaxSize(),
                            contentScale = ContentScale.Crop,
                        )
                    }
                }
            }
            if (pages.size > 1) {
                Text(
                    text = "${pagerState.currentPage + 1}/${pages.size}",
                    modifier = Modifier
                        .align(Alignment.BottomEnd)
                        .padding(10.dp)
                        .background(Color.Black.copy(alpha = 0.45f), MochiCapsule)
                        .padding(horizontal = 9.dp, vertical = 3.dp),
                    style = MochiTheme.textStyles.labelSmall,
                    color = Color.White,
                )
            }
            if (fromCache) {
                OfflineCacheBadge(
                    modifier = Modifier.align(Alignment.TopEnd).padding(10.dp),
                )
            }
        }
        if (pages.size > 1) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 10.dp),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                repeat(pages.size.coerceAtMost(8)) { index ->
                    val active = if (pagerState.currentPage < 8) pagerState.currentPage == index else false
                    Box(
                        modifier = Modifier
                            .padding(horizontal = 3.dp)
                            .size(if (active) 8.dp else 6.dp)
                            .clip(CircleShape)
                            .background(if (active) MochiTheme.colorScheme.primary else MochiTheme.colorScheme.outlineVariant),
                    )
                }
            }
        }
    }
}

@Composable
private fun DetailHeader(
    detail: RepoDetailDto,
    liked: Boolean,
    followed: Boolean,
    onToggleFollow: () -> Unit,
) {
    val colors = MochiTheme.colorScheme
    val content = detail.content
    val stats = detail.stats
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = content.category,
                modifier = Modifier
                    .clip(MochiCapsule)
                    .background(colors.primaryContainer)
                    .padding(horizontal = 10.dp, vertical = 4.dp),
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onPrimaryContainer,
            )
            if (detail.lifecycle == "emerging") {
                TagPill(text = "潜力新星", background = colors.tertiary.copy(alpha = 0.18f), contentColor = colors.onSurface)
            }
            if (liked) {
                TagPill(text = "已喜欢", background = colors.error.copy(alpha = 0.14f), contentColor = colors.error)
            }
        }
        Spacer(Modifier.height(10.dp))
        Text(
            text = content.titleZh,
            style = MochiTheme.textStyles.largeTitle,
            color = colors.onSurface,
        )
        if (content.taglineZh.isNotBlank()) {
            Spacer(Modifier.height(6.dp))
            Text(
                text = content.taglineZh,
                style = MochiTheme.textStyles.body,
                color = colors.onSurfaceVariant,
            )
        }
        Spacer(Modifier.height(8.dp))
        Text(
            text = detail.fullName,
            style = MochiTheme.textStyles.footnote,
            color = colors.onSurfaceVariant,
        )
        Spacer(Modifier.height(14.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            StatPair("star", TextFormat.compactCount(stats.stars), "Star")
            StatPair("git-fork", TextFormat.compactCount(stats.forks), "Fork")
            StatPair("code", TextFormat.languageLabel(stats.language), "语言")
            if (stats.contributorsCount > 0) {
                StatPair("user", TextFormat.compactCount(stats.contributorsCount), "贡献者")
            }
        }
        Spacer(Modifier.height(14.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(36.dp)
                    .clip(CircleShape)
                    .background(colors.primaryContainer),
                contentAlignment = Alignment.Center,
            ) {
                val avatarUrl = LocalAppContainer.current.repository.resolveUrl(detail.owner.avatarUrl)
                if (!avatarUrl.isNullOrBlank()) {
                    AsyncImage(
                        model = avatarUrl,
                        contentDescription = null,
                        modifier = Modifier.fillMaxSize(),
                        contentScale = ContentScale.Crop,
                    )
                }
                Text(
                    text = detail.owner.login.take(1).uppercase(),
                    style = MochiTheme.textStyles.footnote.copy(fontWeight = FontWeight.Bold),
                    color = colors.onPrimaryContainer,
                )
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = detail.owner.login,
                    style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = detail.license?.spdxId?.let { "协议 $it" } ?: detail.license?.name ?: "未标注开源协议",
                    style = MochiTheme.textStyles.footnote,
                    color = colors.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            MochiButton(
                onClick = onToggleFollow,
                style = if (followed) MochiButtonStyle.Tonal else MochiButtonStyle.Filled,
            ) {
                Text(if (followed) "已关注" else "关注更新")
            }
        }
    }
}

@Composable
private fun StatPair(iconName: String, value: String, label: String) {
    val colors = MochiTheme.colorScheme
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            MochiLucideIcon(iconName, size = 14.dp, tint = colors.onSurfaceVariant)
            Text(
                text = value,
                style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                color = colors.onSurface,
                maxLines = 1,
            )
        }
        Text(
            text = label,
            style = MochiTheme.textStyles.labelSmall,
            color = colors.onSurfaceVariant,
        )
    }
}

@Composable
private fun DetailSections(
    detail: RepoDetailDto,
    readmeExpanded: Boolean,
    readmeText: String?,
    readmeLoading: Boolean,
    readmeError: String,
    onReadmeExpandedChange: (Boolean) -> Unit,
    onOpenExternal: (String?, Boolean) -> Unit,
) {
    val content = detail.content
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        InfoCard(title = "项目简介", iconName = "book-open") {
            Text(
                text = content.summaryZh,
                style = MochiTheme.textStyles.body,
                color = MochiTheme.colorScheme.onSurface,
            )
        }

        if (content.reasonZh.isNotBlank() || content.valueEvidence.isNotEmpty()) {
            InfoCard(title = "为什么值得看", iconName = "sparkles") {
                if (content.reasonZh.isNotBlank()) {
                    Text(
                        text = content.reasonZh,
                        style = MochiTheme.textStyles.body.copy(fontWeight = FontWeight.Medium),
                        color = MochiTheme.colorScheme.onSurface,
                    )
                }
                if (content.valueEvidence.isNotEmpty()) {
                    Spacer(Modifier.height(8.dp))
                    content.valueEvidence.forEach { evidence ->
                        BulletLine(text = evidence, iconName = "check")
                    }
                }
            }
        }

        if (content.highlights.isNotEmpty()) {
            InfoCard(title = "核心亮点", iconName = "sparkles") {
                content.highlights.forEach { highlight ->
                    BulletLine(text = highlight, iconName = "check")
                }
            }
        }

        if (content.features.isNotEmpty()) {
            InfoCard(title = "主要功能", iconName = "layers") {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    content.features.forEach { feature ->
                        Column {
                            Text(
                                text = feature.name,
                                style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                                color = MochiTheme.colorScheme.onSurface,
                            )
                            Spacer(Modifier.height(2.dp))
                            Text(
                                text = feature.detail,
                                style = MochiTheme.textStyles.footnote,
                                color = MochiTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        }

        if (content.useCases.isNotEmpty()) {
            InfoCard(title = "适用场景", iconName = "compass") {
                content.useCases.forEach { useCase ->
                    BulletLine(text = useCase, iconName = "arrow-up-right")
                }
            }
        }

        if (content.audience.isNotEmpty() || content.techStack.isNotEmpty() || content.topics.isNotEmpty()) {
            InfoCard(title = "适合人群与技术栈", iconName = "tag") {
                if (content.audience.isNotEmpty()) {
                    TagFlowRow(labels = content.audience, prefix = "适合")
                    Spacer(Modifier.height(8.dp))
                }
                if (content.techStack.isNotEmpty()) {
                    TagFlowRow(labels = content.techStack, prefix = "技术")
                    Spacer(Modifier.height(8.dp))
                }
                if (content.topics.isNotEmpty()) {
                    TagFlowRow(labels = content.topics.take(10), prefix = "标签")
                }
            }
        }

        detail.scores?.let { scores ->
            ScoresCard(scores)
        }

        MochiListSection(
            header = "链接与协议",
            footer = "外部链接将在浏览器中打开，GitNote 不会执行项目页面脚本。",
            modifier = Modifier.fillMaxWidth(),
        ) {
            MochiListRow(
                title = "在 GitHub 查看",
                subtitle = detail.fullName,
                leading = { MochiLucideIcon("git-branch", size = 18.dp) },
                chevron = true,
                onClick = { onOpenExternal(detail.links.github ?: detail.htmlUrl, true) },
            )
            val homepage = detail.links.homepage
            if (!homepage.isNullOrBlank()) {
                MochiListRow(
                    title = "项目主页",
                    subtitle = homepage,
                    leading = { MochiLucideIcon("globe", size = 18.dp) },
                    chevron = true,
                    onClick = { onOpenExternal(homepage, false) },
                )
            }
            MochiListRow(
                title = "开源协议",
                value = detail.license?.spdxId ?: detail.license?.name ?: "未标注",
                leading = { MochiLucideIcon("shield", size = 18.dp) },
            )
        }

        MochiListSection(
            header = "README 摘要",
            footer = "仅展示服务端提取的纯文本摘要，不渲染或执行 HTML。",
            modifier = Modifier.fillMaxWidth(),
        ) {
            MochiListDisclosure(
                title = "展开 README 摘要",
                subtitle = detail.readme?.path ?: "纯文本安全展示",
                expanded = readmeExpanded,
                onExpandedChange = onReadmeExpandedChange,
                leading = { MochiLucideIcon("book-open", size = 18.dp) },
            ) {
                Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
                    when {
                        readmeLoading -> Text(
                            text = "正在加载 README 摘要…",
                            style = MochiTheme.textStyles.footnote,
                            color = MochiTheme.colorScheme.onSurfaceVariant,
                        )
                        readmeError.isNotBlank() -> Text(
                            text = "加载失败：$readmeError",
                            style = MochiTheme.textStyles.footnote,
                            color = MochiTheme.colorScheme.error,
                        )
                        readmeText != null -> SelectionContainer {
                            Text(
                                text = readmeText,
                                style = MochiTheme.textStyles.footnote,
                                color = MochiTheme.colorScheme.onSurface,
                            )
                        }
                        else -> Text(
                            text = "展开后将加载纯文本摘要。",
                            style = MochiTheme.textStyles.footnote,
                            color = MochiTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }

        if (detail.releases.isNotEmpty()) {
            ReleasesSection(releases = detail.releases, onOpenExternal = onOpenExternal)
        }

        if (content.modelId != null || content.generatedAt != null) {
            Text(
                text = buildString {
                    append("内容由 AI 辅助整理")
                    content.generatedAt?.let { append(" · ${it.take(10)}") }
                    content.confidence.takeIf { it > 0f }?.let { append(" · 置信度 ${"%.0f".format(it * 100)}%") }
                },
                style = MochiTheme.textStyles.labelSmall,
                color = MochiTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 4.dp),
            )
        }
    }
}

@Composable
private fun InfoCard(
    title: String,
    iconName: String,
    content: @Composable () -> Unit,
) {
    val colors = MochiTheme.colorScheme
    MochiSurface(
        modifier = Modifier.fillMaxWidth(),
        shape = MochiRoundedRectangle(20.dp),
        color = colors.surfaceContainerLow,
    ) {
        Column(modifier = Modifier.fillMaxWidth().padding(16.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                MochiLucideIcon(iconName, size = 18.dp, tint = colors.primary)
                Text(
                    text = title,
                    style = MochiTheme.textStyles.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.onSurface,
                )
            }
            Spacer(Modifier.height(10.dp))
            content()
        }
    }
}

@Composable
private fun BulletLine(text: String, iconName: String) {
    val colors = MochiTheme.colorScheme
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Box(modifier = Modifier.padding(top = 3.dp)) {
            MochiLucideIcon(iconName, size = 14.dp, tint = colors.primary)
        }
        Text(
            text = text,
            style = MochiTheme.textStyles.body,
            color = colors.onSurface,
            modifier = Modifier.weight(1f),
        )
    }
}

@Composable
private fun TagFlowRow(labels: List<String>, prefix: String) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            text = prefix,
            style = MochiTheme.textStyles.labelSmall,
            color = MochiTheme.colorScheme.onSurfaceVariant,
        )
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            labels.take(3).forEach { label ->
                TagPill(text = label, modifier = Modifier.weight(1f, fill = false))
            }
        }
        if (labels.size > 3) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                labels.drop(3).take(4).forEach { label ->
                    TagPill(text = label, modifier = Modifier.weight(1f, fill = false))
                }
            }
        }
    }
}

@Composable
private fun ScoresCard(scores: ScoresDto) {
    InfoCard(title = "GitNote 质量评分", iconName = "sliders-horizontal") {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            ScoreBar("综合质量", scores.quality)
            ScoreBar("实用价值", scores.value)
            ScoreBar("人气", scores.popularity)
            ScoreBar("近期活跃", scores.activity)
            ScoreBar("文档呈现", scores.presentation)
        }
    }
}

@Composable
private fun ScoreBar(label: String, value: Float) {
    val colors = MochiTheme.colorScheme
    val clamped = (value / 100f).coerceIn(0f, 1f)
    Column {
        Row(modifier = Modifier.fillMaxWidth()) {
            Text(
                text = label,
                style = MochiTheme.textStyles.footnote,
                color = colors.onSurfaceVariant,
            )
            Spacer(Modifier.weight(1f))
            Text(
                text = "%.0f".format(value),
                style = MochiTheme.textStyles.footnote.copy(fontWeight = FontWeight.Medium),
                color = colors.onSurface,
            )
        }
        Spacer(Modifier.height(4.dp))
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(6.dp)
                .clip(MochiCapsule)
                .background(colors.surfaceContainerHigh),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth(clamped)
                    .height(6.dp)
                    .clip(MochiCapsule)
                    .background(colors.primary),
            )
        }
    }
}

@Composable
private fun ReleasesSection(
    releases: List<ReleaseDto>,
    onOpenExternal: (String?, Boolean) -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            MochiLucideIcon("tag", size = 18.dp, tint = MochiTheme.colorScheme.primary)
            Text(
                text = "近期版本",
                style = MochiTheme.textStyles.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                color = MochiTheme.colorScheme.onSurface,
            )
        }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            releases.take(5).forEach { release ->
                MochiSurface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = MochiRoundedRectangle(16.dp),
                    color = MochiTheme.colorScheme.surfaceContainerLow,
                    onClick = { onOpenExternal(release.htmlUrl, true) },
                ) {
                    Column(modifier = Modifier.fillMaxWidth().padding(12.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                text = release.tag ?: release.name ?: "未命名版本",
                                style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                                color = MochiTheme.colorScheme.onSurface,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            if (release.isPrerelease) {
                                TagPill(text = "预发布")
                            }
                            release.publishedAt?.let { iso ->
                                val relative = TextFormat.relativeTime(iso)
                                if (relative.isNotBlank()) {
                                    Text(
                                        text = relative,
                                        style = MochiTheme.textStyles.labelSmall,
                                        color = MochiTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                        release.bodyExcerpt?.takeIf { it.isNotBlank() }?.let { excerpt ->
                            Spacer(Modifier.height(4.dp))
                            Text(
                                text = TextFormat.excerptLines(excerpt, 160),
                                style = MochiTheme.textStyles.footnote,
                                color = MochiTheme.colorScheme.onSurfaceVariant,
                                maxLines = 3,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SimilarSection(
    items: List<CardDto>,
    onOpenRepo: (String, String, String) -> Unit,
) {
    val colors = MochiTheme.colorScheme
    Column(modifier = Modifier.fillMaxWidth().padding(top = 16.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            MochiLucideIcon("layers", size = 18.dp, tint = colors.primary)
            Text(
                text = "相似项目",
                style = MochiTheme.textStyles.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                color = colors.onSurface,
            )
        }
        Spacer(Modifier.height(10.dp))
        LazyRow(
            contentPadding = PaddingValues(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            items(items = items, key = { it.repoId }) { card ->
                SimilarCard(
                    card = card,
                    onClick = {
                        val parts = card.fullName.split("/")
                        if (parts.size == 2) onOpenRepo(card.repoId, parts[0], parts[1])
                    },
                )
            }
        }
    }
}

@Composable
private fun SimilarCard(card: CardDto, onClick: () -> Unit) {
    val colors = MochiTheme.colorScheme
    val container = LocalAppContainer.current
    val coverShape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp)
    MochiSurface(
        modifier = Modifier
            .width(158.dp)
            .mochiNavSource("card_${card.repoId}", 16.dp, colors.surfaceContainerLow),
        shape = MochiRoundedRectangle(16.dp),
        color = colors.surfaceContainerLow,
        onClick = onClick,
    ) {
        Column {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .aspectRatio(1.4f)
                    .mochiNavSharedElement(key = "cover_${card.repoId}", shape = coverShape)
                    .clip(coverShape),
            ) {
                GeneratedCover(
                    seed = "${card.repoId}|${card.fullName}",
                    label = card.fullName,
                    modifier = Modifier.fillMaxSize(),
                    shape = coverShape,
                )
                val url = container.repository.resolveUrl(card.cover?.url)
                val backendGenerated = card.cover?.storageMode == "generated" || card.cover?.url?.startsWith("/v1/covers/") == true
                if (!backendGenerated && !url.isNullOrBlank()) {
                    AsyncImage(
                        model = url,
                        contentDescription = card.titleZh,
                        modifier = Modifier.fillMaxSize(),
                        contentScale = ContentScale.Crop,
                    )
                }
            }
            Column(modifier = Modifier.padding(10.dp)) {
                Text(
                    text = card.titleZh,
                    style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.onSurface,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(6.dp))
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    MochiLucideIcon("star", size = 12.dp, tint = colors.onSurfaceVariant)
                    Text(
                        text = TextFormat.compactCount(card.stars),
                        style = MochiTheme.textStyles.labelSmall,
                        color = colors.onSurfaceVariant,
                    )
                    Spacer(Modifier.weight(1f))
                    Text(
                        text = card.category,
                        style = MochiTheme.textStyles.labelSmall,
                        color = colors.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

@Composable
private fun BookmarkSheetContent(
    state: DetailUiState,
    onCreateCollection: suspend (String) -> ApiResult<com.gitnote.app.core.model.CollectionDto>,
    onSave: suspend (Set<String>) -> Unit,
    onHide: () -> Unit,
) {
    val toast = LocalToastState.current
    val scope = rememberCoroutineScope()
    var selected by remember { mutableStateOf(state.bookmarkCollectionIds) }
    var initialized by remember { mutableStateOf(false) }
    var showCreateDialog by remember { mutableStateOf(false) }
    var newName by remember { mutableStateOf("") }
    var createError by remember { mutableStateOf("") }
    var saving by remember { mutableStateOf(false) }
    var creating by remember { mutableStateOf(false) }
    val colors = MochiTheme.colorScheme

    LaunchedEffect(state.collections, state.collectionsLoading) {
        if (!initialized && !state.collectionsLoading && state.collections.isNotEmpty()) {
            val validIds = state.collections.map { it.id }.toSet()
            val base = state.bookmarkCollectionIds.filter { it in validIds }.toMutableSet()
            if (base.isEmpty()) {
                state.collections.firstOrNull { it.isDefault }?.let { base.add(it.id) }
            }
            selected = base
            initialized = true
        }
    }

    MochiSheetContent {
        Column(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (state.collectionsLoading && state.collections.isEmpty()) {
                Text(
                    text = "正在加载收藏夹…",
                    style = MochiTheme.textStyles.body,
                    color = colors.onSurfaceVariant,
                )
            } else if (state.collections.isEmpty()) {
                Text(
                    text = "暂时无法加载收藏夹，请检查网络后重试。",
                    style = MochiTheme.textStyles.footnote,
                    color = colors.onSurfaceVariant,
                )
            } else {
                state.collections.forEach { collection ->
                    val checked = collection.id in selected
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(MochiRoundedRectangle(14.dp))
                            .background(colors.surfaceContainerLow)
                            .clickable {
                                selected = if (checked) selected - collection.id else selected + collection.id
                            }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(22.dp)
                                .clip(CircleShape)
                                .background(if (checked) colors.primary else colors.surfaceContainerHigh),
                            contentAlignment = Alignment.Center,
                        ) {
                            if (checked) {
                                MochiLucideIcon("check", size = 14.dp, tint = colors.onPrimary)
                            }
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = collection.name,
                                style = MochiTheme.textStyles.body.copy(fontWeight = FontWeight.Medium),
                                color = colors.onSurface,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = "${collection.repoCount} 个项目",
                                style = MochiTheme.textStyles.labelSmall,
                                color = colors.onSurfaceVariant,
                            )
                        }
                        if (collection.isDefault) {
                            TagPill(text = "默认")
                        }
                    }
                }
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(MochiRoundedRectangle(14.dp))
                    .clickable {
                        newName = ""
                        createError = ""
                        showCreateDialog = true
                    }
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                MochiLucideIcon("plus", size = 18.dp, tint = colors.primary)
                Text(
                    text = "新建收藏夹",
                    style = MochiTheme.textStyles.body.copy(fontWeight = FontWeight.Medium),
                    color = colors.primary,
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                MochiButton(
                    onClick = onHide,
                    modifier = Modifier.weight(1f),
                    style = MochiButtonStyle.Tonal,
                    enabled = !saving,
                ) {
                    Text("取消")
                }
                MochiButton(
                    onClick = {
                        if (saving) return@MochiButton
                        saving = true
                        scope.launch {
                            onSave(selected)
                            saving = false
                        }
                    },
                    modifier = Modifier.weight(1f),
                    enabled = !saving && !state.collectionsLoading,
                ) {
                    Text(if (saving) "保存中…" else if (selected.isEmpty()) "移出收藏" else "保存收藏")
                }
            }
        }
    }

    if (showCreateDialog) {
        MochiDialog(
            visible = true,
            onDismissRequest = { showCreateDialog = false },
            title = "新建收藏夹",
            message = "名称长度 1~30 个字符",
            actions = persistentListOf(
                MochiDialogAction(label = "取消", role = MochiDialogActionRole.Cancel, onClick = { showCreateDialog = false }),
                MochiDialogAction(
                    label = "创建",
                    role = MochiDialogActionRole.Primary,
                    enabled = newName.trim().isNotEmpty() && !creating,
                    onClick = {
                        val name = newName.trim()
                        if (!creating) {
                            creating = true
                            scope.launch {
                                when (val result = onCreateCollection(name)) {
                                    is ApiResult.Success -> {
                                        selected = selected + result.value.id
                                        toast.show("已创建收藏夹「${result.value.name}」")
                                    }
                                    is ApiResult.Failure -> {
                                        createError = result.message
                                        toast.show(result.message)
                                    }
                                }
                                creating = false
                            }
                        }
                    },
                ),
            ),
        ) {
            MochiTextField(
                value = newName,
                onValueChange = {
                    newName = it
                    createError = ""
                },
                placeholder = "收藏夹名称",
                singleLine = true,
                maxLength = 30,
                error = createError.ifBlank { null },
            )
        }
    }
}
