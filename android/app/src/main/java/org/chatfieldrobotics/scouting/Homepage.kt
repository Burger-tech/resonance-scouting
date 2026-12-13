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
import org.chatfieldrobotics.scouting.ui.theme.ResonanceAccent
import org.chatfieldrobotics.scouting.ui.theme.ResonanceLine
import org.chatfieldrobotics.scouting.ui.theme.ResonanceMuted
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSilver
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSuccess
import org.chatfieldrobotics.scouting.ui.theme.ResonanceText
import org.chatfieldrobotics.scouting.ui.theme.ResonanceWarning
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

val Context.dataStore by preferencesDataStore(name = "settings")
val SCOUTER_NAME = stringPreferencesKey("scouter_name")
val TEAM_NUMBER = stringPreferencesKey("team_number")

@Composable
fun Homepage(navController: NavController) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val documentsPath = remember(context) {
        context.getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS)?.absolutePath ?: "Unavailable"
    }

    val cachedMatches = remember { ScoutingRepository.matchesSnapshot() }
    var teamInput by remember {
        mutableStateOf(AppState.teamNumber.takeUnless { it == "Unknown Team" }.orEmpty())
    }
    var scoutInput by remember {
        mutableStateOf(AppState.scouterName.takeUnless { it == "Unknown Scouter" }.orEmpty())
    }
    var matches by remember { mutableStateOf(cachedMatches.orEmpty()) }
    var query by remember { mutableStateOf("") }
    var loaded by remember { mutableStateOf(cachedMatches != null) }
    var saveNotice by remember { mutableStateOf<String?>(null) }

    val sync by SyncEngine.status.collectAsState()
    val revision by SyncEngine.revision.collectAsState()

    LaunchedEffect(Unit) {
        val preferences = context.dataStore.data.first()
        teamInput = preferences[TEAM_NUMBER] ?: ""
        scoutInput = preferences[SCOUTER_NAME] ?: ""
        if (teamInput.isNotEmpty()) AppState.teamNumber = teamInput
        if (scoutInput.isNotEmpty()) AppState.scouterName = scoutInput
    }

    // Paint from the in-memory cache immediately, then re-read whenever a sync
    // brings in the rest of the team's reports.
    LaunchedEffect(revision) {
        matches = ScoutingRepository.loadMatches(context, forceRefresh = true)
        loaded = true
    }

    fun saveIdentity() {
        scope.launch {
            context.dataStore.edit { settings ->
                settings[TEAM_NUMBER] = teamInput.trim()
                settings[SCOUTER_NAME] = scoutInput.trim()
            }
            AppState.teamNumber = teamInput.trim()
            AppState.scouterName = scoutInput.trim()
            saveNotice = "Identity saved locally"
        }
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
    val topTeam = allStats.firstOrNull()
    val identityReady = scoutInput.isNotBlank() && teamInput.isNotBlank()
    val searchTrailing = if (query.isBlank()) {
        pluralize(matches.size, "local report")
    } else {
        pluralize(filteredMatches.size, "matching report")
    }

    ScoutingBackdrop {
        ScrollPage(maxWidth = 1180.dp) {
            ScoutingSearchField(
                value = query,
                onValueChange = { query = it },
                placeholder = "Search teams, matches, notes",
                trailingText = searchTrailing,
            )

            Spacer(Modifier.height(14.dp))

            PageHeading(
                title = "Overview",
                subtitle = when {
                    !loaded -> "Reading match reports."
                    matches.isEmpty() -> "No reports yet. Tap Scout to file the first one."
                    query.isNotBlank() -> "${pluralize(filteredMatches.size, "report")} matching \"${query.trim()}\"."
                    else -> "${pluralize(matchCount, "match")} covered · ${pluralize(allStats.size, "team")} tracked · ${pluralize(matches.size, "report")} from the whole team."
                },
                trailing = {
                    val (label, color) = syncLabel(sync)
                    StatusPill(text = label, color = color)
                },
            )

            Spacer(Modifier.height(14.dp))

            BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
                val wide = maxWidth >= 900.dp
                if (wide) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        ScoutStation(
                            scoutInput = scoutInput,
                            teamInput = teamInput,
                            documentsPath = documentsPath,
                            identityReady = identityReady,
                            saveNotice = saveNotice,
                            onScoutChange = { scoutInput = it; saveNotice = null },
                            onTeamChange = { teamInput = it; saveNotice = null },
                            onSave = ::saveIdentity,
                            modifier = Modifier.weight(1.12f),
                        )
                        MatchDayPanel(
                            reportCount = matches.size,
                            teamCount = allStats.size,
                            matchCount = matchCount,
                            topTeam = topTeam?.robotNumber ?: "—",
                            onStartMatch = { navController.navigate(ScoutingRoutes.MATCH) },
                            onOpenTeams = { navController.navigate(ScoutingRoutes.STATS) },
                            modifier = Modifier.weight(0.88f),
                        )
                    }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                        ScoutStation(
                            scoutInput = scoutInput,
                            teamInput = teamInput,
                            documentsPath = documentsPath,
                            identityReady = identityReady,
                            saveNotice = saveNotice,
                            onScoutChange = { scoutInput = it; saveNotice = null },
                            onTeamChange = { teamInput = it; saveNotice = null },
                            onSave = ::saveIdentity,
                        )
                        MatchDayPanel(
                            reportCount = matches.size,
                            teamCount = allStats.size,
                            matchCount = matchCount,
                            topTeam = topTeam?.robotNumber ?: "—",
                            onStartMatch = { navController.navigate(ScoutingRoutes.MATCH) },
                            onOpenTeams = { navController.navigate(ScoutingRoutes.STATS) },
                        )
                    }
                }
            }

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
                            onOpenTeamBoard = { navController.navigate(ScoutingRoutes.STATS) },
                            modifier = Modifier.weight(1.42f),
                        )
                        RecentReportsPanel(
                            matches = filteredMatches,
                            query = query,
                            loaded = loaded,
                            onNewReport = { navController.navigate(ScoutingRoutes.MATCH) },
                            modifier = Modifier.weight(0.98f),
                        )
                    }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                        TeamBoardPanel(
                            stats = filteredStats,
                            query = query,
                            loaded = loaded,
                            onOpenTeamBoard = { navController.navigate(ScoutingRoutes.STATS) },
                        )
                        RecentReportsPanel(
                            matches = filteredMatches,
                            query = query,
                            loaded = loaded,
                            onNewReport = { navController.navigate(ScoutingRoutes.MATCH) },
                        )
                    }
                }
            }

            Spacer(Modifier.height(18.dp))
        }
    }
}

@Composable
private fun ScoutStation(
    scoutInput: String,
    teamInput: String,
    documentsPath: String,
    identityReady: Boolean,
    saveNotice: String?,
    onScoutChange: (String) -> Unit,
    onTeamChange: (String) -> Unit,
    onSave: () -> Unit,
    modifier: Modifier = Modifier,
) {
    BrandCard(modifier = modifier) {
        SectionHeading(
            title = "Scout station",
            subtitle = "Local identity used on every match report.",
            action = {
                StatusPill(
                    text = if (identityReady) "Ready" else "Set identity",
                    color = if (identityReady) ResonanceSuccess else ResonanceWarning,
                )
            },
        )
        Spacer(Modifier.height(14.dp))
        BoxWithConstraints {
            val inline = maxWidth >= 480.dp
            if (inline) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.Bottom,
                ) {
                    BrandTextField(
                        value = scoutInput,
                        onValueChange = onScoutChange,
                        label = "Scout name",
                        placeholder = "Your name",
                        modifier = Modifier.weight(1f),
                    )
                    BrandTextField(
                        value = teamInput,
                        onValueChange = onTeamChange,
                        label = "Team number",
                        placeholder = "9068",
                        modifier = Modifier.weight(0.62f),
                    )
                    PrimaryButton(
                        text = "Save",
                        onClick = onSave,
                        enabled = identityReady,
                        modifier = Modifier.width(86.dp),
                    )
                }
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    BrandTextField(
                        value = scoutInput,
                        onValueChange = onScoutChange,
                        label = "Scout name",
                        placeholder = "Your name",
                    )
                    BrandTextField(
                        value = teamInput,
                        onValueChange = onTeamChange,
                        label = "Team number",
                        placeholder = "9068",
                    )
                    PrimaryButton(
                        text = "Save identity",
                        onClick = onSave,
                        enabled = identityReady,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }
        if (saveNotice != null) {
            Spacer(Modifier.height(8.dp))
            Text(
                text = saveNotice,
                color = ResonanceSuccess,
                style = MaterialTheme.typography.bodySmall,
            )
        }
        Spacer(Modifier.height(14.dp))
        Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
        Spacer(Modifier.height(11.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                modifier = Modifier
                    .size(6.dp)
                    .background(ResonanceSuccess, CircleShape),
            )
            Spacer(Modifier.width(7.dp))
            Text(
                text = "Local report folder",
                color = ResonanceMuted,
                style = MaterialTheme.typography.labelSmall,
            )
            Spacer(Modifier.width(10.dp))
            Text(
                text = documentsPath,
                color = ResonanceSilver,
                style = MaterialTheme.typography.bodySmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
        }
    }
}

@Composable
private fun MatchDayPanel(
    reportCount: Int,
    teamCount: Int,
    matchCount: Int,
    topTeam: String,
    onStartMatch: () -> Unit,
    onOpenTeams: () -> Unit,
    modifier: Modifier = Modifier,
) {
    BrandCard(modifier = modifier) {
        SectionHeading(
            title = "Match day",
            subtitle = "Local first. The form resets only after the file is written.",
        )
        Spacer(Modifier.height(14.dp))
        PrimaryButton(
            text = "Start match report",
            onClick = onStartMatch,
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(8.dp))
        SecondaryButton(
            text = "Open team board",
            onClick = onOpenTeams,
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(14.dp))
        Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
        Spacer(Modifier.height(4.dp))
        StatStrip(
            items = listOf(
                StatItem("Reports", reportCount.toString(), ResonanceAccent),
                StatItem("Teams", teamCount.toString(), ResonanceText),
                StatItem("Matches", matchCount.toString(), ResonanceText),
                StatItem("Leader", topTeam, ResonanceAccent),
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
                    !loaded -> "Reading local reports."
                    query.isNotBlank() -> "Filtered rankings for this search."
                    else -> "Ranked by the local composite score."
                },
                modifier = Modifier.weight(1f),
            )
            TextAction(text = "View all", onClick = onOpenTeamBoard)
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
        if (stats.isEmpty()) {
            Text(
                text = if (loaded) "No teams match this search." else "Loading local reports.",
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
            color = if (rank == 1) ResonanceAccent else ResonanceMuted,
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
                color = ResonanceAccent,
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
    onNewReport: () -> Unit,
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
                title = "Recent captures",
                subtitle = when {
                    !loaded -> "Reading local files."
                    query.isNotBlank() -> "Matching local reports."
                    else -> "Newest local match files."
                },
                modifier = Modifier.weight(1f),
            )
            TextAction(text = "New", onClick = onNewReport)
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
        if (recent.isEmpty()) {
            Text(
                text = if (loaded) "No reports match this search." else "Loading local reports.",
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
                text = "Auto ${match.autoPerformance} · Teleop ${match.pointScoring} · ${formatReportTime(match.timestamp)}",
                color = ResonanceMuted,
                style = MaterialTheme.typography.bodySmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Spacer(Modifier.width(8.dp))
        StatusPill(
            text = if (match.special == "None / Normal Operation") "Normal" else "Flagged",
            color = if (match.special == "None / Normal Operation") ResonanceSuccess else ResonanceWarning,
        )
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
