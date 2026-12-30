package com.gitnote.app.core.ai

import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import javax.net.ssl.SSLException

object AiErrors {
    private val modelNotFoundRe = Regex(
        "(model[^\\n]{0,60}(not[ _-]?found|does[ _-]?not[ _-]?exist|not[ _-]?exist|unknown|invalid|unavailable|no such)|" +
            "invalid[ _-]?model|unknown[ _-]?model|no such model|模型不存在|模型[^\\n]{0,12}(无效|不可用|不存在|已下线))",
        RegexOption.IGNORE_CASE,
    )
    private val quotaRe = Regex(
        "(insufficient[ _-]?(quota|balance|credit|funds)|quota[ _-]?(exceeded|exhausted|limit)|" +
            "exceeded[^\\n]{0,30}quota|billing|balance|payment required|credit balance|" +
            "余额不足|额度[^\\n]{0,8}(不足|用尽|耗尽|超限)|欠费|免费额度|账户余额)",
        RegexOption.IGNORE_CASE,
    )
    private val authRe = Regex(
        "(invalid[ _-]?api[ _-]?key|incorrect api key|api key[^\\n]{0,20}(invalid|expired|revoked)|" +
            "unauthorized|authentication[^\\n]{0,20}fail|invalid[^\\n]{0,20}token|permission denied|" +
            "密钥[^\\n]{0,10}(无效|错误|过期)|未授权|鉴权失败|无权访问)",
        RegexOption.IGNORE_CASE,
    )
    private val incompatibleRe = Regex(
        "(unsupported[^\\n]{0,30}(parameter|model|format|endpoint)|unrecognized[^\\n]{0,20}request|unknown[^\\n]{0,20}(field|parameter)|" +
            "invalid[^\\n]{0,20}(request|json|schema|body)|not found|method not allowed|不支持|接口不兼容|格式错误)",
        RegexOption.IGNORE_CASE,
    )

    fun classifyHttp(status: Int, body: String, retryAfterSeconds: Long? = null): AiFailure {
        val text = body.take(4000)
        val detail = extractMessage(text)
        val modelNotFound = modelNotFoundRe.containsMatchIn(text)
        val quota = quotaRe.containsMatchIn(text) || status == 402
        val auth = authRe.containsMatchIn(text)
        return when {
            status == 401 -> AiFailure(AiErrorKind.AUTH, "API Key 无效或已过期，请检查密钥", retryable = false, status = status, detail = detail)
            status == 403 && quota -> AiFailure(AiErrorKind.QUOTA, "账户余额/额度不足或无权限使用该模型", retryable = false, status = status, detail = detail)
            status == 403 && modelNotFound -> AiFailure(AiErrorKind.MODEL_NOT_FOUND, "当前密钥无权访问该模型或模型不存在", retryable = false, status = status, detail = detail)
            status == 403 && auth -> AiFailure(AiErrorKind.AUTH, "API Key 无权限，请检查密钥", retryable = false, status = status, detail = detail)
            status == 403 -> AiFailure(AiErrorKind.AUTH, "API Key 无权限访问该接口或模型", retryable = false, status = status, detail = detail)
            status == 402 || quota -> AiFailure(AiErrorKind.QUOTA, "账户额度不足或已用完，请检查服务商余额/免费额度", retryable = false, status = status, detail = detail)
            status == 404 && modelNotFound -> AiFailure(AiErrorKind.MODEL_NOT_FOUND, "模型不存在，请检查模型名称", retryable = false, status = status, detail = detail)
            status == 404 -> AiFailure(AiErrorKind.INCOMPATIBLE, "接口地址不存在，请确认 Base URL 指向 OpenAI 兼容接口", retryable = false, status = status, detail = detail)
            status == 429 -> AiFailure(
                AiErrorKind.RATE_LIMIT,
                "请求过于频繁，请稍后重试",
                retryable = true,
                retryAfterSeconds = retryAfterSeconds,
                status = status,
                detail = detail,
            )
            modelNotFound -> AiFailure(AiErrorKind.MODEL_NOT_FOUND, "模型不存在或不可用，请检查模型名称", retryable = false, status = status, detail = detail)
            status == 400 || status == 422 -> {
                if (auth) {
                    AiFailure(AiErrorKind.AUTH, "API Key 无效或无权限访问该模型", retryable = false, status = status, detail = detail)
                } else {
                    val extra = if (incompatibleRe.containsMatchIn(text)) "" else "；请检查接口地址、模型名称与参数"
                    AiFailure(AiErrorKind.INCOMPATIBLE, "上游拒绝了该请求$extra", retryable = false, status = status, detail = detail)
                }
            }
            status == 405 -> AiFailure(AiErrorKind.INCOMPATIBLE, "接口方法不被支持，请确认 Base URL 与协议", retryable = false, status = status, detail = detail)
            status in 500..599 -> AiFailure(AiErrorKind.UPSTREAM, "上游服务暂时异常（HTTP $status）", retryable = true, status = status, detail = detail)
            status in 400..499 -> AiFailure(AiErrorKind.INCOMPATIBLE, "上游返回 HTTP $status，请检查接口兼容性", retryable = false, status = status, detail = detail)
            else -> AiFailure(AiErrorKind.UNKNOWN, "上游返回 HTTP $status", retryable = false, status = status, detail = detail)
        }
    }

    fun fromException(error: Throwable): AiFailure {
        val raw = error.message.orEmpty()
        val detail = if (raw.isBlank()) null else raw.take(200)
        return when (error) {
            is SocketTimeoutException -> AiFailure(AiErrorKind.TIMEOUT, "请求超时，请检查网络或稍后重试", retryable = true, detail = detail)
            is UnknownHostException -> AiFailure(AiErrorKind.NETWORK, "无法解析 API 域名，请检查网络或 Base URL", retryable = true, detail = detail)
            is ConnectException -> AiFailure(AiErrorKind.NETWORK, "无法连接到 API 地址，请检查网络或 Base URL", retryable = true, detail = detail)
            is SSLException -> AiFailure(AiErrorKind.NETWORK, "TLS/证书校验失败，请检查网络环境或 Base URL", retryable = false, detail = detail)
            is IOException -> {
                val text = raw.lowercase()
                if (text.contains("timeout") || text.contains("timed out")) {
                    AiFailure(AiErrorKind.TIMEOUT, "请求超时，请检查网络或稍后重试", retryable = true, detail = detail)
                } else {
                    AiFailure(AiErrorKind.NETWORK, "网络连接异常，请检查网络或 API 地址", retryable = true, detail = detail)
                }
            }
            else -> AiFailure(AiErrorKind.UNKNOWN, "请求失败", retryable = false, detail = detail)
        }
    }

    fun extractMessage(body: String): String? {
        if (body.isBlank()) return null
        val trimmed = body.trim()
        val patterns = listOf(
            Regex("\"message\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.){1,300})\""),
            Regex("\"error\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.){1,300})\""),
            Regex("\"detail\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.){1,300})\""),
        )
        for (pattern in patterns) {
            val match = pattern.find(trimmed)?.groupValues?.getOrNull(1) ?: continue
            return unescapeJsonString(match)
        }
        return trimmed.replace(Regex("\\s+"), " ").take(200)
    }

    fun sanitize(text: String, secret: String?): String {
        var out = text
        if (!secret.isNullOrBlank()) {
            out = out.replace(secret, "[REDACTED]")
            if (secret.length >= 8) out = out.replace(secret.takeLast(4), "***")
        }
        return out.replace(Regex("(?i)bearer\\s+[A-Za-z0-9._\\-]{8,}"), "Bearer [REDACTED]").take(300)
    }

    private fun unescapeJsonString(text: String): String {
        return text
            .replace("\\n", " ")
            .replace("\\r", " ")
            .replace("\\t", " ")
            .replace("\\\"", "\"")
            .replace("\\\\", "\\")
    }
}
