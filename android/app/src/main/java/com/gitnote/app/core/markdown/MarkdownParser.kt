package com.gitnote.app.core.markdown

sealed interface MdBlock {
    data class Heading(val level: Int, val inlines: List<MdInline>) : MdBlock
    data class Paragraph(val inlines: List<MdInline>) : MdBlock
    data class CodeBlock(val language: String, val code: String) : MdBlock
    data class Quote(val blocks: List<MdBlock>) : MdBlock
    data class ListBlock(val items: List<MdListItem>) : MdBlock
    data class Table(
        val headers: List<List<MdInline>>,
        val alignments: List<MdAlign>,
        val rows: List<List<List<MdInline>>>,
    ) : MdBlock
    data class ImageBlock(val alt: String, val url: String, val heightDp: Int? = null) : MdBlock
    data object ThematicBreak : MdBlock
}

enum class MdAlign { START, CENTER, END }

data class MdListItem(
    val marker: String,
    val ordered: Boolean,
    val depth: Int,
    val checked: Boolean?,
    val inlines: List<MdInline>,
)

sealed interface MdInline {
    data class Text(val text: String) : MdInline
    data class Bold(val children: List<MdInline>) : MdInline
    data class Italic(val children: List<MdInline>) : MdInline
    data class BoldItalic(val children: List<MdInline>) : MdInline
    data class Strike(val children: List<MdInline>) : MdInline
    data class Code(val text: String) : MdInline
    data class Link(val children: List<MdInline>, val url: String) : MdInline
    data class Image(val alt: String, val url: String) : MdInline
    data object LineBreak : MdInline
}

object MarkdownParser {
    private val FENCE_RE = Regex("^ {0,3}(`{3,}|~{3,})[ \\t]*([^\\s`]*)[^`]*$")
    private val HEADING_RE = Regex("^ {0,3}(#{1,6})(?:[ \\t]+(.*?))?[ \\t]*#*[ \\t]*$")
    private val HR_RE = Regex("^ {0,3}([-*_])(?:[ \\t]*\\1){2,}[ \\t]*$")
    private val SETEXT_RE = Regex("^ {0,3}(=+|-+)[ \\t]*$")
    private val LIST_RE = Regex("^( *)([-+*]|\\d{1,9}[.)])[ \\t]+(.*)$")
    private val QUOTE_RE = Regex("^ {0,3}>[ ]?(.*)$")
    private val ALERT_MARKER_RE = Regex("^\\s*\\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\\]\\s*", RegexOption.IGNORE_CASE)
    private val REF_DEF_RE = Regex("^ {0,3}\\[([^\\]]+)\\]:[ \\t]*<?(\\S+?)>?(?:[ \\t]+[\"'(](.*)[\"')])?[ \\t]*$")
    private val TABLE_DELIM_RE = Regex("^ *\\|? *:?-{2,}:? *(\\| *:?-{2,}:? *)*\\|? *$")
    private val HTML_IMG_RE = Regex("<img\\b[^>]*>", RegexOption.IGNORE_CASE)
    private val HTML_ATTR_RE = Regex("([a-zA-Z-]+)\\s*=\\s*[\"']([^\"']*)[\"']")

    fun parse(markdown: String): List<MdBlock> {
        if (markdown.isBlank()) return emptyList()
        val normalized = markdown.replace("\r\n", "\n").replace('\r', '\n').replace("\t", "    ")
        val refs = mutableMapOf<String, String>()
        val lines = ArrayList<String>()
        var fence: String? = null
        for (line in normalized.split('\n')) {
            val fenceMatch = FENCE_RE.find(line)
            if (fence != null) {
                lines.add(line)
                if (fenceMatch != null && fenceMatch.groupValues[1].startsWith(fence.substring(0, 1)) && fenceMatch.groupValues[1].length >= fence.length && fenceMatch.groupValues[2].isEmpty()) {
                    fence = null
                }
                continue
            }
            if (fenceMatch != null) {
                fence = fenceMatch.groupValues[1]
                lines.add(line)
                continue
            }
            val refMatch = REF_DEF_RE.find(line)
            if (refMatch != null) {
                refs[refMatch.groupValues[1].trim().lowercase()] = refMatch.groupValues[2].trim()
                continue
            }
            lines.add(line)
        }
        return parseBlocks(lines, refs)
    }

    private fun parseBlocks(lines: List<String>, refs: Map<String, String>): List<MdBlock> {
        val blocks = ArrayList<MdBlock>()
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            if (line.isBlank()) {
                i++
                continue
            }
            val fenceMatch = FENCE_RE.find(line)
            if (fenceMatch != null) {
                val marker = fenceMatch.groupValues[1]
                val char = marker[0]
                val language = fenceMatch.groupValues[2].trim()
                val code = StringBuilder()
                i++
                while (i < lines.size) {
                    val close = FENCE_RE.find(lines[i])
                    if (close != null && close.groupValues[1].startsWith(char.toString()) && close.groupValues[1].length >= marker.length && close.groupValues[2].isEmpty()) {
                        i++
                        break
                    }
                    if (code.isNotEmpty()) code.append('\n')
                    code.append(lines[i])
                    i++
                }
                blocks.add(MdBlock.CodeBlock(language, code.toString()))
                continue
            }
            val headingMatch = HEADING_RE.find(line)
            if (headingMatch != null) {
                val level = headingMatch.groupValues[1].length
                val text = headingMatch.groupValues[2].trim()
                blocks.add(MdBlock.Heading(level, InlineParser(refs).parse(text)))
                i++
                continue
            }
            if (HR_RE.matches(line)) {
                blocks.add(MdBlock.ThematicBreak)
                i++
                continue
            }
            if (i + 1 < lines.size && SETEXT_RE.matches(lines[i + 1]) && !isBlockStart(lines, i, refs)) {
                val level = if (lines[i + 1].trim().startsWith("=")) 1 else 2
                blocks.add(MdBlock.Heading(level, InlineParser(refs).parse(line.trim())))
                i += 2
                continue
            }
            if (QUOTE_RE.matches(line)) {
                val inner = ArrayList<String>()
                while (i < lines.size) {
                    val quoteMatch = QUOTE_RE.matchEntire(lines[i])
                    if (quoteMatch != null) {
                        inner.add(quoteMatch.groupValues[1])
                        i++
                    } else if (lines[i].isBlank() && i + 1 < lines.size && QUOTE_RE.matches(lines[i + 1])) {
                        inner.add("")
                        i++
                    } else {
                        break
                    }
                }
                if (inner.isNotEmpty()) {
                    inner[0] = inner[0].replaceFirst(ALERT_MARKER_RE, "")
                }
                blocks.add(MdBlock.Quote(parseBlocks(inner, refs)))
                continue
            }
            val listMatch = LIST_RE.find(line)
            if (listMatch != null) {
                val items = ArrayList<MdListItem>()
                val firstMarker = listMatch.groupValues[2]
                val blockOrdered = firstMarker.last().isDigit() || firstMarker.endsWith(".") || firstMarker.endsWith(")")
                while (i < lines.size) {
                    val match = LIST_RE.find(lines[i])
                    if (match == null) break
                    val indent = match.groupValues[1].length
                    val rawMarker = match.groupValues[2]
                    val ordered = rawMarker.last().isDigit() || rawMarker.endsWith(".") || rawMarker.endsWith(")")
                    val depth = (indent / 2).coerceIn(0, 5)
                    var content = match.groupValues[3]
                    var checked: Boolean? = null
                    val taskMatch = Regex("^\\[([ xX])]\\s+(.*)$").find(content)
                    if (taskMatch != null) {
                        checked = taskMatch.groupValues[1].equals("x", ignoreCase = true)
                        content = taskMatch.groupValues[2]
                    }
                    val textBuilder = StringBuilder(content)
                    i++
                    while (i < lines.size && !lines[i].isBlank() && LIST_RE.find(lines[i]) == null) {
                        val next = lines[i]
                        if (next.startsWith("  ") && !isBlockStart(lines, i, refs)) {
                            textBuilder.append('\n').append(next.trim())
                            i++
                        } else {
                            break
                        }
                    }
                    val marker = if (ordered) rawMarker else "•"
                    items.add(MdListItem(marker, ordered, depth, checked, InlineParser(refs).parse(textBuilder.toString())))
                    if (i < lines.size && lines[i].isBlank()) {
                        var look = i + 1
                        while (look < lines.size && lines[look].isBlank()) look++
                        val nextList = if (look < lines.size) LIST_RE.find(lines[look]) else null
                        if (nextList != null) {
                            val nextMarker = nextList.groupValues[2]
                            val nextOrdered = nextMarker.last().isDigit() || nextMarker.endsWith(".") || nextMarker.endsWith(")")
                            if (nextOrdered == blockOrdered) {
                                i = look
                                continue
                            }
                        }
                        break
                    }
                }
                blocks.add(MdBlock.ListBlock(items))
                continue
            }
            if (isTableStart(lines, i)) {
                val headers = splitTableRow(lines[i]).map { InlineParser(refs).parse(it) }
                val alignments = parseTableAlignments(lines[i + 1])
                i += 2
                val rows = ArrayList<List<List<MdInline>>>()
                while (i < lines.size && lines[i].isNotBlank() && lines[i].contains('|') && !isFenceLine(lines[i])) {
                    val cells = splitTableRow(lines[i])
                    val padded = List(headers.size) { index -> cells.getOrElse(index) { "" } }
                    rows.add(padded.map { InlineParser(refs).parse(it) })
                    i++
                }
                blocks.add(MdBlock.Table(headers, alignments, rows))
                continue
            }
            if (line.trimStart().startsWith("<")) {
                val htmlResult = parseHtmlBlock(lines, i, refs)
                if (htmlResult != null) {
                    blocks.addAll(htmlResult.blocks)
                    i = htmlResult.nextIndex
                    continue
                }
            }
            // Paragraph
            val paragraph = ArrayList<String>()
            while (i < lines.size && lines[i].isNotBlank()) {
                if (paragraph.isNotEmpty() && isBlockStart(lines, i, refs)) break
                if (paragraph.isNotEmpty() && i + 1 < lines.size && SETEXT_RE.matches(lines[i + 1])) break
                paragraph.add(lines[i].trim())
                i++
            }
            if (paragraph.isNotEmpty()) {
                val joined = joinParagraphLines(paragraph)
                val inlines = InlineParser(refs).parse(joined)
                val singleImage = if (inlines.size == 1 && inlines[0] is MdInline.Image) inlines[0] as MdInline.Image else null
                if (singleImage != null) {
                    blocks.add(MdBlock.ImageBlock(singleImage.alt, singleImage.url))
                } else if (inlines.isNotEmpty()) {
                    blocks.add(MdBlock.Paragraph(inlines))
                }
            }
        }
        return coalesceBadges(blocks)
    }

    private fun coalesceBadges(blocks: List<MdBlock>): List<MdBlock> {
        val result = ArrayList<MdBlock>(blocks.size)
        val pending = ArrayList<MdInline.Image>()
        fun flush() {
            if (pending.isNotEmpty()) {
                result.add(MdBlock.Paragraph(pending.toList()))
                pending.clear()
            }
        }
        for (block in blocks) {
            if (block is MdBlock.ImageBlock && MarkdownUrls.isBadge(block.url, block.alt)) {
                pending.add(MdInline.Image(block.alt, block.url))
            } else {
                flush()
                result.add(block)
            }
        }
        flush()
        return result
    }

    private fun joinParagraphLines(lines: List<String>): String {
        val sb = StringBuilder()
        for ((index, line) in lines.withIndex()) {
            if (index > 0) {
                val previousHardBreak = lines[index - 1].endsWith("  ") || lines[index - 1].endsWith("\\")
                sb.append(if (previousHardBreak) "\n" else " ")
            }
            sb.append(line.trimEnd('\\').trim())
        }
        return sb.toString()
    }

    private fun isFenceLine(line: String): Boolean = FENCE_RE.matches(line)

    private fun isTableStart(lines: List<String>, index: Int): Boolean {
        if (index + 1 >= lines.size) return false
        val header = lines[index]
        val delim = lines[index + 1]
        if (!header.contains('|') || !TABLE_DELIM_RE.matches(delim)) return false
        val headerCells = splitTableRow(header).size
        val delimCells = splitTableRow(delim).size
        return headerCells > 0 && headerCells == delimCells
    }

    private fun isBlockStart(lines: List<String>, index: Int, refs: Map<String, String>): Boolean {
        val line = lines[index]
        if (line.isBlank()) return true
        if (FENCE_RE.matches(line) || HEADING_RE.matches(line) || HR_RE.matches(line) || QUOTE_RE.matches(line)) return true
        if (LIST_RE.matches(line)) return true
        if (isTableStart(lines, index)) return true
        if (line.trimStart().startsWith("<") && looksLikeHtmlBlockStart(line)) return true
        return false
    }

    private fun looksLikeHtmlBlockStart(line: String): Boolean {
        val trimmed = line.trimStart().lowercase()
        return listOf("<img", "<br", "<div", "<details", "<summary", "<p", "<table", "<ul", "<ol", "<pre", "<h1", "<h2", "<h3", "<h4", "<h5", "<h6", "<blockquote", "<script", "<style", "<!--").any { trimmed.startsWith(it) }
    }

    private data class HtmlBlockResult(val blocks: List<MdBlock>, val nextIndex: Int)

    private fun parseHtmlBlock(lines: List<String>, start: Int, refs: Map<String, String>): HtmlBlockResult? {
        val first = lines[start].trim()
        val lower = first.lowercase()
        if (!looksLikeHtmlBlockStart(first)) return null
        if (lower.startsWith("<script") || lower.startsWith("<style")) {
            val endTag = if (lower.startsWith("<script")) "</script>" else "</style>"
            val collected = ArrayList<String>()
            var i = start
            while (i < lines.size) {
                val current = lines[i]
                val endIndex = current.lowercase().indexOf(endTag)
                if (endIndex >= 0) {
                    val rest = current.substring(endIndex + endTag.length).trim()
                    if (rest.isNotEmpty()) collected.add(rest)
                    i++
                    break
                }
                i++
            }
            val text = stripHtml(collected.joinToString("\n")).trim()
            return HtmlBlockResult(if (text.isBlank()) emptyList() else listOf(MdBlock.Paragraph(InlineParser(refs).parse(text))), i)
        }
        if (HTML_IMG_RE.containsMatchIn(first)) {
            val blocks = ArrayList<MdBlock>()
            var i = start
            while (i < lines.size && lines[i].isNotBlank()) {
                val line = lines[i]
                val imgMatch = HTML_IMG_RE.find(line)
                if (imgMatch != null) {
                    val attrs = HTML_ATTR_RE.findAll(imgMatch.value).associate { it.groupValues[1].lowercase() to decodeEntities(it.groupValues[2]) }
                    val src = attrs["src"]?.trim().orEmpty()
                    if (src.isNotEmpty()) blocks.add(MdBlock.ImageBlock(attrs["alt"]?.trim().orEmpty(), src, parseHtmlHeight(attrs["height"])))
                    val remaining = stripHtml(line.replace(imgMatch.value, "")).trim()
                    if (remaining.isNotEmpty()) blocks.add(MdBlock.Paragraph(InlineParser(refs).parse(remaining)))
                } else {
                    blocks.addAll(parseBlocks(parseHtmlInnerLines(line, refs), refs))
                }
                i++
                if (!first.lowercase().contains("<details") && !first.lowercase().contains("<table")) break
            }
            return HtmlBlockResult(blocks, i)
        }
        val htmlLines = ArrayList<String>()
        var i = start
        if (first.lowercase().startsWith("<details") || first.lowercase().startsWith("<div") || first.lowercase().startsWith("<table")) {
            var depth = 0
            while (i < lines.size) {
                val current = lines[i]
                htmlLines.add(current)
                depth += Regex("<(details|div|table)\\b", RegexOption.IGNORE_CASE).findAll(current).count()
                depth -= Regex("</(details|div|table)>", RegexOption.IGNORE_CASE).findAll(current).count()
                i++
                if (depth <= 0 && current.contains('>')) break
            }
        } else {
            while (i < lines.size && lines[i].isNotBlank()) {
                htmlLines.add(lines[i])
                i++
            }
        }
        val html = htmlLines.joinToString("\n")
        val blocks = ArrayList<MdBlock>()
        HTML_IMG_RE.findAll(html).forEach { match ->
            val attrs = HTML_ATTR_RE.findAll(match.value).associate { it.groupValues[1].lowercase() to decodeEntities(it.groupValues[2]) }
            val src = attrs["src"]?.trim().orEmpty()
            if (src.isNotEmpty()) blocks.add(MdBlock.ImageBlock(attrs["alt"]?.trim().orEmpty(), src, parseHtmlHeight(attrs["height"])))
        }
        val withLinks = html.replace(
            Regex("<a\\b[^>]*?href\\s*=\\s*[\"']([^\"']+)[\"'][^>]*>([\\s\\S]*?)</a>", RegexOption.IGNORE_CASE),
        ) { match ->
            val href = match.groupValues[1].trim()
            val label = stripHtml(match.groupValues[2]).replace("\n", " ").trim()
            if (label.isBlank()) "" else "[$label]($href)"
        }
        blocks.addAll(parseBlocks(parseHtmlInnerLines(withLinks, refs), refs))
        return HtmlBlockResult(blocks, i)
    }

    private fun parseHtmlHeight(raw: String?): Int? {
        val value = raw?.trim()?.removeSuffix("px")?.removeSuffix("PX")?.toIntOrNull() ?: return null
        return if (value in 20..260) value else null
    }

    private fun parseHtmlInnerLines(html: String, refs: Map<String, String>): List<String> {
        var text = Regex("<summary\\b[^>]*>([\\s\\S]*?)</summary>", RegexOption.IGNORE_CASE).replace(html) { "**${it.groupValues[1]}**" }
        text = text.replace(Regex("<br\\s*/?>", RegexOption.IGNORE_CASE), "\n")
        text = stripHtml(text)
        return text.split('\n')
    }

    private fun splitTableRow(line: String): List<String> {
        var trimmed = line.trim()
        if (trimmed.startsWith("|")) trimmed = trimmed.substring(1)
        if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.dropLast(1)
        val cells = ArrayList<String>()
        val cell = StringBuilder()
        var inCode = false
        var i = 0
        while (i < trimmed.length) {
            val c = trimmed[i]
            when {
                c == '\\' && i + 1 < trimmed.length && trimmed[i + 1] == '|' -> {
                    cell.append('|')
                    i += 2
                }
                c == '`' -> {
                    inCode = !inCode
                    cell.append(c)
                    i++
                }
                c == '|' && !inCode -> {
                    cells.add(cell.toString().trim())
                    cell.clear()
                    i++
                }
                else -> {
                    cell.append(c)
                    i++
                }
            }
        }
        cells.add(cell.toString().trim())
        return cells
    }

    private fun parseTableAlignments(line: String): List<MdAlign> {
        return splitTableRow(line).map { cell ->
            val trimmed = cell.trim()
            when {
                trimmed.startsWith(":") && trimmed.endsWith(":") -> MdAlign.CENTER
                trimmed.endsWith(":") -> MdAlign.END
                else -> MdAlign.START
            }
        }
    }

    fun stripHtml(input: String): String {
        val withoutBlocks = input
            .replace(Regex("<!--[\\s\\S]*?-->"), " ")
            .replace(Regex("<(script|style|noscript|iframe|object|embed)\\b[\\s\\S]*?</\\1>", RegexOption.IGNORE_CASE), " ")
        val withBreaks = withoutBlocks.replace(Regex("<br\\s*/?>", RegexOption.IGNORE_CASE), "\n")
        val withoutTags = withBreaks.replace(Regex("</?[a-zA-Z][^>]*>"), "")
        return decodeEntities(withoutTags).replace("\u200B", "")
    }

    private fun decodeEntities(input: String): String {
        return input
            .replace("&nbsp;", " ")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace("&apos;", "'")
            .replace("&amp;", "&")
            .replace(Regex("&#(\\d{2,6});")) { m ->
                val code = m.groupValues[1].toIntOrNull()
                if (code != null && code in 32..0x10FFFF) String(Character.toChars(code)) else m.value
            }
    }
}

class InlineParser(private val refs: Map<String, String> = emptyMap()) {
    fun parse(text: String): List<MdInline> = mergeText(parseInternal(text, 0))

    private fun parseInternal(s: String, depth: Int): List<MdInline> {
        if (depth > 12) return listOf(MdInline.Text(s))
        val out = ArrayList<MdInline>()
        val buffer = StringBuilder()
        fun flush() {
            if (buffer.isNotEmpty()) {
                out.add(MdInline.Text(buffer.toString()))
                buffer.clear()
            }
        }
        var i = 0
        while (i < s.length) {
            val c = s[i]
            if (c == '\\' && i + 1 < s.length && s[i + 1] in "\\`*_{}[]()#+-.!|>~<&") {
                buffer.append(s[i + 1])
                i += 2
                continue
            }
            if (c == '\n') {
                flush()
                out.add(MdInline.LineBreak)
                i++
                continue
            }
            if (c == '`') {
                var run = 1
                while (i + run < s.length && s[i + run] == '`') run++
                val marker = "`".repeat(run)
                val close = s.indexOf(marker, i + run)
                if (close > i + run) {
                    flush()
                    var code = s.substring(i + run, close).replace('\n', ' ')
                    if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && code.isNotBlank()) code = code.substring(1, code.length - 1)
                    out.add(MdInline.Code(code))
                    i = close + run
                    continue
                }
                buffer.append(marker)
                i += run
                continue
            }
            if (c == '!' && i + 1 < s.length && s[i + 1] == '[') {
                val link = parseLinkAt(s, i + 1, isImage = true, depth = depth)
                if (link != null) {
                    flush()
                    out.add(link.inline)
                    i = link.end
                    continue
                }
            }
            if (c == '[') {
                val link = parseLinkAt(s, i, isImage = false, depth = depth)
                if (link != null) {
                    flush()
                    out.add(link.inline)
                    i = link.end
                    continue
                }
            }
            if (c == '<') {
                val end = s.indexOf('>', i + 1)
                if (end > i + 1) {
                    val inner = s.substring(i + 1, end).trim()
                    if (inner.matches(Regex("(?i)https?://\\S+"))) {
                        flush()
                        out.add(MdInline.Link(listOf(MdInline.Text(inner)), inner))
                        i = end + 1
                        continue
                    }
                    if (inner.matches(Regex("(?i)mailto:[^\\s]+"))) {
                        flush()
                        out.add(MdInline.Link(listOf(MdInline.Text(inner.removePrefix("mailto:"))), inner))
                        i = end + 1
                        continue
                    }
                    if (inner.lowercase().startsWith("br")) {
                        flush()
                        out.add(MdInline.LineBreak)
                        i = end + 1
                        continue
                    }
                    val tagName = inner.trimStart('/').substringBefore(' ').substringBefore('\t').lowercase()
                    if (tagName == "script" || tagName == "style") {
                        val closeTag = "</$tagName>"
                        val closeIndex = s.indexOf(closeTag, end + 1, ignoreCase = true)
                        i = if (closeIndex >= 0) closeIndex + closeTag.length else s.length
                        continue
                    }
                    if (inner.matches(Regex("^/?[a-zA-Z][a-zA-Z0-9-]*(\\s+[^>]*)?/?$"))) {
                        // Raw HTML tag: drop the tag, keep surrounding text.
                        i = end + 1
                        continue
                    }
                }
                buffer.append(c)
                i++
                continue
            }
            if (c == 'h' && (s.startsWith("http://", i, ignoreCase = true) || s.startsWith("https://", i, ignoreCase = true))) {
                val boundary = i == 0 || s[i - 1].isWhitespace() || s[i - 1] in "([<|：:，。；"
                if (boundary) {
                    var end = i
                    while (end < s.length && !s[end].isWhitespace() && s[end] !in "<>\"'") end++
                    var url = s.substring(i, end)
                    val trailing = StringBuilder()
                    while (url.isNotEmpty() && url.last() in ".,;:!?，。；：！？" || url.endsWith(")")) {
                        if (url.endsWith(")")) {
                            val opens = url.count { it == '(' }
                            val closes = url.count { it == ')' }
                            if (closes <= opens) break
                        }
                        trailing.insert(0, url.last())
                        url = url.dropLast(1)
                    }
                    if (url.length > 8) {
                        flush()
                        out.add(MdInline.Link(listOf(MdInline.Text(url)), url))
                        buffer.append(trailing)
                        i = end
                        continue
                    }
                }
            }
            if (c == '~' && i + 1 < s.length && s[i + 1] == '~') {
                val close = s.indexOf("~~", i + 2)
                if (close > i + 2) {
                    flush()
                    out.add(MdInline.Strike(parseInternal(s.substring(i + 2, close), depth + 1)))
                    i = close + 2
                    continue
                }
            }
            if (c == '*' || c == '_') {
                val delimiter = when {
                    i + 2 < s.length && s[i + 1] == c && s[i + 2] == c -> c.toString().repeat(3)
                    i + 1 < s.length && s[i + 1] == c -> c.toString().repeat(2)
                    else -> c.toString()
                }
                val validStart = c != '_' || i == 0 || !s[i - 1].isLetterOrDigit()
                val nextIndex = i + delimiter.length
                val validNext = validStart && nextIndex < s.length && !s[nextIndex].isWhitespace()
                if (validNext) {
                    val close = findClosingDelimiter(s, delimiter, nextIndex, c == '_')
                    if (close > nextIndex) {
                        flush()
                        val inner = parseInternal(s.substring(nextIndex, close), depth + 1)
                        val node = when (delimiter.length) {
                            3 -> MdInline.BoldItalic(inner)
                            2 -> MdInline.Bold(inner)
                            else -> MdInline.Italic(inner)
                        }
                        out.add(node)
                        i = close + delimiter.length
                        continue
                    }
                }
            }
            if (c == '&') {
                val semi = s.indexOf(';', i + 1)
                if (semi in (i + 2)..(i + 10)) {
                    val entity = s.substring(i, semi + 1)
                    val decoded = decodeEntity(entity)
                    if (decoded != null) {
                        buffer.append(decoded)
                        i = semi + 1
                        continue
                    }
                }
            }
            buffer.append(c)
            i++
        }
        flush()
        return out
    }

    private fun findClosingDelimiter(s: String, delimiter: String, start: Int, underscore: Boolean): Int {
        var index = start
        while (true) {
            index = s.indexOf(delimiter, index)
            if (index < 0) return -1
            if (index == start) {
                index += delimiter.length
                continue
            }
            val before = s.getOrNull(index - 1)
            val after = s.getOrNull(index + delimiter.length)
            val valid = before != null && !before.isWhitespace() && before != '\\' && (!underscore || after == null || !after.isLetterOrDigit())
            if (valid) return index
            index += delimiter.length
        }
    }

    private data class ParsedLink(val inline: MdInline, val end: Int)

    private fun parseLinkAt(s: String, start: Int, isImage: Boolean, depth: Int): ParsedLink? {
        var i = start
        if (s.getOrNull(i) != '[') return null
        i++
        val labelStart = i
        var bracketDepth = 0
        var close = -1
        while (i < s.length) {
            val c = s[i]
            if (c == '\\' && i + 1 < s.length) {
                i += 2
                continue
            }
            if (c == '`') {
                val endCode = s.indexOf('`', i + 1)
                if (endCode > i) {
                    i = endCode + 1
                    continue
                }
            }
            if (c == '[') bracketDepth++
            if (c == ']') {
                if (bracketDepth == 0) {
                    close = i
                    break
                }
                bracketDepth--
            }
            i++
        }
        if (close < 0) return null
        val label = s.substring(labelStart, close)
        if (close + 1 < s.length && s[close + 1] == '(') {
            val dest = parseDestination(s, close + 2) ?: return null
            return buildLink(label, dest.url, dest.end, isImage, depth)
        }
        if (close + 1 < s.length && s[close + 1] == '[') {
            val refEnd = s.indexOf(']', close + 2)
            if (refEnd > close + 1) {
                val refLabel = s.substring(close + 2, refEnd).ifBlank { label }.trim().lowercase()
                val url = refs[refLabel] ?: return null
                return buildLink(label, url, refEnd + 1, isImage, depth)
            }
        }
        val shortcut = refs[label.trim().lowercase()]
        if (shortcut != null) return buildLink(label, shortcut, close + 1, isImage, depth)
        return null
    }

    private data class Dest(val url: String, val end: Int)

    private fun parseDestination(s: String, start: Int): Dest? {
        var i = start
        while (i < s.length && s[i].isWhitespace()) i++
        if (i >= s.length) return null
        var url: String
        if (s[i] == '<') {
            val end = s.indexOf('>', i + 1)
            if (end < 0) return null
            url = s.substring(i + 1, end)
            i = end + 1
        } else {
            val sb = StringBuilder()
            var parens = 0
            while (i < s.length) {
                val c = s[i]
                if (c == '\\' && i + 1 < s.length) {
                    sb.append(s[i + 1])
                    i += 2
                    continue
                }
                if (c == '(') parens++
                if (c == ')') {
                    if (parens == 0) break
                    parens--
                }
                if (c.isWhitespace() && parens == 0) break
                sb.append(c)
                i++
            }
            url = sb.toString()
        }
        while (i < s.length && s[i].isWhitespace()) i++
        if (i < s.length && (s[i] == '"' || s[i] == '\'')) {
            val quote = s[i]
            val titleEnd = s.indexOf(quote, i + 1)
            if (titleEnd < 0) return null
            i = titleEnd + 1
        }
        while (i < s.length && s[i].isWhitespace()) i++
        if (i >= s.length || s[i] != ')') return null
        return Dest(url.trim(), i + 1)
    }

    private fun buildLink(label: String, url: String, end: Int, isImage: Boolean, depth: Int): ParsedLink {
        return if (isImage) {
            ParsedLink(MdInline.Image(label.trim(), url.trim()), end)
        } else {
            ParsedLink(MdInline.Link(parseInternal(label, depth + 1), url.trim()), end)
        }
    }

    private fun decodeEntity(entity: String): String? = when (entity.lowercase()) {
        "&amp;" -> "&"
        "&lt;" -> "<"
        "&gt;" -> ">"
        "&quot;" -> "\""
        "&#39;", "&apos;" -> "'"
        "&nbsp;" -> " "
        else -> null
    }

    private fun mergeText(nodes: List<MdInline>): List<MdInline> {
        val merged = ArrayList<MdInline>()
        for (node in nodes) {
            if (node is MdInline.Text && merged.lastOrNull() is MdInline.Text) {
                val last = merged.removeAt(merged.lastIndex) as MdInline.Text
                merged.add(MdInline.Text(last.text + node.text))
            } else {
                merged.add(node)
            }
        }
        return merged
    }
}

object MarkdownUrls {
    private val SCHEME_RE = Regex("^[a-zA-Z][a-zA-Z0-9+.-]*:")

    private fun resolveRepoRelative(rawPath: String, baseDir: String): String? {
        val pathOnly = rawPath.substringBefore('#').substringBefore('?').replace('\\', '/').trim()
        if (pathOnly.isBlank()) return null
        val segments = ArrayList<String>()
        val base = baseDir.replace('\\', '/').trim('/')
        val rootRelative = pathOnly.startsWith("/")
        if (!rootRelative && base.isNotEmpty()) {
            base.split('/').forEach { if (it.isNotBlank()) segments.add(it) }
        }
        var escaped = false
        for (segment in pathOnly.removePrefix("/").split('/')) {
            when (segment) {
                "", "." -> Unit
                ".." -> if (segments.isNotEmpty()) segments.removeAt(segments.lastIndex) else escaped = true
                else -> segments.add(segment.replace(" ", "%20"))
            }
        }
        if (escaped || segments.isEmpty()) return null
        return segments.joinToString("/")
    }

    fun resolveLink(raw: String, owner: String, repo: String, branch: String, baseDir: String = ""): String? {
        val url = raw.trim().removeSurrounding("<", ">").trim()
        if (url.isEmpty() || url.startsWith("#")) return null
        val lower = url.lowercase()
        if (lower.startsWith("javascript:") || lower.startsWith("data:") || lower.startsWith("blob:") || lower.startsWith("file:") || lower.startsWith("vbscript:")) return null
        if (lower.startsWith("mailto:")) return url
        if (lower.startsWith("http://") || lower.startsWith("https://")) return url
        if (lower.startsWith("//")) return "https:$url"
        if (lower.startsWith("www.")) return "https://$url"
        if (SCHEME_RE.containsMatchIn(url)) return null
        if (owner.isBlank() || repo.isBlank()) return null
        val safeBranch = branch.ifBlank { "main" }.trim('/')
        val resolved = resolveRepoRelative(url, baseDir) ?: return null
        val anchor = url.substringAfter('#', "")
        val base = "https://github.com/$owner/$repo/blob/$safeBranch/$resolved"
        return if (anchor.isNotEmpty()) "$base#$anchor" else base
    }

    fun resolveImage(raw: String, owner: String, repo: String, branch: String, baseDir: String = ""): String? {
        var url = raw.trim().removeSurrounding("<", ">").trim()
        if (url.isEmpty()) return null
        val lower = url.lowercase()
        if (lower.startsWith("javascript:") || lower.startsWith("data:") || lower.startsWith("blob:") || lower.startsWith("file:")) return null
        if (lower.startsWith("http://")) url = "https://" + url.removePrefix("http://")
        if (lower.startsWith("//")) url = "https:$url"
        if (url.startsWith("https://")) {
            val githubBlob = Regex("^https://github\\.com/([^/]+)/([^/]+)/(?:blob|raw)/(.+)$", RegexOption.IGNORE_CASE).find(url)
            if (githubBlob != null) {
                val rest = githubBlob.groupValues[3].substringBefore('#').substringBefore('?')
                val firstSlash = rest.indexOf('/')
                if (firstSlash > 0) {
                    return "https://raw.githubusercontent.com/${githubBlob.groupValues[1]}/${githubBlob.groupValues[2]}/${rest}"
                }
            }
            return url
        }
        if (SCHEME_RE.containsMatchIn(url)) return null
        if (owner.isBlank() || repo.isBlank()) return null
        val safeBranch = branch.ifBlank { "main" }.trim('/')
        val resolved = resolveRepoRelative(url, baseDir) ?: return null
        return "https://raw.githubusercontent.com/$owner/$repo/$safeBranch/$resolved"
    }

    fun isImageUrl(url: String): Boolean {
        val lower = url.lowercase()
        return lower.startsWith("https://") || lower.startsWith("http://")
    }

    fun isBadge(rawUrl: String, alt: String = ""): Boolean {
        val lowerUrl = rawUrl.lowercase()
        val lowerAlt = alt.lowercase()
        val hostPatterns = listOf(
            "img.shields.io", "shields.io", "badgen.net", "badge.fury.io", "codecov.io", "coveralls.io",
            "travis-ci.", "actions/workflows", "api.producthunt.com/widgets", "visitor-badge",
            "komarev.com", "seeyoufarm.com",
        )
        if (hostPatterns.any { lowerUrl.contains(it) }) return true
        if (Regex("/badges?/").containsMatchIn(lowerUrl)) return true
        if (lowerUrl.contains("badge.svg") || lowerUrl.contains("badge.png")) return true
        if (Regex("\\bbadge\\b|\\bbadges\\b|徽章").containsMatchIn(lowerAlt)) return true
        return false
    }
}
