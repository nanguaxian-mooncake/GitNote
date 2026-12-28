package com.gitnote.app.feature.activity

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.core.network.ApiResult
import com.gitnote.app.data.GitNoteRepository
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class ActivityUiState(
    val items: List<CardDto> = emptyList(),
    val loading: Boolean = true,
    val refreshing: Boolean = false,
    val fromCache: Boolean = false,
    val error: String = "",
    val errorOffline: Boolean = false,
    val loadedOnce: Boolean = false,
)

class ActivityViewModel(
    private val repository: GitNoteRepository,
) : ViewModel() {

    private val _state = MutableStateFlow(ActivityUiState())
    val state = _state.asStateFlow()

    private var requestSeq: Int = 0
    private var loadJob: Job? = null

    fun refresh() {
        loadJob?.cancel()
        val seq = ++requestSeq
        _state.update {
            it.copy(
                loading = it.items.isEmpty(),
                refreshing = it.items.isNotEmpty(),
                error = "",
                errorOffline = false,
            )
        }
        loadJob = viewModelScope.launch { doRefresh(seq) }
    }

    suspend fun refreshNow() {
        loadJob?.cancel()
        val seq = ++requestSeq
        _state.update { it.copy(refreshing = true, error = "", errorOffline = false) }
        doRefresh(seq)
    }

    private suspend fun doRefresh(seq: Int) {
        val result = repository.fetchFollowsWithCache()
        if (seq != requestSeq) return
        when (result) {
            is ApiResult.Success -> {
                val value = result.value
                _state.update {
                    it.copy(
                        items = value.items,
                        loading = false,
                        refreshing = false,
                        fromCache = value.fromCache,
                        error = "",
                        errorOffline = false,
                        loadedOnce = true,
                    )
                }
            }
            is ApiResult.Failure -> {
                _state.update {
                    it.copy(
                        loading = false,
                        refreshing = false,
                        error = result.message,
                        errorOffline = result is ApiResult.NetworkError,
                        loadedOnce = true,
                    )
                }
            }
        }
    }
}
