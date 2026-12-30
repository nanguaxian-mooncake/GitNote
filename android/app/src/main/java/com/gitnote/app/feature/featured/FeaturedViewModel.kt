package com.gitnote.app.feature.featured

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.gitnote.app.core.model.FeaturedAttributionDto
import com.gitnote.app.core.model.FeaturedCollectionGroupDto
import com.gitnote.app.core.model.FeaturedCollectionSummaryDto
import com.gitnote.app.core.model.FeaturedMetaDto
import com.gitnote.app.core.network.ApiResult
import com.gitnote.app.data.GitNoteRepository
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class FeaturedFilter(val apiValue: String, val label: String) {
    ALL("all", "全部"),
    MONTHLY("monthly", "月刊"),
    WEEKLY_HOT("weekly_hot", "每周热点"),
    EXPLAINER("explainer", "项目讲解"),
}

data class FeaturedUiState(
    val filter: FeaturedFilter = FeaturedFilter.ALL,
    val meta: FeaturedMetaDto? = null,
    val attribution: FeaturedAttributionDto = FeaturedAttributionDto(),
    val collections: List<FeaturedCollectionGroupDto> = emptyList(),
    val loading: Boolean = true,
    val loadingMore: Boolean = false,
    val hasMore: Boolean = false,
    val error: String = "",
    val errorOffline: Boolean = false,
    val loadMoreFailed: Boolean = false,
    val loadMoreError: String = "",
    val issues: List<FeaturedCollectionSummaryDto> = emptyList(),
    val selectedIssue: FeaturedCollectionSummaryDto? = null,
    val issuesLoading: Boolean = false,
    val issuesError: String = "",
    val loadedOnce: Boolean = false,
)

class FeaturedViewModel(
    private val repository: GitNoteRepository,
) : ViewModel() {

    private val _state = MutableStateFlow(FeaturedUiState())
    val state = _state.asStateFlow()

    private var cursor: String? = null
    private var requestSeq: Int = 0
    private var loadJob: Job? = null
    private var loadMoreJob: Job? = null

    init {
        loadMeta()
        loadFeed(reset = true, targetFilter = FeaturedFilter.ALL)
    }

    private fun loadMeta() {
        viewModelScope.launch {
            when (val result = repository.featuredMeta()) {
                is ApiResult.Success -> _state.update {
                    it.copy(
                        meta = result.value,
                        attribution = result.value.attribution.takeIf { attribution -> attribution.notice.isNotBlank() } ?: it.attribution,
                    )
                }
                is ApiResult.Failure -> Unit
            }
        }
    }

    fun selectFilter(filter: FeaturedFilter) {
        if (filter == _state.value.filter && !_state.value.error.isNotBlank()) return
        _state.update {
            it.copy(
                filter = filter,
                collections = emptyList(),
                selectedIssue = if (filter == FeaturedFilter.MONTHLY) it.selectedIssue else null,
                error = "",
                errorOffline = false,
                loadMoreFailed = false,
                loadMoreError = "",
                loading = true,
            )
        }
        when (filter) {
            FeaturedFilter.MONTHLY -> loadMonthly(forceIssues = false)
            else -> loadFeed(reset = true, targetFilter = filter)
        }
    }

    fun selectIssue(issue: FeaturedCollectionSummaryDto) {
        if (_state.value.selectedIssue?.id == issue.id && _state.value.collections.isNotEmpty()) return
        _state.update { it.copy(selectedIssue = issue, collections = emptyList(), loading = true, error = "", errorOffline = false) }
        loadFeed(reset = true, targetFilter = FeaturedFilter.MONTHLY, collectionId = issue.id)
    }

    fun refresh() {
        loadMeta()
        val filter = _state.value.filter
        if (filter == FeaturedFilter.MONTHLY) loadMonthly(forceIssues = true) else loadFeed(reset = true, targetFilter = filter)
    }

    fun retry() {
        refresh()
    }

    private fun loadMonthly(forceIssues: Boolean) {
        loadJob?.cancel()
        loadMoreJob?.cancel()
        requestSeq++
        val seq = requestSeq
        if (forceIssues || _state.value.issues.isEmpty()) {
            _state.update { it.copy(issuesLoading = true, issuesError = "", loading = it.collections.isEmpty()) }
        }
        loadJob = viewModelScope.launch {
            val issuesResult = if (forceIssues || _state.value.issues.isEmpty()) repository.featuredCollections("monthly", 200) else null
            if (seq != requestSeq) return@launch
            val issues = when (issuesResult) {
                is ApiResult.Success -> issuesResult.value
                is ApiResult.Failure -> {
                    if (_state.value.issues.isEmpty()) {
                        _state.update {
                            it.copy(
                                issuesLoading = false,
                                issuesError = issuesResult.message,
                                loading = false,
                                error = issuesResult.message,
                                errorOffline = issuesResult is ApiResult.NetworkError,
                                loadedOnce = true,
                            )
                        }
                        return@launch
                    }
                    _state.value.issues
                }
                null -> _state.value.issues
            }
            val chosen = _state.value.selectedIssue?.let { selected -> issues.firstOrNull { it.id == selected.id } ?: selected }
                ?: issues.firstOrNull { it.resolvedCount > 0 }
                ?: issues.firstOrNull()
            _state.update { it.copy(issues = issues, issuesLoading = false, issuesError = "", selectedIssue = chosen) }
            if (chosen == null) {
                _state.update { it.copy(collections = emptyList(), loading = false, error = "", hasMore = false, loadedOnce = true) }
                return@launch
            }
            loadFeed(reset = true, targetFilter = FeaturedFilter.MONTHLY, collectionId = chosen.id)
        }
    }

    private fun loadFeed(reset: Boolean, targetFilter: FeaturedFilter, collectionId: String? = null) {
        if (reset) {
            loadJob?.cancel()
            loadMoreJob?.cancel()
            requestSeq++
            cursor = null
            _state.update {
                it.copy(
                    loading = true,
                    loadingMore = false,
                    hasMore = false,
                    error = "",
                    errorOffline = false,
                    loadMoreFailed = false,
                    loadMoreError = "",
                    collections = if (it.filter == targetFilter) it.collections else emptyList(),
                )
            }
            val seq = requestSeq
            loadJob = viewModelScope.launch { doLoadFirst(seq, targetFilter, collectionId) }
        }
    }

    private suspend fun doLoadFirst(seq: Int, filter: FeaturedFilter, collectionId: String?) {
        val isMonthly = filter == FeaturedFilter.MONTHLY
        val result = repository.featuredFeed(
            source = filter.apiValue,
            collection = collectionId,
            cursor = null,
            limit = if (isMonthly) 1 else PAGE_SIZE,
        )
        if (seq != requestSeq) return
        when (result) {
            is ApiResult.Success -> {
                cursor = result.value.cursor
                _state.update {
                    it.copy(
                        collections = result.value.collections,
                        attribution = result.value.attribution.takeIf { attribution -> attribution.notice.isNotBlank() } ?: it.attribution,
                        loading = false,
                        loadingMore = false,
                        hasMore = result.value.hasMore && !isMonthly,
                        error = "",
                        errorOffline = false,
                        loadedOnce = true,
                    )
                }
            }
            is ApiResult.Failure -> {
                cursor = null
                _state.update {
                    it.copy(
                        collections = emptyList(),
                        loading = false,
                        loadingMore = false,
                        hasMore = false,
                        error = result.message,
                        errorOffline = result is ApiResult.NetworkError,
                        loadedOnce = true,
                    )
                }
            }
        }
    }

    fun loadMore() {
        val snapshot = _state.value
        if (snapshot.loading || snapshot.loadingMore || !snapshot.hasMore) return
        if (snapshot.filter == FeaturedFilter.MONTHLY) return
        val nextCursor = cursor ?: return
        if (loadMoreJob?.isActive == true) return
        loadMoreJob = viewModelScope.launch {
            _state.update { it.copy(loadingMore = true, loadMoreFailed = false, loadMoreError = "") }
            val result = repository.featuredFeed(
                source = snapshot.filter.apiValue,
                collection = null,
                cursor = nextCursor,
                limit = PAGE_SIZE,
            )
            when (result) {
                is ApiResult.Success -> {
                    if (snapshot.filter != _state.value.filter) return@launch
                    cursor = result.value.cursor
                    val existing = _state.value.collections.mapTo(HashSet()) { it.id }
                    val appended = result.value.collections.filterNot { it.id in existing }
                    _state.update {
                        it.copy(
                            collections = it.collections + appended,
                            loadingMore = false,
                            hasMore = result.value.hasMore,
                            loadMoreFailed = false,
                            loadMoreError = "",
                        )
                    }
                }
                is ApiResult.Failure -> {
                    _state.update {
                        it.copy(
                            loadingMore = false,
                            loadMoreFailed = true,
                            loadMoreError = result.message,
                        )
                    }
                }
            }
        }
    }

    companion object {
        private const val PAGE_SIZE = 6
    }
}
