package org.chatfieldrobotics.scouting

import android.content.Context
import android.os.Environment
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
import org.chatfieldrobotics.scouting.data.Reports
import org.chatfieldrobotics.scouting.data.SyncEngine
import org.chatfieldrobotics.scouting.data.SyncStatus
import org.chatfieldrobotics.scouting.ui.BrandCard
import org.chatfieldrobotics.scouting.ui.BrandTextField
import org.chatfieldrobotics.scouting.ui.PageHeading
import org.chatfieldrobotics.scouting.ui.PrimaryButton
import org.chatfieldrobotics.scouting.ui.RatingSelector
import org.chatfieldrobotics.scouting.ui.ScoutingBackdrop
import org.chatfieldrobotics.scouting.ui.ScrollPage
import org.chatfieldrobotics.scouting.ui.SecondaryButton
import org.chatfieldrobotics.scouting.ui.SectionHeading
import org.chatfieldrobotics.scouting.ui.StatusPill
import org.chatfieldrobotics.scouting.ui.theme.BlueAlliance
import org.chatfieldrobotics.scouting.ui.theme.DisplayFont
import org.chatfieldrobotics.scouting.ui.theme.RedAlliance
import org.chatfieldrobotics.scouting.ui.theme.ResonanceAccent
import org.chatfieldrobotics.scouting.ui.theme.ResonanceAccentDark
import org.chatfieldrobotics.scouting.ui.theme.ResonanceBlackSoft
import org.chatfieldrobotics.scouting.ui.theme.ResonanceBrand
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
) {
    fun toJsonString(): String {
        val json = JSONObject()
        if (id.isNotEmpty()) json.put("id", id)
        json.put("matchNumber", matchNumber)
        json.put("scouterName", scouterName)
        json.put("scoutingTeam", scoutingTeam)
        json.put("robotNumber", robotNumber)
        json.put("autoPerformance", autoPerformance)
        json.put("pointScoring", pointScoring)
        json.put("special", special)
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


/** Robot status options; the web dashboard's Scout page offers the same list. */
val specialOptions = listOf(
    "None / Normal Operation",
    "Broke Down (Mechanical)",
    "Lost Connection / Died",
    "Tipped Over",
    "Played Heavy Defense",
)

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

/** "12" -> "13"; anything non-numeric stays as it is. */
fun nextMatchNumber(matchNumber: String): String = matchNumber.trim().toIntOrNull()?.plus(1)?.toString() ?: matchNumber

/**
 * The match a scout should do next: one past the highest match they've reported,
 * else the first match on the schedule, else match 1.
 */
fun suggestNextMatch(matches: List<MatchData>, scout: String, registry: Map<String, MatchSchedule>): String {
    val name = scout.trim()
    val last = matches.asSequence()
        .filter { name.isNotEmpty() && it.scouterName.trim().equals(name, ignoreCase = true) }
        .mapNotNull { it.matchNumber.trim().toIntOrNull() }
        .maxOrNull()
    if (last != null) return (last + 1).toString()
    return registry.keys.mapNotNull { it.trim().toIntOrNull() }.minOrNull()?.toString() ?: "1"
}

private data class SavedReport(val match: MatchData)

@Composable
fun MatchScoring(navController: NavController) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val cachedRegistry = remember { ScoutingRepository.registrySnapshot() }
    var matchRegistry by remember { mutableStateOf(cachedRegistry.orEmpty()) }
    val sync by SyncEngine.status.collectAsState()

    var matchNumber by remember { mutableStateOf("") }
    var robotNumber by remember { mutableStateOf("") }
    var auto by remember { mutableStateOf<Int?>(null) }
    var teleop by remember { mutableStateOf<Int?>(null) }
    var special by remember { mutableStateOf(specialOptions.first()) }
    var notes by remember { mutableStateOf("") }
    var station by remember { mutableStateOf<String?>(null) }

    var scoutName by remember { mutableStateOf("") }
    var teamLabel by remember { mutableStateOf("") }
    var showErrors by remember { mutableStateOf(false) }
    var saveError by remember { mutableStateOf<String?>(null) }
    var saved by remember { mutableStateOf<SavedReport?>(null) }
    var saving by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        val preferences = context.dataStore.data.first()
        scoutName = preferences[SCOUTER_NAME].orEmpty()
        teamLabel = preferences[TEAM_NUMBER].orEmpty()
        station = preferences[STATION]?.takeIf { it in stations }
        if (scoutName.isNotBlank()) AppState.scouterName = scoutName
        if (teamLabel.isNotBlank()) AppState.teamNumber = teamLabel
        if (cachedRegistry == null) matchRegistry = ScoutingRepository.loadRegistry(context)
        // Start on this scout's next match, with the robot in their seat filled in.
        if (matchNumber.isBlank()) {
            val next = suggestNextMatch(ScoutingRepository.loadMatches(context), scoutName, matchRegistry)
            matchNumber = next
            robotAt(matchRegistry[next], station)?.let { robotNumber = it }
        }
    }

    val schedule = matchRegistry[matchNumber.trim()]

    fun selectMatch(value: String) {
        matchNumber = value.filter(Char::isLetterOrDigit).take(8)
        val scheduled = matchRegistry[matchNumber]
        robotNumber = robotAt(scheduled, station) ?: if (scheduled != null) "" else robotNumber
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
        if (missing.isNotEmpty()) {
            showErrors = true
            saveError = "Fill in the highlighted fields."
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
                val match = MatchData(
                    matchNumber = matchNumber.trim(),
                    scouterName = scoutName.trim(),
                    scoutingTeam = teamLabel.ifBlank { AppState.teamNumber },
                    robotNumber = robotNumber.trim(),
                    autoPerformance = auto.toString(),
                    pointScoring = teleop.toString(),
                    special = special,
                    text = notes.trim(),
                    timestamp = now,
                    id = Reports.newId(matchNumber, robotNumber, now),
                )
                val filename = withContext(Dispatchers.IO) { saveMatchLocally(context, match) }
                if (filename != null) {
                    ScoutingRepository.onReportSaved(match)
                    saved = SavedReport(match)
                    saveError = null
                    showErrors = false
                    // Ready for the next match: same seat, next robot.
                    val next = nextMatchNumber(match.matchNumber)
                    matchNumber = next
                    robotNumber = robotAt(matchRegistry[next], station).orEmpty()
                    auto = null
                    teleop = null
                    special = specialOptions.first()
                    notes = ""
                } else {
                    saveError = "Couldn't write the report to tablet storage. Is the storage full?"
                }
            } finally {
                saving = false
            }
        }
    }

    ScoutingBackdrop {
        ScrollPage(maxWidth = 1160.dp) {
            PageHeading(
                title = "Scout a match",
                subtitle = "One robot per report. Saved on the tablet first, then uploaded.",
            )
            Spacer(Modifier.height(14.dp))

            saved?.let { SavedBanner(it.match, sync, onUndoAdvance = { matchNumber = it.match.matchNumber; robotNumber = it.match.robotNumber; saved = null }) }

            BoxWithConstraints {
                val wide = maxWidth >= 900.dp
                val matchPanel = @Composable { modifier: Modifier ->
                    MatchPanel(
                        matchNumber = matchNumber,
                        robotNumber = robotNumber,
                        schedule = schedule,
                        station = station,
                        showErrors = showErrors,
                        onMatchNumberChange = ::selectMatch,
                        onRobotNumberChange = {
                            robotNumber = it.filter(Char::isDigit).take(5)
                            saved = null
                        },
                        onStationChange = ::chooseStation,
                        modifier = modifier,
                    )
                }
                val ratingPanel = @Composable { modifier: Modifier ->
                    BrandCard(modifier = modifier) {
                        SectionHeading(title = "Performance", subtitle = "Tap 1 to 5. 3 is a typical robot at this event.")
                        Spacer(Modifier.height(16.dp))
                        RatingBlock("Autonomous", auto, { auto = it }, showErrors && auto == null)
                        Spacer(Modifier.height(18.dp))
                        RatingBlock("Teleop scoring", teleop, { teleop = it }, showErrors && teleop == null)
                    }
                }
                val reportPanel = @Composable { modifier: Modifier ->
                    ReportPanel(
                        special = special,
                        notes = notes,
                        scoutName = scoutName,
                        teamLabel = teamLabel,
                        showErrors = showErrors,
                        saveError = saveError,
                        saving = saving,
                        onSpecialChange = { special = it },
                        onNotesChange = { notes = it },
                        onScoutChange = { scoutName = it },
                        onSubmit = ::submit,
                        modifier = modifier,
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
    }
}

@Composable
private fun SavedBanner(match: MatchData, sync: SyncStatus, onUndoAdvance: () -> Unit) {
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
                    sync.state == SyncStatus.State.OFFLINE -> "Kept on this tablet. Ready for the next match."
                    uploaded -> "Uploaded to the team. Ready for the next match."
                    sync.state == SyncStatus.State.ERROR -> "On the tablet; it uploads when the server is reachable."
                    else -> "Uploading… Ready for the next match."
                },
                color = ResonanceMuted,
                style = MaterialTheme.typography.bodySmall,
            )
        }
        Text(
            "Edit match #",
            color = ResonanceAccent,
            style = MaterialTheme.typography.labelLarge,
            modifier = Modifier
                .clip(RoundedCornerShape(4.dp))
                .selectable(selected = false, role = Role.Button, onClick = onUndoAdvance)
                .padding(6.dp),
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MatchPanel(
    matchNumber: String,
    robotNumber: String,
    schedule: MatchSchedule?,
    station: String?,
    showErrors: Boolean,
    onMatchNumberChange: (String) -> Unit,
    onRobotNumberChange: (String) -> Unit,
    onStationChange: (String?) -> Unit,
    modifier: Modifier = Modifier,
) {
    BrandCard(modifier = modifier) {
        SectionHeading(
            title = "Match",
            subtitle = if (schedule != null) "Pick the robot you're watching." else "Type the match and team numbers.",
        )
        Spacer(Modifier.height(14.dp))
        val bigNumber = TextStyle(fontFamily = DisplayFont, fontWeight = FontWeight.Bold, fontSize = 28.sp)
        val matchField = @Composable { fieldModifier: Modifier ->
            Column(fieldModifier) {
                Text("MATCH", color = ResonanceMuted, style = MaterialTheme.typography.labelSmall)
                Spacer(Modifier.height(6.dp))
                Row(Modifier.height(IntrinsicSize.Min), verticalAlignment = Alignment.CenterVertically) {
                    StepButton("−", enabled = (matchNumber.toIntOrNull() ?: 0) > 1) {
                        onMatchNumberChange(((matchNumber.toIntOrNull() ?: 2) - 1).toString())
                    }
                    Spacer(Modifier.width(8.dp))
                    BrandTextField(
                        value = matchNumber,
                        onValueChange = onMatchNumberChange,
                        label = null,
                        placeholder = "#",
                        textStyle = bigNumber.copy(textAlign = TextAlign.Center),
                        keyboardType = KeyboardType.Number,
                        isError = showErrors && matchNumber.isBlank(),
                        modifier = Modifier.weight(1f),
                    )
                    Spacer(Modifier.width(8.dp))
                    StepButton("+") { onMatchNumberChange(nextMatchNumber(matchNumber.ifBlank { "0" })) }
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
                    placeholder = "Team #",
                    textStyle = bigNumber,
                    keyboardType = KeyboardType.Number,
                    isError = showErrors && robotNumber.isBlank(),
                )
            }
        }
        BoxWithConstraints {
            if (maxWidth < 520.dp) {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    matchField(Modifier.fillMaxWidth())
                    teamField(Modifier.fillMaxWidth())
                }
            } else {
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
                    matchField(Modifier.weight(1f))
                    teamField(Modifier.weight(1f))
                }
            }
        }

        if (schedule != null) {
            Spacer(Modifier.height(14.dp))
            AllianceRow("Red", schedule.redTeams, RedAlliance, robotNumber, onRobotNumberChange)
            Spacer(Modifier.height(8.dp))
            AllianceRow("Blue", schedule.blueTeams, BlueAlliance, robotNumber, onRobotNumberChange)
        }

        Spacer(Modifier.height(14.dp))
        Text(
            "MY SEAT" + if (station != null) " · robot fills in for each match" else " · optional",
            color = ResonanceMuted,
            style = MaterialTheme.typography.labelSmall,
        )
        Spacer(Modifier.height(6.dp))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            stations.forEach { s ->
                val selected = s == station
                val color = if (s.startsWith("R")) RedAlliance else BlueAlliance
                Chip(text = s, selected = selected, color = color, onClick = { onStationChange(if (selected) null else s) })
            }
        }
    }
}

@Composable
private fun StepButton(label: String, enabled: Boolean = true, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .width(56.dp)
            .fillMaxHeight()
            .clip(RoundedCornerShape(8.dp))
            .background(ResonanceBlackSoft)
            .border(1.dp, ResonanceLine, RoundedCornerShape(8.dp))
            .selectable(selected = false, enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = if (enabled) ResonanceText else ResonanceMuted, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun AllianceRow(label: String, teams: List<String>, color: Color, selectedTeam: String, onPick: (String) -> Unit) {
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
                        .border(if (selected) 2.dp else 1.dp, if (selected) color else ResonanceLine, RoundedCornerShape(8.dp))
                        .selectable(selected = selected, role = Role.RadioButton, onClick = { onPick(team) }),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(team, color = if (selected) ResonanceText else color, fontFamily = DisplayFont, fontWeight = FontWeight.Bold, fontSize = 22.sp)
                }
            }
        }
    }
}

@Composable
private fun Chip(text: String, selected: Boolean, color: Color, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .heightIn(min = 40.dp)
            .clip(RoundedCornerShape(20.dp))
            .background(if (selected) color.copy(alpha = 0.18f) else Color.Transparent)
            .border(1.dp, if (selected) color else ResonanceLine, RoundedCornerShape(20.dp))
            .selectable(selected = selected, role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 9.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, color = if (selected) ResonanceText else ResonanceSilver, style = MaterialTheme.typography.labelLarge)
    }
}

@Composable
private fun RatingBlock(title: String, value: Int?, onValueChange: (Int) -> Unit, isError: Boolean) {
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
        RatingSelector(value = value, onValueChange = onValueChange, isError = isError)
        Spacer(Modifier.height(4.dp))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text("1 poor", color = ResonanceMuted, style = MaterialTheme.typography.labelSmall)
            Text("5 elite", color = ResonanceMuted, style = MaterialTheme.typography.labelSmall)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ReportPanel(
    special: String,
    notes: String,
    scoutName: String,
    teamLabel: String,
    showErrors: Boolean,
    saveError: String?,
    saving: Boolean,
    onSpecialChange: (String) -> Unit,
    onNotesChange: (String) -> Unit,
    onScoutChange: (String) -> Unit,
    onSubmit: () -> Unit,
    modifier: Modifier = Modifier,
) {
    BrandCard(modifier = modifier) {
        SectionHeading(title = "Report", subtitle = "Anything unusual, plus notes for the drive team.")
        Spacer(Modifier.height(14.dp))
        Text("ROBOT STATUS", color = ResonanceMuted, style = MaterialTheme.typography.labelSmall)
        Spacer(Modifier.height(6.dp))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            specialOptions.forEachIndexed { i, option ->
                Chip(
                    text = if (i == 0) "Normal" else option,
                    selected = option == special,
                    color = if (i == 0) ResonanceSilver else ResonanceWarning,
                    onClick = { onSpecialChange(option) },
                )
            }
        }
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
        BrandTextField(
            value = scoutName,
            onValueChange = onScoutChange,
            label = "Scout",
            placeholder = "Your name",
            isError = showErrors && scoutName.isBlank(),
            supportingText = if (teamLabel.isNotBlank()) "Scouting for FRC $teamLabel" else null,
        )
        Spacer(Modifier.height(14.dp))
        PrimaryButton(
            text = if (saving) "Saving…" else "Save report",
            onClick = onSubmit,
            enabled = !saving,
            modifier = Modifier.fillMaxWidth().height(52.dp),
        )
        if (saveError != null) {
            Spacer(Modifier.height(10.dp))
            Text(saveError, color = ResonanceError, style = MaterialTheme.typography.bodySmall)
        }
    }
}
