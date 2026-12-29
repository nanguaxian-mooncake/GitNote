package com.gitnote.app.core.markdown

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.sp

fun releaseNotesIsLong(markdown: String): Boolean {
    val trimmed = markdown.trim()
    if (trimmed.isEmpty()) return false
    return trimmed.length > 180 || trimmed.count { it == '\n' } >= 4 || MarkdownParser.parse(trimmed).size > 4
}

fun buildReleaseNotesAnnotatedString(
    markdown: String,
    owner: String,
    repo: String,
    branch: String,
    baseDir: String,
    linkColor: Color,
    codeBackground: Color,
): AnnotatedString {
    val blocks = MarkdownParser.parse(markdown)
    return buildAnnotatedString {
        var hasContent = false
        fun separator() {
            if (hasContent) append("\n")
        }
        fun appendBlock(block: MdBlock, depth: Int) {
            when (block) {
                is MdBlock.Heading -> {
                    separator()
                    val style = SpanStyle(fontWeight = FontWeight.Bold)
                    withStyle(style) {
                        appendMarkdownInlines(block.inlines, owner, repo, branch, baseDir, linkColor, codeBackground, style)
                    }
                    append("\n")
                    hasContent = true
                }
                is MdBlock.Paragraph -> {
                    separator()
                    appendMarkdownInlines(block.inlines, owner, repo, branch, baseDir, linkColor, codeBackground)
                    append("\n")
                    hasContent = true
                }
                is MdBlock.ListBlock -> {
                    separator()
                    block.items.forEach { item ->
                        val indent = "  ".repeat(item.depth.coerceAtMost(3))
                        val marker = when {
                            item.checked == true -> "☑"
                            item.checked == false -> "☐"
                            else -> item.marker
                        }
                        append("$indent$marker ")
                        appendMarkdownInlines(item.inlines, owner, repo, branch, baseDir, linkColor, codeBackground)
                        append("\n")
                    }
                    hasContent = true
                }
                is MdBlock.CodeBlock -> {
                    separator()
                    val style = SpanStyle(fontFamily = FontFamily.Monospace, fontSize = 12.sp)
                    withStyle(style) {
                        append(block.code)
                    }
                    append("\n")
                    hasContent = true
                }
                is MdBlock.Quote -> {
                    separator()
                    block.blocks.forEach { child ->
                        if (child is MdBlock.Paragraph) {
                            append(if (depth == 0) "▎ " else "  ")
                            appendMarkdownInlines(child.inlines, owner, repo, branch, baseDir, linkColor, codeBackground)
                            append("\n")
                        } else {
                            appendBlock(child, depth + 1)
                        }
                    }
                    hasContent = true
                }
                is MdBlock.Table -> {
                    separator()
                    tableLines(block).forEach { cells ->
                        append(cells.joinToString(" ｜ "))
                        append("\n")
                    }
                    hasContent = true
                }
                is MdBlock.ImageBlock -> {
                    if (block.alt.isNotBlank()) {
                        separator()
                        append("[图片：${block.alt}]\n")
                        hasContent = true
                    }
                }
                MdBlock.ThematicBreak -> {
                    separator()
                    append("────────\n")
                    hasContent = true
                }
            }
        }
        blocks.forEach { appendBlock(it, 0) }
    }
}

private fun tableLines(table: MdBlock.Table): List<List<String>> {
    fun cellText(nodes: List<MdInline>): String = buildString {
        fun appendNodes(list: List<MdInline>) {
            for (node in list) {
                when (node) {
                    is MdInline.Text -> append(node.text)
                    is MdInline.Code -> append(node.text)
                    is MdInline.Bold -> appendNodes(node.children)
                    is MdInline.Italic -> appendNodes(node.children)
                    is MdInline.BoldItalic -> appendNodes(node.children)
                    is MdInline.Strike -> appendNodes(node.children)
                    is MdInline.Link -> appendNodes(node.children)
                    is MdInline.Image -> if (node.alt.isNotBlank()) append(node.alt)
                    MdInline.LineBreak -> append(' ')
                }
            }
        }
        appendNodes(nodes)
    }
    val header = table.headers.map { cellText(it).trim() }
    val rows = table.rows.map { row -> row.map { cellText(it).trim() } }
    return listOf(header) + rows
}
