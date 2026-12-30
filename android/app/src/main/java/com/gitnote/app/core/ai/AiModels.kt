package com.gitnote.app.core.ai

import kotlinx.serialization.Serializable

@Serializable
data class AiModelConfig(
    val id: String = "",
    val name: String = "",
    val protocol: String = AiProtocol.OPENAI_COMPATIBLE,
    val baseUrl: String = "",
    val model: String = "",
    val apiKey: String = "",
    val temperature: Double? = null,
    val maxTokens: Int? = null,
    val timeoutSeconds: Int = DEFAULT_TIMEOUT_SECONDS,
    val createdAt: Long = 0L,
) {
    fun displayName(): String = name.ifBlank { model.ifBlank { baseUrl.ifBlank { "未命名配置" } } }

    fun keyHint(): String = if (apiKey.length >= 4) "尾号 ${apiKey.takeLast(4)}" else "已保存"

    companion object {
        const val DEFAULT_TIMEOUT_SECONDS = 35
    }
}

object AiProtocol {
    const val OPENAI_COMPATIBLE = "openai_compatible"
    const val OPENAI_COMPATIBLE_LABEL = "OpenAI 兼容（/chat/completions）"
}

data class AiConfigState(
    val configs: List<AiModelConfig> = emptyList(),
    val activeId: String? = null,
    val secureStorageAvailable: Boolean = true,
    val warning: String? = null,
) {
    val activeConfig: AiModelConfig?
        get() = configs.firstOrNull { it.id == activeId } ?: configs.firstOrNull()
}

enum class AiErrorKind {
    CONFIG,
    AUTH,
    MODEL_NOT_FOUND,
    QUOTA,
    RATE_LIMIT,
    NETWORK,
    TIMEOUT,
    INCOMPATIBLE,
    UPSTREAM,
    INVALID_RESPONSE,
    CANCELLED,
    UNKNOWN,
}

data class AiFailure(
    val kind: AiErrorKind,
    val message: String,
    val retryable: Boolean = false,
    val retryAfterSeconds: Long? = null,
    val status: Int? = null,
    val detail: String? = null,
) {
    fun displayText(): String {
        val base = when (kind) {
            AiErrorKind.CONFIG -> "配置无效：$message"
            AiErrorKind.AUTH -> "密钥/鉴权失败：$message"
            AiErrorKind.MODEL_NOT_FOUND -> "模型不可用：$message"
            AiErrorKind.QUOTA -> "额度不足：$message"
            AiErrorKind.RATE_LIMIT -> "请求限流（429）：$message"
            AiErrorKind.NETWORK -> "网络异常：$message"
            AiErrorKind.TIMEOUT -> "请求超时：$message"
            AiErrorKind.INCOMPATIBLE -> "接口不兼容：$message"
            AiErrorKind.UPSTREAM -> "上游服务异常：$message"
            AiErrorKind.INVALID_RESPONSE -> "响应格式异常：$message"
            AiErrorKind.CANCELLED -> "已取消"
            AiErrorKind.UNKNOWN -> "请求失败：$message"
        }
        return if (detail.isNullOrBlank()) base else "$base（$detail）"
    }
}

sealed interface AiResult<out T> {
    data class Success<T>(val value: T) : AiResult<T>
    data class Failure(val error: AiFailure) : AiResult<Nothing>
}

data class AiChatMessage(
    val role: String,
    val content: String,
)

data class AiChatResponse(
    val text: String,
    val model: String,
    val latencyMs: Long,
)

data class AiTestOutcome(
    val model: String,
    val latencyMs: Long,
    val reply: String,
)

data class AiTemplate(
    val id: String,
    val label: String,
    val protocol: String = AiProtocol.OPENAI_COMPATIBLE,
    val baseUrl: String,
    val model: String,
)

object AiTemplates {
    val all: List<AiTemplate> = listOf(
        AiTemplate("deepseek", "DeepSeek", baseUrl = "https://api.deepseek.com/v1", model = "deepseek-chat"),
        AiTemplate("siliconflow", "硅基流动", baseUrl = "https://api.siliconflow.cn/v1", model = "Qwen/Qwen2.5-7B-Instruct"),
        AiTemplate("openai", "OpenAI", baseUrl = "https://api.openai.com/v1", model = "gpt-4o-mini"),
        AiTemplate("openrouter", "OpenRouter", baseUrl = "https://openrouter.ai/api/v1", model = "openrouter/auto"),
    )
}
