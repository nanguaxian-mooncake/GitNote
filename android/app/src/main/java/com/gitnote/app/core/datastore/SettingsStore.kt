package com.gitnote.app.core.datastore

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.MutablePreferences
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import androidx.datastore.preferences.preferencesDataStoreFile
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import com.gitnote.app.core.model.WeightsDto
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import java.util.UUID

data class AppSettings(
    val deviceId: String,
    val apiBaseUrlOverride: String,
    val onboardingCompleted: Boolean,
    val onboardingTopics: List<String>,
    val theme: String,
    val glassEnabled: Boolean,
    val graphicsMid: Boolean,
    val analyticsEnabled: Boolean,
    val personalizedEnabled: Boolean,
    val weights: WeightsDto,
)

class SettingsStore(context: Context) {
    private val appContext = context.applicationContext
    private val dataStore: DataStore<Preferences> = PreferenceDataStoreFactory.create(
        produceFile = { appContext.preferencesDataStoreFile("gitnote_settings") },
    )
    private val deviceSupportsGlass: Boolean = Build.VERSION.SDK_INT >= 31 && !isLowRam(appContext)

    private object Keys {
        val DEVICE_ID = stringPreferencesKey("device_id")
        val API_BASE_URL = stringPreferencesKey("api_base_url_override")
        val ONBOARDING_COMPLETED = booleanPreferencesKey("onboarding_completed")
        val THEME = stringPreferencesKey("theme")
        val GLASS_ENABLED = booleanPreferencesKey("glass_enabled")
        val GRAPHICS_MID = booleanPreferencesKey("graphics_mid")
        val ANALYTICS_ENABLED = booleanPreferencesKey("analytics_enabled")
        val PERSONALIZED_ENABLED = booleanPreferencesKey("personalized_enabled")
        val WEIGHT_INTEREST = stringPreferencesKey("weight_interest")
        val WEIGHT_POPULARITY = stringPreferencesKey("weight_popularity")
        val WEIGHT_DISCOVERY = stringPreferencesKey("weight_discovery")
        val ONBOARDING_TOPICS = stringSetPreferencesKey("onboarding_topics")
        val UPDATE_LAST_CHECK_MS = longPreferencesKey("update_last_check_ms")
        val UPDATE_IGNORED_VERSION_CODE = intPreferencesKey("update_ignored_version_code")
    }

    private fun Preferences.toSettings(): AppSettings = AppSettings(
        deviceId = this[Keys.DEVICE_ID]?.takeIf { it.length >= 8 } ?: "",
        apiBaseUrlOverride = this[Keys.API_BASE_URL].orEmpty(),
        onboardingCompleted = this[Keys.ONBOARDING_COMPLETED] ?: false,
        onboardingTopics = this[Keys.ONBOARDING_TOPICS].orEmpty().sorted(),
        theme = this[Keys.THEME]?.takeIf { it == "system" || it == "light" || it == "dark" } ?: "system",
        glassEnabled = this[Keys.GLASS_ENABLED] ?: deviceSupportsGlass,
        graphicsMid = this[Keys.GRAPHICS_MID] ?: false,
        analyticsEnabled = this[Keys.ANALYTICS_ENABLED] ?: false,
        personalizedEnabled = this[Keys.PERSONALIZED_ENABLED] ?: true,
        weights = WeightsDto(
            interest = this[Keys.WEIGHT_INTEREST]?.toFloatOrNull() ?: 0.5f,
            popularity = this[Keys.WEIGHT_POPULARITY]?.toFloatOrNull() ?: 0.3f,
            discovery = this[Keys.WEIGHT_DISCOVERY]?.toFloatOrNull() ?: 0.2f,
        ),
    )

    val flow: Flow<AppSettings> = dataStore.data.map { it.toSettings() }

    suspend fun settings(): AppSettings = flow.first()

    suspend fun ensureDeviceId(): String {
        dataStore.edit { prefs ->
            if (prefs[Keys.DEVICE_ID].isNullOrBlank()) {
                prefs[Keys.DEVICE_ID] = UUID.randomUUID().toString()
            }
        }
        return dataStore.data.first()[Keys.DEVICE_ID] ?: UUID.randomUUID().toString()
    }

    suspend fun setApiBaseUrlOverride(url: String) {
        dataStore.edit { it[Keys.API_BASE_URL] = url.trim().trimEnd('/') }
    }

    suspend fun setTheme(theme: String) {
        dataStore.edit { it[Keys.THEME] = theme }
    }

    suspend fun setGlassEnabled(enabled: Boolean) {
        dataStore.edit { it[Keys.GLASS_ENABLED] = enabled }
    }

    suspend fun setGraphicsMid(enabled: Boolean) {
        dataStore.edit { it[Keys.GRAPHICS_MID] = enabled }
    }

    suspend fun setPrivacy(analytics: Boolean, personalized: Boolean) {
        dataStore.edit {
            it[Keys.ANALYTICS_ENABLED] = analytics
            it[Keys.PERSONALIZED_ENABLED] = personalized
        }
    }

    suspend fun setWeights(weights: WeightsDto) {
        dataStore.edit {
            it[Keys.WEIGHT_INTEREST] = weights.interest.toString()
            it[Keys.WEIGHT_POPULARITY] = weights.popularity.toString()
            it[Keys.WEIGHT_DISCOVERY] = weights.discovery.toString()
        }
    }

    suspend fun setOnboardingTopics(topics: List<String>) {
        dataStore.edit { it[Keys.ONBOARDING_TOPICS] = topics.toSet() }
    }

    suspend fun setOnboardingCompleted(completed: Boolean) {
        dataStore.edit { it[Keys.ONBOARDING_COMPLETED] = completed }
    }

    suspend fun completeOnboarding(topics: List<String>, analytics: Boolean, personalized: Boolean) {
        edit { prefs ->
            prefs[Keys.ONBOARDING_COMPLETED] = true
            prefs[Keys.ONBOARDING_TOPICS] = topics.toSet()
            prefs[Keys.ANALYTICS_ENABLED] = analytics
            prefs[Keys.PERSONALIZED_ENABLED] = personalized
        }
    }

    suspend fun lastUpdateCheckAt(): Long = dataStore.data.first()[Keys.UPDATE_LAST_CHECK_MS] ?: 0L

    suspend fun setLastUpdateCheckAt(timestamp: Long) {
        dataStore.edit { it[Keys.UPDATE_LAST_CHECK_MS] = timestamp }
    }

    suspend fun ignoredUpdateVersionCode(): Int = dataStore.data.first()[Keys.UPDATE_IGNORED_VERSION_CODE] ?: 0

    suspend fun setIgnoredUpdateVersionCode(versionCode: Int) {
        dataStore.edit { it[Keys.UPDATE_IGNORED_VERSION_CODE] = versionCode }
    }

    suspend fun clearAllPersonalData() {
        edit { prefs ->
            val deviceId = prefs[Keys.DEVICE_ID]
            prefs.clear()
            if (!deviceId.isNullOrBlank()) prefs[Keys.DEVICE_ID] = deviceId
        }
    }

    private suspend fun edit(block: (MutablePreferences) -> Unit) {
        dataStore.edit(block)
    }

    private fun isLowRam(context: Context): Boolean {
        val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        return manager?.isLowRamDevice == true
    }
}
