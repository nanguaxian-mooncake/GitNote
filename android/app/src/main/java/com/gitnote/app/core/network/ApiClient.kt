package com.gitnote.app.core.network

import com.gitnote.app.BuildConfig
import com.gitnote.app.core.datastore.SettingsStore
import com.gitnote.app.core.datastore.TokenStore
import com.gitnote.app.core.model.ApiErrorBody
import com.gitnote.app.core.model.AppUpdateDto
import com.gitnote.app.core.model.AuthData
import com.gitnote.app.core.model.AuthRequest
import com.gitnote.app.core.model.BookmarkPut
import com.gitnote.app.core.model.BookmarkRemoveResult
import com.gitnote.app.core.model.BookmarkResult
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.core.model.CategoriesData
import com.gitnote.app.core.model.CategoryDto
import com.gitnote.app.core.model.CollectionCreate
import com.gitnote.app.core.model.CollectionDto
import com.gitnote.app.core.model.CollectionPatch
import com.gitnote.app.core.model.CollectionsData
import com.gitnote.app.core.model.DeletedData
import com.gitnote.app.core.model.DisplayNamePatch
import com.gitnote.app.core.model.FeedChannel
import com.gitnote.app.core.model.FeedPageData
import com.gitnote.app.core.model.FeaturedCollectionSummaryDto
import com.gitnote.app.core.model.FeaturedCollectionsData
import com.gitnote.app.core.model.FeaturedFeedData
import com.gitnote.app.core.model.FeaturedFeedPage
import com.gitnote.app.core.model.FeaturedMetaDto
import com.gitnote.app.core.model.FollowResult
import com.gitnote.app.core.model.HomeFeedData
import com.gitnote.app.core.model.HomeFeedPage
import com.gitnote.app.core.model.ImpressionsRequest
import com.gitnote.app.core.model.ImpressionsResult
import com.gitnote.app.core.model.InteractionEventDto
import com.gitnote.app.core.model.InteractionsRequest
import com.gitnote.app.core.model.InteractionsResult
import com.gitnote.app.core.model.LikeResult
import com.gitnote.app.core.model.MeDto
import com.gitnote.app.core.model.MetaDto
import com.gitnote.app.core.model.PreferencesDto
import com.gitnote.app.core.model.PreferencesPatch
import com.gitnote.app.core.model.ReadmeDto
import com.gitnote.app.core.model.ReleasesData
import com.gitnote.app.core.model.ReleaseDto
import com.gitnote.app.core.model.RepoDetailDto
import com.gitnote.app.core.model.SearchPageData
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.KSerializer
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.net.SocketTimeoutException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

sealed interface ApiResult<out T> {
    data class Success<T>(val value: T) : ApiResult<T>

    sealed interface Failure : ApiResult<Nothing> {
        val message: String
    }

    data class HttpError(
        val status: Int,
        val code: String,
        override val message: String,
        val retryAfterSeconds: Long? = null,
    ) : Failure

    data class NetworkError(
        override val message: String,
        val isTimeout: Boolean = false,
    ) : Failure

    data class ParseError(override val message: String) : Failure
}

data class Paged<T>(
    val items: List<T>,
    val cursor: String?,
    val hasMore: Boolean,
    val mode: String = "",
    val fromCache: Boolean = false,
)

internal data class Envelope<T>(val data: T, val meta: MetaDto)

private data class RawResponse(
    val status: Int,
    val body: String,
    val retryAfterSeconds: Long?,
)

class ApiClient(
    private val settingsStore: SettingsStore,
    private val tokenStore: TokenStore,
    private val appVersion: String,
    private val deviceModel: String,
    private val client: OkHttpClient = defaultHttpClient(),
) {
    private val json = Json {
        ignoreUnknownKeys = true
        explicitNulls = false
        encodeDefaults = true
    }
    private val authMutex = Mutex()

    @Volatile
    private var baseUrl: String = BuildConfig.API_BASE_URL.trim().trimEnd('/')

    fun updateBaseUrl(url: String) {
        if (!BuildConfig.ALLOW_API_BASE_OVERRIDE) {
            baseUrl = BuildConfig.API_BASE_URL.trim().trimEnd('/')
            return
        }
        val cleaned = url.trim().trimEnd('/')
        if (cleaned.isNotEmpty()) baseUrl = cleaned
    }

    fun currentBaseUrl(): String = baseUrl

    fun resolveUrl(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        return when {
            raw.startsWith("http://", ignoreCase = true) || raw.startsWith("https://", ignoreCase = true) -> raw
            raw.startsWith("/") -> baseUrl + raw
            else -> "$baseUrl/$raw"
        }
    }

    fun resolveImageUrl(raw: String?): String? {
        val resolved = resolveUrl(raw) ?: return null
        return ImageProxyPolicy.proxyUrl(baseUrl, resolved)
    }

    // ---- auth ----

    suspend fun ensureToken(forceRefresh: Boolean = false): ApiResult<String> {
        return authMutex.withLock {
            val existing = tokenStore.getToken()
            if (!forceRefresh && existing != null) {
                ApiResult.Success(existing)
            } else {
                registerAnonymousLocked()
            }
        }
    }

    private suspend fun refreshToken(staleToken: String): ApiResult<String> {
        return authMutex.withLock {
            val existing = tokenStore.getToken()
            if (existing != null && existing != staleToken) {
                ApiResult.Success(existing)
            } else {
                registerAnonymousLocked()
            }
        }
    }

    private suspend fun registerAnonymousLocked(): ApiResult<String> {
        val deviceId = settingsStore.ensureDeviceId()
        val requestBody = json.encodeToString(AuthRequest(deviceId, appVersion, deviceModel.take(64)))
        val rawResult = executeRaw("POST", "/v1/auth/anonymous", emptyMap(), requestBody, token = null)
        val raw = when (rawResult) {
            is ApiResult.Failure -> return rawResult
            is ApiResult.Success -> rawResult.value
        }
        if (raw.status !in 200..299) return errorFrom(raw)
        return try {
            val envelope = decodeEnvelope(AuthData.serializer(), raw.body)
            tokenStore.saveToken(envelope.data.token)
            ApiResult.Success(envelope.data.token)
        } catch (_: Exception) {
            ApiResult.ParseError("登录数据解析失败")
        }
    }

    fun clearToken() {
        tokenStore.clear()
    }

    // ---- public discovery ----

    suspend fun categories(): ApiResult<List<CategoryDto>> {
        return when (val result = request(CategoriesData.serializer(), "GET", "/v1/categories", authenticated = false)) {
            is ApiResult.Failure -> result
            is ApiResult.Success -> ApiResult.Success(result.value.items)
        }
    }

    // ---- feed ----

    suspend fun feed(
        channel: FeedChannel,
        category: String? = null,
        cursor: String? = null,
        limit: Int = 20,
    ): ApiResult<Paged<CardDto>> {
        return requestFeedPaged(
            "/v1/feed",
            query = mapOf(
                "channel" to channel.apiValue,
                "category" to category,
                "cursor" to cursor,
                "limit" to limit.toString(),
            ),
        )
    }

    suspend fun homeFeed(
        category: String? = null,
        language: String? = null,
        cursor: String? = null,
        limit: Int = 12,
    ): ApiResult<HomeFeedPage> {
        return when (
            val result = requestEnvelope(
                HomeFeedData.serializer(),
                "GET",
                "/v1/feed/home",
                query = mapOf(
                    "category" to category,
                    "language" to language,
                    "cursor" to cursor,
                    "limit" to limit.toString(),
                ),
            )
        ) {
            is ApiResult.Failure -> result
            is ApiResult.Success -> {
                val data = result.value.data
                ApiResult.Success(
                    HomeFeedPage(
                        modules = data.modules,
                        collections = data.collections,
                        items = data.items,
                        cursor = data.cursor ?: result.value.meta.cursor,
                        hasMore = data.hasMore || (result.value.meta.hasMore ?: false),
                        personalization = data.personalization,
                        generatedAt = data.generatedAt,
                    ),
                )
            }
        }
    }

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
        return requestSearchPaged(
            "/v1/discover",
            query = mapOf(
                "channel" to channel.apiValue,
                "category" to category,
                "language" to language,
                "min_stars" to minStars?.toString(),
                "created_days" to createdDays?.toString(),
                "sort" to sort,
                "cursor" to cursor,
                "limit" to limit.toString(),
            ),
            authenticated = false,
        )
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
        return requestSearchPaged(
            "/v1/search",
            query = mapOf(
                "q" to query,
                "category" to category,
                "language" to language,
                "min_stars" to minStars?.toString(),
                "created_days" to createdDays?.toString(),
                "sort" to sort,
                "cursor" to cursor,
                "limit" to limit.toString(),
            ),
            authenticated = false,
        )
    }

    // ---- featured channel (HelloGitHub) ----

    suspend fun featuredMeta(): ApiResult<FeaturedMetaDto> {
        return request(FeaturedMetaDto.serializer(), "GET", "/v1/featured/meta", authenticated = false)
    }

    suspend fun featuredCollections(source: String, limit: Int = 200): ApiResult<List<FeaturedCollectionSummaryDto>> {
        return when (
            val result = request(
                FeaturedCollectionsData.serializer(),
                "GET",
                "/v1/featured/collections",
                query = mapOf("source" to source, "limit" to limit.toString()),
                authenticated = false,
            )
        ) {
            is ApiResult.Failure -> result
            is ApiResult.Success -> ApiResult.Success(result.value.items)
        }
    }

    suspend fun featuredFeed(
        source: String,
        collection: String? = null,
        cursor: String? = null,
        limit: Int = 6,
    ): ApiResult<FeaturedFeedPage> {
        return when (
            val result = requestEnvelope(
                FeaturedFeedData.serializer(),
                "GET",
                "/v1/featured/feed",
                query = mapOf(
                    "source" to source,
                    "collection" to collection,
                    "cursor" to cursor,
                    "limit" to limit.toString(),
                ),
                authenticated = false,
            )
        ) {
            is ApiResult.Failure -> result
            is ApiResult.Success -> ApiResult.Success(
                FeaturedFeedPage(
                    collections = result.value.data.collections,
                    attribution = result.value.data.attribution,
                    cursor = result.value.meta.cursor,
                    hasMore = result.value.meta.hasMore ?: false,
                ),
            )
        }
    }

    // ---- detail ----

    suspend fun detail(owner: String, name: String): ApiResult<RepoDetailDto> {
        return request(RepoDetailDto.serializer(), "GET", "/v1/repos/$owner/$name", authenticated = true)
    }

    suspend fun readme(
        owner: String,
        name: String,
        lang: String? = "zh",
    ): ApiResult<ReadmeDto> {
        return request(
            ReadmeDto.serializer(),
            "GET",
            "/v1/repos/$owner/$name/readme",
            query = mapOf("lang" to lang),
            authenticated = false,
            optionalAuth = true,
        )
    }

    suspend fun releases(owner: String, name: String): ApiResult<List<ReleaseDto>> {
        return when (val result = request(ReleasesData.serializer(), "GET", "/v1/repos/$owner/$name/releases", authenticated = false)) {
            is ApiResult.Failure -> result
            is ApiResult.Success -> ApiResult.Success(result.value.items)
        }
    }

    // ---- me & preferences ----

    suspend fun me(): ApiResult<MeDto> = request(MeDto.serializer(), "GET", "/v1/me")

    suspend fun patchDisplayName(name: String): ApiResult<MeDto> {
        val body = json.encodeToString(DisplayNamePatch(name))
        return request(MeDto.serializer(), "PATCH", "/v1/me", body = body)
    }

    suspend fun deleteAccount(): ApiResult<DeletedData> = request(DeletedData.serializer(), "DELETE", "/v1/me")

    suspend fun preferences(): ApiResult<PreferencesDto> = request(PreferencesDto.serializer(), "GET", "/v1/me/preferences")

    suspend fun putPreferences(patch: PreferencesPatch): ApiResult<PreferencesDto> {
        val body = json.encodeToString(
            PreferencesPatch.serializer(),
            patch,
        )
        return request(PreferencesDto.serializer(), "PUT", "/v1/me/preferences", body = body)
    }

    // ---- bookmarks ----

    suspend fun collections(): ApiResult<List<CollectionDto>> {
        return when (val result = request(CollectionsData.serializer(), "GET", "/v1/bookmark-collections")) {
            is ApiResult.Failure -> result
            is ApiResult.Success -> ApiResult.Success(result.value.items)
        }
    }

    suspend fun createCollection(name: String): ApiResult<CollectionDto> {
        val body = json.encodeToString(CollectionCreate(name))
        return request(CollectionDto.serializer(), "POST", "/v1/bookmark-collections", body = body)
    }

    suspend fun renameCollection(id: String, name: String): ApiResult<CollectionDto> {
        val body = json.encodeToString(CollectionPatch.serializer(), CollectionPatch(name = name))
        return request(CollectionDto.serializer(), "PATCH", "/v1/bookmark-collections/$id", body = body)
    }

    suspend fun deleteCollection(id: String): ApiResult<DeletedData> {
        return request(DeletedData.serializer(), "DELETE", "/v1/bookmark-collections/$id")
    }

    suspend fun bookmarks(
        collectionId: String? = null,
        sort: String? = null,
        cursor: String? = null,
        limit: Int = 20,
    ): ApiResult<Paged<CardDto>> {
        return requestFeedPaged(
            "/v1/bookmarks",
            query = mapOf(
                "collection_id" to collectionId,
                "sort" to sort,
                "cursor" to cursor,
                "limit" to limit.toString(),
            ),
        )
    }

    suspend fun putBookmark(repoId: String, collectionIds: List<String>): ApiResult<BookmarkResult> {
        val body = json.encodeToString(BookmarkPut(collectionIds))
        return request(BookmarkResult.serializer(), "PUT", "/v1/bookmarks/$repoId", body = body)
    }

    suspend fun deleteBookmark(repoId: String, collectionId: String? = null): ApiResult<BookmarkRemoveResult> {
        val query = if (collectionId != null) mapOf("collection_id" to collectionId) else emptyMap()
        return request(BookmarkRemoveResult.serializer(), "DELETE", "/v1/bookmarks/$repoId", query = query)
    }

    // ---- likes / follows ----

    suspend fun setLike(repoId: String, liked: Boolean): ApiResult<LikeResult> {
        return request(LikeResult.serializer(), if (liked) "PUT" else "DELETE", "/v1/repos/$repoId/like")
    }

    suspend fun setFollow(repoId: String, followed: Boolean): ApiResult<FollowResult> {
        return request(FollowResult.serializer(), if (followed) "PUT" else "DELETE", "/v1/repos/$repoId/follow")
    }

    suspend fun follows(): ApiResult<List<CardDto>> {
        return when (val result = request(FeedPageData.serializer(), "GET", "/v1/follows")) {
            is ApiResult.Failure -> result
            is ApiResult.Success -> ApiResult.Success(result.value.items)
        }
    }

    // ---- app update ----

    suspend fun latestAppUpdate(): ApiResult<AppUpdateDto> {
        return request(AppUpdateDto.serializer(), "GET", "/v1/app/version", authenticated = false)
    }

    // ---- feedback ----

    suspend fun postInteractions(events: List<InteractionEventDto>): ApiResult<InteractionsResult> {
        val body = json.encodeToString(InteractionsRequest(events))
        return request(InteractionsResult.serializer(), "POST", "/v1/interactions", body = body)
    }

    suspend fun postImpressions(request: ImpressionsRequest): ApiResult<ImpressionsResult> {
        val body = json.encodeToString(ImpressionsRequest.serializer(), request)
        return request(ImpressionsResult.serializer(), "POST", "/v1/feed/impressions", body = body)
    }

    // ---- core request pipeline ----

    private suspend fun <T> request(
        serializer: KSerializer<T>,
        method: String,
        path: String,
        query: Map<String, String?> = emptyMap(),
        body: String? = null,
        authenticated: Boolean = true,
        optionalAuth: Boolean = false,
    ): ApiResult<T> {
        val rawResult = when {
            optionalAuth -> performOptionalAuth(method, path, query, body)
            authenticated -> performAuthenticated(method, path, query, body)
            else -> executeRaw(method, path, query, body, token = null)
        }
        val raw = when (rawResult) {
            is ApiResult.Failure -> return rawResult
            is ApiResult.Success -> rawResult.value
        }
        if (raw.status !in 200..299) return errorFrom(raw)
        return try {
            ApiResult.Success(decodeEnvelope(serializer, raw.body).data)
        } catch (_: Exception) {
            ApiResult.ParseError("服务返回数据解析失败")
        }
    }

    private suspend fun <T> requestEnvelope(
        serializer: KSerializer<T>,
        method: String,
        path: String,
        query: Map<String, String?> = emptyMap(),
        authenticated: Boolean = true,
    ): ApiResult<Envelope<T>> {
        val rawResult = if (authenticated) performAuthenticated(method, path, query, null) else executeRaw(method, path, query, null, token = null)
        val raw = when (rawResult) {
            is ApiResult.Failure -> return rawResult
            is ApiResult.Success -> rawResult.value
        }
        if (raw.status !in 200..299) return errorFrom(raw)
        return try {
            ApiResult.Success(decodeEnvelope(serializer, raw.body))
        } catch (_: Exception) {
            ApiResult.ParseError("服务返回数据解析失败")
        }
    }

    private suspend fun requestFeedPaged(
        path: String,
        query: Map<String, String?>,
        authenticated: Boolean = true,
    ): ApiResult<Paged<CardDto>> {
        return when (val result = requestEnvelope(FeedPageData.serializer(), "GET", path, query, authenticated)) {
            is ApiResult.Failure -> result
            is ApiResult.Success -> ApiResult.Success(
                Paged(
                    items = result.value.data.items,
                    cursor = result.value.meta.cursor,
                    hasMore = result.value.meta.hasMore ?: false,
                ),
            )
        }
    }

    private suspend fun requestSearchPaged(
        path: String,
        query: Map<String, String?>,
        authenticated: Boolean = true,
    ): ApiResult<Paged<CardDto>> {
        return when (val result = requestEnvelope(SearchPageData.serializer(), "GET", path, query, authenticated)) {
            is ApiResult.Failure -> result
            is ApiResult.Success -> ApiResult.Success(
                Paged(
                    items = result.value.data.items,
                    cursor = result.value.meta.cursor,
                    hasMore = result.value.meta.hasMore ?: false,
                    mode = result.value.data.mode,
                ),
            )
        }
    }

    private suspend fun performOptionalAuth(
        method: String,
        path: String,
        query: Map<String, String?>,
        body: String?,
    ): ApiResult<RawResponse> {
        val token = tokenStore.getToken()
        if (token.isNullOrBlank()) return executeRaw(method, path, query, body, token = null)
        val first = executeRaw(method, path, query, body, token)
        if (first is ApiResult.Success && first.value.status == 401) {
            return executeRaw(method, path, query, body, token = null)
        }
        return first
    }

    private suspend fun performAuthenticated(
        method: String,
        path: String,
        query: Map<String, String?>,
        body: String?,
    ): ApiResult<RawResponse> {
        val token = when (val tokenResult = ensureToken(false)) {
            is ApiResult.Failure -> return tokenResult
            is ApiResult.Success -> tokenResult.value
        }
        val first = executeRaw(method, path, query, body, token)
        if (first is ApiResult.Success && first.value.status == 401) {
            val refreshed = when (val refreshResult = refreshToken(token)) {
                is ApiResult.Failure -> return refreshResult
                is ApiResult.Success -> refreshResult.value
            }
            return executeRaw(method, path, query, body, refreshed)
        }
        return first
    }

    private suspend fun executeRaw(
        method: String,
        path: String,
        query: Map<String, String?>,
        body: String?,
        token: String?,
    ): ApiResult<RawResponse> {
        val urlBuilder = (baseUrl + path).toHttpUrlOrNull()?.newBuilder()
            ?: return ApiResult.NetworkError("服务地址无效，请检查 API 地址设置")
        query.forEach { (key, value) ->
            if (!value.isNullOrEmpty()) urlBuilder.addQueryParameter(key, value)
        }
        val requestBuilder = Request.Builder()
            .url(urlBuilder.build())
            .header("Accept", "application/json")
            .header("User-Agent", "GitNote-Android/$appVersion")
        if (!token.isNullOrBlank()) requestBuilder.header("Authorization", "Bearer $token")
        when (method) {
            "GET" -> requestBuilder.get()
            "DELETE" -> requestBuilder.delete()
            else -> {
                val requestBody = (body ?: "{}").toRequestBody(JSON_MEDIA_TYPE)
                requestBuilder.method(method, requestBody)
            }
        }
        val request = requestBuilder.build()
        return try {
            val raw = client.awaitCall(request)
            ApiResult.Success(raw)
        } catch (error: SocketTimeoutException) {
            ApiResult.NetworkError("请求超时，请稍后重试", isTimeout = true)
        } catch (error: IOException) {
            ApiResult.NetworkError("网络不可用，请检查网络后重试")
        } catch (error: Exception) {
            ApiResult.NetworkError("请求失败：${error.message ?: "未知错误"}")
        }
    }

    private fun <T> decodeEnvelope(serializer: KSerializer<T>, rawBody: String): Envelope<T> {
        val root = json.parseToJsonElement(rawBody).jsonObject
        val data = root["data"] ?: throw IllegalArgumentException("missing data")
        val meta = root["meta"]?.let { decodeMeta(it) } ?: MetaDto()
        return Envelope(json.decodeFromJsonElement(serializer, data), meta)
    }

    private fun decodeMeta(element: kotlinx.serialization.json.JsonElement): MetaDto {
        return runCatching { json.decodeFromJsonElement(MetaDto.serializer(), element) }.getOrDefault(MetaDto())
    }

    private fun errorFrom(raw: RawResponse): ApiResult.Failure {
        val parsed = runCatching { json.decodeFromString(ApiErrorBody.serializer(), raw.body).error }.getOrNull()
        val retryAfter = parsed?.retryAfter ?: raw.retryAfterSeconds
        val code = parsed?.code ?: "HTTP_${raw.status}"
        val message = when {
            raw.status == 429 -> retryAfter?.let { "请求过于频繁，请 ${it} 秒后再试" } ?: (parsed?.message ?: "请求过于频繁，请稍后重试")
            raw.status == 401 -> "登录状态已失效，请重试"
            raw.status >= 500 -> parsed?.message ?: "服务暂时不可用，请稍后重试"
            else -> parsed?.message ?: when (raw.status) {
                403 -> "没有权限执行该操作"
                404 -> "内容不存在或已下架"
                else -> "请求失败（${raw.status}）"
            }
        }
        return ApiResult.HttpError(status = raw.status, code = code, message = message, retryAfterSeconds = retryAfter)
    }

    private suspend fun OkHttpClient.awaitCall(request: Request): RawResponse =
        suspendCancellableCoroutine { continuation ->
            val call = newCall(request)
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(
                object : Callback {
                    override fun onFailure(call: Call, e: IOException) {
                        if (continuation.isActive) continuation.resumeWithException(e)
                    }

                    override fun onResponse(call: Call, response: Response) {
                        try {
                            response.use { res ->
                                val text = res.body?.string().orEmpty()
                                val raw = RawResponse(
                                    status = res.code,
                                    body = text,
                                    retryAfterSeconds = res.header("Retry-After")?.trim()?.toLongOrNull(),
                                )
                                if (continuation.isActive) continuation.resume(raw)
                            }
                        } catch (error: Exception) {
                            if (continuation.isActive) continuation.resumeWithException(error)
                        }
                    }
                },
            )
        }

    companion object {
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

        fun defaultHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .callTimeout(30, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build()
    }
}

