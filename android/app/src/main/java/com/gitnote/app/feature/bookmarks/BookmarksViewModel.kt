package com.gitnote.app.feature.bookmarks

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.core.model.CollectionDto
import com.gitnote.app.core.model.DeletedData
import com.gitnote.app.core.network.ApiResult
import com.gitnote.app.data.GitNoteRepository
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class BookmarksUiState(
    val collections: List<CollectionDto> = emptyList(),
    val selectedCollectionId: String? = null,
    val items: List<CardDto> = emptyList(),
    val loading: Boolean = true,
    val refreshing: Boolean = false,
    val loadingMore: Boolean = false,
    val hasMore: Boolean = false,
    val fromCache: Boolean = false,
    val error: String = "",
    val errorOffline: Boolean = false,
    val loadMoreFailed: Boolean = false,
    val loadMoreError: String = "",
    val hasLoadedOnce: Boolean = false,
)

class BookmarksViewModel(
    private val repository: GitNoteRepository,
) : ViewModel() {

    private val _state = MutableStateFlow(BookmarksUiState())
    val state = _state.asStateFlow()

    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val messages = _messages.asSharedFlow()

    private var cursor: String? = null
    private var requestSeq: Int = 0
    private var loadJob: Job? = null
    private var loadMoreJob: Job? = null

    fun refresh() {
        loadJob?.cancel()
        loadMoreJob?.cancel()
        val seq = ++requestSeq
        val selected = _state.value.selectedCollectionId
        val cachedCollections = repository.cachedCollections()
        val cachedItems = repository.cachedBookmarks(selected)
        if (cachedCollections.isNotEmpty() || cachedItems.isNotEmpty()) {
            cursor = null
            _state.update {
                it.copy(
                    collections = if (cachedCollections.isNotEmpty()) cachedCollections else it.collections,
                    items = if (cachedItems.isNotEmpty()) cachedItems else it.items,
                    loading = false,
                    fromCache = cachedItems.isNotEmpty(),
                    error = "",
                    errorOffline = false,
                    loadMoreFailed = false,
                    loadMoreError = "",
                )
            }
        }
        _state.update {
            it.copy(
                loading = it.items.isEmpty(),
                refreshing = true,
                error = "",
                errorOffline = false,
                loadMoreFailed = false,
                loadMoreError = "",
            )
        }
        loadJob = viewModelScope.launch { doRefresh(seq) }
    }

    suspend fun refreshNow() {
        loadJob?.cancel()
        val seq = ++requestSeq
        _state.update { it.copy(refreshing = true) }
        doRefresh(seq)
    }

    private suspend fun doRefresh(seq: Int) {
        val selectedBefore = _state.value.selectedCollectionId
        val collectionsResult = repository.fetchCollections()
        if (seq != requestSeq) return
        val collections = when (collectionsResult) {
            is ApiResult.Success -> collectionsResult.value
            is ApiResult.Failure -> _state.value.collections
        }
        val validSelected = selectedBefore?.takeIf { id -> collections.any { it.id == id } }
        if (validSelected != selectedBefore) {
            cursor = null
            val cached = repository.cachedBookmarks(validSelected)
            _state.update {
                it.copy(
                    collections = collections,
                    selectedCollectionId = validSelected,
                    items = cached,
                    loading = cached.isEmpty(),
                    fromCache = cached.isNotEmpty(),
                )
            }
        } else {
            _state.update { it.copy(collections = collections) }
        }

        val targetCollection = _state.value.selectedCollectionId
        val bookmarksResult = repository.fetchBookmarks(targetCollection, cursor = null, limit = PAGE_SIZE)
        if (seq != requestSeq) return
        when (bookmarksResult) {
            is ApiResult.Success -> {
                val page = bookmarksResult.value
                cursor = page.cursor
                _state.update {
                    it.copy(
                        items = page.items,
                        loading = false,
                        refreshing = false,
                        hasMore = page.hasMore,
                        fromCache = page.fromCache,
                        error = "",
                        errorOffline = false,
                        loadMoreFailed = false,
                        loadMoreError = "",
                        hasLoadedOnce = true,
                    )
                }
            }
            is ApiResult.Failure -> {
                val hasItems = _state.value.items.isNotEmpty()
                if (hasItems) {
                    _state.update {
                        it.copy(
                            loading = false,
                            refreshing = false,
                            fromCache = true,
                            hasLoadedOnce = true,
                        )
                    }
                    _messages.tryEmit("网络不可用，已显示缓存内容")
                } else {
                    cursor = null
                    _state.update {
                        it.copy(
                            items = emptyList(),
                            loading = false,
                            refreshing = false,
                            hasMore = false,
                            error = bookmarksResult.message,
                            errorOffline = bookmarksResult is ApiResult.NetworkError,
                            hasLoadedOnce = true,
                        )
                    }
                }
            }
        }
    }

    fun selectCollection(collectionId: String?) {
        if (collectionId == _state.value.selectedCollectionId) return
        loadMoreJob?.cancel()
        cursor = null
        val cached = repository.cachedBookmarks(collectionId)
        _state.update {
            it.copy(
                selectedCollectionId = collectionId,
                items = cached,
                loading = cached.isEmpty(),
                refreshing = false,
                hasMore = false,
                fromCache = cached.isNotEmpty(),
                error = "",
                errorOffline = false,
                loadMoreFailed = false,
                loadMoreError = "",
            )
        }
        refresh()
    }

    fun retry() {
        refresh()
    }

    fun loadMore() {
        val snapshot = _state.value
        if (snapshot.loading || snapshot.refreshing || snapshot.loadingMore || !snapshot.hasMore) return
        val nextCursor = cursor ?: return
        if (loadMoreJob?.isActive == true) return
        loadMoreJob = viewModelScope.launch {
            _state.update { it.copy(loadingMore = true, loadMoreFailed = false, loadMoreError = "") }
            val result = repository.fetchBookmarks(snapshot.selectedCollectionId, cursor = nextCursor, limit = PAGE_SIZE)
            if (snapshot.selectedCollectionId != _state.value.selectedCollectionId) {
                _state.update { it.copy(loadingMore = false) }
                return@launch
            }
            when (result) {
                is ApiResult.Success -> {
                    val page = result.value
                    cursor = page.cursor
                    val existing = _state.value.items.mapTo(HashSet()) { it.repoId }
                    val appended = page.items.filterNot { it.repoId in existing }
                    _state.update {
                        it.copy(
                            items = it.items + appended,
                            loadingMore = false,
                            hasMore = page.hasMore,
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

    suspend fun createCollection(name: String): ApiResult<CollectionDto> {
        val result = repository.createCollection(name)
        if (result is ApiResult.Success) syncCollections()
        return result
    }

    suspend fun renameCollection(id: String, name: String): ApiResult<CollectionDto> {
        val result = repository.renameCollection(id, name)
        if (result is ApiResult.Success) syncCollections()
        return result
    }

    suspend fun deleteCollection(id: String): ApiResult<DeletedData> {
        val result = repository.deleteCollection(id)
        if (result is ApiResult.Success) {
            syncCollections()
            val wasSelected = _state.value.selectedCollectionId == id
            if (wasSelected) {
                cursor = null
                _state.update {
                    it.copy(
                        selectedCollectionId = null,
                        items = repository.cachedBookmarks(null),
                        loading = true,
                        error = "",
                        errorOffline = false,
                    )
                }
            }
            refresh()
        }
        return result
    }

    suspend fun removeBookmark(repoId: String): ApiResult<List<String>> {
        val result = repository.saveBookmarkSelection(repoId, emptyList(), "bookmarks")
        if (result is ApiResult.Success) {
            _state.update { state ->
                state.copy(items = state.items.filterNot { it.repoId == repoId })
            }
            syncCollections()
        }
        return result
    }

    private suspend fun syncCollections() {
        val refreshed = repository.fetchCollections()
        if (refreshed is ApiResult.Success) {
            _state.update { it.copy(collections = refreshed.value) }
        }
    }

    companion object {
        private const val PAGE_SIZE = 20
    }
}
