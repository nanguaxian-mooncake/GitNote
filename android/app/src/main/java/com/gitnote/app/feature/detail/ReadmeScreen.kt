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
    modifier: Modifier = Modifier,
) {
    val vm = appViewModel<ReadmeViewModel>(key = "readme_${owner}_${name}") {
        ReadmeViewModel(owner, name, it.repository)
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
    val markdown = currentReadme?.let { readmeMarkdownForReader(it) }.orEmpty()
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
                        onLanguageSelect = { lang -> vm.selectLanguage(lang) },
                        onRetry = { vm.retry() },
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
                    item(key = "readme_footer") {
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            readme.display?.let { display ->
                                if (display.source == "ai_translation") {
                                    Text(
                                        text = buildString {
                                            append("当前展示由 ")
                                            append(display.modelId?.takeIf { it.isNotBlank() } ?: "AI")
                                            append(" 生成的简体中文翻译；代码块、命令与链接保持原样。")
                                        },
                                        style = MochiTheme.textStyles.labelSmall,
                                        color = MochiTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                            Spacer(Modifier.height(24.dp + bottomInset))
                        }
                    }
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
    onLanguageSelect: (String) -> Unit,
    onRetry: () -> Unit,
) {
    val colors = MochiTheme.colorScheme
    val sourceLabel = readmeSourceBadge(readme, state.requestedLang)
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
            onLanguageSelect = onLanguageSelect,
        )
        ReadmeTranslationNotice(
            readme = readme,
            requestedLang = state.requestedLang,
            loading = state.loading,
            error = state.error,
            onRetry = onRetry,
        )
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
            if (display?.partial == true) {
                TagPill(text = "部分翻译", background = colors.tertiary.copy(alpha = 0.18f), contentColor = colors.onSurface)
            }
        }
        return
    }
    if (!hasOriginal && !hasNativeZh) return
    val zhSelected = requestedLang == "zh" ||
        (requestedLang == "auto" && (display?.source == "native_zh" || display?.language == "zh" || sourceLanguage == "zh"))
    val zhLabel = when {
        hasNativeZh -> "中文 · 原生"
        display?.source == "ai_translation" -> if (display.partial) "中文 · AI 翻译（部分）" else "中文 · AI 翻译"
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
private fun ReadmeTranslationNotice(
    readme: ReadmeDto,
    requestedLang: String,
    loading: Boolean,
    error: String,
    onRetry: () -> Unit,
) {
    val colors = MochiTheme.colorScheme
    val display = readme.display
    val translation = readme.translation
    val failed = display?.source == "original_fallback" || display?.source == "fallback_excerpt"
    val showFailureNotice = failed
    val isPartial = display?.partial == true
    val limited = translation?.status == "limited" && !failed
    if (!loading && error.isBlank() && !showFailureNotice && !isPartial && !limited && translation?.status != "failed") return
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (loading) {
            Text(
                text = "正在加载 README…",
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
            )
        }
        if (error.isNotBlank()) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = error,
                    style = MochiTheme.textStyles.labelSmall,
                    color = colors.error,
                    modifier = Modifier.weight(1f),
                )
                ReadmeActionPill(text = "重试", onClick = onRetry)
            }
        }
        if (showFailureNotice && !loading) {
            val message = when {
                display?.source == "fallback_excerpt" -> "原始 README 暂不可用，当前展示服务端摘要。"
                else -> when (translation?.errorCode) {
                    "daily_limit" -> "今日 AI 翻译额度已用完，当前显示原文，可明天再试或手动重试。"
                    "ai_quota" -> "AI 翻译服务的今日免费额度已用完，当前显示原文；额度重置后可再次翻译。"
                    "translation_disabled" -> "服务端未开启 README 翻译，当前显示原文。"
                    "ai_rate_limit" -> "AI 翻译服务暂时限流，当前显示原文。"
                    "ai_timeout" -> "AI 翻译超时，当前显示原文。"
                    "ai_balance", "ai_auth" -> "AI 翻译服务暂不可用，当前显示原文。"
                    else -> "AI 翻译暂不可用，当前显示原文。"
                }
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
                    display?.fallbackReason?.let { reason ->
                        Text(
                            text = "原因：${readmeErrorReasonLabel(reason)}",
                            style = MochiTheme.textStyles.labelSmall,
                            color = colors.onSurfaceVariant,
                            modifier = Modifier.weight(1f),
                        )
                    }
                    if (translation?.retryable != false) {
                        ReadmeActionPill(
                            text = if (display?.source == "fallback_excerpt") "重试加载" else "重试翻译",
                            onClick = onRetry,
                        )
                    }
                }
            }
        }
        if (!loading && isPartial) {
            val translated = translation?.chunksTranslated ?: 0
            val total = translation?.chunksTotal ?: 0
            Text(
                text = "长文档已翻译 $translated/$total 段，超出自动翻译上限的段落保留原文。",
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
            )
        }
        if (!loading && limited) {
            Text(
                text = "今日 AI 翻译额度已用完。",
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
            )
        }
        if (!loading && requestedLang == "zh" && translation?.status == "failed" && !showFailureNotice) {
            Text(
                text = "AI 翻译暂不可用，当前显示原文。",
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
            )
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

private fun readmeSourceBadge(readme: ReadmeDto, requestedLang: String): String {
    val display = readme.display
    return when (display?.source) {
        "native_zh" -> "原生中文"
        "ai_translation" -> if (display.partial) "AI 翻译（部分）" else "AI 翻译"
        "original_fallback" -> if (requestedLang == "zh") "翻译未完成 · 原文" else "原文"
        "fallback_excerpt" -> "服务端摘要"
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
    "readme_missing" -> "仓库没有 README 文件"
    else -> code
}
