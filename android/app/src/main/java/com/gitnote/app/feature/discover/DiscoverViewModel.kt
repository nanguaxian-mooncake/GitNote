package com.gitnote.app.feature.discover

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.core.model.CategoryDto
import com.gitnote.app.core.model.FeedChannel
import com.gitnote.app.core.network.ApiResult
import com.gitnote.app.data.GitNoteRepository
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class DiscoverFilters(
    val language: String? = null,
    val minStars: Int? = null,
    val createdDays: Int? = null,
    val sort: String = "relevance",
) {
    val isDefault: Boolean
        get() = language == null && minStars == null && createdDays == null && sort == "relevance"
}

data class DiscoverUiState(
    val query: String = "",
    val channel: FeedChannel = FeedChannel.HOT,
    val categories: List<CategoryDto> = emptyList(),
    val selectedCategory: String? = null,
    val filters: DiscoverFilters = DiscoverFilters(),
    val searchHistory: List<String> = emptyList(),
    val items: List<CardDto> = emptyList(),
    val loading: Boolean = true,
    val loadingMore: Boolean = false,
    val hasMore: Boolean = false,
    val error: String = "",
    val errorOffline: Boolean = false,
    val loadMoreFailed: Boolean = false,
    val loadMoreError: String = "",
    val searchMode: String = "",
    val hasSearched: Boolean = false,
    val searchResultFor: String = "",
)

class DiscoverViewModel(
    private val repository: GitNoteRepository,
) : ViewModel() {

    private val _state = MutableStateFlow(DiscoverUiState())
    val state = _state.asStateFlow()

    private var cursor: String? = null
    private var requestSeq: Int = 0
    private var loadJob: Job? = null
    private var loadMoreJob: Job? = null
    private var debounceJob: Job? = null

    init {
        loadCategories()
        loadHistory()
        reload(clearItems = true)
    }

    private fun loadCategories() {
        viewModelScope.launch {
            when (val result = repository.categories()) {
                is ApiResult.Success -> _state.update { it.copy(categories = result.value) }
                is ApiResult.Failure -> Unit
            }
        }
    }

    private fun loadHistory() {
        viewModelScope.launch {
            val history = repository.searchHistory()
            _state.update { it.copy(searchHistory = history) }
        }
    }

    fun onQueryChange(raw: String) {
        val value = raw.take(100)
        _state.update { it.copy(query = value) }
        debounceJob?.cancel()
        if (value.trim().isEmpty()) {
            reload(clearItems = true)
        } else {
            debounceJob = viewModelScope.launch {
                delay(350)
                val q = _state.value.query.trim()
                if (q.isNotEmpty()) reload(clearItems = true)
            }
        }
    }

    fun submitSearch(query: String = _state.value.query, recordHistory: Boolean = true) {
        val q = query.trim().take(100)
        if (q.isEmpty()) return
        debounceJob?.cancel()
        _state.update { it.copy(query = q) }
        if (recordHistory) {
            viewModelScope.launch {
                repository.addSearchHistory(q)
                if (_state.value.query == q) {
                    val history = repository.searchHistory()
                    _state.update { it.copy(searchHistory = history) }
                }
            }
        }
        reload(clearItems = true)
    }

    fun clearQuery() {
        debounceJob?.cancel()
        _state.update { it.copy(query = "") }
        reload(clearItems = true)
    }

    fun removeHistory(query: String) {
        viewModelScope.launch {
            repository.removeSearchHistory(query)
            _state.update { it.copy(searchHistory = it.searchHistory.filterNot { item -> item == query }) }
        }
    }

    fun clearHistory() {
        viewModelScope.launch {
            repository.clearSearchHistory()
            _state.update { it.copy(searchHistory = emptyList()) }
        }
    }

    fun selectListChannel(channel: FeedChannel) {
        if (channel == _state.value.channel) return
        _state.update { it.copy(channel = channel) }
        if (_state.value.query.trim().isEmpty()) reload(clearItems = true)
    }

    fun selectCategory(slug: String?) {
        val next = if (_state.value.selectedCategory == slug) null else slug
        if (next == _state.value.selectedCategory) return
        _state.update { it.copy(selectedCategory = next) }
        reload(clearItems = true)
    }

    fun applyFilters(filters: DiscoverFilters) {
        if (filters == _state.value.filters) return
        _state.update { it.copy(filters = filters) }
        reload(clearItems = true)
    }

    fun clearFilters() {
        applyFilters(DiscoverFilters())
    }

    fun clearAllConditions() {
        _state.update { it.copy(selectedCategory = null, filters = DiscoverFilters()) }
        reload(clearItems = true)
    }

    fun retry() {
        reload(clearItems = true)
    }

    private fun reload(clearItems: Boolean) {
        loadJob?.cancel()
        loadMoreJob?.cancel()
        requestSeq++
        if (clearItems) {
            cursor = null
            _state.update {
                it.copy(
                    items = emptyList(),
                    loading = true,
                    loadingMore = false,
                    hasMore = false,
                    error = "",
                    errorOffline = false,
                    loadMoreFailed = false,
                    loadMoreError = "",
                    hasSearched = false,
                    searchResultFor = "",
                )
            }
        } else {
            _state.update { it.copy(loading = true, error = "", errorOffline = false, loadMoreFailed = false) }
        }
        loadJob = viewModelScope.launch { doLoadFirst() }
    }

    private suspend fun doLoadFirst() {
        val seq = ++requestSeq
        val snapshot = _state.value
        val q = snapshot.query.trim()
        val filters = snapshot.filters
        val category = snapshot.selectedCategory
        val isSearch = q.isNotEmpty()
        val result = if (isSearch) {
            repository.search(
                query = q,
                category = category,
                language = filters.language,
                minStars = filters.minStars,
                createdDays = filters.createdDays,
                sort = filters.sort,
                cursor = null,
                limit = PAGE_SIZE,
            )
        } else {
            repository.discover(
                channel = snapshot.channel,
                category = category,
                language = filters.language,
                minStars = filters.minStars,
                createdDays = filters.createdDays,
                sort = filters.sort.takeIf { it != "relevance" },
                cursor = null,
                limit = PAGE_SIZE,
            )
        }
        if (seq != requestSeq) return
        when (result) {
            is ApiResult.Success -> {
                cursor = result.value.cursor
                _state.update {
                    it.copy(
                        items = result.value.items,
                        loading = false,
                        loadingMore = false,
                        hasMore = result.value.hasMore,
                        error = "",
                        errorOffline = false,
                        loadMoreFailed = false,
                        loadMoreError = "",
                        searchMode = result.value.mode,
                        hasSearched = isSearch,
                        searchResultFor = if (isSearch) q else "",
                    )
                }
            }
            is ApiResult.Failure -> {
                cursor = null
                _state.update {
                    it.copy(
                        items = emptyList(),
                        loading = false,
                        loadingMore = false,
                        hasMore = false,
                        error = result.message,
                        errorOffline = result is ApiResult.NetworkError,
                        hasSearched = isSearch,
                        searchResultFor = if (isSearch) q else "",
                    )
                }
            }
        }
    }

    fun loadMore() {
        val snapshot = _state.value
        if (snapshot.loading || snapshot.loadingMore || !snapshot.hasMore) return
        val nextCursor = cursor ?: return
        if (loadMoreJob?.isActive == true) return
        loadMoreJob = viewModelScope.launch {
            _state.update { it.copy(loadingMore = true, loadMoreFailed = false, loadMoreError = "") }
            val q = snapshot.query.trim()
            val filters = snapshot.filters
            val isSearch = q.isNotEmpty()
            val result = if (isSearch) {
                repository.search(
                    query = q,
                    category = snapshot.selectedCategory,
                    language = filters.language,
                    minStars = filters.minStars,
                    createdDays = filters.createdDays,
                    sort = filters.sort,
                    cursor = nextCursor,
                    limit = PAGE_SIZE,
                )
            } else {
                repository.discover(
                    channel = snapshot.channel,
                    category = snapshot.selectedCategory,
                    language = filters.language,
                    minStars = filters.minStars,
                    createdDays = filters.createdDays,
                    sort = filters.sort.takeIf { it != "relevance" },
                    cursor = nextCursor,
                    limit = PAGE_SIZE,
                )
            }
            when (result) {
                is ApiResult.Success -> {
                    if (snapshot.query != _state.value.query) return@launch
                    cursor = result.value.cursor
                    val existing = _state.value.items.mapTo(HashSet()) { it.repoId }
                    val appended = result.value.items.filterNot { it.repoId in existing }
                    _state.update {
                        it.copy(
                            items = it.items + appended,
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
        private const val PAGE_SIZE = 20
    }
}
