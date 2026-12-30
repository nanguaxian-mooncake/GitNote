package com.gitnote.app.feature.detail

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.gitnote.app.core.common.ExternalLinks
import com.gitnote.app.core.designsystem.EmptyStateView
import com.gitnote.app.core.designsystem.ErrorState
import com.gitnote.app.core.designsystem.LocalToastState
import com.gitnote.app.core.designsystem.SkeletonBox
import com.gitnote.app.core.designsystem.TagPill
import com.gitnote.app.core.designsystem.appViewModel
import com.gitnote.app.core.markdown.MarkdownBlockView
import com.gitnote.app.core.markdown.MarkdownParser
import com.gitnote.app.core.model.ReadmeDto
import ui.feice.mochi.basic.MochiSurface
import ui.feice.mochi.basic.Text
import ui.feice.mochi.icons.MochiLucideIcon
import ui.feice.mochi.navigation.MochiBackButton
import ui.feice.mochi.navigation.MochiLazyCompactTitleScaffold
import ui.feice.mochi.shape.MochiCapsule
import ui.feice.mochi.shape.MochiRoundedRectangle
import ui.feice.mochi.theme.MochiTheme

@Composable
fun ReadmeScreen(
    owner: String,
    name: String,
    titleForRoute: (String) -> String,
    onOpenAiSettings: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val vm = appViewModel<ReadmeViewModel>(key = "readme_${owner}_${name}") {
        ReadmeViewModel(owner, name, it.repository, it.aiReadmeService)
    }
    val state by vm.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val toast = LocalToastState.current
    val listState = rememberLazyListState()
    val bottomInset = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()

    fun openExternal(url: String?) {
        val resolved = ExternalLinks.normalizeUrl(url)
        if (resolved == null) {
            toast.show("链接无效")
            return
        }
        if (!ExternalLinks.openUrl(context, resolved)) toast.show("无法打开链接")
    }

    val currentReadme = state.readme
    val sourceIsChinese = currentReadme?.let { readmeIsNativeChinese(it) } == true
    val localTranslated = state.requestedLang == "zh" &&
        !state.translatedMarkdown.isNullOrBlank() &&
        currentReadme != null &&
        !sourceIsChinese
    val markdown = if (localTranslated) {
        state.translatedMarkdown.orEmpty()
    } else {
        currentReadme?.let { readmeMarkdownForReader(it) }.orEmpty()
    }
    val blocks = remember(markdown) { if (markdown.isBlank()) emptyList() else MarkdownParser.parse(markdown) }
    val baseDir = currentReadme?.let { readmeBasePath(it) }.orEmpty()
    val branch = currentReadme?.branch?.takeIf { it.isNotBlank() } ?: "main"

    MochiLazyCompactTitleScaffold(
        title = "README",
        modifier = modifier.fillMaxSize(),
        listState = listState,
        navigationIcon = { MochiBackButton(history = titleForRoute) },
    ) {
        val readme = currentReadme
        when {
            readme == null && state.loading -> {
                item(key = "readme_skeleton") { ReadmeSkeleton() }
            }
            readme == null && state.error.isNotBlank() -> {
                item(key = "readme_error") {
                    ErrorState(
                        message = state.error,
                        onRetry = { vm.retry() },
                        title = if (state.errorOffline) "网络不可用" else "README 加载失败",
                        modifier = Modifier.padding(top = 60.dp),
                    )
                }
            }
            readme == null -> {
                item(key = "readme_empty_initial") {
                    EmptyStateView(
                        title = "暂无 README",
                        message = "暂时无法读取该项目的 README 文档。",
                        iconName = "book-open",
                        actionLabel = "重试",
                        onAction = { vm.retry() },
                        modifier = Modifier.padding(top = 48.dp),
                    )
                }
            }
            else -> {
                item(key = "readme_header") {
                    ReadmeHeader(
                        owner = owner,
                        name = name,
                        readme = readme,
                        state = state,
                        localTranslated = localTranslated,
                        onLanguageSelect = { lang -> vm.selectLanguage(lang) },
                        onRetry = { vm.retry() },
                        onRetranslate = { vm.retranslate() },
                        onOpenAiSettings = onOpenAiSettings,
                    )
                }
                if (markdown.isBlank()) {
                    item(key = "readme_empty") {
                        val errorCode = readme.translation?.errorCode
                        EmptyStateView(
                            title = "README 内容为空",
                            message = if (errorCode == "readme_missing") {
                                "该仓库没有提供 README 文件，可以前往 GitHub 查看仓库内容。"
                            } else {
                                "暂时没有可展示的 README 内容，可以前往 GitHub 查看。"
                            },
                            iconName = "book-open",
                            actionLabel = "在 GitHub 查看",
                            onAction = { openExternal("https://github.com/$owner/$name") },
                            modifier = Modifier.padding(top = 36.dp),
                        )
                    }
                } else {
                    itemsIndexed(
                        items = blocks,
                        key = { index, _ -> "readme_block_$index" },
                    ) { index, block ->
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(
                                    start = 16.dp,
                                    end = 16.dp,
                                    top = if (index == 0) 6.dp else 0.dp,
                                    bottom = 10.dp,
                                ),
                        ) {
                            MarkdownBlockView(
                                block = block,
                                owner = owner,
                                repo = name,
                                branch = branch,
                                baseDir = baseDir,
                                onOpenLink = { url -> openExternal(url) },
                                nested = false,
                                showBadges = true,
                            )
                        }
                    }
                    if (localTranslated) {
                        item(key = "readme_local_footer") {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    text = buildString {
                                        append("当前展示由你配置的模型 ")
                                        append(state.translatedModel.ifBlank { "AI" })
                                        append(" 生成的简体中文翻译")
                                        if (state.translatedCacheHit) append("（本地缓存）")
                                        if (state.translatedPartial) append("；长文档超出单次翻译上限的部分保留原文")
                                        append("；代码块、链接与图片保持原样。")
                                    },
                                    style = MochiTheme.textStyles.labelSmall,
                                    color = MochiTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                    item(key = "readme_footer") { Spacer(Modifier.height(24.dp + bottomInset)) }
                }
                if (markdown.isBlank()) {
                    item(key = "readme_empty_bottom") { Spacer(Modifier.height(32.dp + bottomInset)) }
                }
            }
        }
    }
}

@Composable
private fun ReadmeSkeleton() {
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        SkeletonBox(modifier = Modifier.fillMaxWidth(0.5f).height(18.dp))
        SkeletonBox(modifier = Modifier.fillMaxWidth(0.72f).height(14.dp))
        Spacer(Modifier.height(8.dp))
        SkeletonBox(modifier = Modifier.fillMaxWidth(0.55f).height(20.dp))
        SkeletonBox(modifier = Modifier.fillMaxWidth().height(15.dp))
        SkeletonBox(modifier = Modifier.fillMaxWidth().height(15.dp))
        SkeletonBox(modifier = Modifier.fillMaxWidth(0.82f).height(15.dp))
        Spacer(Modifier.height(6.dp))
        SkeletonBox(modifier = Modifier.fillMaxWidth().height(120.dp), shape = MochiRoundedRectangle(14.dp))
    }
}

@Composable
private fun ReadmeHeader(
    owner: String,
    name: String,
    readme: ReadmeDto,
    state: ReadmeUiState,
    localTranslated: Boolean,
    onLanguageSelect: (String) -> Unit,
    onRetry: () -> Unit,
    onRetranslate: () -> Unit,
    onOpenAiSettings: () -> Unit,
) {
    val colors = MochiTheme.colorScheme
    val sourceLabel = readmeSourceBadge(readme, state, localTranslated)
    val path = selectedReadmePath(readme)
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "$owner/$name",
                style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                color = colors.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (sourceLabel.isNotBlank()) {
                TagPill(
                    text = sourceLabel,
                    background = colors.primaryContainer,
                    contentColor = colors.onPrimaryContainer,
                )
            }
        }
        if (!path.isNullOrBlank()) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                MochiLucideIcon("book-open", size = 14.dp, tint = colors.onSurfaceVariant)
                Text(
                    text = path,
                    style = MochiTheme.textStyles.footnote,
                    color = colors.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        ReadmeLanguageBar(
            readme = readme,
            requestedLang = state.requestedLang,
            loading = state.loading,
            localTranslated = localTranslated,
            translatedPartial = state.translatedPartial,
            translationNeedsConfig = state.translationNeedsConfig,
            onLanguageSelect = onLanguageSelect,
        )
        ReadmeLocalNotice(
            readme = readme,
            state = state,
            localTranslated = localTranslated,
            onRetry = onRetry,
            onRetranslate = onRetranslate,
            onOpenAiSettings = onOpenAiSettings,
        )
    }
}

@Composable
private fun ReadmeLanguageBar(
    readme: ReadmeDto,
    requestedLang: String,
    loading: Boolean,
    localTranslated: Boolean,
    translatedPartial: Boolean,
    translationNeedsConfig: Boolean,
    onLanguageSelect: (String) -> Unit,
) {
    val colors = MochiTheme.colorScheme
    val sourceLanguage = readme.sourceLanguage.lowercase()
    val hasNativeZh = readme.nativeChinese != null || readme.languages.any { it.source == "native_zh" }
    val hasOriginal = readme.languages.any { it.code == "original" } || readme.markdown.isNotBlank() || readme.excerpt.isNotBlank()
    val display = readme.display
    if (display?.source == "empty") return
    if (sourceLanguage == "zh" || (hasNativeZh && !hasOriginal)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            TagPill(
                text = "中文 · 原生",
                background = colors.primaryContainer,
                contentColor = colors.onPrimaryContainer,
            )
        }
        return
    }
    if (!hasOriginal && !hasNativeZh) return
    val zhSelected = requestedLang == "zh" ||
        (requestedLang == "auto" && (display?.source == "native_zh" || display?.language == "zh" || sourceLanguage == "zh"))
    val zhLabel = when {
        hasNativeZh -> "中文 · 原生"
        localTranslated -> if (translatedPartial) "中文 · 我的 AI 翻译（部分）" else "中文 · 我的 AI 翻译"
        translationNeedsConfig -> "中文 · 未配置 AI"
        else -> "中文 · 我的 AI 翻译"
    }
    val originalLabel = if (sourceLanguage == "en") "English 原文" else "原文"
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ReadmeLanguageTab(
            label = zhLabel,
            selected = zhSelected,
            enabled = !loading,
            onClick = { onLanguageSelect("zh") },
        )
        ReadmeLanguageTab(
            label = originalLabel,
            selected = !zhSelected,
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
private fun ReadmeLocalNotice(
    readme: ReadmeDto,
    state: ReadmeUiState,
    localTranslated: Boolean,
    onRetry: () -> Unit,
    onRetranslate: () -> Unit,
    onOpenAiSettings: () -> Unit,
) {
    val colors = MochiTheme.colorScheme
    if (state.requestedLang != "zh") return
    if (readmeIsNativeChinese(readme)) return
    val sourceMarkdown = readmeMarkdownForReader(readme)
    if (sourceMarkdown.isBlank()) return
    when {
        state.translationNeedsConfig -> {
            NoticeCard(
                message = "未配置 AI：当前显示原文。项目简介、核心亮点与主要功能等基础信息不依赖 AI；如需翻译 README，请前往「我的 → AI 设置」配置你自己的 API 地址、密钥与模型。",
                actionLabel = "前往 AI 设置",
                onAction = onOpenAiSettings,
            )
        }
        state.translationLoading -> {
            val progress = if (state.translationProgress.isNotBlank()) "（${state.translationProgress}）" else ""
            NoticeCard(
                message = "正在使用你的 AI 配置翻译 README$progress，当前先展示原文…",
            )
        }
        state.translationError.isNotBlank() -> {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                NoticeCard(
                    message = "翻译失败：${state.translationError}\n当前保留原文。可重试，或检查 AI 设置。",
                )
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ReadmeActionPill(text = "重试翻译", onClick = onRetry)
                    ReadmeActionPill(text = "AI 设置", onClick = onOpenAiSettings)
                }
            }
        }
        localTranslated -> {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = if (state.translatedPartial) {
                        "已翻译前部内容，超出上限的段落保留原文。"
                    } else if (state.translatedCacheHit) {
                        "已从本地缓存读取你自己的 AI 翻译结果。"
                    } else {
                        "已使用你自己的 AI 配置完成翻译。"
                    },
                    style = MochiTheme.textStyles.labelSmall,
                    color = colors.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
                ReadmeActionPill(text = "重新翻译", onClick = onRetranslate)
            }
        }
    }
}

@Composable
private fun NoticeCard(
    message: String,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
) {
    val colors = MochiTheme.colorScheme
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
        if (actionLabel != null && onAction != null) {
            ReadmeActionPill(text = actionLabel, onClick = onAction)
        }
    }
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

private fun readmeIsNativeChinese(readme: ReadmeDto): Boolean {
    if (readme.nativeChinese != null) return true
    if (readme.display?.source == "native_zh") return true
    if (readme.languages.any { it.source == "native_zh" }) return true
    return readme.sourceLanguage.equals("zh", ignoreCase = true)
}

private fun readmeSourceBadge(readme: ReadmeDto, state: ReadmeUiState, localTranslated: Boolean): String {
    if (localTranslated) return if (state.translatedPartial) "我的 AI 翻译（部分）" else "我的 AI 翻译"
    val display = readme.display
    return when (display?.source) {
        "native_zh" -> "原生中文"
        "ai_translation" -> if (display.partial) "AI 翻译（部分）" else "AI 翻译"
        "original_fallback" -> when {
            isReadmeTranslationPending(readme) -> "翻译中 · 原文"
            state.requestedLang == "zh" -> "翻译未完成 · 原文"
            else -> "原文"
        }
        "fallback_excerpt" -> "摘要"
        "original" -> if (display.language == "zh") "中文原文" else "原文"
        "empty" -> "暂无 README"
        else -> display?.sourceLabel.orEmpty()
    }
}

private fun selectedReadmePath(readme: ReadmeDto): String? {
    val display = readme.display
    return if (display?.source == "native_zh") {
        readme.nativeChinese?.path ?: readme.sourcePath ?: readme.path
    } else {
        readme.sourcePath ?: readme.path
    }
}

private fun readmeBasePath(readme: ReadmeDto): String {
    val path = selectedReadmePath(readme)?.replace('\\', '/')?.trim('/') ?: return ""
    if (!path.contains('/')) return ""
    return path.substringBeforeLast('/')
}

private fun readmeMarkdownForReader(readme: ReadmeDto): String {
    val displayMarkdown = readme.display?.markdown.orEmpty()
    if (displayMarkdown.isNotBlank()) return displayMarkdown
    if (readme.markdown.isNotBlank()) return readme.markdown
    if (readme.excerpt.isNotBlank()) return readme.excerpt
    return ""
}
