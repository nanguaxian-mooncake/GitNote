package com.gitnote.app.core.update

import com.gitnote.app.core.model.AppUpdateDto

object UpdateVersion {
    private val SHA256_RE = Regex("^[0-9a-fA-F]{64}$")

    fun isNewer(currentVersionCode: Long, latestVersionCode: Int): Boolean =
        latestVersionCode > 0 && latestVersionCode.toLong() > currentVersionCode

    fun requiresForceUpdate(currentVersionCode: Long, update: AppUpdateDto): Boolean =
        update.forceUpdate || (update.minSupportedVersionCode > 0 && currentVersionCode < update.minSupportedVersionCode.toLong())

    fun normalizeSha256(raw: String?): String? {
        val cleaned = raw?.trim()?.removePrefix("sha256:")?.trim().orEmpty()
        return if (SHA256_RE.matches(cleaned)) cleaned.lowercase() else null
    }

    fun progressPercent(downloaded: Long, total: Long): Int {
        if (total <= 0L) return 0
        return ((downloaded.coerceAtLeast(0L) * 100L) / total).coerceIn(0L, 100L).toInt()
    }

    fun formatBytes(bytes: Long): String {
        if (bytes <= 0L) return "未知大小"
        val mb = bytes / (1024.0 * 1024.0)
        return if (mb >= 1.0) {
            String.format(java.util.Locale.US, "%.1f MB", mb)
        } else {
            "${(bytes / 1024L).coerceAtLeast(1L)} KB"
        }
    }
}
