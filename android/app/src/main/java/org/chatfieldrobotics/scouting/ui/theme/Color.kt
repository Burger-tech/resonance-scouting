package org.chatfieldrobotics.scouting.ui.theme

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color

/**
 * Higher contrast for bright venues: darker surfaces, lighter secondary text and
 * clearer edges. Saved in Settings; reading it inside a composable redraws on change.
 */
object Contrast {
    var high by mutableStateOf(false)
}

private fun pick(normal: Long, high: Long) = Color(if (Contrast.high) high else normal)

// Team palette from chatfieldrobotics.org (black, Chatfield red, silver), shared
// with the web dashboard (web/src/styles.css).
val ResonanceBlack get() = pick(0xFF0D0E11, 0xFF000000)
val ResonanceBlackSoft get() = pick(0xFF131417, 0xFF050506)
val ResonanceCard get() = pick(0xFF191B20, 0xFF101114)
val ResonanceCardHover get() = pick(0xFF23262C, 0xFF1C1E23)
/** Dividers and card edges. */
val ResonanceLine get() = pick(0xFF30323A, 0xFF5A5E68)
/** Edges of things to tap (ratings, chips, fields): at least 3:1 against cards. */
val ResonanceControlLine get() = pick(0xFF626875, 0xFF9AA0AC)

/** Brand red for fills: primary buttons and the main tab. */
val ResonanceBrand = Color(0xFFD82B39)
val ResonanceBrandDeep = Color(0xFF6E0B12)
/** Lighter red for text and outlines on dark backgrounds (readable contrast). */
val ResonanceAccent = Color(0xFFFF646E)
val ResonanceAccentDark = Color(0xFF351B22)

val ResonanceSilver get() = pick(0xFFC3C8D1, 0xFFE4E7EC)
val ResonanceText get() = pick(0xFFF3F4F5, 0xFFFFFFFF)
val ResonanceMuted get() = pick(0xFF9CA2AF, 0xFFC9CDD5)
val ResonanceWarning = Color(0xFFF4B958)
val ResonanceSuccess = Color(0xFF6EE7B7)
val ResonanceError = Color(0xFFFF7B7B)
val RedAlliance = Color(0xFFFF6B6B)
val BlueAlliance = Color(0xFF6CA0DC)

// Chart series, same as the web dashboard (--series-auto / --series-teleop).
val SeriesAuto = Color(0xFF60AAFF)
val SeriesTeleop = Color(0xFFFF5964)
