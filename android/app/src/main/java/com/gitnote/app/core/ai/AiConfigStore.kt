package com.gitnote.app.core.ai

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@Serializable
private data class StoredAiConfigs(
    val configs: List<AiModelConfig> = emptyList(),
    val activeId: String? = null,
)

class AiConfigStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }
    private val _state = MutableStateFlow(loadFromDisk())
    val state: StateFlow<AiConfigState> = _state.asStateFlow()

    @Synchronized
    fun snapshot(): AiConfigState = _state.value

    @Synchronized
    fun activeConfig(): AiModelConfig? = _state.value.activeConfig

    @Synchronized
    fun find(id: String): AiModelConfig? = _state.value.configs.firstOrNull { it.id == id }

    @Synchronized
    fun upsert(draft: AiModelConfig): AiModelConfig {
        val now = System.currentTimeMillis()
        val normalized = draft.copy(
            id = draft.id.ifBlank { UUID.randomUUID().toString() },
            name = draft.name.trim().ifBlank { draft.model.trim().ifBlank { hostLabel(draft.baseUrl) } },
            protocol = draft.protocol.ifBlank { AiProtocol.OPENAI_COMPATIBLE },
            baseUrl = draft.baseUrl.trim().trimEnd('/'),
            model = draft.model.trim(),
            apiKey = draft.apiKey.trim(),
            timeoutSeconds = draft.timeoutSeconds.coerceIn(5, 120),
            createdAt = if (draft.createdAt > 0) draft.createdAt else now,
        )
        val current = _state.value
        val nextList = if (current.configs.any { it.id == normalized.id }) {
            current.configs.map { if (it.id == normalized.id) normalized else it }
        } else {
            current.configs + normalized
        }
        val nextActive = current.activeId?.takeIf { id -> nextList.any { it.id == id } } ?: normalized.id
        applyState(current.copy(configs = nextList, activeId = nextActive))
        return normalized
    }

    @Synchronized
    fun delete(id: String) {
        val current = _state.value
        val remaining = current.configs.filterNot { it.id == id }
        val nextActive = when {
            remaining.isEmpty() -> null
            current.activeId == id -> remaining.first().id
            else -> current.activeId ?: remaining.first().id
        }
        applyState(current.copy(configs = remaining, activeId = nextActive))
    }

    @Synchronized
    fun setActive(id: String) {
        val current = _state.value
        if (current.configs.none { it.id == id }) return
        applyState(current.copy(activeId = id))
    }

    @Synchronized
    fun clearAll() {
        prefs.edit().remove(KEY_CONFIGS).apply()
        _state.value = AiConfigState(secureStorageAvailable = _state.value.secureStorageAvailable, warning = null)
    }

    private fun applyState(next: AiConfigState) {
        val payload = json.encodeToString(StoredAiConfigs(next.configs, next.activeId))
        val encrypted = runCatching { encrypt(payload) }.getOrNull()
        if (encrypted == null) {
            prefs.edit().remove(KEY_CONFIGS).apply()
            _state.value = next.copy(
                secureStorageAvailable = false,
                warning = "当前设备无法使用 Android Keystore 加密存储：配置仅在本次运行的内存中有效，退出后会丢失，不会明文写入磁盘。",
            )
            return
        }
        prefs.edit().putString(KEY_CONFIGS, encrypted).apply()
        _state.value = next.copy(secureStorageAvailable = true, warning = null)
    }

    private fun loadFromDisk(): AiConfigState {
        val stored = prefs.getString(KEY_CONFIGS, null) ?: return AiConfigState()
        val decrypted = runCatching { decrypt(stored) }.getOrNull()
        if (decrypted.isNullOrBlank()) {
            return AiConfigState(
                secureStorageAvailable = false,
                warning = "本地 AI 配置无法解密（可能系统密钥已失效），请重新添加配置。",
            )
        }
        val decoded = runCatching { json.decodeFromString<StoredAiConfigs>(decrypted) }.getOrNull()
            ?: return AiConfigState(
                secureStorageAvailable = false,
                warning = "本地 AI 配置读取失败，请重新添加配置。",
            )
        val active = decoded.activeId?.takeIf { id -> decoded.configs.any { it.id == id } } ?: decoded.configs.firstOrNull()?.id
        return AiConfigState(configs = decoded.configs, activeId = active, secureStorageAvailable = true)
    }

    private fun hostLabel(baseUrl: String): String {
        return runCatching {
            val uri = java.net.URI(baseUrl)
            uri.host?.takeIf { it.isNotBlank() } ?: "AI 配置"
        }.getOrDefault("AI 配置")
    }

    private fun encrypt(plain: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val iv = cipher.iv
        val ciphertext = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        val combined = ByteArray(iv.size + ciphertext.size)
        System.arraycopy(iv, 0, combined, 0, iv.size)
        System.arraycopy(ciphertext, 0, combined, iv.size, ciphertext.size)
        return Base64.encodeToString(combined, Base64.NO_WRAP)
    }

    private fun decrypt(stored: String): String? {
        val combined = Base64.decode(stored, Base64.NO_WRAP)
        if (combined.size <= IV_BYTES) return null
        val iv = combined.copyOfRange(0, IV_BYTES)
        val ciphertext = combined.copyOfRange(IV_BYTES, combined.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(TAG_BITS, iv))
        return String(cipher.doFinal(ciphertext), Charsets.UTF_8)
    }

    private fun secretKey(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = (keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey
        if (existing != null) return existing
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    companion object {
        private const val PREFS_NAME = "gitnote_ai_config"
        private const val KEY_CONFIGS = "configs_v1_encrypted"
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val KEY_ALIAS = "gitnote_ai_config_key_v1"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val IV_BYTES = 12
        private const val TAG_BITS = 128
    }
}
