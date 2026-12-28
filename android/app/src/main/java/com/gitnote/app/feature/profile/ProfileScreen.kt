package com.gitnote.app.feature.profile

import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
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
import coil3.SingletonImageLoader
import com.gitnote.app.BuildConfig
import com.gitnote.app.core.common.TextFormat
import com.gitnote.app.core.designsystem.GlassWarningDialog
import com.gitnote.app.core.designsystem.LocalAppContainer
import com.gitnote.app.core.designsystem.LocalToastState
import com.gitnote.app.core.designsystem.appViewModel
import com.gitnote.app.core.designsystem.rememberIsLowRamDevice
import com.gitnote.app.core.model.CategoryDto
import com.gitnote.app.core.model.WeightsDto
import com.gitnote.app.core.network.ApiResult
import com.gitnote.app.core.update.UpdateVersion
import com.gitnote.app.feature.update.UpdatePhase
import com.gitnote.app.feature.update.UpdateViewModel
import kotlinx.collections.immutable.persistentListOf
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import ui.feice.mochi.basic.MochiButton
import ui.feice.mochi.basic.MochiButtonStyle
import ui.feice.mochi.basic.MochiChip
import ui.feice.mochi.basic.MochiChipGroup
import ui.feice.mochi.basic.MochiDialog
import ui.feice.mochi.basic.MochiDialogAction
import ui.feice.mochi.basic.MochiDialogActionRole
import ui.feice.mochi.basic.MochiSegmentedControl
import ui.feice.mochi.basic.MochiSheet
import ui.feice.mochi.basic.MochiSheetContent
import ui.feice.mochi.basic.MochiSheetHeader
import ui.feice.mochi.basic.MochiSurface
import ui.feice.mochi.basic.MochiSwitch
import ui.feice.mochi.basic.MochiTextField
import ui.feice.mochi.basic.Text
import ui.feice.mochi.basic.mochiSheetBackdrop
import ui.feice.mochi.basic.rememberMochiSheetState
import ui.feice.mochi.icons.MochiLucideIcon
import ui.feice.mochi.list.MochiListRow
import ui.feice.mochi.list.MochiListSection
import ui.feice.mochi.list.MochiListSliderRow
import ui.feice.mochi.navigation.MochiLargeTitleScaffold
import ui.feice.mochi.navigation.MochiTabScaffoldDefaults
import ui.feice.mochi.shape.MochiRoundedRectangle
import ui.feice.mochi.theme.MochiTheme
import kotlin.math.roundToInt

@Composable
fun ProfileScreen(
    isActive: Boolean,
    onOpenRepo: (repoId: String, owner: String, name: String) -> Unit,
) {
    val vm = appViewModel<ProfileViewModel> {
        ProfileViewModel(it.repository, it.settingsStore)
    }
    val state by vm.state.collectAsStateWithLifecycle()
    val settings by vm.settings.collectAsStateWithLifecycle()
    val updateVm = appViewModel<UpdateViewModel> {
        UpdateViewModel(it.repository, it.appUpdateManager, it.settingsStore)
    }
    val updateState by updateVm.state.collectAsStateWithLifecycle()
    val toast = LocalToastState.current
    val colors = MochiTheme.colorScheme
    val context = LocalContext.current
    val bottomPadding = MochiTabScaffoldDefaults.contentBottomPadding()
    val lowRam = rememberIsLowRamDevice()
    val sheet = rememberMochiSheetState()
    val scope = rememberCoroutineScope()

    var showGlassWarning by remember { mutableStateOf(false) }
    var showEditNameDialog by remember { mutableStateOf(false) }
    var showClearCacheDialog by remember { mutableStateOf(false) }
    var showDeleteAllDialog by remember { mutableStateOf(false) }
    var showAboutDialog by remember { mutableStateOf(false) }
    var showApiDialog by remember { mutableStateOf(false) }
    var showAiKeyDialog by remember { mutableStateOf(false) }
    var nameInput by remember { mutableStateOf("") }
    var aiKeyInput by remember { mutableStateOf("") }
    var apiInput by remember { mutableStateOf("") }
    var sheetMode by remember { mutableStateOf("") }
    var sheetToken by remember { mutableIntStateOf(0) }
    var showSheet by remember { mutableStateOf(false) }
    var pendingOpen by remember { mutableStateOf<Triple<String, String, String>?>(null) }

    LaunchedEffect(Unit) {
        vm.messages.collect { message -> toast.show(message) }
    }
    LaunchedEffect(isActive) {
        if (isActive) vm.refresh()
    }

    val currentTheme = settings?.theme ?: "system"
    val glassEnabled = settings?.glassEnabled ?: false
    val graphicsMid = settings?.graphicsMid ?: false
    val analyticsEnabled = settings?.analyticsEnabled ?: false
    val personalizedEnabled = settings?.personalizedEnabled ?: true
    val displayName = state.me?.displayName?.ifBlank { "访客" } ?: "访客"
    val meStats = state.me?.stats
    val currentBase = if (BuildConfig.ALLOW_API_BASE_OVERRIDE) {
        settings?.apiBaseUrlOverride?.takeIf { it.isNotBlank() } ?: BuildConfig.API_BASE_URL
    } else {
        BuildConfig.API_BASE_URL
    }

    fun clearImageCaches() {
        runCatching {
            val loader = SingletonImageLoader.get(context)
            loader.memoryCache?.clear()
            loader.diskCache?.clear()
        }
    }

    fun openSheet(mode: String) {
        sheetMode = mode
        sheetToken++
        showSheet = true
        scope.launch { sheet.show() }
    }

    Box(modifier = Modifier.fillMaxSize().mochiSheetBackdrop(sheet)) {
        MochiLargeTitleScaffold(
            title = "我的",
            scrollState = rememberScrollState(),
            modifier = Modifier.fillMaxSize(),
        ) {
            ProfileHeaderCard(
                displayName = displayName,
                meStats = meStats,
                onEditName = {
                    nameInput = displayName
                    showEditNameDialog = true
                },
            )

            MochiListSection(header = "外观与效果", modifier = Modifier.padding(horizontal = 16.dp)) {
                MochiListRow(
                    title = "主题",
                    leading = { MochiLucideIcon("palette", size = 18.dp) },
                    trailing = {
                        MochiSegmentedControl(
                            selectedIndex = when (currentTheme) {
                                "light" -> 1
                                "dark" -> 2
                                else -> 0
                            },
                            onSelect = { index ->
                                vm.setTheme(
                                    when (index) {
                                        1 -> "light"
                                        2 -> "dark"
                                        else -> "system"
                                    },
                                )
                            },
                            items = persistentListOf("系统", "浅色", "深色"),
                            modifier = Modifier.width(168.dp),
                        )
                    },
                )
                MochiListRow(
                    title = "玻璃效果",
                    subtitle = if (lowRam) "检测到低端设备，开启后可能出现卡顿与耗电增加" else "模糊与折射材质，更耗电",
                    leading = { MochiLucideIcon("sparkles", size = 18.dp) },
                    trailing = {
                        MochiSwitch(
                            checked = glassEnabled,
                            onCheckedChange = { want ->
                                if (want) showGlassWarning = true else vm.setGlassEnabled(false)
                            },
                        )
                    },
                )
                MochiListRow(
                    title = "省电图形模式",
                    subtitle = "关闭部分模糊与阴影，低端设备更流畅",
                    leading = { MochiLucideIcon("layers", size = 18.dp) },
                    trailing = {
                        MochiSwitch(
                            checked = graphicsMid,
                            onCheckedChange = { vm.setGraphicsMid(it) },
                        )
                    },
                )
            }

            MochiListSection(header = "隐私与数据", modifier = Modifier.padding(horizontal = 16.dp)) {
                MochiListRow(
                    title = "匿名使用统计",
                    subtitle = "上报曝光与点击事件用于改进推荐，可随时关闭；关闭会清除待上报队列",
                    leading = { MochiLucideIcon("shield", size = 18.dp) },
                    trailing = {
                        MochiSwitch(
                            checked = analyticsEnabled,
                            onCheckedChange = { vm.setAnalytics(it) },
                        )
                    },
                )
                MochiListRow(
                    title = "个性化推荐",
                    subtitle = "结合你的兴趣分类与行为优化推荐排序",
                    leading = { MochiLucideIcon("sliders-horizontal", size = 18.dp) },
                    trailing = {
                        MochiSwitch(
                            checked = personalizedEnabled,
                            onCheckedChange = { vm.setPersonalized(it) },
                        )
                    },
                )
                MochiListRow(
                    title = "兴趣与偏好",
                    subtitle = "调整兴趣权重与感兴趣的分类",
                    leading = { MochiLucideIcon("tag", size = 18.dp) },
                    chevron = true,
                    onClick = {
                        vm.refresh()
                        openSheet("prefs")
                    },
                )
                MochiListRow(
                    title = "浏览历史",
                    value = "${state.history.size} 条",
                    leading = { MochiLucideIcon("clock", size = 18.dp) },
                    chevron = true,
                    onClick = { openSheet("history") },
                )
                MochiListRow(
                    title = "清除本地缓存",
                    subtitle = "清空封面与内容缓存，保留账号、收藏与历史",
                    leading = { MochiLucideIcon("rotate-ccw", size = 18.dp) },
                    chevron = true,
                    onClick = { showClearCacheDialog = true },
                )
                MochiListRow(
                    title = "清除全部个人数据",
                    subtitle = "删除匿名账号、收藏、历史与本地数据，不可恢复",
                    leading = { MochiLucideIcon("trash", size = 18.dp) },
                    destructive = true,
                    chevron = true,
                    onClick = { showDeleteAllDialog = true },
                )
            }

            val aiKey = state.aiKey
            val aiKeySubtitle = when {
                state.aiKeySaving -> "正在验证并保存 API Key…"
                state.aiKeyLoading && aiKey == null -> "正在读取配置…"
                aiKey == null -> "配置自己的免费翻译 API Key"
                aiKey.status == "invalid" -> "API Key 已失效，点击重新配置"
                aiKey.configured -> "已配置${aiKey.keyHint?.let { "（尾号 ${it.takeLast(4)}）" } ?: ""} · 仅用于免费翻译模型"
                else -> "未配置 · 可使用自己的免费翻译额度"
            }
            MochiListSection(
                header = "AI 与翻译",
                footer = "配置你自己的硅基流动 API Key 后，中文 README 翻译会优先使用你的免费模型额度。Key 仅以加密形式保存在服务端，不写入本机。",
                modifier = Modifier.padding(horizontal = 16.dp),
            ) {
                MochiListRow(
                    title = "我的翻译 API Key",
                    subtitle = aiKeySubtitle,
                    leading = { MochiLucideIcon("sparkles", size = 18.dp) },
                    chevron = true,
                    onClick = {
                        aiKeyInput = ""
                        showAiKeyDialog = true
                        vm.refreshAiKeyStatus()
                    },
                )
            }

            MochiListSection(header = "关于", modifier = Modifier.padding(horizontal = 16.dp)) {
                val updateInfo = updateState.info
                val hasNewVersion = updateInfo != null && UpdateVersion.isNewer(BuildConfig.VERSION_CODE.toLong(), updateInfo.latestVersionCode)
                val updateSubtitle = when {
                    updateState.phase == UpdatePhase.CHECKING -> "正在检查更新…"
                    hasNewVersion -> updateInfo?.let { info -> when (updateState.phase) {
                        UpdatePhase.DOWNLOADING, UpdatePhase.VERIFYING -> "正在下载 ${info.latestVersionName} ${updateState.progress}%"
                        UpdatePhase.READY, UpdatePhase.NEED_PERMISSION, UpdatePhase.INSTALLING -> "新版本 ${info.latestVersionName} 已下载，等待安装"
                        UpdatePhase.FAILED -> "新版本 ${info.latestVersionName} 更新未完成"
                        else -> "发现新版本 ${info.latestVersionName}"
                    } } ?: "点击检查更新"
                    updateState.phase == UpdatePhase.UP_TO_DATE -> "已是最新版本"
                    updateState.phase == UpdatePhase.FAILED -> "检查失败，点击重试"
                    else -> "当前版本 ${BuildConfig.VERSION_NAME}"
                }
                MochiListRow(
                    title = "检查更新",
                    subtitle = updateSubtitle,
                    leading = { MochiLucideIcon("rotate-ccw", size = 18.dp) },
                    chevron = true,
                    onClick = {
                        if (hasNewVersion) updateVm.showDialog() else updateVm.checkForUpdate()
                    },
                )
                MochiListRow(
                    title = "关于与开源许可",
                    subtitle = "GitNote ${BuildConfig.VERSION_NAME}",
                    leading = { MochiLucideIcon("info", size = 18.dp) },
                    chevron = true,
                    onClick = { showAboutDialog = true },
                )
            }

            if (BuildConfig.ALLOW_API_BASE_OVERRIDE) {
                MochiListSection(
                    header = "开发者选项",
                    footer = "仅内部测试包可见。API 地址只用于连接你的后端，不会写入任何服务端密钥。",
                    modifier = Modifier.padding(horizontal = 16.dp),
                ) {
                    MochiListRow(
                        title = "API 地址",
                        subtitle = currentBase,
                        leading = { MochiLucideIcon("globe", size = 18.dp) },
                        chevron = true,
                        onClick = {
                            apiInput = settings?.apiBaseUrlOverride.orEmpty()
                            showApiDialog = true
                        },
                    )
                    MochiListRow(
                        title = "重新观看引导",
                        subtitle = "重新选择隐私偏好与兴趣分类",
                        leading = { MochiLucideIcon("rotate-ccw", size = 18.dp) },
                        chevron = true,
                        onClick = {
                            scope.launch {
                                vm.resetOnboarding()
                                toast.show("将重新进入引导页")
                            }
                        },
                    )
                }
            }

            Spacer(Modifier.height(bottomPadding + 24.dp))
        }

        MochiSheet(
            state = sheet,
            hideNavigationBar = false,
            onDismiss = {
                showSheet = false
                val pending = pendingOpen
                pendingOpen = null
                if (pending != null) {
                    scope.launch {
                        delay(250)
                        onOpenRepo(pending.first, pending.second, pending.third)
                    }
                }
            },
        ) {
            MochiSheetHeader(title = if (sheetMode == "prefs") "兴趣与偏好" else "浏览历史")
            if (showSheet) {
                key(sheetToken) {
                    when (sheetMode) {
                        "prefs" -> PreferencesSheetContent(
                            initialWeights = settings?.weights ?: WeightsDto(),
                            initialTopics = settings?.onboardingTopics.orEmpty(),
                            categories = state.categories,
                            onDismiss = {
                                sheet.hide()
                            },
                            onSave = { weights, topics ->
                                scope.launch {
                                    when (val result = vm.savePreferences(weights, topics)) {
                                        is ApiResult.Success -> {
                                            toast.show("偏好已保存")
                                            sheet.hide()
                                        }
                                        is ApiResult.Failure -> toast.show(result.message)
                                    }
                                }
                            },
                        )
                        "history" -> HistorySheetContent(
                            entries = state.history,
                            onDelete = { repoId -> vm.deleteHistory(repoId) },
                            onClear = { vm.clearHistory() },
                            onOpen = { repoId, owner, name ->
                                pendingOpen = Triple(repoId, owner, name)
                                sheet.hide()
                            },
                            onDismiss = {
                                sheet.hide()
                            },
                        )
                    }
                }
            }
        }
    }

    GlassWarningDialog(
        visible = showGlassWarning,
        onConfirm = {
            showGlassWarning = false
            vm.setGlassEnabled(true)
        },
        onDismiss = { showGlassWarning = false },
    )

    if (showEditNameDialog) {
        MochiDialog(
            visible = true,
            onDismissRequest = { showEditNameDialog = false },
            title = "修改昵称",
            message = "昵称仅保存在匿名档案中，长度 1~24 个字符",
            actions = persistentListOf(
                MochiDialogAction(
                    label = "取消",
                    role = MochiDialogActionRole.Cancel,
                    onClick = { showEditNameDialog = false },
                ),
                MochiDialogAction(
                    label = "保存",
                    role = MochiDialogActionRole.Primary,
                    enabled = nameInput.trim().isNotEmpty(),
                    onClick = {
                        val next = nameInput.trim()
                        showEditNameDialog = false
                        if (next.isNotEmpty()) vm.updateDisplayName(next)
                    },
                ),
            ),
        ) {
            MochiTextField(
                value = nameInput,
                onValueChange = { nameInput = it },
                placeholder = "输入昵称",
                singleLine = true,
                maxLength = 24,
            )
        }
    }

    if (showClearCacheDialog) {
        MochiDialog(
            visible = true,
            onDismissRequest = { showClearCacheDialog = false },
            title = "清除本地缓存？",
            message = "将删除已缓存的封面图片与项目详情，下次打开需要重新联网加载。账号、收藏、历史与待上报事件不会受影响。",
            actions = persistentListOf(
                MochiDialogAction(
                    label = "取消",
                    role = MochiDialogActionRole.Cancel,
                    onClick = { showClearCacheDialog = false },
                ),
                MochiDialogAction(
                    label = "清除缓存",
                    role = MochiDialogActionRole.Primary,
                    onClick = {
                        showClearCacheDialog = false
                        scope.launch {
                            clearImageCaches()
                            vm.clearLocalCache()
                        }
                    },
                ),
            ),
        )
    }

    if (showDeleteAllDialog) {
        MochiDialog(
            visible = true,
            onDismissRequest = { showDeleteAllDialog = false },
            title = "清除全部个人数据？",
            message = "这会删除你的匿名账号、收藏夹、喜欢、关注、偏好、浏览历史与全部本地缓存，且无法恢复。",
            actions = persistentListOf(
                MochiDialogAction(
                    label = "取消",
                    role = MochiDialogActionRole.Cancel,
                    onClick = { showDeleteAllDialog = false },
                ),
                MochiDialogAction(
                    label = "删除全部数据",
                    role = MochiDialogActionRole.Destructive,
                    onClick = {
                        showDeleteAllDialog = false
                        scope.launch {
                            when (val result = vm.deleteAllPersonalData()) {
                                is ApiResult.Success -> {
                                    clearImageCaches()
                                    toast.show("已清除全部个人数据")
                                }
                                is ApiResult.Failure -> toast.show("删除失败：${result.message}")
                            }
                        }
                    },
                ),
            ),
        )
    }

    if (showAiKeyDialog) {
        val aiKey = state.aiKey
        val canSave = (aiKey?.encryptionReady ?: true) && aiKeyInput.trim().length >= 20 && !state.aiKeySaving
        val statusLine = when {
            aiKey == null -> if (state.aiKeyLoading) "正在读取当前配置…" else "尚未读取到配置状态，可直接填写并保存。"
            aiKey.status == "invalid" -> "当前 API Key 已失效${aiKey.keyHint?.let { "（尾号 ${it.takeLast(4)}）" } ?: ""}，请重新填写。"
            aiKey.configured -> "已配置 API Key${aiKey.keyHint?.let { "（尾号 ${it.takeLast(4)}）" } ?: ""}。输入新的 Key 可覆盖保存。"
            else -> "尚未配置 API Key。"
        }
        val encryptionLine = if (aiKey != null && !aiKey.encryptionReady) "\n服务端暂未开启加密存储，暂时无法保存。" else ""
        val limitLine = aiKey?.let {
            "\n\n安全说明：Key 仅通过 HTTPS 发送到服务端并加密保存，不会写入本机或日志；仅用于免费翻译模型，每天最多 ${it.dailyRequestLimit} 次、${it.dailyTokenLimit} tokens。"
        } ?: "\n\n安全说明：Key 仅通过 HTTPS 发送到服务端并加密保存，不会写入本机或日志；仅用于免费翻译模型。"
        val actions = buildList {
            add(
                MochiDialogAction(
                    label = "取消",
                    role = MochiDialogActionRole.Cancel,
                    onClick = {
                        showAiKeyDialog = false
                        aiKeyInput = ""
                    },
                ),
            )
            if (aiKey?.configured == true) {
                add(
                    MochiDialogAction(
                        label = "删除 Key",
                        role = MochiDialogActionRole.Destructive,
                        enabled = !state.aiKeySaving,
                        onClick = {
                            showAiKeyDialog = false
                            aiKeyInput = ""
                            scope.launch {
                                when (val result = vm.deleteAiKey()) {
                                    is ApiResult.Success -> toast.show("已删除我的 API Key")
                                    is ApiResult.Failure -> toast.show("删除失败：${result.message}")
                                }
                            }
                        },
                    ),
                )
            }
            add(
                MochiDialogAction(
                    label = if (state.aiKeySaving) "验证中…" else "保存并验证",
                    role = MochiDialogActionRole.Primary,
                    enabled = canSave,
                    onClick = {
                        val candidate = aiKeyInput.trim()
                        aiKeyInput = ""
                        showAiKeyDialog = false
                        scope.launch {
                            when (val result = vm.saveAiKey(candidate)) {
                                is ApiResult.Success -> toast.show("我的 API Key 已保存并验证")
                                is ApiResult.Failure -> toast.show("保存失败：${result.message}")
                            }
                        }
                    },
                ),
            )
        }
        MochiDialog(
            visible = true,
            onDismissRequest = {
                if (!state.aiKeySaving) {
                    showAiKeyDialog = false
                    aiKeyInput = ""
                }
            },
            title = "我的翻译 API Key",
            message = statusLine + encryptionLine + limitLine,
            actions = persistentListOf(*actions.toTypedArray()),
        ) {
            MochiTextField(
                value = aiKeyInput,
                onValueChange = { aiKeyInput = it },
                placeholder = "粘贴硅基流动 API Key",
                singleLine = true,
                secure = true,
                maxLength = 256,
                enabled = !state.aiKeySaving,
            )
        }
    }

    if (showAboutDialog) {
        MochiDialog(
            visible = true,
            onDismissRequest = { showAboutDialog = false },
            title = "关于 GitNote",
            message = buildString {
                appendLine("GitNote ${BuildConfig.VERSION_NAME}")
                appendLine("发现值得用的开源项目：自动筛选高质量 GitHub 项目，并用中文图文介绍。")
                appendLine()
                appendLine("隐私：无需注册即可使用匿名账号；不采集通讯录、位置等敏感信息。")
                appendLine()
                appendLine("开源许可：")
                appendLine("· Mochi Compose — Apache-2.0")
                appendLine("· Lucide Icons — ISC")
                appendLine("· OkHttp / Coil / Kotlin / Jetpack Compose — Apache-2.0")
                appendLine("· kotlinx.serialization / DataStore — Apache-2.0")
                append("服务端不向客户端下发任何 GitHub Token 或 AI 密钥。")
            },
            actions = persistentListOf(
                MochiDialogAction(label = "关闭", role = MochiDialogActionRole.Cancel, onClick = { showAboutDialog = false }),
            ),
        )
    }

    if (showApiDialog) {
        MochiDialog(
            visible = true,
            onDismissRequest = { showApiDialog = false },
            title = "API 地址",
            message = "当前构建默认地址：${BuildConfig.API_BASE_URL}\n仅调试包可覆盖为本地或局域网后端地址；留空保存可恢复默认。",
            actions = persistentListOf(
                MochiDialogAction(
                    label = "取消",
                    role = MochiDialogActionRole.Cancel,
                    onClick = { showApiDialog = false },
                ),
                MochiDialogAction(
                    label = "保存",
                    role = MochiDialogActionRole.Primary,
                    onClick = {
                        val value = apiInput.trim()
                        showApiDialog = false
                        scope.launch {
                            vm.setApiBaseUrl(value)
                            toast.show(if (value.isEmpty()) "已恢复默认 API 地址" else "API 地址已更新")
                        }
                    },
                ),
            ),
        ) {
            MochiTextField(
                value = apiInput,
                onValueChange = { apiInput = it },
                placeholder = BuildConfig.API_BASE_URL,
                singleLine = true,
            )
        }
    }
}

@Composable
private fun ProfileHeaderCard(
    displayName: String,
    meStats: com.gitnote.app.core.model.MeStatsDto?,
    onEditName: () -> Unit,
) {
    val colors = MochiTheme.colorScheme
    MochiSurface(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
        shape = MochiRoundedRectangle(24.dp),
        color = colors.surfaceContainerLow,
    ) {
        Column(modifier = Modifier.fillMaxWidth().padding(16.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(56.dp)
                        .clip(CircleShape)
                        .background(colors.primaryContainer),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = displayName.take(1).uppercase().ifBlank { "访" },
                        style = MochiTheme.textStyles.largeTitle.copy(fontWeight = FontWeight.Bold),
                        color = colors.onPrimaryContainer,
                    )
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = displayName,
                        style = MochiTheme.textStyles.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Spacer(Modifier.height(2.dp))
                    Text(
                        text = "匿名账号 · 无需注册",
                        style = MochiTheme.textStyles.footnote,
                        color = colors.onSurfaceVariant,
                    )
                }
                MochiButton(
                    onClick = onEditName,
                    style = MochiButtonStyle.Tonal,
                ) {
                    Text("编辑昵称")
                }
            }
            Spacer(Modifier.height(16.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceEvenly,
            ) {
                ProfileStat("收藏", meStats?.bookmarks?.toString() ?: "—")
                ProfileStat("喜欢", meStats?.liked?.toString() ?: "—")
                ProfileStat("关注", meStats?.follows?.toString() ?: "—")
                ProfileStat("兴趣", meStats?.interests?.toString() ?: "—")
            }
        }
    }
}

@Composable
private fun ProfileStat(label: String, value: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(
            text = value,
            style = MochiTheme.textStyles.titleMedium.copy(fontWeight = FontWeight.Bold),
            color = MochiTheme.colorScheme.onSurface,
        )
        Spacer(Modifier.height(2.dp))
        Text(
            text = label,
            style = MochiTheme.textStyles.labelSmall,
            color = MochiTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun PreferencesSheetContent(
    initialWeights: WeightsDto,
    initialTopics: List<String>,
    categories: List<CategoryDto>,
    onDismiss: () -> Unit,
    onSave: (WeightsDto, List<String>) -> Unit,
) {
    val colors = MochiTheme.colorScheme
    var interest by remember { mutableFloatStateOf(initialWeights.interest) }
    var popularity by remember { mutableFloatStateOf(initialWeights.popularity) }
    var discovery by remember { mutableFloatStateOf(initialWeights.discovery) }
    var topics by remember { mutableStateOf(initialTopics.toSet()) }
    val displayCategories = remember(categories, initialTopics) {
        if (categories.isNotEmpty()) categories else initialTopics.map { CategoryDto(slug = it, nameZh = it) }
    }

    MochiSheetContent {
        Column(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = "兴趣分类（可多选）",
                style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                color = colors.onSurface,
            )
            if (displayCategories.isEmpty()) {
                Text(
                    text = "分类加载失败，请恢复网络后重试。",
                    style = MochiTheme.textStyles.footnote,
                    color = colors.onSurfaceVariant,
                )
            } else {
                MochiChipGroup(wrap = true, contentPadding = PaddingValues(0.dp)) {
                    displayCategories.forEach { category ->
                        key("pref_cat_${category.slug}") {
                            val selected = category.slug in topics
                            MochiChip(
                                label = category.nameZh,
                                selected = selected,
                                showCheck = selected,
                                onClick = {
                                    topics = if (selected) topics - category.slug else topics + category.slug
                                },
                            )
                        }
                    }
                }
            }

            Spacer(Modifier.height(2.dp))
            Text(
                text = "推荐权重",
                style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                color = colors.onSurface,
            )
            MochiListSliderRow(
                value = interest,
                onValueChange = { interest = it },
                title = "兴趣匹配",
                valueText = "${(interest * 100).roundToInt()}%",
                supportingText = "优先展示已选兴趣分类与浏览过的相关内容",
            )
            MochiListSliderRow(
                value = popularity,
                onValueChange = { popularity = it },
                title = "人气热度",
                valueText = "${(popularity * 100).roundToInt()}%",
                supportingText = "更偏向 Star 与社区讨论度高的项目",
            )
            MochiListSliderRow(
                value = discovery,
                onValueChange = { discovery = it },
                title = "探索发现",
                valueText = "${(discovery * 100).roundToInt()}%",
                supportingText = "保留新项目与不同分类的探索空间",
            )
            Text(
                text = "新用户首屏会优先命中已选兴趣分类，同时保留探索内容；偏好会同步到匿名档案。",
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
            )
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                MochiButton(
                    onClick = onDismiss,
                    modifier = Modifier.weight(1f),
                    style = MochiButtonStyle.Tonal,
                ) {
                    Text("取消")
                }
                MochiButton(
                    onClick = {
                        onSave(
                            WeightsDto(interest = interest, popularity = popularity, discovery = discovery),
                            topics.toList(),
                        )
                    },
                    modifier = Modifier.weight(1f),
                ) {
                    Text("保存偏好")
                }
            }
            Spacer(Modifier.height(6.dp))
        }
    }
}

@Composable
private fun HistorySheetContent(
    entries: List<com.gitnote.app.core.model.BrowsingHistoryEntry>,
    onDelete: (String) -> Unit,
    onClear: () -> Unit,
    onOpen: (repoId: String, owner: String, name: String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = MochiTheme.colorScheme
    val now = remember(entries) { System.currentTimeMillis() }
    MochiSheetContent {
        Column(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (entries.isEmpty()) {
                Text(
                    text = "还没有浏览记录。打开项目详情后会记录在此，仅保存在本机，可随时删除。",
                    style = MochiTheme.textStyles.footnote,
                    color = colors.onSurfaceVariant,
                )
                MochiButton(
                    onClick = onDismiss,
                    modifier = Modifier.fillMaxWidth(),
                    style = MochiButtonStyle.Tonal,
                ) {
                    Text("关闭")
                }
            } else {
                entries.forEach { entry ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(MochiRoundedRectangle(14.dp))
                            .background(colors.surfaceContainerLow)
                            .clickable {
                                val parts = entry.fullName.split("/")
                                if (parts.size == 2) onOpen(entry.repoId, parts[0], parts[1])
                            }
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = entry.titleZh,
                                style = MochiTheme.textStyles.body.copy(fontWeight = FontWeight.Medium),
                                color = colors.onSurface,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = "${entry.fullName} · ${TextFormat.relativeMillis(entry.visitedAt, now)}",
                                style = MochiTheme.textStyles.labelSmall,
                                color = colors.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Box(
                            modifier = Modifier
                                .size(32.dp)
                                .clip(MochiRoundedRectangle(10.dp))
                                .background(colors.surfaceContainerHigh)
                                .clickable { onDelete(entry.repoId) },
                            contentAlignment = Alignment.Center,
                        ) {
                            MochiLucideIcon("x", size = 15.dp, tint = colors.onSurfaceVariant, contentDescription = "删除记录")
                        }
                    }
                }
                Row(
                    modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    MochiButton(
                        onClick = onClear,
                        modifier = Modifier.weight(1f),
                        style = MochiButtonStyle.Tonal,
                    ) {
                        Text("清空历史")
                    }
                    MochiButton(
                        onClick = onDismiss,
                        modifier = Modifier.weight(1f),
                    ) {
                        Text("完成")
                    }
                }
            }
            Spacer(Modifier.height(6.dp))
        }
    }
}
