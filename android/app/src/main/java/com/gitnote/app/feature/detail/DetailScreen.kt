package com.gitnote.app.feature.detail

import android.os.SystemClock
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.runtime.saveable.rememberSaveable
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
import androidx.compose.ui.unit.sp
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
import com.gitnote.app.core.markdown.MarkdownLinkText
import com.gitnote.app.core.markdown.buildReleaseNotesAnnotatedString
import com.gitnote.app.core.markdown.releaseNotesIsLong
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.core.model.ContentFeatureDto
import com.gitnote.app.core.model.ImageDto
import com.gitnote.app.core.model.ReleaseDto
import com.gitnote.app.core.model.RepoDetailDto
import com.gitnote.app.core.network.ApiResult
import kotlinx.collections.immutable.persistentListOf
import kotlinx.coroutines.delay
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
    onOpenReadme: (owner: String, name: String) -> Unit,
    listState: LazyListState = rememberLazyListState(),
) {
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
    val bottomInset = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()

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
                listState = listState,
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
                                onOpenImage = { url -> openExternal(url, false) },
                                fromCache = state.fromCache,
                            )
                        }
                        item(key = "detail_header") {
                            DetailHeader(
                                detail = detail,
                                liked = state.liked,
                                followed = state.followed,
                                followPending = state.followPending,
                                onToggleFollow = { vm.toggleFollow() },
                            )
                        }
                        item(key = "detail_sections") {
                            DetailSections(
                                detail = detail,
                                onOpenReadme = onOpenReadme,
                                onOpenExternal = { url, isGithub -> openExternal(url, isGithub) },
                            )
                        }
                        val similarItems = detail.similar.filter { it.repoId != detail.repoId }
                        if (similarItems.isNotEmpty()) {
                            item(key = "detail_similar") {
                                SimilarSection(
                                    items = similarItems,
                                    onOpenRepo = onOpenRepo,
                                )
                            }
                        }
                        item(key = "detail_bottom_space") {
                            Spacer(Modifier.height(112.dp + bottomInset))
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
    onOpenImage: (String) -> Unit,
    fromCache: Boolean,
) {
    val container = LocalAppContainer.current
    val pages: List<ImageDto> = remember(detail.images) {
        if (detail.images.isNotEmpty()) detail.images else listOf(ImageDto(url = "", alt = detail.content.titleZh))
    }
    val pagerState = rememberPagerState(initialPage = 0, pageCount = { pages.size })
    val aspect = remember(pages) { TextFormat.clampDetailAspect(pages.firstOrNull()?.aspectRatio) }
    val shape = MochiRoundedRectangle(22.dp)
    val colors = MochiTheme.colorScheme
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(aspect)
                .clip(shape)
                .background(colors.surfaceContainerHigh),
        ) {
            HorizontalPager(state = pagerState, modifier = Modifier.fillMaxSize()) { pageIndex ->
                val image = pages[pageIndex]
                val url = container.repository.resolveImageUrl(image.url)
                var loaded by remember(url) { mutableStateOf(false) }
                var failed by remember(url) { mutableStateOf(false) }
                LaunchedEffect(url) {
                    if (!url.isNullOrBlank()) {
                        delay(25_000)
                        if (!loaded && !failed) {
                            loaded = false
                            failed = true
                        }
                    }
                }
                val generated = image.storageMode == "generated" || image.url.startsWith("/v1/covers/") || image.url.contains("/v1/covers/")
                val sharedModifier = if (pageIndex == 0) {
                    Modifier.mochiNavSharedElement(key = "cover_${detail.repoId}", shape = shape)
                } else {
                    Modifier
                }
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .then(sharedModifier)
                        .clickable(enabled = !url.isNullOrBlank() && !generated) { url?.let(onOpenImage) },
                    contentAlignment = Alignment.Center,
                ) {
                    GeneratedCover(
                        seed = "${detail.repoId}|${detail.fullName}",
                        label = detail.fullName,
                        modifier = Modifier.fillMaxSize(),
                        shape = shape,
                    )
                    if (!url.isNullOrBlank() && !failed) {
                        val useFit = image.source == "readme" || image.type == "screenshot" || image.type == "demo"
                        if (!loaded) {
                            Text(
                                text = "图片加载中…",
                                style = MochiTheme.textStyles.labelSmall,
                                color = Color.White.copy(alpha = 0.9f),
                                modifier = Modifier
                                    .background(Color.Black.copy(alpha = 0.35f), MochiCapsule)
                                    .padding(horizontal = 10.dp, vertical = 4.dp),
                            )
                        }
                        AsyncImage(
                            model = url,
                            contentDescription = image.alt ?: detail.content.titleZh,
                            modifier = Modifier.fillMaxSize(),
                            contentScale = if (useFit) ContentScale.Fit else ContentScale.Crop,
                            onLoading = { loaded = false },
                            onSuccess = {
                                loaded = true
                                failed = false
                            },
                            onError = {
                                loaded = false
                                failed = true
                            },
                        )
                    } else if (failed) {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                            modifier = Modifier
                                .background(Color.Black.copy(alpha = 0.45f), MochiRoundedRectangle(14.dp))
                                .padding(horizontal = 14.dp, vertical = 10.dp),
                        ) {
                            MochiLucideIcon("image", size = 22.dp, tint = Color.White)
                            Text(
                                text = "图片加载失败，可点击查看原图",
                                style = MochiTheme.textStyles.labelSmall,
                                color = Color.White,
                            )
                        }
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
                            .background(if (active) colors.primary else colors.outlineVariant),
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DetailHeader(
    detail: RepoDetailDto,
    liked: Boolean,
    followed: Boolean,
    followPending: Boolean,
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
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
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
        val tagline = displayTagline(detail)
        if (tagline.isNotBlank()) {
            Spacer(Modifier.height(6.dp))
            Text(
                text = tagline,
                style = MochiTheme.textStyles.body,
                color = colors.onSurfaceVariant,
            )
        }
        Spacer(Modifier.height(8.dp))
        Text(
            text = detail.fullName,
            style = MochiTheme.textStyles.footnote,
            color = colors.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Spacer(Modifier.height(14.dp))
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            StatPair("star", TextFormat.compactCount(stats.stars), "Star")
            StatPair("git-fork", TextFormat.compactCount(stats.forks), "Fork")
            StatPair("code", stats.language?.takeIf { it.isNotBlank() }?.let { TextFormat.languageLabel(it) } ?: "—", "语言")
            StatPair(
                "user",
                if (stats.contributorsCount > 0) TextFormat.compactCount(stats.contributorsCount) else "—",
                "贡献者",
            )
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
                val avatarUrl = LocalAppContainer.current.repository.resolveImageUrl(detail.owner.avatarUrl)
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
                    text = detailLicenseLabel(detail),
                    style = MochiTheme.textStyles.footnote,
                    color = colors.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            MochiButton(
                onClick = onToggleFollow,
                style = if (followed) MochiButtonStyle.Tonal else MochiButtonStyle.Filled,
                enabled = !followPending,
            ) {
                Text(
                    when {
                        followPending -> "处理中…"
                        followed -> "已关注"
                        else -> "关注"
                    },
                )
            }
        }
    }
}

@Composable
private fun StatPair(iconName: String, value: String, label: String, modifier: Modifier = Modifier) {
    val colors = MochiTheme.colorScheme
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            MochiLucideIcon(iconName, size = 14.dp, tint = colors.onSurfaceVariant)
            Text(
                text = value,
                style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                color = colors.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
        }
        Text(
            text = label,
            style = MochiTheme.textStyles.labelSmall,
            color = colors.onSurfaceVariant,
            maxLines = 1,
        )
    }
}

@Composable
private fun DetailSections(
    detail: RepoDetailDto,
    onOpenReadme: (String, String) -> Unit,
    onOpenExternal: (String?, Boolean) -> Unit,
) {
    val content = detail.content
    val legacyTemplate = content.modelId?.contains("template", ignoreCase = true) == true && content.promptVersion != "v2"
    val rulesContent = content.modelId?.startsWith("rules", ignoreCase = true) == true
    val summary = content.summaryZh.trim()
    val reason = if (legacyTemplate || rulesContent) "" else content.reasonZh.trim()
    val introTexts = listOfNotNull(summary.takeIf { it.isNotBlank() }, reason.takeIf { it.isNotBlank() })
    val evidence = if (legacyTemplate || rulesContent) emptyList() else dedupeLines(content.valueEvidence, introTexts)
    val useCases = if (legacyTemplate) emptyList() else dedupeLines(content.useCases, introTexts + evidence)
    val highlights = if (legacyTemplate) emptyList() else dedupeHighlights(content.highlights, introTexts + evidence + useCases)
    val features = if (legacyTemplate) emptyList() else dedupeFeatures(content.features, introTexts + evidence + useCases + highlights.map { "${it.name} ${it.detail}" })
    val usedTagKeys = mutableSetOf(
        normalizeTag(content.category),
        normalizeTag(content.categorySlug),
        normalizeTag(detail.stats.language.orEmpty()),
    )
    val audience = if (legacyTemplate) emptyList() else cleanTags(content.audience, usedTagKeys)
    val techStack = cleanTags(content.techStack, usedTagKeys)
    val topics = cleanTags(content.topics, usedTagKeys)
    val hasIntro = summary.isNotBlank() || reason.isNotBlank() || evidence.isNotEmpty()
    val hasFeatureGroup = highlights.isNotEmpty() || features.isNotEmpty()
    val hasTech = techStack.isNotEmpty() || topics.isNotEmpty() || audience.isNotEmpty() || !detail.stats.pushedAt.isNullOrBlank()

    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        if (hasIntro) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                GroupHeader("项目介绍")
                if (summary.isNotBlank()) {
                    InfoCard(title = "项目简介", iconName = "book-open") {
                        Text(
                            text = summary,
                            style = MochiTheme.textStyles.body.copy(lineHeight = 24.sp),
                            color = MochiTheme.colorScheme.onSurface,
                        )
                        if (useCases.isNotEmpty()) {
                            Spacer(Modifier.height(12.dp))
                            Text(
                                text = "适用场景",
                                style = MochiTheme.textStyles.labelSmall,
                                color = MochiTheme.colorScheme.onSurfaceVariant,
                            )
                            Spacer(Modifier.height(6.dp))
                            FlowRow(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                useCases.forEach { case -> TagPill(text = case) }
                            }
                        }
                    }
                }
                if (reason.isNotBlank() || evidence.isNotEmpty()) {
                    InfoCard(title = "为什么值得看", iconName = "sparkles") {
                        if (reason.isNotBlank()) {
                            Text(
                                text = reason,
                                style = MochiTheme.textStyles.body.copy(fontWeight = FontWeight.Medium, lineHeight = 24.sp),
                                color = MochiTheme.colorScheme.onSurface,
                            )
                        }
                        if (evidence.isNotEmpty()) {
                            if (reason.isNotBlank()) Spacer(Modifier.height(8.dp))
                            evidence.forEach { item -> BulletLine(text = item, iconName = "check") }
                        }
                    }
                }
            }
        }

        if (hasFeatureGroup) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                GroupHeader("项目特色")
                if (highlights.isNotEmpty()) {
                    InfoCard(title = "核心亮点", iconName = "star") {
                        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            highlights.forEach { highlight ->
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    verticalAlignment = Alignment.Top,
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(26.dp)
                                            .clip(MochiRoundedRectangle(9.dp))
                                            .background(MochiTheme.colorScheme.primaryContainer),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        MochiLucideIcon("star", size = 13.dp, tint = MochiTheme.colorScheme.onPrimaryContainer)
                                    }
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = highlight.name,
                                            style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                                            color = MochiTheme.colorScheme.onSurface,
                                        )
                                        if (highlight.detail.isNotBlank()) {
                                            Spacer(Modifier.height(2.dp))
                                            Text(
                                                text = highlight.detail,
                                                style = MochiTheme.textStyles.footnote.copy(lineHeight = 20.sp),
                                                color = MochiTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                if (features.isNotEmpty()) {
                    InfoCard(title = "主要功能", iconName = "layers") {
                        Column {
                            features.forEachIndexed { index, feature ->
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(vertical = 7.dp),
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    verticalAlignment = Alignment.Top,
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .padding(top = 1.dp)
                                            .size(20.dp)
                                            .clip(CircleShape)
                                            .background(MochiTheme.colorScheme.primary.copy(alpha = 0.10f)),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        MochiLucideIcon("check", size = 12.dp, tint = MochiTheme.colorScheme.primary)
                                    }
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = feature.name,
                                            style = MochiTheme.textStyles.body.copy(fontWeight = FontWeight.SemiBold),
                                            color = MochiTheme.colorScheme.onSurface,
                                        )
                                        if (feature.detail.isNotBlank()) {
                                            Spacer(Modifier.height(2.dp))
                                            Text(
                                                text = feature.detail,
                                                style = MochiTheme.textStyles.footnote.copy(lineHeight = 20.sp),
                                                color = MochiTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                    }
                                }
                                if (index != features.lastIndex) {
                                    Box(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(start = 30.dp)
                                            .height(1.dp)
                                            .background(MochiTheme.colorScheme.outlineVariant.copy(alpha = 0.45f)),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        if (hasTech) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                GroupHeader("技术信息")
                InfoCard(title = "技术栈与标签", iconName = "code") {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (techStack.isNotEmpty()) TagFlowRow(labels = techStack, prefix = "技术栈")
                        if (topics.isNotEmpty()) TagFlowRow(labels = topics, prefix = "主题标签")
                        if (audience.isNotEmpty()) TagFlowRow(labels = audience, prefix = "适合人群")
                        val pushedAt = detail.stats.pushedAt
                        if (!pushedAt.isNullOrBlank()) {
                            val date = TextFormat.formatDate(pushedAt)
                            if (date.isNotBlank()) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                ) {
                                    MochiLucideIcon("clock", size = 13.dp, tint = MochiTheme.colorScheme.onSurfaceVariant)
                                    Text(
                                        text = "最近更新于 $date",
                                        style = MochiTheme.textStyles.labelSmall,
                                        color = MochiTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        ReleasesSection(
            detail = detail,
            onOpenExternal = onOpenExternal,
        )

        ReadmeEntry(
            detail = detail,
            onOpenReadme = onOpenReadme,
        )

        if (detail.featuredSources.isNotEmpty()) {
            MochiListSection(
                header = "精选来源收录",
                footer = "该项目被以下外部精选内容收录。这里只保留来源索引与原文链接，项目信息以 GitHub 官方数据为准。",
                modifier = Modifier.fillMaxWidth(),
            ) {
                detail.featuredSources.take(6).forEach { source ->
                    val subtitle = listOfNotNull(
                        source.sourceName.takeIf { it.isNotBlank() },
                        source.issueNumber?.let { "第 $it 期" },
                        source.sourceCategory?.takeIf { it.isNotBlank() },
                    ).joinToString(" · ")
                    MochiListRow(
                        title = source.title.ifBlank { source.sourceName.ifBlank { "精选来源" } },
                        subtitle = subtitle.ifBlank { source.url },
                        leading = { MochiLucideIcon("book-open", size = 18.dp) },
                        chevron = true,
                        onClick = { onOpenExternal(source.url, false) },
                    )
                }
            }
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
                value = detailLicenseLabel(detail).removePrefix("协议 "),
                leading = { MochiLucideIcon("shield", size = 18.dp) },
            )
        }

        if (content.modelId != null || content.generatedAt != null) {
            val modelId = content.modelId.orEmpty()
            val label = when {
                modelId.startsWith("rules") -> "项目介绍由仓库简介与 README 规则整理（不使用 AI）"
                modelId.contains("template", ignoreCase = true) -> "项目介绍由仓库元数据整理（不使用 AI）"
                else -> "项目介绍整理自已发布内容，具体以官方仓库为准"
            }
            Text(
                text = buildString {
                    append(label)
                    content.generatedAt?.let { append(" · ${it.take(10)}") }
                },
                style = MochiTheme.textStyles.labelSmall,
                color = MochiTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 4.dp),
            )
        }
    }
}

@Composable
private fun GroupHeader(title: String, trailing: (@Composable () -> Unit)? = null) {
    val colors = MochiTheme.colorScheme
    Row(
        modifier = Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp, top = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        Box(
            modifier = Modifier
                .width(3.dp)
                .height(15.dp)
                .clip(CircleShape)
                .background(colors.primary),
        )
        Text(
            text = title,
            style = MochiTheme.textStyles.titleMedium.copy(fontWeight = FontWeight.Bold),
            color = colors.onSurface,
        )
        Spacer(Modifier.weight(1f))
        trailing?.invoke()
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
            style = MochiTheme.textStyles.body.copy(lineHeight = 23.sp),
            color = colors.onSurface,
            modifier = Modifier.weight(1f),
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TagFlowRow(labels: List<String>, prefix: String) {
    if (labels.isEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            text = prefix,
            style = MochiTheme.textStyles.labelSmall,
            color = MochiTheme.colorScheme.onSurfaceVariant,
        )
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            labels.forEach { label ->
                TagPill(text = label)
            }
        }
    }
}

@Composable
private fun ReadmeEntry(
    detail: RepoDetailDto,
    onOpenReadme: (String, String) -> Unit,
) {
    val path = detail.readme?.path?.takeIf { it.isNotBlank() } ?: "README.md"
    MochiListSection(
        header = "README 文档",
        footer = "README 在独立页面中完整展示：优先使用仓库自带原生中文，否则默认展示原文；可选使用你配置的 AI 翻译。",
        modifier = Modifier.fillMaxWidth(),
    ) {
        MochiListRow(
            title = "阅读完整 README",
            subtitle = "$path · 支持 Markdown 渲染与中文优先",
            leading = { MochiLucideIcon("book-open", size = 18.dp) },
            chevron = true,
            onClick = {
                val repoName = detail.fullName.substringAfter('/', detail.fullName)
                onOpenReadme(detail.owner.login, repoName)
            },
        )
    }
}

@Composable
private fun ReleasesSection(
    detail: RepoDetailDto,
    onOpenExternal: (String?, Boolean) -> Unit,
) {
    val colors = MochiTheme.colorScheme
    val releases = detail.releases
    val sorted = remember(releases) {
        releases.sortedWith(
            compareBy<ReleaseDto> { it.publishedAt.isNullOrBlank() }
                .thenByDescending { it.publishedAt ?: "" },
        )
    }
    val fallbackLatestTag = remember(sorted) {
        if (sorted.any { it.isLatest }) {
            null
        } else {
            sorted.firstOrNull { !it.isPrerelease && !it.publishedAt.isNullOrBlank() }?.let { it.tag ?: it.name }
        }
    }
    val releasesUrl = "https://github.com/${detail.fullName}/releases"
    var showAllReleases by rememberSaveable { mutableStateOf(false) }
    val visible = if (showAllReleases) sorted else sorted.take(3)
    val fullNameParts = detail.fullName.split("/")
    val owner = fullNameParts.getOrElse(0) { detail.owner.login }
    val repoName = fullNameParts.getOrElse(1) { detail.fullName }

    Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        GroupHeader(title = "近期版本") {
            if (sorted.isNotEmpty()) {
                Text(
                    text = "共 ${sorted.size} 个",
                    style = MochiTheme.textStyles.labelSmall,
                    color = colors.onSurfaceVariant,
                )
            }
        }
        if (sorted.isEmpty()) {
            MochiSurface(
                modifier = Modifier.fillMaxWidth(),
                shape = MochiRoundedRectangle(18.dp),
                color = colors.surfaceContainerLow,
                onClick = { onOpenExternal(releasesUrl, true) },
            ) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        MochiLucideIcon("tag", size = 16.dp, tint = colors.primary)
                        Text(
                            text = "暂无 Release 版本",
                            style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.onSurface,
                        )
                    }
                    Text(
                        text = "该项目尚未发布正式版本，可前往 GitHub 查看仓库动态。",
                        style = MochiTheme.textStyles.footnote,
                        color = colors.onSurfaceVariant,
                    )
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        MochiLucideIcon("git-branch", size = 14.dp, tint = colors.primary)
                        Text(
                            text = "在 GitHub 查看 Releases",
                            style = MochiTheme.textStyles.labelSmall.copy(fontWeight = FontWeight.Medium),
                            color = colors.primary,
                        )
                    }
                }
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                visible.forEach { release ->
                    val tagKey = release.tag ?: release.name
                    val isLatest = release.isLatest || (fallbackLatestTag != null && tagKey == fallbackLatestTag)
                    ReleaseCard(
                        release = release,
                        owner = owner,
                        repo = repoName,
                        branch = detail.defaultBranch ?: "main",
                        isLatest = isLatest,
                        fallbackUrl = release.htmlUrl ?: release.tag?.let { "$releasesUrl/tag/$it" } ?: releasesUrl,
                        onOpenExternal = onOpenExternal,
                    )
                }
            }
            if (sorted.size > 3) {
                Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                    ActionPill(
                        text = if (showAllReleases) "收起版本列表" else "展开全部版本（共 ${sorted.size} 个）",
                        onClick = { showAllReleases = !showAllReleases },
                    )
                }
            }
        }
    }
}

@Composable
private fun ReleaseCard(
    release: ReleaseDto,
    owner: String,
    repo: String,
    branch: String,
    isLatest: Boolean,
    fallbackUrl: String,
    onOpenExternal: (String?, Boolean) -> Unit,
) {
    val colors = MochiTheme.colorScheme
    var bodyExpanded by rememberSaveable(release.tag, release.name) { mutableStateOf(false) }
    val body = release.bodyExcerpt?.trim().orEmpty()
    val isLong = remember(body) { releaseNotesIsLong(body) }
    val annotated = remember(body, owner, repo, branch, colors.primary, colors.surfaceContainerHigh) {
        if (body.isBlank()) {
            null
        } else {
            buildReleaseNotesAnnotatedString(
                markdown = body,
                owner = owner,
                repo = repo,
                branch = branch,
                baseDir = "",
                linkColor = colors.primary,
                codeBackground = colors.surfaceContainerHigh,
            )
        }
    }
    val version = release.tag?.takeIf { it.isNotBlank() }
        ?: release.name?.takeIf { it.isNotBlank() }
        ?: "未命名版本"
    val extraName = release.name?.takeIf { it.isNotBlank() && it != release.tag }

    MochiSurface(
        modifier = Modifier.fillMaxWidth(),
        shape = MochiRoundedRectangle(18.dp),
        color = colors.surfaceContainerLow,
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(14.dp).animateContentSize(),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = version,
                    style = MochiTheme.textStyles.titleMedium.copy(fontWeight = FontWeight.Bold),
                    color = colors.onSurface,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (isLatest) {
                    TagPill(
                        text = "Latest",
                        background = colors.primaryContainer,
                        contentColor = colors.onPrimaryContainer,
                    )
                }
                if (release.isPrerelease) {
                    TagPill(
                        text = "预发布",
                        background = colors.tertiary.copy(alpha = 0.18f),
                        contentColor = colors.onSurface,
                    )
                }
            }
            if (extraName != null) {
                Spacer(Modifier.height(3.dp))
                Text(
                    text = extraName,
                    style = MochiTheme.textStyles.footnote,
                    color = colors.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            release.publishedAt?.let { iso ->
                val absolute = TextFormat.formatDate(iso)
                val relative = TextFormat.relativeTime(iso)
                if (absolute.isNotBlank()) {
                    Spacer(Modifier.height(6.dp))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        MochiLucideIcon("clock", size = 12.dp, tint = colors.onSurfaceVariant)
                        Text(
                            text = if (relative.isNotBlank()) "$absolute · $relative" else absolute,
                            style = MochiTheme.textStyles.labelSmall,
                            color = colors.onSurfaceVariant,
                        )
                    }
                }
            }
            if (annotated != null && annotated.length > 0) {
                Spacer(Modifier.height(10.dp))
                val expanded = !isLong || bodyExpanded
                MarkdownLinkText(
                    annotated = annotated,
                    style = MochiTheme.textStyles.footnote.copy(color = colors.onSurfaceVariant, lineHeight = 21.sp),
                    maxLines = if (expanded) Int.MAX_VALUE else 6,
                    overflow = if (expanded) TextOverflow.Clip else TextOverflow.Ellipsis,
                    onOpenLink = { url -> onOpenExternal(url, false) },
                )
                if (isLong) {
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = if (bodyExpanded) "收起更新说明" else "展开更新说明",
                        style = MochiTheme.textStyles.labelSmall.copy(fontWeight = FontWeight.Medium),
                        color = colors.primary,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable { bodyExpanded = !bodyExpanded }
                            .padding(vertical = 4.dp, horizontal = 2.dp),
                    )
                }
                Spacer(Modifier.height(10.dp))
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(1.dp)
                        .background(colors.outlineVariant.copy(alpha = 0.4f)),
                )
                Spacer(Modifier.height(8.dp))
            } else {
                Spacer(Modifier.height(10.dp))
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(1.dp)
                        .background(colors.outlineVariant.copy(alpha = 0.4f)),
                )
                Spacer(Modifier.height(8.dp))
            }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(8.dp))
                    .clickable { onOpenExternal(fallbackUrl, true) }
                    .padding(vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                MochiLucideIcon("git-branch", size = 14.dp, tint = colors.primary)
                Text(
                    text = "在 GitHub 查看完整 Release",
                    style = MochiTheme.textStyles.labelSmall.copy(fontWeight = FontWeight.Medium),
                    color = colors.primary,
                )
                Spacer(Modifier.weight(1f))
                Text(
                    text = "↗",
                    style = MochiTheme.textStyles.labelSmall,
                    color = colors.primary,
                )
            }
        }
    }
}

@Composable
private fun ActionPill(text: String, onClick: () -> Unit) {
    val colors = MochiTheme.colorScheme
    Text(
        text = text,
        style = MochiTheme.textStyles.labelSmall.copy(fontWeight = FontWeight.Medium),
        color = colors.primary,
        modifier = Modifier
            .clip(MochiCapsule)
            .background(colors.primary.copy(alpha = 0.10f))
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 7.dp),
    )
}

private fun normalizeText(text: String): String = text.trim().lowercase().replace(Regex("\\s+"), " ")

private fun dedupeLines(items: List<String>, alreadyPresent: List<String>): List<String> {
    val existing = alreadyPresent.map { normalizeText(it) }.filter { it.isNotEmpty() }.toMutableList()
    val result = ArrayList<String>()
    for (raw in items) {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) continue
        val normalized = normalizeText(trimmed)
        if (normalized.isEmpty()) continue
        val duplicate = existing.any { known ->
            known == normalized || (normalized.length >= 8 && known.contains(normalized))
        }
        if (duplicate) continue
        existing.add(normalized)
        result.add(trimmed)
    }
    return result
}

private fun dedupeHighlights(
    items: List<ContentFeatureDto>,
    alreadyPresent: List<String>,
): List<ContentFeatureDto> {
    val existing = alreadyPresent.map { normalizeText(it) }.filter { it.isNotEmpty() }.toMutableList()
    val result = ArrayList<ContentFeatureDto>()
    for (raw in items) {
        val name = raw.name.trim()
        val detail = raw.detail.trim()
        if (name.isEmpty() && detail.isEmpty()) continue
        val displayName = name.ifEmpty { detail }
        val displayDetail = if (name.isEmpty()) "" else detail
        val key = normalizeText("$displayName $displayDetail")
        if (key.isEmpty()) continue
        val duplicate = existing.any { known ->
            known == key || (key.length >= 8 && known.contains(key)) || (normalizeText(displayName).length >= 8 && known.contains(normalizeText(displayName)))
        }
        if (duplicate) continue
        existing.add(key)
        result.add(ContentFeatureDto(name = displayName, detail = displayDetail))
    }
    return result
}

private fun dedupeFeatures(
    items: List<ContentFeatureDto>,
    alreadyPresent: List<String>,
): List<ContentFeatureDto> {
    val existing = alreadyPresent.map { normalizeText(it) }.filter { it.isNotEmpty() }.toMutableList()
    val result = ArrayList<ContentFeatureDto>()
    for (feature in items) {
        val name = feature.name.trim()
        val detail = feature.detail.trim()
        if (name.isEmpty() && detail.isEmpty()) continue
        val key = normalizeText("$name $detail")
        if (key.isEmpty()) continue
        val duplicate = existing.any { known -> known == key || (key.length >= 8 && known.contains(key)) }
        if (duplicate) continue
        existing.add(key)
        result.add(feature.copy(name = name.ifEmpty { detail }, detail = if (name.isEmpty()) "" else detail))
    }
    return result
}

private fun normalizeTag(label: String): String = label.trim().lowercase().replace(Regex("[\\s_]+"), "-")

private fun cleanTags(labels: List<String>, usedKeys: MutableSet<String>): List<String> {
    val result = ArrayList<String>()
    for (raw in labels) {
        val label = raw.trim().trimStart('#')
        if (label.isEmpty()) continue
        val key = normalizeTag(label)
        if (key.isEmpty()) continue
        if (usedKeys.add(key)) result.add(label)
    }
    return result
}

private fun displayTagline(detail: RepoDetailDto): String {
    val tagline = detail.content.taglineZh.trim()
    val description = detail.description?.trim().orEmpty()
    if (tagline.length >= 30 && description.length > tagline.length && description.take(tagline.length - 1) == tagline.take(tagline.length - 1)) {
        return if (description.length > 180) description.take(179).trimEnd() + "…" else description
    }
    return tagline
}

private fun detailLicenseLabel(detail: RepoDetailDto): String {
    val spdx = detail.license?.spdxId?.trim().orEmpty()
    if (spdx.isNotEmpty()) return "协议 $spdx"
    val name = detail.license?.name?.trim().orEmpty()
    if (name.isNotEmpty() && !name.equals("Other", ignoreCase = true) && !name.equals("NOASSERTION", ignoreCase = true)) return name
    return "未标注开源协议"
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
                val url = container.repository.resolveImageUrl(card.cover?.url)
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
