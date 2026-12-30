package com.gitnote.app.core.ai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.junit.Test
import java.net.SocketTimeoutException
import java.net.UnknownHostException

class AiEndpointTest {
    @Test
    fun appends_chat_completions_without_duplicating_v1() {
        assertEquals("https://api.deepseek.com/v1/chat/completions", AiEndpoint.normalizeChatEndpoint("https://api.deepseek.com"))
        assertEquals("https://api.deepseek.com/v1/chat/completions", AiEndpoint.normalizeChatEndpoint("https://api.deepseek.com/v1/"))
        assertEquals("https://api.openai.com/v1/chat/completions", AiEndpoint.normalizeChatEndpoint("https://api.openai.com/v1"))
        assertEquals("https://openrouter.ai/api/v1/chat/completions", AiEndpoint.normalizeChatEndpoint("https://openrouter.ai/api/v1/"))
        assertEquals(
            "https://api.siliconflow.cn/v1/chat/completions",
            AiEndpoint.normalizeChatEndpoint("https://api.siliconflow.cn/v1/chat/completions/"),
        )
        assertEquals("https://proxy.example.com/openai/v1/chat/completions", AiEndpoint.normalizeChatEndpoint("https://proxy.example.com/openai"))
        assertNull(AiEndpoint.normalizeChatEndpoint("http://api.example.com/v1"))
        assertNull(AiEndpoint.normalizeChatEndpoint("https://user:pass@api.example.com/v1"))
        assertNull(AiEndpoint.normalizeChatEndpoint("file:///etc/passwd"))
        assertEquals("http://localhost:8000/v1/chat/completions", AiEndpoint.normalizeChatEndpoint("http://localhost:8000/v1"))
        assertEquals("http://127.0.0.1:8000/v1/chat/completions", AiEndpoint.normalizeChatEndpoint("http://127.0.0.1:8000"))
    }
}

class AiErrorsTest {
    @Test
    fun classifies_auth_model_quota_rate_limit_and_incompatible_errors() {
        assertEquals(AiErrorKind.AUTH, AiErrors.classifyHttp(401, """{"error":{"message":"invalid api key"}}""").kind)
        assertEquals(AiErrorKind.MODEL_NOT_FOUND, AiErrors.classifyHttp(404, """{"error":{"message":"The model deepseek-x does not exist"}}""").kind)
        assertEquals(AiErrorKind.INCOMPATIBLE, AiErrors.classifyHttp(404, """{"error":{"message":"route /v2/chat not found"}}""").kind)
        assertEquals(AiErrorKind.QUOTA, AiErrors.classifyHttp(402, """{"error":{"message":"Insufficient Balance"}}""").kind)
        val quota429 = AiErrors.classifyHttp(429, """{"error":{"message":"exceeded quota / insufficient balance"}}""")
        assertEquals(AiErrorKind.QUOTA, quota429.kind)
        assertFalse(quota429.retryable)
        val rate = AiErrors.classifyHttp(429, """{"error":{"message":"too many requests"}}""", retryAfterSeconds = 4)
        assertEquals(AiErrorKind.RATE_LIMIT, rate.kind)
        assertTrue(rate.retryable)
        assertEquals(4L, rate.retryAfterSeconds)
        assertEquals(AiErrorKind.MODEL_NOT_FOUND, AiErrors.classifyHttp(400, """{"error":{"message":"invalid model: foo"}}""").kind)
        assertEquals(AiErrorKind.INCOMPATIBLE, AiErrors.classifyHttp(400, """{"error":{"message":"invalid request schema"}}""").kind)
        assertEquals(AiErrorKind.UPSTREAM, AiErrors.classifyHttp(503, "service unavailable").kind)
        assertEquals(AiErrorKind.INCOMPATIBLE, AiErrors.classifyHttp(405, "method not allowed").kind)
    }

    @Test
    fun classifies_network_errors_and_sanitizes_keys() {
        assertEquals(AiErrorKind.TIMEOUT, AiErrors.fromException(SocketTimeoutException("read timed out")).kind)
        assertEquals(AiErrorKind.NETWORK, AiErrors.fromException(UnknownHostException("api.invalid")).kind)
        val secret = "sk-test-secret-1234567890"
        val failure = AiErrors.classifyHttp(401, """{"error":{"message":"bad ${secret}"}}""")
        val safe = failure.copy(detail = AiErrors.sanitize(failure.detail.orEmpty(), secret))
        assertFalse(safe.detail.orEmpty().contains(secret))
        assertTrue(safe.detail.orEmpty().contains("[REDACTED]"))
    }
}

class AiCacheKeyTest {
    private fun config(id: String = "cfg1", model: String = "deepseek-chat", key: String = "sk-secret-123456") = AiModelConfig(
        id = id,
        name = "my",
        baseUrl = "https://api.deepseek.com/v1",
        model = model,
        apiKey = key,
    )

    @Test
    fun cache_key_is_stable_and_isolated() {
        val base = AiCacheKeys.readmeKey("acme/notely", "README.md", "# Hello", "简体中文", config(), 8, 1800)
        val same = AiCacheKeys.readmeKey("acme/notely", "README.md", "# Hello", "简体中文", config(), 8, 1800)
        assertEquals(base, same)
        assertFalse(base.contains("sk-secret"))
        assertNotEquals(base, AiCacheKeys.readmeKey("acme/other", "README.md", "# Hello", "简体中文", config(), 8, 1800))
        assertNotEquals(base, AiCacheKeys.readmeKey("acme/notely", "README.md", "# Changed", "简体中文", config(), 8, 1800))
        assertNotEquals(base, AiCacheKeys.readmeKey("acme/notely", "README.md", "# Hello", "简体中文", config(model = "other"), 8, 1800))
        assertNotEquals(base, AiCacheKeys.readmeKey("acme/notely", "README.md", "# Hello", "简体中文", config(id = "cfg2"), 8, 1800))
        assertNotEquals(base, AiCacheKeys.readmeKey("acme/notely", "docs/README.md", "# Hello", "简体中文", config(), 8, 1800))
    }
}

class AiMarkdownTranslatorTest {
    @Test
    fun protects_code_links_images_and_restores_them() {
        val source = "# Demo\n\nSee `npm install` and [docs](https://example.com/docs).\n\n![shot](docs/a.png)\n\n```js\nconsole.log('x')\n```\n"
        val protected = AiMarkdownTranslator.protect(source)
        assertFalse(protected.text.contains("https://example.com/docs"))
        assertFalse(protected.text.contains("console.log"))
        assertTrue(protected.text.contains("[[GN_TOKEN_"))
        val translated = protected.text.replace("See", "查看").replace("and", "以及")
        val restored = AiMarkdownTranslator.restore(translated, protected.tokens)
        assertNotNull(restored)
        assertTrue(restored!!.contains("`npm install`"))
        assertTrue(restored.contains("[docs](https://example.com/docs)"))
        assertTrue(restored.contains("console.log('x')"))
        assertTrue(restored.contains("查看"))
    }

    @Test
    fun rejects_missing_placeholders() {
        val protection = AiMarkdownTranslator.protect("Use `cmd` here")
        assertNull(AiMarkdownTranslator.restore("使用 这里", protection.tokens))
    }

    @Test
    fun chunks_long_documents_and_keeps_remainder_for_partial_translation() {
        val long = buildString {
            repeat(12) { index ->
                append("## Section $index\n\n")
                append("This is a long paragraph for section $index. ".repeat(8))
                append("\n\n")
            }
        }
        val plan = AiMarkdownTranslator.plan(long, maxChars = 500, maxChunks = 3)
        assertEquals(3, plan.chunks.size)
        assertTrue(plan.partial)
        assertTrue(plan.chunks.all { it.length <= 600 })
        assertTrue(plan.remainder.contains("Section"))
        val short = AiMarkdownTranslator.plan("# Hi\n\nHello world", maxChars = 500, maxChunks = 3)
        assertFalse(short.partial)
        assertTrue(short.remainder.isBlank())
    }
}


class AiClientNoRequestTest {
    @Test
    fun invalid_config_never_sends_network_request() = runBlocking {
        var calls = 0
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            calls += 1
            chain.proceed(chain.request())
        }.build()
        val client = AiClient(http)
        val missingKey = AiModelConfig(
            id = "cfg",
            name = "local",
            baseUrl = "https://api.example.com/v1",
            model = "demo",
            apiKey = "",
        )
        val r1 = client.chat(missingKey, listOf(AiChatMessage("user", "hi")))
        assertTrue(r1 is AiResult.Failure && r1.error.kind == AiErrorKind.AUTH)
        val badUrl = missingKey.copy(apiKey = "sk-test-secret", baseUrl = "http://api.example.com/v1")
        val r2 = client.chat(badUrl, listOf(AiChatMessage("user", "hi")))
        assertTrue(r2 is AiResult.Failure && r2.error.kind == AiErrorKind.CONFIG)
        assertEquals(0, calls)
    }
}
