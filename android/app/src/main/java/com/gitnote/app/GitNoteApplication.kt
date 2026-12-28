package com.gitnote.app

import android.app.Application
import android.os.Build
import coil3.ImageLoader
import coil3.SingletonImageLoader
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.svg.SvgDecoder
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

class AppContainer(application: Application) {
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val settingsStore = SettingsStore(application)
    val tokenStore = TokenStore(application)
    val database = GitNoteDatabase(application)
    val apiClient = ApiClient(
        settingsStore = settingsStore,
        tokenStore = tokenStore,
        appVersion = BuildConfig.VERSION_NAME,
        deviceModel = "${Build.MANUFACTURER} ${Build.MODEL}".trim().take(64),
    )
    val eventRecorder = EventRecorder(appScope, database, apiClient)
    val repository = GitNoteRepository(settingsStore, database, apiClient, eventRecorder)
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
            ImageLoader.Builder(context)
                .components {
                    add(OkHttpNetworkFetcherFactory())
                    add(SvgDecoder.Factory())
                }
                .build()
        }
    }
}
