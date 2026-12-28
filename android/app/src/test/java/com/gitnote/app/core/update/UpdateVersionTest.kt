package com.gitnote.app.core.update

import com.gitnote.app.core.model.AppUpdateDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdateVersionTest {
    @Test
    fun compares_version_codes() {
        assertTrue(UpdateVersion.isNewer(1, 2))
        assertFalse(UpdateVersion.isNewer(2, 2))
        assertFalse(UpdateVersion.isNewer(2, 1))
        assertFalse(UpdateVersion.isNewer(2, 0))
    }

    @Test
    fun detects_forced_updates() {
        val forced = AppUpdateDto(forceUpdate = true)
        assertTrue(UpdateVersion.requiresForceUpdate(2, forced))
        val minSupported = AppUpdateDto(minSupportedVersionCode = 3)
        assertTrue(UpdateVersion.requiresForceUpdate(2, minSupported))
        assertFalse(UpdateVersion.requiresForceUpdate(3, minSupported))
        assertFalse(UpdateVersion.requiresForceUpdate(2, AppUpdateDto(minSupportedVersionCode = 1)))
    }

    @Test
    fun normalizes_sha256_values() {
        val hash = "A".repeat(64)
        assertEquals("a".repeat(64), UpdateVersion.normalizeSha256("  sha256:$hash  "))
        assertEquals("a".repeat(64), UpdateVersion.normalizeSha256(hash))
        assertNull(UpdateVersion.normalizeSha256("not-a-hash"))
        assertNull(UpdateVersion.normalizeSha256("a".repeat(63)))
        assertNull(UpdateVersion.normalizeSha256(null))
    }

    @Test
    fun formats_progress_and_size() {
        assertEquals(50, UpdateVersion.progressPercent(50, 100))
        assertEquals(100, UpdateVersion.progressPercent(120, 100))
        assertEquals(0, UpdateVersion.progressPercent(50, 0))
        assertEquals("1.0 MB", UpdateVersion.formatBytes(1024L * 1024L))
        assertEquals("12 KB", UpdateVersion.formatBytes(12L * 1024L))
        assertEquals("未知大小", UpdateVersion.formatBytes(0))
    }
}
