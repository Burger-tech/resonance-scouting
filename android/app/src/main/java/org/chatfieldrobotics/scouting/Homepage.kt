package org.chatfieldrobotics.scouting

import android.content.Context
import android.os.Environment
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import androidx.navigation.NavController
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import org.chatfieldrobotics.scouting.ui.BrandCard
import org.chatfieldrobotics.scouting.ui.BrandTextField
import org.chatfieldrobotics.scouting.ui.PageHeading
import org.chatfieldrobotics.scouting.ui.PrimaryButton
import org.chatfieldrobotics.scouting.ui.ScoutingBackdrop
import org.chatfieldrobotics.scouting.data.SyncEngine
import org.chatfieldrobotics.scouting.ui.ScoutingRoutes
import org.chatfieldrobotics.scouting.ui.syncLabel
import org.chatfieldrobotics.scouting.ui.ScrollPage
import org.chatfieldrobotics.scouting.ui.SecondaryButton
import org.chatfieldrobotics.scouting.ui.SectionHeading
import org.chatfieldrobotics.scouting.ui.ScoutingSearchField
import org.chatfieldrobotics.scouting.ui.StatItem
import org.chatfieldrobotics.scouting.ui.StatStrip
import org.chatfieldrobotics.scouting.ui.StatusPill
import org.chatfieldrobotics.scouting.ui.TextAction
import org.chatfieldrobotics.scouting.ui.theme.ResonanceLine
import org.chatfieldrobotics.scouting.ui.theme.ResonanceMuted
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSilver
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSuccess
import org.chatfieldrobotics.scouting.ui.theme.ResonanceText
import org.chatfieldrobotics.scouting.ui.theme.ResonanceWarning
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import org.chatfieldrobotics.scouting.ui.theme.RedAlliance
import org.chatfieldrobotics.scouting.ui.theme.BlueAlliance
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.sp

val Context.dataStore by preferencesDataStore(name = "settings")
val SCOUTER_NAME = stringPreferencesKey("scouter_name")
val TEAM_NUMBER = stringPreferencesKey("team_number")

@Composable
fun Homepage(navController: NavController) {
    val context = LocalContext.current
    val cachedMatches = remember { ScoutingRepository.matchesSnapshot() }
    val cachedRegistry = remember { ScoutingRepository.registrySnapshot() }
    var matches by remember { mutableStateOf(cachedMatches.orEmpty()) }
    var registry by remember { mutableStateOf(cachedRegistry.orEmpty()) }
    var query by remember { mutableStateOf("") }
    var loaded by remember { mutableStateOf(cachedMatches != null) }
    var scoutName by remember { mutableStateOf(AppState.scouterName.takeUnless { it == "Unknown Scouter" }.orEmpty()) }
    var teamNumber by remember { mutableStateOf(AppState.teamNumber.takeUnless { it == "Unknown Team" }.orEmpty()) }
    var station by remember { mutableStateOf<String?>(null) }

    val revision by SyncEngine.revision.collectAsState()

    LaunchedEffect(Unit) {
        val preferences = context.dataStore.data.first()
        teamNumber = preferences[TEAM_NUMBER].orEmpty()
        scoutName = preferences[SCOUTER_NAME].orEmpty()
        station = preferences[STATION]
        if (teamNumber.isNotEmpty()) AppState.teamNumber = teamNumber
        if (scoutName.isNotEmpty()) AppState.scouterName = scoutName
        if (cachedRegistry == null) registry = ScoutingRepository.loadRegistry(context)
    }

    // Paint from the in-memory cache immediately, then re-read whenever a sync
    // brings in the rest of the team's reports.
    LaunchedEffect(revision) {
        // Cached in memory; SyncEngine clears the cache when the team's data changes.
        matches = ScoutingRepository.loadMatches(context)
        loaded = true
    }

    val filteredMatches = remember(matches, query) {
        val needle = query.trim()
        if (needle.isEmpty()) {
            matches
        } else {
            matches.filter { match ->
                match.matchNumber.contains(needle, ignoreCase = true) ||
                    match.robotNumber.contains(needle, ignoreCase = true) ||
                    match.scouterName.contains(needle, ignoreCase = true) ||
                    match.special.contains(needle, ignoreCase = true) ||
                    match.text.contains(needle, ignoreCase = true)
            }
        }
    }
    val filteredStats = remember(filteredMatches) { processRobotStats(filteredMatches) }
    val allStats = remember(matches) { processRobotStats(matches) }
    val matchCount = remember(matches) {
        matches.map { it.matchNumber.trim() }.filter { it.isNotEmpty() }.distinct().size
    }
    val nextMatch = remember(matches, registry, scoutName) { suggestNextMatch(matches, scoutName, registry) }
    val searchTrailing = if (query.isBlank()) {
        pluralize(matches.size, "report")
    } else {
        pluralize(filteredMatches.size, "result")
    }

    ScoutingBackdrop {
        ScrollPage(maxWidth = 1180.dp) {
            PageHeading(
                title = "Overview",
                subtitle = when {
                    !loaded -> "Reading match reports."
                    matches.isEmpty() -> "No reports yet. Scout a match to get started."
                    else -> "${pluralize(matchCount, "match")} covered · ${pluralize(allStats.size, "team")} · ${pluralize(matches.size, "report")} from the whole team."
                },
            )

            Spacer(Modifier.height(16.dp))

            BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
                val wide = maxWidth >= 900.dp
                val next = @Composable { modifier: Modifier ->
                    NextUpPanel(
                        matchNumber = nextMatch,
                        station = station,
                        robot = robotAt(registry[nextMatch], station),
                        hasSchedule = registry.isNotEmpty(),
                        scoutName = scoutName,
                        teamNumber = teamNumber,
                        onScout = { navController.navigateTopLevel(ScoutingRoutes.MATCH) },
                        onChangeScout = { navController.navigate(ScoutingRoutes.SETTINGS) },
                        modifier = modifier,
                    )
                }
                val event = @Composable { modifier: Modifier ->
                    EventPanel(
                        reportCount = matches.size,
                        teamCount = allStats.size,
                        matchCount = matchCount,
                        topTeam = allStats.firstOrNull()?.robotNumber ?: "—",
                        modifier = modifier,
                    )
                }
                if (wide) {
                    Row(horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.Top) {
                        next(Modifier.weight(1.1f))
                        event(Modifier.weight(0.9f))
                    }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                        next(Modifier)
                        event(Modifier)
                    }
                }
            }

            Spacer(Modifier.height(22.dp))

            ScoutingSearchField(
                value = query,
                onValueChange = { query = it },
                placeholder = "Search teams, matches, notes",
                trailingText = searchTrailing,
            )

            Spacer(Modifier.height(14.dp))

            BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
                val wide = maxWidth >= 980.dp
                if (wide) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        TeamBoardPanel(
                            stats = filteredStats,
                            query = query,
                            loaded = loaded,
                            onOpenTeamBoard = { navController.navigateTopLevel(ScoutingRoutes.STATS) },
                            modifier = Modifier.weight(1.42f),
                        )
                        RecentReportsPanel(
                            matches = filteredMatches,
                            query = query,
                            loaded = loaded,
                            modifier = Modifier.weight(0.98f),
                        )
                    }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                        TeamBoardPanel(
                            stats = filteredStats,
                            query = query,
                            loaded = loaded,
                            onOpenTeamBoard = { navController.navigateTopLevel(ScoutingRoutes.STATS) },
                        )
                        RecentReportsPanel(
                            matches = filteredMatches,
                            query = query,
                            loaded = loaded,
                        )
                    }
                }
            }

            Spacer(Modifier.height(18.dp))
        }
    }
}

/** What this scout does next: the match, their seat, and the robot in it. */
@Composable
private fun NextUpPanel(
    matchNumber: String,
    station: String?,
    robot: String?,
    hasSchedule: Boolean,
    scoutName: String,
    teamNumber: String,
    onScout: () -> Unit,
    onChangeScout: () -> Unit,
    modifier: Modifier = Modifier,
) {
    BrandCard(modifier = modifier) {
        SectionHeading(
            title = "Next up",
            subtitle = when {
                scoutName.isBlank() -> "Add your name in Settings so reports say who scouted them."
                teamNumber.isBlank() -> "Scouting as $scoutName"
                else -> "Scouting as $scoutName for FRC $teamNumber"
            },
            action = { TextAction(text = "Change", onClick = onChangeScout, color = ResonanceSilver) },
        )
        Spacer(Modifier.height(16.dp))
        Row(verticalAlignment = Alignment.Bottom) {
            NextUpValue(label = "Match", value = matchNumber, modifier = Modifier.weight(1f))
            NextUpValue(
                label = station?.let { "Seat $it" } ?: "Seat",
                value = robot ?: "—",
                color = when (station?.firstOrNull()) {
                    'R' -> RedAlliance
                    'B' -> BlueAlliance
                    else -> ResonanceText
                },
                modifier = Modifier.weight(1f),
            )
        }
        Spacer(Modifier.height(6.dp))
        Text(
            text = when {
                station == null -> "Pick your seat on the Scout screen and the robot fills in for every match."
                !hasSchedule -> "No match schedule on this tablet, so you'll type the team number."
                robot == null -> "Match $matchNumber isn't on the schedule; you'll type the team number."
                else -> "From the match schedule."
            },
            color = ResonanceMuted,
            style = MaterialTheme.typography.bodySmall,
        )
        Spacer(Modifier.height(16.dp))
        PrimaryButton(
            text = "Scout match $matchNumber",
            onClick = onScout,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
private fun NextUpValue(label: String, value: String, modifier: Modifier = Modifier, color: Color = ResonanceText) {
    Column(modifier) {
        Text(text = label.uppercase(), color = ResonanceMuted, style = MaterialTheme.typography.labelSmall, letterSpacing = 0.8.sp)
        Text(
            text = value,
            color = color,
            style = MaterialTheme.typography.displayMedium,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
        )
    }
}

@Composable
private fun EventPanel(
    reportCount: Int,
    teamCount: Int,
    matchCount: Int,
    topTeam: String,
    modifier: Modifier = Modifier,
) {
    BrandCard(modifier = modifier) {
        SectionHeading(title = "This event", subtitle = "Every report from the team, synced and local.")
        Spacer(Modifier.height(6.dp))
        StatStrip(
            items = listOf(
                StatItem("Reports", reportCount.toString()),
                StatItem("Teams", teamCount.toString()),
                StatItem("Matches", matchCount.toString()),
                StatItem("Leader", topTeam),
            ),
        )
    }
}

@Composable
private fun TeamBoardPanel(
    stats: List<RobotStats>,
    query: String,
    loaded: Boolean,
    onOpenTeamBoard: () -> Unit,
    modifier: Modifier = Modifier,
) {
    BrandCard(modifier = modifier, contentPadding = 0.dp) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 13.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SectionHeading(
                title = "Team board",
                subtitle = when {
                    !loaded -> "Reading reports."
                    query.isNotBlank() -> "Rankings for this search."
                    else -> "Ranked by composite score."
                },
                modifier = Modifier.weight(1f),
            )
            TextAction(text = "View all", onClick = onOpenTeamBoard)
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
        if (stats.isEmpty()) {
            Text(
                text = if (loaded) "No teams match this search." else "Loading reports.",
                color = ResonanceMuted,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 22.dp),
            )
        } else {
            BoxWithConstraints {
                val wide = maxWidth >= 620.dp
                Column {
                    if (wide) {
                        TeamBoardHeader()
                        Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
                    }
                    stats.take(6).forEachIndexed { index, robot ->
                        TeamBoardRow(
                            rank = index + 1,
                            stats = robot,
                            wide = wide,
                            onClick = onOpenTeamBoard,
                        )
                        if (index < minOf(stats.size, 6) - 1) {
                            Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TeamBoardHeader() {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TeamBoardLabel("#", Modifier.width(38.dp))
        TeamBoardLabel("Team", Modifier.weight(1f))
        TeamBoardLabel("Reports", Modifier.width(70.dp))
        TeamBoardLabel("Auto", Modifier.width(64.dp))
        TeamBoardLabel("Teleop", Modifier.width(64.dp))
        TeamBoardLabel("Composite", Modifier.width(84.dp))
    }
}

@Composable
private fun TeamBoardRow(
    rank: Int,
    stats: RobotStats,
    wide: Boolean,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = rank.toString().padStart(2, '0'),
            color = if (rank == 1) ResonanceText else ResonanceMuted,
            style = MaterialTheme.typography.labelLarge,
            modifier = Modifier.width(38.dp),
        )
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = stats.robotNumber,
                color = ResonanceText,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
            )
            if (!wide) {
                Text(
                    text = "${stats.matches.size} reports · auto ${formatAverage(stats.avgAuto)} · teleop ${formatAverage(stats.avgTeleop)}",
                    color = ResonanceMuted,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
        if (wide) {
            Text(
                text = stats.matches.size.toString(),
                color = ResonanceMuted,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.width(70.dp),
            )
            Text(
                text = formatAverage(stats.avgAuto),
                color = ResonanceSilver,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.width(64.dp),
            )
            Text(
                text = formatAverage(stats.avgTeleop),
                color = ResonanceSilver,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.width(64.dp),
            )
            Text(
                text = formatScore(stats.totalPerformance),
                color = ResonanceText,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.width(84.dp),
            )
        } else {
            Text(
                text = formatScore(stats.totalPerformance),
                color = ResonanceText,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
            )
        }
    }
}

@Composable
private fun TeamBoardLabel(text: String, modifier: Modifier = Modifier) {
    Text(
        text = text,
        color = ResonanceMuted,
        style = MaterialTheme.typography.labelSmall,
        modifier = modifier,
    )
}

@Composable
private fun RecentReportsPanel(
    matches: List<MatchData>,
    query: String,
    loaded: Boolean,
    modifier: Modifier = Modifier,
) {
    val recent = remember(matches) {
        matches.sortedByDescending { it.timestamp }.take(6)
    }

    BrandCard(modifier = modifier, contentPadding = 0.dp) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 13.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SectionHeading(
                title = "Recent reports",
                subtitle = when {
                    !loaded -> "Reading reports."
                    query.isNotBlank() -> "Reports matching this search."
                    else -> "Newest from the whole team."
                },
                modifier = Modifier.weight(1f),
            )
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
        if (recent.isEmpty()) {
            Text(
                text = if (loaded) "No reports match this search." else "Loading reports.",
                color = ResonanceMuted,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 22.dp),
            )
        } else {
            recent.forEachIndexed { index, match ->
                RecentReportRow(match)
                if (index < recent.lastIndex) {
                    Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
                }
            }
        }
    }
}

@Composable
private fun RecentReportRow(match: MatchData) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = match.robotNumber,
                    color = ResonanceText,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    text = "M${match.matchNumber}",
                    color = ResonanceMuted,
                    style = MaterialTheme.typography.labelSmall,
                )
            }
            Spacer(Modifier.height(1.dp))
            Text(
                text = "Auto ${match.autoPerformance} · Teleop ${match.pointScoring} · ${match.scouterName.ifBlank { "Unknown" }} · ${formatReportTime(match.timestamp)}",
                color = ResonanceMuted,
                style = MaterialTheme.typography.bodySmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        // Only problems get a tag; a normal match needs no badge.
        if (match.special != specialOptions.first()) {
            Spacer(Modifier.width(8.dp))
            StatusPill(text = shortStatus(match.special), color = ResonanceWarning)
        }
    }
}

private fun formatReportTime(timestamp: Long): String {
    if (timestamp <= 0L) return "time unavailable"
    val age = (System.currentTimeMillis() - timestamp).coerceAtLeast(0L)
    return when {
        age < 60_000L -> "just now"
        age < 3_600_000L -> "${age / 60_000L}m ago"
        age < 86_400_000L -> "${age / 3_600_000L}h ago"
        else -> SimpleDateFormat("MMM d", Locale.US).format(Date(timestamp))
    }
}

/** "Broke Down (Mechanical)" -> "Broke down" for tight rows. */
internal fun shortStatus(special: String): String = when (special) {
    "Broke Down (Mechanical)" -> "Broke down"
    "Lost Connection / Died" -> "Lost connection"
    "Tipped Over" -> "Tipped over"
    "Played Heavy Defense" -> "Defense"
    else -> special
}
