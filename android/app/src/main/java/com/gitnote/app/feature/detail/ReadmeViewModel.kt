package com.gitnote.app.feature.detail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.gitnote.app.core.ai.AiErrorKind
import com.gitnote.app.core.ai.AiReadmeService
import com.gitnote.app.core.ai.AiResult
import com.gitnote.app.core.model.ReadmeDto
import com.gitnote.app.core.network.ApiResult
import com.gitnote.app.data.GitNoteRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class ReadmeUiState(
    val loading: Boolean = true,
    val error: String = "",
    val errorOffline: Boolean = false,
    val readme: ReadmeDto? = null,
    val requestedLang: String = "auto",
    val translationLoading: Boolean = false,
    val translationProgress: String = "",
    val translatedMarkdown: String? = null,
    val translatedPartial: Boolean = false,
    val translatedCacheHit: Boolean = false,
    val translatedModel: String = "",
    val translationError: String = "",
    val translationErrorKind: String = "",
    val translationNeedsConfig: Boolean = false,
)

class ReadmeViewModel(
    private val owner: String,
    private val name: String,
    private val repository: GitNoteRepository,
    private val aiReadmeService: AiReadmeService,
) : ViewModel() {

    private val _state = MutableStateFlow(ReadmeUiState())
    val state = _state.asStateFlow()
    private var activeLoad: Job? = null
    private var activeTranslation: Job? = null

    init {
        loadReadme(lang = "auto", force = true)
    }

    fun selectLanguage(lang: String) {
        loadReadme(lang = lang, force = true)
    }

    fun retry() {
        val current = _state.value
        val readme = current.readme
        if (readme != null && current.requestedLang == "zh" && !isNativeChinese(readme)) {
            startLocalTranslation(readme, force = current.translationError.isNotBlank())
        } else {
            loadReadme(lang = current.requestedLang, force = true)
        }
    }

    fun retranslate() {
        val readme = _state.value.readme ?: return
        if (_state.value.requestedLang != "zh") return
        startLocalTranslation(readme, force = true)
    }

    fun loadReadme(lang: String = _state.value.requestedLang, force: Boolean = false) {
        val normalized = when (lang.lowercase()) {
            "zh", "zh-cn", "zh-hans" -> "zh"
            "original" -> "original"
            else -> "auto"
        }
        val current = _state.value
        if (current.loading && !force) return
        if (!force && current.readme != null && current.requestedLang == normalized) return
        activeLoad?.cancel()
        activeTranslation?.cancel()
        _state.update {
            it.copy(
                requestedLang = normalized,
                loading = true,
                error = "",
                errorOffline = false,
                translationLoading = false,
                translationProgress = "",
                translatedMarkdown = null,
                translatedPartial = false,
                translatedCacheHit = false,
                translatedModel = "",
                translationError = "",
                translationErrorKind = "",
                translationNeedsConfig = false,
            )
        }
        activeLoad = viewModelScope.launch {
            when (val result = repository.fetchReadme(owner, name, normalized)) {
                is ApiResult.Success -> {
                    val readme = result.value
                    _state.update {
                        it.copy(
                            readme = readme,
                            loading = false,
                            error = "",
                            errorOffline = false,
                        )
                    }
                    if (normalized == "zh" && shouldTranslate(readme)) {
                        startLocalTranslation(readme, force = false)
                    }
                }
                is ApiResult.Failure -> {
                    _state.update {
                        it.copy(
                            loading = false,
                            error = it.readme?.let { _ -> "切换失败：${result.message}" } ?: result.message,
                            errorOffline = result is ApiResult.NetworkError,
                        )
                    }
                }
            }
        }
    }

    private fun startLocalTranslation(readme: ReadmeDto, force: Boolean) {
        activeTranslation?.cancel()
        if (!shouldTranslate(readme)) return
        if (!aiReadmeService.hasActiveConfig()) {
            _state.update {
                it.copy(
                    translationLoading = false,
                    translationProgress = "",
                    translationError = "",
                    translationErrorKind = "",
                    translationNeedsConfig = true,
                    translatedPartial = false,
                    translatedCacheHit = false,
                    translatedModel = "",
                )
            }
            return
        }
        _state.update {
            it.copy(
                translationLoading = true,
                translationProgress = "",
                translationError = "",
                translationErrorKind = "",
                translationNeedsConfig = false,
                translatedPartial = false,
                translatedCacheHit = false,
                translatedModel = "",
            )
        }
        activeTranslation = viewModelScope.launch {
            try {
                when (
                    val result = aiReadmeService.translateReadme(
                        owner = owner,
                        name = name,
                        readme = readme,
                        force = force,
                        onProgress = { done, total ->
                            _state.update {
                                it.copy(translationProgress = if (total > 0) "$done/$total" else "")
                            }
                        },
                    )
                ) {
                    is AiResult.Success -> {
                        val outcome = result.value
                        _state.update {
                            it.copy(
                                translationLoading = false,
                                translationProgress = "",
                                translatedMarkdown = outcome.markdown,
                                translatedPartial = outcome.partial,
                                translatedCacheHit = outcome.cacheHit,
                                translatedModel = outcome.model,
                                translationError = "",
                                translationErrorKind = "",
                                translationNeedsConfig = false,
                            )
                        }
                    }
                    is AiResult.Failure -> {
                        val error = result.error
                        _state.update {
                            it.copy(
                                translationLoading = false,
                                translationProgress = "",
                                translationError = error.displayText(),
                                translationErrorKind = error.kind.name,
                                translationNeedsConfig = error.kind == AiErrorKind.CONFIG,
                            )
                        }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            }
        }
    }

    private fun shouldTranslate(readme: ReadmeDto): Boolean {
        if (isNativeChinese(readme)) return false
        return readmeOriginalMarkdown(readme).isNotBlank()
    }

    private fun isNativeChinese(readme: ReadmeDto): Boolean {
        if (readme.nativeChinese != null) return true
        if (readme.display?.source == "native_zh") return true
        if (readme.languages.any { it.source == "native_zh" }) return true
        return readme.sourceLanguage.equals("zh", ignoreCase = true)
    }

    private fun readmeOriginalMarkdown(readme: ReadmeDto): String {
        val display = readme.display
        if (display != null && display.source != "native_zh" && display.markdown.isNotBlank()) return display.markdown
        if (readme.markdown.isNotBlank()) return readme.markdown
        return readme.excerpt
    }
}

internal fun isReadmeTranslationPending(readme: ReadmeDto): Boolean {
    val status = readme.translation?.status
    val jobState = readme.translationState ?: readme.translation?.translationState
    if (status == "failed" || status == "limited" || status == "ready" || status == "disabled" || status == "unavailable") return false
    return status == "pending" || status == "processing" ||
        jobState == "pending" || jobState == "processing" || jobState == "retrying"
}
