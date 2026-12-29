package com.gitnote.app.core.model

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ModelsTest {
    private val json = Json {
        ignoreUnknownKeys = true
        explicitNulls = false
    }

    @Test
    fun decodes_structured_highlights_and_release_latest_flag() {
        val raw = """
            {
              "repo_id": "r1",
              "full_name": "acme/notely",
              "html_url": "https://github.com/acme/notely",
              "owner": {"login": "acme", "avatar_url": "https://github.com/acme.png"},
              "content": {
                "content_id": "c1",
                "title_zh": "Notely",
                "tagline_zh": "轻量笔记",
                "summary_zh": "项目简介",
                "highlights": [{"name": "本地优先", "detail": "离线可用"}],
                "category": "Android",
                "category_slug": "android"
              },
              "releases": [
                {
                  "tag": "v1.2.0",
                  "name": "v1.2.0",
                  "published_at": "2026-12-15T00:00:00Z",
                  "html_url": "https://github.com/acme/notely/releases/tag/v1.2.0",
                  "body_excerpt": "- 修复问题",
                  "is_prerelease": false,
                  "is_latest": true
                }
              ]
            }
        """.trimIndent()
        val detail = json.decodeFromString<RepoDetailDto>(raw)
        assertEquals("本地优先", detail.content.highlights.single().name)
        assertEquals("离线可用", detail.content.highlights.single().detail)
        assertTrue(detail.releases.single().isLatest)
    }

    @Test
    fun decodes_legacy_string_highlights_from_cached_detail() {
        val raw = """
            {
              "repo_id": "r1",
              "full_name": "acme/notely",
              "html_url": "https://github.com/acme/notely",
              "owner": {"login": "acme", "avatar_url": "https://github.com/acme.png"},
              "content": {
                "content_id": "c1",
                "title_zh": "Notely",
                "tagline_zh": "轻量笔记",
                "summary_zh": "项目简介",
                "highlights": ["旧版亮点文本"],
                "category": "Android",
                "category_slug": "android"
              },
              "scores": {"quality": 88}
            }
        """.trimIndent()
        val detail = json.decodeFromString<RepoDetailDto>(raw)
        assertEquals("旧版亮点文本", detail.content.highlights.single().name)
        assertEquals("", detail.content.highlights.single().detail)
    }
}
