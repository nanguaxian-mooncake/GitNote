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
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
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
import androidx.compose.ui.text.style.TextOverflow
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
    baseDir: String = "",
    showBadges: Boolean = true,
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
                baseDir = baseDir,
                onOpenLink = onOpenLink,
                nested = false,
                showBadges = showBadges,
            )
        }
    }
}

@Composable
fun MarkdownBlockView(
    block: MdBlock,
    owner: String,
    repo: String,
    branch: String,
    baseDir: String,
    onOpenLink: (String) -> Unit,
    nested: Boolean = false,
    showBadges: Boolean = true,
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
                    baseDir = baseDir,
                    onOpenLink = onOpenLink,
                )
            }
        }
        is MdBlock.Paragraph -> {
            val style = if (nested) {
                textStyles.footnote.copy(color = colors.onSurfaceVariant, lineHeight = 22.sp)
            } else {
                textStyles.body.copy(color = colors.onSurface, lineHeight = 25.sp)
            }
            ParagraphView(block.inlines, style, owner, repo, branch, baseDir, onOpenLink, showBadges)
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
                        MarkdownBlockView(child, owner, repo, branch, baseDir, onOpenLink, nested = true, showBadges = showBadges)
                    }
                }
            }
        }
        is MdBlock.ListBlock -> {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(7.dp),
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
                            style = textStyles.body.copy(color = colors.onSurface, lineHeight = 24.sp),
                            owner = owner,
                            repo = repo,
                            branch = branch,
                            baseDir = baseDir,
                            onOpenLink = onOpenLink,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
        is MdBlock.Table -> MarkdownTableView(block, owner, repo, branch, baseDir, onOpenLink)
        is MdBlock.ImageBlock -> if (showBadges && MarkdownUrls.isBadge(block.url, block.alt)) {
            Row(modifier = Modifier.fillMaxWidth()) {
                BadgeImageView(block.alt, block.url, owner, repo, branch, baseDir, onOpenLink)
            }
        } else {
            MarkdownImageView(block.alt, block.url, owner, repo, branch, baseDir, onOpenLink, block.heightDp)
        }
        MdBlock.ThematicBreak -> Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 4.dp)
                .height(1.dp)
                .background(colors.outlineVariant),
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ParagraphView(
    inlines: List<MdInline>,
    style: TextStyle,
    owner: String,
    repo: String,
    branch: String,
    baseDir: String,
    onOpenLink: (String) -> Unit,
    showBadges: Boolean,
) {
    val hasImage = inlines.any { it is MdInline.Image }
    if (!hasImage) {
        MarkdownInlineText(inlines, style, owner, repo, branch, baseDir, onOpenLink)
        return
    }
    val chunks = remember(inlines) {
        val result = ArrayList<ParagraphChunk>()
        val current = ArrayList<MdInline>()
        val badges = ArrayList<MdInline.Image>()
        fun flushText() {
            if (current.isNotEmpty()) {
                result.add(ParagraphChunk.Text(ArrayList(current)))
                current.clear()
            }
        }
        fun flushBadges() {
            if (badges.isNotEmpty()) {
                result.add(ParagraphChunk.Badges(ArrayList(badges)))
                badges.clear()
            }
        }
        fun flushTextIfVisible() {
            if (current.any { it !is MdInline.LineBreak && !(it is MdInline.Text && it.text.isBlank()) }) {
                flushText()
            } else {
                current.clear()
            }
        }
        for (inline in inlines) {
            if (inline is MdInline.Image) {
                if (MarkdownUrls.isBadge(inline.url, inline.alt)) {
                    flushTextIfVisible()
                    badges.add(inline)
                } else {
                    flushTextIfVisible()
                    flushBadges()
                    result.add(ParagraphChunk.BlockImage(inline.alt, inline.url))
                }
            } else {
                current.add(inline)
            }
        }
        flushTextIfVisible()
        flushBadges()
        result
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        chunks.forEach { chunk ->
            when (chunk) {
                is ParagraphChunk.Text -> MarkdownInlineText(chunk.inlines, style, owner, repo, branch, baseDir, onOpenLink)
                is ParagraphChunk.BlockImage -> MarkdownImageView(chunk.alt, chunk.url, owner, repo, branch, baseDir, onOpenLink)
                is ParagraphChunk.Badges -> if (showBadges) {
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        chunk.items.forEach { badge ->
                            BadgeImageView(alt = badge.alt, rawUrl = badge.url, owner = owner, repo = repo, branch = branch, baseDir = baseDir, onOpenLink = onOpenLink)
                        }
                    }
                }
            }
        }
    }
}

private sealed interface ParagraphChunk {
    data class Text(val inlines: List<MdInline>) : ParagraphChunk
    data class BlockImage(val alt: String, val url: String) : ParagraphChunk
    data class Badges(val items: List<MdInline.Image>) : ParagraphChunk
}

@Composable
private fun MarkdownInlineText(
    inlines: List<MdInline>,
    style: TextStyle,
    owner: String,
    repo: String,
    branch: String,
    baseDir: String,
    onOpenLink: (String) -> Unit,
    modifier: Modifier = Modifier,
    maxLines: Int = Int.MAX_VALUE,
) {
    val colors = MochiTheme.colorScheme
    val annotated = remember(inlines, owner, repo, branch, baseDir, colors.primary, colors.surfaceContainerHigh) {
        buildMarkdownAnnotatedString(inlines, owner, repo, branch, baseDir, colors.primary, colors.surfaceContainerHigh)
    }
    MarkdownLinkText(annotated = annotated, style = style, modifier = modifier, maxLines = maxLines, onOpenLink = onOpenLink)
}

fun buildMarkdownAnnotatedString(
    inlines: List<MdInline>,
    owner: String,
    repo: String,
    branch: String,
    baseDir: String,
    linkColor: Color,
    codeBackground: Color,
): AnnotatedString {
    return buildAnnotatedString {
        appendMarkdownInlines(inlines, owner, repo, branch, baseDir, linkColor, codeBackground)
    }
}

fun AnnotatedString.Builder.appendMarkdownInlines(
    inlines: List<MdInline>,
    owner: String,
    repo: String,
    branch: String,
    baseDir: String,
    linkColor: Color,
    codeBackground: Color,
    inherited: SpanStyle = SpanStyle(),
) {
    fun appendNodes(nodes: List<MdInline>, style: SpanStyle) {
        for (node in nodes) {
            when (node) {
                is MdInline.Text -> append(node.text)
                is MdInline.LineBreak -> append('\n')
                is MdInline.Code -> withStyle(
                    style + SpanStyle(
                        fontFamily = FontFamily.Monospace,
                        background = codeBackground,
                        fontSize = 13.sp,
                    ),
                ) { append(node.text) }
                is MdInline.Bold -> {
                    val next = style + SpanStyle(fontWeight = FontWeight.Bold)
                    withStyle(next) { appendNodes(node.children, next) }
                }
                is MdInline.Italic -> {
                    val next = style + SpanStyle(fontStyle = FontStyle.Italic)
                    withStyle(next) { appendNodes(node.children, next) }
                }
                is MdInline.BoldItalic -> {
                    val next = style + SpanStyle(fontWeight = FontWeight.Bold, fontStyle = FontStyle.Italic)
                    withStyle(next) { appendNodes(node.children, next) }
                }
                is MdInline.Strike -> {
                    val next = style + SpanStyle(textDecoration = TextDecoration.LineThrough)
                    withStyle(next) { appendNodes(node.children, next) }
                }
                is MdInline.Link -> {
                    val resolved = MarkdownUrls.resolveLink(node.url, owner, repo, branch, baseDir)
                    if (resolved != null) {
                        val linkStyle = style + SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline)
                        pushStringAnnotation("URL", resolved)
                        withStyle(linkStyle) {
                            appendNodes(node.children, linkStyle)
                        }
                        pop()
                    } else {
                        appendNodes(node.children, style)
                    }
                }
                is MdInline.Image -> append(if (node.alt.isNotBlank()) "[图片：${node.alt}]" else "[图片]")
            }
        }
    }
    appendNodes(inlines, inherited)
}

@Composable
fun MarkdownLinkText(
    annotated: AnnotatedString,
    style: TextStyle,
    modifier: Modifier = Modifier,
    maxLines: Int = Int.MAX_VALUE,
    overflow: TextOverflow = TextOverflow.Clip,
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
        overflow = overflow,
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
                    lineHeight = 19.sp,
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
    baseDir: String,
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
    val cellStyle = MochiTheme.textStyles.footnote.copy(color = colors.onSurface, lineHeight = 21.sp)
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
                                    baseDir = baseDir,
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
private fun resolveImageForDisplay(
    rawUrl: String,
    owner: String,
    repo: String,
    branch: String,
    baseDir: String,
): String? {
    val container = LocalAppContainer.current
    val resolved = remember(rawUrl, owner, repo, branch, baseDir) {
        val url = MarkdownUrls.resolveImage(rawUrl, owner, repo, branch, baseDir)
        container.repository.resolveImageUrl(url)
    }
    return resolved
}

@Composable
private fun BadgeImageView(
    alt: String,
    rawUrl: String,
    owner: String,
    repo: String,
    branch: String,
    baseDir: String,
    onOpenLink: (String) -> Unit,
) {
    val colors = MochiTheme.colorScheme
    val resolvedUrl = resolveImageForDisplay(rawUrl, owner, repo, branch, baseDir)
    var failed by remember(resolvedUrl) { mutableStateOf(false) }
    if (resolvedUrl.isNullOrBlank() || failed) {
        Text(
            text = alt.ifBlank { "徽章" },
            style = MochiTheme.textStyles.labelSmall,
            color = colors.onSurfaceVariant,
            modifier = Modifier
                .clip(MochiCapsuleShape)
                .background(colors.surfaceContainerHigh)
                .padding(horizontal = 8.dp, vertical = 4.dp),
        )
        return
    }
    AsyncImage(
        model = resolvedUrl,
        contentDescription = alt.ifBlank { "徽章" },
        modifier = Modifier
            .height(20.dp)
            .wrapContentWidth()
            .clip(RoundedCornerShape(4.dp))
            .clickable(enabled = MarkdownUrls.isImageUrl(resolvedUrl)) { onOpenLink(resolvedUrl) },
        contentScale = ContentScale.Fit,
        onError = { failed = true },
    )
}

@Composable
private fun MarkdownImageView(
    alt: String,
    rawUrl: String,
    owner: String,
    repo: String,
    branch: String,
    baseDir: String,
    onOpenLink: (String) -> Unit,
    heightDp: Int? = null,
) {
    val colors = MochiTheme.colorScheme
    val resolvedUrl = resolveImageForDisplay(rawUrl, owner, repo, branch, baseDir)
    var loaded by remember(resolvedUrl) { mutableStateOf(false) }
    var failed by remember(resolvedUrl) { mutableStateOf(false) }
    LaunchedEffect(resolvedUrl) {
        if (!resolvedUrl.isNullOrBlank()) {
            delay(25_000)
            if (!loaded && !failed) {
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
                .then(if (heightDp != null) Modifier.height((heightDp + 20).dp) else Modifier.heightIn(min = 80.dp, max = 420.dp))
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
                        text = if (resolvedUrl.isNullOrBlank()) "图片地址无效" else "图片加载失败，可点击查看原图",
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
                    modifier = if (heightDp != null) {
                        Modifier.fillMaxWidth().height(heightDp.dp)
                    } else {
                        Modifier.fillMaxWidth().heightIn(min = 80.dp, max = 420.dp)
                    },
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

private val MochiCapsuleShape = RoundedCornerShape(50)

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
