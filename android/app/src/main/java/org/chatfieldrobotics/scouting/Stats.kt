package org.chatfieldrobotics.scouting

import android.content.Context
import android.os.Environment
import android.util.Log
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import org.chatfieldrobotics.scouting.ui.theme.ResonanceAccent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import org.chatfieldrobotics.scouting.ui.RankBadge
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.chatfieldrobotics.scouting.ui.BrandCard
import org.chatfieldrobotics.scouting.ui.EmptyStateCard
import org.chatfieldrobotics.scouting.ui.PageHeading
import org.chatfieldrobotics.scouting.ui.PrimaryButton
import org.chatfieldrobotics.scouting.ui.ScoutingBackdrop
import org.chatfieldrobotics.scouting.ui.ScoutingSearchField
import org.chatfieldrobotics.scouting.ui.ScoutingRoutes
import org.chatfieldrobotics.scouting.ui.SectionHeading
import org.chatfieldrobotics.scouting.ui.TextAction
import org.chatfieldrobotics.scouting.ui.theme.ResonanceLine
import org.chatfieldrobotics.scouting.ui.theme.ResonanceMuted
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSilver
import org.chatfieldrobotics.scouting.ui.theme.ResonanceText
import org.chatfieldrobotics.scouting.ui.theme.ResonanceWarning
import org.chatfieldrobotics.scouting.data.AiStats
import org.chatfieldrobotics.scouting.data.MatchScoutingMode
import org.chatfieldrobotics.scouting.data.PitReport
import org.chatfieldrobotics.scouting.data.Question
import org.chatfieldrobotics.scouting.data.answers
import org.chatfieldrobotics.scouting.data.Answers
import org.chatfieldrobotics.scouting.data.Reports
import org.chatfieldrobotics.scouting.data.SyncEngine
import org.chatfieldrobotics.scouting.data.TeamData
import org.json.JSONObject
import java.util.Locale
import org.chatfieldrobotics.scouting.ui.theme.SeriesAuto
import org.chatfieldrobotics.scouting.ui.theme.SeriesTeleop
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.LazyListState

@Immutable
data class RobotStats(
    val robotNumber: String,
    val matches: List<MatchData>,
    val avgAuto: Float,
    val avgTeleop: Float,
    val totalPerformance: Float,
)

fun loadAllMatchesLocally(context: Context): List<MatchData> {
    val matches = mutableListOf<MatchData>()
    try {
        val directory = context.getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS)
        val files = directory?.listFiles { _, name -> name.endsWith(".json") }
        files?.forEach { file ->
            try {
                val jsonObject = JSONObject(file.readText())
                val matchNumber = jsonObject.optString("matchNumber", "N/A")
                val robotNumber = jsonObject.optString("robotNumber", "Unknown")
                val timestamp = jsonObject.optLong("timestamp", 0L)
                matches.add(
                    MatchData(
                        matchNumber = Reports.canonicalNumber(matchNumber),
                        scouterName = jsonObject.optString("scouterName", "Unknown"),
                        scoutingTeam = jsonObject.optString("scoutingTeam", "Unknown"),
                        robotNumber = Reports.canonicalNumber(robotNumber),
                        autoPerformance = jsonObject.optString("autoPerformance", "0"),
                        pointScoring = jsonObject.optString("pointScoring", "0"),
                        special = jsonObject.optString("special", "None"),
                        text = jsonObject.optString("text", ""),
                        timestamp = timestamp,
                        event = jsonObject.optString("event"),
                        answers = jsonObject.answers(),
                        id = jsonObject.optString("id").ifEmpty {
                            Reports.legacyId(matchNumber, robotNumber, timestamp, file.name)
                        },
                    ),
                )
            } catch (e: Exception) {
                Log.e("ScoutingApp", "Error parsing file: ${file.name}", e)
            }
        }
    } catch (e: Exception) {
        Log.e("ScoutingApp", "Failed to load matches: ${e.message}")
    }
    return matches.sortedBy { it.matchNumber.toIntOrNull() ?: 0 }
}

fun processRobotStats(matches: List<MatchData>): List<RobotStats> {
    return matches.groupBy { it.robotNumber }.map { (robotNum, robotMatches) ->
        val games = robotMatches.groupBy { it.event to it.matchNumber }.values
        val avgAuto = games.mapNotNull { game -> game.mapNotNull { it.autoPerformance.toFloatOrNull() }.average().takeIf { it.isFinite() } }
            .average().toFloat().takeIf { !it.isNaN() } ?: 0f
        val avgTeleop = games.mapNotNull { game -> game.mapNotNull { it.pointScoring.toFloatOrNull() }.average().takeIf { it.isFinite() } }
            .average().toFloat().takeIf { !it.isNaN() } ?: 0f
        val totalPerformance = (avgAuto * 0.75f + avgTeleop) / 2f
        RobotStats(
            robotNumber = robotNum,
            matches = robotMatches.sortedWith(compareBy<MatchData>({ matchRank(it.matchNumber) }, { it.timestamp })),
            avgAuto = avgAuto,
            avgTeleop = avgTeleop,
            totalPerformance = totalPerformance,
        )
    }.sortedByDescending { it.totalPerformance }
}

data class AnswerAverage(val label: String, val average: Double, val min: Double, val max: Double, val games: Int)

private val DECIMAL = Regex("""-?(\d+(\.\d*)?|\.\d+)""")

/**
 * One robot's average for each custom number question on the match form, worked
 * out as the dashboard does (web/src/lib/stats.ts): scouts who watched the same
 * match are averaged first, and blank or non-number answers don't count.
 */
fun answerAverages(matches: List<MatchData>, questions: List<Question>): List<AnswerAverage> =
    questions.filter { it.form == "match" && it.kind == "number" }.mapNotNull { q ->
        val games = matches.groupBy { it.event to it.matchNumber }.values.mapNotNull { game ->
            game.mapNotNull { m -> m.answers[q.label]?.trim()?.takeIf(DECIMAL::matches)?.toDouble() }
                .takeIf { it.isNotEmpty() }?.average()
        }
        if (games.isEmpty()) null else AnswerAverage(q.label, games.average(), games.min(), games.max(), games.size)
    }

private fun filterRobotStats(stats: List<RobotStats>, query: String): List<RobotStats> {
    val needle = query.trim()
    if (needle.isEmpty()) return stats
    return stats.filter { robot ->
        robot.robotNumber.contains(needle, ignoreCase = true) ||
            robot.matches.any { match ->
                match.matchNumber.contains(needle, ignoreCase = true) ||
                    match.scouterName.contains(needle, ignoreCase = true) ||
                    match.special.contains(needle, ignoreCase = true) ||
                    match.text.contains(needle, ignoreCase = true)
            }
    }
}

@Composable
fun Stats(navController: NavController, initialTeam: String? = null) {
    val context = LocalContext.current
    val cachedMatches = remember { ScoutingRepository.matchesSnapshot() }
    var leaderboardStats by remember {
        mutableStateOf(cachedMatches?.let(::processRobotStats).orEmpty())
    }
    // The team number, not its stats, so the detail stays current as reports sync in.
    var selectedTeam by rememberSaveable { mutableStateOf(initialTeam) }
    var query by rememberSaveable { mutableStateOf("") }
    val boardState = rememberLazyListState()
    var loaded by remember { mutableStateOf(cachedMatches != null) }

    var ai by remember { mutableStateOf(TeamData.currentAi(SyncEngine.aiStats())) }
    var pits by remember { mutableStateOf(ScoutingRepository.pitsSnapshot()?.let(TeamData::latestPits).orEmpty()) }
    var picked by rememberSaveable { mutableStateOf<String?>(null) }
    val mode by SyncEngine.mode.collectAsState()

    val revision by SyncEngine.revision.collectAsState()
    LaunchedEffect(revision) {
        val rawMatches = ScoutingRepository.loadMatches(context)
        leaderboardStats = withContext(Dispatchers.Default) { processRobotStats(rawMatches) }
        ai = TeamData.currentAi(SyncEngine.aiStats())
        pits = TeamData.latestPits(ScoutingRepository.loadPits(context))
        loaded = true
    }

    // AI first when Parallax scouts matches, or when it's all there is.
    val view = when {
        mode == MatchScoutingMode.AI -> AI
        ai.isEmpty() -> PEOPLE
        picked != null -> picked!!
        loaded && leaderboardStats.isEmpty() -> AI
        else -> PEOPLE
    }
    val toggle: (@Composable () -> Unit)? = if (mode == MatchScoutingMode.AI || ai.isEmpty()) null else {
        { Segmented(listOf(PEOPLE, AI), view, onSelect = { picked = it }) }
    }

    BackHandler(enabled = initialTeam == null && selectedTeam != null) {
        selectedTeam = null
    }

    ScoutingBackdrop {
        BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
            val contentWidth = minOf(maxWidth - 32.dp, 1148.dp)
            val robot = if (mode == MatchScoutingMode.AI) null else selectedTeam?.let { team -> leaderboardStats.firstOrNull { it.robotNumber == team } }
            val selectedAi = selectedTeam?.let { ai[it] }
            val selectedPit = selectedTeam?.let { pits[it] }
            val visibleStats = remember(leaderboardStats, query) {
                filterRobotStats(leaderboardStats, query)
            }
            val team = selectedTeam
            if (team != null && (robot != null || selectedAi != null || selectedPit != null)) {
                RobotDetail(
                    team = team,
                    stats = robot,
                    ai = selectedAi,
                    pit = selectedPit,
                    aiFirst = mode == MatchScoutingMode.AI,
                    onBack = {
                        if (initialTeam == null) selectedTeam = null
                        else navController.navigateTopLevel(ScoutingRoutes.STATS)
                    },
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .width(contentWidth)
                        .fillMaxSize(),
                )
            } else if (view == AI) {
                AiLeaderboard(
                    ai = ai.values.toList(),
                    query = query,
                    onQueryChange = { query = it },
                    onSelect = { selectedTeam = it },
                    toggle = toggle,
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .width(contentWidth)
                        .fillMaxSize(),
                )
            } else {
                Leaderboard(
                    stats = visibleStats,
                    allStats = leaderboardStats,
                    query = query,
                    onQueryChange = { query = it },
                    loaded = loaded,
                    onSelectRobot = { selectedTeam = it.robotNumber },
                    listState = boardState,
                    onStartScouting = { navController.navigateTopLevel(ScoutingRoutes.MATCH) },
                    toggle = toggle,
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .width(contentWidth)
                        .fillMaxSize(),
                )
            }
        }
    }
}

@Composable
private fun Leaderboard(
    stats: List<RobotStats>,
    allStats: List<RobotStats>,
    query: String,
    onQueryChange: (String) -> Unit,
    loaded: Boolean,
    onSelectRobot: (RobotStats) -> Unit,
    onStartScouting: () -> Unit,
    listState: LazyListState,
    modifier: Modifier = Modifier,
    toggle: (@Composable () -> Unit)? = null,
) {
    val totalReports = allStats.sumOf { it.matches.size }
    val visibleReports = stats.sumOf { it.matches.size }
    val topTeam = allStats.firstOrNull()
    // Searching narrows the rows but must not turn every exact match into #1.
    val ranks = remember(allStats) { allStats.mapIndexed { i, team -> team.robotNumber to i + 1 }.toMap() }

    LazyColumn(
        state = listState,
        modifier = modifier.padding(vertical = 20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item {
            Column {
                ScoutingSearchField(
                    value = query,
                    onValueChange = onQueryChange,
                    placeholder = "Search teams, matches, notes",
                    trailingText = if (query.isBlank()) {
                        pluralize(totalReports, "report")
                    } else {
                        pluralize(stats.size, "team")
                    },
                )
                Spacer(Modifier.height(14.dp))
                PageHeading(
                    title = "Team board",
                    trailing = toggle?.let { t -> { t() } },
                    subtitle = when {
                        !loaded -> "Reading reports."
                        allStats.isEmpty() -> "Rankings appear after the first match reports."
                        query.isNotBlank() -> "${pluralize(stats.size, "team")} found · ${pluralize(visibleReports, "report")} total"
                        else -> "${pluralize(totalReports, "report")} · ${pluralize(allStats.size, "team")} · leader ${topTeam?.robotNumber ?: "—"} at ${topTeam?.let { formatScore(it.totalPerformance) } ?: "—"}"
                    },
                )
            }
        }

        if (stats.isEmpty()) {
            item {
                EmptyStateCard(
                    title = when {
                        !loaded -> "Loading reports"
                        allStats.isNotEmpty() -> "No matching teams"
                        else -> "No match reports yet"
                    },
                    body = when {
                        !loaded -> "Reading match reports."
                        allStats.isNotEmpty() -> "Clear the search to return to the full team board."
                        else -> "Submit a match report and the team rankings will populate automatically."
                    },
                )
            }
            if (loaded && allStats.isEmpty()) {
                item {
                    PrimaryButton(
                        text = "Start match report",
                        onClick = onStartScouting,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        } else {
            item {
                LeaderboardTable(
                    stats = stats,
                    ranks = ranks,
                    onSelectRobot = onSelectRobot,
                )
            }
        }
    }
}

@Composable
private fun LeaderboardTable(
    stats: List<RobotStats>,
    ranks: Map<String, Int>,
    onSelectRobot: (RobotStats) -> Unit,
) {
    BrandCard(contentPadding = 0.dp) {
        BoxWithConstraints {
            val wide = maxWidth >= 700.dp
            Column {
                if (wide) {
                    LeaderboardHeader()
                    Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
                }
                stats.forEachIndexed { index, robot ->
                    LeaderboardRow(
                        rank = ranks.getValue(robot.robotNumber),
                        stats = robot,
                        wide = wide,
                        onClick = { onSelectRobot(robot) },
                    )
                    if (index < stats.lastIndex) {
                        Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
                    }
                }
            }
        }
    }
}

@Composable
private fun LeaderboardHeader() {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 18.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TableLabel("#", Modifier.width(44.dp))
        TableLabel("Team", Modifier.width(92.dp))
        TableLabel("Reports", Modifier.width(86.dp))
        TableLabel("Auto", Modifier.width(76.dp))
        TableLabel("Teleop", Modifier.width(76.dp))
        TableLabel("Composite", Modifier.weight(1f))
        Spacer(Modifier.width(18.dp))
    }
}

@Composable
private fun LeaderboardRow(
    rank: Int,
    stats: RobotStats,
    wide: Boolean,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 18.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RankBadge(rank, Modifier.width(44.dp))
        Column(modifier = if (wide) Modifier.width(92.dp) else Modifier.weight(1f)) {
            Text(
                text = stats.robotNumber,
                color = ResonanceText,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
            )
            if (!wide) {
                Text(
                    text = "${stats.matches.size} ${if (stats.matches.size == 1) "report" else "reports"} · auto ${formatAverage(stats.avgAuto)} · teleop ${formatAverage(stats.avgTeleop)}",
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
                modifier = Modifier.width(86.dp),
            )
            Text(
                text = formatAverage(stats.avgAuto),
                color = ResonanceSilver,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.width(76.dp),
            )
            Text(
                text = formatAverage(stats.avgTeleop),
                color = ResonanceSilver,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.width(76.dp),
            )
            // Same 0–4.375 scale as the dashboard, independent of search results.
            Box(Modifier.weight(1f).height(7.dp).clip(RoundedCornerShape(4.dp)).background(ResonanceLine)) {
                Box(
                    Modifier.fillMaxWidth((stats.totalPerformance / 4.375f).coerceIn(0f, 1f))
                        .height(7.dp).background(ResonanceAccent, RoundedCornerShape(4.dp)),
                )
            }
            Spacer(Modifier.width(14.dp))
            Text(
                text = formatScore(stats.totalPerformance),
                color = ResonanceText,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.width(46.dp),
            )
        } else {
            Text(
                text = formatScore(stats.totalPerformance),
                color = ResonanceText,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
            )
        }
        Spacer(Modifier.width(18.dp))
        Text(
            text = "›",
            color = ResonanceSilver,
            style = MaterialTheme.typography.titleLarge,
        )
    }
}

@Composable
private fun TableLabel(text: String, modifier: Modifier = Modifier) {
    Text(
        text = text,
        color = ResonanceMuted,
        style = MaterialTheme.typography.labelSmall,
        modifier = modifier,
    )
}

@Composable
private fun RobotDetail(
    team: String,
    stats: RobotStats?,
    ai: AiStats?,
    pit: PitReport?,
    aiFirst: Boolean,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val plan by SyncEngine.plan.collectAsState()
    val averages = remember(stats, plan) { stats?.let { answerAverages(it.matches, plan.fields) }.orEmpty() }
    LazyColumn(
        modifier = modifier.padding(vertical = 20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item {
            PageHeading(
                title = "Team $team",
                subtitle = stats?.let { "${pluralize(it.matches.size, "report")} · composite ${formatScore(it.totalPerformance)}" }
                    ?: "No match reports from scouts yet.",
                trailing = {
                    TextAction(text = "← All teams", onClick = onBack, color = ResonanceSilver)
                },
            )
        }
        if (ai != null && (aiFirst || stats == null)) {
            item { AiStatsCard(ai) }
        }
        if (stats != null) {
            item {
                DetailSummary(stats)
            }
            item {
                SectionHeading(
                    title = "Performance",
                    subtitle = "Auto and teleop ratings, match by match.",
                )
            }
            item {
                PerformanceChart(stats.matches)
            }
            if (averages.isNotEmpty()) {
                item { AnswerAveragesCard(averages) }
            }
        }
        item { PitFactsCard(pit) }
        if (stats != null) {
            item { QuestionsCard(stats.matches) }
        }
        if (ai != null && !(aiFirst || stats == null)) {
            item { AiStatsCard(ai) }
        }
        if (stats != null) {
            item {
                SectionHeading(
                    title = "Match history",
                    subtitle = "Every report for this robot.",
                )
            }
            item {
                MatchHistoryTable(stats.matches)
            }
        }
    }
}

private const val PEOPLE = "People"
private const val AI = "AI"

/** The board from Parallax's numbers: teams by teleop cycles per match. */
@Composable
private fun AiLeaderboard(
    ai: List<AiStats>,
    query: String,
    onQueryChange: (String) -> Unit,
    onSelect: (String) -> Unit,
    toggle: (@Composable () -> Unit)?,
    modifier: Modifier = Modifier,
) {
    val needle = query.trim()
    val sorted = ai.sortedWith(compareByDescending<AiStats> { it["cyclesTeleop"] ?: -1.0 }.thenBy { it.team.toIntOrNull() ?: Int.MAX_VALUE })
    val rows = sorted.withIndex().filter { needle.isEmpty() || it.value.team.contains(needle) }
    val event = ai.firstOrNull()?.event
    LazyColumn(
        modifier = modifier.padding(vertical = 20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item {
            Column {
                ScoutingSearchField(
                    value = query,
                    onValueChange = onQueryChange,
                    placeholder = "Find a team",
                    trailingText = pluralize(rows.size, "team"),
                )
                Spacer(Modifier.height(14.dp))
                PageHeading(
                    title = "Team board",
                    subtitle = "${pluralize(ai.size, "team")} from Parallax${event?.let { " at $it" } ?: ""}, by teleop scoring cycles per match.",
                    trailing = toggle?.let { t -> { t() } },
                )
            }
        }
        item {
            BrandCard(contentPadding = 0.dp) {
                BoxWithConstraints {
                    val wide = maxWidth >= 700.dp
                    Column {
                        if (wide) {
                            Row(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 8.dp)) {
                                TableLabel("#", Modifier.width(44.dp))
                                TableLabel("Team", Modifier.weight(1f))
                                AI_BOARD.forEach { m -> TableLabel(m.short, Modifier.width(84.dp)) }
                                Spacer(Modifier.width(18.dp))
                            }
                            Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
                        }
                        if (rows.isEmpty()) {
                            Text(if (ai.isEmpty()) "Waiting for Parallax results." else "No teams match.", color = ResonanceMuted, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(18.dp))
                        }
                        rows.forEachIndexed { i, (rankIndex, a) ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable(role = Role.Button, onClick = { onSelect(a.team) })
                                    .padding(horizontal = 18.dp, vertical = 11.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                RankBadge(rankIndex + 1, Modifier.width(44.dp))
                                Column(Modifier.weight(1f)) {
                                    Text(a.team, color = ResonanceText, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                                    if (!wide || a.lowData) {
                                        Text(
                                            if (wide) "Few matches tracked" else aiSummaryLine(a),
                                            color = ResonanceMuted,
                                            style = MaterialTheme.typography.bodySmall,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                                if (wide) {
                                    AI_BOARD.forEachIndexed { k, m ->
                                        Text(
                                            a[m.key]?.let(m.format) ?: "—",
                                            color = if (k == 0) ResonanceText else ResonanceSilver,
                                            style = if (k == 0) MaterialTheme.typography.titleMedium else MaterialTheme.typography.bodyMedium,
                                            fontWeight = if (k == 0) FontWeight.Bold else FontWeight.Normal,
                                            modifier = Modifier.width(84.dp),
                                        )
                                    }
                                } else {
                                    Spacer(Modifier.width(12.dp))
                                    Column(horizontalAlignment = Alignment.End) {
                                        Text(a["cyclesTeleop"]?.let(AI_BOARD[0].format) ?: "—", color = ResonanceText, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                                        Text("cycles", color = ResonanceMuted, style = MaterialTheme.typography.labelSmall)
                                    }
                                }
                                Spacer(Modifier.width(18.dp))
                                Text("›", color = ResonanceSilver, style = MaterialTheme.typography.titleLarge)
                            }
                            if (i < rows.lastIndex) Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
                        }
                    }
                }
            }
        }
    }
}

/** The phone row's second line: short enough to fit beside the cycle count. */
internal fun aiSummaryLine(a: AiStats): String {
    val metric = AI_METRICS.associateBy { it.key }
    val parts = listOfNotNull(
        "few matches".takeIf { a.lowData },
        a["cyclesAuto"]?.let { "auto ${metric.getValue("cyclesAuto").format(it)}" },
        a["avgSpeed"]?.let { metric.getValue("avgSpeed").format(it) },
        a["oppSideS"]?.takeUnless { a.lowData }?.let { "far side ${metric.getValue("oppSideS").format(it)}" },
    )
    return parts.joinToString(" · ").replaceFirstChar { it.uppercase() }
}

/** Columns on the AI board: the first is what it's sorted by. */
private val AI_BOARD = AI_METRICS.filter { it.key in setOf("cyclesTeleop", "cyclesAuto", "avgSpeed", "oppSideS", "coverage") }

@Composable
private fun DetailSummary(stats: RobotStats) {
    BrandCard(contentPadding = 0.dp) {
        Row(modifier = Modifier.fillMaxWidth()) {
            DetailMetric("Composite", formatScore(stats.totalPerformance), ResonanceText, Modifier.weight(1f))
            Box(Modifier.width(1.dp).height(58.dp).background(ResonanceLine))
            DetailMetric("Avg auto", formatAverage(stats.avgAuto), ResonanceText, Modifier.weight(1f))
            Box(Modifier.width(1.dp).height(58.dp).background(ResonanceLine))
            DetailMetric("Avg teleop", formatAverage(stats.avgTeleop), ResonanceText, Modifier.weight(1f))
            Box(Modifier.width(1.dp).height(58.dp).background(ResonanceLine))
            DetailMetric("Reports", stats.matches.size.toString(), ResonanceText, Modifier.weight(1f))
        }
    }
}

@Composable
private fun DetailMetric(
    label: String,
    value: String,
    color: Color,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier.padding(horizontal = 10.dp, vertical = 10.dp)) {
        Text(
            text = label,
            color = ResonanceMuted,
            style = MaterialTheme.typography.labelSmall,
        )
        Text(
            text = value,
            color = color,
            style = MaterialTheme.typography.headlineMedium,
            fontWeight = FontWeight.Bold,
        )
    }
}

@Composable
private fun PerformanceChart(matches: List<MatchData>) {
    BrandCard {
        Row(horizontalArrangement = Arrangement.spacedBy(18.dp)) {
            LegendDot(label = "Auto", color = SeriesAuto)
            LegendDot(label = "Teleop", color = SeriesTeleop)
        }
        Spacer(Modifier.height(14.dp))
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val groupWidth = maxOf(50.dp * LocalDensity.current.fontScale, maxWidth / matches.size.coerceAtLeast(1))
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.SpaceEvenly,
                verticalAlignment = Alignment.Bottom,
            ) {
                matches.forEach { match ->
                    val auto = (match.autoPerformance.toFloatOrNull() ?: 0f).coerceIn(0f, 5f)
                    val teleop = (match.pointScoring.toFloatOrNull() ?: 0f).coerceIn(0f, 5f)
                    Column(
                        modifier = Modifier.width(groupWidth).semantics(mergeDescendants = true) {
                            contentDescription = "Match ${match.matchNumber}, auto ${match.autoPerformance}, teleop ${match.pointScoring}"
                        },
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Row(
                            modifier = Modifier.height(116.dp),
                            horizontalArrangement = Arrangement.spacedBy(2.dp),
                            verticalAlignment = Alignment.Bottom,
                        ) {
                            ChartBar(value = auto, color = SeriesAuto)
                            ChartBar(value = teleop, color = SeriesTeleop)
                        }
                        Spacer(Modifier.height(7.dp))
                        Text(
                            text = "M${match.matchNumber}",
                            color = ResonanceMuted,
                            style = MaterialTheme.typography.labelSmall,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ChartBar(value: Float, color: Color) {
    Box(
        modifier = Modifier
            .width(14.dp)
            .height((116f * value / 5f).dp.coerceAtLeast(4.dp))
            .clip(RoundedCornerShape(topStart = 4.dp, topEnd = 4.dp))
            .background(color),
    )
}

@Composable
private fun LegendDot(label: String, color: Color) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(8.dp).background(color, RoundedCornerShape(2.dp)))
        Spacer(Modifier.width(7.dp))
        Text(
            text = label,
            color = ResonanceMuted,
            style = MaterialTheme.typography.labelSmall,
        )
    }
}

@Composable
private fun MatchHistoryTable(matches: List<MatchData>) {
    BrandCard(contentPadding = 0.dp) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val compact = maxWidth < 580.dp * LocalDensity.current.fontScale
            Column {
                if (!compact) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 18.dp, vertical = 8.dp),
                    ) {
                        TableLabel("Match", Modifier.width(80.dp))
                        TableLabel("Auto", Modifier.width(70.dp))
                        TableLabel("Teleop", Modifier.width(70.dp))
                        TableLabel("Status", Modifier.weight(1.1f))
                        TableLabel("Notes", Modifier.weight(1.5f))
                    }
                    Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
                }
                matches.forEachIndexed { index, match ->
                    if (compact) CompactHistoryRow(match) else MatchHistoryRow(match)
                    if (index < matches.lastIndex) Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
                }
            }
        }
    }
}

@Composable
private fun CompactHistoryRow(match: MatchData) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("M${match.matchNumber}", color = ResonanceText, style = MaterialTheme.typography.labelLarge)
            Text("Auto ${match.autoPerformance}", color = SeriesAuto, style = MaterialTheme.typography.labelMedium)
            Text("Teleop ${match.pointScoring}", color = SeriesTeleop, style = MaterialTheme.typography.labelMedium)
        }
        match.answers.forEach { (label, value) -> KeyValue(label, value) }
        if (match.special != specialOptions.first()) {
            Text(match.special, color = if (match.special == "Played Heavy Defense") ResonanceMuted else ResonanceWarning, style = MaterialTheme.typography.bodySmall)
        }
        if (match.text.isNotBlank()) {
            Spacer(Modifier.height(4.dp))
            Text(match.text, color = ResonanceSilver, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
private fun MatchHistoryRow(match: MatchData) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 18.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = "M${match.matchNumber}",
            color = ResonanceSilver,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.width(80.dp),
        )
        Text(
            text = match.autoPerformance,
            color = ResonanceText,
            style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.width(70.dp),
        )
        Text(
            text = match.pointScoring,
            color = ResonanceText,
            style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.width(70.dp),
        )
        Text(
            text = if (match.special == specialOptions.first()) "Normal" else shortStatus(match.special),
            color = if (match.special in listOf(specialOptions.first(), "Played Heavy Defense")) ResonanceMuted else ResonanceWarning,
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.weight(1.1f),
        )
        Text(
            text = match.text.ifBlank { "—" },
            color = ResonanceMuted,
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.weight(1.5f),
        )
    }
}

internal fun pluralize(count: Int, singular: String): String = when {
    count == 1 -> "$count $singular"
    singular.endsWith("ch") || singular.endsWith("sh") || singular.endsWith("s") || singular.endsWith("x") -> "$count ${singular}es"
    else -> "$count ${singular}s"
}

internal fun formatScore(value: Float): String = String.format(Locale.US, "%.2f", value)

internal fun formatAverage(value: Float): String = String.format(Locale.US, "%.1f", value)

/** The event's own questions, summed up over this robot's matches. */
@Composable
private fun QuestionsCard(matches: List<MatchData>) {
    val plan by SyncEngine.plan.collectAsState()
    val rows = remember(matches, plan) { Answers.summarize(matches, plan.fields) }
    if (rows.isEmpty()) return
    BrandCard {
        SectionHeading(title = "Event questions", subtitle = "Your form's own questions, over every match scouted.")
        Spacer(Modifier.height(6.dp))
        rows.forEach { KeyValue(it.label, it.value, note = it.detail) }
    }
}
