package com.gitnote.app.feature.detail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.gitnote.app.core.model.ReadmeDto
import com.gitnote.app.core.network.ApiResult
import com.gitnote.app.data.GitNoteRepository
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
)

class ReadmeViewModel(
    private val owner: String,
    private val name: String,
    private val repository: GitNoteRepository,
) : ViewModel() {

    private val _state = MutableStateFlow(ReadmeUiState())
    val state = _state.asStateFlow()

    init {
        loadReadme(lang = "auto", force = true)
    }

    fun selectLanguage(lang: String) {
        loadReadme(lang = lang, force = true)
    }

    fun retry() {
        loadReadme(lang = _state.value.requestedLang, retry = true, force = true)
    }

    fun loadReadme(lang: String = _state.value.requestedLang, retry: Boolean = false, force: Boolean = false) {
        val normalized = when (lang.lowercase()) {
            "zh", "zh-cn", "zh-hans" -> "zh"
            "original" -> "original"
            else -> "auto"
        }
        val current = _state.value
        if (current.loading && !force) return
        if (!force && !retry && current.readme != null && current.requestedLang == normalized) return
        _state.update {
            it.copy(
                requestedLang = normalized,
                loading = true,
                error = "",
                errorOffline = false,
            )
        }
        viewModelScope.launch {
            when (val result = repository.fetchReadme(owner, name, normalized, retry)) {
                is ApiResult.Success -> {
                    _state.update {
                        it.copy(
                            readme = result.value,
                            loading = false,
                            error = "",
                            errorOffline = false,
                        )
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
}
