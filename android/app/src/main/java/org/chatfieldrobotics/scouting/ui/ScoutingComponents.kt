package org.chatfieldrobotics.scouting.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.IconButton
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.semantics.heading
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Build
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Star
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.chatfieldrobotics.scouting.R
import org.chatfieldrobotics.scouting.data.MatchScoutingMode
import org.chatfieldrobotics.scouting.data.SyncStatus
import org.chatfieldrobotics.scouting.ui.theme.DisplayFont
import org.chatfieldrobotics.scouting.ui.theme.ResonanceAccent
import org.chatfieldrobotics.scouting.ui.theme.ResonanceAccentDark
import org.chatfieldrobotics.scouting.ui.theme.ResonanceBlack
import org.chatfieldrobotics.scouting.ui.theme.ResonanceBrand
import org.chatfieldrobotics.scouting.ui.theme.ResonanceCardHover
import org.chatfieldrobotics.scouting.ui.theme.ResonanceError
import org.chatfieldrobotics.scouting.ui.theme.ResonanceWarning
import org.chatfieldrobotics.scouting.ui.theme.ResonanceBlackSoft
import org.chatfieldrobotics.scouting.ui.theme.ResonanceCard
import org.chatfieldrobotics.scouting.ui.theme.ResonanceLine
import org.chatfieldrobotics.scouting.ui.theme.ResonanceControlLine
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.platform.LocalView
import org.chatfieldrobotics.scouting.ui.theme.ResonanceMuted
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSilver
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSuccess
import org.chatfieldrobotics.scouting.ui.theme.ResonanceText
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.foundation.layout.heightIn
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.runtime.getValue
import androidx.compose.foundation.ScrollState
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType

object ScoutingRoutes {
    const val HOME = "home"
    const val MATCH = "matchScoring"
    const val STATS = "stats"
    const val TEAM = "team/{number}"
    fun team(number: String) = "team/${android.net.Uri.encode(number)}"
    const val PIT = "pitScouting"
    const val SETTINGS = "settings"
}

@Immutable
data class NavDestination(
    val route: String,
    val label: String,
)

@Immutable
data class StatItem(
    val label: String,
    val value: String,
    val icon: Int,
    val accent: Color,
)

val primaryDestinations = listOf(
    NavDestination(ScoutingRoutes.HOME, "Overview"),
    NavDestination(ScoutingRoutes.MATCH, "Scout"),
    NavDestination(ScoutingRoutes.STATS, "Teams"),
    NavDestination(ScoutingRoutes.PIT, "Pit"),
)

/**
 * The tabs for the team's match scouting mode. When Parallax scouts matches,
 * people do pit scouting, so Pit takes Scout's place (Scout stays reachable
 * from Overview as a backup).
 */
fun destinationsFor(mode: MatchScoutingMode): List<NavDestination> =
    if (mode == MatchScoutingMode.AI) primaryDestinations.filter { it.route != ScoutingRoutes.MATCH } else primaryDestinations

/** The tab drawn as the main action. */
fun mainRoute(mode: MatchScoutingMode): String = if (mode == MatchScoutingMode.AI) ScoutingRoutes.PIT else ScoutingRoutes.MATCH

/** Phones get a bottom tab bar; tablets keep the tabs under the header. */
const val COMPACT_WIDTH_DP = 600

@Composable
fun ScoutingBackdrop(modifier: Modifier = Modifier, content: @Composable BoxScope.() -> Unit) {
    Box(
        modifier = modifier
            .fillMaxSize()
            .background(ResonanceBlack),
        content = content,
    )
}

@Composable
fun ScoutingTopBar(
    currentRoute: String,
    onNavigate: (String) -> Unit,
    sync: SyncStatus,
    teamNumber: String,
    updateAvailable: Boolean,
    showTabs: Boolean,
    /** Scouting: shrink the brand to a small mark so the form gets the screen. */
    minimal: Boolean = false,
    mode: MatchScoutingMode = MatchScoutingMode.BOTH,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(ResonanceBlack)
            .statusBarsPadding()
            .drawBehind {
                drawLine(
                    color = ResonanceLine,
                    start = Offset(0f, size.height),
                    end = Offset(size.width, size.height),
                    strokeWidth = 1.dp.toPx(),
                )
            },
    ) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val inlineTabs = showTabs && maxWidth >= 1000.dp * LocalDensity.current.fontScale.coerceAtLeast(1f)
            val compactSync = maxWidth < 400.dp && !minimal
            val vertical = if (minimal) 2.dp else 8.dp
            Column {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 16.dp, end = 8.dp, top = vertical, bottom = vertical),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    BrandLockup(
                        modifier = if (inlineTabs) Modifier else Modifier.weight(1f),
                        compact = minimal && !inlineTabs,
                    )
                    if (inlineTabs) {
                        NavigationTabs(currentRoute, onNavigate, destinationsFor(mode), Modifier.weight(1f))
                    }
                    Spacer(Modifier.width(8.dp))
                    if (showTabs && teamNumber.isNotBlank()) {
                        TeamTag(teamNumber)
                        Spacer(Modifier.width(4.dp))
                    }
                    SyncChip(sync, compact = compactSync, onClick = { onNavigate(ScoutingRoutes.SETTINGS) })
                    SettingsLink(attention = updateAvailable, onClick = { onNavigate(ScoutingRoutes.SETTINGS) })
                }
                if (showTabs && !inlineTabs) {
                    NavigationTabs(currentRoute, onNavigate, destinationsFor(mode))
                }
            }
        }
    }
}

@Composable
fun BrandBadge(size: Dp = 40.dp) {
    Image(
        painter = painterResource(R.drawable.scouting_logo),
        contentDescription = null,
        modifier = Modifier.size(size),
    )
}

/** Phone navigation: the main action (Scout, or Pit when the AI scouts matches) sits under the thumb. */
@Composable
fun ScoutingBottomBar(currentRoute: String, onNavigate: (String) -> Unit, mode: MatchScoutingMode = MatchScoutingMode.BOTH) {
    val order = if (mode == MatchScoutingMode.AI) {
        listOf(ScoutingRoutes.HOME, ScoutingRoutes.PIT, ScoutingRoutes.STATS)
    } else {
        listOf(ScoutingRoutes.HOME, ScoutingRoutes.STATS, ScoutingRoutes.MATCH, ScoutingRoutes.PIT)
    }
    val main = mainRoute(mode)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(ResonanceBlack)
            .drawBehind {
                drawLine(ResonanceLine, Offset(0f, 0f), Offset(size.width, 0f), 1.dp.toPx())
            }
            .navigationBarsPadding()
            .padding(horizontal = 8.dp, vertical = 6.dp)
            .selectableGroup(),
    ) {
        order.forEach { route ->
            val destination = primaryDestinations.first { it.route == route }
            val selected = currentRoute == route
            val isScout = route == main
            Column(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(10.dp))
                    .selectable(selected = selected, role = Role.Tab, onClick = { onNavigate(route) })
                    .padding(vertical = 4.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(
                    modifier = Modifier
                        .width(52.dp)
                        .height(30.dp)
                        .clip(RoundedCornerShape(15.dp))
                        .background(
                            when {
                                isScout -> ResonanceBrand
                                selected -> ResonanceAccentDark
                                else -> Color.Transparent
                            },
                        ),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = navIcon(route),
                        contentDescription = null,
                        tint = when {
                            isScout -> Color.White
                            selected -> ResonanceAccent
                            else -> ResonanceMuted
                        },
                        modifier = Modifier.size(20.dp),
                    )
                }
                Spacer(Modifier.height(2.dp))
                Text(
                    text = destination.label,
                    color = if (selected) ResonanceText else ResonanceMuted,
                    style = MaterialTheme.typography.labelSmall,
                )
            }
        }
    }
}

@Composable
private fun NavigationTabs(
    currentRoute: String,
    onNavigate: (String) -> Unit,
    destinations: List<NavDestination>,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 12.dp, vertical = 2.dp)
            .selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        destinations.forEach { destination ->
            NavTab(
                label = destination.label,
                icon = navIcon(destination.route),
                selected = currentRoute == destination.route,
                onClick = { onNavigate(destination.route) },
            )
        }
    }
}

private fun navIcon(route: String): ImageVector = when (route) {
    ScoutingRoutes.HOME -> Icons.Outlined.Home
    ScoutingRoutes.MATCH -> Icons.Outlined.Edit
    ScoutingRoutes.STATS -> Icons.Outlined.Star
    else -> Icons.Outlined.Build
}

@Composable
private fun NavTab(
    label: String,
    icon: ImageVector,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val color = if (selected) ResonanceAccent else ResonanceSilver
    Row(
        modifier = Modifier
            .heightIn(min = 48.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(if (selected) ResonanceAccentDark else Color.Transparent)
            .selectable(selected = selected, role = Role.Tab, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = color, modifier = Modifier.size(19.dp))
        Spacer(Modifier.width(8.dp))
        Text(label, color = color, style = MaterialTheme.typography.labelLarge)
    }
}

/** Sync state in a few words: where reports stand right now. */
fun syncLabel(sync: SyncStatus): Pair<String, Color> = when (sync.state) {
    SyncStatus.State.OFFLINE -> when {
        sync.pending > 0 -> "On tablet · ${sync.pending}"
        sync.lastSync != null -> "All copied"
        else -> "On tablet"
    } to ResonanceMuted
    SyncStatus.State.SYNCING -> "Syncing…" to ResonanceWarning
    SyncStatus.State.SYNCED -> (if (sync.overUsb) "Synced over USB" else "Synced") to ResonanceSuccess
    SyncStatus.State.ERROR -> (if (sync.pending > 0) "${sync.pending} waiting" else "Sync issue") to ResonanceError
    SyncStatus.State.NEEDS_TEAM -> "Waiting for team" to ResonanceWarning
    SyncStatus.State.IDLE -> (if (sync.pending > 0) "${sync.pending} waiting" else "Connecting…") to ResonanceMuted
}

/** The logo tile plus "RESONANCE SCOUTING" on one line. */
@Composable
fun BrandLockup(
    modifier: Modifier = Modifier,
    badge: Dp = 36.dp,
    fontSize: TextUnit = 21.sp,
    /** Just a small mark, no name. */
    compact: Boolean = false,
) {
    val size by animateDpAsState(if (compact) 24.dp else badge, label = "brandBadge")
    Row(modifier = modifier, verticalAlignment = Alignment.CenterVertically) {
        BrandBadge(size = size)
        AnimatedVisibility(
            visible = !compact,
            enter = fadeIn() + expandHorizontally(expandFrom = Alignment.Start),
            exit = fadeOut() + shrinkHorizontally(shrinkTowards = Alignment.Start),
        ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
        Spacer(Modifier.width(10.dp))
        Text(
            text = buildAnnotatedString {
                append("RESONANCE ")
                withStyle(SpanStyle(color = ResonanceMuted)) { append("SCOUTING") }
            },
            color = ResonanceText,
            fontFamily = DisplayFont,
            fontWeight = FontWeight.Bold,
            fontSize = fontSize,
            lineHeight = fontSize * 1.15f,
            letterSpacing = 0.6.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        }
        }
    }
}

@Composable
private fun TeamTag(teamNumber: String) {
    Text(
        text = "FRC $teamNumber",
        color = ResonanceSilver,
        style = MaterialTheme.typography.labelMedium,
        maxLines = 1,
        modifier = Modifier
            .border(1.dp, ResonanceLine, RoundedCornerShape(14.dp))
            .padding(horizontal = 10.dp, vertical = 5.dp),
    )
}

/** Sync state; on phones only the dot (plus a count when reports are waiting) to leave room for the name. */
@Composable
private fun SyncChip(sync: SyncStatus, compact: Boolean, onClick: () -> Unit) {
    val (label, color) = syncLabel(sync)
    val shown = when {
        !compact -> label
        sync.pending > 0 -> "${sync.pending}"
        else -> null
    }
    Row(
        modifier = Modifier
            .heightIn(min = 40.dp)
            .clip(RoundedCornerShape(20.dp))
            .clickable(role = Role.Button, onClickLabel = "Sync settings", onClick = onClick)
            .semantics { contentDescription = "Sync: $label" }
            .padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(8.dp).background(color, CircleShape))
        if (shown != null) {
            Spacer(Modifier.width(6.dp))
            Text(text = shown, color = ResonanceSilver, style = MaterialTheme.typography.labelMedium, maxLines = 1)
        }
    }
}

@Composable
private fun SettingsLink(attention: Boolean, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .size(40.dp)
            .clip(RoundedCornerShape(8.dp))
            .clickable(role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            imageVector = Icons.Outlined.Settings,
            contentDescription = if (attention) "Settings, update available" else "Settings",
            tint = ResonanceSilver,
            modifier = Modifier.size(22.dp),
        )
        if (attention) {
            Box(
                Modifier
                    .align(Alignment.TopEnd)
                    .padding(7.dp)
                    .size(9.dp)
                    .background(ResonanceWarning, CircleShape)
                    .border(2.dp, ResonanceBlack, CircleShape),
            )
        }
    }
}

@Composable
fun ScrollPage(
    modifier: Modifier = Modifier,
    maxWidth: Dp = 1180.dp,
    scrollState: ScrollState = rememberScrollState(),
    content: @Composable ColumnScope.() -> Unit,
) {
    // The whole width scrolls, margins included, so a drag anywhere on a wide tablet moves the page.
    Box(modifier.fillMaxSize().verticalScroll(scrollState), contentAlignment = Alignment.TopCenter) {
        Column(
            modifier = Modifier
                .widthIn(max = maxWidth)
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 16.dp),
            content = content,
        )
    }
}

@Composable
fun PageColumn(
    modifier: Modifier = Modifier,
    maxWidth: Dp = 1180.dp,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(
        modifier = modifier
            .widthIn(max = maxWidth)
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 16.dp),
        content = content,
    )
}

@Composable
fun PageHeading(
    title: String,
    subtitle: String? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
) {
    Column(Modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = title,
                style = MaterialTheme.typography.headlineLarge,
                color = ResonanceText,
                modifier = Modifier.weight(1f).semantics { heading() },
            )
            if (trailing != null) {
                Spacer(Modifier.width(10.dp))
                Row(verticalAlignment = Alignment.CenterVertically, content = trailing)
            }
        }
        if (subtitle != null) {
            Spacer(Modifier.height(4.dp))
            Text(subtitle, color = ResonanceMuted, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.widthIn(max = 820.dp))
        }
    }
}

@Composable
fun SectionHeading(
    title: String,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    action: (@Composable RowScope.() -> Unit)? = null,
) {
    Row(
        modifier = modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Top,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                color = ResonanceText,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                fontSize = 18.sp,
                lineHeight = 23.sp,
                modifier = Modifier.semantics { heading() },
            )
            if (subtitle != null) {
                Spacer(Modifier.height(2.dp))
                Text(
                    text = subtitle,
                    color = ResonanceMuted,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
        if (action != null) {
            Spacer(Modifier.width(12.dp))
            Row(verticalAlignment = Alignment.CenterVertically, content = action)
        }
    }
}

@Composable
fun AccentRule(width: Dp = 46.dp, height: Dp = 2.dp) {
    Box(
        modifier = Modifier
            .width(width)
            .height(height)
            .background(ResonanceBrand, RoundedCornerShape(1.dp)),
    )
}

@Composable
fun BrandCard(
    modifier: Modifier = Modifier,
    background: Color = ResonanceCard,
    borderColor: Color = ResonanceLine,
    contentPadding: Dp = 16.dp,
    content: @Composable ColumnScope.() -> Unit,
) {
    Card(
        modifier = modifier,
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, borderColor),
        colors = CardDefaults.cardColors(containerColor = background),
    ) {
        Column(
            modifier = Modifier.padding(contentPadding),
            content = content,
        )
    }
}

@Composable
fun PrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    leadingIcon: (@Composable () -> Unit)? = null,
) {
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.heightIn(min = 48.dp),
        shape = RoundedCornerShape(8.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = ResonanceBrand,
            contentColor = Color.White,
            disabledContainerColor = ResonanceCardHover,
            disabledContentColor = ResonanceMuted,
        ),
        contentPadding = ButtonDefaults.ContentPadding,
    ) {
        if (leadingIcon != null) {
            leadingIcon()
            Spacer(Modifier.width(7.dp))
        }
        Text(
            text = text,
            style = MaterialTheme.typography.labelLarge,
        )
    }
}

@Composable
fun SecondaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    leadingIcon: (@Composable () -> Unit)? = null,
) {
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.heightIn(min = 48.dp),
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(1.dp, if (enabled) ResonanceControlLine else ResonanceLine.copy(alpha = 0.5f)),
        colors = ButtonDefaults.buttonColors(
            containerColor = Color.Transparent,
            contentColor = ResonanceSilver,
            disabledContainerColor = Color.Transparent,
            disabledContentColor = ResonanceMuted,
        ),
    ) {
        if (leadingIcon != null) {
            leadingIcon()
            Spacer(Modifier.width(7.dp))
        }
        Text(
            text = text,
            style = MaterialTheme.typography.labelLarge,
        )
    }
}

@Composable
fun TextAction(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    color: Color = ResonanceAccent,
) {
    Text(
        text = text,
        color = color,
        style = MaterialTheme.typography.labelLarge,
        modifier = modifier
            .clip(RoundedCornerShape(4.dp))
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 4.dp, vertical = 5.dp),
    )
}

@Composable
fun BrandTextField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String?,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    textStyle: TextStyle = MaterialTheme.typography.bodyLarge,
    singleLine: Boolean = true,
    minLines: Int = 1,
    readOnly: Boolean = false,
    isError: Boolean = false,
    keyboardType: KeyboardType = KeyboardType.Text,
    password: Boolean = false,
    supportingText: String? = null,
    trailingContent: (@Composable () -> Unit)? = null,
    leadingContent: (@Composable () -> Unit)? = null,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = label?.let { { Text(it) } },
        placeholder = placeholder?.let { { Text(it, color = ResonanceMuted, style = textStyle, modifier = Modifier.fillMaxWidth()) } },
        singleLine = singleLine,
        minLines = minLines,
        readOnly = readOnly,
        isError = isError,
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType),
        visualTransformation = if (password) PasswordVisualTransformation() else VisualTransformation.None,
        leadingIcon = leadingContent,
        trailingIcon = trailingContent,
        supportingText = supportingText?.let { { Text(it) } },
        shape = RoundedCornerShape(6.dp),
        modifier = modifier.fillMaxWidth(),
        colors = OutlinedTextFieldDefaults.colors(
            focusedTextColor = ResonanceText,
            unfocusedTextColor = ResonanceText,
            disabledTextColor = ResonanceMuted,
            focusedContainerColor = ResonanceBlackSoft,
            unfocusedContainerColor = ResonanceBlackSoft,
            disabledContainerColor = ResonanceBlackSoft,
            cursorColor = ResonanceAccent,
            focusedBorderColor = ResonanceAccent,
            unfocusedBorderColor = ResonanceControlLine,
            errorBorderColor = ResonanceError,
            focusedLabelColor = ResonanceAccent,
            unfocusedLabelColor = ResonanceMuted,
            errorLabelColor = ResonanceError,
            focusedPlaceholderColor = ResonanceMuted,
            unfocusedPlaceholderColor = ResonanceMuted,
            focusedSupportingTextColor = ResonanceMuted,
            unfocusedSupportingTextColor = ResonanceMuted,
            errorSupportingTextColor = ResonanceError,
            focusedTrailingIconColor = ResonanceMuted,
            unfocusedTrailingIconColor = ResonanceMuted,
            focusedLeadingIconColor = ResonanceMuted,
            unfocusedLeadingIconColor = ResonanceMuted,
        ),
        textStyle = textStyle,
    )
}

@Composable
fun ScoutingSearchField(
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    placeholder: String = "Search reports and teams",
    trailingText: String? = null,
    keyboardType: KeyboardType = KeyboardType.Text,
) {
    val focus = LocalFocusManager.current
    var focused by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(10.dp)
    BasicTextField(
        value = value,
        onValueChange = onValueChange,
        singleLine = true,
        textStyle = MaterialTheme.typography.bodyMedium.copy(color = ResonanceText),
        cursorBrush = SolidColor(ResonanceAccent),
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType, imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
        modifier = modifier
            .fillMaxWidth()
            .onFocusChanged { focused = it.isFocused }
            .semantics { contentDescription = placeholder }
            .background(ResonanceBlackSoft, shape)
            .border(1.dp, if (focused) ResonanceAccent else ResonanceLine, shape),
        decorationBox = { input ->
            Row(
                Modifier.heightIn(min = 48.dp).padding(start = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Outlined.Search, contentDescription = null, tint = ResonanceMuted, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(10.dp))
                Box(Modifier.weight(1f)) {
                    if (value.isEmpty()) {
                        Text(placeholder, color = ResonanceMuted, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    input()
                }
                if (trailingText != null) {
                    Text(
                        trailingText, color = ResonanceMuted, style = MaterialTheme.typography.labelMedium,
                        modifier = Modifier.padding(start = 8.dp, end = if (value.isEmpty()) 14.dp else 0.dp),
                    )
                }
                if (value.isNotEmpty()) {
                    IconButton(onClick = { onValueChange("") }) {
                        Icon(Icons.Outlined.Close, contentDescription = "Clear search", tint = ResonanceSilver, modifier = Modifier.size(20.dp))
                    }
                }
            }
        },
    )
}

@Composable
fun RatingSelector(
    value: Int?,
    onValueChange: (Int?) -> Unit,
    hints: List<String>,
    modifier: Modifier = Modifier,
    isError: Boolean = false,
) {
    val haptics = LocalHapticFeedback.current
    val focus = LocalFocusManager.current
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val showHints = maxWidth >= 370.dp * LocalDensity.current.fontScale
        Row(
            modifier = Modifier.fillMaxWidth().selectableGroup(),
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            (1..5).forEach { rating ->
                val isSelected = rating == value
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = if (showHints) 66.dp else 56.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(if (isSelected) ResonanceText else ResonanceBlackSoft)
                        .border(
                            width = 1.dp,
                            color = when {
                                isSelected -> ResonanceText
                                isError -> ResonanceError.copy(alpha = 0.6f)
                                else -> ResonanceControlLine
                            },
                            shape = RoundedCornerShape(8.dp),
                        )
                        .selectable(
                            selected = isSelected,
                            role = Role.RadioButton,
                            onClick = {
                                focus.clearFocus()
                                haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                                // Tapping the chosen rating again clears it.
                                onValueChange(if (isSelected) null else rating)
                            },
                        )
                        .semantics { selected = isSelected },
                    contentAlignment = Alignment.Center,
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(
                            text = rating.toString(),
                            color = if (isSelected) ResonanceBlack else ResonanceSilver,
                            fontFamily = DisplayFont,
                            fontWeight = FontWeight.Bold,
                            fontSize = 26.sp,
                            lineHeight = 30.sp,
                        )
                        if (showHints) {
                            Text(hints[rating - 1], color = if (isSelected) ResonanceBlack else ResonanceMuted, style = MaterialTheme.typography.labelSmall)
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun StatusPill(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = ResonanceSilver,
    background: Color = color.copy(alpha = 0.13f),
) {
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(4.dp))
            .background(background)
            .border(1.dp, color.copy(alpha = 0.3f), RoundedCornerShape(4.dp))
            .padding(horizontal = 8.dp, vertical = 3.dp),
    ) {
        Text(
            text = text,
            color = color,
            style = MaterialTheme.typography.labelSmall,
        )
    }
}

@Composable
fun TintedIcon(icon: Int, tint: Color, size: Dp = 38.dp) {
    Box(
        Modifier.size(size).background(tint.copy(alpha = 0.12f), RoundedCornerShape(10.dp)),
        contentAlignment = Alignment.Center,
    ) {
        Icon(painterResource(icon), contentDescription = null, tint = tint, modifier = Modifier.size(size * 0.55f))
    }
}

@Composable
fun RankBadge(rank: Int, modifier: Modifier = Modifier) {
    val color = when (rank) {
        1 -> ResonanceWarning
        2 -> ResonanceSilver
        3 -> Color(0xFFEFA676)
        else -> ResonanceMuted
    }
    Box(modifier) {
        Box(
            Modifier.size(28.dp).background(color.copy(alpha = if (rank <= 3) 0.14f else 0f), RoundedCornerShape(8.dp)),
            contentAlignment = Alignment.Center,
        ) {
            Text(rank.toString(), color = color, style = MaterialTheme.typography.labelLarge)
        }
    }
}

@Composable
fun EmptyStateCard(
    title: String,
    body: String,
    modifier: Modifier = Modifier,
) {
    BrandCard(
        modifier = modifier.fillMaxWidth(),
        contentPadding = 20.dp,
    ) {
        Text(
            text = title,
            color = ResonanceText,
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.SemiBold,
        )
        Spacer(Modifier.height(4.dp))
        Text(
            text = body,
            color = ResonanceMuted,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}

/** Keeps the screen awake while this is on screen: scouts watch the field, not the tablet. */
@Composable
fun KeepScreenOn() {
    val view = LocalView.current
    DisposableEffect(view) {
        // Counted: the next form can start before the last one is gone, and only the last to leave lets go.
        keepScreenOnHolders++
        view.keepScreenOn = true
        onDispose { if (--keepScreenOnHolders == 0) view.keepScreenOn = false }
    }
}

private var keepScreenOnHolders = 0

/**
 * The event's scouts as chips, so a name matches the shift list exactly.
 * Typing a name is still possible underneath, for anyone not on the list.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun RosterPicker(roster: List<String>, selected: String, onPick: (String) -> Unit) {
    if (roster.isEmpty()) return
    Text("Who's scouting?", color = ResonanceMuted, style = MaterialTheme.typography.labelSmall)
    Spacer(Modifier.height(6.dp))
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        roster.forEach { name ->
            val on = name.equals(selected.trim(), ignoreCase = true)
            Box(
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(if (on) ResonanceText else Color.Transparent)
                    .border(1.dp, if (on) ResonanceText else ResonanceControlLine, RoundedCornerShape(12.dp))
                    .selectable(selected = on, role = Role.RadioButton, onClick = { onPick(name) })
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(name, color = if (on) ResonanceBlack else ResonanceSilver, style = MaterialTheme.typography.labelLarge)
            }
        }
    }
    Spacer(Modifier.height(10.dp))
}
