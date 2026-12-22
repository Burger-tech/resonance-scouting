package org.chatfieldrobotics.scouting.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

private fun resonanceColorScheme() = darkColorScheme(
    primary = ResonanceBrand,
    onPrimary = Color.White,
    primaryContainer = ResonanceAccentDark,
    onPrimaryContainer = ResonanceText,
    secondary = ResonanceSilver,
    onSecondary = ResonanceBlack,
    secondaryContainer = ResonanceCardHover,
    onSecondaryContainer = ResonanceText,
    tertiary = ResonanceWarning,
    onTertiary = ResonanceBlack,
    background = ResonanceBlack,
    onBackground = ResonanceText,
    surface = ResonanceCard,
    onSurface = ResonanceText,
    surfaceVariant = ResonanceCardHover,
    onSurfaceVariant = ResonanceSilver,
    outline = ResonanceLine,
    outlineVariant = ResonanceAccentDark,
    error = ResonanceError,
    onError = Color.White,
)

private val ResonanceShapes = Shapes(
    extraSmall = RoundedCornerShape(4.dp),
    small = RoundedCornerShape(6.dp),
    medium = RoundedCornerShape(8.dp),
    large = RoundedCornerShape(10.dp),
    extraLarge = RoundedCornerShape(14.dp),
)

@Composable
fun ScoutingTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = resonanceColorScheme(),
        typography = Typography,
        shapes = ResonanceShapes,
        content = content,
    )
}
