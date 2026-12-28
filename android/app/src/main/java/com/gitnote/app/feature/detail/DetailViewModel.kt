package com.gitnote.app.feature.detail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.core.model.CollectionDto
import com.gitnote.app.core.model.ReadmeDto
import com.gitnote.app.core.model.RepoDetailDto
import com.gitnote.app.core.network.ApiResult
import com.gitnote.app.data.GitNoteRepository
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class DetailUiState(
    val loading: Boolean = true,
    val error: String = "",
    val errorOffline: Boolean = false,
    val detail: RepoDetailDto? = null,
    val cachedCard: CardDto? = null,
    val fromCache: Boolean = false,
    val liked: Boolean = false,
    val likePending: Boolean = false,
    val bookmarked: Boolean = false,
    val followed: Boolean = false,
    val followPending: Boolean = false,
    val bookmarkCollectionIds: Set<String> = emptySet(),
    val collections: List<CollectionDto> = emptyList(),
    val collectionsLoading: Boolean = false,
    val readme: ReadmeDto? = null,
    val readmeRequestedLang: String = "zh",
    val readmeLoadedLang: String? = null,
    val readmeLoading: Boolean = false,
    val readmeError: String = "",
)

class DetailViewModel(
    private val repoId: String,
    private val owner: String,
    private val name: String,
    private val repository: GitNoteRepository,
) : ViewModel() {

    private val _state = MutableStateFlow(DetailUiState(cachedCard = repository.cachedCard(repoId)))
    val state = _state.asStateFlow()

    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val messages = _messages.asSharedFlow()

    private var visitRecorded = false

    init {
        val cached = repository.cachedDetail(owner, name)
        if (cached != null) {
            applyDetail(cached.first, fromCache = true)
        }
        viewModelScope.launch { fetchRemote() }
    }

    fun retry() {
        _state.update { it.copy(loading = true, error = "", errorOffline = false) }
        viewModelScope.launch { fetchRemote() }
    }

    private suspend fun fetchRemote() {
        when (val result = repository.fetchDetail(owner, name)) {
            is ApiResult.Success -> {
                applyDetail(result.value, fromCache = false)
            }
            is ApiResult.Failure -> {
                val hasDetail = _state.value.detail != null
                if (hasDetail) {
                    _state.update { it.copy(loading = false, fromCache = true) }
                    _messages.tryEmit("网络不可用，已显示缓存内容")
                } else {
                    _state.update {
                        it.copy(
                            loading = false,
                            error = result.message,
                            errorOffline = result is ApiResult.NetworkError,
                        )
                    }
                }
            }
        }
    }

    private fun applyDetail(detail: RepoDetailDto, fromCache: Boolean) {
        _state.update {
            it.copy(
                detail = detail,
                loading = false,
                error = "",
                errorOffline = false,
                fromCache = fromCache,
                liked = detail.viewer.liked,
                bookmarked = detail.viewer.bookmarked,
                followed = detail.viewer.followed,
                bookmarkCollectionIds = detail.viewer.bookmarkCollectionIds.toSet(),
            )
        }
        if (!visitRecorded) {
            visitRecorded = true
            repository.recordVisit(detail)
            repository.recordEvent("open", detail.repoId, "detail")
        }
    }

    fun toggleLike() {
        val current = _state.value
        if (current.likePending) return
        val previous = current.liked
        val target = !previous
        _state.update { it.copy(liked = target, likePending = true) }
        viewModelScope.launch {
            when (val result = repository.setLike(repoId, target, "detail")) {
                is ApiResult.Success -> _state.update { it.copy(liked = result.value, likePending = false) }
                is ApiResult.Failure -> {
                    _state.update { it.copy(liked = previous, likePending = false) }
                    _messages.tryEmit("操作失败：${result.message}")
                }
            }
        }
    }

    fun toggleFollow() {
        val current = _state.value
        if (current.followPending) return
        val previous = current.followed
        val target = !previous
        _state.update { it.copy(followed = target, followPending = true) }
        viewModelScope.launch {
            when (val result = repository.setFollow(repoId, target, "detail")) {
                is ApiResult.Success -> {
                    _state.update { it.copy(followed = result.value, followPending = false) }
                    _messages.tryEmit(if (result.value) "已关注项目，可在动态页查看" else "已取消关注")
                }
                is ApiResult.Failure -> {
                    _state.update { it.copy(followed = previous, followPending = false) }
                    _messages.tryEmit("操作失败：${result.message}")
                }
            }
        }
    }

    fun loadCollections() {
        _state.update { it.copy(collectionsLoading = true) }
        viewModelScope.launch {
            when (val result = repository.fetchCollections()) {
                is ApiResult.Success -> _state.update { it.copy(collections = result.value, collectionsLoading = false) }
                is ApiResult.Failure -> _state.update { it.copy(collectionsLoading = false) }
            }
        }
    }

    suspend fun saveBookmarks(collectionIds: Set<String>): ApiResult<List<String>> {
        val safeIds = _state.value.collections.map { it.id }.filter { it in collectionIds }
        val result = repository.saveBookmarkSelection(repoId, safeIds, "detail")
        if (result is ApiResult.Success) {
            _state.update {
                it.copy(
                    bookmarked = result.value.isNotEmpty(),
                    bookmarkCollectionIds = result.value.toSet(),
                )
            }
        }
        return result
    }

    suspend fun createCollection(name: String): ApiResult<CollectionDto> {
        val result = repository.createCollection(name)
        if (result is ApiResult.Success) {
            val refreshed = repository.fetchCollections()
            if (refreshed is ApiResult.Success) {
                _state.update { it.copy(collections = refreshed.value) }
            } else {
                _state.update { it.copy(collections = it.collections + result.value) }
            }
        }
        return result
    }

    fun loadReadme(lang: String = _state.value.readmeRequestedLang, retry: Boolean = false, force: Boolean = false) {
        val normalized = if (lang == "original") "original" else "zh"
        val current = _state.value
        if (current.readmeLoading) return
        if (!retry && !force && current.readme != null && current.readmeLoadedLang == normalized) return
        _state.update {
            it.copy(
                readmeRequestedLang = normalized,
                readmeLoading = true,
                readmeError = "",
            )
        }
        viewModelScope.launch {
            when (val result = repository.fetchReadme(owner, name, normalized, retry)) {
                is ApiResult.Success -> {
                    val readme = result.value
                    val display = readme.display
                    val actualLang = if (display?.language == "zh" || display?.source == "native_zh" || display?.source == "ai_translation") "zh" else "original"
                    _state.update {
                        it.copy(
                            readme = readme,
                            readmeLoadedLang = actualLang,
                            readmeLoading = false,
                            readmeError = "",
                        )
                    }
                }
                is ApiResult.Failure -> {
                    _state.update {
                        it.copy(
                            readmeLoading = false,
                            readmeError = result.message,
                        )
                    }
                }
            }
        }
    }

    fun selectReadmeLanguage(lang: String) {
        loadReadme(lang = lang, retry = false, force = false)
    }

    fun retryReadme() {
        loadReadme(lang = _state.value.readmeRequestedLang, retry = true, force = true)
    }

    fun recordRead(dwellMs: Long) {
        repository.recordEvent("read", repoId, "detail", dwellMs)
    }

    fun recordShare() {
        repository.recordEvent("share", repoId, "detail")
    }

    fun recordGithubClick() {
        repository.recordEvent("github_click", repoId, "detail")
    }
}
