package com.gitnote.app.feature.feed

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.gitnote.app.core.datastore.SettingsStore
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.core.model.FeedChannel
import com.gitnote.app.core.network.ApiResult
import com.gitnote.app.data.GitNoteRepository
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class FeedUiState(
    val channel: FeedChannel = FeedChannel.RECOMMEND,
    val items: List<CardDto> = emptyList(),
    val loadingInitial: Boolean = true,
    val refreshing: Boolean = false,
    val loadingMore: Boolean = false,
    val hasMore: Boolean = true,
    val loadMoreFailed: Boolean = false,
    val loadMoreError: String = "",
    val error: String = "",
    val errorOffline: Boolean = false,
    val fromCache: Boolean = false,
    val interestTopic: String? = null,
)

class FeedViewModel(
    private val repository: GitNoteRepository,
    private val settingsStore: SettingsStore,
) : ViewModel() {

    private val _state = MutableStateFlow(FeedUiState())
    val state = _state.asStateFlow()

    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val messages = _messages.asSharedFlow()

    private var cursor: String? = null
    private var exploreCursor: String? = null
    private var topicCursor: String? = null
    private var exploreHasMore: Boolean = false
    private var topicHasMore: Boolean = false
    private var currentBlended: Boolean = false
    private var currentSignature: String = ""
    private var currentTopics: List<String> = emptyList()
    private var requestSeq: Int = 0
    private var loadJob: Job? = null
    private var loadMoreJob: Job? = null
    private val reportedImpressions = HashSet<String>()

    init {
        launchReload(isRefresh = false)
    }

    fun selectChannel(channel: FeedChannel) {
        if (channel == _state.value.channel) return
        loadMoreJob?.cancel()
        _state.update {
            it.copy(
                channel = channel,
                items = emptyList(),
                loadingInitial = true,
                refreshing = false,
                loadingMore = false,
                hasMore = true,
                loadMoreFailed = false,
                loadMoreError = "",
                error = "",
                fromCache = false,
            )
        }
        launchReload(isRefresh = false)
    }

    fun retry() {
        _state.update { it.copy(error = "", errorOffline = false, loadingInitial = true) }
        launchReload(isRefresh = false)
    }

    private fun launchReload(isRefresh: Boolean) {
        loadJob?.cancel()
        loadJob = viewModelScope.launch { doReload(isRefresh) }
    }

    suspend fun refreshNow() {
        if (_state.value.loadingInitial) return
        loadJob?.cancel()
        val job = viewModelScope.launch { doReload(isRefresh = true) }
        job.join()
    }

    private suspend fun doReload(isRefresh: Boolean) {
        val seq = ++requestSeq
        if (isRefresh) _state.update { it.copy(refreshing = true) }
        val settings = settingsStore.settings()
        val topics = settings.onboardingTopics
        val channel = _state.value.channel
        currentTopics = topics
        currentBlended = channel == FeedChannel.RECOMMEND && topics.isNotEmpty()
        currentSignature = if (currentBlended) {
            "forYou|${topics.joinToString(",")}"
        } else {
            repository.feedSignature(channel, null)
        }
        _state.update { it.copy(interestTopic = if (currentBlended) topics.firstOrNull() else null) }

        val hidden = repository.hiddenRepoIds()
        val cached = repository.cachedFeed(currentSignature).filterNot { it.repoId in hidden }
        if (cached.isNotEmpty() && (!isRefresh || _state.value.items.isEmpty())) {
            _state.update {
                it.copy(
                    items = cached,
                    loadingInitial = false,
                    fromCache = true,
                    error = "",
                    errorOffline = false,
                    loadMoreFailed = false,
                    loadMoreError = "",
                )
            }
        } else if (!isRefresh && cached.isEmpty()) {
            _state.update { it.copy(loadingInitial = true, error = "", errorOffline = false, fromCache = false) }
        }
        if (seq != requestSeq) return

        val pageResult = fetchFirstPage(channel, topics, currentBlended, hidden)
        if (seq != requestSeq) return

        when (pageResult) {
            is FirstPageResult.Success -> {
                val page = pageResult.page
                if (page.items.isNotEmpty()) {
                    repository.cacheFeedPage(currentSignature, page.items, replace = true)
                }
                cursor = page.cursor
                exploreCursor = page.exploreCursor
                topicCursor = page.topicCursor
                exploreHasMore = page.exploreHasMore
                topicHasMore = page.topicHasMore
                _state.update {
                    it.copy(
                        items = page.items,
                        loadingInitial = false,
                        refreshing = false,
                        loadingMore = false,
                        hasMore = page.hasMore,
                        loadMoreFailed = false,
                        loadMoreError = "",
                        error = "",
                        errorOffline = false,
                        fromCache = page.fromCache,
                    )
                }
                reportedImpressions.clear()
            }
            is FirstPageResult.Failure -> {
                val hasItems = _state.value.items.isNotEmpty()
                if (hasItems) {
                    _state.update {
                        it.copy(
                            loadingInitial = false,
                            refreshing = false,
                            fromCache = true,
                            loadMoreFailed = false,
                        )
                    }
                    _messages.tryEmit("网络不可用，已显示缓存内容")
                } else {
                    _state.update {
                        it.copy(
                            loadingInitial = false,
                            refreshing = false,
                            error = pageResult.message,
                            errorOffline = pageResult.offline,
                        )
                    }
                }
            }
        }
    }

    private suspend fun fetchFirstPage(
        channel: FeedChannel,
        topics: List<String>,
        blended: Boolean,
        hidden: Set<String>,
    ): FirstPageResult {
        if (!blended) {
            return when (val result = repository.fetchFeed(channel, null, null, PAGE_SIZE)) {
                is ApiResult.Success -> {
                    val items = result.value.items.filterNot { it.repoId in hidden }
                    FirstPageResult.Success(
                        FirstPage(
                            items = items,
                            cursor = result.value.cursor,
                            hasMore = result.value.hasMore,
                        ),
                    )
                }
                is ApiResult.Failure -> FirstPageResult.Failure(result.message, result is ApiResult.NetworkError)
            }
        }
        val topic = topics.first()
        val categoryResult = repository.fetchFeed(FeedChannel.RECOMMEND, topic, null, 12)
        val exploreResult = repository.fetchFeed(FeedChannel.RECOMMEND, null, null, 12)
        return when {
            categoryResult is ApiResult.Success && exploreResult is ApiResult.Success -> {
                val merged = mergeInterleaved(categoryResult.value.items, exploreResult.value.items, hidden)
                FirstPageResult.Success(
                    FirstPage(
                        items = merged,
                        cursor = null,
                        hasMore = exploreResult.value.hasMore || categoryResult.value.hasMore,
                        exploreCursor = exploreResult.value.cursor,
                        exploreHasMore = exploreResult.value.hasMore,
                        topicCursor = categoryResult.value.cursor,
                        topicHasMore = categoryResult.value.hasMore,
                    ),
                )
            }
            exploreResult is ApiResult.Success -> {
                val items = exploreResult.value.items.filterNot { it.repoId in hidden }
                FirstPageResult.Success(
                    FirstPage(
                        items = items,
                        cursor = null,
                        hasMore = exploreResult.value.hasMore,
                        exploreCursor = exploreResult.value.cursor,
                        exploreHasMore = exploreResult.value.hasMore,
                    ),
                )
            }
            categoryResult is ApiResult.Success -> {
                val items = categoryResult.value.items.filterNot { it.repoId in hidden }
                FirstPageResult.Success(
                    FirstPage(
                        items = items,
                        cursor = null,
                        hasMore = categoryResult.value.hasMore,
                        topicCursor = categoryResult.value.cursor,
                        topicHasMore = categoryResult.value.hasMore,
                    ),
                )
            }
            else -> {
                val failure = (exploreResult as? ApiResult.Failure) ?: (categoryResult as? ApiResult.Failure)
                if (failure != null) {
                    FirstPageResult.Failure(failure.message, failure is ApiResult.NetworkError)
                } else {
                    FirstPageResult.Failure("加载失败，请稍后重试", false)
                }
            }
        }
    }

    private fun mergeInterleaved(first: List<CardDto>, second: List<CardDto>, hidden: Set<String>): List<CardDto> {
        val seen = HashSet<String>()
        val out = ArrayList<CardDto>(minOf(first.size + second.size, 24))
        var i = 0
        var j = 0
        while (i < first.size || j < second.size) {
            var added = false
            while (i < first.size) {
                val item = first[i++]
                if (seen.add(item.repoId)) {
                    if (item.repoId !in hidden) {
                        out.add(item)
                        added = true
                    }
                    break
                }
            }
            while (j < second.size) {
                val item = second[j++]
                if (seen.add(item.repoId)) {
                    if (item.repoId !in hidden) {
                        out.add(item)
                        added = true
                    }
                    break
                }
            }
            if (!added && i >= first.size && j >= second.size) break
        }
        return out
    }

    fun loadMore() {
        val snapshot = _state.value
        if (snapshot.loadingInitial || snapshot.refreshing || snapshot.loadingMore || !snapshot.hasMore) return
        if (loadMoreJob?.isActive == true) return
        loadMoreJob = viewModelScope.launch { doLoadMore() }
    }

    private suspend fun doLoadMore() {
        val snapshot = _state.value
        val channel = snapshot.channel
        val blended = currentBlended
        val nextCursor = if (blended) {
            exploreCursor ?: topicCursor
        } else {
            cursor
        }
        if (nextCursor == null) {
            _state.update { it.copy(hasMore = false, loadMoreFailed = false, loadingMore = false) }
            return
        }
        _state.update { it.copy(loadingMore = true, loadMoreFailed = false, loadMoreError = "") }
        val hidden = repository.hiddenRepoIds()
        val result = if (blended && exploreCursor != null) {
            repository.fetchFeed(FeedChannel.RECOMMEND, null, exploreCursor, PAGE_SIZE)
        } else if (blended) {
            repository.fetchFeed(FeedChannel.RECOMMEND, currentTopics.firstOrNull(), topicCursor, PAGE_SIZE)
        } else {
            repository.fetchFeed(channel, null, cursor, PAGE_SIZE)
        }
        when (result) {
            is ApiResult.Success -> {
                val page = result.value
                val fresh = page.items.filterNot { it.repoId in hidden }
                val existingIds = _state.value.items.mapTo(HashSet()) { it.repoId }
                val appended = fresh.filterNot { it.repoId in existingIds }
                if (fresh.isNotEmpty()) {
                    repository.cacheFeedPage(currentSignature, fresh, replace = false)
                }
                if (blended && exploreCursor != null) {
                    exploreCursor = page.cursor
                    exploreHasMore = page.hasMore
                } else if (blended) {
                    topicCursor = page.cursor
                    topicHasMore = page.hasMore
                } else {
                    cursor = page.cursor
                }
                val more = if (blended) {
                    (exploreCursor != null && exploreHasMore) || (topicCursor != null && topicHasMore)
                } else {
                    page.hasMore
                }
                _state.update {
                    it.copy(
                        items = it.items + appended,
                        loadingMore = false,
                        hasMore = more,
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

    fun hideCard(card: CardDto) {
        repository.hideRepo(card.repoId, "feed")
        _state.update { state -> state.copy(items = state.items.filterNot { it.repoId == card.repoId }) }
    }

    fun reportVisible(entries: List<Pair<Int, CardDto>>) {
        entries.forEach { (position, card) ->
            if (card.repoId.isNotEmpty() && reportedImpressions.add(card.repoId)) {
                repository.recordImpression(card.repoId, position, card.rankReason)
            }
        }
    }

    fun reportVisibleKeys(entries: List<Pair<Int, String>>) {
        val items = _state.value.items
        entries.forEach { (position, repoId) ->
            val card = items.getOrNull(position) ?: return@forEach
            if (card.repoId == repoId && reportedImpressions.add(card.repoId)) {
                repository.recordImpression(card.repoId, position, card.rankReason)
            }
        }
    }

    fun syncWithSettings() {
        viewModelScope.launch {
            val topics = settingsStore.settings().onboardingTopics
            val channel = _state.value.channel
            val shouldBlend = channel == FeedChannel.RECOMMEND && topics.isNotEmpty()
            if (topics != currentTopics || shouldBlend != currentBlended) {
                launchReload(isRefresh = false)
            }
        }
    }

    fun cacheItemsSnapshot(): List<CardDto> = _state.value.items

    private sealed interface FirstPageResult {
        data class Success(val page: FirstPage) : FirstPageResult
        data class Failure(val message: String, val offline: Boolean) : FirstPageResult
    }

    private data class FirstPage(
        val items: List<CardDto>,
        val cursor: String?,
        val hasMore: Boolean,
        val exploreCursor: String? = null,
        val exploreHasMore: Boolean = false,
        val topicCursor: String? = null,
        val topicHasMore: Boolean = false,
        val fromCache: Boolean = false,
    )

    companion object {
        private const val PAGE_SIZE = 20
    }
}
