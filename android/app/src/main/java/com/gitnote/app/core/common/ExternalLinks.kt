package com.gitnote.app.core.common

import android.content.Context
import android.content.Intent
import android.net.Uri

object ExternalLinks {
    fun openUrl(context: Context, url: String?): Boolean {
        val cleaned = normalizeUrl(url) ?: return false
        return runCatching {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(cleaned)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            true
        }.getOrDefault(false)
    }

    fun shareText(context: Context, text: String): Boolean {
        return runCatching {
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, text)
            }
            val chooser = Intent.createChooser(send, "分享项目").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(chooser)
            true
        }.getOrDefault(false)
    }

    fun normalizeUrl(raw: String?): String? {
        val value = raw?.trim().orEmpty()
        if (value.isEmpty()) return null
        val withScheme = if (value.startsWith("http://", ignoreCase = true) || value.startsWith("https://", ignoreCase = true)) {
            value
        } else if (value.startsWith("www.", ignoreCase = true) || value.contains('.') && !value.contains(' ')) {
            "https://$value"
        } else {
            return null
        }
        return withScheme
    }
}
