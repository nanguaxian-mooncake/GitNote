package com.gitnote.app.feature.onboarding

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.gitnote.app.core.model.CategoryDto
import com.gitnote.app.core.network.ApiResult
import com.gitnote.app.data.GitNoteRepository
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class OnboardingUiState(
    val step: Int = 0,
    val analyticsChoice: Boolean = true,
    val categories: List<CategoryDto> = emptyList(),
    val loadingCategories: Boolean = true,
    val categoriesError: String = "",
    val selectedTopics: Set<String> = emptySet(),
    val finishing: Boolean = false,
)

class OnboardingViewModel(
    private val repository: GitNoteRepository,
) : ViewModel() {

    private val _state = MutableStateFlow(OnboardingUiState())
    val state = _state.asStateFlow()

    private var finishRequested = false

    init {
        loadCategories()
    }

    fun loadCategories() {
        _state.update { it.copy(loadingCategories = true, categoriesError = "") }
        viewModelScope.launch {
            when (val result = repository.categories()) {
                is ApiResult.Success -> _state.update {
                    it.copy(categories = result.value, loadingCategories = false, categoriesError = "")
                }
                is ApiResult.Failure -> _state.update {
                    it.copy(loadingCategories = false, categoriesError = result.message)
                }
            }
        }
    }

    fun choosePrivacy(analytics: Boolean) {
        _state.update { it.copy(analyticsChoice = analytics, step = 1) }
        viewModelScope.launch { repository.setAnalyticsEnabled(analytics) }
    }

    fun backToPrivacy() {
        _state.update { it.copy(step = 0) }
    }

    fun toggleTopic(slug: String) {
        if (_state.value.finishing) return
        _state.update { state ->
            val next = if (slug in state.selectedTopics) state.selectedTopics - slug else state.selectedTopics + slug
            state.copy(selectedTopics = next)
        }
    }

    fun finish(skipTopics: Boolean) {
        if (finishRequested) return
        finishRequested = true
        val snapshot = _state.value
        val topics = if (skipTopics) emptyList() else {
            val valid = snapshot.categories.map { it.slug }.toSet()
            snapshot.selectedTopics.filter { it in valid }
        }
        _state.update { it.copy(finishing = true) }
        viewModelScope.launch {
            repository.completeOnboarding(
                topics = topics,
                analytics = snapshot.analyticsChoice,
                personalized = true,
            )
        }
    }
}
