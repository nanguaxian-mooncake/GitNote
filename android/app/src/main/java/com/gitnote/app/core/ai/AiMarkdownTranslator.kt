package com.gitnote.app.core.ai

data class MarkdownProtection(
    val text: String,
    val tokens: Map<String, String>,
)

data class MarkdownChunkPlan(
    val chunks: List<String>,
    val remainder: String,
    val partial: Boolean,
    val tokens: Map<String, String>,
)

object AiMarkdownTranslator {
    private val protectPatterns = listOf(
        Regex("(?s)```.*?```"),
        Regex("(?s)~~~.*?~~~"),
        Regex("`[^`\\n]+`"),
        Regex("!\\[[^\\]\\n]*\\]\\([^)\\n]+\\)"),
        Regex("\\[[^\\]\\n]+\\]\\([^)\\n]+\\)"),
        Regex("https?://[^\\s<>)\\]`]+"),
        Regex("<[a-zA-Z!/][^>\\n]*>"),
    )

    const val DEFAULT_MAX_CHARS = 1800
    const val DEFAULT_MAX_CHUNKS = 8
    const val TARGET_LANGUAGE = "简体中文"

    const val SYSTEM_PROMPT =
        "你是 GitNote 的 README 翻译助手。请把用户提供的 Markdown 片段准确翻译为简体中文。" +
            "必须保留 Markdown 结构、标题层级、列表、表格、链接、代码块与占位符（例如 [[GN_TOKEN_0]]）原样不变。" +
            "不要添加原文没有的功能或说明，不要输出思考过程，只输出翻译后的 Markdown 片段。占位符必须全部原样保留。"

    fun protect(markdown: String): MarkdownProtection {
        var text = markdown.replace("\r\n", "\n")
        val tokens = LinkedHashMap<String, String>()
        var index = 0
        for (pattern in protectPatterns) {
            text = pattern.replace(text) { match ->
                val token = "[[GN_TOKEN_${index++}]]"
                tokens[token] = match.value
                token
            }
        }
        return MarkdownProtection(text, tokens)
    }

    fun restore(translated: String, tokens: Map<String, String>): String? {
        var out = translated
        for ((token, original) in tokens) {
            if (!out.contains(token)) return null
            out = out.replace(token, original)
        }
        return out
    }

    fun plan(markdown: String, maxChars: Int = DEFAULT_MAX_CHARS, maxChunks: Int = DEFAULT_MAX_CHUNKS): MarkdownChunkPlan {
        val protection = protect(markdown)
        val segments = splitSegments(protection.text, maxChars.coerceAtLeast(200))
        val send = segments.take(maxChunks.coerceAtLeast(1))
        val remainder = segments.drop(maxChunks.coerceAtLeast(1)).joinToString("\n")
        return MarkdownChunkPlan(
            chunks = send,
            remainder = remainder,
            partial = remainder.isNotBlank(),
            tokens = protection.tokens,
        )
    }

    fun buildChunkMessages(chunk: String): List<AiChatMessage> = listOf(
        AiChatMessage("system", SYSTEM_PROMPT),
        AiChatMessage("user", "目标语言：$TARGET_LANGUAGE\n\n$chunk"),
    )

    private fun splitSegments(text: String, maxChars: Int): List<String> {
        if (text.isBlank()) return emptyList()
        val lines = text.split('\n')
        val chunks = mutableListOf<String>()
        val current = StringBuilder()
        fun flush() {
            if (current.isNotEmpty()) {
                chunks.add(current.toString())
                current.setLength(0)
            }
        }
        for (line in lines) {
            if (line.length > maxChars) {
                flush()
                val pieces = splitLongLine(line, maxChars)
                for (i in 0 until pieces.size - 1) chunks.add(pieces[i])
                current.append(pieces.last())
                continue
            }
            val candidateLength = if (current.isEmpty()) line.length else current.length + 1 + line.length
            if (candidateLength > maxChars && current.isNotEmpty()) flush()
            if (current.isNotEmpty()) current.append('\n')
            current.append(line)
        }
        flush()
        return chunks.filter { it.isNotBlank() }
    }

    private fun splitLongLine(line: String, maxChars: Int): List<String> {
        val pieces = mutableListOf<String>()
        var start = 0
        while (start < line.length) {
            var end = minOf(start + maxChars, line.length)
            if (end < line.length) {
                val lastOpen = line.lastIndexOf("[[", end)
                val lastClose = line.lastIndexOf("]]", end)
                if (lastOpen > lastClose) {
                    val close = line.indexOf("]]", lastOpen)
                    if (close > end && close + 2 <= line.length) end = close + 2
                }
                if (end < line.length) {
                    val space = line.lastIndexOf(' ', end)
                    if (space > start + maxChars / 2) end = space
                }
            }
            pieces.add(line.substring(start, end))
            start = end
        }
        return pieces
    }
}
