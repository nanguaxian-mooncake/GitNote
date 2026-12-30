package com.gitnote.app.feature.detail

import com.gitnote.app.core.model.ReadmeDisplayDto
import com.gitnote.app.core.model.ReadmeDto
import com.gitnote.app.core.model.ReadmeTranslationDto
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReadmeStateTest {
    private fun readme(
        status: String? = null,
        state: String? = null,
        source: String = "original_fallback",
    ) = ReadmeDto(
        display = ReadmeDisplayDto(language = "en", source = source, markdown = "# Demo"),
        translation = status?.let { ReadmeTranslationDto(status = it, translationState = state) },
        translationState = state,
    )

    @Test
    fun detects_pending_and_processing_jobs() {
        assertTrue(isReadmeTranslationPending(readme(status = "pending")))
        assertTrue(isReadmeTranslationPending(readme(status = "processing")))
        assertTrue(isReadmeTranslationPending(readme(status = "pending", state = "retrying")))
    }

    @Test
    fun terminal_and_non_zh_states_are_not_pending() {
        assertFalse(isReadmeTranslationPending(readme(status = "ready", source = "ai_translation")))
        assertFalse(isReadmeTranslationPending(readme(status = "failed")))
        assertFalse(isReadmeTranslationPending(readme(status = "limited")))
        assertFalse(isReadmeTranslationPending(readme(status = "unavailable")))
        assertFalse(isReadmeTranslationPending(readme(status = "not_requested")))
        assertFalse(isReadmeTranslationPending(ReadmeDto()))
    }
}
