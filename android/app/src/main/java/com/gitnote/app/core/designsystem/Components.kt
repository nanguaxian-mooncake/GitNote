package com.gitnote.app.core.designsystem

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.CornerBasedShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import com.gitnote.app.core.common.TextFormat
import com.gitnote.app.core.model.CardDto
import ui.feice.mochi.basic.MochiButton
import ui.feice.mochi.basic.MochiEmptyState
import ui.feice.mochi.basic.MochiSurface
import ui.feice.mochi.basic.Text
import ui.feice.mochi.icons.MochiLucideIcon
import ui.feice.mochi.navigation.mochiNavSharedElement
import ui.feice.mochi.navigation.mochiNavSource
import ui.feice.mochi.shape.MochiCapsule
import ui.feice.mochi.shape.MochiRoundedRectangle
import ui.feice.mochi.theme.MochiTheme

private val CoverPalettes: List<Pair<Color, Color>> = listOf(
    Color(0xFF355C7D) to Color(0xFF6C5B7B),
    Color(0xFF2B5876) to Color(0xFF4E4376),
    Color(0xFF0B7285) to Color(0xFF2F9E44),
    Color(0xFF5F3DC4) to Color(0xFF1098AD),
    Color(0xFFC2255C) to Color(0xFFF08C00),
    Color(0xFF2B8A3E) to Color(0xFF66A80F),
    Color(0xFF862E9C) to Color(0xFFE64980),
    Color(0xFF1864AB) to Color(0xFF0C8599),
    Color(0xFFD9480F) to Color(0xFFE67700),
    Color(0xFF364FC7) to Color(0xFF7048E8),
)

fun paletteFor(seed: String): Pair<Color, Color> {
    val index = ((seed.hashCode() * 31) and 0x7fffffff) % CoverPalettes.size
    return CoverPalettes[index]
}

fun cardCoverAspect(card: CardDto): Float {
    val generated = card.cover?.storageMode == "generated" || card.cover == null
    if (generated) {
        val variants = floatArrayOf(1.26f, 1.4f, 1.5f)
        return variants[(card.repoId.hashCode() and 0x7fffffff) % variants.size]
    }
    return TextFormat.clampCoverAspect(card.cover?.aspectRatio)
}

@Composable
fun GeneratedCover(
    seed: String,
    label: String,
    modifier: Modifier = Modifier,
    shape: Shape = MochiRoundedRectangle(20.dp),
) {
    val (colorA, colorB) = remember(seed) { paletteFor(seed) }
    val initial = remember(label) {
        val cleaned = label.trim().removePrefix("@").substringAfter("/").ifBlank { label.trim() }
        cleaned.take(2).uppercase().ifBlank { "GN" }
    }
    Box(
        modifier = modifier
            .clip(shape)
            .background(Brush.linearGradient(listOf(colorA, colorB))),
        contentAlignment = Alignment.Center,
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val minSide = size.minDimension
            drawCircle(
                color = Color.White.copy(alpha = 0.16f),
                radius = minSide * 0.55f,
                center = Offset(size.width * 0.92f, size.height * 0.08f),
            )
            drawCircle(
                color = Color.White.copy(alpha = 0.10f),
                radius = minSide * 0.4f,
                center = Offset(size.width * 0.08f, size.height * 0.95f),
            )
            drawCircle(
                color = Color.Black.copy(alpha = 0.08f),
                radius = minSide * 0.28f,
                center = Offset(size.width * 0.25f, size.height * 0.2f),
            )
        }
        Text(
            text = initial,
            color = Color.White.copy(alpha = 0.92f),
            style = androidx.compose.ui.text.TextStyle(
                fontSize = 30.sp,
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center,
            ),
        )
    }
}

@Composable
fun RepoCover(
    card: CardDto,
    modifier: Modifier = Modifier,
    shape: CornerBasedShape = RoundedCornerShape(20.dp),
    sharedElement: Boolean = true,
) {
    val container = LocalAppContainer.current
    val imageUrl = container.repository.resolveImageUrl(card.cover?.url)
    val sharedModifier = if (sharedElement) {
        Modifier.mochiNavSharedElement(key = "cover_${card.repoId}", shape = shape)
    } else {
        Modifier
    }
    Box(
        modifier = modifier
            .then(sharedModifier)
            .clip(shape),
    ) {
        GeneratedCover(
            seed = "${card.repoId}|${card.fullName}",
            label = card.fullName,
            modifier = Modifier.matchParentSize(),
            shape = shape,
        )
        val backendGenerated = card.cover?.storageMode == "generated" || card.cover?.url?.startsWith("/v1/covers/") == true
        if (!backendGenerated && !imageUrl.isNullOrBlank()) {
            AsyncImage(
                model = imageUrl,
                contentDescription = card.titleZh,
                modifier = Modifier.matchParentSize(),
                contentScale = ContentScale.Crop,
            )
        }
    }
}

@Composable
fun RepoCard(
    card: CardDto,
    onClick: () -> Unit,
    onHide: (() -> Unit)? = null,
    onRemoveBookmark: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
    sharedElement: Boolean = true,
) {
    val colors = MochiTheme.colorScheme
    val coverShape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp)
    val sourceModifier = if (sharedElement) {
        Modifier.mochiNavSource("card_${card.repoId}", 20.dp, colors.surfaceContainerLow)
    } else {
        Modifier
    }
    MochiSurface(
        modifier = modifier
            .fillMaxWidth()
            .then(sourceModifier),
        shape = MochiRoundedRectangle(20.dp),
        color = colors.surfaceContainerLow,
        onClick = onClick,
    ) {
        Column {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .aspectRatio(cardCoverAspect(card)),
            ) {
                RepoCover(
                    card = card,
                    modifier = Modifier.fillMaxSize(),
                    shape = coverShape,
                    sharedElement = sharedElement,
                )
                Text(
                    text = card.category,
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .padding(8.dp)
                        .background(Color.Black.copy(alpha = 0.38f), MochiCapsule)
                        .padding(horizontal = 8.dp, vertical = 3.dp),
                    style = MochiTheme.textStyles.labelSmall,
                    color = Color.White,
                    maxLines = 1,
                )
                if (onHide != null) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .padding(6.dp)
                            .size(28.dp)
                            .clip(CircleShape)
                            .background(Color.Black.copy(alpha = 0.36f))
                            .clickable(onClick = onHide),
                        contentAlignment = Alignment.Center,
                    ) {
                        MochiLucideIcon("eye-off", size = 15.dp, tint = Color.White, contentDescription = "不感兴趣")
                    }
                }
                if (onRemoveBookmark != null) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .padding(6.dp)
                            .size(28.dp)
                            .clip(CircleShape)
                            .background(Color.Black.copy(alpha = 0.36f))
                            .clickable(onClick = onRemoveBookmark),
                        contentAlignment = Alignment.Center,
                    ) {
                        MochiLucideIcon("bookmark", size = 15.dp, tint = Color.White, contentDescription = "取消收藏")
                    }
                }
                if (card.imagesCount > 1) {
                    Text(
                        text = "${card.imagesCount} 图",
                        modifier = Modifier
                            .align(Alignment.BottomEnd)
                            .padding(8.dp)
                            .background(Color.Black.copy(alpha = 0.42f), MochiCapsule)
                            .padding(horizontal = 7.dp, vertical = 2.dp),
                        style = MochiTheme.textStyles.labelSmall,
                        color = Color.White,
                    )
                }
            }
            Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 9.dp)) {
                Text(
                    text = card.titleZh,
                    style = MochiTheme.textStyles.titleMedium,
                    color = colors.onSurface,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                if (card.taglineZh.isNotBlank()) {
                    Spacer(Modifier.height(3.dp))
                    Text(
                        text = card.taglineZh,
                        style = MochiTheme.textStyles.footnote,
                        color = colors.onSurfaceVariant,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Spacer(Modifier.height(7.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    MochiLucideIcon("star", size = 13.dp, tint = colors.onSurfaceVariant)
                    Text(
                        text = TextFormat.compactCount(card.stars),
                        style = MochiTheme.textStyles.footnote,
                        color = colors.onSurfaceVariant,
                    )
                    Spacer(Modifier.weight(1f))
                    card.language?.let { language ->
                        Text(
                            text = TextFormat.languageLabel(language),
                            style = MochiTheme.textStyles.footnote,
                            color = colors.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun RepoRow(
    card: CardDto,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    trailing: (@Composable () -> Unit)? = null,
    showSharedElement: Boolean = true,
) {
    val colors = MochiTheme.colorScheme
    MochiSurface(
        modifier = modifier
            .fillMaxWidth()
            .then(if (showSharedElement) Modifier.mochiNavSource("card_${card.repoId}", 20.dp, colors.surfaceContainerLow) else Modifier),
        shape = MochiRoundedRectangle(20.dp),
        color = colors.surfaceContainerLow,
        onClick = onClick,
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            RepoCover(
                card = card,
                modifier = Modifier.width(96.dp).height(72.dp),
                shape = MochiRoundedRectangle(14.dp),
                sharedElement = showSharedElement,
            )
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = card.titleZh,
                    style = MochiTheme.textStyles.body.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.onSurface,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(2.dp))
                Text(
                    text = card.fullName,
                    style = MochiTheme.textStyles.footnote,
                    color = colors.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(6.dp))
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = card.category,
                        style = MochiTheme.textStyles.labelSmall,
                        color = colors.primary,
                        maxLines = 1,
                    )
                    MochiLucideIcon("star", size = 12.dp, tint = colors.onSurfaceVariant)
                    Text(
                        text = TextFormat.compactCount(card.stars),
                        style = MochiTheme.textStyles.labelSmall,
                        color = colors.onSurfaceVariant,
                    )
                    card.language?.let {
                        Text(
                            text = TextFormat.languageLabel(it),
                            style = MochiTheme.textStyles.labelSmall,
                            color = colors.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
            trailing?.invoke()
        }
    }
}

@Composable
fun SkeletonBox(
    modifier: Modifier = Modifier,
    shape: Shape = MochiRoundedRectangle(12.dp),
) {
    val colors = MochiTheme.colorScheme
    val transition = rememberInfiniteTransition(label = "skeleton")
    val alpha by transition.animateFloat(
        initialValue = 0.45f,
        targetValue = 0.85f,
        animationSpec = infiniteRepeatable(tween(850), RepeatMode.Reverse),
        label = "skeleton-alpha",
    )
    Box(
        modifier = modifier
            .alpha(alpha)
            .clip(shape)
            .background(colors.surfaceContainerHigh),
    )
}

@Composable
fun RepoCardSkeleton(
    aspect: Float,
    modifier: Modifier = Modifier,
) {
    val colors = MochiTheme.colorScheme
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(MochiRoundedRectangle(20.dp))
            .background(colors.surfaceContainerLow),
    ) {
        SkeletonBox(
            modifier = Modifier.fillMaxWidth().aspectRatio(aspect),
            shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
        )
        Column(modifier = Modifier.padding(11.dp)) {
            SkeletonBox(modifier = Modifier.fillMaxWidth().height(16.dp))
            Spacer(Modifier.height(8.dp))
            SkeletonBox(modifier = Modifier.fillMaxWidth(0.9f).height(16.dp))
            Spacer(Modifier.height(10.dp))
            SkeletonBox(modifier = Modifier.fillMaxWidth(0.75f).height(12.dp))
            Spacer(Modifier.height(6.dp))
            SkeletonBox(modifier = Modifier.fillMaxWidth(0.55f).height(12.dp))
            Spacer(Modifier.height(12.dp))
            SkeletonBox(modifier = Modifier.width(64.dp).height(12.dp))
        }
    }
}

@Composable
fun ErrorState(
    message: String,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
    title: String = "加载失败",
) {
    Box(modifier = modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
        MochiEmptyState(
            title = title,
            message = message,
            icon = { MochiLucideIcon("wifi-off", size = 40.dp) },
            action = {
                MochiButton(onClick = onRetry) { Text("重试") }
            },
        )
    }
}

@Composable
fun EmptyStateView(
    title: String,
    message: String? = null,
    iconName: String = "sparkles",
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    Box(modifier = modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
        MochiEmptyState(
            title = title,
            message = message,
            icon = { MochiLucideIcon(iconName, size = 40.dp) },
            action = if (actionLabel != null && onAction != null) {
                { MochiButton(onClick = onAction) { Text(actionLabel) } }
            } else {
                null
            },
        )
    }
}

@Composable
fun TagPill(
    text: String,
    modifier: Modifier = Modifier,
    background: Color? = null,
    contentColor: Color? = null,
) {
    val colors = MochiTheme.colorScheme
    Text(
        text = text,
        modifier = modifier
            .clip(MochiCapsule)
            .background(background ?: colors.surfaceContainerHigh)
            .padding(horizontal = 9.dp, vertical = 4.dp),
        style = MochiTheme.textStyles.labelSmall,
        color = contentColor ?: colors.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
}

@Composable
fun OfflineCacheBadge(modifier: Modifier = Modifier) {
    val colors = MochiTheme.colorScheme
    Row(
        modifier = modifier
            .clip(MochiCapsule)
            .background(colors.tertiary.copy(alpha = 0.16f))
            .padding(horizontal = 10.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        MochiLucideIcon("wifi-off", size = 13.dp, tint = colors.onSurfaceVariant)
        Text(
            text = "离线缓存",
            style = MochiTheme.textStyles.labelSmall,
            color = colors.onSurfaceVariant,
        )
    }
}

@Composable
fun SectionTitle(
    title: String,
    modifier: Modifier = Modifier,
    trailing: (@Composable () -> Unit)? = null,
) {
    val colors = MochiTheme.colorScheme
    Row(
        modifier = modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = title,
            style = MochiTheme.textStyles.titleMedium.copy(fontWeight = FontWeight.SemiBold),
            color = colors.onSurface,
        )
        Spacer(Modifier.weight(1f))
        trailing?.invoke()
    }
}

@Composable
fun MetaDot() {
    Text(
        text = "·",
        style = MochiTheme.textStyles.footnote,
        color = MochiTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
fun IconBadge(
    iconName: String,
    modifier: Modifier = Modifier,
    size: Dp = 16.dp,
    tint: Color = MochiTheme.colorScheme.onSurfaceVariant,
    contentDescription: String? = null,
) {
    MochiLucideIcon(iconName, modifier = modifier, size = size, tint = tint, contentDescription = contentDescription)
}
