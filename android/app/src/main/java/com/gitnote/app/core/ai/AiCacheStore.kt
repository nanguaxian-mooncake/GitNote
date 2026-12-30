package com.gitnote.app.core.ai

import android.content.Context
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.security.MessageDigest

data class AiCacheRecord(
    val value: String,
    val createdAt: Long,
    val repoFullName: String,
    val model: String,
    val configId: String,
    val sourceHash: String,
    val targetLanguage: String,
    val task: String,
    val partial: Boolean = false,
)

object AiCacheKeys {
    const val TASK_README_TRANSLATE = "readme_translate"
    const val PROMPT_VERSION = "readme-translate-v1"

    fun sha256(text: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    fun readmeKey(
        repoFullName: String,
        sourcePath: String?,
        sourceMarkdown: String,
        targetLanguage: String,
        config: AiModelConfig,
        maxChunks: Int,
        chunkChars: Int,
    ): String {
        val endpoint = AiEndpoint.normalizeChatEndpoint(config.baseUrl).orEmpty()
        val parts = listOf(
            "v=$PROMPT_VERSION",
            "task=$TASK_README_TRANSLATE",
            "repo=${repoFullName.lowercase()}",
            "path=${sourcePath.orEmpty()}",
            "source=${sha256(sourceMarkdown)}",
            "lang=$targetLanguage",
            "config=${config.id}",
            "protocol=${config.protocol}",
            "model=${config.model.trim()}",
            "endpoint=$endpoint",
            "temperature=${config.temperature}",
            "maxTokens=${config.maxTokens}",
            "maxChunks=$maxChunks",
            "chunkChars=$chunkChars",
        )
        return sha256(parts.joinToString("\n"))
    }
}

@Serializable
private data class StoredAiCacheEntry(
    val key: String,
    val value: String,
    val createdAt: Long,
    val repoFullName: String,
    val model: String,
    val configId: String,
    val sourceHash: String,
    val targetLanguage: String,
    val task: String,
    val partial: Boolean = false,
)

@Serializable
private data class StoredAiCache(
    val entries: List<StoredAiCacheEntry> = emptyList(),
)

class AiCacheStore(context: Context, private val maxEntries: Int = 24) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    @Synchronized
    fun get(key: String, now: Long = System.currentTimeMillis()): AiCacheRecord? {
        val entry = load().firstOrNull { it.key == key } ?: return null
        if (now - entry.createdAt > MAX_AGE_MS) {
            remove(key)
            return null
        }
        return AiCacheRecord(
            value = entry.value,
            createdAt = entry.createdAt,
            repoFullName = entry.repoFullName,
            model = entry.model,
            configId = entry.configId,
            sourceHash = entry.sourceHash,
            targetLanguage = entry.targetLanguage,
            task = entry.task,
            partial = entry.partial,
        )
    }

    @Synchronized
    fun put(key: String, record: AiCacheRecord) {
        val entries = load().filterNot { it.key == key }.toMutableList()
        entries.add(
            StoredAiCacheEntry(
                key = key,
                value = record.value,
                createdAt = record.createdAt,
                repoFullName = record.repoFullName,
                model = record.model,
                configId = record.configId,
                sourceHash = record.sourceHash,
                targetLanguage = record.targetLanguage,
                task = record.task,
                partial = record.partial,
            ),
        )
        val trimmed = entries.sortedByDescending { it.createdAt }.take(maxEntries.coerceAtLeast(1))
        save(StoredAiCache(trimmed))
    }

    @Synchronized
    fun clear() {
        prefs.edit().remove(KEY_CACHE).apply()
    }

    private fun remove(key: String) {
        save(StoredAiCache(load().filterNot { it.key == key }))
    }

    private fun load(): List<StoredAiCacheEntry> {
        val raw = prefs.getString(KEY_CACHE, null) ?: return emptyList()
        return runCatching { json.decodeFromString<StoredAiCache>(raw).entries }.getOrDefault(emptyList())
    }

    private fun save(cache: StoredAiCache) {
        if (cache.entries.isEmpty()) {
            prefs.edit().remove(KEY_CACHE).apply()
        } else {
            prefs.edit().putString(KEY_CACHE, json.encodeToString(cache)).apply()
        }
    }

    companion object {
        private const val PREFS_NAME = "gitnote_ai_cache"
        private const val KEY_CACHE = "readme_translations_v1"
        private const val MAX_AGE_MS = 30L * 24 * 60 * 60 * 1000
    }
}
