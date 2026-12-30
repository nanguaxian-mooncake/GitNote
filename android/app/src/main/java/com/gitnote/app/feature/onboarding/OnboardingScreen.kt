package com.gitnote.app.feature.onboarding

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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.gitnote.app.core.designsystem.SkeletonBox
import com.gitnote.app.core.designsystem.appViewModel
import kotlinx.collections.immutable.persistentListOf
import com.gitnote.app.core.designsystem.paletteFor
import ui.feice.mochi.basic.MochiButton
import ui.feice.mochi.basic.MochiButtonStyle
import ui.feice.mochi.basic.MochiChip
import ui.feice.mochi.basic.MochiChipGroup
import ui.feice.mochi.basic.MochiDialog
import ui.feice.mochi.basic.MochiDialogAction
import ui.feice.mochi.basic.MochiDialogActionRole
import ui.feice.mochi.basic.MochiSurface
import ui.feice.mochi.basic.Text
import ui.feice.mochi.icons.MochiLucideIcon
import ui.feice.mochi.shape.MochiCapsule
import ui.feice.mochi.shape.MochiRoundedRectangle
import ui.feice.mochi.theme.MochiTheme
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue

@Composable
fun OnboardingScreen() {
    val vm = appViewModel<OnboardingViewModel> { OnboardingViewModel(it.repository) }
    val state by vm.state.collectAsStateWithLifecycle()
    val colors = MochiTheme.colorScheme
    var showPrivacyDetail by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.background)
            .statusBarsPadding()
            .navigationBarsPadding()
            .padding(horizontal = 20.dp),
    ) {
        Spacer(Modifier.height(18.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                modifier = Modifier
                    .size(width = 56.dp, height = 28.dp)
                    .clip(MochiCapsule)
                    .background(colors.primaryContainer),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = "GitNote",
                    style = MochiTheme.textStyles.labelSmall.copy(fontWeight = FontWeight.Bold),
                    color = colors.onPrimaryContainer,
                )
            }
            Spacer(Modifier.weight(1f))
            Text(
                text = "${state.step + 1}/2",
                style = MochiTheme.textStyles.footnote,
                color = colors.onSurfaceVariant,
            )
        }
        Spacer(Modifier.height(22.dp))

        if (state.step == 0) {
            Column(modifier = Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                Text(
                    text = "先了解一下隐私",
                    style = MochiTheme.textStyles.largeTitle,
                    color = colors.onSurface,
                )
                Spacer(Modifier.height(10.dp))
                Text(
                    text = "GitNote 无需注册即可使用。我们会自动创建一个匿名账号，用来同步你的收藏、喜欢、关注和兴趣偏好。",
                    style = MochiTheme.textStyles.body,
                    color = colors.onSurfaceVariant,
                )
                Spacer(Modifier.height(20.dp))
                PrivacyPoint(
                    iconName = "shield",
                    title = "只保存必要的数据",
                    body = "服务端保存匿名设备标识的哈希、昵称、收藏与偏好；不采集通讯录、位置等敏感信息。",
                )
                PrivacyPoint(
                    iconName = "eye-off",
                    title = "统计可以拒绝",
                    body = "曝光、点击与停留时长等匿名事件默认按你的选择上报；关闭后待上报队列会立即清空。",
                )
                PrivacyPoint(
                    iconName = "bookmark",
                    title = "数据由你掌控",
                    body = "可随时清除本地缓存、浏览历史，或在「我的」中一键删除全部个人数据。",
                )
                PrivacyPoint(
                    iconName = "sparkles",
                    title = "内容可信边界",
                    body = "项目 README 与网页内容仅作为不可信文本展示，App 不会执行其中的 HTML 或脚本。",
                )
                Row(
                    modifier = Modifier.padding(top = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "查看完整隐私摘要",
                        modifier = Modifier.clickable { showPrivacyDetail = true }.padding(vertical = 8.dp),
                        style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.Medium),
                        color = colors.primary,
                    )
                }
                Spacer(Modifier.height(16.dp))
            }
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                MochiButton(
                    onClick = { vm.choosePrivacy(true) },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("同意并继续")
                }
                MochiButton(
                    onClick = { vm.choosePrivacy(false) },
                    modifier = Modifier.fillMaxWidth(),
                    style = MochiButtonStyle.Tonal,
                ) {
                    Text("仅浏览，不参与统计")
                }
                Text(
                    text = "两者都可以正常使用全部功能；区别仅在是否上报匿名使用事件。",
                    modifier = Modifier.padding(horizontal = 4.dp, vertical = 4.dp),
                    style = MochiTheme.textStyles.labelSmall,
                    color = colors.onSurfaceVariant,
                )
            }
        } else {
            Column(modifier = Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                Text(
                    text = "选择感兴趣的方向",
                    style = MochiTheme.textStyles.largeTitle,
                    color = colors.onSurface,
                )
                Spacer(Modifier.height(10.dp))
                Text(
                    text = "我们会优先在首屏展示你选择的分类，同时保留一定比例的探索内容；之后可以随时在「我的」里修改。",
                    style = MochiTheme.textStyles.body,
                    color = colors.onSurfaceVariant,
                )
                Spacer(Modifier.height(18.dp))
                when {
                    state.loadingCategories && state.categories.isEmpty() -> {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            SkeletonBox(modifier = Modifier.fillMaxWidth().height(32.dp), shape = MochiCapsule)
                            SkeletonBox(modifier = Modifier.fillMaxWidth(0.8f).height(32.dp), shape = MochiCapsule)
                            SkeletonBox(modifier = Modifier.fillMaxWidth(0.6f).height(32.dp), shape = MochiCapsule)
                        }
                    }
                    state.categoriesError.isNotBlank() && state.categories.isEmpty() -> {
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text(
                                text = "分类加载失败：${state.categoriesError}",
                                style = MochiTheme.textStyles.body,
                                color = colors.error,
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                MochiButton(onClick = { vm.loadCategories() }, style = MochiButtonStyle.Tonal) {
                                    Text("重试")
                                }
                            }
                            Text(
                                text = "也可以先跳过，稍后在「我的 - 兴趣与偏好」中设置。",
                                style = MochiTheme.textStyles.footnote,
                                color = colors.onSurfaceVariant,
                            )
                        }
                    }
                    else -> {
                        MochiChipGroup(
                            wrap = true,
                            contentPadding = PaddingValues(0.dp),
                        ) {
                            state.categories.forEach { category ->
                                key("onboarding_cat_${category.slug}") {
                                    val selected = category.slug in state.selectedTopics
                                    MochiChip(
                                        label = category.nameZh,
                                        selected = selected,
                                        showCheck = selected,
                                        onClick = { vm.toggleTopic(category.slug) },
                                    )
                                }
                            }
                        }
                        Spacer(Modifier.height(12.dp))
                        Text(
                            text = if (state.selectedTopics.isEmpty()) "可以多选，也可以直接跳过。" else "已选择 ${state.selectedTopics.size} 个分类",
                            style = MochiTheme.textStyles.footnote,
                            color = colors.onSurfaceVariant,
                        )
                    }
                }
                Spacer(Modifier.height(16.dp))
                Text(
                    text = "返回上一步",
                    modifier = Modifier.clickable(enabled = !state.finishing) { vm.backToPrivacy() }.padding(vertical = 8.dp),
                    style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.Medium),
                    color = colors.primary,
                )
                Spacer(Modifier.height(8.dp))
            }
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                MochiButton(
                    onClick = { vm.finish(skipTopics = false) },
                    modifier = Modifier.fillMaxWidth(),
                    enabled = state.selectedTopics.isNotEmpty() && !state.finishing,
                ) {
                    Text(if (state.finishing) "正在初始化…" else "开始使用")
                }
                MochiButton(
                    onClick = { vm.finish(skipTopics = true) },
                    modifier = Modifier.fillMaxWidth(),
                    style = MochiButtonStyle.Tonal,
                    enabled = !state.finishing,
                ) {
                    Text("跳过，先随便看看")
                }
            }
        }
        Spacer(Modifier.height(16.dp))
    }

    if (showPrivacyDetail) {
        MochiDialog(
            visible = true,
            onDismissRequest = { showPrivacyDetail = false },
            title = "隐私摘要",
            message = "· 匿名账号：首次启动时自动生成设备随机标识并注册匿名账号；会话令牌使用 Android Keystore 加密保存在本机。\n\n" +
                "· 本地数据：内容缓存、浏览历史、搜索历史、待上报事件与偏好设置保存在本机；可分别清除缓存、历史或全部数据。\n\n" +
                "· 服务端数据：匿名账号昵称、收藏夹与收藏、喜欢、关注、兴趣偏好及最近行为事件（如开启统计）；用于同步与推荐。\n\n" +
                "· 第三方内容：项目封面、README 摘要与 Release 信息来自 GitHub/项目页面，仅作为不可信文本与图片展示，不执行脚本。\n\n" +
                "· 删除数据：「我的 - 清除全部个人数据」会调用 DELETE /v1/me 删除服务端匿名档案并清空本机数据。\n\n" +
                "· 密钥与 AI 安全：GitHub Token 与官方服务端密钥不会写入 APK；GitNote 不提供官方 AI 密钥或共享额度，用户自行配置的 AI API 地址、模型与 Key 仅保存在本机应用私有存储（Android Keystore 加密），请勿在公共设备保存长期密钥。",
            actions = persistentListOf(
                MochiDialogAction(label = "知道了", role = MochiDialogActionRole.Primary, onClick = { showPrivacyDetail = false }),
            ),
        )
    }
}

@Composable
private fun PrivacyPoint(
    iconName: String,
    title: String,
    body: String,
) {
    val colors = MochiTheme.colorScheme
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 7.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Box(
            modifier = Modifier
                .size(36.dp)
                .clip(MochiRoundedRectangle(12.dp))
                .background(colors.surfaceContainerHigh),
            contentAlignment = Alignment.Center,
        ) {
            MochiLucideIcon(iconName, size = 18.dp, tint = colors.primary)
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                color = colors.onSurface,
            )
            Spacer(Modifier.height(2.dp))
            Text(
                text = body,
                style = MochiTheme.textStyles.footnote,
                color = colors.onSurfaceVariant,
            )
        }
    }
}
