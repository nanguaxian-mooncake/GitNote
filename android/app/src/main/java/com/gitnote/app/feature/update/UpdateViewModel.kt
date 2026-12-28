package com.gitnote.app.feature.update

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.gitnote.app.BuildConfig
import com.gitnote.app.core.datastore.SettingsStore
import com.gitnote.app.core.model.AppUpdateDto
import com.gitnote.app.core.network.ApiResult
import com.gitnote.app.core.update.AppUpdateManager
import com.gitnote.app.core.update.InstallOutcome
import com.gitnote.app.core.update.UpdateDownloadResult
import com.gitnote.app.core.update.UpdateVersion
import com.gitnote.app.data.GitNoteRepository
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.io.File

enum class UpdatePhase {
    IDLE,
    CHECKING,
    UP_TO_DATE,
    AVAILABLE,
    DOWNLOADING,
    VERIFYING,
    READY,
    NEED_PERMISSION,
    INSTALLING,
    FAILED,
}

data class UpdateUiState(
    val phase: UpdatePhase = UpdatePhase.IDLE,
    val info: AppUpdateDto? = null,
    val dialogVisible: Boolean = false,
    val forceUpdate: Boolean = false,
    val progress: Int = 0,
    val downloadedBytes: Long = 0L,
    val totalBytes: Long = 0L,
    val error: String = "",
)

class UpdateViewModel(
    private val repository: GitNoteRepository,
    private val updateManager: AppUpdateManager,
    private val settingsStore: SettingsStore,
) : ViewModel() {

    private val _state = MutableStateFlow(UpdateUiState())
    val state = _state.asStateFlow()

    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val messages = _messages.asSharedFlow()

    private var downloadedFile: File? = null
    private var cancelRequested = false
    private var permissionSettingsOpened = false

    fun autoCheck() {
        viewModelScope.launch {
            val lastCheck = runCatching { settingsStore.lastUpdateCheckAt() }.getOrDefault(0L)
            if (System.currentTimeMillis() - lastCheck < AUTO_CHECK_INTERVAL_MS) return@launch
            check(silent = true)
        }
    }

    fun checkForUpdate() {
        viewModelScope.launch { check(silent = false) }
    }

    fun showDialog() {
        val current = _state.value
        val info = current.info ?: return
        if (!UpdateVersion.isNewer(BuildConfig.VERSION_CODE.toLong(), info.latestVersionCode)) return
        _state.update { it.copy(dialogVisible = true) }
    }

    fun dismissDialog() {
        val current = _state.value
        if (current.forceUpdate) return
        if (current.phase == UpdatePhase.DOWNLOADING || current.phase == UpdatePhase.VERIFYING) return
        _state.update { it.copy(dialogVisible = false) }
        val info = current.info ?: return
        if (current.phase == UpdatePhase.READY || current.phase == UpdatePhase.NEED_PERMISSION || current.phase == UpdatePhase.INSTALLING) return
        if (UpdateVersion.isNewer(BuildConfig.VERSION_CODE.toLong(), info.latestVersionCode)) {
            viewModelScope.launch { runCatching { settingsStore.setIgnoredUpdateVersionCode(info.latestVersionCode) } }
        }
    }

    fun onAppResumed() {
        if (!permissionSettingsOpened) return
        permissionSettingsOpened = false
        val current = _state.value
        val info = current.info ?: return
        if (!UpdateVersion.isNewer(BuildConfig.VERSION_CODE.toLong(), info.latestVersionCode)) return
        when (current.phase) {
            UpdatePhase.NEED_PERMISSION -> {
                val file = downloadedFile
                if (file != null && file.exists() && updateManager.canInstallPackages()) {
                    installUpdate()
                } else {
                    _state.update { it.copy(dialogVisible = true) }
                }
            }
            UpdatePhase.INSTALLING -> _state.update { it.copy(dialogVisible = true) }
            else -> Unit
        }
    }

    fun startDownload() {
        val current = _state.value
        if (current.phase == UpdatePhase.DOWNLOADING || current.phase == UpdatePhase.VERIFYING || current.phase == UpdatePhase.INSTALLING) return
        val info = current.info ?: return
        if (!UpdateVersion.isNewer(BuildConfig.VERSION_CODE.toLong(), info.latestVersionCode)) return
        if (UpdateVersion.normalizeSha256(info.sha256) == null || info.apkSize <= 0L) {
            _state.update { it.copy(phase = UpdatePhase.FAILED, error = "更新信息不完整，请稍后重试") }
            return
        }
        cancelRequested = false
        _state.update {
            it.copy(
                phase = UpdatePhase.DOWNLOADING,
                dialogVisible = true,
                progress = 0,
                downloadedBytes = 0L,
                totalBytes = info.apkSize,
                error = "",
            )
        }
        viewModelScope.launch {
            val result = updateManager.downloadAndVerify(
                update = info,
                onProgress = { downloaded, total ->
                    _state.update { s ->
                        if (s.phase != UpdatePhase.DOWNLOADING && s.phase != UpdatePhase.VERIFYING) s
                        else {
                            val safeTotal = if (total > 0L) total else s.totalBytes
                            s.copy(
                                downloadedBytes = downloaded,
                                totalBytes = safeTotal,
                                progress = UpdateVersion.progressPercent(downloaded, safeTotal),
                            )
                        }
                    }
                },
                onVerifying = {
                    if (!cancelRequested) _state.update { it.copy(phase = UpdatePhase.VERIFYING, progress = 100) }
                },
            )
            if (cancelRequested) {
                cancelRequested = false
                _state.update {
                    it.copy(
                        phase = UpdatePhase.AVAILABLE,
                        dialogVisible = true,
                        progress = 0,
                        downloadedBytes = 0L,
                        totalBytes = info.apkSize,
                        error = "",
                    )
                }
                return@launch
            }
            when (result) {
                is UpdateDownloadResult.Success -> {
                    downloadedFile = result.file
                    _state.update {
                        it.copy(
                            phase = UpdatePhase.READY,
                            progress = 100,
                            downloadedBytes = result.file.length(),
                            totalBytes = result.file.length(),
                            error = "",
                        )
                    }
                }
                is UpdateDownloadResult.Failure -> {
                    _state.update { it.copy(phase = UpdatePhase.FAILED, error = result.message) }
                }
            }
        }
    }

    fun cancelDownload() {
        if (_state.value.phase != UpdatePhase.DOWNLOADING && _state.value.phase != UpdatePhase.VERIFYING) return
        cancelRequested = true
        updateManager.cancelDownload()
    }

    fun installUpdate() {
        val current = _state.value
        if (current.phase == UpdatePhase.DOWNLOADING || current.phase == UpdatePhase.VERIFYING) return
        val file = downloadedFile
        if (file == null || !file.exists()) {
            _state.update { it.copy(phase = UpdatePhase.FAILED, error = "安装包已不存在，请重新下载") }
            return
        }
        when (val outcome = updateManager.installDownloadedApk(file)) {
            InstallOutcome.Started -> {
                permissionSettingsOpened = false
                _state.update { it.copy(phase = UpdatePhase.INSTALLING, dialogVisible = true, error = "") }
            }
            InstallOutcome.NeedsPermission -> {
                val opened = updateManager.openInstallPermissionSettings()
                permissionSettingsOpened = opened
                _state.update {
                    it.copy(
                        phase = UpdatePhase.NEED_PERMISSION,
                        dialogVisible = true,
                        error = if (opened) {
                            "请在系统设置中允许 GitNote 安装未知应用，返回后点击“继续安装”。"
                        } else {
                            "请在系统设置中允许 GitNote 安装未知应用后重试。"
                        },
                    )
                }
                _messages.tryEmit("请允许 GitNote 安装未知应用")
            }
            is InstallOutcome.Failed -> {
                permissionSettingsOpened = false
                _state.update { it.copy(phase = UpdatePhase.FAILED, error = outcome.message) }
            }
        }
    }

    private suspend fun check(silent: Boolean) {
        val current = _state.value
        if (current.phase == UpdatePhase.CHECKING || current.phase == UpdatePhase.DOWNLOADING || current.phase == UpdatePhase.VERIFYING) return
        _state.update { it.copy(phase = UpdatePhase.CHECKING, error = "") }
        when (val result = repository.latestAppUpdate()) {
            is ApiResult.Success -> {
                val remote = result.value
                runCatching { settingsStore.setLastUpdateCheckAt(System.currentTimeMillis()) }
                val currentCode = BuildConfig.VERSION_CODE.toLong()
                val valid = remote.applicationId == BuildConfig.APPLICATION_ID &&
                    UpdateVersion.isNewer(currentCode, remote.latestVersionCode) &&
                    remote.apkUrl.isNotBlank() &&
                    UpdateVersion.normalizeSha256(remote.sha256) != null &&
                    remote.apkSize > 0L
                if (!valid) {
                    if (UpdateVersion.isNewer(currentCode, remote.latestVersionCode)) {
                        _state.update {
                            it.copy(
                                phase = UpdatePhase.FAILED,
                                dialogVisible = if (silent) false else it.dialogVisible,
                                error = "更新信息校验失败，请稍后重试",
                                info = null,
                            )
                        }
                        if (!silent) _messages.tryEmit("检查更新失败：返回的更新信息无效")
                    } else {
                        _state.update {
                            it.copy(
                                phase = UpdatePhase.UP_TO_DATE,
                                info = null,
                                dialogVisible = false,
                                forceUpdate = false,
                                progress = 0,
                                downloadedBytes = 0L,
                                totalBytes = 0L,
                                error = "",
                            )
                        }
                        if (!silent) _messages.tryEmit("当前已是最新版本 ${BuildConfig.VERSION_NAME}")
                    }
                    return
                }
                val force = UpdateVersion.requiresForceUpdate(currentCode, remote)
                val ignored = runCatching { settingsStore.ignoredUpdateVersionCode() }.getOrDefault(0)
                val shouldShow = force || !silent || remote.latestVersionCode > ignored
                _state.update {
                    it.copy(
                        phase = UpdatePhase.AVAILABLE,
                        info = remote,
                        dialogVisible = shouldShow,
                        forceUpdate = force,
                        progress = 0,
                        downloadedBytes = 0L,
                        totalBytes = remote.apkSize,
                        error = "",
                    )
                }
            }
            is ApiResult.Failure -> {
                _state.update {
                    it.copy(
                        phase = UpdatePhase.FAILED,
                        dialogVisible = if (it.info != null && it.dialogVisible) it.dialogVisible else false,
                        error = result.message,
                    )
                }
                if (!silent) _messages.tryEmit("检查更新失败：${result.message}")
            }
        }
    }

    companion object {
        private const val AUTO_CHECK_INTERVAL_MS = 6L * 60L * 60L * 1000L
    }
}
