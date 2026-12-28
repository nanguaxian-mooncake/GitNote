package com.gitnote.app.core.markdown

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import com.gitnote.app.core.designsystem.LocalAppContainer
import kotlinx.coroutines.delay
import ui.feice.mochi.basic.Text
import ui.feice.mochi.icons.MochiLucideIcon
import ui.feice.mochi.shape.MochiRoundedRectangle
import ui.feice.mochi.theme.MochiTheme

@Composable
fun MarkdownRenderer(
    markdown: String,
    owner: String,
    repo: String,
    branch: String?,
    onOpenLink: (String) -> Unit,
    modifier: Modifier = Modifier,
    maxBlocks: Int? = null,
) {
    val blocks = remember(markdown) { MarkdownParser.parse(markdown) }
    val visible = if (maxBlocks != null && maxBlocks > 0) blocks.take(maxBlocks) else blocks
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        visible.forEach { block ->
            MarkdownBlockView(
                block = block,
                owner = owner,
                repo = repo,
                branch = branch.orEmpty(),
                onOpenLink = onOpenLink,
                nested = false,
            )
        }
    }
}

@Composable
private fun MarkdownBlockView(
    block: MdBlock,
    owner: String,
    repo: String,
    branch: String,
    onOpenLink: (String) -> Unit,
    nested: Boolean,
) {
    val colors = MochiTheme.colorScheme
    val textStyles = MochiTheme.textStyles
    when (block) {
        is MdBlock.Heading -> {
            val style = when (block.level) {
                1 -> textStyles.titleLarge.copy(fontWeight = FontWeight.Bold, color = colors.onSurface)
                2 -> textStyles.titleMedium.copy(fontWeight = FontWeight.Bold, color = colors.onSurface)
                3 -> textStyles.subhead.copy(fontWeight = FontWeight.Bold, color = colors.onSurface)
                else -> textStyles.body.copy(fontWeight = FontWeight.SemiBold, color = colors.onSurface)
            }
            val topPad = if (block.level <= 2) 6.dp else 2.dp
            Column(modifier = Modifier.fillMaxWidth().padding(top = topPad)) {
                MarkdownInlineText(
                    inlines = block.inlines,
                    style = style,
                    owner = owner,
                    repo = repo,
                    branch = branch,
                    onOpenLink = onOpenLink,
                )
            }
        }
        is MdBlock.Paragraph -> {
            val style = if (nested) {
                textStyles.footnote.copy(color = colors.onSurfaceVariant, lineHeight = 21.sp)
            } else {
                textStyles.body.copy(color = colors.onSurface, lineHeight = 24.sp)
            }
            ParagraphView(block.inlines, style, owner, repo, branch, onOpenLink)
        }
        is MdBlock.CodeBlock -> CodeBlockView(block.language, block.code)
        is MdBlock.Quote -> {
            Row(
                modifier = Modifier.fillMaxWidth().padding(start = 2.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .width(3.dp)
                        .heightIn(min = 24.dp)
                        .clip(RoundedCornerShape(2.dp))
                        .background(colors.primary.copy(alpha = 0.55f)),
                )
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    block.blocks.forEach { child ->
                        MarkdownBlockView(child, owner, repo, branch, onOpenLink, nested = true)
                    }
                }
            }
        }
        is MdBlock.ListBlock -> {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                block.items.forEach { item ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(start = (item.depth * 16).dp),
                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        val marker = when {
                            item.checked == true -> "☑"
                            item.checked == false -> "☐"
                            else -> item.marker
                        }
                        Text(
                            text = marker,
                            style = textStyles.body.copy(
                                fontWeight = FontWeight.SemiBold,
                                color = if (item.ordered) colors.onSurfaceVariant else colors.primary,
                            ),
                            modifier = Modifier.widthIn(min = 16.dp, max = 34.dp),
                        )
                        MarkdownInlineText(
                            inlines = item.inlines,
                            style = textStyles.body.copy(color = colors.onSurface, lineHeight = 23.sp),
                            owner = owner,
                            repo = repo,
                            branch = branch,
                            onOpenLink = onOpenLink,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
        is MdBlock.Table -> MarkdownTableView(block, owner, repo, branch, onOpenLink)
        is MdBlock.ImageBlock -> MarkdownImageView(block.alt, block.url, owner, repo, branch, onOpenLink, block.heightDp)
        MdBlock.ThematicBreak -> Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 4.dp)
                .height(1.dp)
                .background(colors.outlineVariant),
        )
    }
}

@Composable
private fun ParagraphView(
    inlines: List<MdInline>,
    style: TextStyle,
    owner: String,
    repo: String,
    branch: String,
    onOpenLink: (String) -> Unit,
) {
    val hasImage = inlines.any { it is MdInline.Image }
    if (!hasImage) {
        MarkdownInlineText(inlines, style, owner, repo, branch, onOpenLink)
        return
    }
    val segments = remember(inlines) {
        val result = ArrayList<Any>()
        val current = ArrayList<MdInline>()
        for (inline in inlines) {
            if (inline is MdInline.Image) {
                if (MarkdownUrls.isDecorativeBadge(inline.url, inline.alt)) continue
                if (current.isNotEmpty()) {
                    result.add(ArrayList(current))
                    current.clear()
                }
                result.add(inline)
            } else {
                current.add(inline)
            }
        }
        if (current.isNotEmpty()) result.add(ArrayList(current))
        result
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (segment in segments) {
            when (segment) {
                is MdInline.Image -> MarkdownImageView(segment.alt, segment.url, owner, repo, branch, onOpenLink)
                is List<*> -> {
                    @Suppress("UNCHECKED_CAST")
                    val nodes = segment.filterIsInstance<MdInline>()
                    if (nodes.any { it !is MdInline.LineBreak && !(it is MdInline.Text && it.text.isBlank()) }) {
                        MarkdownInlineText(nodes, style, owner, repo, branch, onOpenLink)
                    }
                }
            }
        }
    }
}

@Composable
private fun MarkdownInlineText(
    inlines: List<MdInline>,
    style: TextStyle,
    owner: String,
    repo: String,
    branch: String,
    onOpenLink: (String) -> Unit,
    modifier: Modifier = Modifier,
    maxLines: Int = Int.MAX_VALUE,
) {
    val colors = MochiTheme.colorScheme
    val linkColor = colors.primary
    val codeBackground = colors.surfaceContainerHigh
    val annotated = remember(inlines, owner, repo, branch, linkColor, codeBackground) {
        buildMarkdownAnnotatedString(inlines, owner, repo, branch, linkColor, codeBackground)
    }
    InlineClickableText(annotated = annotated, style = style, modifier = modifier, maxLines = maxLines, onOpenLink = onOpenLink)
}

private fun buildMarkdownAnnotatedString(
    inlines: List<MdInline>,
    owner: String,
    repo: String,
    branch: String,
    linkColor: Color,
    codeBackground: Color,
): AnnotatedString {
    return buildAnnotatedString {
        fun appendNodes(nodes: List<MdInline>, inherited: SpanStyle) {
            for (node in nodes) {
                when (node) {
                    is MdInline.Text -> append(node.text)
                    is MdInline.LineBreak -> append('\n')
                    is MdInline.Code -> withStyle(
                        inherited + SpanStyle(
                            fontFamily = FontFamily.Monospace,
                            background = codeBackground,
                            fontSize = 13.sp,
                        ),
                    ) { append(node.text) }
                    is MdInline.Bold -> withStyle(inherited + SpanStyle(fontWeight = FontWeight.Bold)) {
                        appendNodes(node.children, inherited + SpanStyle(fontWeight = FontWeight.Bold))
                    }
                    is MdInline.Italic -> withStyle(inherited + SpanStyle(fontStyle = FontStyle.Italic)) {
                        appendNodes(node.children, inherited + SpanStyle(fontStyle = FontStyle.Italic))
                    }
                    is MdInline.BoldItalic -> withStyle(inherited + SpanStyle(fontWeight = FontWeight.Bold, fontStyle = FontStyle.Italic)) {
                        appendNodes(node.children, inherited + SpanStyle(fontWeight = FontWeight.Bold, fontStyle = FontStyle.Italic))
                    }
                    is MdInline.Strike -> withStyle(inherited + SpanStyle(textDecoration = TextDecoration.LineThrough)) {
                        appendNodes(node.children, inherited + SpanStyle(textDecoration = TextDecoration.LineThrough))
                    }
                    is MdInline.Link -> {
                        val resolved = MarkdownUrls.resolveLink(node.url, owner, repo, branch)
                        if (resolved != null) {
                            val linkStyle = inherited + SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline)
                            pushStringAnnotation("URL", resolved)
                            withStyle(linkStyle) {
                                appendNodes(node.children, linkStyle)
                            }
                            pop()
                        } else {
                            appendNodes(node.children, inherited)
                        }
                    }
                    is MdInline.Image -> append(if (node.alt.isNotBlank()) "[图片：${node.alt}]" else "[图片]")
                }
            }
        }
        appendNodes(inlines, SpanStyle())
    }
}

@Composable
private fun InlineClickableText(
    annotated: AnnotatedString,
    style: TextStyle,
    modifier: Modifier,
    maxLines: Int,
    onOpenLink: (String) -> Unit,
) {
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    val hasLinks = remember(annotated) { annotated.getStringAnnotations("URL", 0, annotated.length).isNotEmpty() }
    val clickModifier = if (hasLinks) {
        Modifier.pointerInput(annotated) {
            detectTapGestures { position ->
                val result = layout ?: return@detectTapGestures
                val offset = result.getOffsetForPosition(position).coerceIn(0, (annotated.length - 1).coerceAtLeast(0))
                val annotation = annotated.getStringAnnotations("URL", offset, offset + 1).firstOrNull()
                if (annotation != null) onOpenLink(annotation.item)
            }
        }
    } else {
        Modifier
    }
    BasicText(
        text = annotated,
        modifier = modifier.then(clickModifier),
        style = style,
        maxLines = maxLines,
        onTextLayout = { layout = it },
    )
}

@Composable
private fun CodeBlockView(language: String, code: String) {
    val colors = MochiTheme.colorScheme
    val context = LocalContext.current
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(1600)
            copied = false
        }
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(MochiRoundedRectangle(12.dp))
            .background(colors.surfaceContainerHigh),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(start = 12.dp, end = 6.dp, top = 4.dp, bottom = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = language.ifBlank { "code" }.lowercase(),
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = if (copied) "已复制" else "复制",
                style = MochiTheme.textStyles.labelSmall,
                color = colors.primary,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable {
                        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                        clipboard?.setPrimaryClip(ClipData.newPlainText("GitNote code", code))
                        copied = true
                    }
                    .padding(horizontal = 8.dp, vertical = 4.dp),
            )
        }
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(start = 12.dp, end = 12.dp, bottom = 10.dp, top = 2.dp),
        ) {
            BasicText(
                text = code.ifEmpty { " " },
                style = TextStyle(
                    fontFamily = FontFamily.Monospace,
                    fontSize = 12.sp,
                    lineHeight = 18.sp,
                    color = colors.onSurface,
                ),
                softWrap = false,
            )
        }
    }
}

@Composable
private fun MarkdownTableView(
    table: MdBlock.Table,
    owner: String,
    repo: String,
    branch: String,
    onOpenLink: (String) -> Unit,
) {
    val colors = MochiTheme.colorScheme
    val columns = table.headers.size.coerceAtLeast(1)
    val weights = remember(table) {
        List(columns) { index ->
            val maxHeader = table.headers.getOrNull(index).orEmpty().plainTextLength()
            val maxCell = table.rows.maxOfOrNull { row -> row.getOrNull(index).orEmpty().plainTextLength() } ?: 0
            maxOf(6, minOf(26, maxOf(maxHeader, maxCell))).toFloat()
        }
    }
    val cellStyle = MochiTheme.textStyles.footnote.copy(color = colors.onSurface, lineHeight = 20.sp)
    val headerStyle = cellStyle.copy(fontWeight = FontWeight.SemiBold)
    BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
        val tableWidth = maxOf(maxWidth, (columns * 112).dp)
        Box(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
            Column(
                modifier = Modifier
                    .width(tableWidth)
                    .clip(MochiRoundedRectangle(12.dp))
                    .background(colors.surfaceContainerLow)
                    .padding(1.dp),
                verticalArrangement = Arrangement.spacedBy(1.dp),
            ) {
                @Composable
                fun TableRow(cells: List<List<MdInline>>, header: Boolean) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(if (header) colors.surfaceContainerHigh else colors.surfaceContainerLow),
                    ) {
                        for (column in 0 until columns) {
                            val alignment = table.alignments.getOrNull(column) ?: MdAlign.START
                            val cellModifier = Modifier
                                .weight(weights[column])
                                .padding(horizontal = 10.dp, vertical = 8.dp)
                            Box(modifier = cellModifier) {
                                val nodes = cells.getOrNull(column).orEmpty()
                                val contentModifier = when (alignment) {
                                    MdAlign.CENTER -> Modifier.align(Alignment.Center)
                                    MdAlign.END -> Modifier.align(Alignment.CenterEnd)
                                    MdAlign.START -> Modifier.align(Alignment.CenterStart)
                                }
                                MarkdownInlineText(
                                    inlines = nodes,
                                    style = if (header) headerStyle else cellStyle,
                                    owner = owner,
                                    repo = repo,
                                    branch = branch,
                                    onOpenLink = onOpenLink,
                                    modifier = contentModifier,
                                )
                            }
                        }
                    }
                }
                TableRow(table.headers, header = true)
                table.rows.forEach { row -> TableRow(row, header = false) }
            }
        }
    }
}

@Composable
private fun MarkdownImageView(
    alt: String,
    rawUrl: String,
    owner: String,
    repo: String,
    branch: String,
    onOpenLink: (String) -> Unit,
    heightDp: Int? = null,
) {
    if (MarkdownUrls.isDecorativeBadge(rawUrl, alt)) return
    val colors = MochiTheme.colorScheme
    val container = LocalAppContainer.current
    val boxHeight = heightDp?.dp ?: 240.dp
    val imageHeight = heightDp?.dp ?: 220.dp
    val resolvedUrl = remember(rawUrl, owner, repo, branch) {
        val resolved = MarkdownUrls.resolveImage(rawUrl, owner, repo, branch)
        if (resolved != null && resolved.startsWith("http")) resolved else container.repository.resolveUrl(resolved)
    }
    var loaded by remember(resolvedUrl) { mutableStateOf(false) }
    var failed by remember(resolvedUrl) { mutableStateOf(false) }
    LaunchedEffect(resolvedUrl) {
        if (!resolvedUrl.isNullOrBlank()) {
            delay(12_000)
            if (!loaded) {
                loaded = false
                failed = true
            }
        }
    }
    val shape = MochiRoundedRectangle(14.dp)
    Column(modifier = Modifier.fillMaxWidth()) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(if (heightDp != null) boxHeight else 240.dp)
                .clip(shape)
                .background(colors.surfaceContainerHigh)
                .clickable(enabled = !resolvedUrl.isNullOrBlank()) {
                    resolvedUrl?.takeIf { MarkdownUrls.isImageUrl(it) }?.let(onOpenLink)
                },
            contentAlignment = Alignment.Center,
        ) {
            if (resolvedUrl.isNullOrBlank() || failed) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.padding(16.dp),
                ) {
                    MochiLucideIcon("image-off", size = 22.dp, tint = colors.onSurfaceVariant)
                    Text(
                        text = if (resolvedUrl.isNullOrBlank()) "图片地址无效" else "图片加载失败",
                        style = MochiTheme.textStyles.labelSmall,
                        color = colors.onSurfaceVariant,
                    )
                }
            } else {
                if (!loaded) {
                    Text(
                        text = "图片加载中…",
                        style = MochiTheme.textStyles.labelSmall,
                        color = colors.onSurfaceVariant,
                    )
                }
                AsyncImage(
                    model = resolvedUrl,
                    contentDescription = alt.ifBlank { "README 图片" },
                    modifier = Modifier.fillMaxWidth().height(imageHeight),
                    contentScale = ContentScale.Fit,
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
            }
        }
        if (alt.isNotBlank() && !failed) {
            Text(
                text = alt,
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
                modifier = Modifier.padding(start = 4.dp, top = 4.dp),
            )
        }
    }
}

private fun List<MdInline>.plainTextLength(): Int {
    fun count(nodes: List<MdInline>): Int = nodes.sumOf { node ->
        when (node) {
            is MdInline.Text -> node.text.length
            is MdInline.Code -> node.text.length
            is MdInline.Link -> count(node.children)
            is MdInline.Bold -> count(node.children)
            is MdInline.Italic -> count(node.children)
            is MdInline.BoldItalic -> count(node.children)
            is MdInline.Strike -> count(node.children)
            is MdInline.Image -> node.alt.length + 4
            MdInline.LineBreak -> 0
        }
    }
    return count(this)
}
