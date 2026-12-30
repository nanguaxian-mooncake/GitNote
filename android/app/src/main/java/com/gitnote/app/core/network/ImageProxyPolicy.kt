package com.gitnote.app.core.network

import java.net.URI
import java.net.URLEncoder

object ImageProxyPolicy {
    private val exactHosts = setOf(
        "raw.githubusercontent.com",
        "github.com",
        "user-images.githubusercontent.com",
        "private-user-images.githubusercontent.com",
        "avatars.githubusercontent.com",
        "objects.githubusercontent.com",
        "media.githubusercontent.com",
        "camo.githubusercontent.com",
        "opengraph.githubassets.com",
        "github.githubassets.com",
    )

    private val assetHostRegex = Regex("^github-production-user-asset-[a-z0-9-]+\\.s3\\.amazonaws\\.com$")

    fun isAllowedHost(host: String): Boolean {
        val normalized = host.trim().lowercase()
        if (normalized.isEmpty()) return false
        if (normalized in exactHosts) return true
        if (normalized.endsWith(".githubusercontent.com")) return true
        if (normalized.endsWith(".githubassets.com")) return true
        return assetHostRegex.matches(normalized)
    }

    fun shouldProxy(imageUrl: String): Boolean {
        return runCatching {
            val uri = URI(imageUrl)
            uri.scheme.equals("https", ignoreCase = true) &&
                uri.userInfo.isNullOrBlank() &&
                (uri.port == -1 || uri.port == 443) &&
                isAllowedHost(uri.host.orEmpty())
        }.getOrDefault(false)
    }

    fun proxyUrl(apiBaseUrl: String, imageUrl: String): String {
        if (!shouldProxy(imageUrl)) return imageUrl
        val encoded = runCatching { URLEncoder.encode(imageUrl, "UTF-8") }.getOrNull() ?: return imageUrl
        return "${apiBaseUrl.trimEnd('/')}/v1/image?url=$encoded"
    }
}
