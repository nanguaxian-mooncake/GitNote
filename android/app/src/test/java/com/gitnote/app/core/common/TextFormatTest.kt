package com.gitnote.app.core.common

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TextFormatTest {
    @Test
    fun compactCount_formats_units() {
        assertEquals("0", TextFormat.compactCount(-5))
        assertEquals("0", TextFormat.compactCount(0))
        assertEquals("999", TextFormat.compactCount(999))
        assertEquals("1k", TextFormat.compactCount(1_000))
        assertEquals("1.5k", TextFormat.compactCount(1_500))
        assertEquals("10k", TextFormat.compactCount(9_999))
        assertEquals("1万", TextFormat.compactCount(10_000))
        assertEquals("1.3万", TextFormat.compactCount(12_800))
        assertEquals("10万", TextFormat.compactCount(100_000))
    }

    @Test
    fun parseIsoMillis_supports_common_shapes() {
        assertEquals(1_798_426_800_000L, TextFormat.parseIsoMillis("2026-12-28T03:00:00Z"))
        assertEquals(1_798_426_800_000L, TextFormat.parseIsoMillis("2026-12-28T03:00:00.000Z"))
        assertEquals(1_798_426_800_000L, TextFormat.parseIsoMillis("2026-12-28T11:00:00+08:00"))
        assertEquals(1_798_329_600_000L, TextFormat.parseIsoMillis("2026-12-27"))
        assertNull(TextFormat.parseIsoMillis(null))
        assertNull(TextFormat.parseIsoMillis(""))
        assertNull(TextFormat.parseIsoMillis("not-a-date"))
    }

    @Test
    fun relativeTime_and_relativeMillis_agree() {
        val now = TextFormat.parseIsoMillis("2026-12-28T03:00:00Z")!!
        assertEquals("刚刚", TextFormat.relativeTime("2026-12-28T02:59:30Z", now))
        assertEquals("5分钟前", TextFormat.relativeTime("2026-12-28T02:55:00Z", now))
        assertEquals("2小时前", TextFormat.relativeTime("2026-12-28T01:00:00Z", now))
        assertEquals("3天前", TextFormat.relativeTime("2026-12-25T03:00:00Z", now))
        assertEquals("2个月前", TextFormat.relativeTime("2026-10-20T03:00:00Z", now))
        assertEquals("1年前", TextFormat.relativeTime("2025-12-01T03:00:00Z", now))
        assertEquals("刚刚", TextFormat.relativeTime("2026-12-28T03:05:00Z", now))
        assertEquals("", TextFormat.relativeTime(null, now))

        assertEquals("刚刚", TextFormat.relativeMillis(now - 10_000, now))
        assertEquals("12分钟前", TextFormat.relativeMillis(now - 12 * 60_000, now))
        assertEquals("1天前", TextFormat.relativeMillis(now - 25 * 3_600_000, now))
    }

    @Test
    fun dwellLabel_formats_seconds_and_minutes() {
        assertEquals("0秒", TextFormat.dwellLabel(0))
        assertEquals("0秒", TextFormat.dwellLabel(-100))
        assertEquals("3秒", TextFormat.dwellLabel(3_900))
        assertEquals("1分5秒", TextFormat.dwellLabel(65_000))
        assertEquals("3分10秒", TextFormat.dwellLabel(190_788))
    }

    @Test
    fun aspect_clamps_guard_against_bad_values() {
        assertEquals(1.4f, TextFormat.clampCoverAspect(null))
        assertEquals(1.4f, TextFormat.clampCoverAspect(Float.NaN))
        assertEquals(1.4f, TextFormat.clampCoverAspect(0f))
        assertEquals(0.85f, TextFormat.clampCoverAspect(0.2f))
        assertEquals(1.3f, TextFormat.clampCoverAspect(1.3f))
        assertEquals(1.5f, TextFormat.clampCoverAspect(1.9f))

        assertEquals(1.7f, TextFormat.clampDetailAspect(null))
        assertEquals(1.7f, TextFormat.clampDetailAspect(-1f))
        assertEquals(1.0f, TextFormat.clampDetailAspect(0.5f))
        assertEquals(1.9f, TextFormat.clampDetailAspect(3f))
    }

    @Test
    fun labels_and_search_sanitization() {
        assertEquals("高分精选", TextFormat.rankReasonLabel("quality_high"))
        assertEquals("潜力新星", TextFormat.rankReasonLabel("emerging"))
        assertEquals("精选", TextFormat.rankReasonLabel("unknown"))
        assertEquals("Kotlin", TextFormat.languageLabel("kotlin"))
        assertEquals("C++", TextFormat.languageLabel("c++"))
        assertEquals("其他", TextFormat.languageLabel(null))
        assertEquals("其他", TextFormat.languageLabel(""))
        assertEquals("Zig", TextFormat.languageLabel("Zig"))
        assertEquals("hello world", TextFormat.sanitizeSearchQuery("  hello \n\t world  "))
        assertEquals(100, TextFormat.sanitizeSearchQuery("a".repeat(150)).length)
    }

    @Test
    fun formatDate_formats_iso_dates_in_utc_shape() {
        assertEquals("2026-12-28", TextFormat.formatDate("2026-12-28T03:00:00Z"))
        assertEquals("2026-12-27", TextFormat.formatDate("2026-12-27"))
        assertEquals("", TextFormat.formatDate(null))
        assertEquals("", TextFormat.formatDate("bad"))
    }

    @Test
    fun excerptLines_truncates_on_limit() {
        assertEquals("", TextFormat.excerptLines(null, 10))
        assertEquals("", TextFormat.excerptLines("   ", 10))
        assertEquals("abc\ndef", TextFormat.excerptLines("abc\r\ndef ", 10))
        assertEquals("abcde…", TextFormat.excerptLines("abcdefghij", 5))
    }
}
