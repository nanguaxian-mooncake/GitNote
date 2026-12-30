package com.gitnote.app.feature.ai

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.gitnote.app.core.ai.AiModelConfig
import com.gitnote.app.core.ai.AiProtocol
import com.gitnote.app.core.ai.AiTemplates
import com.gitnote.app.core.designsystem.LocalToastState
import com.gitnote.app.core.designsystem.TagPill
import com.gitnote.app.core.designsystem.appViewModel
import kotlinx.collections.immutable.persistentListOf
import ui.feice.mochi.basic.MochiButton
import ui.feice.mochi.basic.MochiButtonStyle
import ui.feice.mochi.basic.MochiDialog
import ui.feice.mochi.basic.MochiDialogAction
import ui.feice.mochi.basic.MochiDialogActionRole
import ui.feice.mochi.basic.MochiSurface
import ui.feice.mochi.basic.MochiTextField
import ui.feice.mochi.basic.Text
import ui.feice.mochi.icons.MochiLucideIcon
import ui.feice.mochi.navigation.MochiBackButton
import ui.feice.mochi.navigation.MochiLazyCompactTitleScaffold
import ui.feice.mochi.shape.MochiCapsule
import ui.feice.mochi.shape.MochiRoundedRectangle
import ui.feice.mochi.theme.MochiTheme

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AiSettingsScreen(
    titleForRoute: (String) -> String,
    modifier: Modifier = Modifier,
) {
    val vm = appViewModel<AiSettingsViewModel> {
        AiSettingsViewModel(it.aiConfigStore, it.aiClient)
    }
    val configState by vm.configState.collectAsStateWithLifecycle()
    val testState by vm.testState.collectAsStateWithLifecycle()
    val formMessage by vm.formMessage.collectAsStateWithLifecycle()
    val toast = LocalToastState.current
    val colors = MochiTheme.colorScheme
    var form by remember { mutableStateOf<AiFormState?>(null) }
    var deleteTarget by remember { mutableStateOf<AiModelConfig?>(null) }

    fun startNew(templateId: String? = null) {
        vm.resetTest()
        vm.clearFormMessage()
        val template = templateId?.let { id -> AiTemplates.all.firstOrNull { it.id == id } }
        form = if (template != null) {
            AiFormState(
                templateId = template.id,
                name = template.label,
                protocol = template.protocol,
                baseUrl = template.baseUrl,
                model = template.model,
                timeoutSeconds = AiModelConfig.DEFAULT_TIMEOUT_SECONDS.toString(),
            )
        } else {
            AiFormState(timeoutSeconds = AiModelConfig.DEFAULT_TIMEOUT_SECONDS.toString())
        }
    }

    fun startEdit(config: AiModelConfig) {
        vm.resetTest()
        vm.clearFormMessage()
        form = AiFormState(
            editingId = config.id,
            name = config.name,
            protocol = config.protocol,
            baseUrl = config.baseUrl,
            model = config.model,
            apiKey = "",
            temperature = config.temperature?.toString().orEmpty(),
            maxTokens = config.maxTokens?.toString().orEmpty(),
            timeoutSeconds = config.timeoutSeconds.toString(),
        )
    }

    MochiLazyCompactTitleScaffold(
        title = "AI 设置",
        modifier = modifier.fillMaxSize(),
        navigationIcon = { MochiBackButton(history = titleForRoute) },
    ) {
        item(key = "ai_privacy_notice") {
            NoticeSurface(
                title = "自带 API（BYOK）说明",
                body = "GitNote 不提供官方 AI 密钥、默认模型或共享额度。所有可选 AI 功能都使用你自行配置的 API，未配置时不会发起任何 AI 请求；项目简介、核心亮点、主要功能等基础资料完全不依赖 AI。\n\n" +
                    "API Key 仅保存在本机应用私有存储中，并使用 Android Keystore AES-GCM 加密；不会上传 GitNote 服务端、不会写入 URL、不会输出到日志，也不包含在任何缓存中。删除配置会同时清除本机保存的密钥。\n\n" +
                    "请注意：本地存储并非绝对安全，Root、调试、备份或设备被控制时仍可能被读取；请勿在公共设备保存长期密钥，并自行确认服务商的计费与隐私条款。",
            )
        }
        if (!configState.secureStorageAvailable || !configState.warning.isNullOrBlank()) {
            item(key = "ai_store_warning") {
                NoticeSurface(
                    title = "本地存储提示",
                    body = configState.warning ?: "当前设备无法使用加密存储，配置仅保留在本次运行内存中。",
                    warning = true,
                )
            }
        }
        item(key = "ai_templates_header") {
            Column(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "从模板新建（不含任何密钥或共享额度）",
                    style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.onSurface,
                )
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    AiTemplates.all.forEach { template ->
                        MochiButton(
                            onClick = { startNew(template.id) },
                            style = MochiButtonStyle.Tonal,
                        ) {
                            Text(template.label)
                        }
                    }
                }
                Text(
                    text = "模板只预填常见 Base URL 与模型名称，不会替你填写 Key，也不代表服务商赞助或推荐。",
                    style = MochiTheme.textStyles.labelSmall,
                    color = colors.onSurfaceVariant,
                )
            }
        }

        form?.let { currentForm ->
            item(key = "ai_form") {
                AiConfigFormCard(
                    form = currentForm,
                    editingName = currentForm.editingId?.let { id -> configState.configs.firstOrNull { it.id == id }?.name },
                    testState = testState,
                    formMessage = formMessage,
                    onChange = { updated ->
                        form = updated
                        vm.resetTest()
                        vm.clearFormMessage()
                    },
                    onTest = { vm.testConnection(form ?: currentForm) },
                    onSave = {
                        val saved = vm.save(form ?: currentForm)
                        if (saved != null) {
                            form = null
                            toast.show("已保存「${saved.displayName()}」并设为当前配置")
                        }
                    },
                    onCancel = {
                        form = null
                        vm.resetTest()
                        vm.clearFormMessage()
                    },
                )
            }
        }

        item(key = "ai_configs_header") {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "我的 AI 配置",
                    style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.onSurface,
                    modifier = Modifier.weight(1f),
                )
                if (form == null) {
                    MochiButton(onClick = { startNew() }, style = MochiButtonStyle.Filled) {
                        Text("新增配置")
                    }
                }
            }
        }

        if (configState.configs.isEmpty()) {
            item(key = "ai_empty") {
                NoticeSurface(
                    title = "尚未配置 AI 服务",
                    body = "当前无需配置即可完整阅读项目简介、核心亮点、主要功能、Star/Fork/语言/许可证、Release 与原生 README。\n\n" +
                        "配置自己的 API 后，可使用可选的 README AI 翻译等增强能力；所有结果仅作为辅助，原文始终可切换查看。",
                )
            }
        } else {
            items(configState.configs, key = { it.id }) { config ->
                val active = config.id == configState.activeConfig?.id
                AiConfigCard(
                    config = config,
                    active = active,
                    onSelect = {
                        if (!active) {
                            vm.setActive(config.id)
                            toast.show("已切换当前 AI 配置为「${config.displayName()}」")
                        }
                    },
                    onEdit = { startEdit(config) },
                    onDelete = { deleteTarget = config },
                )
            }
        }

        item(key = "ai_bottom_space") { Spacer(Modifier.height(40.dp)) }
    }

    deleteTarget?.let { target ->
        MochiDialog(
            visible = true,
            onDismissRequest = { deleteTarget = null },
            title = "删除 AI 配置？",
            message = "将删除「${target.displayName()}」及其本机保存的 API Key（${target.keyHint()}），不会影响 GitNote 服务端数据。已缓存的翻译结果也可能在下次清理缓存时移除。",
            actions = persistentListOf(
                MochiDialogAction(
                    label = "取消",
                    role = MochiDialogActionRole.Cancel,
                    onClick = { deleteTarget = null },
                ),
                MochiDialogAction(
                    label = "删除配置与密钥",
                    role = MochiDialogActionRole.Destructive,
                    onClick = {
                        val id = target.id
                        deleteTarget = null
                        vm.delete(id)
                        if (form?.editingId == id) form = null
                        toast.show("已删除配置并清除本机密钥")
                    },
                ),
            ),
        )
    }
}

@Composable
private fun AiConfigCard(
    config: AiModelConfig,
    active: Boolean,
    onSelect: () -> Unit,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
) {
    val colors = MochiTheme.colorScheme
    MochiSurface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 5.dp),
        shape = MochiRoundedRectangle(18.dp),
        color = if (active) colors.primaryContainer.copy(alpha = 0.45f) else colors.surfaceContainerLow,
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                MochiLucideIcon("sparkles", size = 18.dp, tint = colors.primary)
                Text(
                    text = config.displayName(),
                    style = MochiTheme.textStyles.body.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.onSurface,
                    modifier = Modifier.weight(1f),
                )
                if (active) {
                    TagPill(
                        text = "当前使用",
                        background = colors.primary,
                        contentColor = colors.onPrimary,
                    )
                }
            }
            ConfigLine("接口协议", AiProtocol.OPENAI_COMPATIBLE_LABEL)
            ConfigLine("模型", config.model)
            ConfigLine("Base URL", config.baseUrl)
            ConfigLine("API Key", config.keyHint())
            val params = buildList {
                config.temperature?.let { add("temperature=$it") }
                config.maxTokens?.let { add("max_tokens=$it") }
                add("timeout=${config.timeoutSeconds}s")
            }.joinToString(" · ")
            ConfigLine("参数", params)
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (!active) {
                    MochiButton(onClick = onSelect, style = MochiButtonStyle.Tonal) {
                        Text("设为当前")
                    }
                }
                MochiButton(onClick = onEdit, style = MochiButtonStyle.Tonal) {
                    Text("编辑")
                }
                MochiButton(onClick = onDelete, style = MochiButtonStyle.Tonal) {
                    Text("删除")
                }
            }
        }
    }
}

@Composable
private fun ConfigLine(label: String, value: String) {
    val colors = MochiTheme.colorScheme
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            text = label,
            style = MochiTheme.textStyles.labelSmall,
            color = colors.onSurfaceVariant,
        )
        Text(
            text = value,
            style = MochiTheme.textStyles.labelSmall,
            color = colors.onSurface,
            modifier = Modifier.weight(1f),
        )
    }
}

@Composable
private fun AiConfigFormCard(
    form: AiFormState,
    editingName: String?,
    testState: AiTestUiState,
    formMessage: String,
    onChange: (AiFormState) -> Unit,
    onTest: () -> Unit,
    onSave: () -> Unit,
    onCancel: () -> Unit,
) {
    val colors = MochiTheme.colorScheme
    MochiSurface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp),
        shape = MochiRoundedRectangle(20.dp),
        color = colors.surfaceContainerLow,
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = if (form.editingId != null) "编辑配置${editingName?.let { "：$it" } ?: ""}" else "新增 AI 配置",
                style = MochiTheme.textStyles.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                color = colors.onSurface,
            )
            FormField(label = "接口协议", placeholder = "", value = AiProtocol.OPENAI_COMPATIBLE_LABEL, onChange = {})
            FormField(
                label = "配置名称（可选）",
                placeholder = "例如：我的 DeepSeek",
                value = form.name,
                onChange = { onChange(form.copy(name = it)) },
            )
            FormField(
                label = "API Base URL",
                placeholder = "https://api.deepseek.com/v1",
                value = form.baseUrl,
                onChange = { onChange(form.copy(baseUrl = it)) },
            )
            FormField(
                label = "模型名称",
                placeholder = "例如 deepseek-chat / gpt-4o-mini",
                value = form.model,
                onChange = { onChange(form.copy(model = it)) },
            )
            Text(
                text = "API Key${if (form.editingId != null) "（留空保持已保存的 Key）" else ""}",
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
            )
            MochiTextField(
                value = form.apiKey,
                onValueChange = { onChange(form.copy(apiKey = it.take(256))) },
                placeholder = if (form.editingId != null) "留空保持已保存的 Key" else "粘贴你的 API Key",
                singleLine = true,
                secure = true,
                enabled = !testState.testing,
            )
            Text(
                text = "密钥只保存在本机加密存储，并直接发送给你填写的 API 地址；不会上传 GitNote 服务端。",
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
            )
            FormField(
                label = "temperature（可选，0~2）",
                placeholder = "例如 0.3（可留空）",
                value = form.temperature,
                onChange = { onChange(form.copy(temperature = it)) },
            )
            FormField(
                label = "max_tokens（可选，16~8192）",
                placeholder = "例如 1024（可留空）",
                value = form.maxTokens,
                onChange = { onChange(form.copy(maxTokens = it)) },
            )
            FormField(
                label = "超时时间（秒，5~120）",
                placeholder = "35",
                value = form.timeoutSeconds,
                onChange = { onChange(form.copy(timeoutSeconds = it)) },
            )
            if (formMessage.isNotBlank()) {
                Text(
                    text = formMessage,
                    style = MochiTheme.textStyles.labelSmall,
                    color = colors.error,
                )
            }
            if (testState.testing || testState.success != null) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(MochiRoundedRectangle(12.dp))
                        .background(
                            if (testState.success == false) colors.error.copy(alpha = 0.10f) else colors.primary.copy(alpha = 0.10f),
                        )
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = if (testState.testing) "正在测试连接…" else testState.message,
                        style = MochiTheme.textStyles.labelSmall.copy(fontWeight = FontWeight.Medium),
                        color = if (testState.success == false) colors.error else colors.onSurface,
                    )
                    if (testState.detail.isNotBlank() && !testState.testing) {
                        Text(
                            text = testState.detail,
                            style = MochiTheme.textStyles.labelSmall,
                            color = colors.onSurfaceVariant,
                        )
                    }
                }
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                MochiButton(
                    onClick = onTest,
                    style = MochiButtonStyle.Tonal,
                    enabled = !testState.testing,
                    modifier = Modifier.weight(1f),
                ) {
                    Text(if (testState.testing) "测试中…" else "测试连接", maxLines = 1)
                }
                MochiButton(
                    onClick = onSave,
                    style = MochiButtonStyle.Filled,
                    enabled = !testState.testing,
                    modifier = Modifier.weight(1f),
                ) {
                    Text("保存配置", maxLines = 1)
                }
            }
            MochiButton(
                onClick = onCancel,
                style = MochiButtonStyle.Tonal,
                enabled = !testState.testing,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text("取消")
            }
            Text(
                text = "服务商会根据你所在地区与账户状态返回错误；GitNote 会根据 HTTP 状态与错误内容区分密钥错误、模型不存在、额度不足、HTTP 429、网络异常、超时与接口不兼容，但不会代替你扣除或估算真实账单。",
                style = MochiTheme.textStyles.labelSmall,
                color = colors.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun FormField(
    label: String,
    placeholder: String,
    value: String,
    onChange: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Text(
            text = label,
            style = MochiTheme.textStyles.labelSmall,
            color = MochiTheme.colorScheme.onSurfaceVariant,
        )
        MochiTextField(
            value = value,
            onValueChange = { onChange(it.take(512)) },
            placeholder = placeholder,
            singleLine = true,
        )
    }
}

@Composable
private fun NoticeSurface(
    title: String,
    body: String,
    warning: Boolean = false,
) {
    val colors = MochiTheme.colorScheme
    MochiSurface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp),
        shape = MochiRoundedRectangle(18.dp),
        color = if (warning) colors.error.copy(alpha = 0.10f) else colors.surfaceContainerLow,
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = title,
                style = MochiTheme.textStyles.subhead.copy(fontWeight = FontWeight.SemiBold),
                color = if (warning) colors.error else colors.onSurface,
            )
            Text(
                text = body,
                style = MochiTheme.textStyles.footnote.copy(lineHeight = 20.sp),
                color = colors.onSurfaceVariant,
            )
        }
    }
}
