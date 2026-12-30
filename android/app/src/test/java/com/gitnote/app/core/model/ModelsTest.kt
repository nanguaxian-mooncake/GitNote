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

    @Test
    fun decodes_async_readme_job_fields() {
        val raw = """
            {
              "repo_id": "r1",
              "display": {"language": "en", "source": "original_fallback", "markdown": "# Demo", "fallback_reason": "translation_pending"},
              "translation": {
                "requested_language": "zh",
                "status": "pending",
                "error_code": null,
                "retryable": true,
                "chunks_translated": 0,
                "chunks_total": 3,
                "job_id": "aijob_1",
                "translation_state": "pending"
              },
              "job_id": "aijob_1",
              "translation_state": "pending"
            }
        """.trimIndent()
        val readme = json.decodeFromString<ReadmeDto>(raw)
        assertEquals("aijob_1", readme.jobId)
        assertEquals("aijob_1", readme.translation?.jobId)
        assertEquals("pending", readme.translation?.translationState)
        assertEquals(3, readme.translation?.chunksTotal)
    }

    @Test
    fun decodes_featured_feed_and_detail_sources() {
        val raw = """
            {
              "collections": [
                {
                  "id": "hg:monthly:129",
                  "source_kind": "monthly",
                  "source_name": "HelloGitHub 月刊",
                  "title": "HelloGitHub 第 129 期",
                  "url": "https://hellogithub.com/periodical/volume/129",
                  "issue_number": 129,
                  "published_at": "2026-12-28T08:10:42.000Z",
                  "entries_count": 1,
                  "resolved_count": 1,
                  "pending_count": 0,
                  "items": [
                    {
                      "card": {
                        "repo_id": "r1",
                        "full_name": "acme/notely",
                        "title_zh": "Notely",
                        "tagline_zh": "轻量笔记",
                        "category": "效率工具",
                        "category_slug": "productivity",
                        "language": "Kotlin",
                        "stars": 1234,
                        "forks": 56,
                        "topics": [],
                        "images_count": 0,
                        "rank_reason": ["featured"]
                      },
                      "source": {
                        "source_kind": "monthly",
                        "source_name": "HelloGitHub 月刊",
                        "title": "HelloGitHub 第 129 期",
                        "url": "https://hellogithub.com/periodical/volume/129",
                        "issue_number": 129
                      },
                      "sources": [
                        {"source_kind": "monthly", "source_name": "HelloGitHub 月刊", "title": "HelloGitHub 第 129 期", "url": "https://hellogithub.com/periodical/volume/129", "issue_number": 129},
                        {"source_kind": "weekly_hot", "source_name": "HelloGitHub 每周热点", "title": "热点速览", "url": "https://hellogithub.com/article/abc"}
                      ]
                    }
                  ]
                }
              ],
              "attribution": {"provider": "hellogithub", "name": "HelloGitHub", "url": "https://hellogithub.com/", "notice": "仅索引仓库"}
            }
        """.trimIndent()
        val feed = json.decodeFromString<FeaturedFeedData>(raw)
        assertEquals("hg:monthly:129", feed.collections.single().id)
        assertEquals(129, feed.collections.single().issueNumber)
        val entry = feed.collections.single().items.single()
        assertEquals("acme/notely", entry.card.fullName)
        assertEquals(2, entry.sources.size)
        assertEquals("hellogithub", feed.attribution.provider)

        val detailRaw = """
            {
              "repo_id": "r1",
              "full_name": "acme/notely",
              "html_url": "https://github.com/acme/notely",
              "owner": {"login": "acme", "avatar_url": "https://github.com/acme.png"},
              "content": {"content_id": "c1", "title_zh": "Notely", "tagline_zh": "轻量笔记", "summary_zh": "项目简介", "category": "效率工具", "category_slug": "productivity"},
              "featured_sources": [
                {"source_kind": "monthly", "source_name": "HelloGitHub 月刊", "title": "HelloGitHub 第 129 期", "url": "https://hellogithub.com/periodical/volume/129", "issue_number": 129}
              ]
            }
        """.trimIndent()
        val detail = json.decodeFromString<RepoDetailDto>(detailRaw)
        assertEquals(1, detail.featuredSources.size)
        assertEquals(129, detail.featuredSources.single().issueNumber)
    }
}

