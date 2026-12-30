package com.gitnote.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import com.gitnote.app.core.common.ExternalLinks
import com.gitnote.app.core.datastore.AppSettings
import com.gitnote.app.core.designsystem.GitNoteTheme
import com.gitnote.app.core.designsystem.LocalAppContainer
import com.gitnote.app.core.designsystem.LocalToastState
import com.gitnote.app.core.designsystem.appViewModel
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.feature.activity.ActivityScreen
import com.gitnote.app.feature.ai.AiSettingsScreen
import com.gitnote.app.feature.bookmarks.BookmarksScreen
import com.gitnote.app.feature.detail.DetailScreen
import com.gitnote.app.feature.detail.ReadmeScreen
import com.gitnote.app.feature.discover.DiscoverScreen
import com.gitnote.app.feature.featured.FeaturedScreen
import com.gitnote.app.feature.feed.FeedScreen
import com.gitnote.app.feature.onboarding.OnboardingScreen
import com.gitnote.app.feature.profile.ProfileScreen
import com.gitnote.app.feature.update.UpdateDialog
import com.gitnote.app.feature.update.UpdateViewModel
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.platform.LocalContext
import kotlinx.collections.immutable.persistentListOf
import kotlinx.coroutines.flow.map
import ui.feice.mochi.basic.MochiTabItem
import ui.feice.mochi.basic.MochiToastHost
import ui.feice.mochi.basic.rememberMochiToastState
import ui.feice.mochi.effect.overscroll.ProvideMochiOverscroll
import ui.feice.mochi.icons.MochiLucideIcon
import ui.feice.mochi.navigation.MochiNavHost
import ui.feice.mochi.navigation.MochiPageTransition
import ui.feice.mochi.navigation.MochiTabScaffold
import ui.feice.mochi.navigation.rememberMochiNavigator
import ui.feice.mochi.navigation.rememberMochiTabScaffoldState
import ui.feice.mochi.theme.MochiTheme
import kotlinx.coroutines.delay
import ui.feice.mochi.utils.mochiEnableEdgeToEdge

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        mochiEnableEdgeToEdge()
        super.onCreate(savedInstanceState)
        val container = (application as GitNoteApplication).container
        setContent { GitNoteApp(container) }
    }
}

@Composable
fun GitNoteApp(container: AppContainer) {
    val settingsFlow = remember { container.settingsStore.flow.map<AppSettings, AppSettings?> { it } }
    val settings by settingsFlow.collectAsStateWithLifecycle(initialValue = null)
    val current = settings
    if (current == null) {
        Box(modifier = Modifier.fillMaxSize().background(Color(0xFFF6F4F0)))
        return
    }
    CompositionLocalProvider(LocalAppContainer provides container) {
        val tabState = rememberMochiTabScaffoldState()
        GitNoteTheme(
            theme = current.theme,
            glassEnabled = current.glassEnabled,
            graphicsMid = current.graphicsMid,
        ) {
            ProvideScopedViewModelStore(scopeKey = current.onboardingCompleted) {
                if (!current.onboardingCompleted) {
                    OnboardingScreen()
                } else {
                    MainRoot(tabState)
                }
            }
        }
    }
}

@Composable
private fun ProvideScopedViewModelStore(scopeKey: Any, content: @Composable () -> Unit) {
    val owner = remember(scopeKey) {
        object : ViewModelStoreOwner {
            override val viewModelStore: ViewModelStore = ViewModelStore()
        }
    }
    DisposableEffect(owner) {
        onDispose { owner.viewModelStore.clear() }
    }
    CompositionLocalProvider(LocalViewModelStoreOwner provides owner) {
        content()
    }
}

private fun titleForRoute(route: String): String = when {
    route == "home" -> "首页"
    route.startsWith("repo/") -> "项目详情"
    route.startsWith("readme/") -> "README"
    route == "ai-settings" -> "AI 设置"
    route == "featured" -> "精选月刊"
    else -> "GitNote"
}

@Composable
private fun MainRoot(tabState: ui.feice.mochi.navigation.MochiTabScaffoldState) {
    val nav = rememberMochiNavigator("home")
    val toast = rememberMochiToastState()
    val context = LocalContext.current
    val detailScrollStates = remember { mutableMapOf<String, androidx.compose.foundation.lazy.LazyListState>() }
    val updateVm = appViewModel<UpdateViewModel> {
        UpdateViewModel(it.repository, it.appUpdateManager, it.settingsStore)
    }
    val updateState by updateVm.state.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) {
        updateVm.autoCheck()
    }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        updateVm.onAppResumed()
    }
    LaunchedEffect(Unit) {
        updateVm.messages.collect { message -> toast.show(message) }
    }
    val colors = MochiTheme.colorScheme
    ProvideMochiOverscroll {
        CompositionLocalProvider(LocalToastState provides toast) {
            MochiNavHost(nav, modifier = Modifier.fillMaxSize().background(colors.background)) { route ->
                when {
                    route.startsWith("repo/") -> {
                        val parts = route.split("/")
                        if (parts.size >= 4) {
                            val scrollState = remember(route) {
                                detailScrollStates.getOrPut(route) { androidx.compose.foundation.lazy.LazyListState() }
                            }
                            DetailScreen(
                                repoId = parts[1],
                                owner = parts[2],
                                name = parts[3],
                                titleForRoute = ::titleForRoute,
                                onOpenRepo = { repoId, owner, name ->
                                    nav.push("repo/$repoId/$owner/$name")
                                },
                                onOpenReadme = { owner, name ->
                                    nav.push("readme/$owner/$name")
                                },
                                listState = scrollState,
                            )
                        }
                    }
                    route.startsWith("readme/") -> {
                        val parts = route.split("/")
                        if (parts.size >= 3) {
                            ReadmeScreen(
                                owner = parts[1],
                                name = parts[2],
                                titleForRoute = ::titleForRoute,
                                onOpenAiSettings = { nav.push("ai-settings") },
                            )
                        }
                    }
                    route == "ai-settings" -> {
                        AiSettingsScreen(titleForRoute = ::titleForRoute)
                    }
                    route == "featured" -> {
                        FeaturedScreen(
                            titleForRoute = ::titleForRoute,
                            onOpenDetail = { card ->
                                val parts = card.fullName.split("/")
                                if (parts.size == 2) {
                                    nav.push("repo/${card.repoId}/${parts[0]}/${parts[1]}", from = "card_${card.repoId}")
                                }
                            },
                        )
                    }
                    else -> HomeTabs(nav = nav, tabState = tabState)
                }
            }
            if (updateState.dialogVisible && updateState.info != null) {
                UpdateDialog(
                    state = updateState,
                    onDismiss = updateVm::dismissDialog,
                    onUpdate = updateVm::startDownload,
                    onCancelDownload = updateVm::cancelDownload,
                    onInstall = updateVm::installUpdate,
                    onRetry = updateVm::startDownload,
                    onOpenBrowser = {
                        val info = updateState.info
                        val url = info?.apkFallbackUrl?.takeIf { it.isNotBlank() } ?: info?.releaseUrl
                        if (!ExternalLinks.openUrl(context, url)) {
                            toast.show("无法打开浏览器，请稍后重试")
                        }
                    },
                )
            }
            MochiToastHost(toast)
        }
    }
}

@Composable
private fun HomeTabs(
    nav: ui.feice.mochi.navigation.MochiNavigator,
    tabState: ui.feice.mochi.navigation.MochiTabScaffoldState,
) {
    val selectedTab = tabState.selectedIndex
    var featuredOpening by remember { mutableStateOf(false) }
    LaunchedEffect(featuredOpening) {
        if (featuredOpening) {
            delay(700)
            featuredOpening = false
        }
    }
    val tabs = remember {
        persistentListOf(
            MochiTabItem(label = "首页", icon = { tint -> MochiLucideIcon("house", tint = tint) }),
            MochiTabItem(label = "发现", icon = { tint -> MochiLucideIcon("compass", tint = tint) }),
            MochiTabItem(label = "收藏", icon = { tint -> MochiLucideIcon("bookmark", tint = tint) }),
            MochiTabItem(label = "动态", icon = { tint -> MochiLucideIcon("bell", tint = tint) }),
            MochiTabItem(label = "我的", icon = { tint -> MochiLucideIcon("user", tint = tint) }),
        )
    }

    fun openDetail(card: CardDto) {
        val parts = card.fullName.split("/")
        if (parts.size == 2) {
            nav.push("repo/${card.repoId}/${parts[0]}/${parts[1]}", from = "card_${card.repoId}")
        }
    }

    MochiTabScaffold(
        items = tabs,
        state = tabState,
        collapseOnScroll = false,
        modifier = Modifier.fillMaxSize(),
    ) { index ->
        when (index) {
            0 -> FeedScreen(
                onOpenDetail = { card, _ -> openDetail(card) },
            )
            1 -> DiscoverScreen(
                onOpenDetail = { card, _ -> openDetail(card) },
                onOpenFeatured = {
                    if (!featuredOpening) {
                        featuredOpening = true
                        nav.push("featured", MochiPageTransition.MochiDepthPush)
                    }
                },
            )
            2 -> BookmarksScreen(
                isActive = selectedTab == 2,
                onOpenDetail = { card, _ -> openDetail(card) },
                onGoDiscover = { tabState.select(1) },
            )
            3 -> ActivityScreen(
                isActive = selectedTab == 3,
                onOpenDetail = { card, _ -> openDetail(card) },
                onGoFeed = { tabState.select(0) },
            )
            else -> ProfileScreen(
                isActive = selectedTab == 4,
                onOpenRepo = { repoId, owner, name ->
                    nav.push("repo/$repoId/$owner/$name", MochiPageTransition.MochiDepthPush)
                },
                onOpenAiSettings = { nav.push("ai-settings") },
            )
        }
    }
}
