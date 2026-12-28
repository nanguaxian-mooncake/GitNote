package com.gitnote.app.core.designsystem

import android.app.ActivityManager
import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import kotlinx.collections.immutable.persistentListOf
import ui.feice.mochi.basic.MochiDialog
import ui.feice.mochi.basic.MochiDialogAction
import ui.feice.mochi.basic.MochiDialogActionRole
import ui.feice.mochi.basic.MochiToastState
import ui.feice.mochi.theme.ColorSchemeMode
import ui.feice.mochi.theme.MochiGraphics
import ui.feice.mochi.theme.MochiGraphicsLevel
import ui.feice.mochi.theme.MochiMaterials
import ui.feice.mochi.theme.MochiTheme
import ui.feice.mochi.theme.ThemeController
import ui.feice.mochi.theme.mochiGlassMaterials
import com.gitnote.app.AppContainer

val LocalAppContainer = staticCompositionLocalOf<AppContainer> {
    error("AppContainer not provided")
}

val LocalToastState = staticCompositionLocalOf<MochiToastState> {
    error("MochiToastState not provided")
}

@Composable
fun GitNoteTheme(
    theme: String,
    glassEnabled: Boolean,
    graphicsMid: Boolean,
    content: @Composable () -> Unit,
) {
    val controller = remember(theme) {
        ThemeController(
            when (theme) {
                "light" -> ColorSchemeMode.MonetLight
                "dark" -> ColorSchemeMode.MonetDark
                else -> ColorSchemeMode.MonetSystem
            },
        )
    }
    SideEffect {
        MochiGraphics.level = if (graphicsMid) MochiGraphicsLevel.Mid else MochiGraphicsLevel.High
    }
    MochiTheme(
        controller = controller,
        materials = if (glassEnabled) mochiGlassMaterials() else MochiMaterials(),
    ) {
        content()
    }
}

@Composable
fun GlassWarningDialog(
    visible: Boolean,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    if (!visible) return
    MochiDialog(
        visible = true,
        onDismissRequest = onDismiss,
        title = "开启玻璃效果？",
        message = "玻璃模糊与折射效果更耗电，低端设备可能出现卡顿。你可以在「我的」里随时关闭。",
        actions = persistentListOf(
            MochiDialogAction(label = "取消", role = MochiDialogActionRole.Cancel, onClick = onDismiss),
            MochiDialogAction(label = "开启", role = MochiDialogActionRole.Primary, onClick = onConfirm),
        ),
    )
}

@Composable
fun rememberIsLowRamDevice(): Boolean {
    val context = LocalContext.current
    return remember(context) {
        val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        manager?.isLowRamDevice == true
    }
}

@Composable
inline fun <reified VM : ViewModel> appViewModel(
    key: String? = null,
    crossinline creator: (AppContainer) -> VM,
): VM {
    val container = LocalAppContainer.current
    val factory = viewModelFactory {
        initializer { creator(container) }
    }
    return viewModel(key = key, factory = factory)
}
