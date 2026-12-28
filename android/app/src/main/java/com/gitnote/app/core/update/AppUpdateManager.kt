package com.gitnote.app.core.update

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import androidx.core.content.FileProvider
import com.gitnote.app.BuildConfig
import com.gitnote.app.core.model.AppUpdateDto
import com.gitnote.app.core.network.ApiClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

sealed interface UpdateDownloadResult {
    data class Success(val file: File) : UpdateDownloadResult
    data class Failure(val message: String) : UpdateDownloadResult
}

sealed interface InstallOutcome {
    data object Started : InstallOutcome
    data object NeedsPermission : InstallOutcome
    data class Failed(val message: String) : InstallOutcome
}

class AppUpdateManager(
    context: Context,
    private val apiClient: ApiClient,
    private val appVersion: String,
) {
    private val appContext = context.applicationContext
    private val currentCall = AtomicReference<Call?>(null)
    private val updateDir = File(appContext.filesDir, "updates")
    private val downloadClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .callTimeout(15, TimeUnit.MINUTES)
        .followRedirects(true)
        .followSslRedirects(true)
        .retryOnConnectionFailure(true)
        .build()

    fun cancelDownload() {
        currentCall.get()?.cancel()
    }

    suspend fun downloadAndVerify(
        update: AppUpdateDto,
        onProgress: (downloaded: Long, total: Long) -> Unit,
        onVerifying: () -> Unit,
    ): UpdateDownloadResult = withContext(Dispatchers.IO) {
        val expectedSha = UpdateVersion.normalizeSha256(update.sha256)
            ?: return@withContext UpdateDownloadResult.Failure("更新信息校验值无效，请稍后重试")
        val expectedSize = update.apkSize
        if (expectedSize <= 0L || expectedSize > MAX_APK_BYTES) {
            return@withContext UpdateDownloadResult.Failure("更新包大小异常，请稍后重试")
        }
        val target = File(updateDir, "gitnote-${update.latestVersionCode}.apk")
        if (target.exists()) {
            if (target.length() == expectedSize && sha256Of(target) == expectedSha && verifyApkFile(target, update) == null) {
                onProgress(target.length(), target.length())
                return@withContext UpdateDownloadResult.Success(target)
            }
            target.delete()
        }

        val candidates = buildList {
            val primary = apiClient.resolveUrl(update.apkUrl)
            if (primary != null && isAllowedDownloadUrl(primary)) add(primary)
            val fallback = update.apkFallbackUrl?.trim().orEmpty()
            if (fallback.startsWith("https://github.com/", ignoreCase = true)) add(fallback)
        }.distinct()
        if (candidates.isEmpty()) {
            return@withContext UpdateDownloadResult.Failure("更新下载地址无效，请稍后重试")
        }

        updateDir.mkdirs()
        updateDir.listFiles()?.forEach { file ->
            if (file.name.startsWith("gitnote-") && file != target) {
                runCatching { file.delete() }
            }
        }

        var lastError = "下载失败，请检查网络后重试"
        for (url in candidates) {
            val part = File(updateDir, "${target.name}.part")
            part.delete()
            try {
                val actualSha = downloadToFile(url, part, expectedSize, onProgress)
                onVerifying()
                if (actualSha != expectedSha) throw IOException("安装包 SHA-256 校验失败")
                if (part.length() != expectedSize) throw IOException("安装包大小校验失败")
                if (target.exists()) target.delete()
                if (!part.renameTo(target)) {
                    part.copyTo(target, overwrite = true)
                    part.delete()
                }
                val apkError = verifyApkFile(target, update)
                if (apkError != null) {
                    target.delete()
                    throw IOException(apkError)
                }
                onProgress(target.length(), target.length())
                return@withContext UpdateDownloadResult.Success(target)
            } catch (error: Exception) {
                lastError = friendlyDownloadError(error)
                currentCall.get()?.cancel()
                runCatching { part.delete() }
                runCatching { if (target.exists()) target.delete() }
            }
        }
        UpdateDownloadResult.Failure(lastError)
    }

    private fun downloadToFile(
        url: String,
        output: File,
        expectedSize: Long,
        onProgress: (downloaded: Long, total: Long) -> Unit,
    ): String {
        val request = Request.Builder()
            .url(url)
            .header("User-Agent", "GitNote-Android/$appVersion")
            .header("Accept", "application/vnd.android.package-archive, application/octet-stream, */*")
            .get()
            .build()
        val call = downloadClient.newCall(request)
        currentCall.set(call)
        try {
            call.execute().use { response ->
                if (!response.isSuccessful) throw IOException("下载服务返回 HTTP ${response.code}")
                val body = response.body ?: throw IOException("下载内容为空")
                val responseLength = body.contentLength().takeIf { it > 0L } ?: 0L
                if (responseLength > 0L && responseLength != expectedSize) {
                    throw IOException("安装包大小校验失败")
                }
                val total = expectedSize
                val digest = MessageDigest.getInstance("SHA-256")
                val buffer = ByteArray(64 * 1024)
                var downloaded = 0L
                var lastReportAt = 0L
                var lastPercent = -1
                FileOutputStream(output).use { out ->
                    body.byteStream().use { input ->
                        while (true) {
                            val read = input.read(buffer)
                            if (read == -1) break
                            out.write(buffer, 0, read)
                            digest.update(buffer, 0, read)
                            downloaded += read
                            if (downloaded > expectedSize || downloaded > MAX_APK_BYTES) {
                                throw IOException("安装包大小校验失败")
                            }
                            val percent = UpdateVersion.progressPercent(downloaded, total)
                            val now = SystemClock.elapsedRealtime()
                            if (percent != lastPercent || now - lastReportAt >= 250L) {
                                onProgress(downloaded, total)
                                lastPercent = percent
                                lastReportAt = now
                            }
                        }
                    }
                    out.flush()
                }
                if (downloaded != expectedSize) throw IOException("安装包大小校验失败")
                onProgress(downloaded, total)
                return digest.digest().joinToString("") { "%02x".format(it) }
            }
        } finally {
            currentCall.compareAndSet(call, null)
        }
    }

    fun canInstallPackages(): Boolean {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.O || appContext.packageManager.canRequestPackageInstalls()
    }

    fun installDownloadedApk(file: File): InstallOutcome {
        if (!file.exists()) return InstallOutcome.Failed("安装包不存在，请重新下载")
        if (!canInstallPackages()) return InstallOutcome.NeedsPermission
        return try {
            val uri = FileProvider.getUriForFile(appContext, "${appContext.packageName}.fileprovider", file)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            appContext.startActivity(intent)
            InstallOutcome.Started
        } catch (error: Exception) {
            InstallOutcome.Failed("无法启动系统安装器：${error.message ?: "未知错误"}")
        }
    }

    fun openInstallPermissionSettings(): Boolean {
        return try {
            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${appContext.packageName}"))
            } else {
                Intent(Settings.ACTION_SECURITY_SETTINGS)
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            appContext.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun verifyApkFile(file: File, update: AppUpdateDto): String? {
        val pm = appContext.packageManager
        val archive = archivePackageInfo(pm, file) ?: return "无法解析下载的安装包"
        if (archive.packageName != appContext.packageName || archive.packageName != update.applicationId) {
            return "安装包应用标识不匹配"
        }
        val archiveVersion = versionCodeOf(archive)
        if (archiveVersion != update.latestVersionCode.toLong()) {
            return "安装包版本与更新信息不一致"
        }
        val archiveSigners = signingCertificates(archive) ?: return "无法读取安装包签名"
        val currentInfo = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                pm.getPackageInfo(appContext.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(appContext.packageName, PackageManager.GET_SIGNATURES)
            }
        } catch (_: Exception) {
            null
        } ?: return "无法读取当前应用签名"
        val currentSigners = signingCertificates(currentInfo) ?: return "无法读取当前应用签名"
        val sameSignature = archiveSigners.isNotEmpty() && archiveSigners.all { signer ->
            currentSigners.any { it.contentEquals(signer) }
        }
        if (!sameSignature) return "安装包签名与当前应用不一致"
        return null
    }

    private fun archivePackageInfo(pm: PackageManager, file: File): PackageInfo? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageArchiveInfo(file.absolutePath, PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()))
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            pm.getPackageArchiveInfo(file.absolutePath, PackageManager.GET_SIGNING_CERTIFICATES)
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageArchiveInfo(file.absolutePath, PackageManager.GET_SIGNATURES)
        }
    }

    private fun signingCertificates(info: PackageInfo): List<ByteArray>? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.signingInfo?.apkContentsSigners?.map { it.toByteArray() }
        } else {
            @Suppress("DEPRECATION")
            info.signatures?.map { it.toByteArray() }
        }
    }

    private fun versionCodeOf(info: PackageInfo): Long {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.longVersionCode
        } else {
            @Suppress("DEPRECATION")
            info.versionCode.toLong()
        }
    }

    private fun sha256Of(file: File): String? {
        return runCatching {
            val digest = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val read = input.read(buffer)
                    if (read == -1) break
                    digest.update(buffer, 0, read)
                }
            }
            digest.digest().joinToString("") { "%02x".format(it) }
        }.getOrNull()
    }

    private fun isAllowedDownloadUrl(url: String): Boolean {
        if (url.startsWith("https://", ignoreCase = true)) return true
        return BuildConfig.ALLOW_API_BASE_OVERRIDE && url.startsWith("http://", ignoreCase = true)
    }

    private fun friendlyDownloadError(error: Exception): String {
        val message = error.message.orEmpty()
        return when {
            error is java.net.SocketTimeoutException -> "下载超时，请检查网络后重试"
            message.startsWith("安装包") || message.startsWith("下载") -> message
            else -> "下载失败，请检查网络后重试"
        }
    }

    companion object {
        private const val MAX_APK_BYTES = 150L * 1024L * 1024L
    }
}
