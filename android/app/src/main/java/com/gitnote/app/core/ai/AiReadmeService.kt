package com.gitnote.app.core.ai

import com.gitnote.app.core.model.ReadmeDto
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CancellationException
import java.util.concurrent.ConcurrentHashMap

data class ReadmeTranslationOutcome(
    val markdown: String,
    val partial: Boolean,
    val cacheHit: Boolean,
    val model: String,
    val configId: String,
    val sourceHash: String,
)

class AiReadmeService(
    private val configStore: AiConfigStore,
    private val cacheStore: AiCacheStore,
    private val client: AiClient,
) {
    private val inflight = ConcurrentHashMap<String, CompletableDeferred<AiResult<ReadmeTranslationOutcome>>>()

    fun activeConfig(): AiModelConfig? = configStore.activeConfig()

    fun hasActiveConfig(): Boolean = activeConfig() != null

    fun clearCache() = cacheStore.clear()

    suspend fun translateReadme(
        owner: String,
        name: String,
        readme: ReadmeDto,
        force: Boolean = false,
        onProgress: (done: Int, total: Int) -> Unit = { _, _ -> },
    ): AiResult<ReadmeTranslationOutcome> {
        val config = activeConfig()
            ?: return AiResult.Failure(
                AiFailure(
                    AiErrorKind.CONFIG,
                    "尚未配置 AI 服务，请前往「我的 → AI 设置」添加自己的 API 配置",
                ),
            )
        if (config.protocol != AiProtocol.OPENAI_COMPATIBLE) {
            return AiResult.Failure(AiFailure(AiErrorKind.INCOMPATIBLE, "暂不支持该接口协议，请选择 OpenAI 兼容"))
        }
        AiEndpoint.validateBaseUrl(config.baseUrl)?.let { msg ->
            return AiResult.Failure(AiFailure(AiErrorKind.CONFIG, msg))
        }
        if (config.model.isBlank()) {
            return AiResult.Failure(AiFailure(AiErrorKind.CONFIG, "当前配置未填写模型名称"))
        }
        if (config.apiKey.isBlank()) {
            return AiResult.Failure(AiFailure(AiErrorKind.AUTH, "当前配置未填写 API Key"))
        }
        val sourceMarkdown = originalMarkdown(readme)
        if (sourceMarkdown.isBlank()) {
            return AiResult.Failure(AiFailure(AiErrorKind.CONFIG, "没有可翻译的 README 原文"))
        }
        val repoFullName = "$owner/$name"
        val sourcePath = readme.sourcePath ?: readme.path
        val sourceHash = AiCacheKeys.sha256(sourceMarkdown)
        val key = AiCacheKeys.readmeKey(
            repoFullName = repoFullName,
            sourcePath = sourcePath,
            sourceMarkdown = sourceMarkdown,
            targetLanguage = AiMarkdownTranslator.TARGET_LANGUAGE,
            config = config,
            maxChunks = AiMarkdownTranslator.DEFAULT_MAX_CHUNKS,
            chunkChars = AiMarkdownTranslator.DEFAULT_MAX_CHARS,
        )
        if (!force) {
            cacheStore.get(key)?.let { cached ->
                onProgress(1, 1)
                return AiResult.Success(
                    ReadmeTranslationOutcome(
                        markdown = cached.value,
                        partial = cached.partial,
                        cacheHit = true,
                        model = cached.model,
                        configId = cached.configId,
                        sourceHash = cached.sourceHash,
                    ),
                )
            }
        }
        val deferred = CompletableDeferred<AiResult<ReadmeTranslationOutcome>>()
        val existing = inflight.putIfAbsent(key, deferred)
        if (existing != null) return existing.await()
        val result = try {
            doTranslate(config, sourceMarkdown, sourceHash, onProgress)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            AiResult.Failure(AiErrors.fromException(e))
        }
        if (result is AiResult.Success) {
            cacheStore.put(
                key,
                AiCacheRecord(
                    value = result.value.markdown,
                    createdAt = System.currentTimeMillis(),
                    repoFullName = repoFullName,
                    model = result.value.model,
                    configId = result.value.configId,
                    sourceHash = sourceHash,
                    targetLanguage = AiMarkdownTranslator.TARGET_LANGUAGE,
                    task = AiCacheKeys.TASK_README_TRANSLATE,
                    partial = result.value.partial,
                ),
            )
        }
        deferred.complete(result)
        inflight.remove(key, deferred)
        return result
    }

    suspend fun translateIfNeeded(
        owner: String,
        name: String,
        readme: ReadmeDto,
        force: Boolean = false,
        onProgress: (done: Int, total: Int) -> Unit = { _, _ -> },
    ): AiResult<ReadmeTranslationOutcome>? {
        if (isNativeChinese(readme)) return null
        if (originalMarkdown(readme).isBlank()) return null
        return translateReadme(owner, name, readme, force, onProgress)
    }

    private suspend fun doTranslate(
        config: AiModelConfig,
        sourceMarkdown: String,
        sourceHash: String,
        onProgress: (done: Int, total: Int) -> Unit,
    ): AiResult<ReadmeTranslationOutcome> {
        val plan = AiMarkdownTranslator.plan(
            sourceMarkdown,
            maxChars = AiMarkdownTranslator.DEFAULT_MAX_CHARS,
            maxChunks = AiMarkdownTranslator.DEFAULT_MAX_CHUNKS,
        )
        if (plan.chunks.isEmpty()) {
            return AiResult.Failure(AiFailure(AiErrorKind.CONFIG, "README 没有可翻译的正文"))
        }
        val total = plan.chunks.size
        val translatedChunks = ArrayList<String>(total)
        onProgress(0, total)
        for ((index, chunk) in plan.chunks.withIndex()) {
            val chunkTokens = plan.tokens.filterKeys { chunk.contains(it) }
            val restored = when (val chunkResult = translateChunk(config, chunk, chunkTokens)) {
                is AiResult.Failure -> return chunkResult
                is AiResult.Success -> chunkResult.value
            }
            translatedChunks.add(restored)
            onProgress(index + 1, total)
        }
        val remainder = if (plan.remainder.isNotBlank()) {
            val remainderTokens = plan.tokens.filterKeys { plan.remainder.contains(it) }
            AiMarkdownTranslator.restore(plan.remainder, remainderTokens) ?: plan.remainder
        } else {
            ""
        }
        val full = buildString {
            append(translatedChunks.joinToString("\n"))
            if (remainder.isNotBlank()) {
                append("\n")
                append(remainder)
            }
        }
        return AiResult.Success(
            ReadmeTranslationOutcome(
                markdown = full,
                partial = plan.partial,
                cacheHit = false,
                model = config.model.trim(),
                configId = config.id,
                sourceHash = sourceHash,
            ),
        )
    }

    private suspend fun translateChunk(
        config: AiModelConfig,
        chunk: String,
        tokens: Map<String, String>,
    ): AiResult<String> {
        var lastFailure: AiFailure? = null
        repeat(2) { attempt ->
            when (val result = client.chat(config, AiMarkdownTranslator.buildChunkMessages(chunk))) {
                is AiResult.Failure -> {
                    lastFailure = result.error
                    if (!result.error.retryable || attempt == 1) return result
                }
                is AiResult.Success -> {
                    val restored = AiMarkdownTranslator.restore(result.value.text, tokens)
                    if (restored != null) return AiResult.Success(restored)
                    lastFailure = AiFailure(
                        AiErrorKind.INVALID_RESPONSE,
                        "翻译结果未完整保留代码块/链接占位符，已放弃本次结果，当前保留原文",
                    )
                }
            }
        }
        return AiResult.Failure(
            lastFailure ?: AiFailure(AiErrorKind.INVALID_RESPONSE, "翻译结果校验失败，当前保留原文"),
        )
    }

    private fun originalMarkdown(readme: ReadmeDto): String {
        val display = readme.display
        if (display != null && display.source != "native_zh" && display.markdown.isNotBlank()) return display.markdown
        if (readme.markdown.isNotBlank()) return readme.markdown
        return readme.excerpt
    }

    private fun isNativeChinese(readme: ReadmeDto): Boolean {
        if (readme.nativeChinese != null) return true
        if (readme.display?.source == "native_zh") return true
        if (readme.languages.any { it.source == "native_zh" }) return true
        return readme.sourceLanguage.equals("zh", ignoreCase = true)
    }
}
