package com.gitnote.app.core.ai

import java.net.URI

object AiEndpoint {
    fun validateBaseUrl(raw: String): String? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return "请填写 API Base URL"
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return "API Base URL 格式无效"
        if (uri.userInfo != null) return "Base URL 不能包含用户名或密码"
        if (uri.rawQuery != null || uri.rawFragment != null) return "Base URL 不能包含查询参数或片段"
        val host = uri.host?.lowercase()
        if (host.isNullOrBlank()) return "Base URL 缺少域名"
        val scheme = uri.scheme?.lowercase() ?: return "Base URL 缺少协议"
        val local = host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]"
        if (scheme != "https" && !(scheme == "http" && local)) {
            return "仅允许 HTTPS；HTTP 仅允许 localhost / 127.0.0.1"
        }
        return null
    }

    fun normalizeChatEndpoint(raw: String): String? {
        if (validateBaseUrl(raw) != null) return null
        val trimmed = raw.trim().trimEnd('/')
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
        val path = uri.rawPath?.trimEnd('/').orEmpty()
        val lowerPath = path.lowercase()
        val endpointPath = when {
            lowerPath.endsWith("/chat/completions") -> path
            lowerPath.endsWith("/v1") -> "$path/chat/completions"
            else -> "$path/v1/chat/completions"
        }
        val authority = uri.rawAuthority ?: return null
        return "${uri.scheme}://$authority$endpointPath"
    }
}
