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
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Build
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Info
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
    val accent: Color = ResonanceText,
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
        // Narrow phones keep the name whole and show sync as a dot.
        val roomForLabel = maxWidth >= 400.dp
        val vertical by animateDpAsState(if (minimal) 2.dp else 10.dp, label = "topBarPadding")
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 16.dp, end = 8.dp, top = vertical, bottom = vertical),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BrandLockup(modifier = Modifier.weight(1f), compact = minimal)
            Spacer(Modifier.width(8.dp))
            // Wide screens have room to say which team this tablet scouts for.
            if (showTabs && teamNumber.isNotBlank()) {
                TeamTag(teamNumber)
                Spacer(Modifier.width(4.dp))
            }
            SyncChip(sync = sync, compact = !roomForLabel, onClick = { onNavigate(ScoutingRoutes.SETTINGS) })
            SettingsLink(attention = updateAvailable, onClick = { onNavigate(ScoutingRoutes.SETTINGS) })
        }
        }
        if (showTabs) {
            Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
            NavigationTabs(currentRoute = currentRoute, onNavigate = onNavigate, destinations = destinationsFor(mode))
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
    destinations: List<NavDestination> = primaryDestinations,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 12.dp, vertical = 7.dp),
        horizontalArrangement = Arrangement.spacedBy(5.dp),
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
    Column(
        modifier = Modifier
            .clip(RoundedCornerShape(6.dp))
            .background(if (selected) ResonanceCard else Color.Transparent)
            .clickable(role = Role.Tab, onClick = onClick)
            .padding(horizontal = 11.dp, vertical = 7.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = if (selected) ResonanceText else ResonanceMuted,
                modifier = Modifier.size(16.dp),
            )
            Spacer(Modifier.width(6.dp))
            Text(
                text = label,
                color = if (selected) ResonanceText else ResonanceMuted,
                style = MaterialTheme.typography.labelLarge,
            )
        }
        Spacer(Modifier.height(4.dp))
        Box(
            modifier = Modifier
                .width(if (selected) 26.dp else 0.dp)
                .height(2.dp)
                .background(ResonanceBrand, RoundedCornerShape(1.dp)),
        )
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
    BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
        val compact = maxWidth < 700.dp
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.Bottom,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title.uppercase(),
                    color = ResonanceText,
                    style = if (compact) MaterialTheme.typography.headlineLarge else MaterialTheme.typography.displayMedium,
                    fontWeight = FontWeight.Bold,
                )
                Spacer(Modifier.height(6.dp))
                Box(
                    modifier = Modifier
                        .width(46.dp)
                        .height(3.dp)
                        .background(ResonanceBrand, RoundedCornerShape(2.dp)),
                )
                if (subtitle != null) {
                    Spacer(Modifier.height(8.dp))
                    Text(
                        text = subtitle,
                        color = ResonanceMuted,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.widthIn(max = 820.dp),
                    )
                }
            }
            if (trailing != null) {
                Spacer(Modifier.width(16.dp))
                Row(verticalAlignment = Alignment.CenterVertically, content = trailing)
            }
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
                text = title.uppercase(),
                color = ResonanceText,
                fontFamily = DisplayFont,
                fontWeight = FontWeight.Bold,
                fontSize = 18.sp,
                lineHeight = 21.sp,
                letterSpacing = 0.6.sp,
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
        shape = RoundedCornerShape(8.dp),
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
        modifier = modifier.height(44.dp),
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
        modifier = modifier.height(44.dp),
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(1.dp, if (enabled) ResonanceLine else ResonanceLine.copy(alpha = 0.5f)),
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
            unfocusedBorderColor = ResonanceLine,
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
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(7.dp))
            .background(ResonanceBlackSoft)
            .border(1.dp, ResonanceLine, RoundedCornerShape(7.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = Icons.Outlined.Search,
            contentDescription = null,
            tint = ResonanceMuted,
            modifier = Modifier.size(17.dp),
        )
        Spacer(Modifier.width(9.dp))
        Box(modifier = Modifier.weight(1f)) {
            if (value.isBlank()) {
                Text(
                    text = placeholder,
                    color = ResonanceMuted,
                    style = MaterialTheme.typography.bodyMedium,
                    maxLines = 1,
                )
            }
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = ResonanceText),
                cursorBrush = SolidColor(ResonanceAccent),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (trailingText != null) {
            Spacer(Modifier.width(10.dp))
            Text(
                text = trailingText,
                color = ResonanceMuted,
                style = MaterialTheme.typography.labelSmall,
            )
        }
    }
}

@Composable
fun RatingSelector(
    value: Int?,
    onValueChange: (Int) -> Unit,
    modifier: Modifier = Modifier,
    isError: Boolean = false,
) {
    val haptics = LocalHapticFeedback.current
    Row(
        modifier = modifier
            .fillMaxWidth()
            .selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        (1..5).forEach { rating ->
            val isSelected = rating == value
            Box(
                modifier = Modifier
                    .weight(1f)
                    .height(56.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(if (isSelected) ResonanceBrand else ResonanceBlackSoft)
                    .border(
                        width = 1.dp,
                        color = when {
                            isSelected -> ResonanceBrand
                            isError -> ResonanceError.copy(alpha = 0.6f)
                            else -> ResonanceLine
                        },
                        shape = RoundedCornerShape(8.dp),
                    )
                    .selectable(
                        selected = isSelected,
                        role = Role.RadioButton,
                        onClick = {
                            haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                            onValueChange(rating)
                        },
                    )
                    .semantics { selected = isSelected },
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = rating.toString(),
                    color = if (isSelected) Color.White else ResonanceSilver,
                    fontFamily = DisplayFont,
                    fontWeight = FontWeight.Bold,
                    fontSize = 26.sp,
                )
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
fun StatStrip(
    items: List<StatItem>,
    modifier: Modifier = Modifier,
) {
    BoxWithConstraints(modifier = modifier.fillMaxWidth()) {
        val compact = maxWidth < 680.dp
        if (compact) {
            Column {
                items.chunked(2).forEachIndexed { rowIndex, rowItems ->
                    if (rowIndex > 0) {
                        Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
                    }
                    Row(modifier = Modifier.fillMaxWidth()) {
                        rowItems.forEachIndexed { index, item ->
                            if (index > 0) {
                                Box(Modifier.width(1.dp).height(50.dp).background(ResonanceLine))
                            }
                            StatValue(item = item, modifier = Modifier.weight(1f))
                        }
                        if (rowItems.size == 1) {
                            Spacer(Modifier.weight(1f))
                        }
                    }
                }
            }
        } else {
            Row(modifier = Modifier.fillMaxWidth()) {
                items.forEachIndexed { index, item ->
                    if (index > 0) {
                        Box(Modifier.width(1.dp).height(50.dp).background(ResonanceLine))
                    }
                    StatValue(item = item, modifier = Modifier.weight(1f))
                }
            }
        }
    }
}

@Composable
private fun StatValue(item: StatItem, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier.padding(horizontal = 14.dp, vertical = 8.dp),
    ) {
        Text(
            text = item.label.uppercase(),
            color = ResonanceMuted,
            style = MaterialTheme.typography.labelSmall,
        )
        Spacer(Modifier.height(1.dp))
        Text(
            text = item.value,
            color = item.accent,
            style = MaterialTheme.typography.displayMedium,
            maxLines = 1,
        )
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
