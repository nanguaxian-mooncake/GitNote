import java.net.URI
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

val apiEndpointDefaults = Properties().apply {
    val file = rootProject.file("api-endpoints.properties")
    if (file.exists()) file.inputStream().use { load(it) }
}

fun normalizedEndpoint(raw: String): String = raw.trim().trimEnd('/')

fun apiEndpoint(environment: String): String {
    val explicit = normalizedEndpoint(providers.gradleProperty("gitnote.apiBaseUrl.$environment").orNull ?: "")
    if (explicit.isNotEmpty()) return explicit
    val legacy = normalizedEndpoint(providers.gradleProperty("gitnote.apiBaseUrl").orNull ?: "")
    if (legacy.isNotEmpty()) return legacy
    return normalizedEndpoint(apiEndpointDefaults.getProperty("apiBaseUrl.$environment") ?: "")
}

fun isValidApiEndpoint(url: String, requireHttps: Boolean): Boolean {
    val uri = runCatching { URI(url) }.getOrNull() ?: return false
    if (uri.host.isNullOrBlank() || uri.userInfo != null || uri.rawQuery != null || uri.rawFragment != null) return false
    val scheme = uri.scheme?.lowercase() ?: return false
    return scheme == "https" || (!requireHttps && scheme == "http")
}

fun buildConfigString(value: String): String = "\"${value.replace("\\", "\\\\").replace("\"", "\\\"")}\""

val devApiBaseUrl = apiEndpoint("dev")
val stagingApiBaseUrl = apiEndpoint("staging")
val prodApiBaseUrl = apiEndpoint("prod")
val requestedTaskNames = gradle.startParameter.taskNames.map { it.substringAfterLast(':').lowercase() }
val stagingRequested = requestedTaskNames.any { it.contains("staging") }
val releaseRequested = requestedTaskNames.any { it == "assemble" || it == "build" || it.contains("release") }

if (!isValidApiEndpoint(devApiBaseUrl, requireHttps = false)) {
    throw GradleException("Development API entry is missing or invalid. Configure api-endpoints.properties or -Pgitnote.apiBaseUrl.dev=http(s)://host.")
}
if (stagingRequested && !isValidApiEndpoint(stagingApiBaseUrl, requireHttps = true)) {
    throw GradleException("Staging build requires an HTTPS API entry. Set apiBaseUrl.staging in api-endpoints.properties or pass -Pgitnote.apiBaseUrl.staging=https://host.")
}
if (releaseRequested && !isValidApiEndpoint(prodApiBaseUrl, requireHttps = true)) {
    throw GradleException("Release build requires a validated HTTPS production API entry. Set apiBaseUrl.prod in api-endpoints.properties or pass -Pgitnote.apiBaseUrl.prod=https://host.")
}

val signingProps = Properties().apply {
    val file = rootProject.file("keystore.properties")
    if (file.exists()) file.inputStream().use { load(it) }
}
val releaseKeystore = signingProps.getProperty("storeFile")?.let { rootProject.file(it) }

android {
    namespace = "com.gitnote.app"
    compileSdk = 36

    signingConfigs {
        if (releaseKeystore != null && releaseKeystore.exists()) {
            create("release") {
                storeFile = releaseKeystore
                storePassword = signingProps.getProperty("storePassword")
                keyAlias = signingProps.getProperty("keyAlias")
                keyPassword = signingProps.getProperty("keyPassword")
            }
        }
    }

    defaultConfig {
        applicationId = "com.gitnote.app"
        minSdk = 23
        targetSdk = 35
        versionCode = 10
        versionName = "0.5.1"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    buildTypes {
        debug {
            buildConfigField("String", "API_BASE_URL", buildConfigString(devApiBaseUrl))
            buildConfigField("String", "API_ENVIRONMENT", "\"development\"")
            buildConfigField("boolean", "ALLOW_API_BASE_OVERRIDE", "true")
        }
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release")
            buildConfigField("String", "API_BASE_URL", buildConfigString(prodApiBaseUrl))
            buildConfigField("String", "API_ENVIRONMENT", "\"production\"")
            buildConfigField("boolean", "ALLOW_API_BASE_OVERRIDE", "false")
        }
        create("staging") {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release")
            buildConfigField("String", "API_BASE_URL", buildConfigString(stagingApiBaseUrl))
            buildConfigField("String", "API_ENVIRONMENT", "\"staging\"")
            buildConfigField("boolean", "ALLOW_API_BASE_OVERRIDE", "false")
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.02.00"))
    implementation("androidx.activity:activity-compose:1.12.3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.runtime:runtime")
    implementation("androidx.compose.animation:animation")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.9.4")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.4")
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.9.4")
    implementation("androidx.datastore:datastore-preferences:1.2.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.11.0")
    implementation("org.jetbrains.kotlinx:kotlinx-collections-immutable:0.5.2")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("io.coil-kt.coil3:coil-compose:3.4.0")
    implementation("io.coil-kt.coil3:coil-network-okhttp:3.4.0")
    implementation("io.coil-kt.coil3:coil-svg:3.4.0")
    implementation("io.coil-kt.coil3:coil-gif:3.4.0")
    implementation("io.github.feice11:mochi-compose:0.8.1")
    implementation("io.github.feice11:mochi-icons:0.8.1")

    testImplementation("junit:junit:4.13.2")
}
