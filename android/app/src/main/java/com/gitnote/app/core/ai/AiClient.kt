package com.gitnote.app.core.ai

import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class AiClient(
    private val client: OkHttpClient = defaultAiHttpClient(),
    private val maxRetries: Int = 1,
) {
    private val json = Json {
        ignoreUnknownKeys = true
        explicitNulls = false
    }
    private val semaphore = Semaphore(2)

    suspend fun testConnection(config: AiModelConfig): AiResult<AiTestOutcome> {
        val startedAt = System.nanoTime()
        val result = chat(
            config = config,
            messages = listOf(AiChatMessage("user", "只回复 OK")),
            maxTokensOverride = minOf(config.maxTokens ?: 32, 32),
            maxRetriesOverride = 0,
        )
        return when (result) {
            is AiResult.Failure -> result
            is AiResult.Success -> {
                val latency = ((System.nanoTime() - startedAt) / 1_000_000).coerceAtLeast(0)
                AiResult.Success(
                    AiTestOutcome(
                        model = result.value.model,
                        latencyMs = latency,
                        reply = result.value.text.take(80),
                    ),
                )
            }
        }
    }

    suspend fun chat(
        config: AiModelConfig,
        messages: List<AiChatMessage>,
        maxTokensOverride: Int? = null,
        maxRetriesOverride: Int? = null,
    ): AiResult<AiChatResponse> {
        validateConfig(config)?.let { return AiResult.Failure(it) }
        val endpoint = AiEndpoint.normalizeChatEndpoint(config.baseUrl)
            ?: return AiResult.Failure(AiFailure(AiErrorKind.CONFIG, "API Base URL 无效"))
        val retries = (maxRetriesOverride ?: maxRetries).coerceIn(0, 2)
        val startedAt = System.nanoTime()
        var attempt = 0
        while (true) {
            val result = try {
                semaphore.withPermit {
                    executeOnce(config, endpoint, messages, maxTokensOverride)
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                AiResult.Failure(AiErrors.fromException(e).sanitized(config.apiKey))
            }
            if (result is AiResult.Success) {
                val latency = ((System.nanoTime() - startedAt) / 1_000_000).coerceAtLeast(0)
                return AiResult.Success(result.value.copy(latencyMs = latency))
            }
            val failure = (result as AiResult.Failure).error
            if (!failure.retryable || attempt >= retries) return result
            attempt += 1
            val waitMs = when {
                failure.retryAfterSeconds != null && failure.retryAfterSeconds > 0 -> failure.retryAfterSeconds.coerceAtMost(3) * 1000
                else -> 600L * attempt
            }
            delay(waitMs)
        }
    }

    private fun validateConfig(config: AiModelConfig): AiFailure? {
        if (config.protocol != AiProtocol.OPENAI_COMPATIBLE) {
            return AiFailure(AiErrorKind.INCOMPATIBLE, "暂不支持该接口协议，请选择 OpenAI 兼容")
        }
        AiEndpoint.validateBaseUrl(config.baseUrl)?.let { msg ->
            return AiFailure(AiErrorKind.CONFIG, msg)
        }
        if (config.model.trim().isEmpty()) return AiFailure(AiErrorKind.CONFIG, "请填写模型名称")
        if (config.apiKey.trim().isEmpty()) return AiFailure(AiErrorKind.AUTH, "请填写 API Key")
        val temp = config.temperature
        if (temp != null && (temp.isNaN() || temp < 0.0 || temp > 2.0)) {
            return AiFailure(AiErrorKind.CONFIG, "temperature 需要在 0~2 之间")
        }
        if (config.maxTokens != null && config.maxTokens !in 16..8192) {
            return AiFailure(AiErrorKind.CONFIG, "max_tokens 需要在 16~8192 之间")
        }
        return null
    }

    private suspend fun executeOnce(
        config: AiModelConfig,
        endpoint: String,
        messages: List<AiChatMessage>,
        maxTokensOverride: Int?,
    ): AiResult<AiChatResponse> {
        val key = config.apiKey.trim()
        val payload = buildJsonObject {
            put("model", config.model.trim())
            putJsonArray("messages") {
                messages.forEach { message ->
                    addJsonObject {
                        put("role", message.role)
                        put("content", message.content)
                    }
                }
            }
            put("stream", false)
            config.temperature?.let { put("temperature", it) }
            (maxTokensOverride ?: config.maxTokens)?.let { put("max_tokens", it) }
        }
        val bodyText = json.encodeToString(JsonObject.serializer(), payload)
        val request = Request.Builder()
            .url(endpoint)
            .header("Authorization", "Bearer $key")
            .header("Accept", "application/json")
            .header("Content-Type", "application/json")
            .post(bodyText.toRequestBody(JSON_MEDIA))
            .build()
        val timeout = config.timeoutSeconds.coerceIn(5, 120)
        val http = client.newBuilder()
            .callTimeout(timeout.toLong(), TimeUnit.SECONDS)
            .connectTimeout(minOf(timeout, 15).toLong(), TimeUnit.SECONDS)
            .readTimeout(timeout.toLong(), TimeUnit.SECONDS)
            .writeTimeout(timeout.toLong(), TimeUnit.SECONDS)
            .build()
        val raw = executeRaw(http, request)
        val safeBody = AiErrors.sanitize(raw.body, key)
        if (raw.status !in 200..299) {
            return AiResult.Failure(AiErrors.classifyHttp(raw.status, raw.body, raw.retryAfterSeconds).sanitized(key))
        }
        val root = runCatching { json.parseToJsonElement(raw.body).jsonObject }.getOrNull()
            ?: return AiResult.Failure(
                AiFailure(
                    AiErrorKind.INVALID_RESPONSE,
                    "上游返回的不是有效 JSON",
                    status = raw.status,
                    detail = safeBody,
                ),
            )
        if (root.containsKey("error")) {
            return AiResult.Failure(AiErrors.classifyHttp(400, raw.body).sanitized(key))
        }
        val content = extractContent(root)
        if (content.isNullOrBlank()) {
            return AiResult.Failure(
                AiFailure(
                    AiErrorKind.INVALID_RESPONSE,
                    "响应中未找到 choices[0].message.content",
                    status = raw.status,
                    detail = safeBody,
                ),
            )
        }
        val model = (root["model"] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() } ?: config.model.trim()
        return AiResult.Success(AiChatResponse(text = content.trim(), model = model, latencyMs = 0))
    }

    private fun extractContent(root: JsonObject): String? {
        val choices = root["choices"] as? JsonArray ?: return null
        val first = choices.firstOrNull() as? JsonObject ?: return null
        val message = first["message"] as? JsonObject
        val messageContent = message?.get("content")
        val text = when (messageContent) {
            is JsonPrimitive -> messageContent.contentOrNull
            is JsonArray -> messageContent.mapNotNull { element ->
                val obj = element as? JsonObject ?: return@mapNotNull null
                (obj["text"] as? JsonPrimitive)?.contentOrNull
                    ?: (obj["content"] as? JsonPrimitive)?.contentOrNull
            }.joinToString("")
            else -> null
        }
        if (!text.isNullOrBlank()) return text
        return (first["text"] as? JsonPrimitive)?.contentOrNull
    }

    private suspend fun executeRaw(http: OkHttpClient, request: Request): RawAiResponse {
        return suspendCancellableCoroutine { continuation ->
            val call = http.newCall(request)
            continuation.invokeOnCancellation { runCatching { call.cancel() } }
            call.enqueue(
                object : Callback {
                    override fun onFailure(call: Call, e: IOException) {
                        if (continuation.isActive) {
                            continuation.resumeWithException(e)
                        }
                    }

                    override fun onResponse(call: Call, response: Response) {
                        response.use { res ->
                            val body = runCatching { res.body?.string().orEmpty() }.getOrDefault("")
                            val retryAfter = parseRetryAfter(res.header("Retry-After"))
                            if (continuation.isActive) {
                                continuation.resume(RawAiResponse(status = res.code, body = body, retryAfterSeconds = retryAfter))
                            }
                        }
                    }
                },
            )
        }
    }

    private data class RawAiResponse(
        val status: Int = 0,
        val body: String = "",
        val retryAfterSeconds: Long? = null,
    )

    private fun parseRetryAfter(value: String?): Long? {
        if (value.isNullOrBlank()) return null
        return value.trim().toLongOrNull()?.takeIf { it >= 0 }
    }

    private fun AiFailure.sanitized(secret: String): AiFailure = copy(
        message = AiErrors.sanitize(message, secret),
        detail = detail?.let { AiErrors.sanitize(it, secret) },
    )

    companion object {
        private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()

        fun defaultAiHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(35, TimeUnit.SECONDS)
            .writeTimeout(35, TimeUnit.SECONDS)
            .callTimeout(40, TimeUnit.SECONDS)
            .retryOnConnectionFailure(false)
            .build()
    }
}
