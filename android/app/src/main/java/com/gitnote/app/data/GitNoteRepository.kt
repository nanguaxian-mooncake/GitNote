package com.gitnote.app.data

import com.gitnote.app.core.database.GitNoteDatabase
import com.gitnote.app.core.model.AppUpdateDto
import com.gitnote.app.core.model.BrowsingHistoryEntry
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.core.model.CategoriesData
import com.gitnote.app.core.model.CategoryDto
import com.gitnote.app.core.model.CollectionDto
import com.gitnote.app.core.model.DeletedData
import com.gitnote.app.core.model.FeedChannel
import com.gitnote.app.core.model.HomeFeedPage
import com.gitnote.app.core.model.MeDto
import com.gitnote.app.core.model.PreferencesDto
import com.gitnote.app.core.model.PreferencesPatch
import com.gitnote.app.core.model.ReadmeDto
import com.gitnote.app.core.model.ReleaseDto
import com.gitnote.app.core.model.RepoDetailDto
import com.gitnote.app.core.model.WeightsDto
import com.gitnote.app.core.ai.AiCacheStore
import com.gitnote.app.core.ai.AiConfigStore
import com.gitnote.app.core.network.ApiClient
import com.gitnote.app.core.network.ApiResult
import com.gitnote.app.core.network.EventRecorder
import com.gitnote.app.core.network.Paged
import com.gitnote.app.core.datastore.SettingsStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

class GitNoteRepository(
    private val settingsStore: SettingsStore,
    private val db: GitNoteDatabase,
    private val api: ApiClient,
    private val events: EventRecorder,
    private val aiCacheStore: AiCacheStore,
    private val aiConfigStore: AiConfigStore,
) {
    private val json = Json {
        ignoreUnknownKeys = true
        explicitNulls = false
        encodeDefaults = true
    }
    private val categoriesMutex = Mutex()

    @Volatile
    private var categoriesCache: List<CategoryDto>? = null

    fun resolveUrl(raw: String?): String? = api.resolveUrl(raw)

    fun resolveImageUrl(raw: String?): String? = api.resolveImageUrl(raw)

    fun updateBaseUrl(url: String) = api.updateBaseUrl(url)

    fun baseUrl(): String = api.currentBaseUrl()

    fun currentSessionId(): String = events.sessionId

    fun recordEvent(type: String, repoId: String, sourcePage: String, dwellMs: Long? = null) {
        events.record(type, repoId, sourcePage, dwellMs)
    }

    fun recordImpression(repoId: String, position: Int, rankReason: List<String>) {
        events.recordImpression(repoId, position, rankReason)
    }

    fun setAnalyticsEnabled(enabled: Boolean) = events.setAnalyticsEnabled(enabled)

    suspend fun flushEvents() = events.flush()

    // ---- app update ----

    suspend fun latestAppUpdate(): ApiResult<AppUpdateDto> = api.latestAppUpdate()

    // ---- session & categories ----

    suspend fun ensureSession(): ApiResult<String> = api.ensureToken(false)

    suspend fun categories(forceRefresh: Boolean = false): ApiResult<List<CategoryDto>> = withContext(Dispatchers.IO) {
        if (!forceRefresh) {
            categoriesCache?.let { return@withContext ApiResult.Success(it) }
        }
        if (categoriesCache == null) {
            db.loadMeta(META_CATEGORIES)?.let { raw ->
                runCatching { json.decodeFromString<CategoriesData>(raw).items }.getOrNull()?.let { categoriesCache = it }
            }
        }
        val result = api.categories()
        if (result is ApiResult.Success) {
            categoriesCache = result.value
            runCatching { db.saveMeta(META_CATEGORIES, json.encodeToString(CategoriesData(result.value))) }
            ApiResult.Success(result.value)
        } else {
            val cached = categoriesCache
            if (cached != null) ApiResult.Success(cached) else result
        }
    }

    // ---- feed ----

    fun feedSignature(channel: FeedChannel, category: String?): String = "feed|${channel.apiValue}|${category.orEmpty()}"

    fun cachedFeed(signature: String): List<CardDto> = db.loadFeed(signature)

    fun cacheFeedPage(signature: String, items: List<CardDto>, replace: Boolean, updatedAt: Long = System.currentTimeMillis()) {
        db.saveFeedPage(signature, items, replace, updatedAt)
    }

    fun cachedFeedUpdatedAt(signature: String): Long? = db.cachedFeedUpdatedAt(signature)

    fun homeCacheKey(): String = "home_feed_v1"

    fun cachedHomeFeed(): HomeFeedPage? {
        val raw = db.loadMeta(homeCacheKey()) ?: return null
        return runCatching { json.decodeFromString<HomeFeedPage>(raw) }.getOrNull()
    }

    fun cacheHomeFeed(page: HomeFeedPage) {
        runCatching { db.saveMeta(homeCacheKey(), json.encodeToString(page)) }
    }

    suspend fun fetchHomeFeed(
        category: String? = null,
        language: String? = null,
        cursor: String? = null,
        limit: Int = 12,
    ): ApiResult<HomeFeedPage> = api.homeFeed(category, language, cursor, limit)

    suspend fun fetchFeed(
        channel: FeedChannel,
        category: String? = null,
        cursor: String? = null,
        limit: Int = 20,
    ): ApiResult<Paged<CardDto>> = api.feed(channel, category, cursor, limit)

    suspend fun discover(
        channel: FeedChannel,
        category: String? = null,
        language: String? = null,
        minStars: Int? = null,
        createdDays: Int? = null,
        sort: String? = null,
        cursor: String? = null,
        limit: Int = 20,
    ): ApiResult<Paged<CardDto>> {
        val result = api.discover(channel, category, language, minStars, createdDays, sort, cursor, limit)
        if (result is ApiResult.Success) cacheCardsOffThread(result.value.items)
        return result
    }

    suspend fun search(
        query: String,
        category: String? = null,
        language: String? = null,
        minStars: Int? = null,
        createdDays: Int? = null,
        sort: String? = null,
        cursor: String? = null,
        limit: Int = 20,
    ): ApiResult<Paged<CardDto>> {
        val result = api.search(query, category, language, minStars, createdDays, sort, cursor, limit)
        if (result is ApiResult.Success) cacheCardsOffThread(result.value.items)
        return result
    }

    suspend fun fetchFollowsCached(): ApiResult<List<CardDto>> {
        val result = api.follows()
        if (result is ApiResult.Success) cacheCardsOffThread(result.value)
        return result
    }

    fun cacheCards(cards: List<CardDto>) {
        if (cards.isNotEmpty()) db.cacheCards(cards)
    }

    private suspend fun cacheCardsOffThread(cards: List<CardDto>) {
        if (cards.isEmpty()) return
        withContext(Dispatchers.IO) { db.cacheCards(cards) }
    }

    fun hiddenRepoIds(): Set<String> = db.hiddenRepoIds()

    fun hideRepo(repoId: String, sourcePage: String) {
        db.hideRepo(repoId)
        events.record("hide", repoId, sourcePage)
    }

    // ---- detail ----

    fun detailKey(owner: String, name: String): String = "$owner/$name".lowercase()

    fun cachedDetail(owner: String, name: String): Pair<RepoDetailDto, Long>? = db.loadDetail(detailKey(owner, name))

    fun cachedCard(repoId: String): CardDto? = db.loadCard(repoId)

    suspend fun featuredMeta(): ApiResult<com.gitnote.app.core.model.FeaturedMetaDto> = api.featuredMeta()

    suspend fun featuredCollections(source: String, limit: Int = 200): ApiResult<List<com.gitnote.app.core.model.FeaturedCollectionSummaryDto>> =
        api.featuredCollections(source, limit)

    suspend fun featuredFeed(
        source: String,
        collection: String? = null,
        cursor: String? = null,
        limit: Int = 6,
    ): ApiResult<com.gitnote.app.core.model.FeaturedFeedPage> = api.featuredFeed(source, collection, cursor, limit)

    suspend fun fetchDetail(owner: String, name: String): ApiResult<RepoDetailDto> {
        val result = api.detail(owner, name)
        if (result is ApiResult.Success) {
            withContext(Dispatchers.IO) {
                db.saveDetail(detailKey(owner, name), result.value, System.currentTimeMillis())
            }
        }
        return result
    }

    suspend fun fetchReadme(
        owner: String,
        name: String,
        lang: String = "zh",
    ): ApiResult<ReadmeDto> = api.readme(owner, name, lang)

    suspend fun fetchReleases(owner: String, name: String): ApiResult<List<ReleaseDto>> = api.releases(owner, name)

    fun recordVisit(detail: RepoDetailDto, visitedAt: Long = System.currentTimeMillis()) {
        db.upsertHistory(
            BrowsingHistoryEntry(
                repoId = detail.repoId,
                fullName = detail.fullName,
                titleZh = detail.content.titleZh,
                taglineZh = detail.content.taglineZh,
                category = detail.content.category,
                stars = detail.stats.stars,
                visitedAt = visitedAt,
            ),
        )
    }

    // ---- collections & bookmarks ----

    fun cachedCollections(): List<CollectionDto> = db.loadCollections()

    suspend fun fetchCollections(): ApiResult<List<CollectionDto>> = withContext(Dispatchers.IO) {
        val cached = db.loadCollections()
        when (val result = api.collections()) {
            is ApiResult.Success -> {
                db.saveCollections(result.value)
                result
            }
            is ApiResult.Failure -> if (cached.isNotEmpty()) ApiResult.Success(cached) else result
        }
    }

    suspend fun createCollection(name: String): ApiResult<CollectionDto> = withContext(Dispatchers.IO) {
        val result = api.createCollection(name)
        if (result is ApiResult.Success) {
            when (val refreshed = api.collections()) {
                is ApiResult.Success -> db.saveCollections(refreshed.value)
                else -> Unit
            }
        }
        result
    }

    suspend fun renameCollection(id: String, name: String): ApiResult<CollectionDto> = withContext(Dispatchers.IO) {
        val result = api.renameCollection(id, name)
        if (result is ApiResult.Success) {
            when (val refreshed = api.collections()) {
                is ApiResult.Success -> db.saveCollections(refreshed.value)
                else -> Unit
            }
        }
        result
    }

    suspend fun deleteCollection(id: String): ApiResult<DeletedData> = withContext(Dispatchers.IO) {
        val result = api.deleteCollection(id)
        if (result is ApiResult.Success) {
            when (val refreshed = api.collections()) {
                is ApiResult.Success -> db.saveCollections(refreshed.value)
                else -> Unit
            }
        }
        result
    }

    fun bookmarkCacheKey(collectionId: String?): String = collectionId ?: "__all__"

    fun cachedBookmarks(collectionId: String?): List<CardDto> = db.loadBookmarks(bookmarkCacheKey(collectionId))

    fun cacheBookmarks(collectionId: String?, items: List<CardDto>, replace: Boolean) {
        db.saveBookmarks(bookmarkCacheKey(collectionId), items, replace)
    }

    suspend fun fetchBookmarks(
        collectionId: String? = null,
        cursor: String? = null,
        limit: Int = 20,
    ): ApiResult<Paged<CardDto>> = withContext(Dispatchers.IO) {
        when (val result = api.bookmarks(collectionId = collectionId, cursor = cursor, limit = limit)) {
            is ApiResult.Success -> {
                db.saveBookmarks(bookmarkCacheKey(collectionId), result.value.items, replace = cursor == null)
                result
            }
            is ApiResult.Failure -> {
                if (cursor == null) {
                    val cached = db.loadBookmarks(bookmarkCacheKey(collectionId))
                    if (cached.isNotEmpty()) {
                        ApiResult.Success(Paged(items = cached, cursor = null, hasMore = false, fromCache = true))
                    } else {
                        result
                    }
                } else {
                    result
                }
            }
        }
    }

    suspend fun saveBookmarkSelection(repoId: String, collectionIds: List<String>, sourcePage: String): ApiResult<List<String>> {
        val result: ApiResult<BookmarkSaved> = if (collectionIds.isEmpty()) {
            when (val removed = api.deleteBookmark(repoId, null)) {
                is ApiResult.Success -> ApiResult.Success(BookmarkSaved(emptyList()))
                is ApiResult.Failure -> removed
            }
        } else {
            when (val saved = api.putBookmark(repoId, collectionIds)) {
                is ApiResult.Success -> ApiResult.Success(BookmarkSaved(saved.value.collectionIds))
                is ApiResult.Failure -> saved
            }
        }
        if (result is ApiResult.Success) {
            if (result.value.collectionIds.isEmpty()) {
                withContext(Dispatchers.IO) { db.removeCardFromBookmarkCaches(repoId) }
            }
            events.record(if (result.value.collectionIds.isEmpty()) "unbookmark" else "bookmark", repoId, sourcePage)
        }
        return when (result) {
            is ApiResult.Success -> ApiResult.Success(result.value.collectionIds)
            is ApiResult.Failure -> result
        }
    }

    private data class BookmarkSaved(val collectionIds: List<String>)

    // ---- likes / follows ----

    suspend fun setLike(repoId: String, liked: Boolean, sourcePage: String): ApiResult<Boolean> {
        return when (val result = api.setLike(repoId, liked)) {
            is ApiResult.Success -> {
                events.record(if (liked) "like" else "unlike", repoId, sourcePage)
                ApiResult.Success(result.value.liked)
            }
            is ApiResult.Failure -> result
        }
    }

    suspend fun setFollow(repoId: String, followed: Boolean, sourcePage: String): ApiResult<Boolean> {
        return when (val result = api.setFollow(repoId, followed)) {
            is ApiResult.Success -> {
                events.record(if (followed) "follow" else "unfollow", repoId, sourcePage)
                ApiResult.Success(result.value.followed)
            }
            is ApiResult.Failure -> result
        }
    }

    suspend fun fetchFollows(): ApiResult<List<CardDto>> = api.follows()

    data class FollowsResult(val items: List<CardDto>, val fromCache: Boolean)

    suspend fun fetchFollowsWithCache(): ApiResult<FollowsResult> = withContext(Dispatchers.IO) {
        when (val result = api.follows()) {
            is ApiResult.Success -> {
                db.cacheCards(result.value)
                db.saveMeta(META_FOLLOWS, result.value.joinToString("\n") { it.repoId })
                ApiResult.Success(FollowsResult(result.value, fromCache = false))
            }
            is ApiResult.Failure -> {
                val ids = db.loadMeta(META_FOLLOWS)?.split('\n')?.filter { it.isNotBlank() }.orEmpty()
                val cards = db.loadCards(ids)
                val ordered = ids.mapNotNull { cards[it] }
                if (ordered.isNotEmpty()) {
                    ApiResult.Success(FollowsResult(ordered, fromCache = true))
                } else {
                    result
                }
            }
        }
    }

    // ---- profile & preferences ----

    suspend fun fetchMe(): ApiResult<MeDto> = api.me()

    suspend fun updateDisplayName(name: String): ApiResult<MeDto> = api.patchDisplayName(name)

    private suspend fun syncPreferences(patch: PreferencesPatch): ApiResult<PreferencesDto> {
        val token = when (val auth = api.ensureToken(false)) {
            is ApiResult.Failure -> return auth
            is ApiResult.Success -> auth.value
        }
        if (token.isBlank()) return ApiResult.NetworkError("登录状态不可用")
        return api.putPreferences(patch)
    }

    suspend fun updateTheme(theme: String): ApiResult<PreferencesDto> {
        settingsStore.setTheme(theme)
        return syncPreferences(PreferencesPatch(theme = theme))
    }

    suspend fun updateGlassEnabled(enabled: Boolean): ApiResult<PreferencesDto> {
        settingsStore.setGlassEnabled(enabled)
        return syncPreferences(PreferencesPatch(glassEnabled = enabled))
    }

    suspend fun updateGraphicsMid(enabled: Boolean) {
        settingsStore.setGraphicsMid(enabled)
    }

    suspend fun updatePrivacy(analytics: Boolean, personalized: Boolean): ApiResult<PreferencesDto> {
        settingsStore.setPrivacy(analytics, personalized)
        events.setAnalyticsEnabled(analytics)
        return syncPreferences(PreferencesPatch(analyticsEnabled = analytics, personalized = personalized))
    }

    suspend fun updateWeights(weights: WeightsDto): ApiResult<PreferencesDto> {
        settingsStore.setWeights(weights)
        return syncPreferences(PreferencesPatch(weights = weights))
    }

    suspend fun updateOnboardingTopics(topics: List<String>): ApiResult<PreferencesDto> {
        settingsStore.setOnboardingTopics(topics)
        return syncPreferences(PreferencesPatch(onboardingTopics = topics))
    }

    suspend fun savePreferences(weights: WeightsDto, topics: List<String>): ApiResult<PreferencesDto> {
        settingsStore.setWeights(weights)
        settingsStore.setOnboardingTopics(topics)
        return syncPreferences(PreferencesPatch(weights = weights, onboardingTopics = topics))
    }

    suspend fun resetOnboarding() {
        settingsStore.setOnboardingCompleted(false)
    }

    suspend fun completeOnboarding(topics: List<String>, analytics: Boolean, personalized: Boolean): ApiResult<PreferencesDto>? {
        settingsStore.completeOnboarding(topics, analytics, personalized)
        events.setAnalyticsEnabled(analytics)
        return runCatching { syncPreferences(PreferencesPatch(onboardingTopics = topics, analyticsEnabled = analytics, personalized = personalized)) }.getOrNull()
    }

    suspend fun setApiBaseUrlOverride(url: String) {
        if (!com.gitnote.app.BuildConfig.ALLOW_API_BASE_OVERRIDE) return
        settingsStore.setApiBaseUrlOverride(url)
        if (url.isNotBlank()) api.updateBaseUrl(url)
        else api.updateBaseUrl(com.gitnote.app.BuildConfig.API_BASE_URL)
    }

    suspend fun clearLocalCache() = withContext(Dispatchers.IO) {
        db.clearCachedContent()
        aiCacheStore.clear()
        categoriesCache = null
    }

    suspend fun deleteAccountAndLocalData(): ApiResult<DeletedData> {
        val result = api.deleteAccount()
        if (result is ApiResult.Success) {
            events.setAnalyticsEnabled(false)
            api.clearToken()
            withContext(Dispatchers.IO) {
                db.clearAllData()
                settingsStore.clearAllPersonalData()
                aiCacheStore.clear()
                aiConfigStore.clearAll()
                categoriesCache = null
            }
        }
        return result
    }

    // ---- history & search history ----

    suspend fun history(): List<BrowsingHistoryEntry> = withContext(Dispatchers.IO) { db.listHistory() }

    suspend fun deleteHistory(repoId: String) = withContext(Dispatchers.IO) { db.deleteHistory(repoId) }

    suspend fun clearHistory() = withContext(Dispatchers.IO) { db.clearHistory() }

    suspend fun searchHistory(): List<String> = withContext(Dispatchers.IO) { db.listSearchHistory() }

    suspend fun addSearchHistory(query: String) = withContext(Dispatchers.IO) {
        db.addSearchHistory(query, System.currentTimeMillis())
    }

    suspend fun removeSearchHistory(query: String) = withContext(Dispatchers.IO) { db.removeSearchHistory(query) }

    suspend fun clearSearchHistory() = withContext(Dispatchers.IO) { db.clearSearchHistory() }

    suspend fun cacheSizeBytes(): Long = withContext(Dispatchers.IO) { db.approximateCacheBytes() }

    companion object {
        private const val META_CATEGORIES = "categories_v1"
        private const val META_FOLLOWS = "follows_ids_v1"
    }
}
