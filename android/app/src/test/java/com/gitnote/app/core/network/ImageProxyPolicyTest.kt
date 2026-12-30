package com.gitnote.app.core.network

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ImageProxyPolicyTest {
    @Test
    fun proxies_only_allowlisted_https_github_image_hosts() {
        assertTrue(ImageProxyPolicy.shouldProxy("https://raw.githubusercontent.com/acme/demo/main/shot.png"))
        assertTrue(ImageProxyPolicy.shouldProxy("https://github.com/user-attachments/assets/123"))
        assertTrue(ImageProxyPolicy.shouldProxy("https://opengraph.githubassets.com/abc/acme/demo"))
        assertTrue(ImageProxyPolicy.shouldProxy("https://private-user-images.githubusercontent.com/1.png"))
        assertFalse(ImageProxyPolicy.shouldProxy("http://raw.githubusercontent.com/acme/demo/main/shot.png"))
        assertFalse(ImageProxyPolicy.shouldProxy("https://example.com/image.png"))
        assertFalse(ImageProxyPolicy.shouldProxy("https://user:pass@raw.githubusercontent.com/acme/demo/main/shot.png"))
    }

    @Test
    fun builds_encoded_proxy_url_and_keeps_external_urls() {
        val api = "https://gitnote.pwapi.cn/"
        val raw = "https://raw.githubusercontent.com/acme/demo/main/shot.png?raw=true"
        val proxied = ImageProxyPolicy.proxyUrl(api, raw)
        assertTrue(proxied.startsWith("https://gitnote.pwapi.cn/v1/image?url="))
        assertTrue(proxied.contains("https%3A%2F%2Fraw.githubusercontent.com"))
        assertEquals("https://example.com/image.png", ImageProxyPolicy.proxyUrl(api, "https://example.com/image.png"))
    }
}
