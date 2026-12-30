package org.chatfieldrobotics.scouting

import android.content.Context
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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import androidx.navigation.NavController
import kotlinx.coroutines.flow.first
import org.chatfieldrobotics.scouting.ui.BrandCard
import org.chatfieldrobotics.scouting.ui.PageHeading
import org.chatfieldrobotics.scouting.ui.PrimaryButton
import org.chatfieldrobotics.scouting.ui.ScoutingBackdrop
import org.chatfieldrobotics.scouting.data.AiStats
import org.chatfieldrobotics.scouting.data.MatchScoutingMode
import org.chatfieldrobotics.scouting.data.SyncEngine
import org.chatfieldrobotics.scouting.ui.ScoutingRoutes
import org.chatfieldrobotics.scouting.ui.ScrollPage
import org.chatfieldrobotics.scouting.ui.SectionHeading
import org.chatfieldrobotics.scouting.ui.ScoutingSearchField
import org.chatfieldrobotics.scouting.ui.StatItem
import org.chatfieldrobotics.scouting.ui.RankBadge
import org.chatfieldrobotics.scouting.ui.TintedIcon
import org.chatfieldrobotics.scouting.ui.theme.ResonanceAccent
import org.chatfieldrobotics.scouting.ui.theme.SeriesAuto
import androidx.compose.runtime.saveable.rememberSaveable
import org.chatfieldrobotics.scouting.ui.StatusPill
import org.chatfieldrobotics.scouting.ui.TextAction
import org.chatfieldrobotics.scouting.ui.theme.ResonanceLine
import org.chatfieldrobotics.scouting.ui.theme.ResonanceMuted
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSilver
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
val HIGH_CONTRAST = androidx.datastore.preferences.core.booleanPreferencesKey("high_contrast")

/** The team's match scouting mode, cached from the team settings document. */
val MATCH_SCOUTING_MODE = stringPreferencesKey("match_scouting_mode")

@Composable
fun Homepage(navController: NavController) {
    val context = LocalContext.current
    val cachedMatches = remember { ScoutingRepository.matchesSnapshot() }
    val cachedRegistry = remember { ScoutingRepository.registrySnapshot() }
    var matches by remember { mutableStateOf(cachedMatches.orEmpty()) }
    var registry by remember { mutableStateOf(cachedRegistry.orEmpty()) }
    var query by rememberSaveable { mutableStateOf("") }
    var loaded by remember { mutableStateOf(cachedMatches != null) }
    var scoutName by remember { mutableStateOf(AppState.scouterName.takeUnless { it == "Unknown Scouter" }.orEmpty()) }
    var teamNumber by remember { mutableStateOf(AppState.teamNumber.takeUnless { it == "Unknown Team" }.orEmpty()) }
    var station by remember { mutableStateOf<String?>(null) }

    val revision by SyncEngine.revision.collectAsState()
    val plan by SyncEngine.plan.collectAsState()
    val mode by SyncEngine.mode.collectAsState()
    var pitData by remember { mutableStateOf<PitData?>(null) }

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
        registry = ScoutingRepository.loadRegistry(context)
        matches = ScoutingRepository.loadMatches(context)
        loaded = true
        pitData = loadPitData(context)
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
                    statusMatches(match, needle) ||
                    match.text.contains(needle, ignoreCase = true)
            }
        }
    }
    val filteredStats = remember(filteredMatches) { processRobotStats(filteredMatches) }
    val allStats = remember(matches) { processRobotStats(matches) }
    val matchCount = remember(matches) {
        matches.map { it.matchNumber.trim() }.filter { it.isNotEmpty() }.distinct().size
    }
    val nextMatch = remember(matches, registry, scoutName, plan, station) { suggestNextMatch(matches, scoutName, registry, plan, station) }
    // When Parallax scouts the matches, its numbers lead the board.
    val aiBoard = remember(pitData, mode) {
        if (mode != MatchScoutingMode.AI) emptyList()
        else pitData?.ai?.values.orEmpty().sortedWith(compareByDescending<AiStats> { it["cyclesTeleop"] ?: -1.0 }.thenBy { it.team.toIntOrNull() ?: Int.MAX_VALUE })
    }
    val filteredAi = remember(aiBoard, query) {
        val needle = query.trim()
        aiBoard.withIndex().filter { needle.isEmpty() || it.value.team.contains(needle) }
    }
    val searchTrailing = when {
        mode == MatchScoutingMode.AI -> pluralize(filteredAi.size, "team")
        query.isNotBlank() -> pluralize(filteredMatches.size, "result")
        else -> null
    }
    val openTeam: (String) -> Unit = { team -> navController.navigate(ScoutingRoutes.team(team)) }

    ScoutingBackdrop {
        ScrollPage(maxWidth = 1180.dp) {
            PageHeading(
                title = "Overview",
                subtitle = when {
                    !loaded -> "Reading match reports…"
                    matches.isEmpty() && mode != MatchScoutingMode.AI -> "Scout your first match to start the team board."
                    else -> null
                },
            )
            Spacer(Modifier.height(14.dp))
            if (mode == MatchScoutingMode.AI) {
                PitNextPanel(
                    data = pitData,
                    scoutName = scoutName,
                    onOpenPits = { navController.navigateTopLevel(ScoutingRoutes.PIT) },
                    onScoutMatch = { navController.navigateTopLevel(ScoutingRoutes.MATCH) },
                )
            } else {
                NextUpPanel(
                    matchNumber = nextMatch,
                    station = plan.seat(nextMatch, scoutName) ?: station,
                    robot = robotAt(registry[nextMatch], plan.seat(nextMatch, scoutName) ?: station),
                    hasSchedule = registry.isNotEmpty(),
                    scoutName = scoutName,
                    teamNumber = teamNumber,
                    onScout = { navController.navigateTopLevel(ScoutingRoutes.MATCH) },
                    onChangeScout = { navController.navigate(ScoutingRoutes.SETTINGS) },
                )
            }
            if (mode != MatchScoutingMode.AI && matches.isNotEmpty()) {
                Spacer(Modifier.height(14.dp))
                EventPanel(
                    reportCount = matches.size,
                    teamCount = allStats.size,
                    matchCount = matchCount,
                    topTeam = allStats.firstOrNull()?.robotNumber ?: "—",
                )
            }
            Spacer(Modifier.height(16.dp))

            ScoutingSearchField(
                value = query,
                onValueChange = { query = it },
                placeholder = if (mode == MatchScoutingMode.AI) "Find a team" else "Search teams, matches, notes",
                trailingText = searchTrailing,
            )

            Spacer(Modifier.height(14.dp))

            val board = @Composable { modifier: Modifier ->
                TeamBoardPanel(
                    stats = filteredStats,
                    query = query,
                    loaded = loaded,
                    onOpenTeam = openTeam,
                    onOpenTeamBoard = { navController.navigateTopLevel(ScoutingRoutes.STATS) },
                    modifier = modifier,
                )
            }

            BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
                val wide = maxWidth >= 980.dp
                if (mode == MatchScoutingMode.AI) {
                    AiBoardPanel(
                        ai = filteredAi,
                        query = query,
                        onOpenTeam = openTeam,
                        onOpenTeamBoard = { navController.navigateTopLevel(ScoutingRoutes.STATS) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                } else if (wide) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        board(Modifier.weight(1.42f))
                        RecentReportsPanel(
                            onOpenTeam = openTeam,
                            matches = filteredMatches,
                            query = query,
                            loaded = loaded,
                            modifier = Modifier.weight(0.98f),
                        )
                    }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                        board(Modifier)
                        RecentReportsPanel(
                            onOpenTeam = openTeam,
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

/** When Parallax scouts matches, people's next job is the pits. */
@Composable
private fun PitNextPanel(
    data: PitData?,
    scoutName: String,
    onOpenPits: () -> Unit,
    onScoutMatch: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val total = data?.checklist?.size ?: 0
    val visited = data?.let { d -> d.checklist.count { it in d.pits } } ?: 0
    val nextTeam = data?.checklist?.firstOrNull { it !in data.pits }
    BrandCard(modifier = modifier) {
        SectionHeading(
            title = "Pit scouting",
            subtitle = if (scoutName.isBlank()) "Parallax scouts the matches. Add your name in Settings." else "Parallax scouts the matches; $scoutName takes the pits.",
        )
        Spacer(Modifier.height(16.dp))
        Row(verticalAlignment = Alignment.Bottom) {
            NextUpValue(label = "Visited", value = if (total > 0) "$visited/$total" else "$visited", modifier = Modifier.weight(1f))
            NextUpValue(label = "Next team", value = nextTeam ?: "—", modifier = Modifier.weight(1f))
        }
        if (total > 0) {
            Spacer(Modifier.height(10.dp))
            ProgressTrack(visited, total)
        }
        Spacer(Modifier.height(8.dp))
        Text(
            text = when {
                data == null -> "Reading the team list."
                total == 0 -> "No team list yet. It fills in from Parallax or the match schedule."
                nextTeam == null -> "Every team on the list has a pit report."
                else -> "${pluralize(total - visited, "team")} still to visit."
            },
            color = ResonanceMuted,
            style = MaterialTheme.typography.bodySmall,
        )
        Spacer(Modifier.height(16.dp))
        PrimaryButton(
            text = if (nextTeam != null) "Pit checklist" else "Open pit scouting",
            onClick = onOpenPits,
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(6.dp))
        TextAction(text = "Scout a match by hand", onClick = onScoutMatch, color = ResonanceSilver)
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
    val seatColor = when (station?.firstOrNull()) {
        'R' -> RedAlliance
        'B' -> BlueAlliance
        else -> ResonanceSilver
    }
    // Blank past the end of the schedule.
    val scout = if (matchNumber.isBlank()) "Scout a match" else "Scout match $matchNumber"
    BrandCard(modifier = modifier.fillMaxWidth()) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val wide = maxWidth >= 700.dp * LocalDensity.current.fontScale.coerceAtLeast(1f)
            val identity = @Composable { mod: Modifier ->
                Column(mod) {
                    Text("Next up", style = MaterialTheme.typography.titleLarge, color = ResonanceText)
                    Text(
                        when {
                            scoutName.isBlank() -> "Add your name in Settings"
                            teamNumber.isBlank() -> scoutName
                            else -> "$scoutName · FRC $teamNumber"
                        },
                        style = MaterialTheme.typography.bodyMedium,
                        color = ResonanceMuted,
                    )
                }
            }
            val assignment = @Composable { mod: Modifier ->
                Row(mod, verticalAlignment = Alignment.CenterVertically) {
                    NextUpValue("Match", matchNumber.ifBlank { "—" }, Modifier.weight(1f))
                    NextUpValue("Team", robot ?: "—", Modifier.weight(1f), seatColor)
                    StatusPill(if (station == "") "Break" else station?.let { "Seat $it" } ?: "No seat", color = seatColor)
                }
            }
            Column {
                if (wide) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        identity(Modifier.weight(1f))
                        TextAction("Change scout", onChangeScout, color = ResonanceSilver)
                        Spacer(Modifier.width(28.dp))
                        assignment(Modifier.weight(1.5f))
                        Spacer(Modifier.width(28.dp))
                        PrimaryButton(scout, onScout)
                    }
                } else {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        identity(Modifier.weight(1f))
                        TextAction("Change scout", onChangeScout, color = ResonanceSilver)
                    }
                    Spacer(Modifier.height(12.dp))
                    assignment(Modifier.fillMaxWidth())
                }
                if (robot == null) {
                    Spacer(Modifier.height(8.dp))
                    Text(
                        when {
                            !hasSchedule -> "No schedule on this tablet. Enter the team number in Scout."
                            matchNumber.isBlank() -> "Every scheduled match is done. Enter the match in Scout."
                            station == "" -> "You're on break for the rest of the shifts."
                            station == null -> "Choose your seat in Scout to fill in the team automatically."
                            else -> "Match $matchNumber is missing from the schedule. Enter the team number in Scout."
                        },
                        color = ResonanceMuted, style = MaterialTheme.typography.bodySmall,
                    )
                }
                if (!wide) {
                    Spacer(Modifier.height(14.dp))
                    PrimaryButton(scout, onScout, Modifier.fillMaxWidth())
                }
            }
        }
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
) {
    val items = listOf(
        StatItem("Reports", reportCount.toString(), R.drawable.ic_reports, ResonanceAccent),
        StatItem("Teams", teamCount.toString(), R.drawable.ic_teams, SeriesAuto),
        StatItem("Matches", matchCount.toString(), R.drawable.ic_matches, Color(0xFFAC94FC)),
        StatItem("Leader", topTeam, R.drawable.ic_trophy, ResonanceWarning),
    )
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val columns = if (maxWidth >= 640.dp) 4 else 2
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            items.chunked(columns).forEach { group ->
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    group.forEach { item ->
                        BrandCard(Modifier.weight(1f), contentPadding = 12.dp) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f)) {
                                    Text(item.label, color = ResonanceSilver, style = MaterialTheme.typography.labelMedium)
                                    Text(item.value, color = ResonanceText, style = MaterialTheme.typography.headlineMedium)
                                }
                                TintedIcon(item.icon, item.accent, 34.dp)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TeamBoardPanel(
    stats: List<RobotStats>,
    query: String,
    loaded: Boolean,
    onOpenTeam: (String) -> Unit,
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
                text = if (!loaded) "Loading reports…" else if (query.isBlank()) "Rankings appear after the first report." else "No teams match this search.",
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
                            onClick = { onOpenTeam(robot.robotNumber) },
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

/** The board's top six by Parallax's teleop cycles, for teams that let the AI scout matches. */
@Composable
private fun AiBoardPanel(
    ai: List<IndexedValue<AiStats>>,
    query: String,
    onOpenTeam: (String) -> Unit,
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
                subtitle = if (query.isNotBlank()) "Parallax numbers for this search." else "From Parallax, by teleop scoring cycles per match.",
                modifier = Modifier.weight(1f),
            )
            TextAction(text = "View all", onClick = onOpenTeamBoard)
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
        if (ai.isEmpty()) {
            Text(
                text = if (query.isBlank()) "Waiting for Parallax results." else "No teams match this search.",
                color = ResonanceMuted,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 22.dp),
            )
        } else {
            BoxWithConstraints {
                val wide = maxWidth >= 620.dp
                val metric = AI_METRICS.associateBy { it.key }
                Column {
                    if (wide) {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
                            TeamBoardLabel("#", Modifier.width(38.dp))
                            TeamBoardLabel("Team", Modifier.weight(1f))
                            TeamBoardLabel("Auto", Modifier.width(64.dp))
                            TeamBoardLabel("Speed", Modifier.width(84.dp))
                            TeamBoardLabel("Teleop", Modifier.width(64.dp))
                        }
                        Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
                    }
                    val shown = ai.take(6)
                    shown.forEachIndexed { index, (rankIndex, a) ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(role = Role.Button, onClick = { onOpenTeam(a.team) })
                                .padding(horizontal = 16.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RankBadge(rankIndex + 1, Modifier.width(38.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(text = a.team, color = ResonanceText, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                                if (!wide) {
                                    Text(text = aiSummaryLine(a), color = ResonanceMuted, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                } else if (a.lowData) {
                                    Text(text = "Few matches tracked", color = ResonanceMuted, style = MaterialTheme.typography.bodySmall)
                                }
                            }
                            val teleop = a["cyclesTeleop"]?.let(metric.getValue("cyclesTeleop").format) ?: "—"
                            if (wide) {
                                Text(a["cyclesAuto"]?.let(metric.getValue("cyclesAuto").format) ?: "—", color = ResonanceSilver, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.width(64.dp))
                                Text(a["avgSpeed"]?.let(metric.getValue("avgSpeed").format) ?: "—", color = ResonanceSilver, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.width(84.dp))
                                Text(teleop, color = ResonanceText, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, modifier = Modifier.width(64.dp))
                            } else {
                                Spacer(Modifier.width(12.dp))
                                Column(horizontalAlignment = Alignment.End) {
                                    Text(teleop, color = ResonanceText, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                                    Text("cycles", color = ResonanceMuted, style = MaterialTheme.typography.labelSmall)
                                }
                            }
                        }
                        if (index < shown.lastIndex) Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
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
        RankBadge(rank, Modifier.width(38.dp))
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
    onOpenTeam: (String) -> Unit,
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
                text = if (!loaded) "Loading reports…" else if (query.isBlank()) "No match reports yet." else "No reports match this search.",
                color = ResonanceMuted,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 22.dp),
            )
        } else {
            recent.forEachIndexed { index, match ->
                RecentReportRow(match) { onOpenTeam(match.robotNumber) }
                if (index < recent.lastIndex) {
                    Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
                }
            }
        }
    }
}

@Composable
private fun RecentReportRow(match: MatchData, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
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
        val problems = problemsOf(match.special)
        if (problems.isNotEmpty()) {
            Spacer(Modifier.width(8.dp))
            StatusPill(text = problems.joinToString(", ") { shortStatus(it) }, color = ResonanceWarning)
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
    LEGACY_DEFENSE -> "Defense"
    else -> special
}

/** Search on a report's status, including the defense switch that older reports kept in `special`. */
internal fun statusMatches(match: MatchData, needle: String): Boolean =
    match.special.contains(needle, ignoreCase = true) || (match.defense && LEGACY_DEFENSE.contains(needle, ignoreCase = true))

/** A report's problems and defense for a history row, or "" for a normal match. */
internal fun statusLabel(match: MatchData): String =
    (problemsOf(match.special).map { shortStatus(it) } + listOfNotNull("Defense".takeIf { match.defense })).joinToString(", ")
