package org.chatfieldrobotics.scouting

import android.content.Context
import android.os.Environment
import android.text.format.DateFormat
import android.text.format.DateUtils
import android.util.Log
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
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
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.navigation.NavController
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.chatfieldrobotics.scouting.data.answers
import org.chatfieldrobotics.scouting.data.Answers
import org.chatfieldrobotics.scouting.data.Reports
import org.chatfieldrobotics.scouting.data.Corrections
import org.chatfieldrobotics.scouting.data.EventPlan
import org.chatfieldrobotics.scouting.data.SyncEngine
import org.chatfieldrobotics.scouting.data.SyncStatus
import org.chatfieldrobotics.scouting.ui.BrandCard
import org.chatfieldrobotics.scouting.ui.KeepScreenOn
import org.chatfieldrobotics.scouting.ui.RosterPicker
import org.chatfieldrobotics.scouting.ui.theme.ResonanceControlLine
import org.chatfieldrobotics.scouting.ui.BrandTextField
import org.chatfieldrobotics.scouting.ui.PrimaryButton
import org.chatfieldrobotics.scouting.ui.RatingSelector
import org.chatfieldrobotics.scouting.ui.ScoutingBackdrop
import org.chatfieldrobotics.scouting.ui.ScrollPage
import org.chatfieldrobotics.scouting.ui.SectionHeading
import org.chatfieldrobotics.scouting.ui.theme.BlueAlliance
import org.chatfieldrobotics.scouting.ui.theme.DisplayFont
import org.chatfieldrobotics.scouting.ui.theme.RedAlliance
import org.chatfieldrobotics.scouting.ui.theme.ResonanceAccent
import org.chatfieldrobotics.scouting.ui.theme.ResonanceBlackSoft
import org.chatfieldrobotics.scouting.ui.theme.ResonanceError
import org.chatfieldrobotics.scouting.ui.theme.ResonanceLine
import org.chatfieldrobotics.scouting.ui.theme.ResonanceMuted
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSilver
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSuccess
import org.chatfieldrobotics.scouting.ui.theme.ResonanceText
import org.chatfieldrobotics.scouting.ui.theme.ResonanceWarning
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import androidx.compose.ui.text.TextStyle
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.foundation.clickable
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.fillMaxSize
import org.chatfieldrobotics.scouting.ui.theme.ResonanceBlack
import org.chatfieldrobotics.scouting.ui.TextAction
import androidx.compose.runtime.saveable.rememberSaveable

@Immutable
data class MatchData(
    val matchNumber: String,
    val scouterName: String,
    val scoutingTeam: String,
    val robotNumber: String,
    val autoPerformance: String,
    val pointScoring: String,
    val special: String,
    val text: String,
    val timestamp: Long = 0L,
    /** Document id on the server; see data/Reports.kt. */
    val id: String = "",
    val event: String = "",
    val answers: Map<String,String> = emptyMap(),
    val corrected: Boolean = false,
    val defense: Boolean = false,
) {
    fun toJsonString(): String {
        val json = JSONObject()
        if (id.isNotEmpty()) json.put("id", id)
        if (event.isNotEmpty()) json.put("event", event)
        if (answers.isNotEmpty()) json.put("answers", JSONObject(answers))
        json.put("matchNumber", matchNumber)
        json.put("scouterName", scouterName)
        json.put("scoutingTeam", scoutingTeam)
        json.put("robotNumber", robotNumber)
        json.put("autoPerformance", autoPerformance)
        json.put("pointScoring", pointScoring)
        json.put("special", special)
        if (defense) json.put("defense", true)
        json.put("text", text)
        json.put("timestamp", timestamp.takeIf { it > 0L } ?: System.currentTimeMillis())
        return json.toString()
    }
}

@Immutable
data class MatchSchedule(
    val matchNumber: String,
    val redTeams: List<String>,
    val blueTeams: List<String>,
    /** When it's due to start, epoch ms, or 0 if the schedule doesn't say. */
    val time: Long = 0L,
)

/** Writes the report to tablet storage (atomically) and returns its file name, or null on failure. */
fun saveMatchLocally(context: Context, match: MatchData): String? {
    return try {
        val jsonString = match.toJsonString()
        val dateFormat = SimpleDateFormat("yyyy-MM-dd_HH-mm-ss", Locale.US)
        val dateString = dateFormat.format(Date(match.timestamp.takeIf { it > 0 } ?: System.currentTimeMillis()))
        val scout = match.scouterName.filter { it.isLetterOrDigit() }.take(24)
        val filename = "${match.matchNumber}_${match.robotNumber}_${dateString}_$scout.json"
        val directory = context.getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS)
            ?: return null
        val target = File(directory, filename)
        val temporary = File(directory, ".$filename.tmp")
        temporary.writeText(jsonString)
        if (!temporary.renameTo(target)) {
            target.writeText(jsonString)
            temporary.delete()
        }
        Log.d("ScoutingApp", "Saved $filename successfully to external storage")
        filename
    } catch (e: Exception) {
        Log.e("ScoutingApp", "Failed to save match: ${e.message}")
        null
    }
}

/** Writes a fixed report over this tablet's file with the same id. False if there's no such file or it couldn't be written. */
fun rewriteMatchLocally(context: Context, match: MatchData): Boolean = try {
    val directory = context.getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS)
    val target = directory?.listFiles { _, name -> name.endsWith(".json") }
        ?.firstOrNull { runCatching { JSONObject(it.readText()).optString("id") }.getOrNull() == match.id }
    if (directory == null || target == null) false
    else {
        val temporary = File(directory, ".${target.name}.tmp")
        temporary.writeText(match.toJsonString())
        if (!temporary.renameTo(target)) {
            target.writeText(match.toJsonString())
            temporary.delete()
        }
        true
    }
} catch (e: Exception) {
    Log.e("ScoutingApp", "Failed to fix match: ${e.message}")
    false
}


/** Robot status options; the web dashboard's Scout page offers the same list. Defense is its own switch. */
val specialOptions = listOf(
    "None / Normal Operation",
    "Broke Down (Mechanical)",
    "Lost Connection / Died",
    "Tipped Over",
)

/** What older reports wrote in `special` for defense; read now as `defense = true`. */
const val LEGACY_DEFENSE = "Played Heavy Defense"
private const val JOIN = " + "

/** The problems in a report's `special`: none when it's normal. */
fun problemsOf(special: String): List<String> =
    special.split(JOIN).map { it.trim() }.filter { it.isNotEmpty() && it != specialOptions.first() && it != "None" && it != LEGACY_DEFENSE }

/** Several problems in one `special`, which older readers still see as a problem. */
fun joinProblems(problems: List<String>): String = problems.joinToString(JOIN).ifEmpty { specialOptions.first() }

private val ratingHints = listOf("Poor", "Below avg", "Average", "Strong", "Elite")

/** Driver-station seat this tablet watches: R1..R3, B1..B3. Picks the robot from the schedule. */
val STATION = stringPreferencesKey("station")
private val stations = listOf("R1", "R2", "R3", "B1", "B2", "B3")

/** The robot in [station] for [schedule], if both are known. */
fun robotAt(schedule: MatchSchedule?, station: String?): String? {
    if (schedule == null || station == null || station.length != 2) return null
    val index = station[1].digitToIntOrNull()?.minus(1) ?: return null
    val teams = if (station[0] == 'R') schedule.redTeams else schedule.blueTeams
    return teams.getOrNull(index)?.takeIf { it.isNotBlank() }
}

private val PLAYOFF = Regex("^(ef|qf|sf|f)(\\d+)m(\\d+)$")
private val PLAYOFF_LEVELS = listOf("ef", "qf", "sf", "f")

/**
 * Where a match falls in an event: qualifications by number ("12"), then
 * playoffs ("sf2m1", as imported from The Blue Alliance) by round, set and
 * game; anything else after those. The dashboard orders matches the same way.
 */
fun matchRank(match: String): Long {
    val m = match.trim().lowercase()
    m.toLongOrNull()?.let { return it }
    val po = PLAYOFF.matchEntire(m) ?: return Long.MAX_VALUE
    return 1_000_000L + PLAYOFF_LEVELS.indexOf(po.groupValues[1]) * 100_000L +
        po.groupValues[2].toLong() * 100L + po.groupValues[3].toLong()
}

/** The schedule's matches in the order they're played. */
fun scheduleOrder(registry: Map<String, MatchSchedule>): List<String> =
    registry.keys.sortedWith(compareBy<String>({ matchRank(it) }, { it }))

/**
 * The match after this one: the next on the schedule when there is one
 * (playoffs included; blank past its end rather than a made-up match),
 * otherwise "12" -> "13". Anything else stays as it is.
 */
fun nextMatchNumber(matchNumber: String, order: List<String> = emptyList()): String {
    val current = matchNumber.trim()
    if (order.isNotEmpty()) {
        val rank = if (current.isEmpty()) Long.MIN_VALUE else matchRank(current)
        return order.firstOrNull { matchRank(it) > rank }.orEmpty()
    }
    return current.toIntOrNull()?.plus(1)?.toString() ?: current
}

/** The match before this one, the same way. */
fun previousMatchNumber(matchNumber: String, order: List<String> = emptyList()): String {
    val current = matchNumber.trim()
    if (order.isNotEmpty()) {
        val rank = if (current.isEmpty()) Long.MAX_VALUE else matchRank(current)
        return order.lastOrNull { matchRank(it) < rank } ?: current
    }
    return current.toIntOrNull()?.takeIf { it > 1 }?.minus(1)?.toString() ?: current
}

/** Events hardly ever run this far ahead of the schedule, so a match due later than this hasn't been played. */
private const val EARLY_MS = 60 * 60_000L

/** Whether [report] was saved too long before its match was due to be about that match: a mistyped number (66 for 6). */
private fun tooEarly(report: MatchData, row: MatchSchedule): Boolean =
    row.time > 0 && report.timestamp > 0 && report.timestamp < row.time - EARLY_MS

/** Whether [report] shows its match was played: its robot is in it, and it wasn't saved long before. As on the dashboard (events.ts). */
private fun showsPlayed(report: MatchData, row: MatchSchedule): Boolean {
    val teams = row.redTeams + row.blueTeams
    return (teams.isEmpty() || report.robotNumber in teams) && !tooEarly(report, row)
}

/**
 * The match a scout should do next. With a schedule: from the latest match
 * anyone has reported on, the first one they haven't done whose robot still
 * needs a report. That's the robot in their shift's seat (matches on break are
 * passed over), else in this tablet's [station], else any. So someone joining
 * in the afternoon starts where everyone is, and a mistyped match number moves
 * nobody. Blank once the schedule is done, for the scout to type.
 *
 * Without a schedule: the one after the latest match they've reported, else match 1.
 */
fun suggestNextMatch(
    matches: List<MatchData>,
    scout: String,
    registry: Map<String, MatchSchedule>,
    plan: EventPlan = EventPlan(),
    station: String? = null,
): String {
    val name = scout.trim()
    fun mine(report: MatchData) = name.isNotEmpty() && report.scouterName.trim().equals(name, ignoreCase = true)
    val order = scheduleOrder(registry)
    if (order.isEmpty()) {
        val last = matches.asSequence()
            .filter(::mine)
            .map { it.matchNumber.trim() }
            .filter { it.isNotEmpty() && matchRank(it) != Long.MAX_VALUE }
            .maxByOrNull { matchRank(it) }
        return last?.let { nextMatchNumber(it) } ?: "1"
    }
    // Playoffs typed by hand, past the end of a schedule that only has the qualifications.
    val end = matchRank(order.last())
    if (matches.any { it.matchNumber !in registry && PLAYOFF.matches(it.matchNumber) && matchRank(it.matchNumber) > end }) return ""

    val byMatch = matches.groupBy { it.matchNumber }
    val latest = order.indexOfLast { match -> byMatch[match].orEmpty().any { showsPlayed(it, registry.getValue(match)) } }
    val left = order.drop(latest.coerceAtLeast(0)).filter { match ->
        byMatch[match].orEmpty().none { mine(it) && !tooEarly(it, registry.getValue(match)) }
    }
    return left.firstOrNull { match ->
        val row = registry.getValue(match)
        val seat = plan.seat(match, name)
        if (seat == "") return@firstOrNull false
        val done = byMatch[match].orEmpty().filter { showsPlayed(it, row) }.map { it.robotNumber }.toSet()
        val robot = robotAt(row, seat ?: station)
        val teams = row.redTeams + row.blueTeams
        if (robot != null) robot !in done else teams.isEmpty() || teams.any { it !in done }
    } ?: left.firstOrNull { plan.seat(it, name) == "" }.orEmpty() // on break for the rest of the schedule
}

/** The match after [match], passing over the ones where this scout is on break (unless that's all that's left). */
fun matchAfter(match: String, scout: String, registry: Map<String, MatchSchedule>, plan: EventPlan): String {
    val order = scheduleOrder(registry)
    val rank = matchRank(match)
    return order.firstOrNull { matchRank(it) > rank && plan.seat(it, scout) != "" } ?: nextMatchNumber(match, order)
}

/** The match to move on to after saving [report]: the one after it, or the suggested one if its number looks mistyped. */
fun matchAfterSaving(report: MatchData, matches: List<MatchData>, scout: String, registry: Map<String, MatchSchedule>, plan: EventPlan, station: String?): String {
    fun early(match: String) = registry[match]?.let { tooEarly(report, it) } == true
    val after = matchAfter(report.matchNumber, scout, registry, plan)
    if (!early(report.matchNumber)) return after
    // When the suggested match isn't due either, the event hasn't started: practice, not a typo.
    return suggestNextMatch(matches + report, scout, registry, plan, station).takeUnless(::early) ?: after
}

/** Whether a match after [match] has been reported, so [match] itself is over. */
fun matchIsOver(match: String, matches: List<MatchData>, registry: Map<String, MatchSchedule>): Boolean {
    val rank = matchRank(match)
    return matches.any { report ->
        val other = matchRank(report.matchNumber)
        // The top rank is for ids that aren't matches.
        other > rank && other != Long.MAX_VALUE && (registry.isEmpty() || registry[report.matchNumber]?.let { showsPlayed(report, it) } == true)
    }
}

/**
 * What an untouched form should show next: [shown] until that match is over, then the suggested one.
 * Scouts rate after the match, so while they watch it, someone else's report on the same robot mustn't
 * move the form. Another scout's name or a new schedule ([changed]) starts over.
 */
fun followMatch(
    shown: String,
    changed: Boolean,
    matches: List<MatchData>,
    scout: String,
    registry: Map<String, MatchSchedule>,
    plan: EventPlan,
    station: String?,
): String =
    if (shown.isNotBlank() && !changed && !matchIsOver(shown, matches, registry)) shown
    else suggestNextMatch(matches, scout, registry, plan, station)

/**
 * Why the match or team on a report looks mistyped, or null. It only warns:
 * substitutes and moved schedules are real. The dashboard's Scout page says the same.
 */
fun entryWarning(registry: Map<String, MatchSchedule>, matchNumber: String, robotNumber: String, now: Long, clock: (Long) -> String): String? {
    val match = Reports.canonicalNumber(matchNumber)
    if (registry.isEmpty() || match.isEmpty()) return null
    // Playoffs come later than the import, and are typed by hand until then.
    val row = registry[match] ?: return "Match $match isn't on the schedule. Check the match number.".takeIf { match.all(Char::isDigit) }
    if (row.time > 0 && now < row.time - EARLY_MS) return "Match $match isn't due until ${clock(row.time)}. Check the match number."
    val robot = Reports.canonicalNumber(robotNumber)
    if (robot.isNotEmpty() && robot !in row.redTeams && robot !in row.blueTeams) {
        return "Team $robot isn't in match $match. Check both numbers, unless it's a late substitute."
    }
    return null
}

/** "4:20 PM" today, or "Sat 9:05 AM" on another day, in the tablet's own format. */
private fun startClock(context: Context): (Long) -> String = { time ->
    val clock = DateFormat.getTimeFormat(context).format(Date(time))
    if (DateUtils.isToday(time)) clock else "${SimpleDateFormat("EEE", Locale.getDefault()).format(Date(time))} $clock"
}

private data class SavedReport(val match: MatchData)

@Composable
fun MatchScoring(navController: NavController) {
    val plan by SyncEngine.plan.collectAsState()
    androidx.compose.runtime.key(plan.event) { MatchForm(plan) }
}

@Composable
private fun MatchForm(plan: EventPlan) {
    var answers by rememberSaveable { mutableStateOf<Map<String,String>>(hashMapOf()) }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val cachedRegistry = remember { ScoutingRepository.registrySnapshot() }
    var matchRegistry by remember { mutableStateOf(cachedRegistry.orEmpty()) }
    val sync by SyncEngine.status.collectAsState()

    // Saveable, so a report in progress survives a trip to another tab or a rotation.
    var matchNumber by rememberSaveable { mutableStateOf("") }
    var robotNumber by rememberSaveable { mutableStateOf("") }
    var auto by rememberSaveable { mutableStateOf<Int?>(null) }
    var teleop by rememberSaveable { mutableStateOf<Int?>(null) }
    var special by rememberSaveable { mutableStateOf(specialOptions.first()) }
    var defense by rememberSaveable { mutableStateOf(false) }
    var notes by rememberSaveable { mutableStateOf("") }
    var station by rememberSaveable { mutableStateOf<String?>(null) }
    /** The id of the saved report being fixed, if any. */
    var fixing by rememberSaveable { mutableStateOf<String?>(null) }
    /** Whether the match was filled in for the scout, so the form keeps it up to date. Off once they pick a match or robot. */
    var following by rememberSaveable { mutableStateOf(false) }
    /** The scout and schedule the match was filled in for. */
    var followedFor by rememberSaveable { mutableStateOf("") }

    // Start from what's already in memory so the first frame shows the right scout.
    var scoutName by rememberSaveable { mutableStateOf(AppState.scouterName.takeUnless { it == "Unknown Scouter" }.orEmpty()) }
    var teamLabel by remember { mutableStateOf(AppState.teamNumber.takeUnless { it == "Unknown Team" }.orEmpty()) }
    var showErrors by rememberSaveable { mutableStateOf(false) }
    var saveError by remember { mutableStateOf<String?>(null) }
    var saved by remember { mutableStateOf<SavedReport?>(null) }
    var saving by remember { mutableStateOf(false) }
    var editingScout by rememberSaveable { mutableStateOf(scoutName.isBlank()) }
    val scroll = rememberScrollState()
    val haptics = LocalHapticFeedback.current
    val matchArea = remember { BringIntoViewRequester() }
    val ratingArea = remember { BringIntoViewRequester() }
    val reportArea = remember { BringIntoViewRequester() }

    // Everyone's reports for this event, to show who already covered a robot.
    var teamReports by remember { mutableStateOf(ScoutingRepository.matchesSnapshot().orEmpty()) }
    LaunchedEffect(sync.lastSync, saved) { teamReports = ScoutingRepository.loadMatches(context) }

    val draft = remember(plan.event) { Draft(context, "match-" + plan.event) }
    var ready by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        val preferences = context.dataStore.data.first()
        // Pick up a name changed in Settings, unless the scout is typing one here.
        val savedName = preferences[SCOUTER_NAME].orEmpty()
        if (!editingScout || scoutName.isBlank()) scoutName = savedName
        teamLabel = preferences[TEAM_NUMBER].orEmpty()
        station = preferences[STATION]?.takeIf { it in stations }
        if (savedName.isNotBlank()) AppState.scouterName = savedName
        if (teamLabel.isNotBlank()) AppState.teamNumber = teamLabel
        if (scoutName.isBlank()) editingScout = true
        if (cachedRegistry == null) matchRegistry = ScoutingRepository.loadRegistry(context)
        if (matchNumber.isBlank()) draft.read()?.let { d ->
            matchNumber = d.optString("match")
            robotNumber = d.optString("robot")
            auto = d.optInt("auto").takeIf { it in 1..5 }
            teleop = d.optInt("teleop").takeIf { it in 1..5 }
            special = d.optString("special", specialOptions.first())
            defense = d.optBoolean("defense")
            notes = d.optString("notes")
            answers = HashMap(d.answers())
            scoutName = d.optString("scout", scoutName)
            fixing = d.optString("fix").ifEmpty { null }
        }
        // Start on this scout's next match, with the robot in their seat filled in.
        if (matchNumber.isBlank()) following = true
        ready = true
    }

    val started = fixing != null || auto != null || teleop != null || special != specialOptions.first() || defense || notes.isNotBlank() || answers.isNotEmpty()
    val followKey = "${matchRegistry.hashCode()} $scoutName"
    // The first sync, a new schedule or another scout's name can change which match is next. It
    // follows along until the scout starts the form or picks something.
    LaunchedEffect(ready, following, matchNumber, teamReports, matchRegistry, plan, scoutName, station, started) {
        if (!ready || !following || started) return@LaunchedEffect
        val changed = followedFor != followKey
        val next = followMatch(matchNumber, changed, ScoutingRepository.loadMatches(context), scoutName, matchRegistry, plan, station)
        matchNumber = next
        robotNumber = robotAt(matchRegistry[next], plan.seat(next, scoutName) ?: station).orEmpty()
        followedFor = followKey
    }

    LaunchedEffect(ready, matchNumber, robotNumber, auto, teleop, special, defense, notes, answers, scoutName, saving, fixing) {
        if (!ready || saving) return@LaunchedEffect
        draft.write(if (started) JSONObject().put("match", matchNumber).put("robot", robotNumber)
            .put("auto", auto).put("teleop", teleop).put("notes", notes).put("special", special).put("defense", defense)
            .put("answers", JSONObject(answers)).put("scout", scoutName).put("fix", fixing) else null)
    }

    val assignment = plan.seat(matchNumber, scoutName)
    LaunchedEffect(plan, assignment, matchNumber) {
        if (plan.event.isNotBlank()) matchRegistry = plan.schedule
        if (assignment != null && auto == null && teleop == null && notes.isBlank()) {
            robotNumber = robotAt(matchRegistry[matchNumber], assignment).orEmpty()
        }
    }
    val schedule = matchRegistry[matchNumber.trim()]

    fun selectMatch(value: String) {
        following = false
        matchNumber = value.filter(Char::isLetterOrDigit).lowercase().take(8)
        val scheduled = matchRegistry[matchNumber]
        robotNumber = robotAt(scheduled, plan.seat(matchNumber, scoutName) ?: station) ?: if (scheduled != null) "" else robotNumber
        saved = null
    }

    fun chooseStation(value: String?) {
        station = value
        robotAt(schedule, value)?.let { robotNumber = it }
        scope.launch { context.dataStore.edit { p -> if (value == null) p.remove(STATION) else p[STATION] = value } }
    }

    val missing = buildList {
        if (matchNumber.isBlank()) add("match")
        if (robotNumber.isBlank()) add("team")
        if (auto == null) add("auto")
        if (teleop == null) add("teleop")
        if (scoutName.isBlank()) add("scout")
    }

    fun submit() {
        if (saving) return
        focus.clearFocus()
        if (missing.isNotEmpty()) {
            showErrors = true
            saveError = null
            haptics.performHapticFeedback(HapticFeedbackType.Reject)
            // Take the scout straight to the first thing that needs fixing.
            scope.launch {
                when {
                    "match" in missing || "team" in missing -> matchArea.bringIntoView()
                    "auto" in missing || "teleop" in missing -> ratingArea.bringIntoView()
                    else -> { editingScout = true; reportArea.bringIntoView() }
                }
            }
            return
        }
        saving = true
        scope.launch {
            try {
                if (scoutName.trim() != AppState.scouterName) {
                    context.dataStore.edit { it[SCOUTER_NAME] = scoutName.trim() }
                    AppState.scouterName = scoutName.trim()
                }
                val now = System.currentTimeMillis()
                val matchKey = Reports.canonicalNumber(matchNumber)
                val robotKey = Reports.canonicalNumber(robotNumber)
                val original = fixing?.let { id -> withContext(Dispatchers.IO) { loadAllMatchesLocally(context).firstOrNull { it.id == id } } }
                val fresh = MatchData(
                    event = plan.event,
                    answers = Answers.fillUntouched(answers, plan.fields),
                    matchNumber = matchKey,
                    scouterName = scoutName.trim(),
                    scoutingTeam = teamLabel.ifBlank { AppState.teamNumber },
                    robotNumber = robotKey,
                    autoPerformance = auto.toString(),
                    pointScoring = teleop.toString(),
                    special = special,
                    defense = defense,
                    text = notes.trim(),
                    timestamp = now,
                    id = Reports.newId(matchKey, robotKey, now),
                )
                // A fix keeps the report's id, time and event, so it replaces the report everywhere.
                // It stays the report of the scout who saved it; whoever fixes it goes in its history.
                val match = original?.let { fresh.copy(id = it.id, timestamp = it.timestamp, event = it.event, scouterName = it.scouterName, scoutingTeam = it.scoutingTeam) } ?: fresh
                val stored = if (original != null) SyncEngine.fix(context, match, original, scoutName.trim())
                else withContext(Dispatchers.IO) { saveMatchLocally(context, match) } != null
                if (stored) {
                    draft.write(null)
                    if (original == null) ScoutingRepository.onReportSaved(match)
                    fixing = null
                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                    saved = SavedReport(match)
                    editingScout = false
                    saveError = null
                    showErrors = false
                    // Ready for the next match: same seat, next robot.
                    val next = matchAfterSaving(match, teamReports, scoutName, matchRegistry, plan, station)
                    // Someone catching up on old matches by hand carries on from there.
                    following = following || !matchIsOver(match.matchNumber, teamReports, matchRegistry)
                    followedFor = followKey
                    matchNumber = next
                    robotNumber = robotAt(matchRegistry[next], plan.seat(next, scoutName) ?: station).orEmpty()
                    auto = null
                    teleop = null
                    special = specialOptions.first()
                    defense = false
                    notes = ""
                    answers = hashMapOf()
                    // Back to the top: the saved banner and the next robot are there.
                    scroll.animateScrollTo(0)
                } else {
                    saveError = "Couldn't write the report to tablet storage. Is the storage full?"
                }
            } finally {
                saving = false
            }
        }
    }

    KeepScreenOn()
    val matchKey = Reports.canonicalNumber(matchNumber.trim())
    val inMatch = teamReports.filter { it.matchNumber == matchKey && it.id != fixing }
    val scoutsByTeam = inMatch.groupBy({ it.robotNumber }, { it.scouterName.ifBlank { "someone" } })
    val roster = plan.scoutNames
    val offShifts = plan.shifts.isNotEmpty() && scoutName.isNotBlank() && roster.none { it.equals(scoutName.trim(), ignoreCase = true) }

    ScoutingBackdrop {
        Column(Modifier.fillMaxSize()) {
            ScrollPage(modifier = Modifier.weight(1f), maxWidth = 1160.dp, scrollState = scroll) {
                if (plan.event.isNotBlank()) {
                    Text(plan.event + when (assignment) {
                        null -> ""
                        "" -> " · Break"
                        else -> " · Assigned $assignment"
                    }, color = ResonanceText)
                }

                saved?.let { s ->
                    // Once the next report is started, fixing this one would throw it away.
                    val nextStarted = auto != null || teleop != null || special != specialOptions.first() || defense || notes.isNotBlank() || answers.isNotEmpty()
                    SavedBanner(
                        s.match,
                        sync,
                        canFix = !nextStarted && Corrections.canFix(s.match),
                        onUndoAdvance = { following = false; matchNumber = s.match.matchNumber; robotNumber = s.match.robotNumber; saved = null },
                        onFix = {
                            fixing = s.match.id
                            matchNumber = s.match.matchNumber
                            robotNumber = s.match.robotNumber
                            auto = s.match.autoPerformance.toIntOrNull()?.takeIf { it in 1..5 }
                            teleop = s.match.pointScoring.toIntOrNull()?.takeIf { it in 1..5 }
                            special = s.match.special
                            defense = s.match.defense
                            notes = s.match.text
                            answers = HashMap(s.match.answers)
                            saved = null
                        },
                    )
                }
                fixing?.let {
                    FixingBanner(onCancel = {
                        fixing = null
                        val next = matchAfter(matchNumber, scoutName, matchRegistry, plan)
                        following = true
                        matchNumber = next
                        robotNumber = robotAt(matchRegistry[next], plan.seat(next, scoutName) ?: station).orEmpty()
                        auto = null
                        teleop = null
                        special = specialOptions.first()
                        defense = false
                        notes = ""
                        answers = hashMapOf()
                    })
                }

                BoxWithConstraints {
                    val wide = maxWidth >= 900.dp
                    val matchPanel = @Composable { modifier: Modifier ->
                        MatchPanel(
                            matchNumber = matchNumber,
                            robotNumber = robotNumber,
                            schedule = schedule,
                            warning = entryWarning(matchRegistry, matchNumber, robotNumber, System.currentTimeMillis(), startClock(context)),
                            station = assignment ?: station,
                            covered = scoutsByTeam,
                            showErrors = showErrors,
                            order = scheduleOrder(matchRegistry),
                            onMatchNumberChange = ::selectMatch,
                            onRobotNumberChange = {
                                following = false
                                robotNumber = it.filter(Char::isDigit).trimStart('0').take(5)
                                saved = null
                            },
                            onStationChange = ::chooseStation,
                            modifier = modifier.bringIntoViewRequester(matchArea),
                        )
                    }
                    val ratingPanel = @Composable { modifier: Modifier ->
                        BrandCard(modifier = modifier.bringIntoViewRequester(ratingArea)) {
                            SectionHeading(title = "Performance", subtitle = "1 is poor, 3 is typical at this event, 5 is elite.")
                            Spacer(Modifier.height(12.dp))
                            RatingBlock("Autonomous", auto, { auto = it }, showErrors && auto == null)
                            Spacer(Modifier.height(14.dp))
                            RatingBlock("Teleop scoring", teleop, { teleop = it }, showErrors && teleop == null)
                            ExtraFields(plan, "match", answers) { answers = HashMap(it) }
                        }
                    }
                    val reportPanel = @Composable { modifier: Modifier ->
                        ReportPanel(
                            special = special,
                            defense = defense,
                            notes = notes,
                            scoutName = scoutName,
                            teamLabel = teamLabel,
                            roster = roster,
                            offShifts = offShifts,
                            showErrors = showErrors,
                            editingScout = editingScout,
                            onSpecialChange = { special = it },
                            onDefenseChange = { defense = it },
                            onNotesChange = { notes = it },
                            onScoutChange = { scoutName = it },
                            onEditScout = { editingScout = true },
                            modifier = modifier.bringIntoViewRequester(reportArea),
                        )
                    }
                    if (wide) {
                        Row(horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.Top) {
                            Column(Modifier.weight(1.4f), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                                matchPanel(Modifier.fillMaxWidth())
                                ratingPanel(Modifier.fillMaxWidth())
                            }
                            reportPanel(Modifier.weight(0.9f))
                        }
                    } else {
                        Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                            matchPanel(Modifier.fillMaxWidth())
                            ratingPanel(Modifier.fillMaxWidth())
                            reportPanel(Modifier.fillMaxWidth())
                        }
                    }
                }
                Spacer(Modifier.height(20.dp))
            }
            SaveBar(
                matchNumber = matchNumber,
                robotNumber = robotNumber,
                missing = missing,
                showErrors = showErrors,
                saveError = saveError,
                saving = saving,
                fixing = fixing != null,
                onSave = ::submit,
            )
        }
    }
}

/** Always in reach: what this report is, what's still missing, and Save. */
@Composable
private fun SaveBar(
    matchNumber: String,
    robotNumber: String,
    missing: List<String>,
    showErrors: Boolean,
    saveError: String?,
    saving: Boolean,
    fixing: Boolean,
    onSave: () -> Unit,
) {
    val (hint, hintColor) = when {
        saveError != null -> saveError to ResonanceError
        missing.isEmpty() -> "Ready to save" to ResonanceSuccess
        else -> "Missing ${missing.joinToString(", ")}" to (if (showErrors) ResonanceError else ResonanceMuted)
    }
    Box(
        Modifier
            .fillMaxWidth()
            .background(ResonanceBlack)
            .drawBehind { drawLine(ResonanceLine, Offset(0f, 0f), Offset(size.width, 0f), 1.dp.toPx()) },
        contentAlignment = Alignment.Center,
    ) {
        Row(
            modifier = Modifier
                .widthIn(max = 1160.dp)
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(
                    text = buildString {
                        append(if (matchNumber.isBlank()) "Match ?" else "Match $matchNumber")
                        append(" · ")
                        append(if (robotNumber.isBlank()) "Team ?" else "Team $robotNumber")
                    },
                    color = ResonanceText,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    hint, color = hintColor, style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            }
            Spacer(Modifier.width(12.dp))
            PrimaryButton(
                text = if (saving) "Saving…" else if (fixing) "Save fix" else "Save report",
                onClick = onSave,
                enabled = !saving,
                modifier = Modifier.heightIn(min = 52.dp),
            )
        }
    }
}

@Composable
private fun SavedBanner(match: MatchData, sync: SyncStatus, canFix: Boolean, onUndoAdvance: () -> Unit, onFix: () -> Unit) {
    val uploaded = sync.state == SyncStatus.State.SYNCED && sync.pending == 0
    val color = if (uploaded || sync.state == SyncStatus.State.OFFLINE) ResonanceSuccess else ResonanceWarning
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(bottom = 14.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(color.copy(alpha = 0.08f))
            .border(1.dp, color.copy(alpha = 0.4f), RoundedCornerShape(8.dp))
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text("Saved · Team ${match.robotNumber} in M${match.matchNumber}", color = ResonanceText, style = MaterialTheme.typography.titleMedium)
            Text(
                when {
                    sync.state == SyncStatus.State.OFFLINE -> "Kept on this tablet. Plug into the server computer by USB to copy it over."
                    uploaded && sync.overUsb -> "Copied to the server over USB. Ready for the next match."
                    uploaded -> "Uploaded to the team. Ready for the next match."
                    sync.state == SyncStatus.State.ERROR -> "On the tablet; it uploads when the server is reachable."
                    else -> "Uploading… Ready for the next match."
                },
                color = ResonanceMuted,
                style = MaterialTheme.typography.bodySmall,
            )
        }
        if (canFix) BannerAction("Fix", onFix)
        BannerAction("Back to M${match.matchNumber}", onUndoAdvance)
    }
}

@Composable
private fun BannerAction(text: String, onClick: () -> Unit) {
    Text(
        text,
        color = ResonanceAccent,
        style = MaterialTheme.typography.labelLarge,
        modifier = Modifier
            .clip(RoundedCornerShape(4.dp))
            .selectable(selected = false, role = Role.Button, onClick = onClick)
            .heightIn(min = 48.dp)
            .wrapContentHeight()
            .padding(horizontal = 8.dp),
    )
}

@Composable
private fun FixingBanner(onCancel: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(bottom = 14.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(ResonanceWarning.copy(alpha = 0.08f))
            .border(1.dp, ResonanceWarning.copy(alpha = 0.4f), RoundedCornerShape(8.dp))
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text("Fixing your saved report", color = ResonanceText, style = MaterialTheme.typography.titleMedium)
            Text("Change what's wrong and tap Save fix. It replaces the report you saved.", color = ResonanceMuted, style = MaterialTheme.typography.bodySmall)
        }
        BannerAction("Cancel", onCancel)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MatchPanel(
    matchNumber: String,
    robotNumber: String,
    schedule: MatchSchedule?,
    /** What looks mistyped, if anything. */
    warning: String?,
    station: String?,
    /** Teams in this match that already have reports, with who scouted them. */
    covered: Map<String, List<String>>,
    showErrors: Boolean,
    /** The event's matches in playing order (empty without a schedule). */
    order: List<String>,
    onMatchNumberChange: (String) -> Unit,
    onRobotNumberChange: (String) -> Unit,
    onStationChange: (String?) -> Unit,
    modifier: Modifier = Modifier,
) {
    BrandCard(modifier = modifier) {
        val bigNumber = TextStyle(fontFamily = DisplayFont, fontWeight = FontWeight.Bold, fontSize = 28.sp)
        val playoffKeys = order.any { it.toIntOrNull() == null } || matchNumber.trim().let { it.isNotEmpty() && it.toIntOrNull() == null } ||
            (order.isNotEmpty() && matchNumber.isBlank())
        val matchField = @Composable { fieldModifier: Modifier ->
            Column(fieldModifier) {
                Text("MATCH", color = ResonanceMuted, style = MaterialTheme.typography.labelSmall)
                Spacer(Modifier.height(6.dp))
                Row(Modifier.height(IntrinsicSize.Min), verticalAlignment = Alignment.CenterVertically) {
                    StepButton("−", enabled = previousMatchNumber(matchNumber, order) != matchNumber.trim()) {
                        onMatchNumberChange(previousMatchNumber(matchNumber, order))
                    }
                    Spacer(Modifier.width(8.dp))
                    BrandTextField(
                        value = matchNumber,
                        onValueChange = onMatchNumberChange,
                        label = null,
                        placeholder = "#",
                        textStyle = bigNumber.copy(textAlign = TextAlign.Center),
                        // Letters too once playoffs come ("sf2m1"), or past the end of the schedule.
                        keyboardType = if (playoffKeys) KeyboardType.Ascii else KeyboardType.Number,
                        isError = showErrors && matchNumber.isBlank(),
                        modifier = Modifier.weight(1f).semantics { contentDescription = "Match number" },
                    )
                    Spacer(Modifier.width(8.dp))
                    StepButton("+") { onMatchNumberChange(if (order.isEmpty()) nextMatchNumber(matchNumber.ifBlank { "0" }) else nextMatchNumber(matchNumber, order)) }
                }
            }
        }
        val teamField = @Composable { fieldModifier: Modifier ->
            Column(fieldModifier) {
                Text("TEAM", color = ResonanceMuted, style = MaterialTheme.typography.labelSmall)
                Spacer(Modifier.height(6.dp))
                BrandTextField(
                    value = robotNumber,
                    onValueChange = onRobotNumberChange,
                    label = null,
                    placeholder = "#",
                    modifier = Modifier.semantics { contentDescription = "Team number" },
                    textStyle = bigNumber.copy(textAlign = TextAlign.Center),
                    keyboardType = KeyboardType.Number,
                    isError = showErrors && robotNumber.isBlank(),
                )
            }
        }
        BoxWithConstraints {
            if (maxWidth < 310.dp * LocalDensity.current.fontScale.coerceAtLeast(1f)) {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    matchField(Modifier.fillMaxWidth())
                    teamField(Modifier.fillMaxWidth())
                }
            } else {
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
                    matchField(Modifier.weight(if (this@BoxWithConstraints.maxWidth < 460.dp) 1.65f else 1f))
                    teamField(Modifier.weight(1f))
                }
            }
        }

        if (schedule != null) {
            Spacer(Modifier.height(14.dp))
            AllianceRow("Red", schedule.redTeams, RedAlliance, robotNumber, covered.keys, onRobotNumberChange)
            Spacer(Modifier.height(8.dp))
            AllianceRow("Blue", schedule.blueTeams, BlueAlliance, robotNumber, covered.keys, onRobotNumberChange)
        }
        warning?.let {
            Spacer(Modifier.height(10.dp))
            Text(it, color = ResonanceWarning, style = MaterialTheme.typography.bodySmall)
        }
        covered[Reports.canonicalNumber(robotNumber.trim())]?.let { scouts ->
            Spacer(Modifier.height(10.dp))
            Text(
                "Team $robotNumber already has ${if (scouts.size == 1) "a report" else "${scouts.size} reports"} in this match " +
                    "(${scouts.distinct().joinToString(", ")}). Saving adds a second opinion.",
                color = ResonanceWarning,
                style = MaterialTheme.typography.bodySmall,
            )
        }

        Spacer(Modifier.height(12.dp))
        Text(
            when {
                station == null -> "Choose a seat to fill in the team from the schedule."
                schedule == null -> "Seat $station · No schedule for this match. Enter a team above."
                robotAt(schedule, station) != robotNumber -> "Seat $station · Team changed for this match."
                else -> "Seat $station · Team fills in automatically"
            },
            color = ResonanceSilver,
            style = MaterialTheme.typography.bodySmall,
        )
        Spacer(Modifier.height(6.dp))
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val seatsPerRow = if (maxWidth >= 318.dp) 6 else 3
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                stations.chunked(seatsPerRow).forEach { group ->
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        group.forEach { s ->
                            val selected = s == station
                            ChoiceChip(
                                text = s,
                                selected = selected,
                                color = if (s.startsWith("R")) RedAlliance else BlueAlliance,
                                onClick = { onStationChange(if (selected) null else s) },
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun StepButton(label: String, enabled: Boolean = true, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .width(48.dp)
            .fillMaxHeight()
            .clip(RoundedCornerShape(8.dp))
            .background(ResonanceBlackSoft)
            .border(1.dp, ResonanceControlLine, RoundedCornerShape(8.dp))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = if (label == "+") "Next match" else "Previous match" },
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = if (enabled) ResonanceText else ResonanceMuted, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun AllianceRow(label: String, teams: List<String>, color: Color, selectedTeam: String, covered: Set<String>, onPick: (String) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(8.dp).background(color, CircleShape))
        Spacer(Modifier.width(8.dp))
        Text(label.uppercase(), color = ResonanceMuted, style = MaterialTheme.typography.labelSmall, modifier = Modifier.width(40.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.weight(1f)) {
            teams.forEach { team ->
                val selected = team == selectedTeam
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .height(52.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(if (selected) color.copy(alpha = 0.22f) else ResonanceBlackSoft)
                        .border(if (selected) 2.dp else 1.dp, if (selected) color else ResonanceControlLine, RoundedCornerShape(8.dp))
                        .selectable(selected = selected, role = Role.RadioButton, onClick = { onPick(team) })
                        .semantics { if (team in covered) contentDescription = "$team, already scouted" },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        if (team in covered) "$team ✓" else team,
                        color = if (selected) ResonanceText else color,
                        fontFamily = DisplayFont,
                        fontWeight = FontWeight.Bold,
                        fontSize = 22.sp,
                    )
                }
            }
        }
    }
}

/** A pill choice: radio by default, or a checkbox for multi-select groups. */
@Composable
internal fun ChoiceChip(text: String, selected: Boolean, color: Color, onClick: () -> Unit, role: Role = Role.RadioButton, modifier: Modifier = Modifier) {
    val haptics = LocalHapticFeedback.current
    Box(
        modifier = modifier
            .widthIn(min = 48.dp)
            .heightIn(min = 48.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(if (selected) color.copy(alpha = 0.18f) else Color.Transparent)
            .border(1.dp, if (selected) color else ResonanceControlLine, RoundedCornerShape(12.dp))
            .selectable(selected = selected, role = role, onClick = {
                haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                onClick()
            })
            .padding(horizontal = 12.dp, vertical = 11.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, color = if (selected) ResonanceText else ResonanceSilver, style = MaterialTheme.typography.labelLarge)
    }
}

@Composable
private fun RatingBlock(title: String, value: Int?, onValueChange: (Int?) -> Unit, isError: Boolean) {
    Column {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
            Text(title, color = ResonanceText, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
            Text(
                value?.let { "$it · ${ratingHints[it - 1]}" } ?: if (isError) "Pick one" else "Not rated",
                color = when {
                    value != null -> ResonanceAccent
                    isError -> ResonanceError
                    else -> ResonanceMuted
                },
                style = MaterialTheme.typography.labelLarge,
            )
        }
        Spacer(Modifier.height(8.dp))
        RatingSelector(value = value, onValueChange = onValueChange, isError = isError, hints = ratingHints)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ReportPanel(
    special: String,
    defense: Boolean,
    notes: String,
    scoutName: String,
    teamLabel: String,
    /** The scouts on the event's shifts; empty without shifts. */
    roster: List<String>,
    /** The name isn't on any shift, so no seat gets assigned. */
    offShifts: Boolean,
    showErrors: Boolean,
    editingScout: Boolean,
    onSpecialChange: (String) -> Unit,
    onDefenseChange: (Boolean) -> Unit,
    onNotesChange: (String) -> Unit,
    onScoutChange: (String) -> Unit,
    onEditScout: () -> Unit,
    modifier: Modifier = Modifier,
) {
    BrandCard(modifier = modifier) {
        SectionHeading(title = "Robot status")
        Spacer(Modifier.height(12.dp))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val problems = problemsOf(special)
            specialOptions.forEachIndexed { i, option ->
                val on = if (i == 0) problems.isEmpty() else option in problems
                ChoiceChip(
                    text = if (i == 0) "Normal" else option,
                    selected = on,
                    color = if (i == 0) ResonanceSuccess else ResonanceWarning,
                    role = if (i == 0) Role.RadioButton else Role.Checkbox,
                    onClick = {
                        onSpecialChange(if (i == 0) specialOptions.first() else joinProblems(if (on) problems - option else problems + option))
                    },
                )
            }
        }
        Spacer(Modifier.height(10.dp))
        ChoiceChip(
            text = "Played heavy defense",
            selected = defense,
            color = ResonanceSuccess,
            onClick = { onDefenseChange(!defense) },
            role = Role.Checkbox,
        )
        Spacer(Modifier.height(14.dp))
        BrandTextField(
            value = notes,
            onValueChange = onNotesChange,
            label = "Notes",
            placeholder = "Cycle speed, where it scores, defense…",
            singleLine = false,
            minLines = 4,
            modifier = Modifier.heightIn(min = 116.dp),
        )
        Spacer(Modifier.height(10.dp))
        if (editingScout) {
            RosterPicker(roster, scoutName, onScoutChange)
            BrandTextField(
                value = scoutName,
                onValueChange = onScoutChange,
                label = if (roster.isEmpty()) "Scout" else "Or type a name",
                placeholder = "Your name",
                isError = showErrors && scoutName.isBlank(),
                supportingText = when {
                    offShifts -> "Not on this event's shifts, so no seat is assigned. Pick your name above if it's there."
                    teamLabel.isNotBlank() -> "Scouting for FRC $teamLabel"
                    else -> null
                },
            )
        } else {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = if (teamLabel.isNotBlank()) "Scouting as $scoutName for FRC $teamLabel" else "Scouting as $scoutName",
                    color = ResonanceMuted,
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.weight(1f),
                )
                TextAction(text = "Change", onClick = onEditScout, color = ResonanceSilver)
            }
            if (offShifts) {
                Text(
                    "Not on this event's shifts, so no seat is assigned.",
                    color = ResonanceWarning,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
    }
}
