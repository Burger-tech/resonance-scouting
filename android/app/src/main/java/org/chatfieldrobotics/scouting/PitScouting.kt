package org.chatfieldrobotics.scouting

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.datastore.preferences.core.edit
import androidx.navigation.NavController
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.chatfieldrobotics.scouting.data.AUTO_ROUTINES
import org.chatfieldrobotics.scouting.data.AUTO_STARTS
import org.chatfieldrobotics.scouting.data.AiStats
import org.chatfieldrobotics.scouting.data.DRIVETRAINS
import org.chatfieldrobotics.scouting.data.HttpException
import org.chatfieldrobotics.scouting.data.MatchScoutingMode
import org.chatfieldrobotics.scouting.data.ENDGAMES
import org.chatfieldrobotics.scouting.data.PitForm
import org.chatfieldrobotics.scouting.data.answers
import org.json.JSONObject
import org.chatfieldrobotics.scouting.data.PitReport
import org.chatfieldrobotics.scouting.data.PitStore
import org.chatfieldrobotics.scouting.data.SyncEngine
import org.chatfieldrobotics.scouting.data.TeamData
import org.chatfieldrobotics.scouting.ui.BrandCard
import org.chatfieldrobotics.scouting.ui.BrandTextField
import org.chatfieldrobotics.scouting.ui.EmptyStateCard
import org.chatfieldrobotics.scouting.ui.PageHeading
import org.chatfieldrobotics.scouting.ui.PrimaryButton
import org.chatfieldrobotics.scouting.ui.ScoutingBackdrop
import org.chatfieldrobotics.scouting.ui.ScoutingSearchField
import org.chatfieldrobotics.scouting.ui.ScrollPage
import org.chatfieldrobotics.scouting.ui.TextAction
import org.chatfieldrobotics.scouting.ui.theme.ResonanceBlack
import org.chatfieldrobotics.scouting.ui.theme.ResonanceError
import org.chatfieldrobotics.scouting.ui.theme.ResonanceLine
import org.chatfieldrobotics.scouting.ui.theme.ResonanceMuted
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSilver
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSuccess
import org.chatfieldrobotics.scouting.ui.theme.ResonanceText

private enum class PitFilter(val label: String) { TODO("To visit"), DONE("Visited"), ALL("All") }

/** Everything the pit screens read, reloaded whenever a sync changes the team's data. */
internal data class PitData(
    val checklist: List<String> = emptyList(),
    val fromRoster: Boolean = false,
    val imported: Boolean = false,
    val pits: Map<String, PitReport> = emptyMap(),
    val ai: Map<String, AiStats> = emptyMap(),
)

internal suspend fun loadPitData(context: android.content.Context): PitData {
    val pits = TeamData.latestPits(ScoutingRepository.loadPits(context))
    val matches = if (SyncEngine.mode.value == MatchScoutingMode.AI) emptyList() else ScoutingRepository.loadMatches(context)
    val registry = ScoutingRepository.loadRegistry(context)
    val ai = TeamData.currentAi(SyncEngine.aiStats())
    val rosters = SyncEngine.rosters()
    val roster = TeamData.roster(rosters)
    val checklist = TeamData.pitChecklist(
        rosters = rosters,
        scheduled = registry.values.flatMap { it.redTeams + it.blueTeams },
        reported = matches.map { it.robotNumber },
        ai = ai.keys,
        pits = pits.keys,
    )
    return PitData(checklist, roster.isNotEmpty(), SyncEngine.plan.value.roster.isNotEmpty(), pits, ai)
}

/** Pit scouting: the event's teams as a checklist, and a report form for each. */
@Composable
fun PitScouting(navController: NavController) {
    val context = LocalContext.current
    var data by remember { mutableStateOf(PitData()) }
    var loaded by remember { mutableStateOf(false) }
    val plan by SyncEngine.plan.collectAsState()
    var team by rememberSaveable(plan.event) { mutableStateOf<String?>(null) }
    var savedTeam by rememberSaveable { mutableStateOf<String?>(null) }
    val revision by SyncEngine.revision.collectAsState()

    LaunchedEffect(revision) {
        data = loadPitData(context)
        loaded = true
    }

    BackHandler(enabled = team != null) { team = null }

    // Keep search, filter, and scroll position on Back. After a save start at
    // the confirmation and the next unvisited team.
    val checklistState = rememberSaveableStateHolder()
    val current = team
    if (current == null) {
        checklistState.SaveableStateProvider("checklist") {
            PitChecklist(
                data = data,
                loaded = loaded,
                savedTeam = savedTeam,
                onOpen = { team = it; savedTeam = null },
                onScoutMatch = { navController.navigateTopLevel(org.chatfieldrobotics.scouting.ui.ScoutingRoutes.MATCH) },
            )
        }
    } else {
        PitReportForm(
            initialTeam = current,
            data = data,
            onBack = { team = null },
            onSaved = { report ->
                data = data.copy(pits = data.pits + (report.team to report))
                checklistState.removeState("checklist")
                savedTeam = report.team
                team = null
            },
        )
    }
}

@Composable
private fun PitChecklist(
    data: PitData,
    loaded: Boolean,
    savedTeam: String?,
    onOpen: (String) -> Unit,
    onScoutMatch: () -> Unit,
) {
    var query by rememberSaveable { mutableStateOf("") }
    var filter by rememberSaveable { mutableStateOf(PitFilter.TODO) }
    val visited = data.checklist.count { it in data.pits }
    val needle = query.trim()
    val rows = data.checklist.filter { t ->
        (needle.isEmpty() || t.contains(needle)) &&
            when (filter) {
                PitFilter.TODO -> t !in data.pits
                PitFilter.DONE -> t in data.pits
                PitFilter.ALL -> true
            }
    }
    val offerNew = needle.isNotEmpty() && needle.length <= 5 && needle.all(Char::isDigit) && needle !in data.checklist
    val next = data.checklist.firstOrNull { it !in data.pits }
    val mode by SyncEngine.mode.collectAsState()

    ScoutingBackdrop {
        ScrollPage(maxWidth = 860.dp) {
            PageHeading(
                title = "Pit scouting",
                subtitle = when {
                    !loaded -> "Reading the team list."
                    data.checklist.isEmpty() -> "Visit each team in the pits and record what their robot can do."
                    else -> "$visited of ${pluralize(data.checklist.size, "team")} visited."
                },
                trailing = { TextAction(text = "New report", onClick = { onOpen("") }) },
            )
            if (data.checklist.isNotEmpty()) {
                Spacer(Modifier.height(12.dp))
                ProgressTrack(visited, data.checklist.size)
            }
            if (savedTeam != null) {
                Spacer(Modifier.height(14.dp))
                SavedPitBanner(team = savedTeam, next = next, onNext = { next?.let(onOpen) })
            }
            Spacer(Modifier.height(14.dp))
            ScoutingSearchField(
                value = query,
                onValueChange = { query = it.filter(Char::isDigit).take(5) },
                placeholder = "Find a team",
                keyboardType = KeyboardType.Number,
                trailingText = pluralize(rows.size, "team"),
            )
            Spacer(Modifier.height(10.dp))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                PitFilter.entries.forEach { f ->
                    ChoiceChip(text = f.label, selected = filter == f, color = ResonanceSuccess, onClick = { filter = f })
                }
            }
            Spacer(Modifier.height(12.dp))

            if (data.checklist.isEmpty() && !offerNew) {
                EmptyStateCard(
                    title = if (loaded) "No team list yet" else "Loading",
                    body = "The list fills in from Parallax's event data once the GPU machine is running, or from the match schedule and reports. You can scout any team by number with New report.",
                )
            } else {
                BrandCard(contentPadding = 0.dp) {
                    if (rows.isEmpty() && !offerNew) {
                        Text(
                            when {
                                filter == PitFilter.TODO && needle.isEmpty() -> "Every team on the list has been visited."
                                filter == PitFilter.DONE && needle.isEmpty() -> "No visits recorded yet."
                                needle in data.checklist -> "Team $needle is hidden by this filter. Select All to see it."
                                else -> "No teams match."
                            },
                            color = ResonanceMuted,
                            style = MaterialTheme.typography.bodyMedium,
                            modifier = Modifier.padding(18.dp),
                        )
                    }
                    rows.forEachIndexed { i, t ->
                        PitRow(team = t, pit = data.pits[t], onClick = { onOpen(t) })
                        if (i < rows.lastIndex || offerNew) RowDivider()
                    }
                    if (offerNew) {
                        PitRow(team = needle, pit = null, note = "Not on the list. Scout it anyway", onClick = { onOpen(needle) })
                    }
                }
            }
            Spacer(Modifier.height(10.dp))
            Text(
                when {
                    data.imported -> "Team list from the imported event roster."
                    data.fromRoster -> "Team list from Parallax's event data."
                    else -> "Team list from the match schedule and reports so far."
                },
                color = ResonanceMuted,
                style = MaterialTheme.typography.bodySmall,
            )
            if (mode == MatchScoutingMode.AI) {
                Spacer(Modifier.height(6.dp))
                TextAction(text = "Parallax missed a match? Scout it by hand", onClick = onScoutMatch, color = ResonanceSilver)
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
private fun RowDivider() = Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))

@Composable
private fun PitRow(team: String, pit: PitReport?, onClick: () -> Unit, note: String? = null) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 64.dp)
            .clickable(role = Role.Button, onClickLabel = "Open pit report", onClick = onClick)
            .padding(horizontal = 18.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier
                .size(24.dp)
                .clip(CircleShape)
                .border(1.5.dp, if (pit != null) ResonanceSuccess else ResonanceLine, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            if (pit != null) Icon(Icons.Outlined.Check, contentDescription = "Visited", tint = ResonanceSuccess, modifier = Modifier.size(16.dp))
        }
        Spacer(Modifier.width(14.dp))
        Text(
            team,
            color = ResonanceText,
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.widthIn(min = 76.dp),
        )
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            when {
                note != null -> Text(note, color = ResonanceMuted, style = MaterialTheme.typography.bodyMedium)
                pit == null -> Text("Not visited yet", color = ResonanceMuted, style = MaterialTheme.typography.bodyMedium)
                else -> {
                    Text(pit.summary().ifBlank { "Visited" }, color = ResonanceSilver, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text("${pit.scouterName} · ${relativeTime(pit.timestamp)}", color = ResonanceMuted, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        Text("›", color = ResonanceSilver, style = MaterialTheme.typography.titleLarge)
    }
}

@Composable
private fun SavedPitBanner(team: String, next: String?, onNext: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .background(ResonanceSuccess.copy(alpha = 0.08f))
            .border(1.dp, ResonanceSuccess.copy(alpha = 0.4f), RoundedCornerShape(8.dp))
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text("Saved · Team $team", color = ResonanceText, style = MaterialTheme.typography.titleMedium)
            Text("On this tablet; it uploads with the next sync.", color = ResonanceMuted, style = MaterialTheme.typography.bodySmall)
        }
        if (next != null) TextAction(text = "Next: $next →", onClick = onNext)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PitReportForm(
    initialTeam: String,
    data: PitData,
    onBack: () -> Unit,
    onSaved: (PitReport) -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val haptics = LocalHapticFeedback.current
    val focus = LocalFocusManager.current
    val plan by SyncEngine.plan.collectAsState()
    org.chatfieldrobotics.scouting.ui.KeepScreenOn()
    var answers by rememberSaveable(initialTeam) { mutableStateOf<Map<String,String>>(hashMapOf()) }
    // Too big for saved state, which Android caps: the draft keeps it.
    var photo by remember(initialTeam) { mutableStateOf("") }
    /** The last visit's report, while the photo this one keeps from it is still to load. */
    var photoFrom by rememberSaveable(initialTeam) { mutableStateOf("") }
    val robotFields = remember { BringIntoViewRequester() }
    val scoutField = remember { BringIntoViewRequester() }

    // Saveable fields, so a half-done report survives a tab switch or rotation.
    var teamNumber by rememberSaveable(initialTeam) { mutableStateOf(initialTeam) }
    var drivetrain by rememberSaveable(initialTeam) { mutableStateOf("") }
    var weight by rememberSaveable(initialTeam) { mutableStateOf("") }
    var starts by rememberSaveable(initialTeam) { mutableStateOf("") }
    var routines by rememberSaveable(initialTeam) { mutableStateOf("") }
    var scoring by rememberSaveable(initialTeam) { mutableStateOf("") }
    var endgame by rememberSaveable(initialTeam) { mutableStateOf("") }
    var notes by rememberSaveable(initialTeam) { mutableStateOf("") }
    var scoutName by rememberSaveable { mutableStateOf(AppState.scouterName.takeUnless { it == "Unknown Scouter" }.orEmpty()) }
    var teamLabel by remember { mutableStateOf(AppState.teamNumber.takeUnless { it == "Unknown Team" }.orEmpty()) }
    var showErrors by rememberSaveable { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var saveError by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        val prefs = context.dataStore.data.first()
        if (scoutName.isBlank()) scoutName = prefs[SCOUTER_NAME].orEmpty()
        teamLabel = prefs[TEAM_NUMBER].orEmpty()
    }

    val draft = remember(plan.event, initialTeam) { Draft(context, "pit-" + plan.event + "-" + initialTeam) }
    // Kept apart, so typing doesn't write the photo again with every letter.
    val photoDraft = remember(plan.event, initialTeam) { Draft(context, "pit-" + plan.event + "-" + initialTeam, Draft.PHOTOS) }
    var loadedDraft by remember { mutableStateOf(false) }
    LaunchedEffect(draft) {
        draft.read()?.let { d ->
            teamNumber = d.optString("team", initialTeam)
            drivetrain = d.optString("drive")
            weight = d.optString("weight")
            starts = d.optString("starts")
            routines = d.optString("routines")
            scoring = d.optString("scoring")
            endgame = d.optString("endgame")
            notes = d.optString("notes")
            photo = photoDraft.read()?.optString("photo") ?: d.optString("photo")
            photoFrom = d.optString("photoFrom")
            answers = HashMap(d.answers())
            scoutName = d.optString("scout", scoutName)
        }
        loadedDraft = true
    }
    LaunchedEffect(loadedDraft, teamNumber, drivetrain, weight, starts, routines, scoring, endgame, notes, answers, photo.isEmpty(), photoFrom, scoutName) {
        if (!loadedDraft || saving) return@LaunchedEffect
        val started = answers.isNotEmpty() || listOf(drivetrain, weight, starts, routines, scoring, endgame, notes, photo, photoFrom).any { it.isNotBlank() }
        draft.write(if (started) JSONObject().put("team",teamNumber).put("drive",drivetrain)
            .put("weight",weight).put("starts",starts).put("routines",routines).put("scoring",scoring)
            .put("endgame",endgame).put("notes",notes).put("answers",JSONObject(answers))
            .put("photoFrom",photoFrom).put("scout",scoutName) else null)
    }

    LaunchedEffect(loadedDraft, photo) {
        if (loadedDraft && !saving) photoDraft.write(if (photo.isNotEmpty()) JSONObject().put("photo", photo) else null)
    }

    val camera = rememberRobotCamera(ready = loadedDraft) { photo = it; photoFrom = "" }

    // The photo kept from the last visit. If it can't load before saving, the sync adds it.
    val sync by SyncEngine.status.collectAsState()
    LaunchedEffect(photoFrom, sync.lastSync) {
        if (photoFrom.isEmpty()) return@LaunchedEffect
        try {
            photo = SyncEngine.photo(context, photoFrom)
            photoFrom = ""
        } catch (_: HttpException) {
        }
    }

    val form = PitForm(
        team = teamNumber,
        drivetrain = drivetrain,
        weightLb = weight,
        autoStarts = starts.split(',').filter { it.isNotBlank() },
        autoRoutines = routines,
        scoring = scoring,
        endgame = endgame,
        notes = notes,
    )
    val problems = form.problems(scoutName)
    val team = teamNumber.trim()
    val previous = data.pits[team]
    val ai = data.ai[team]

    fun fill(from: PitForm) {
        answers = HashMap(previous?.answers.orEmpty())
        photo = previous?.photo.orEmpty()
        photoFrom = previous?.let(SyncEngine::photoSource).orEmpty()
        drivetrain = from.drivetrain
        weight = from.weightLb
        starts = from.autoStarts.joinToString(",")
        routines = from.autoRoutines
        scoring = from.scoring
        endgame = from.endgame
        notes = from.notes
    }

    fun submit() {
        if (saving) return
        focus.clearFocus()
        if (problems.isNotEmpty()) {
            showErrors = true
            saveError = null
            haptics.performHapticFeedback(HapticFeedbackType.Reject)
            scope.launch {
                if (problems.first() == "scout") scoutField.bringIntoView() else robotFields.bringIntoView()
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
                snapshotFlow { camera.busy }.first { !it } // one just taken belongs in this report
                val report = form.toReport(scoutName, teamLabel, System.currentTimeMillis()).copy(event = plan.event, answers = answers, photo = photo, photoFrom = photoFrom)
                val ok = withContext(Dispatchers.IO) { PitStore.save(context, report) }
                if (ok) {
                    draft.write(null)
                    photoDraft.write(null)
                    ScoutingRepository.onPitSaved(report)
                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                    onSaved(report)
                } else {
                    saveError = "Couldn't save on this tablet. Check storage and try again."
                }
            } finally {
                saving = false
            }
        }
    }

    ScoutingBackdrop {
        Column(Modifier.fillMaxSize()) {
            Box(Modifier.weight(1f)) {
                ScrollPage(maxWidth = 1100.dp, scrollState = rememberScrollState()) {
                    PageHeading(
                        title = if (team.isEmpty()) "Pit report" else "Team $team",
                        subtitle = "What the team told you in their pit.",
                        trailing = { TextAction(text = "← Checklist", onClick = onBack, color = ResonanceSilver) },
                    )
                    Spacer(Modifier.height(16.dp))
                    BoxWithConstraints(Modifier.fillMaxWidth()) {
                        val wide = maxWidth >= 900.dp
                        val formPanel = @Composable { modifier: Modifier ->
                            BrandCard(modifier = modifier) {
                                Row(
                                    modifier = Modifier.bringIntoViewRequester(robotFields),
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    BrandTextField(
                                        value = teamNumber,
                                        onValueChange = { teamNumber = it.filter(Char::isDigit).trimStart('0').take(5) },
                                        label = "Team",
                                        placeholder = "Team #",
                                        keyboardType = KeyboardType.Number,
                                        isError = showErrors && "team" in problems,
                                        modifier = Modifier.weight(1f),
                                    )
                                    BrandTextField(
                                        value = weight,
                                        onValueChange = { v -> weight = v.filter { it.isDigit() || it == '.' }.take(6) },
                                        label = "Weight (lb)",
                                        placeholder = "e.g. 115",
                                        keyboardType = KeyboardType.Decimal,
                                        isError = showErrors && "weight" in problems,
                                        supportingText = if (showErrors && "weight" in problems) "Enter a weight above 0 and below 1,000 lb." else null,
                                        modifier = Modifier.weight(1f),
                                    )
                                }
                                if (previous != null) {
                                    Spacer(Modifier.height(12.dp))
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(
                                            "${previous.scouterName.ifBlank { "Someone" }} visited ${relativeTime(previous.timestamp)}. Saving adds a newer report.",
                                            color = ResonanceMuted,
                                            style = MaterialTheme.typography.bodySmall,
                                            modifier = Modifier.weight(1f),
                                        )
                                        TextAction(text = "Start from it", onClick = { fill(PitForm.from(previous)) }, color = ResonanceSilver)
                                    }
                                }
                                ChoiceGroup("Drivetrain", DRIVETRAINS, setOf(drivetrain), error = showErrors && "drivetrain" in problems) { drivetrain = it }
                                ChoiceGroup("Auto start positions", AUTO_STARTS, starts.split(',').toSet(), hint = "Pick all they can use", multi = true) { s ->
                                    val set = starts.split(',').filter { it.isNotBlank() }.toMutableSet()
                                    if (!set.add(s)) set.remove(s)
                                    starts = AUTO_STARTS.filter { it in set }.joinToString(",")
                                }
                                ChoiceGroup("Auto routines", AUTO_ROUTINES, setOf(routines), hint = "Ready to run") { routines = it }
                                Spacer(Modifier.height(16.dp))
                                BrandTextField(
                                    value = scoring,
                                    onValueChange = { scoring = it },
                                    label = "Scoring",
                                    placeholder = "What it scores, from where, and how fast",
                                    singleLine = false,
                                    minLines = 2,
                                )
                                PhotoPicker(camera, photo, keeping = photoFrom.isNotEmpty()) { photo = ""; photoFrom = "" }
                                ExtraFields(plan, "pit", answers) { answers = HashMap(it) }
                                ChoiceGroup("Endgame", ENDGAMES, setOf(endgame)) { endgame = it }
                                Spacer(Modifier.height(16.dp))
                                BrandTextField(
                                    value = notes,
                                    onValueChange = { notes = it },
                                    label = "Notes",
                                    placeholder = "Repairs, driver experience, anything the drive team should know",
                                    singleLine = false,
                                    minLines = 3,
                                )
                                Spacer(Modifier.height(12.dp))
                                BrandTextField(
                                    modifier = Modifier.bringIntoViewRequester(scoutField),
                                    value = scoutName,
                                    onValueChange = { scoutName = it.take(40) },
                                    label = "Scout",
                                    placeholder = "Your name",
                                    isError = showErrors && "scout" in problems,
                                    supportingText = if (teamLabel.isNotBlank()) "Scouting for FRC $teamLabel" else null,
                                )
                            }
                        }
                        val side = @Composable { modifier: Modifier ->
                            Column(modifier, verticalArrangement = Arrangement.spacedBy(14.dp)) {
                                if (team.isEmpty()) {
                                    EmptyStateCard(title = "This team", body = "Enter a team number to see what we already know.")
                                } else {
                                    PitFactsCard(previous, title = "Last pit visit")
                                    ai?.let { AiStatsCard(it) }
                                }
                            }
                        }
                        if (wide) {
                            Row(horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.Top) {
                                formPanel(Modifier.weight(1.35f))
                                side(Modifier.weight(1f))
                            }
                        } else {
                            Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                                formPanel(Modifier.fillMaxWidth())
                                side(Modifier.fillMaxWidth())
                            }
                        }
                    }
                    Spacer(Modifier.height(20.dp))
                }
            }
            PitSaveBar(
                team = team,
                drivetrain = drivetrain,
                problems = problems,
                showErrors = showErrors,
                saveError = saveError,
                saving = saving,
                onSave = ::submit,
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ChoiceGroup(
    title: String,
    options: List<String>,
    selected: Set<String>,
    hint: String? = null,
    multi: Boolean = false,
    error: Boolean = false,
    onPick: (String) -> Unit,
) {
    Spacer(Modifier.height(16.dp))
    Row(verticalAlignment = Alignment.Bottom) {
        Text(title.uppercase(), color = if (error) ResonanceError else ResonanceMuted, style = MaterialTheme.typography.labelSmall)
        if (hint != null) {
            Spacer(Modifier.width(8.dp))
            Text(hint, color = ResonanceMuted, style = MaterialTheme.typography.bodySmall)
        }
        if (error) {
            Spacer(Modifier.width(8.dp))
            Text("Pick one", color = ResonanceError, style = MaterialTheme.typography.bodySmall)
        }
    }
    Spacer(Modifier.height(6.dp))
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        options.forEach { o ->
            ChoiceChip(
                text = o,
                selected = o in selected,
                color = ResonanceSilver,
                onClick = { onPick(o) },
                role = if (multi) Role.Checkbox else Role.RadioButton,
            )
        }
    }
}

/** Pinned like the match form's: what this report is, what's missing, and Save. */
@Composable
private fun PitSaveBar(
    team: String,
    drivetrain: String,
    problems: List<String>,
    showErrors: Boolean,
    saveError: String?,
    saving: Boolean,
    onSave: () -> Unit,
) {
    val (hint, color) = when {
        saveError != null -> saveError to ResonanceError
        problems.isEmpty() -> "Ready to save" to ResonanceSuccess
        else -> "Still needed: ${problems.joinToString(", ")}" to (if (showErrors) ResonanceError else ResonanceMuted)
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
                .widthIn(max = 1100.dp)
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(
                    listOf(if (team.isBlank()) "Team ?" else "Team $team", drivetrain.ifBlank { null }).filterNotNull().joinToString(" · "),
                    color = ResonanceText,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    hint, color = color, style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            }
            Spacer(Modifier.width(12.dp))
            PrimaryButton(
                text = if (saving) "Saving…" else "Save pit report",
                onClick = onSave,
                enabled = !saving,
                modifier = Modifier.heightIn(min = 52.dp),
            )
        }
    }
}
