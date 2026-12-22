package org.chatfieldrobotics.scouting

import android.os.Environment
import android.text.format.DateUtils
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.chatfieldrobotics.scouting.data.CloudAuth
import org.chatfieldrobotics.scouting.data.Connection
import org.chatfieldrobotics.scouting.data.ConnectionStore
import org.chatfieldrobotics.scouting.data.CouchAuth
import org.chatfieldrobotics.scouting.data.Http
import org.chatfieldrobotics.scouting.data.ServerMode
import org.chatfieldrobotics.scouting.data.SyncEngine
import org.chatfieldrobotics.scouting.data.SyncStatus
import org.chatfieldrobotics.scouting.data.UsbLink
import org.chatfieldrobotics.scouting.ui.BrandCard
import org.chatfieldrobotics.scouting.ui.PageHeading
import org.chatfieldrobotics.scouting.ui.PrimaryButton
import org.chatfieldrobotics.scouting.ui.ScoutingBackdrop
import org.chatfieldrobotics.scouting.ui.ScrollPage
import org.chatfieldrobotics.scouting.ui.SecondaryButton
import org.chatfieldrobotics.scouting.ui.SectionHeading
import org.chatfieldrobotics.scouting.ui.TextAction
import org.chatfieldrobotics.scouting.ui.syncLabel
import org.chatfieldrobotics.scouting.ui.theme.ResonanceBlackSoft
import org.chatfieldrobotics.scouting.ui.theme.ResonanceError
import org.chatfieldrobotics.scouting.ui.theme.ResonanceLine
import org.chatfieldrobotics.scouting.ui.theme.ResonanceMuted
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSuccess
import org.chatfieldrobotics.scouting.ui.theme.ResonanceText
import org.chatfieldrobotics.scouting.ui.theme.ResonanceWarning
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.ui.text.input.KeyboardType
import androidx.datastore.preferences.core.edit
import kotlinx.coroutines.flow.first
import org.chatfieldrobotics.scouting.ui.BrandTextField
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSilver

@Composable
fun Settings(
    connection: Connection,
    sync: SyncStatus,
    onBack: () -> Unit,
    onChangeServer: () -> Unit,
    onUpdateSeen: () -> Unit,
) {
    val context = LocalContext.current
    val documentsPath = context.getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS)?.absolutePath ?: "Unavailable"

    ScoutingBackdrop {
        ScrollPage(maxWidth = 900.dp) {
            PageHeading(
                title = "Settings",
                subtitle = "Where reports go, this tablet's scout, and app updates.",
            )
            Spacer(Modifier.height(18.dp))
            ConnectionCard(connection, sync, onChangeServer)
            Spacer(Modifier.height(14.dp))

            ScoutCard(documentsPath)
            Spacer(Modifier.height(14.dp))
            TransferCard()

            Spacer(Modifier.height(14.dp))
            DisplayCard()
            Spacer(Modifier.height(14.dp))
            UpdateCard(onUpdateSeen)
            Spacer(Modifier.height(14.dp))

            BrandCard {
                SectionHeading(title = "About")
                Spacer(Modifier.height(6.dp))
                SettingRow("Version", "v${AppUpdater.installedVersion(context)}")
                Divider()
                SettingRow("Made by", "FRC 9068 Resonance")
            }

            Spacer(Modifier.height(14.dp))
            TextAction(text = "← Back", onClick = onBack)
            Spacer(Modifier.height(12.dp))
        }
    }
}

/** Who is scouting on this tablet, saved with every report. */
@Composable
private fun ScoutCard(documentsPath: String) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf("") }
    var team by remember { mutableStateOf("") }
    var savedName by remember { mutableStateOf("") }
    var savedTeam by remember { mutableStateOf("") }
    LaunchedEffect(Unit) {
        val prefs = context.dataStore.data.first()
        savedName = prefs[SCOUTER_NAME].orEmpty(); name = savedName
        savedTeam = prefs[TEAM_NUMBER].orEmpty(); team = savedTeam
    }
    val changed = name.trim() != savedName || team.trim() != savedTeam
    val plan by SyncEngine.plan.collectAsState()
    val roster = remember(plan) { (plan.roster + plan.shifts.flatMap { it.names }).map(String::trim).filter(String::isNotEmpty).distinctBy(String::lowercase) }

    BrandCard {
        SectionHeading(
            title = "This tablet",
            subtitle = "Who's scouting. Every report is saved here first, so scouting never waits on the network.",
        )
        Spacer(Modifier.height(12.dp))
        org.chatfieldrobotics.scouting.ui.RosterPicker(roster, name) { name = it }
        BoxWithConstraints {
            val inline = maxWidth >= 480.dp
            val nameField = @Composable { m: Modifier ->
                BrandTextField(value = name, onValueChange = { name = it.take(40) }, label = "Scout name", placeholder = "Your name", modifier = m)
            }
            val teamField = @Composable { m: Modifier ->
                BrandTextField(
                    value = team,
                    onValueChange = { team = it.filter(Char::isDigit).take(5) },
                    label = "Scouting for team",
                    placeholder = "9068",
                    keyboardType = KeyboardType.Number,
                    modifier = m,
                )
            }
            if (inline) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    nameField(Modifier.weight(1f))
                    teamField(Modifier.weight(0.7f))
                }
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    nameField(Modifier)
                    teamField(Modifier)
                }
            }
        }
        Spacer(Modifier.height(10.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = if (changed) "Unsaved changes" else if (savedName.isBlank()) "Add your name so reports say who scouted them." else "Saved",
                color = if (changed) ResonanceWarning else ResonanceMuted,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.weight(1f),
            )
            PrimaryButton(
                text = "Save",
                enabled = changed && name.isNotBlank(),
                onClick = {
                    scope.launch {
                        val n = name.trim(); val t = team.trim()
                        context.dataStore.edit { it[SCOUTER_NAME] = n; it[TEAM_NUMBER] = t }
                        AppState.scouterName = n
                        AppState.teamNumber = t
                        savedName = n; savedTeam = t
                    }
                },
            )
        }
        Spacer(Modifier.height(12.dp))
        Divider()
        Spacer(Modifier.height(10.dp))
        Text("Reports folder", color = ResonanceMuted, style = MaterialTheme.typography.labelSmall)
        Spacer(Modifier.height(2.dp))
        Text(documentsPath, color = ResonanceSilver, style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun ConnectionCard(connection: Connection, sync: SyncStatus, onChangeServer: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var confirmSignOut by remember { mutableStateOf(false) }
    var syncing by remember { mutableStateOf(false) }
    val mode by SyncEngine.mode.collectAsState()
    val (label, color) = syncLabel(sync)

    BrandCard {
        SectionHeading(
            title = "Connection",
            subtitle = when (connection.mode) {
                ServerMode.CLOUD -> "Reports sync to your team on scout.chatfieldrobotics.org."
                ServerMode.SELF_HOSTED -> "Reports sync to your team's own server over Wi-Fi, or over USB when plugged into its computer. No sign-in."
                ServerMode.OFFLINE -> "Reports stay on this tablet. Plug it into a self-hosted server's computer by USB to copy them over, or connect a server."
            },
            action = {
                Box(Modifier.size(8.dp).background(color, CircleShape))
                Spacer(Modifier.width(6.dp))
                Text(label, color = ResonanceText, style = MaterialTheme.typography.labelMedium)
            },
        )
        Spacer(Modifier.height(10.dp))
        when (connection.mode) {
            ServerMode.CLOUD -> {
                SettingRow("Team", if (connection.teamNumber.isNotBlank()) "FRC ${connection.teamNumber}${connection.teamName.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""}" else "Not on a team yet")
                Divider()
                SettingRow(
                    "Signed in as",
                    when (val a = connection.auth) {
                        is CouchAuth.Basic -> "Tablet login · ${a.username}"
                        is CouchAuth.Account -> connection.accountEmail.ifBlank { connection.accountName }
                        CouchAuth.None -> "Nobody"
                    },
                )
            }
            ServerMode.SELF_HOSTED -> {
                SettingRow("Server", connection.address.ifBlank { connection.couchUrl }.removePrefix("http://"))
                Divider()
                SettingRow("Database", connection.db)
                Divider()
                SettingRow("Syncing over", if (sync.overUsb) "USB cable" else "Wi-Fi")
            }
            ServerMode.OFFLINE -> SettingRow("Server", if (sync.overUsb) "Plugged in by USB" else "None")
        }
        val synced = connection.mode != ServerMode.OFFLINE || sync.lastSync != null || sync.overUsb
        if (synced) {
            Divider()
            SettingRow("Last sync", sync.lastSync?.let { DateUtils.getRelativeTimeSpanString(it).toString() } ?: "Not yet")
            Divider()
            SettingRow("Teammates' reports (viewed, not stored)", sync.teamReports.toString())
            Divider()
            SettingRow("Match scouting", mode.label)
        }
        Divider()
        SettingRow("Waiting to upload", if (sync.pending == 0) "None" else sync.pending.toString(), if (sync.pending > 0) ResonanceWarning else ResonanceText)
        sync.message?.let {
            Spacer(Modifier.height(8.dp))
            Text(it, color = if (sync.state == SyncStatus.State.ERROR) ResonanceError else ResonanceMuted, style = MaterialTheme.typography.bodySmall)
        }
        Spacer(Modifier.height(14.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            PrimaryButton(
                text = if (syncing || sync.state == SyncStatus.State.SYNCING) "Syncing…" else "Sync now",
                enabled = !syncing,
                onClick = {
                    syncing = true
                    scope.launch {
                        SyncEngine.syncNow(context)
                        syncing = false
                    }
                },
            )
            SecondaryButton(
                text = if (connection.mode == ServerMode.OFFLINE) "Connect a server" else "Change server",
                onClick = onChangeServer,
            )
        }
        if (connection.mode == ServerMode.CLOUD) {
            Spacer(Modifier.height(6.dp))
            TextAction(text = "Sign out of this tablet", onClick = { confirmSignOut = true }, color = ResonanceError)
        } else {
            Spacer(Modifier.height(14.dp))
            Divider()
            Spacer(Modifier.height(12.dp))
            UsbHelp(sync)
        }
    }

    if (confirmSignOut) {
        AlertDialog(
            onDismissRequest = { confirmSignOut = false },
            title = { Text("Sign out?") },
            text = {
                Text(
                    if (sync.pending > 0) {
                        "${sync.pending} report(s) haven't uploaded yet. They stay on this tablet and upload when it's signed in to this team again; they never go to another team."
                    } else {
                        "Reports on this tablet are kept, and stay this team's: signed in to another team, the tablet won't upload them there. You'll pick a server again next."
                    },
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirmSignOut = false
                    scope.launch {
                        (connection.auth as? CouchAuth.Account)?.let { CloudAuth(it.authUrl).logout(it.refreshToken) }
                        SyncEngine.forget(context)
                        ConnectionStore.clear(context)
                    }
                }) { Text("Sign out", color = ResonanceError) }
            },
            dismissButton = { TextButton(onClick = { confirmSignOut = false }) { Text("Cancel") } },
        )
    }
}

private sealed interface UpdateState {
    data object Idle : UpdateState
    data object Checking : UpdateState
    data object UpToDate : UpdateState
    data class Available(val release: AppUpdater.Release) : UpdateState
    data class Downloading(val progress: Float) : UpdateState
    data class Ready(val apk: java.io.File, val version: String) : UpdateState
    data class WrongKey(val release: AppUpdater.Release) : UpdateState
    data class Failed(val message: String) : UpdateState
}

@Composable
private fun UpdateCard(onUpdateSeen: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val uriHandler = LocalUriHandler.current
    val installed = remember { AppUpdater.installedVersion(context) }
    var state by remember { mutableStateOf<UpdateState>(UpdateState.Idle) }

    fun check() {
        scope.launch {
            state = UpdateState.Checking
            state = try {
                AppUpdater.checkForUpdate(installed)?.let { UpdateState.Available(it) } ?: UpdateState.UpToDate.also { onUpdateSeen() }
            } catch (e: Exception) {
                UpdateState.Failed("Couldn't check: ${e.message ?: "no connection"}")
            }
        }
    }

    // Open on a known update right away.
    LaunchedEffect(Unit) {
        if (AppUpdater.backgroundCheck(context) != null) check()
    }

    fun install(apk: java.io.File, version: String) {
        state = UpdateState.Ready(apk, version)
        // Locked-down tablets may have no installer or settings screen to open: say so, don't crash.
        try {
            if (AppUpdater.canInstall(context)) {
                AppUpdater.launchInstaller(context, apk)
            } else {
                AppUpdater.openInstallPermissionSettings(context)
            }
        } catch (e: Exception) {
            state = UpdateState.Failed("Couldn't open the installer on this tablet: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    BrandCard {
        SectionHeading(
            title = "App updates",
            subtitle = "New versions come from GitHub releases. Needs internet; scouting doesn't.",
        )
        Spacer(Modifier.height(10.dp))
        SettingRow("Installed", "v$installed")
        Divider()
        Spacer(Modifier.height(12.dp))

        val (message, color) = when (val s = state) {
            UpdateState.Idle -> "Checks for a newer release of the app." to ResonanceMuted
            UpdateState.Checking -> "Checking GitHub…" to ResonanceMuted
            UpdateState.UpToDate -> "You're on the latest version." to ResonanceSuccess
            is UpdateState.Available -> "v${s.release.version} is available (${"%.1f".format(s.release.sizeBytes / 1_048_576f)} MB)." to ResonanceWarning
            is UpdateState.Downloading -> "Downloading… ${(s.progress * 100).toInt()}%" to ResonanceMuted
            is UpdateState.Ready -> "v${s.version} downloaded. Confirm the install prompt. If Android asks to allow installs from this app, allow it, come back, and tap Install." to ResonanceSuccess
            is UpdateState.WrongKey -> "This copy of the app was installed from a different build, so Android won't update it in place. Make sure everything has synced, uninstall the app, then install v${s.release.version} from GitHub. You only need to do this once." to ResonanceWarning
            is UpdateState.Failed -> s.message to ResonanceWarning
        }
        Text(message, color = color, style = MaterialTheme.typography.bodySmall)
        Spacer(Modifier.height(12.dp))
        when (val s = state) {
            is UpdateState.Available -> PrimaryButton(
                text = "Update to v${s.release.version}",
                onClick = {
                    scope.launch {
                        state = UpdateState.Downloading(0f)
                        try {
                            val apk = AppUpdater.download(context, s.release) { p -> state = UpdateState.Downloading(p) }
                            if (AppUpdater.sameSigner(context, apk) == false) {
                                state = UpdateState.WrongKey(s.release)
                            } else {
                                install(apk, s.release.version)
                            }
                        } catch (e: Exception) {
                            state = UpdateState.Failed("Download failed: ${e.message ?: "unknown error"}")
                        }
                    }
                },
            )
            is UpdateState.Ready -> PrimaryButton(text = "Install", onClick = { install(s.apk, s.version) })
            is UpdateState.WrongKey -> SecondaryButton(
                text = "Open the release page",
                onClick = { uriHandler.openUri("https://github.com/${AppUpdater.REPO}/releases/latest") },
            )
            else -> PrimaryButton(
                text = "Check for updates",
                enabled = state !is UpdateState.Checking && state !is UpdateState.Downloading,
                onClick = ::check,
            )
        }
    }
}

/** Getting reports off the tablet with a cable: how the self-hosted server does it at events without Wi-Fi. */
@Composable
private fun UsbHelp(sync: SyncStatus) {
    val context = LocalContext.current
    var debugging by remember { mutableStateOf(UsbLink.debuggingOn(context)) }
    var unlocked by remember { mutableStateOf(UsbLink.developerOptionsOn(context)) }
    // Follows the switches as they're flipped in the tablet's Settings.
    DisposableEffect(context) {
        val stop = UsbLink.watchSettings(context) {
            debugging = UsbLink.debuggingOn(context)
            unlocked = UsbLink.developerOptionsOn(context)
        }
        onDispose { stop() }
    }
    Text("Sync over USB", color = ResonanceText, style = MaterialTheme.typography.titleSmall)
    Spacer(Modifier.height(4.dp))
    SettingRow("USB debugging", if (debugging) "On" else "Off", if (debugging) ResonanceSuccess else ResonanceWarning)
    Spacer(Modifier.height(4.dp))
    Text(
        when {
            sync.overUsb -> "Plugged into the server computer: reports go over the cable, and the team's come back."
            debugging -> "No Wi-Fi at the event? Plug this tablet into the computer running your self-hosted server with a data cable. " +
                "Its reports copy over in a few seconds. Tap Allow if the tablet asks (tick Always allow)."
            !unlocked -> "No Wi-Fi at the event? The computer running your self-hosted server copies reports off tablets plugged into it. " +
                "First turn on USB debugging: open About tablet (on Samsung, then Software information), tap Build number 7 times, " +
                "then go to Developer options and turn on USB debugging."
            else -> "No Wi-Fi at the event? The computer running your self-hosted server copies reports off tablets plugged into it. " +
                "Turn on USB debugging in Developer options first."
        },
        color = ResonanceMuted,
        style = MaterialTheme.typography.bodySmall,
    )
    if (!debugging) {
        Spacer(Modifier.height(4.dp))
        TextAction(text = if (unlocked) "Open developer options" else "Open About tablet", onClick = { UsbLink.openSettings(context) })
    }
}

@Composable
private fun Divider() = Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))

@Composable
private fun SettingRow(label: String, value: String, valueColor: androidx.compose.ui.graphics.Color = ResonanceText) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, color = ResonanceMuted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
        Spacer(Modifier.width(12.dp))
        Text(value, color = valueColor, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.End)
    }
}

@Suppress("unused")
private fun hostOf(url: String) = Http.hostOf(url)

/** Brighter text and clearer edges for bright gyms and glare. */
@Composable
private fun DisplayCard() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    BrandCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                SectionHeading(title = "High contrast", subtitle = "Brighter text and clearer edges for bright venues.")
            }
            Spacer(Modifier.width(12.dp))
            androidx.compose.material3.Switch(
                checked = org.chatfieldrobotics.scouting.ui.theme.Contrast.high,
                onCheckedChange = { on -> scope.launch { context.dataStore.edit { it[HIGH_CONTRAST] = on } } },
            )
        }
    }
}
