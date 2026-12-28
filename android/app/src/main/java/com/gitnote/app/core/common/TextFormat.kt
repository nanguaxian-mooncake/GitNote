package com.gitnote.app.core.common

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

object TextFormat {
    fun compactCount(value: Long): String {
        if (value < 0) return "0"
        return when {
            value >= 10_000 -> trimZero(String.format(Locale.US, "%.1f万", value / 10_000f))
            value >= 1_000 -> trimZero(String.format(Locale.US, "%.1fk", value / 1_000f))
            else -> value.toString()
        }
    }

    private fun trimZero(text: String): String = text.replace(".0", "")

    fun parseIsoMillis(iso: String?): Long? {
        if (iso.isNullOrBlank()) return null
        val patterns = arrayOf(
            "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",
            "yyyy-MM-dd'T'HH:mm:ss'Z'",
            "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
            "yyyy-MM-dd'T'HH:mm:ssXXX",
            "yyyy-MM-dd",
        )
        for (pattern in patterns) {
            try {
                val format = SimpleDateFormat(pattern, Locale.US)
                format.timeZone = TimeZone.getTimeZone("UTC")
                val parsed = format.parse(iso)
                if (parsed != null) return parsed.time
            } catch (_: Exception) {
                // try next pattern
            }
        }
        return null
    }

    fun relativeTime(iso: String?, nowMs: Long = System.currentTimeMillis()): String {
        val ms = parseIsoMillis(iso) ?: return ""
        val diff = nowMs - ms
        if (diff < 0) return "刚刚"
        val minutes = diff / 60_000
        val hours = diff / 3_600_000
        val days = diff / 86_400_000
        return when {
            minutes < 1 -> "刚刚"
            minutes < 60 -> "${minutes}分钟前"
            hours < 24 -> "${hours}小时前"
            days < 30 -> "${days}天前"
            days < 365 -> "${days / 30}个月前"
            else -> "${days / 365}年前"
        }
    }

    fun relativeMillis(ms: Long, nowMs: Long = System.currentTimeMillis()): String {
        val diff = nowMs - ms
        if (diff < 0) return "刚刚"
        val minutes = diff / 60_000
        val hours = diff / 3_600_000
        val days = diff / 86_400_000
        return when {
            minutes < 1 -> "刚刚"
            minutes < 60 -> "${minutes}分钟前"
            hours < 24 -> "${hours}小时前"
            days < 30 -> "${days}天前"
            else -> "${days / 30}个月前"
        }
    }

    fun dwellLabel(ms: Long): String {
        val seconds = (ms / 1000).coerceAtLeast(0)
        return if (seconds < 60) "${seconds}秒" else "${seconds / 60}分${seconds % 60}秒"
    }

    fun clampCoverAspect(aspect: Float?): Float {
        val raw = aspect ?: 1.4f
        if (raw.isNaN() || raw <= 0f) return 1.4f
        return raw.coerceIn(0.85f, 1.5f)
    }

    fun clampDetailAspect(aspect: Float?): Float {
        val raw = aspect ?: 1.7f
        if (raw.isNaN() || raw <= 0f) return 1.7f
        return raw.coerceIn(1.0f, 1.9f)
    }

    fun rankReasonLabel(reason: String): String = when (reason) {
        "quality_high" -> "高分精选"
        "popular" -> "人气热门"
        "fresh" -> "新近发布"
        "emerging" -> "潜力新星"
        "quality" -> "质量优选"
        else -> "精选"
    }

    fun languageLabel(language: String?): String = when (language?.lowercase(Locale.US)) {
        null, "" -> "其他"
        "kotlin" -> "Kotlin"
        "java" -> "Java"
        "typescript" -> "TypeScript"
        "javascript" -> "JavaScript"
        "python" -> "Python"
        "go" -> "Go"
        "rust" -> "Rust"
        "swift" -> "Swift"
        "c++" -> "C++"
        "c#" -> "C#"
        "c" -> "C"
        "shell" -> "Shell"
        "dart" -> "Dart"
        "vue" -> "Vue"
        "html" -> "HTML"
        "css" -> "CSS"
        else -> language
    }

    fun sanitizeSearchQuery(raw: String): String = raw.trim().replace(Regex("\\s+"), " ").take(100)

    fun excerptLines(text: String?, maxChars: Int): String {
        if (text.isNullOrBlank()) return ""
        val normalized = text.replace("\r\n", "\n").trim()
        return if (normalized.length <= maxChars) normalized else normalized.take(maxChars).trimEnd() + "…"
    }

    fun formatDate(iso: String?): String {
        val millis = parseIsoMillis(iso) ?: return ""
        return java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(java.util.Date(millis))
    }

    fun formatDateTime(iso: String?): String {
        val millis = parseIsoMillis(iso) ?: return ""
        return java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(java.util.Date(millis))
    }
}
