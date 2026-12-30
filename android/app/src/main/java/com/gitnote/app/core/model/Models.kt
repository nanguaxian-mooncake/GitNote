package com.gitnote.app.core.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement

enum class FeedChannel(val apiValue: String, val label: String) {
    RECOMMEND("recommend", "推荐"),
    HOT("hot", "热门"),
    NEW("new", "新兴"),
}

@Serializable
data class MetaDto(
    val cursor: String? = null,
    @SerialName("has_more") val hasMore: Boolean? = null,
    @SerialName("request_id") val requestId: String? = null,
)

@Serializable
data class ApiErrorDto(
    val code: String = "UNKNOWN",
    val message: String = "请求失败",
    @SerialName("retry_after") val retryAfter: Long? = null,
)

@Serializable
data class ApiErrorBody(
    val error: ApiErrorDto = ApiErrorDto(),
)

@Serializable
data class CategoryDto(
    val slug: String,
    @SerialName("name_zh") val nameZh: String,
    val color: String = "#868E96",
    @SerialName("sort_order") val sortOrder: Int = 0,
    @SerialName("repo_count") val repoCount: Int = 0,
)

@Serializable
data class CategoriesData(val items: List<CategoryDto> = emptyList())

@Serializable
data class AuthRequest(
    @SerialName("device_id") val deviceId: String,
    @SerialName("app_version") val appVersion: String,
    @SerialName("device_model") val deviceModel: String,
)

@Serializable
data class AuthData(
    @SerialName("user_id") val userId: String,
    val token: String,
    @SerialName("expires_at") val expiresAt: String = "",
    @SerialName("is_new") val isNew: Boolean = false,
)

@Serializable
data class CoverDto(
    @SerialName("image_id") val imageId: String? = null,
    val url: String,
    val width: Int? = null,
    val height: Int? = null,
    @SerialName("aspect_ratio") val aspectRatio: Float? = null,
    @SerialName("storage_mode") val storageMode: String? = null,
)

@Serializable
data class CardDto(
    @SerialName("repo_id") val repoId: String,
    @SerialName("full_name") val fullName: String,
    @SerialName("title_zh") val titleZh: String,
    @SerialName("tagline_zh") val taglineZh: String,
    val category: String,
    @SerialName("category_slug") val categorySlug: String,
    val language: String? = null,
    val stars: Long = 0,
    val forks: Long = 0,
    val topics: List<String> = emptyList(),
    val cover: CoverDto? = null,
    @SerialName("images_count") val imagesCount: Int = 0,
    @SerialName("license_spdx") val licenseSpdx: String? = null,
    @SerialName("repo_pushed_at") val repoPushedAt: String? = null,
    @SerialName("rank_reason") val rankReason: List<String> = emptyList(),
)

@Serializable
data class FeedPageData(
    val items: List<CardDto> = emptyList(),
)

@Serializable
data class HomeModuleDto(
    val id: String,
    val title: String = "",
    val subtitle: String = "",
    val layout: String = "grid",
    val items: List<CardDto> = emptyList(),
)

@Serializable
data class HomeCollectionDto(
    val slug: String,
    val title: String = "",
    val description: String = "",
    val layout: String = "horizontal",
    val items: List<CardDto> = emptyList(),
)

@Serializable
data class HomeAlgorithmsDto(
    val personalization: String = "rules_v2",
    val ranking: String = "",
)

@Serializable
data class HomeFeedData(
    val modules: List<HomeModuleDto> = emptyList(),
    val collections: List<HomeCollectionDto> = emptyList(),
    val items: List<CardDto> = emptyList(),
    val cursor: String? = null,
    @SerialName("has_more") val hasMore: Boolean = false,
    val personalization: String = "cold_start",
    @SerialName("generated_at") val generatedAt: String? = null,
    val algorithms: HomeAlgorithmsDto = HomeAlgorithmsDto(),
)

@Serializable
data class HomeFeedPage(
    val modules: List<HomeModuleDto> = emptyList(),
    val collections: List<HomeCollectionDto> = emptyList(),
    val items: List<CardDto> = emptyList(),
    val cursor: String? = null,
    @SerialName("has_more") val hasMore: Boolean = false,
    val personalization: String = "cold_start",
    @SerialName("generated_at") val generatedAt: String? = null,
)

@Serializable
data class SearchPageData(
    val items: List<CardDto> = emptyList(),
    val mode: String = "none",
)

@Serializable
data class OwnerDto(
    val login: String,
    @SerialName("avatar_url") val avatarUrl: String,
)

@Serializable
data class LicenseDto(
    @SerialName("spdx_id") val spdxId: String? = null,
    val name: String? = null,
)

@Serializable
data class StatsDto(
    val stars: Long = 0,
    val forks: Long = 0,
    val watchers: Long = 0,
    val language: String? = null,
    @SerialName("open_issues") val openIssues: Long = 0,
    @SerialName("pushed_at") val pushedAt: String? = null,
    @SerialName("created_at") val createdAt: String? = null,
    @SerialName("contributors_count") val contributorsCount: Long = 0,
)

@Serializable
data class ContentFeatureDto(
    val name: String,
    val detail: String = "",
)

object HighlightListSerializer : KSerializer<List<ContentFeatureDto>> {
    private val delegate = ListSerializer(ContentFeatureDto.serializer())
    override val descriptor: SerialDescriptor = delegate.descriptor

    override fun deserialize(decoder: Decoder): List<ContentFeatureDto> {
        val jsonDecoder = decoder as? JsonDecoder ?: return delegate.deserialize(decoder)
        val element = jsonDecoder.decodeJsonElement()
        if (element !is JsonArray) return emptyList()
        val out = ArrayList<ContentFeatureDto>()
        for (item in element) {
            when (item) {
                is JsonPrimitive -> item.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }?.let {
                    out.add(ContentFeatureDto(name = it, detail = ""))
                }
                is JsonObject -> runCatching { jsonDecoder.json.decodeFromJsonElement(ContentFeatureDto.serializer(), item) }
                    .getOrNull()
                    ?.let { parsed ->
                        val name = parsed.name.trim()
                        val detail = parsed.detail.trim()
                        if (name.isNotEmpty() || detail.isNotEmpty()) {
                            out.add(ContentFeatureDto(name = name.ifEmpty { detail }, detail = if (name.isEmpty()) "" else detail))
                        }
                    }
                is JsonElement -> Unit
            }
        }
        return out
    }

    override fun serialize(encoder: Encoder, value: List<ContentFeatureDto>) {
        delegate.serialize(encoder, value)
    }
}

@Serializable
data class ContentDto(
    @SerialName("content_id") val contentId: String,
    @SerialName("content_version") val contentVersion: Int = 1,
    @SerialName("title_zh") val titleZh: String,
    @SerialName("tagline_zh") val taglineZh: String,
    @SerialName("summary_zh") val summaryZh: String,
    val features: List<ContentFeatureDto> = emptyList(),
    @Serializable(with = HighlightListSerializer::class)
    val highlights: List<ContentFeatureDto> = emptyList(),
    @SerialName("use_cases") val useCases: List<String> = emptyList(),
    val audience: List<String> = emptyList(),
    @SerialName("tech_stack") val techStack: List<String> = emptyList(),
    val category: String,
    @SerialName("category_slug") val categorySlug: String,
    val topics: List<String> = emptyList(),
    @SerialName("reason_zh") val reasonZh: String = "",
    @SerialName("value_evidence") val valueEvidence: List<String> = emptyList(),
    @SerialName("generated_at") val generatedAt: String? = null,
    @SerialName("model_id") val modelId: String? = null,
    @SerialName("prompt_version") val promptVersion: String? = null,
    val confidence: Float = 0f,
)

@Serializable
data class ImageDto(
    @SerialName("image_id") val imageId: String? = null,
    val url: String,
    val width: Int? = null,
    val height: Int? = null,
    @SerialName("aspect_ratio") val aspectRatio: Float? = null,
    val type: String? = null,
    val source: String? = null,
    @SerialName("storage_mode") val storageMode: String? = null,
    val alt: String? = null,
    val attribution: String? = null,
)

@Serializable
data class ReleaseDto(
    val tag: String? = null,
    val name: String? = null,
    @SerialName("published_at") val publishedAt: String? = null,
    @SerialName("html_url") val htmlUrl: String? = null,
    @SerialName("body_excerpt") val bodyExcerpt: String? = null,
    @SerialName("is_prerelease") val isPrerelease: Boolean = false,
    @SerialName("is_latest") val isLatest: Boolean = false,
)

@Serializable
data class LinksDto(
    val github: String? = null,
    val homepage: String? = null,
    val license: String? = null,
)

@Serializable
data class ReadmeMetaDto(
    val sha256: String? = null,
    val path: String? = null,
    val bytes: Int? = null,
    @SerialName("has_excerpt") val hasExcerpt: Boolean = false,
)

@Serializable
data class ViewerDto(
    val liked: Boolean = false,
    val bookmarked: Boolean = false,
    val followed: Boolean = false,
    @SerialName("bookmark_collection_ids") val bookmarkCollectionIds: List<String> = emptyList(),
)

@Serializable
data class RepoDetailDto(
    @SerialName("repo_id") val repoId: String,
    @SerialName("full_name") val fullName: String,
    @SerialName("html_url") val htmlUrl: String,
    @SerialName("default_branch") val defaultBranch: String? = null,
    val owner: OwnerDto,
    val description: String? = null,
    val license: LicenseDto? = null,
    val stats: StatsDto = StatsDto(),
    val lifecycle: String? = null,
    val content: ContentDto,
    val images: List<ImageDto> = emptyList(),
    val releases: List<ReleaseDto> = emptyList(),
    val links: LinksDto = LinksDto(),
    val readme: ReadmeMetaDto? = null,
    val viewer: ViewerDto = ViewerDto(),
    val similar: List<CardDto> = emptyList(),
    @SerialName("featured_sources") val featuredSources: List<FeaturedSourceRefDto> = emptyList(),
)

@Serializable
data class ReadmeLanguageDto(
    val code: String = "",
    val label: String = "",
    val source: String = "",
    val available: Boolean = true,
)

@Serializable
data class ReadmeNativeChineseDto(
    val path: String? = null,
    val sha256: String? = null,
)

@Serializable
data class ReadmeDisplayDto(
    val language: String = "",
    val source: String = "",
    @SerialName("source_label") val sourceLabel: String = "",
    val markdown: String = "",
    val partial: Boolean = false,
    val provider: String? = null,
    @SerialName("model_id") val modelId: String? = null,
    @SerialName("fallback_reason") val fallbackReason: String? = null,
)

@Serializable
data class ReadmeTranslationDto(
    @SerialName("requested_language") val requestedLanguage: String? = null,
    val status: String = "",
    @SerialName("target_language") val targetLanguage: String? = null,
    @SerialName("error_code") val errorCode: String? = null,
    val retryable: Boolean = false,
    val partial: Boolean = false,
    @SerialName("chunks_translated") val chunksTranslated: Int = 0,
    @SerialName("chunks_total") val chunksTotal: Int = 0,
    @SerialName("strategy_version") val strategyVersion: String? = null,
    @SerialName("job_id") val jobId: String? = null,
    @SerialName("translation_state") val translationState: String? = null,
)

@Serializable
data class ReadmeDto(
    @SerialName("repo_id") val repoId: String? = null,
    @SerialName("summary_zh") val summaryZh: String = "",
    val excerpt: String = "",
    val sha256: String? = null,
    val path: String? = null,
    val bytes: Int? = null,
    @SerialName("html_allowed") val htmlAllowed: Boolean = false,
    val markdown: String = "",
    @SerialName("source_language") val sourceLanguage: String = "",
    @SerialName("source_path") val sourcePath: String? = null,
    val branch: String? = null,
    @SerialName("native_chinese") val nativeChinese: ReadmeNativeChineseDto? = null,
    val languages: List<ReadmeLanguageDto> = emptyList(),
    val display: ReadmeDisplayDto? = null,
    val translation: ReadmeTranslationDto? = null,
    val retryable: Boolean = false,
    @SerialName("job_id") val jobId: String? = null,
    @SerialName("translation_state") val translationState: String? = null,
)

@Serializable
data class AppUpdateDto(
    val platform: String = "android",
    @SerialName("application_id") val applicationId: String = "com.gitnote.app",
    @SerialName("latest_version_code") val latestVersionCode: Int = 0,
    @SerialName("latest_version_name") val latestVersionName: String = "",
    @SerialName("min_supported_version_code") val minSupportedVersionCode: Int = 0,
    @SerialName("force_update") val forceUpdate: Boolean = false,
    @SerialName("apk_url") val apkUrl: String = "",
    @SerialName("apk_fallback_url") val apkFallbackUrl: String? = null,
    @SerialName("apk_size") val apkSize: Long = 0,
    val sha256: String = "",
    @SerialName("release_notes") val releaseNotes: String = "",
    @SerialName("published_at") val publishedAt: String? = null,
    @SerialName("release_url") val releaseUrl: String? = null,
)

@Serializable
data class ReleasesData(val items: List<ReleaseDto> = emptyList())

@Serializable
data class MeStatsDto(
    val bookmarks: Int = 0,
    val liked: Int = 0,
    val follows: Int = 0,
    val interests: Int = 0,
)

@Serializable
data class MeDto(
    @SerialName("user_id") val userId: String,
    @SerialName("display_name") val displayName: String = "访客",
    @SerialName("auth_provider") val authProvider: String = "anonymous",
    @SerialName("created_at") val createdAt: String? = null,
    val stats: MeStatsDto = MeStatsDto(),
)

@Serializable
data class WeightsDto(
    val interest: Float = 0.5f,
    val popularity: Float = 0.3f,
    val discovery: Float = 0.2f,
)

@Serializable
data class PreferencesDto(
    val weights: WeightsDto = WeightsDto(),
    @SerialName("onboarding_topics") val onboardingTopics: List<String> = emptyList(),
    val theme: String = "system",
    @SerialName("glass_enabled") val glassEnabled: Boolean = true,
    val personalized: Boolean = true,
    @SerialName("analytics_enabled") val analyticsEnabled: Boolean = false,
)

@Serializable
data class PreferencesPatch(
    val weights: WeightsDto? = null,
    @SerialName("onboarding_topics") val onboardingTopics: List<String>? = null,
    val theme: String? = null,
    @SerialName("glass_enabled") val glassEnabled: Boolean? = null,
    val personalized: Boolean? = null,
    @SerialName("analytics_enabled") val analyticsEnabled: Boolean? = null,
)

@Serializable
data class DisplayNamePatch(
    @SerialName("display_name") val displayName: String,
)

@Serializable
data class CollectionDto(
    val id: String,
    val name: String,
    val icon: String? = null,
    @SerialName("sort_order") val sortOrder: Int = 0,
    @SerialName("is_default") val isDefault: Boolean = false,
    @SerialName("repo_count") val repoCount: Int = 0,
    @SerialName("created_at") val createdAt: String? = null,
)

@Serializable
data class CollectionsData(val items: List<CollectionDto> = emptyList())

@Serializable
data class CollectionPatch(
    val name: String? = null,
    @SerialName("sort_order") val sortOrder: Int? = null,
)

@Serializable
data class CollectionCreate(
    val name: String,
)

@Serializable
data class BookmarkPut(
    @SerialName("collection_ids") val collectionIds: List<String>,
)

@Serializable
data class InteractionEventDto(
    @SerialName("client_event_id") val clientEventId: String,
    val type: String,
    @SerialName("repo_id") val repoId: String? = null,
    @SerialName("dwell_ms") val dwellMs: Long? = null,
    @SerialName("source_page") val sourcePage: String? = null,
    @SerialName("session_id") val sessionId: String? = null,
    val ts: Long,
)

@Serializable
data class InteractionsRequest(val events: List<InteractionEventDto>)

@Serializable
data class InteractionsResult(
    val accepted: Int = 0,
    val duplicates: Int = 0,
)

@Serializable
data class ImpressionItemDto(
    @SerialName("repo_id") val repoId: String,
    val position: Int,
    @SerialName("rank_reason") val rankReason: List<String> = emptyList(),
    @SerialName("shown_at") val shownAt: Long,
    @SerialName("session_id") val sessionId: String? = null,
)

@Serializable
data class ImpressionsRequest(
    @SerialName("session_id") val sessionId: String,
    val items: List<ImpressionItemDto>,
)

@Serializable
data class ImpressionsResult(
    val accepted: Int = 0,
    @SerialName("day_key") val dayKey: String = "",
)

@Serializable
data class BookmarkRemoveResult(
    @SerialName("repo_id") val repoId: String = "",
    val removed: Int = 0,
)

@Serializable
data class DeletedData(
    val deleted: Boolean = true,
    val id: String? = null,
)

@Serializable
data class LikeResult(val liked: Boolean = false)

@Serializable
data class FollowResult(val followed: Boolean = false)

@Serializable
data class BookmarkResult(
    @SerialName("repo_id") val repoId: String = "",
    @SerialName("collection_ids") val collectionIds: List<String> = emptyList(),
)

@Serializable
data class FeaturedAttributionDto(
    val provider: String = "",
    val name: String = "",
    val url: String = "",
    val notice: String = "",
)

@Serializable
data class FeaturedSourceStatDto(
    val kind: String,
    val name: String = "",
    @SerialName("collections_count") val collectionsCount: Int = 0,
    @SerialName("entries_count") val entriesCount: Int = 0,
    @SerialName("resolved_entries") val resolvedEntries: Int = 0,
    @SerialName("pending_entries") val pendingEntries: Int = 0,
    @SerialName("distinct_repos") val distinctRepos: Int = 0,
    @SerialName("latest_published_at") val latestPublishedAt: String? = null,
    @SerialName("latest_issue_number") val latestIssueNumber: Int? = null,
)

@Serializable
data class FeaturedSyncStateDto(
    @SerialName("source_kind") val sourceKind: String = "",
    val status: String = "idle",
    @SerialName("last_run_at") val lastRunAt: String? = null,
    @SerialName("last_success_at") val lastSuccessAt: String? = null,
    @SerialName("last_error") val lastError: String? = null,
    @SerialName("consecutive_failures") val consecutiveFailures: Int = 0,
    @SerialName("next_run_at") val nextRunAt: String? = null,
)

@Serializable
data class FeaturedMetaDto(
    val attribution: FeaturedAttributionDto = FeaturedAttributionDto(),
    val sources: List<FeaturedSourceStatDto> = emptyList(),
    @SerialName("total_collections") val totalCollections: Int = 0,
    @SerialName("total_entries") val totalEntries: Int = 0,
    @SerialName("total_resolved_entries") val totalResolvedEntries: Int = 0,
    @SerialName("distinct_repos") val distinctRepos: Int = 0,
    @SerialName("pending_repos") val pendingRepos: Int = 0,
    @SerialName("latest_success_at") val latestSuccessAt: String? = null,
    val sync: Map<String, FeaturedSyncStateDto> = emptyMap(),
)

@Serializable
data class FeaturedCollectionSummaryDto(
    val id: String,
    val provider: String = "hellogithub",
    @SerialName("source_kind") val sourceKind: String,
    @SerialName("source_name") val sourceName: String = "",
    @SerialName("external_id") val externalId: String = "",
    val title: String,
    val url: String = "",
    @SerialName("issue_number") val issueNumber: Int? = null,
    @SerialName("published_at") val publishedAt: String? = null,
    val author: String? = null,
    @SerialName("entries_count") val entriesCount: Int = 0,
    @SerialName("resolved_count") val resolvedCount: Int = 0,
    @SerialName("pending_count") val pendingCount: Int = 0,
)

@Serializable
data class FeaturedCollectionsData(
    val items: List<FeaturedCollectionSummaryDto> = emptyList(),
)

@Serializable
data class FeaturedSourceRefDto(
    @SerialName("source_kind") val sourceKind: String,
    @SerialName("source_name") val sourceName: String = "",
    val title: String = "",
    val url: String = "",
    @SerialName("issue_number") val issueNumber: Int? = null,
    @SerialName("published_at") val publishedAt: String? = null,
    @SerialName("source_category") val sourceCategory: String? = null,
    @SerialName("collection_id") val collectionId: String? = null,
)

@Serializable
data class FeaturedEntryDto(
    val card: CardDto,
    val source: FeaturedSourceRefDto,
    val sources: List<FeaturedSourceRefDto> = emptyList(),
)

@Serializable
data class FeaturedCollectionGroupDto(
    val id: String,
    val provider: String = "hellogithub",
    @SerialName("source_kind") val sourceKind: String,
    @SerialName("source_name") val sourceName: String = "",
    val title: String,
    val url: String = "",
    @SerialName("issue_number") val issueNumber: Int? = null,
    @SerialName("published_at") val publishedAt: String? = null,
    val author: String? = null,
    @SerialName("entries_count") val entriesCount: Int = 0,
    @SerialName("resolved_count") val resolvedCount: Int = 0,
    @SerialName("pending_count") val pendingCount: Int = 0,
    val items: List<FeaturedEntryDto> = emptyList(),
)

@Serializable
data class FeaturedFeedData(
    val collections: List<FeaturedCollectionGroupDto> = emptyList(),
    val attribution: FeaturedAttributionDto = FeaturedAttributionDto(),
)

data class FeaturedFeedPage(
    val collections: List<FeaturedCollectionGroupDto>,
    val attribution: FeaturedAttributionDto = FeaturedAttributionDto(),
    val cursor: String? = null,
    val hasMore: Boolean = false,
)

data class BrowsingHistoryEntry(
    val repoId: String,
    val fullName: String,
    val titleZh: String,
    val taglineZh: String,
    val category: String,
    val stars: Long,
    val visitedAt: Long,
)

data class PendingEvent(
    val clientEventId: String,
    val type: String,
    val repoId: String?,
    val dwellMs: Long?,
    val sourcePage: String?,
    val sessionId: String?,
    val ts: Long,
    val retryCount: Int,
)

data class SearchHistoryEntry(
    val query: String,
    val searchedAt: Long,
)
