package com.gitnote.app.feature.detail

import android.os.SystemClock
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
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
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
import com.gitnote.app.core.markdown.MarkdownParser
import com.gitnote.app.core.markdown.MarkdownRenderer
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.core.model.ImageDto
import com.gitnote.app.core.model.ReadmeDto
import com.gitnote.app.core.model.ReleaseDto
import com.gitnote.app.core.model.RepoDetailDto
import com.gitnote.app.core.model.ScoresDto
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
    var readmeExpanded by rememberSaveable { mutableStateOf(true) }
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

    LaunchedEffect(detail?.repoId) {
        if (detail != null) vm.loadReadme("zh")
    }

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
                                readmeState = state,
                                readmeExpanded = readmeExpanded,
                                onReadmeExpandedChange = { expanded ->
                                    readmeExpanded = expanded
                                    if (expanded) vm.loadReadme()
                                },
                                onReadmeLanguageSelect = { lang -> vm.selectReadmeLanguage(lang) },
                                onReadmeRetry = { vm.retryReadme() },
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
                val url = container.repository.resolveUrl(image.url)
                var loaded by remember(url) { mutableStateOf(false) }
                var failed by remember(url) { mutableStateOf(false) }
                LaunchedEffect(url) {
                    if (!url.isNullOrBlank()) {
                        delay(12_000)
                        if (!loaded) {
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
    readmeState: DetailUiState,
    readmeExpanded: Boolean,
    onReadmeExpandedChange: (Boolean) -> Unit,
    onReadmeLanguageSelect: (String) -> Unit,
    onReadmeRetry: () -> Unit,
    onOpenExternal: (String?, Boolean) -> Unit,
) {
    val content = detail.content
    val summaryNorm = normalizeText(content.summaryZh)
    val reasonNorm = normalizeText(content.reasonZh)
    val introTexts = listOfNotBlank(content.summaryZh, content.reasonZh)
    val valueEvidence = dedupeLines(content.valueEvidence, introTexts)
    val highlights = dedupeLines(content.highlights, introTexts + valueEvidence)
    val useCases = dedupeLines(content.useCases, introTexts + highlights)
    val features = dedupeFeatures(content.features, introTexts + highlights + useCases)
    val usedTagKeys = mutableSetOf(
        normalizeTag(content.category),
        normalizeTag(content.categorySlug),
        normalizeTag(detail.stats.language.orEmpty()),
    )
    val audience = cleanTags(content.audience, usedTagKeys)
    val techStack = cleanTags(content.techStack, usedTagKeys)
    val topics = cleanTags(content.topics, usedTagKeys)

    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        if (content.summaryZh.isNotBlank()) {
            InfoCard(title = "项目简介", iconName = "book-open") {
                Text(
                    text = content.summaryZh,
                    style = MochiTheme.textStyles.body,
                    color = MochiTheme.colorScheme.onSurface,
                )
            }
        }

        if (content.reasonZh.isNotBlank() || valueEvidence.isNotEmpty()) {
            InfoCard(title = "为什么值得看", iconName = "sparkles") {
                if (content.reasonZh.isNotBlank()) {
                    Text(
                        text = content.reasonZh,
                        style = MochiTheme.textStyles.body.copy(fontWeight = FontWeight.Medium),
                        color = MochiTheme.colorScheme.onSurface,
                    )
                }
                if (valueEvidence.isNotEmpty()) {
                    if (content.reasonZh.isNotBlank()) Spacer(Modifier.height(8.dp))
                    valueEvidence.forEach { evidence ->
                        BulletLine(text = evidence, iconName = "check")
                    }
                }
            }
        }

        if (highlights.isNotEmpty()) {
            InfoCard(title = "核心亮点", iconName = "sparkles") {
                highlights.forEach { highlight ->
                    BulletLine(text = highlight, iconName = "check")
                }
            }
        }

        if (features.isNotEmpty()) {
            InfoCard(title = "主要功能", iconName = "layers") {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    features.forEach { feature ->
                        Column {
                            Text(
                                text = feature.name,
                                style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                                color = MochiTheme.colorScheme.onSurface,
                            )
                            if (feature.detail.isNotBlank()) {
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
        }

        if (useCases.isNotEmpty()) {
            InfoCard(title = "适用场景", iconName = "compass") {
                useCases.forEach { useCase ->
                    BulletLine(text = useCase, iconName = "arrow-up-right")
                }
            }
        }

        if (audience.isNotEmpty() || techStack.isNotEmpty() || topics.isNotEmpty()) {
            InfoCard(title = "适合人群与技术栈", iconName = "tag") {
                if (audience.isNotEmpty()) {
                    TagFlowRow(labels = audience, prefix = "适合")
                    if (techStack.isNotEmpty() || topics.isNotEmpty()) Spacer(Modifier.height(10.dp))
                }
                if (techStack.isNotEmpty()) {
                    TagFlowRow(labels = techStack, prefix = "技术")
                    if (topics.isNotEmpty()) Spacer(Modifier.height(10.dp))
                }
                if (topics.isNotEmpty()) {
                    TagFlowRow(labels = topics, prefix = "标签")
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
                value = detailLicenseLabel(detail).removePrefix("协议 "),
                leading = { MochiLucideIcon("shield", size = 18.dp) },
            )
        }

        ReadmeSection(
            detail = detail,
            state = readmeState,
            expanded = readmeExpanded,
            onExpandedChange = onReadmeExpandedChange,
            onLanguageSelect = onReadmeLanguageSelect,
            onRetry = onReadmeRetry,
            onOpenExternal = onOpenExternal,
        )

        ReleasesSection(
            releases = detail.releases,
            fullName = detail.fullName,
            onOpenExternal = onOpenExternal,
        )

        if (content.modelId != null || content.generatedAt != null) {
            Text(
                text = buildString {
                    append("项目简介由 AI 辅助整理")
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

private fun normalizeText(text: String): String = text.trim().lowercase().replace(Regex("\\s+"), " ")

private fun listOfNotBlank(vararg items: String): List<String> = items.map { it.trim() }.filter { it.isNotEmpty() }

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

private fun dedupeFeatures(
    items: List<com.gitnote.app.core.model.ContentFeatureDto>,
    alreadyPresent: List<String>,
): List<com.gitnote.app.core.model.ContentFeatureDto> {
    val existing = alreadyPresent.map { normalizeText(it) }.filter { it.isNotEmpty() }.toMutableList()
    val result = ArrayList<com.gitnote.app.core.model.ContentFeatureDto>()
    for (feature in items) {
        val name = feature.name.trim()
        val detail = feature.detail.trim()
        if (name.isEmpty() && detail.isEmpty()) continue
        val key = normalizeText("$name $detail")
        if (key.isEmpty() || existing.any { it == key }) continue
        existing.add(key)
        result.add(feature.copy(name = name, detail = detail))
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

@Composable
private fun ReadmeSection(
    detail: RepoDetailDto,
    state: DetailUiState,
    expanded: Boolean,
    onExpandedChange: (Boolean) -> Unit,
    onLanguageSelect: (String) -> Unit,
    onRetry: () -> Unit,
    onOpenExternal: (String?, Boolean) -> Unit,
) {
    val readme = state.readme
    val display = readme?.display
    val sourceLabel = readmeSourceBadge(readme, state.readmeRequestedLang)
    val subtitle = buildString {
        append(readme?.path ?: detail.readme?.path ?: "README.md")
        if (sourceLabel.isNotBlank()) append(" · ").append(sourceLabel)
    }
    MochiListSection(
        header = "README 文档",
        footer = "README 是项目仓库中的不可信内容：HTML 标签会被过滤、脚本不会执行。AI 翻译只转换自然语言，代码块、命令、链接地址与图片地址保持原样。",
        modifier = Modifier.fillMaxWidth(),
    ) {
        MochiListDisclosure(
            title = if (expanded) "收起 README 文档" else "展开 README 文档",
            subtitle = subtitle,
            expanded = expanded,
            onExpandedChange = onExpandedChange,
            leading = { MochiLucideIcon("book-open", size = 18.dp) },
        ) {
            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
                if (readme != null) {
                    ReadmeLanguageBar(
                        readme = readme,
                        requestedLang = state.readmeRequestedLang,
                        loading = state.readmeLoading,
                        onLanguageSelect = onLanguageSelect,
                    )
                    Spacer(Modifier.height(10.dp))
                    ReadmeTranslationNotice(
                        readme = readme,
                        loading = state.readmeLoading,
                        error = state.readmeError,
                        onRetry = onRetry,
                    )
                    Spacer(Modifier.height(10.dp))
                    val markdown = readmeMarkdownForDisplay(readme)
                    if (markdown.isBlank()) {
                        Text(
                            text = "该项目暂时没有可展示的 README 内容。",
                            style = MochiTheme.textStyles.footnote,
                            color = MochiTheme.colorScheme.onSurfaceVariant,
                        )
                    } else {
                        ReadmeMarkdownContent(
                            detail = detail,
                            state = state,
                            markdown = markdown,
                            onOpenExternal = onOpenExternal,
                        )
                    }
                } else {
                    when {
                        state.readmeLoading -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            SkeletonBox(modifier = Modifier.fillMaxWidth(0.55f).height(16.dp))
                            SkeletonBox(modifier = Modifier.fillMaxWidth().height(14.dp))
                            SkeletonBox(modifier = Modifier.fillMaxWidth().height(14.dp))
                            SkeletonBox(modifier = Modifier.fillMaxWidth(0.8f).height(14.dp))
                            Text(
                                text = "正在读取 README 并检测语言…",
                                style = MochiTheme.textStyles.footnote,
                                color = MochiTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        state.readmeError.isNotBlank() -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                text = "README 加载失败：${state.readmeError}",
                                style = MochiTheme.textStyles.footnote,
                                color = MochiTheme.colorScheme.error,
                            )
                            ReadmeActionPill(text = "重试", onClick = onRetry)
                        }
                        else -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                text = "展开后将加载完整 README，支持 Markdown 渲染与中文翻译。",
                                style = MochiTheme.textStyles.footnote,
                                color = MochiTheme.colorScheme.onSurfaceVariant,
                            )
                            ReadmeActionPill(text = "加载 README", onClick = { onLanguageSelect(state.readmeRequestedLang) })
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ReadmeLanguageBar(
    readme: ReadmeDto,
    requestedLang: String,
    loading: Boolean,
    onLanguageSelect: (String) -> Unit,
) {
    val colors = MochiTheme.colorScheme
    val sourceLanguage = readme.sourceLanguage.lowercase()
    val hasNativeZh = readme.nativeChinese != null || readme.languages.any { it.source == "native_zh" }
    val hasSeparateOriginal = sourceLanguage.isNotEmpty() && sourceLanguage != "zh"
    if (!hasNativeZh && !hasSeparateOriginal) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            TagPill(
                text = if (readme.display?.source == "native_zh") "中文 · 原生" else "中文",
                background = colors.primaryContainer,
                contentColor = colors.onPrimaryContainer,
            )
            if (readme.display?.partial == true) {
                TagPill(text = "部分翻译", background = colors.tertiary.copy(alpha = 0.18f), contentColor = colors.onSurface)
            }
        }
        return
    }
    if (!hasSeparateOriginal) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            TagPill(text = "中文 · 原生", background = colors.primaryContainer, contentColor = colors.onPrimaryContainer)
        }
        return
    }
    val zhLabel = when {
        readme.display?.source == "native_zh" -> "中文 · 原生"
        readme.display?.source == "ai_translation" && requestedLang == "zh" -> if (readme.display.partial) "中文 · AI 翻译（部分）" else "中文 · AI 翻译"
        readme.display?.source == "original_fallback" && requestedLang == "zh" -> "中文 · 翻译未完成"
        hasNativeZh -> "中文 · 原生"
        else -> "中文 · AI 翻译"
    }
    val originalLabel = if (sourceLanguage == "en") "English 原文" else "原文"
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ReadmeLanguageTab(
            label = zhLabel,
            selected = requestedLang == "zh",
            enabled = !loading,
            onClick = { onLanguageSelect("zh") },
        )
        ReadmeLanguageTab(
            label = originalLabel,
            selected = requestedLang != "zh",
            enabled = !loading,
            onClick = { onLanguageSelect("original") },
        )
    }
}

@Composable
private fun ReadmeLanguageTab(
    label: String,
    selected: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val colors = MochiTheme.colorScheme
    Text(
        text = label,
        style = MochiTheme.textStyles.labelSmall.copy(fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal),
        color = if (selected) colors.onPrimaryContainer else colors.onSurfaceVariant,
        modifier = Modifier
            .clip(MochiCapsule)
            .background(if (selected) colors.primaryContainer else colors.surfaceContainerHigh)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 7.dp),
        maxLines = 1,
    )
}

@Composable
private fun ReadmeTranslationNotice(
    readme: ReadmeDto,
    loading: Boolean,
    error: String,
    onRetry: () -> Unit,
) {
    val colors = MochiTheme.colorScheme
    val display = readme.display
    val translation = readme.translation
    val failed = display?.source == "original_fallback" || display?.source == "fallback_excerpt"
    if (!loading && error.isBlank() && !failed && display?.partial != true && translation?.status != "limited") return
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (loading) {
            Text(
                text = "正在加载 README / 翻译内容…",
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
            )
        }
        if (error.isNotBlank()) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = "刷新失败：$error",
                    style = MochiTheme.textStyles.labelSmall,
                    color = colors.error,
                    modifier = Modifier.weight(1f),
                )
                ReadmeActionPill(text = "重试", onClick = onRetry)
            }
        }
        if (failed && !loading) {
            val message = when (translation?.errorCode) {
                "daily_limit" -> "今日 AI 翻译额度已用完，当前显示原文，可明天再试或手动重试。"
                "ai_quota" -> "AI 翻译服务的今日免费额度已用完，当前显示原文；额度重置后可再次翻译。"
                "translation_disabled" -> "服务端未开启 README 翻译，当前显示原文。"
                "ai_rate_limit" -> "AI 翻译服务暂时限流，当前显示原文。"
                "ai_timeout" -> "AI 翻译超时，当前显示原文。"
                "readme_raw_unavailable" -> "暂时无法获取原始 Markdown，当前仅展示服务端摘要。"
                "ai_balance", "ai_auth" -> "AI 翻译服务暂不可用，当前显示原文。"
                else -> "AI 翻译暂不可用，当前显示原文。"
            }
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(MochiRoundedRectangle(12.dp))
                    .background(colors.tertiary.copy(alpha = 0.12f))
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = message,
                    style = MochiTheme.textStyles.labelSmall,
                    color = colors.onSurface,
                )
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    readme.display?.fallbackReason?.let { reason ->
                        Text(
                            text = "原因：${readmeErrorReasonLabel(reason)}",
                            style = MochiTheme.textStyles.labelSmall,
                            color = colors.onSurfaceVariant,
                            modifier = Modifier.weight(1f),
                        )
                    }
                    if (translation?.retryable != false) {
                        ReadmeActionPill(text = "重试翻译", onClick = onRetry)
                    }
                }
            }
        }
        if (!loading && display?.partial == true) {
            val translated = translation?.chunksTranslated ?: 0
            val total = translation?.chunksTotal ?: 0
            Text(
                text = "长文档已翻译 $translated/$total 段，超出自动翻译上限的段落保留原文。",
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
            )
        }
        if (!loading && translation?.status == "limited" && !failed) {
            Text(
                text = "今日 AI 翻译额度已用完。",
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun ReadmeMarkdownContent(
    detail: RepoDetailDto,
    state: DetailUiState,
    markdown: String,
    onOpenExternal: (String?, Boolean) -> Unit,
) {
    val colors = MochiTheme.colorScheme
    val blockCount = remember(markdown) { MarkdownParser.parse(markdown).size }
    var showAll by remember(markdown) { mutableStateOf(false) }
    val maxBlocks = 16
    val repoName = detail.fullName.substringAfter('/', detail.fullName)
    val branch = state.readme?.branch ?: detail.defaultBranch ?: "main"
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        MarkdownRenderer(
            markdown = markdown,
            owner = detail.owner.login,
            repo = repoName,
            branch = branch,
            onOpenLink = { url -> onOpenExternal(url, false) },
            maxBlocks = if (showAll) null else maxBlocks,
        )
        if (blockCount > maxBlocks) {
            Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                ReadmeActionPill(
                    text = if (showAll) "收起长文档" else "展开全部 README（共 $blockCount 段）",
                    onClick = { showAll = !showAll },
                )
            }
        }
        state.readme?.display?.let { display ->
            if (display.source == "ai_translation") {
                Text(
                    text = buildString {
                        append("当前展示由 ")
                        append(display.modelId?.takeIf { it.isNotBlank() } ?: "AI")
                        append(" 生成的简体中文翻译；代码块、命令与链接保持原样。")
                    },
                    style = MochiTheme.textStyles.labelSmall,
                    color = colors.onSurfaceVariant,
                )
            }
        }
    }
}

private fun readmeErrorReasonLabel(code: String): String = when (code) {
    "ai_quota" -> "AI 翻译免费额度已用尽（Cloudflare Workers AI）"
    "daily_limit" -> "达到 GitNote 每日翻译上限"
    "ai_rate_limit" -> "AI 服务限流"
    "ai_timeout" -> "AI 服务超时"
    "translation_disabled" -> "服务端已关闭 README 翻译"
    "translation_unavailable" -> "服务端未配置翻译模型"
    "readme_raw_unavailable" -> "原始 README 暂不可用"
    "ai_auth" -> "AI 服务鉴权失败"
    "ai_balance" -> "AI 服务余额不足"
    "ai_upstream" -> "AI 上游服务异常"
    "invalid_response" -> "翻译结果校验失败"
    else -> code
}

@Composable
private fun ReadmeActionPill(text: String, onClick: () -> Unit) {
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

private fun readmeSourceBadge(readme: ReadmeDto?, requestedLang: String): String {
    if (readme == null) return ""
    val display = readme.display
    return when (display?.source) {
        "native_zh" -> "原生中文"
        "ai_translation" -> if (display.partial) "AI 翻译（部分）" else "AI 翻译"
        "original_fallback" -> if (requestedLang == "zh") "翻译未完成 · 原文" else "原文"
        "fallback_excerpt" -> "服务端摘要"
        "original" -> if (display.language == "zh") "中文原文" else "原文"
        else -> display?.sourceLabel.orEmpty()
    }
}

private fun readmeMarkdownForDisplay(readme: ReadmeDto): String {
    val displayMarkdown = readme.display?.markdown.orEmpty()
    if (displayMarkdown.isNotBlank()) return displayMarkdown
    if (readme.markdown.isNotBlank()) return readme.markdown
    if (readme.excerpt.isNotBlank()) return readme.excerpt
    return readme.summaryZh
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

private data class ScoreDef(
    val key: String,
    val label: String,
    val value: Float,
    val weightKey: String? = null,
)

@Composable
private fun ScoresCard(scores: ScoresDto) {
    val defs = listOf(
        ScoreDef("quality", "综合质量", scores.quality),
        ScoreDef("value", "实用价值", scores.value, "value"),
        ScoreDef("popularity", "人气", scores.popularity),
        ScoreDef("activity", "近期活跃", scores.activity, "activity"),
        ScoreDef("presentation", "文档呈现", scores.presentation, "presentation"),
    )
    InfoCard(title = "GitNote 质量评分", iconName = "sliders-horizontal") {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            defs.forEach { def ->
                val weight = def.weightKey?.let { scores.weights[it] }?.takeIf { it > 0f }
                ScoreBar(
                    label = def.label,
                    value = def.value,
                    weightLabel = weight?.let { "权重 ${"%.0f".format(it * 100)}%" },
                )
                val explanation = scores.explanations[def.key]
                if (!explanation.isNullOrBlank()) {
                    Text(
                        text = explanation,
                        style = MochiTheme.textStyles.labelSmall,
                        color = MochiTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            if (!scores.formulaNotes.isNullOrBlank()) {
                Text(
                    text = "评分规则：${scores.formulaNotes}",
                    style = MochiTheme.textStyles.labelSmall,
                    color = MochiTheme.colorScheme.onSurfaceVariant,
                )
            }
            Text(
                text = "评分由后端根据公开仓库数据与规则计算，用于辅助发现与比较，不代表项目的绝对质量。",
                style = MochiTheme.textStyles.labelSmall,
                color = MochiTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun ScoreBar(label: String, value: Float, weightLabel: String? = null) {
    val colors = MochiTheme.colorScheme
    val clamped = (value / 100f).coerceIn(0f, 1f)
    Column {
        Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = label,
                style = MochiTheme.textStyles.footnote,
                color = colors.onSurfaceVariant,
            )
            if (!weightLabel.isNullOrBlank()) {
                Spacer(Modifier.width(6.dp))
                Text(
                    text = weightLabel,
                    style = MochiTheme.textStyles.labelSmall,
                    color = colors.onSurfaceVariant.copy(alpha = 0.8f),
                )
            }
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
    fullName: String,
    onOpenExternal: (String?, Boolean) -> Unit,
) {
    val colors = MochiTheme.colorScheme
    val releasesUrl = "https://github.com/$fullName/releases"
    var showAllReleases by rememberSaveable { mutableStateOf(false) }
    val visible = if (showAllReleases) releases else releases.take(3)
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            MochiLucideIcon("tag", size = 18.dp, tint = colors.primary)
            Text(
                text = "近期版本",
                style = MochiTheme.textStyles.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                color = colors.onSurface,
            )
            if (releases.isNotEmpty()) {
                Text(
                    text = "共 ${releases.size} 个",
                    style = MochiTheme.textStyles.labelSmall,
                    color = colors.onSurfaceVariant,
                )
            }
        }
        if (releases.isEmpty()) {
            MochiSurface(
                modifier = Modifier.fillMaxWidth(),
                shape = MochiRoundedRectangle(16.dp),
                color = colors.surfaceContainerLow,
                onClick = { onOpenExternal(releasesUrl, true) },
            ) {
                Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        text = "暂无 Release 版本",
                        style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.onSurface,
                    )
                    Text(
                        text = "该项目还没有发布版本标签，可前往 GitHub 查看提交记录与更新说明。",
                        style = MochiTheme.textStyles.footnote,
                        color = colors.onSurfaceVariant,
                    )
                }
            }
            return@Column
        }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            visible.forEach { release ->
                ReleaseCard(
                    release = release,
                    fallbackUrl = release.htmlUrl ?: release.tag?.let { "$releasesUrl/tag/$it" } ?: releasesUrl,
                    onOpenExternal = onOpenExternal,
                )
            }
        }
        if (releases.size > 3) {
            Spacer(Modifier.height(8.dp))
            Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                ReadmeActionPill(
                    text = if (showAllReleases) "收起版本列表" else "展开全部版本（共 ${releases.size} 个）",
                    onClick = { showAllReleases = !showAllReleases },
                )
            }
        }
    }
}

private fun cleanReleaseBody(raw: String): String {
    if (raw.isBlank()) return ""
    return raw
        .replace(Regex("(?m)^\\s{0,3}#{1,6}\\s*"), "")
        .replace(Regex("\\*\\*(.+?)\\*\\*"), "$1")
        .replace(Regex("__(.+?)__"), "$1")
        .replace(Regex("`([^`]+)`"), "$1")
        .replace(Regex("!\\[[^\\]]*]\\([^)]*\\)"), "")
        .replace(Regex("\\[([^\\]]+)]\\(([^)]+)\\)"), "$1")
        .replace(Regex("(?m)^\\s*[-*+]\\s+"), "• ")
        .replace(Regex("\\n{3,}"), "\n\n")
        .trim()
}

@Composable
private fun ReleaseCard(
    release: ReleaseDto,
    fallbackUrl: String,
    onOpenExternal: (String?, Boolean) -> Unit,
) {
    val colors = MochiTheme.colorScheme
    var bodyExpanded by remember(release.tag, release.name) { mutableStateOf(false) }
    val body = cleanReleaseBody(release.bodyExcerpt?.trim().orEmpty())
    val bodyIsLong = body.length > 160 || body.count { it == '\n' } >= 3
    MochiSurface(
        modifier = Modifier.fillMaxWidth(),
        shape = MochiRoundedRectangle(16.dp),
        color = colors.surfaceContainerLow,
        onClick = { onOpenExternal(fallbackUrl, true) },
    ) {
        Column(modifier = Modifier.fillMaxWidth().padding(12.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = release.tag ?: release.name ?: "未命名版本",
                    style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.onSurface,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (release.isPrerelease) {
                    TagPill(text = "预发布")
                }
            }
            release.name?.takeIf { it.isNotBlank() && it != release.tag }?.let { name ->
                Spacer(Modifier.height(2.dp))
                Text(
                    text = name,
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
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = if (relative.isNotBlank()) "$absolute · $relative" else absolute,
                        style = MochiTheme.textStyles.labelSmall,
                        color = colors.onSurfaceVariant,
                    )
                }
            }
            if (body.isNotBlank()) {
                Spacer(Modifier.height(6.dp))
                Text(
                    text = if (bodyExpanded) body else TextFormat.excerptLines(body, 220),
                    style = MochiTheme.textStyles.footnote,
                    color = colors.onSurfaceVariant,
                    maxLines = if (bodyExpanded) Int.MAX_VALUE else 4,
                    overflow = TextOverflow.Ellipsis,
                )
                if (bodyIsLong) {
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = if (bodyExpanded) "收起更新说明" else "展开更新说明",
                        style = MochiTheme.textStyles.labelSmall,
                        color = colors.primary,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable { bodyExpanded = !bodyExpanded }
                            .padding(vertical = 4.dp, horizontal = 2.dp),
                    )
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
