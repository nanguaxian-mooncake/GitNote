package com.gitnote.app.feature.update

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.gitnote.app.BuildConfig
import com.gitnote.app.core.common.TextFormat
import com.gitnote.app.core.model.AppUpdateDto
import com.gitnote.app.core.update.UpdateVersion
import kotlinx.collections.immutable.persistentListOf
import ui.feice.mochi.basic.MochiButton
import ui.feice.mochi.basic.MochiButtonStyle
import ui.feice.mochi.basic.MochiDialog
import ui.feice.mochi.basic.MochiDialogAction
import ui.feice.mochi.basic.MochiDialogActionRole
import ui.feice.mochi.basic.MochiDialogDismissReason
import ui.feice.mochi.basic.Text
import ui.feice.mochi.shape.MochiCapsule
import ui.feice.mochi.theme.MochiTheme

@Composable
fun UpdateDialog(
    state: UpdateUiState,
    onDismiss: () -> Unit,
    onUpdate: () -> Unit,
    onCancelDownload: () -> Unit,
    onInstall: () -> Unit,
    onRetry: () -> Unit,
    onOpenBrowser: () -> Unit,
) {
    val info = state.info ?: return
    val colors = MochiTheme.colorScheme
    val force = state.forceUpdate
    val actions = buildActions(
        state = state,
        force = force,
        onDismiss = onDismiss,
        onUpdate = onUpdate,
        onCancelDownload = onCancelDownload,
        onInstall = onInstall,
        onRetry = onRetry,
    )
    val title = when (state.phase) {
        UpdatePhase.FAILED -> "更新未完成"
        else -> "发现新版本 ${info.latestVersionName}"
    }
    val message = buildString {
        append("当前版本 ${BuildConfig.VERSION_NAME} → 新版本 ${info.latestVersionName}")
        if (force) append("\n这是必要更新，安装后才能继续使用当前版本。")
    }

    MochiDialog(
        true,
        title,
        actions,
        { reason: MochiDialogDismissReason ->
            if (reason != MochiDialogDismissReason.Action) onDismiss()
        },
        message = message,
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            when (state.phase) {
                UpdatePhase.DOWNLOADING -> {
                    ProgressBar(progress = state.progress)
                    Spacer(Modifier.height(8.dp))
                    Text(
                        text = "正在下载 ${state.progress}% · ${UpdateVersion.formatBytes(state.downloadedBytes)} / ${UpdateVersion.formatBytes(state.totalBytes)}",
                        style = MochiTheme.textStyles.footnote,
                        color = colors.onSurfaceVariant,
                    )
                }
                UpdatePhase.VERIFYING -> {
                    ProgressBar(progress = 100)
                    Spacer(Modifier.height(8.dp))
                    Text(
                        text = "下载完成，正在校验 SHA-256、应用签名与版本信息…",
                        style = MochiTheme.textStyles.footnote,
                        color = colors.onSurfaceVariant,
                    )
                }
                UpdatePhase.READY -> {
                    ProgressBar(progress = 100)
                    Spacer(Modifier.height(8.dp))
                    Text(
                        text = "安装包已通过校验，点击「安装更新」调起系统安装器。",
                        style = MochiTheme.textStyles.footnote,
                        color = colors.onSurfaceVariant,
                    )
                }
                UpdatePhase.NEED_PERMISSION -> {
                    Text(
                        text = state.error.ifBlank { "请在系统设置中允许 GitNote 安装未知应用。" },
                        style = MochiTheme.textStyles.footnote,
                        color = colors.error,
                    )
                }
                UpdatePhase.INSTALLING -> {
                    Text(
                        text = "已调起系统安装器，请按系统提示完成安装。安装完成后重新打开 GitNote 即可使用新版本。",
                        style = MochiTheme.textStyles.footnote,
                        color = colors.onSurfaceVariant,
                    )
                }
                UpdatePhase.FAILED -> {
                    Text(
                        text = state.error.ifBlank { "更新失败，请稍后重试。" },
                        style = MochiTheme.textStyles.footnote,
                        color = colors.error,
                    )
                }
                else -> Unit
            }

            if (state.phase == UpdatePhase.NEED_PERMISSION || state.phase == UpdatePhase.INSTALLING || state.phase == UpdatePhase.FAILED) {
                Spacer(Modifier.height(10.dp))
                MochiButton(
                    onClick = onOpenBrowser,
                    style = MochiButtonStyle.Tonal,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("用浏览器下载安装包")
                }
            }

            val notes = info.releaseNotes.trim()
            if (notes.isNotEmpty()) {
                Spacer(Modifier.height(12.dp))
                Text(
                    text = "更新内容",
                    style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.onSurface,
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    text = notes,
                    style = MochiTheme.textStyles.footnote,
                    color = colors.onSurfaceVariant,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 180.dp)
                        .verticalScroll(rememberScrollState()),
                )
            }

            Spacer(Modifier.height(10.dp))
            Text(
                text = buildString {
                    if (info.apkSize > 0L) append("安装包 ${UpdateVersion.formatBytes(info.apkSize)} · ")
                    append("SHA-256 校验 · 应用签名校验")
                    val published = TextFormat.formatDate(info.publishedAt)
                    if (published.isNotBlank() && published != "—") append(" · $published")
                },
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun ProgressBar(progress: Int) {
    val colors = MochiTheme.colorScheme
    val fraction = (progress.coerceIn(0, 100)) / 100f
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(6.dp)
            .clip(MochiCapsule)
            .background(colors.surfaceContainerHigh),
    ) {
        if (fraction > 0f) {
            Box(
                modifier = Modifier
                    .fillMaxWidth(fraction)
                    .fillMaxHeight()
                    .clip(MochiCapsule)
                    .background(colors.primary),
            )
        }
    }
}

private fun buildActions(
    state: UpdateUiState,
    force: Boolean,
    onDismiss: () -> Unit,
    onUpdate: () -> Unit,
    onCancelDownload: () -> Unit,
    onInstall: () -> Unit,
    onRetry: () -> Unit,
): kotlinx.collections.immutable.ImmutableList<MochiDialogAction> {
    return when (state.phase) {
        UpdatePhase.DOWNLOADING -> persistentListOf(
            MochiDialogAction(label = "取消下载", role = MochiDialogActionRole.Cancel, onClick = onCancelDownload),
        )
        UpdatePhase.VERIFYING -> persistentListOf(
            MochiDialogAction(label = "正在校验…", role = MochiDialogActionRole.Cancel, enabled = false, onClick = {}),
        )
        UpdatePhase.READY -> if (force) {
            persistentListOf(
                MochiDialogAction(label = "安装更新", role = MochiDialogActionRole.Primary, onClick = onInstall),
            )
        } else {
            persistentListOf(
                MochiDialogAction(label = "稍后更新", role = MochiDialogActionRole.Cancel, onClick = onDismiss),
                MochiDialogAction(label = "安装更新", role = MochiDialogActionRole.Primary, onClick = onInstall),
            )
        }
        UpdatePhase.NEED_PERMISSION -> if (force) {
            persistentListOf(
                MochiDialogAction(label = "继续安装", role = MochiDialogActionRole.Primary, onClick = onInstall),
            )
        } else {
            persistentListOf(
                MochiDialogAction(label = "稍后", role = MochiDialogActionRole.Cancel, onClick = onDismiss),
                MochiDialogAction(label = "继续安装", role = MochiDialogActionRole.Primary, onClick = onInstall),
            )
        }
        UpdatePhase.INSTALLING -> if (force) {
            persistentListOf(
                MochiDialogAction(label = "重新调起安装", role = MochiDialogActionRole.Primary, onClick = onInstall),
            )
        } else {
            persistentListOf(
                MochiDialogAction(label = "关闭", role = MochiDialogActionRole.Cancel, onClick = onDismiss),
                MochiDialogAction(label = "重新调起安装", role = MochiDialogActionRole.Primary, onClick = onInstall),
            )
        }
        UpdatePhase.FAILED -> if (force) {
            persistentListOf(
                MochiDialogAction(label = "重试", role = MochiDialogActionRole.Primary, onClick = onRetry),
            )
        } else {
            persistentListOf(
                MochiDialogAction(label = "稍后", role = MochiDialogActionRole.Cancel, onClick = onDismiss),
                MochiDialogAction(label = "重试", role = MochiDialogActionRole.Primary, onClick = onRetry),
            )
        }
        else -> if (force) {
            persistentListOf(
                MochiDialogAction(label = "立即更新", role = MochiDialogActionRole.Primary, onClick = onUpdate),
            )
        } else {
            persistentListOf(
                MochiDialogAction(label = "稍后", role = MochiDialogActionRole.Cancel, onClick = onDismiss),
                MochiDialogAction(label = "立即更新", role = MochiDialogActionRole.Primary, onClick = onUpdate),
            )
        }
    }
}
