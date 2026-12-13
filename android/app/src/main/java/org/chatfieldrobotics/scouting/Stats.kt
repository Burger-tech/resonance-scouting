package org.chatfieldrobotics.scouting

import android.content.Context
import android.os.Environment
import android.util.Log
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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
import org.chatfieldrobotics.scouting.ui.theme.RedAlliance
import org.chatfieldrobotics.scouting.ui.theme.ResonanceLine
import org.chatfieldrobotics.scouting.ui.theme.ResonanceMuted
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSilver
import org.chatfieldrobotics.scouting.ui.theme.ResonanceText
import org.chatfieldrobotics.scouting.ui.theme.ResonanceWarning
import org.chatfieldrobotics.scouting.data.Reports
import org.chatfieldrobotics.scouting.data.SyncEngine
import org.json.JSONObject
import java.io.File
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
                        matchNumber = matchNumber,
                        scouterName = jsonObject.optString("scouterName", "Unknown"),
                        scoutingTeam = jsonObject.optString("scoutingTeam", "Unknown"),
                        robotNumber = robotNumber,
                        autoPerformance = jsonObject.optString("autoPerformance", "0"),
                        pointScoring = jsonObject.optString("pointScoring", "0"),
                        special = jsonObject.optString("special", "None"),
                        text = jsonObject.optString("text", ""),
                        timestamp = timestamp,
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
        val avgAuto = robotMatches.mapNotNull { it.autoPerformance.toFloatOrNull() }
            .average().toFloat().takeIf { !it.isNaN() } ?: 0f
        val avgTeleop = robotMatches.mapNotNull { it.pointScoring.toFloatOrNull() }
            .average().toFloat().takeIf { !it.isNaN() } ?: 0f
        val totalPerformance = (avgAuto * 0.75f + avgTeleop) / 2f
        RobotStats(
            robotNumber = robotNum,
            matches = robotMatches.sortedBy { it.matchNumber.toIntOrNull() ?: 0 },
            avgAuto = avgAuto,
            avgTeleop = avgTeleop,
            totalPerformance = totalPerformance,
        )
    }.sortedByDescending { it.totalPerformance }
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
fun Stats(navController: NavController) {
    val context = LocalContext.current
    val cachedMatches = remember { ScoutingRepository.matchesSnapshot() }
    var leaderboardStats by remember {
        mutableStateOf(cachedMatches?.let(::processRobotStats).orEmpty())
    }
    // The team number, not its stats, so the detail stays current as reports sync in.
    var selectedTeam by rememberSaveable { mutableStateOf<String?>(null) }
    var query by rememberSaveable { mutableStateOf("") }
    val boardState = rememberLazyListState()
    var loaded by remember { mutableStateOf(cachedMatches != null) }

    val revision by SyncEngine.revision.collectAsState()
    LaunchedEffect(revision) {
        val rawMatches = ScoutingRepository.loadMatches(context)
        leaderboardStats = withContext(Dispatchers.Default) { processRobotStats(rawMatches) }
        loaded = true
    }

    BackHandler(enabled = selectedTeam != null) {
        selectedTeam = null
    }

    ScoutingBackdrop {
        BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
            val contentWidth = minOf(maxWidth - 52.dp, 1160.dp)
            val robot = selectedTeam?.let { team -> leaderboardStats.firstOrNull { it.robotNumber == team } }
            val visibleStats = remember(leaderboardStats, query) {
                filterRobotStats(leaderboardStats, query)
            }
            if (robot == null) {
                Leaderboard(
                    stats = visibleStats,
                    allStats = leaderboardStats,
                    query = query,
                    onQueryChange = { query = it },
                    loaded = loaded,
                    onSelectRobot = { selectedTeam = it.robotNumber },
                    listState = boardState,
                    onStartScouting = { navController.navigateTopLevel(ScoutingRoutes.MATCH) },
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .width(contentWidth)
                        .fillMaxSize(),
                )
            } else {
                RobotDetail(
                    stats = robot,
                    onBack = { selectedTeam = null },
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
) {
    val totalReports = allStats.sumOf { it.matches.size }
    val visibleReports = stats.sumOf { it.matches.size }
    val topTeam = stats.firstOrNull()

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
                        "${pluralize(visibleReports, "matching report")}"
                    },
                )
                Spacer(Modifier.height(14.dp))
                PageHeading(
                    title = "Team board",
                    subtitle = when {
                        !loaded -> "Reading reports."
                        allStats.isEmpty() -> "Rankings appear after the first match reports."
                        query.isNotBlank() -> "${pluralize(visibleReports, "report")} matching this search across ${pluralize(stats.size, "team")}."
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
                    onSelectRobot = onSelectRobot,
                )
            }
        }
    }
}

@Composable
private fun LeaderboardTable(
    stats: List<RobotStats>,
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
                        rank = index + 1,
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
        TableLabel("Team", Modifier.weight(1f))
        TableLabel("Reports", Modifier.width(86.dp))
        TableLabel("Auto", Modifier.width(76.dp))
        TableLabel("Teleop", Modifier.width(76.dp))
        TableLabel("Composite", Modifier.width(76.dp))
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
        Text(
            text = rank.toString().padStart(2, '0'),
            color = if (rank == 1) ResonanceText else ResonanceMuted,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.width(44.dp),
        )
        Column(modifier = Modifier.weight(1f)) {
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
            Text(
                text = formatScore(stats.totalPerformance),
                color = ResonanceText,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.width(76.dp),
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
    stats: RobotStats,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
) {
    LazyColumn(
        modifier = modifier.padding(vertical = 20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item {
            PageHeading(
                title = "Team ${stats.robotNumber}",
                subtitle = "${pluralize(stats.matches.size, "report")} · composite ${formatScore(stats.totalPerformance)}",
                trailing = {
                    TextAction(text = "← All teams", onClick = onBack, color = ResonanceSilver)
                },
            )
        }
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
    Column(modifier = modifier.padding(horizontal = 16.dp, vertical = 10.dp)) {
        Text(
            text = label,
            color = ResonanceMuted,
            style = MaterialTheme.typography.labelSmall,
        )
        Text(
            text = value,
            color = color,
            style = MaterialTheme.typography.headlineLarge,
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
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.Bottom,
        ) {
            matches.forEach { match ->
                val auto = (match.autoPerformance.toFloatOrNull() ?: 0f).coerceIn(0f, 5f)
                val teleop = (match.pointScoring.toFloatOrNull() ?: 0f).coerceIn(0f, 5f)
                Column(
                    modifier = Modifier.weight(1f),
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
        matches.forEachIndexed { index, match ->
            MatchHistoryRow(match)
            if (index < matches.lastIndex) {
                Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
            }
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
            color = if (match.special == specialOptions.first()) ResonanceMuted else ResonanceWarning,
            style = MaterialTheme.typography.bodySmall,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1.1f),
        )
        Text(
            text = match.text.ifBlank { "—" },
            color = ResonanceMuted,
            style = MaterialTheme.typography.bodySmall,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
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
