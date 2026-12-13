package org.chatfieldrobotics.scouting

import android.content.Context
import android.os.Environment
import android.util.Log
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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.chatfieldrobotics.scouting.ui.BrandCard
import org.chatfieldrobotics.scouting.ui.BrandTextField
import org.chatfieldrobotics.scouting.ui.PageHeading
import org.chatfieldrobotics.scouting.ui.PrimaryButton
import org.chatfieldrobotics.scouting.ui.RatingSelector
import org.chatfieldrobotics.scouting.ui.ScoutingBackdrop
import org.chatfieldrobotics.scouting.ui.ScoutingRoutes
import org.chatfieldrobotics.scouting.ui.ScrollPage
import org.chatfieldrobotics.scouting.ui.SectionHeading
import org.chatfieldrobotics.scouting.ui.TextAction
import org.chatfieldrobotics.scouting.ui.theme.BlueAlliance
import org.chatfieldrobotics.scouting.ui.theme.RedAlliance
import org.chatfieldrobotics.scouting.ui.theme.ResonanceLine
import org.chatfieldrobotics.scouting.ui.theme.ResonanceMuted
import org.chatfieldrobotics.scouting.ui.theme.ResonanceAccent
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSilver
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSuccess
import org.chatfieldrobotics.scouting.ui.theme.ResonanceText
import org.chatfieldrobotics.scouting.ui.theme.ResonanceWarning
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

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
) {
    fun toJsonString(): String {
        val json = JSONObject()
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

fun saveMatchLocally(context: Context, match: MatchData): String? {
    return try {
        val jsonString = match.toJsonString()
        val dateFormat = SimpleDateFormat("yyyy-MM-dd_HH-mm", Locale.US)
        val dateString = dateFormat.format(Date())
        val filename = "${match.matchNumber}_${dateString}_${AppState.scouterName.replace(" ", "")}.json"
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

private val specialOptions = listOf(
    "None / Normal Operation",
    "Broke Down (Mechanical)",
    "Lost Connection / Died",
    "Tipped Over",
    "Played Heavy Defense",
)

@Composable
fun MatchScoring(navController: NavController) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val cachedRegistry = remember { ScoutingRepository.registrySnapshot() }
    var matchRegistry by remember { mutableStateOf(cachedRegistry.orEmpty()) }

    var matchNumber by remember { mutableStateOf("") }
    var robotNumber by remember { mutableStateOf("") }
    var autoPerformance by remember { mutableIntStateOf(1) }
    var pointScoring by remember { mutableIntStateOf(1) }
    var special by remember { mutableStateOf("None / Normal Operation") }
    var notes by remember { mutableStateOf("") }

    var robotDropdownExpanded by remember { mutableStateOf(false) }
    var statusDropdownExpanded by remember { mutableStateOf(false) }
    var formError by remember { mutableStateOf<String?>(null) }
    var savedMessage by remember { mutableStateOf<String?>(null) }
    var scoutLabel by remember { mutableStateOf("") }
    var teamLabel by remember { mutableStateOf("") }
    var saving by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        val preferences = context.dataStore.data.first()
        scoutLabel = preferences[SCOUTER_NAME] ?: ""
        teamLabel = preferences[TEAM_NUMBER] ?: ""
        if (scoutLabel.isNotBlank()) AppState.scouterName = scoutLabel
        if (teamLabel.isNotBlank()) AppState.teamNumber = teamLabel
        if (cachedRegistry == null) {
            matchRegistry = ScoutingRepository.loadRegistry(context)
        }
    }

    val schedule = matchRegistry[matchNumber]
    val availableRobots = schedule?.let { it.redTeams + it.blueTeams }.orEmpty()
    val identityReady = scoutLabel.isNotBlank() && teamLabel.isNotBlank()

    fun resetForm() {
        matchNumber = ""
        robotNumber = ""
        autoPerformance = 1
        pointScoring = 1
        special = specialOptions.first()
        notes = ""
        robotDropdownExpanded = false
        statusDropdownExpanded = false
    }

    fun submit() {
        if (saving) return
        if (!identityReady) {
            formError = "Set your scout name and team on Home before saving."
            savedMessage = null
            return
        }
        if (matchNumber.isBlank()) {
            formError = "Enter a match number."
            savedMessage = null
            return
        }
        if (robotNumber.isBlank()) {
            formError = "Choose or type the robot number you scouted."
            savedMessage = null
            return
        }
        saving = true
        scope.launch {
            try {
                val match = MatchData(
                    matchNumber = matchNumber.trim(),
                    scouterName = AppState.scouterName,
                    scoutingTeam = AppState.teamNumber,
                    robotNumber = robotNumber.trim(),
                    autoPerformance = autoPerformance.toString(),
                    pointScoring = pointScoring.toString(),
                    special = special,
                    text = notes.trim(),
                    timestamp = System.currentTimeMillis(),
                )
                val filename = withContext(Dispatchers.IO) { saveMatchLocally(context, match) }
                if (filename != null) {
                    ScoutingRepository.onReportSaved(match)
                    formError = null
                    savedMessage = filename
                    resetForm()
                } else {
                    formError = "Could not write the report to tablet storage."
                    savedMessage = null
                }
            } finally {
                saving = false
            }
        }
    }

    ScoutingBackdrop {
        ScrollPage(maxWidth = 1160.dp) {
            PageHeading(
                title = "Match report",
                subtitle = "One robot per report. Saved locally before the form resets.",
                trailing = {
                    Text(
                        text = if (identityReady) "$scoutLabel · $teamLabel" else "Set identity on Home",
                        color = if (identityReady) ResonanceSilver else ResonanceWarning,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                },
            )

            Spacer(Modifier.height(16.dp))

            BoxWithConstraints {
                val wide = maxWidth >= 900.dp
                if (wide) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        Column(
                            modifier = Modifier.weight(1.45f),
                            verticalArrangement = Arrangement.spacedBy(14.dp),
                        ) {
                            MatchPanel(
                                matchNumber = matchNumber,
                                robotNumber = robotNumber,
                                schedule = schedule,
                                availableRobots = availableRobots,
                                robotDropdownExpanded = robotDropdownExpanded,
                                onMatchNumberChange = {
                                    matchNumber = it.filter(Char::isDigit)
                                    robotNumber = ""
                                    robotDropdownExpanded = false
                                    formError = null
                                },
                                onRobotNumberChange = { robotNumber = it.filter(Char::isDigit) },
                                onRobotDropdownChange = { robotDropdownExpanded = it },
                            )
                            PerformancePanel(
                                autoPerformance = autoPerformance,
                                pointScoring = pointScoring,
                                onAutoChange = { autoPerformance = it },
                                onTeleopChange = { pointScoring = it },
                            )
                        }
                        ReportPanel(
                            special = special,
                            notes = notes,
                            statusExpanded = statusDropdownExpanded,
                            specialOptions = specialOptions,
                            scoutLabel = scoutLabel,
                            teamLabel = teamLabel,
                            identityReady = identityReady,
                            formError = formError,
                            savedMessage = savedMessage,
                            saving = saving,
                            onStatusExpandedChange = { statusDropdownExpanded = it },
                            onSpecialChange = { special = it },
                            onNotesChange = { notes = it },
                            onSubmit = ::submit,
                            modifier = Modifier.weight(0.85f),
                        )
                    }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                        MatchPanel(
                            matchNumber = matchNumber,
                            robotNumber = robotNumber,
                            schedule = schedule,
                            availableRobots = availableRobots,
                            robotDropdownExpanded = robotDropdownExpanded,
                            onMatchNumberChange = {
                                matchNumber = it.filter(Char::isDigit)
                                robotNumber = ""
                                robotDropdownExpanded = false
                                formError = null
                            },
                            onRobotNumberChange = { robotNumber = it.filter(Char::isDigit) },
                            onRobotDropdownChange = { robotDropdownExpanded = it },
                        )
                        PerformancePanel(
                            autoPerformance = autoPerformance,
                            pointScoring = pointScoring,
                            onAutoChange = { autoPerformance = it },
                            onTeleopChange = { pointScoring = it },
                        )
                        ReportPanel(
                            special = special,
                            notes = notes,
                            statusExpanded = statusDropdownExpanded,
                            specialOptions = specialOptions,
                            scoutLabel = scoutLabel,
                            teamLabel = teamLabel,
                            identityReady = identityReady,
                            formError = formError,
                            savedMessage = savedMessage,
                            saving = saving,
                            onStatusExpandedChange = { statusDropdownExpanded = it },
                            onSpecialChange = { special = it },
                            onNotesChange = { notes = it },
                            onSubmit = ::submit,
                        )
                    }
                }
            }

            Spacer(Modifier.height(14.dp))
            TextAction(
                text = "Back to home",
                onClick = { navController.navigate(ScoutingRoutes.HOME) },
            )
            Spacer(Modifier.height(12.dp))
        }
    }
}

@Composable
private fun MatchPanel(
    matchNumber: String,
    robotNumber: String,
    schedule: MatchSchedule?,
    availableRobots: List<String>,
    robotDropdownExpanded: Boolean,
    onMatchNumberChange: (String) -> Unit,
    onRobotNumberChange: (String) -> Unit,
    onRobotDropdownChange: (Boolean) -> Unit,
) {
    BrandCard {
        SectionHeading(
            title = "Match",
            subtitle = "Match number and the robot you are scouting.",
        )
        Spacer(Modifier.height(14.dp))
        BoxWithConstraints {
            val wide = maxWidth >= 540.dp
            if (wide) {
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
                    BrandTextField(
                        value = matchNumber,
                        onValueChange = onMatchNumberChange,
                        label = "Match number",
                        placeholder = "33",
                        keyboardType = KeyboardType.Number,
                        modifier = Modifier.weight(0.55f),
                    )
                    RobotPicker(
                        robotNumber = robotNumber,
                        availableRobots = availableRobots,
                        schedule = schedule,
                        expanded = robotDropdownExpanded,
                        onRobotNumberChange = onRobotNumberChange,
                        onExpandedChange = onRobotDropdownChange,
                        modifier = Modifier.weight(1f),
                    )
                }
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    BrandTextField(
                        value = matchNumber,
                        onValueChange = onMatchNumberChange,
                        label = "Match number",
                        placeholder = "33",
                        keyboardType = KeyboardType.Number,
                    )
                    RobotPicker(
                        robotNumber = robotNumber,
                        availableRobots = availableRobots,
                        schedule = schedule,
                        expanded = robotDropdownExpanded,
                        onRobotNumberChange = onRobotNumberChange,
                        onExpandedChange = onRobotDropdownChange,
                    )
                }
            }
        }
        if (schedule != null) {
            Spacer(Modifier.height(12.dp))
            ScheduleLine(schedule)
        }
    }
}

@Composable
private fun ScheduleLine(schedule: MatchSchedule) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(22.dp),
    ) {
        AllianceLine(label = "Red", teams = schedule.redTeams, color = RedAlliance, modifier = Modifier.weight(1f))
        AllianceLine(label = "Blue", teams = schedule.blueTeams, color = BlueAlliance, modifier = Modifier.weight(1f))
    }
}

@Composable
private fun AllianceLine(
    label: String,
    teams: List<String>,
    color: Color,
    modifier: Modifier = Modifier,
) {
    Row(modifier = modifier, verticalAlignment = Alignment.CenterVertically) {
        Box(
            modifier = Modifier
                .size(6.dp)
                .background(color, RoundedCornerShape(1.dp)),
        )
        Spacer(Modifier.width(7.dp))
        Text(
            text = label,
            color = ResonanceMuted,
            style = MaterialTheme.typography.labelSmall,
        )
        Spacer(Modifier.width(8.dp))
        Text(
            text = teams.joinToString("  "),
            color = color,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
        )
    }
}

@Composable
private fun RobotPicker(
    robotNumber: String,
    availableRobots: List<String>,
    schedule: MatchSchedule?,
    expanded: Boolean,
    onRobotNumberChange: (String) -> Unit,
    onExpandedChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    Box(modifier = modifier) {
        BrandTextField(
            value = robotNumber,
            onValueChange = onRobotNumberChange,
            label = "Robot number",
            placeholder = "4499",
            keyboardType = KeyboardType.Number,
            trailingContent = {
                Text(
                    text = "List",
                    color = if (availableRobots.isNotEmpty()) ResonanceSilver else ResonanceMuted,
                    style = MaterialTheme.typography.labelLarge,
                    modifier = Modifier
                        .clip(RoundedCornerShape(4.dp))
                        .clickable { onExpandedChange(!expanded) }
                        .padding(horizontal = 8.dp, vertical = 4.dp),
                )
            },
        )
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { onExpandedChange(false) },
        ) {
            if (availableRobots.isEmpty()) {
                DropdownMenuItem(
                    text = { Text("Type a team number manually", color = ResonanceMuted) },
                    onClick = { onExpandedChange(false) },
                )
            } else {
                availableRobots.forEach { team ->
                    val isRed = schedule?.redTeams?.contains(team) == true
                    DropdownMenuItem(
                        text = {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(
                                    text = if (isRed) "R" else "B",
                                    color = if (isRed) RedAlliance else BlueAlliance,
                                    style = MaterialTheme.typography.labelLarge,
                                    modifier = Modifier.width(24.dp),
                                )
                                Text(
                                    text = team,
                                    color = ResonanceText,
                                    style = MaterialTheme.typography.bodyLarge,
                                )
                            }
                        },
                        onClick = {
                            onRobotNumberChange(team)
                            onExpandedChange(false)
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun PerformancePanel(
    autoPerformance: Int,
    pointScoring: Int,
    onAutoChange: (Int) -> Unit,
    onTeleopChange: (Int) -> Unit,
) {
    BrandCard {
        SectionHeading(
            title = "Performance",
            subtitle = "Rate autonomous and teleop from 1 to 5.",
        )
        Spacer(Modifier.height(16.dp))
        BoxWithConstraints {
            val wide = maxWidth >= 560.dp
            if (wide) {
                Row(horizontalArrangement = Arrangement.spacedBy(22.dp), verticalAlignment = Alignment.Top) {
                    RatingBlock(
                        title = "Autonomous",
                        value = autoPerformance,
                        onValueChange = onAutoChange,
                        accent = ResonanceAccent,
                        modifier = Modifier.weight(1f),
                    )
                    RatingBlock(
                        title = "Teleop",
                        value = pointScoring,
                        onValueChange = onTeleopChange,
                        accent = ResonanceSilver,
                        modifier = Modifier.weight(1f),
                    )
                }
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(18.dp)) {
                    RatingBlock(
                        title = "Autonomous",
                        value = autoPerformance,
                        onValueChange = onAutoChange,
                        accent = ResonanceAccent,
                    )
                    RatingBlock(
                        title = "Teleop",
                        value = pointScoring,
                        onValueChange = onTeleopChange,
                        accent = ResonanceSilver,
                    )
                }
            }
        }
    }
}

@Composable
private fun RatingBlock(
    title: String,
    value: Int,
    onValueChange: (Int) -> Unit,
    accent: Color,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.Bottom,
        ) {
            Text(
                text = title,
                color = ResonanceText,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = "$value/5",
                color = accent,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
            )
        }
        Spacer(Modifier.height(8.dp))
        RatingSelector(value = value, onValueChange = onValueChange)
        Spacer(Modifier.height(4.dp))
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text("1 poor", color = ResonanceMuted, style = MaterialTheme.typography.labelSmall)
            Text("5 elite", color = ResonanceMuted, style = MaterialTheme.typography.labelSmall)
        }
    }
}

@Composable
private fun ReportPanel(
    special: String,
    notes: String,
    statusExpanded: Boolean,
    specialOptions: List<String>,
    scoutLabel: String,
    teamLabel: String,
    identityReady: Boolean,
    formError: String?,
    savedMessage: String?,
    saving: Boolean,
    onStatusExpandedChange: (Boolean) -> Unit,
    onSpecialChange: (String) -> Unit,
    onNotesChange: (String) -> Unit,
    onSubmit: () -> Unit,
    modifier: Modifier = Modifier,
) {
    BrandCard(modifier = modifier) {
        SectionHeading(
            title = "Report",
            subtitle = "Status, notes, and local save.",
        )
        Spacer(Modifier.height(14.dp))
        Box {
            BrandTextField(
                value = special,
                onValueChange = {},
                label = "Robot status",
                readOnly = true,
                trailingContent = {
                    Text(
                        text = "List",
                        color = ResonanceSilver,
                        style = MaterialTheme.typography.labelLarge,
                        modifier = Modifier
                            .clip(RoundedCornerShape(4.dp))
                            .clickable { onStatusExpandedChange(!statusExpanded) }
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                },
            )
            Box(
                modifier = Modifier
                    .matchParentSize()
                    .clickable { onStatusExpandedChange(!statusExpanded) },
            )
            DropdownMenu(
                expanded = statusExpanded,
                onDismissRequest = { onStatusExpandedChange(false) },
            ) {
                specialOptions.forEach { option ->
                    DropdownMenuItem(
                        text = {
                            Text(
                                text = option,
                                color = if (option == special) ResonanceAccent else ResonanceText,
                                style = MaterialTheme.typography.bodyLarge,
                            )
                        },
                        onClick = {
                            onSpecialChange(option)
                            onStatusExpandedChange(false)
                        },
                    )
                }
            }
        }
        Spacer(Modifier.height(10.dp))
        BrandTextField(
            value = notes,
            onValueChange = onNotesChange,
            label = "Notes",
            placeholder = "Cycles, defense, field awareness…",
            singleLine = false,
            minLines = 4,
            modifier = Modifier.heightIn(min = 116.dp),
        )
        Spacer(Modifier.height(10.dp))
        Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
        Spacer(Modifier.height(10.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = "Scout",
                color = ResonanceMuted,
                style = MaterialTheme.typography.labelSmall,
                modifier = Modifier.width(54.dp),
            )
            Text(
                text = if (identityReady) "$scoutLabel · $teamLabel" else "Set identity on Home",
                color = if (identityReady) ResonanceText else ResonanceWarning,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        Spacer(Modifier.height(14.dp))
        PrimaryButton(
            text = if (saving) "Saving…" else "Save match report",
            onClick = onSubmit,
            enabled = !saving,
            modifier = Modifier.fillMaxWidth(),
        )
        if (savedMessage != null) {
            Spacer(Modifier.height(10.dp))
            Text(
                text = "Saved locally · $savedMessage",
                color = ResonanceSuccess,
                style = MaterialTheme.typography.bodySmall,
            )
        } else if (formError != null) {
            Spacer(Modifier.height(10.dp))
            Text(
                text = formError,
                color = RedAlliance,
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
}
