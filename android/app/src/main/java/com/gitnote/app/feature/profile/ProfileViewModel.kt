package com.gitnote.app.feature.profile

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.gitnote.app.core.datastore.AppSettings
import com.gitnote.app.core.datastore.SettingsStore
import com.gitnote.app.core.model.AiKeyStatusDto
import com.gitnote.app.core.model.BrowsingHistoryEntry
import com.gitnote.app.core.model.CategoryDto
import com.gitnote.app.core.model.DeletedData
import com.gitnote.app.core.model.MeDto
import com.gitnote.app.core.model.PreferencesDto
import com.gitnote.app.core.model.WeightsDto
import com.gitnote.app.core.network.ApiResult
import com.gitnote.app.data.GitNoteRepository
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class ProfileUiState(
    val me: MeDto? = null,
    val history: List<BrowsingHistoryEntry> = emptyList(),
    val categories: List<CategoryDto> = emptyList(),
    val loadedOnce: Boolean = false,
    val aiKey: AiKeyStatusDto? = null,
    val aiKeyLoading: Boolean = false,
    val aiKeySaving: Boolean = false,
)

class ProfileViewModel(
    private val repository: GitNoteRepository,
    settingsStore: SettingsStore,
) : ViewModel() {

    private val _state = MutableStateFlow(ProfileUiState())
    val state = _state.asStateFlow()

    val settings = settingsStore.flow.stateIn(viewModelScope, SharingStarted.Eagerly, null)

    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val messages = _messages.asSharedFlow()

    fun refresh() {
        refreshAiKeyStatus()
        viewModelScope.launch {
            val history = repository.history()
            _state.update { it.copy(history = history) }
            when (val categories = repository.categories()) {
                is ApiResult.Success -> _state.update { it.copy(categories = categories.value) }
                is ApiResult.Failure -> Unit
            }
            when (val me = repository.fetchMe()) {
                is ApiResult.Success -> _state.update { it.copy(me = me.value, loadedOnce = true) }
                is ApiResult.Failure -> _state.update { it.copy(loadedOnce = true) }
            }
            val latestHistory = repository.history()
            _state.update { it.copy(history = latestHistory) }
        }
    }

    fun refreshAiKeyStatus() {
        if (_state.value.aiKeyLoading) return
        viewModelScope.launch {
            _state.update { it.copy(aiKeyLoading = true) }
            when (val result = repository.aiKeyStatus()) {
                is ApiResult.Success -> _state.update { it.copy(aiKey = result.value, aiKeyLoading = false) }
                is ApiResult.Failure -> _state.update { it.copy(aiKeyLoading = false) }
            }
        }
    }

    suspend fun saveAiKey(apiKey: String): ApiResult<AiKeyStatusDto> {
        _state.update { it.copy(aiKeySaving = true) }
        val result = repository.saveAiKey(apiKey.trim())
        _state.update {
            when (result) {
                is ApiResult.Success -> it.copy(aiKey = result.value, aiKeySaving = false)
                is ApiResult.Failure -> it.copy(aiKeySaving = false)
            }
        }
        return result
    }

    suspend fun deleteAiKey(): ApiResult<AiKeyStatusDto> {
        _state.update { it.copy(aiKeySaving = true) }
        val result = repository.deleteAiKey()
        _state.update {
            when (result) {
                is ApiResult.Success -> it.copy(aiKey = result.value, aiKeySaving = false)
                is ApiResult.Failure -> it.copy(aiKeySaving = false)
            }
        }
        return result
    }

    fun updateDisplayName(name: String) {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return
        viewModelScope.launch {
            when (val result = repository.updateDisplayName(trimmed)) {
                is ApiResult.Success -> {
                    _state.update { it.copy(me = result.value) }
                    _messages.tryEmit("昵称已更新")
                }
                is ApiResult.Failure -> _messages.tryEmit("保存失败：${result.message}")
            }
        }
    }

    fun setTheme(theme: String) {
        viewModelScope.launch {
            when (repository.updateTheme(theme)) {
                is ApiResult.Failure -> _messages.tryEmit("主题已在本机生效，服务端同步失败")
                is ApiResult.Success -> Unit
            }
        }
    }

    fun setGlassEnabled(enabled: Boolean) {
        viewModelScope.launch {
            when (repository.updateGlassEnabled(enabled)) {
                is ApiResult.Failure -> _messages.tryEmit("玻璃效果已在本机生效，服务端同步失败")
                is ApiResult.Success -> Unit
            }
        }
    }

    fun setGraphicsMid(enabled: Boolean) {
        viewModelScope.launch { repository.updateGraphicsMid(enabled) }
    }

    fun setAnalytics(enabled: Boolean) {
        val current = settings.value ?: return
        viewModelScope.launch {
            repository.updatePrivacy(analytics = enabled, personalized = current.personalizedEnabled)
            if (!enabled) _messages.tryEmit("已关闭匿名统计并清除待上报数据")
        }
    }

    fun setPersonalized(enabled: Boolean) {
        val current = settings.value ?: return
        viewModelScope.launch {
            repository.updatePrivacy(analytics = current.analyticsEnabled, personalized = enabled)
        }
    }

    suspend fun savePreferences(weights: WeightsDto, topics: List<String>): ApiResult<PreferencesDto> {
        val result = repository.savePreferences(weights, topics)
        if (result is ApiResult.Success) {
            when (val me = repository.fetchMe()) {
                is ApiResult.Success -> _state.update { it.copy(me = me.value) }
                is ApiResult.Failure -> Unit
            }
        }
        return result
    }

    suspend fun clearLocalCache() {
        repository.clearLocalCache()
        _messages.tryEmit("已清除本地缓存")
    }

    suspend fun deleteAllPersonalData(): ApiResult<DeletedData> {
        val result = repository.deleteAccountAndLocalData()
        if (result is ApiResult.Success) {
            _state.update { ProfileUiState() }
        }
        return result
    }

    fun deleteHistory(repoId: String) {
        viewModelScope.launch {
            repository.deleteHistory(repoId)
            _state.update { it.copy(history = it.history.filterNot { entry -> entry.repoId == repoId }) }
        }
    }

    fun clearHistory() {
        viewModelScope.launch {
            repository.clearHistory()
            _state.update { it.copy(history = emptyList()) }
        }
    }

    suspend fun setApiBaseUrl(url: String) {
        repository.setApiBaseUrlOverride(url.trim())
    }

    suspend fun resetOnboarding() {
        repository.resetOnboarding()
    }

    fun clearMessagesPlaceholder() = Unit
}
