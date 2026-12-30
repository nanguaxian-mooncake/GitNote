package com.gitnote.app.feature.ai

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.gitnote.app.core.ai.AiClient
import com.gitnote.app.core.ai.AiConfigStore
import com.gitnote.app.core.ai.AiEndpoint
import com.gitnote.app.core.ai.AiErrorKind
import com.gitnote.app.core.ai.AiModelConfig
import com.gitnote.app.core.ai.AiProtocol
import com.gitnote.app.core.ai.AiResult
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class AiFormState(
    val editingId: String? = null,
    val templateId: String? = null,
    val name: String = "",
    val protocol: String = AiProtocol.OPENAI_COMPATIBLE,
    val baseUrl: String = "",
    val model: String = "",
    val apiKey: String = "",
    val temperature: String = "",
    val maxTokens: String = "",
    val timeoutSeconds: String = "35",
) {
    val hasSavedKey: Boolean
        get() = editingId != null

    fun isEmpty(): Boolean = name.isBlank() && baseUrl.isBlank() && model.isBlank() && apiKey.isBlank()
}

data class AiTestUiState(
    val testing: Boolean = false,
    val success: Boolean? = null,
    val message: String = "",
    val detail: String = "",
)

class AiSettingsViewModel(
    private val configStore: AiConfigStore,
    private val aiClient: AiClient,
) : ViewModel() {
    val configState = configStore.state

    private val _testState = MutableStateFlow(AiTestUiState())
    val testState = _testState.asStateFlow()

    private val _formMessage = MutableStateFlow("")
    val formMessage = _formMessage.asStateFlow()

    fun resetTest() {
        _testState.value = AiTestUiState()
    }

    fun clearFormMessage() {
        _formMessage.value = ""
    }

    fun save(form: AiFormState): AiModelConfig? {
        val built = buildConfig(form)
        if (built is BuildResult.Error) {
            _formMessage.value = built.message
            return null
        }
        val saved = configStore.upsert((built as BuildResult.Ok).config)
        _formMessage.value = ""
        resetTest()
        return saved
    }

    fun delete(id: String) {
        configStore.delete(id)
        resetTest()
    }

    fun setActive(id: String) {
        configStore.setActive(id)
    }

    fun testConnection(form: AiFormState) {
        if (_testState.value.testing) return
        val built = buildConfig(form)
        if (built is BuildResult.Error) {
            _testState.value = AiTestUiState(success = false, message = built.message)
            return
        }
        val config = (built as BuildResult.Ok).config
        _testState.value = AiTestUiState(testing = true)
        viewModelScope.launch {
            when (val result = aiClient.testConnection(config)) {
                is AiResult.Success -> {
                    _testState.value = AiTestUiState(
                        testing = false,
                        success = true,
                        message = "连接成功：${result.value.model}（${result.value.latencyMs} ms）",
                        detail = "模型回复：${result.value.reply.ifBlank { "OK" }}",
                    )
                }
                is AiResult.Failure -> {
                    val error = result.error
                    _testState.value = AiTestUiState(
                        testing = false,
                        success = false,
                        message = error.displayText(),
                        detail = when (error.kind) {
                            AiErrorKind.AUTH -> "请检查 API Key 是否正确、是否过期或是否开通该模型权限。"
                            AiErrorKind.MODEL_NOT_FOUND -> "请核对模型名称与服务商控制台一致。"
                            AiErrorKind.QUOTA -> "服务商账户余额或免费额度不足；GitNote 不提供共享额度。"
                            AiErrorKind.RATE_LIMIT -> "HTTP 429：请求过于频繁，请稍后再试。"
                            AiErrorKind.NETWORK, AiErrorKind.TIMEOUT -> "请检查网络、Base URL 或代理环境。"
                            AiErrorKind.INCOMPATIBLE -> "请确认接口为 OpenAI 兼容的 /chat/completions 协议，且 Base URL 没有重复路径。"
                            AiErrorKind.CONFIG -> "请检查 Base URL、模型名称与高级参数。"
                            else -> ""
                        },
                    )
                }
            }
        }
    }

    private sealed interface BuildResult {
        data class Ok(val config: AiModelConfig) : BuildResult
        data class Error(val message: String) : BuildResult
    }

    private fun buildConfig(form: AiFormState): BuildResult {
        if (form.protocol != AiProtocol.OPENAI_COMPATIBLE) {
            return BuildResult.Error("当前仅支持 OpenAI 兼容协议（/chat/completions）")
        }
        val baseUrlError = AiEndpoint.validateBaseUrl(form.baseUrl)
        if (baseUrlError != null) return BuildResult.Error(baseUrlError)
        if (form.model.trim().isEmpty()) return BuildResult.Error("请填写模型名称")
        val existing = form.editingId?.let { configStore.find(it) }
        val key = form.apiKey.trim().ifEmpty { existing?.apiKey.orEmpty() }
        if (key.isEmpty()) return BuildResult.Error("请填写 API Key")
        val temperature = form.temperature.trim().takeIf { it.isNotEmpty() }?.let { raw ->
            val value = raw.toDoubleOrNull() ?: return BuildResult.Error("temperature 需要是 0~2 的数字")
            if (value.isNaN() || value < 0.0 || value > 2.0) return BuildResult.Error("temperature 需要在 0~2 之间")
            value
        }
        val maxTokens = form.maxTokens.trim().takeIf { it.isNotEmpty() }?.let { raw ->
            val value = raw.toIntOrNull() ?: return BuildResult.Error("max_tokens 需要是整数")
            if (value !in 16..8192) return BuildResult.Error("max_tokens 需要在 16~8192 之间")
            value
        }
        val timeout = form.timeoutSeconds.trim().takeIf { it.isNotEmpty() }?.let { raw ->
            val value = raw.toIntOrNull() ?: return BuildResult.Error("超时时间需要是整数秒")
            if (value !in 5..120) return BuildResult.Error("超时时间需要在 5~120 秒之间")
            value
        } ?: AiModelConfig.DEFAULT_TIMEOUT_SECONDS
        return BuildResult.Ok(
            AiModelConfig(
                id = form.editingId.orEmpty(),
                name = form.name.trim(),
                protocol = form.protocol,
                baseUrl = form.baseUrl.trim(),
                model = form.model.trim(),
                apiKey = key,
                temperature = temperature,
                maxTokens = maxTokens,
                timeoutSeconds = timeout,
                createdAt = existing?.createdAt ?: 0L,
            ),
        )
    }
}
