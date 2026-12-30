package com.gitnote.app

import android.app.Application
import android.os.Build
import coil3.ImageLoader
import coil3.SingletonImageLoader
import coil3.disk.DiskCache
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.CachePolicy
import coil3.request.crossfade
import coil3.svg.SvgDecoder
import com.gitnote.app.core.ai.AiCacheStore
import com.gitnote.app.core.ai.AiClient
import com.gitnote.app.core.ai.AiConfigStore
import com.gitnote.app.core.ai.AiReadmeService
import com.gitnote.app.core.database.GitNoteDatabase
import com.gitnote.app.core.datastore.SettingsStore
import com.gitnote.app.core.datastore.TokenStore
import com.gitnote.app.core.network.ApiClient
import com.gitnote.app.core.network.EventRecorder
import com.gitnote.app.core.update.AppUpdateManager
import com.gitnote.app.data.GitNoteRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.Cache
import okhttp3.ConnectionPool
import okhttp3.OkHttpClient
import okio.Path.Companion.toPath
import java.io.File
import java.util.concurrent.TimeUnit

class AppContainer(application: Application) {
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val settingsStore = SettingsStore(application)
    val tokenStore = TokenStore(application)
    val database = GitNoteDatabase(application)
    val aiConfigStore = AiConfigStore(application)
    val aiCacheStore = AiCacheStore(application)
    val aiClient = AiClient()
    val aiReadmeService = AiReadmeService(aiConfigStore, aiCacheStore, aiClient)
    val apiClient = ApiClient(
        settingsStore = settingsStore,
        tokenStore = tokenStore,
        appVersion = BuildConfig.VERSION_NAME,
        deviceModel = "${Build.MANUFACTURER} ${Build.MODEL}".trim().take(64),
    )
    val eventRecorder = EventRecorder(appScope, database, apiClient)
    val repository = GitNoteRepository(settingsStore, database, apiClient, eventRecorder, aiCacheStore, aiConfigStore)
    val appUpdateManager = AppUpdateManager(application, apiClient, BuildConfig.VERSION_NAME)

    init {
        appScope.launch {
            settingsStore.flow.collect { settings ->
                val baseUrl = if (BuildConfig.ALLOW_API_BASE_OVERRIDE) {
                    settings.apiBaseUrlOverride.ifBlank { BuildConfig.API_BASE_URL }
                } else {
                    BuildConfig.API_BASE_URL
                }
                apiClient.updateBaseUrl(baseUrl)
                eventRecorder.setAnalyticsEnabled(settings.analyticsEnabled)
            }
        }
        appScope.launch {
            // First launch auto anonymous registration (idempotent; cached in Keystore after success).
            runCatching { repository.ensureSession() }
            runCatching { eventRecorder.flush() }
        }
        appScope.launch {
            while (true) {
                delay(30_000)
                runCatching { eventRecorder.flush() }
            }
        }
    }
}

class GitNoteApplication : Application() {
    lateinit var container: AppContainer
        private set

    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this)
        SingletonImageLoader.setSafe { context ->
            val imageHttpClient = OkHttpClient.Builder()
                .cache(Cache(File(context.cacheDir, "image_http_cache"), 128L * 1024 * 1024))
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(30, TimeUnit.SECONDS)
                .writeTimeout(15, TimeUnit.SECONDS)
                .callTimeout(45, TimeUnit.SECONDS)
                .retryOnConnectionFailure(true)
                .connectionPool(ConnectionPool(8, 5, TimeUnit.MINUTES))
                .build()
            ImageLoader.Builder(context)
                .components {
                    add(OkHttpNetworkFetcherFactory(imageHttpClient))
                    add(SvgDecoder.Factory())
                }
                .diskCache {
                    DiskCache.Builder()
                        .directory(File(context.cacheDir, "coil_images").absolutePath.toPath())
                        .maxSizeBytes(256L * 1024 * 1024)
                        .build()
                }
                .memoryCachePolicy(CachePolicy.ENABLED)
                .diskCachePolicy(CachePolicy.ENABLED)
                .networkCachePolicy(CachePolicy.ENABLED)
                .crossfade(true)
                .build()
        }
    }
}
