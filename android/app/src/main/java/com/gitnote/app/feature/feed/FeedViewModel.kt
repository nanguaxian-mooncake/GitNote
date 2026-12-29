package com.gitnote.app.feature.feed

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.gitnote.app.core.datastore.SettingsStore
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.core.model.FeedChannel
import com.gitnote.app.core.model.HomeCollectionDto
import com.gitnote.app.core.model.HomeFeedPage
import com.gitnote.app.core.model.HomeModuleDto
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
    val modules: List<HomeModuleDto> = emptyList(),
    val collections: List<HomeCollectionDto> = emptyList(),
    val personalization: String = "",
    val homeMode: Boolean = true,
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
    private var currentHome: Boolean = true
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
                modules = emptyList(),
                collections = emptyList(),
                personalization = "",
                homeMode = channel == FeedChannel.RECOMMEND,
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
        currentHome = channel == FeedChannel.RECOMMEND

        if (currentHome) {
            doReloadHome(seq, isRefresh)
            return
        }

        currentSignature = repository.feedSignature(channel, null)
        _state.update { it.copy(interestTopic = null) }
        val hidden = repository.hiddenRepoIds()
        val cached = repository.cachedFeed(currentSignature).filterNot { it.repoId in hidden }
        if (cached.isNotEmpty() && (!isRefresh || _state.value.items.isEmpty())) {
            _state.update {
                it.copy(
                    items = cached,
                    modules = emptyList(),
                    collections = emptyList(),
                    homeMode = false,
                    loadingInitial = false,
                    fromCache = true,
                    error = "",
                    errorOffline = false,
                    loadMoreFailed = false,
                    loadMoreError = "",
                )
            }
        } else if (!isRefresh && cached.isEmpty()) {
            _state.update { it.copy(loadingInitial = true, error = "", errorOffline = false, fromCache = false, homeMode = false) }
        }
        if (seq != requestSeq) return

        when (val result = repository.fetchFeed(channel, null, null, PAGE_SIZE)) {
            is ApiResult.Success -> {
                val page = result.value
                val items = page.items.filterNot { it.repoId in hidden }
                if (items.isNotEmpty()) {
                    repository.cacheFeedPage(currentSignature, items, replace = true)
                }
                cursor = page.cursor
                _state.update {
                    it.copy(
                        items = items,
                        modules = emptyList(),
                        collections = emptyList(),
                        personalization = "",
                        homeMode = false,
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
            is ApiResult.Failure -> {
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
                            error = result.message,
                            errorOffline = result is ApiResult.NetworkError,
                        )
                    }
                }
            }
        }
    }

    private suspend fun doReloadHome(seq: Int, isRefresh: Boolean) {
        currentSignature = repository.homeCacheKey()
        _state.update { it.copy(interestTopic = null, homeMode = true) }
        val hidden = repository.hiddenRepoIds()
        val cached = repository.cachedHomeFeed()
        val cachedModules = cached?.modules?.map { module -> module.copy(items = module.items.filterNot { it.repoId in hidden }) }?.filter { it.items.isNotEmpty() }.orEmpty()
        val cachedCollections = cached?.collections?.map { collection -> collection.copy(items = collection.items.filterNot { it.repoId in hidden }) }?.filter { it.items.isNotEmpty() }.orEmpty()
        val cachedItems = cached?.items?.filterNot { it.repoId in hidden }.orEmpty()
        val hasCached = cached != null && (cachedModules.isNotEmpty() || cachedCollections.isNotEmpty() || cachedItems.isNotEmpty())
        if (hasCached && (!isRefresh || (_state.value.modules.isEmpty() && _state.value.collections.isEmpty() && _state.value.items.isEmpty()))) {
            _state.update {
                it.copy(
                    modules = cachedModules,
                    collections = cachedCollections,
                    items = cachedItems,
                    personalization = cached!!.personalization,
                    homeMode = true,
                    loadingInitial = false,
                    fromCache = true,
                    error = "",
                    errorOffline = false,
                    loadMoreFailed = false,
                    loadMoreError = "",
                )
            }
        } else if (!isRefresh && !hasCached) {
            _state.update { it.copy(loadingInitial = true, error = "", errorOffline = false, fromCache = false) }
        }
        if (seq != requestSeq) return

        when (val result = repository.fetchHomeFeed(category = null, language = null, cursor = null, limit = HOME_PAGE_SIZE)) {
            is ApiResult.Success -> {
                val page = result.value
                val modules = page.modules.map { module -> module.copy(items = module.items.filterNot { it.repoId in hidden }) }.filter { it.items.isNotEmpty() }
                val collections = page.collections.map { collection -> collection.copy(items = collection.items.filterNot { it.repoId in hidden }) }.filter { it.items.isNotEmpty() }
                val items = page.items.filterNot { it.repoId in hidden }
                val cachePage = HomeFeedPage(
                    modules = modules,
                    collections = collections,
                    items = items,
                    cursor = page.cursor,
                    hasMore = page.hasMore,
                    personalization = page.personalization,
                    generatedAt = page.generatedAt,
                )
                if (modules.isNotEmpty() || collections.isNotEmpty() || items.isNotEmpty()) {
                    repository.cacheHomeFeed(cachePage)
                }
                cursor = page.cursor
                _state.update {
                    it.copy(
                        modules = modules,
                        collections = collections,
                        items = items,
                        personalization = page.personalization,
                        homeMode = true,
                        loadingInitial = false,
                        refreshing = false,
                        loadingMore = false,
                        hasMore = page.hasMore && page.cursor != null,
                        loadMoreFailed = false,
                        loadMoreError = "",
                        error = "",
                        errorOffline = false,
                        fromCache = false,
                    )
                }
                reportedImpressions.clear()
            }
            is ApiResult.Failure -> {
                val hasContent = _state.value.modules.isNotEmpty() || _state.value.collections.isNotEmpty() || _state.value.items.isNotEmpty()
                if (hasContent) {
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
                            error = result.message,
                            errorOffline = result is ApiResult.NetworkError,
                        )
                    }
                }
            }
        }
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
        if (currentHome) {
            val nextCursor = cursor
            if (nextCursor == null) {
                _state.update { it.copy(hasMore = false, loadMoreFailed = false, loadingMore = false) }
                return
            }
            _state.update { it.copy(loadingMore = true, loadMoreFailed = false, loadMoreError = "") }
            val hidden = repository.hiddenRepoIds()
            when (val result = repository.fetchHomeFeed(cursor = nextCursor, limit = PAGE_SIZE)) {
                is ApiResult.Success -> {
                    val page = result.value
                    val existingIds = HashSet<String>()
                    _state.value.modules.forEach { module -> module.items.forEach { existingIds.add(it.repoId) } }
                    _state.value.collections.forEach { collection -> collection.items.forEach { existingIds.add(it.repoId) } }
                    _state.value.items.forEach { existingIds.add(it.repoId) }
                    val appended = page.items.filterNot { it.repoId in hidden || it.repoId in existingIds }
                    cursor = page.cursor
                    _state.update {
                        it.copy(
                            items = it.items + appended,
                            loadingMore = false,
                            hasMore = page.hasMore && page.cursor != null,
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
            return
        }
        if (cursor == null) {
            _state.update { it.copy(hasMore = false, loadMoreFailed = false, loadingMore = false) }
            return
        }
        _state.update { it.copy(loadingMore = true, loadMoreFailed = false, loadMoreError = "") }
        val hidden = repository.hiddenRepoIds()
        when (val result = repository.fetchFeed(channel, null, cursor, PAGE_SIZE)) {
            is ApiResult.Success -> {
                val page = result.value
                val fresh = page.items.filterNot { it.repoId in hidden }
                val existingIds = _state.value.items.mapTo(HashSet()) { it.repoId }
                val appended = fresh.filterNot { it.repoId in existingIds }
                if (fresh.isNotEmpty()) {
                    repository.cacheFeedPage(currentSignature, fresh, replace = false)
                }
                cursor = page.cursor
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

    fun hideCard(card: CardDto) {
        repository.hideRepo(card.repoId, "feed")
        _state.update { state ->
            state.copy(
                items = state.items.filterNot { it.repoId == card.repoId },
                modules = state.modules.map { module -> module.copy(items = module.items.filterNot { it.repoId == card.repoId }) }.filter { it.items.isNotEmpty() },
                collections = state.collections.map { collection -> collection.copy(items = collection.items.filterNot { it.repoId == card.repoId }) }.filter { it.items.isNotEmpty() },
            )
        }
    }

    fun reportVisible(entries: List<Pair<Int, CardDto>>) {
        entries.forEach { (position, card) ->
            if (card.repoId.isNotEmpty() && reportedImpressions.add(card.repoId)) {
                repository.recordImpression(card.repoId, position, card.rankReason)
            }
        }
    }

    fun reportVisibleKeys(entries: List<Pair<Int, String>>) {
        val cards = HashMap<String, CardDto>()
        val state = _state.value
        state.modules.forEach { module -> module.items.forEach { cards["card_${it.repoId}"] = it } }
        state.collections.forEach { collection -> collection.items.forEach { cards["card_${it.repoId}"] = it } }
        state.items.forEach { cards["card_${it.repoId}"] = it }
        entries.forEach { (position, key) ->
            val card = cards[key] ?: return@forEach
            if (reportedImpressions.add(card.repoId)) {
                repository.recordImpression(card.repoId, position, card.rankReason)
            }
        }
    }

    fun syncWithSettings() {
        viewModelScope.launch {
            val topics = settingsStore.settings().onboardingTopics
            val channel = _state.value.channel
            if (topics != currentTopics || (channel == FeedChannel.RECOMMEND && !currentHome)) {
                launchReload(isRefresh = false)
            }
        }
    }

    fun cacheItemsSnapshot(): List<CardDto> = _state.value.items

    companion object {
        private const val PAGE_SIZE = 20
        private const val HOME_PAGE_SIZE = 12
    }
}
