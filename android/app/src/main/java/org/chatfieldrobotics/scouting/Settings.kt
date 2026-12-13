package org.chatfieldrobotics.scouting

import android.os.Environment
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import org.chatfieldrobotics.scouting.ui.BrandCard
import org.chatfieldrobotics.scouting.ui.BrandTextField
import org.chatfieldrobotics.scouting.ui.PageHeading
import org.chatfieldrobotics.scouting.ui.PrimaryButton
import org.chatfieldrobotics.scouting.ui.ScoutingBackdrop
import org.chatfieldrobotics.scouting.ui.ScrollPage
import org.chatfieldrobotics.scouting.ui.SectionHeading
import org.chatfieldrobotics.scouting.ui.TextAction
import org.chatfieldrobotics.scouting.ui.theme.ResonanceBlackSoft
import org.chatfieldrobotics.scouting.ui.theme.ResonanceLine
import org.chatfieldrobotics.scouting.ui.theme.ResonanceMuted
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSilver
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSuccess
import org.chatfieldrobotics.scouting.ui.theme.ResonanceText
import org.chatfieldrobotics.scouting.ui.theme.ResonanceWarning

val OFFLINE_DB_URL = stringPreferencesKey("offline_db_url")

@Composable
fun Settings(onBack: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var offlineDBInput by remember { mutableStateOf("") }
    var savedMessage by remember { mutableStateOf<String?>(null) }
    val documentsPath = context.getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS)?.absolutePath
        ?: "Unavailable"

    LaunchedEffect(Unit) {
        offlineDBInput = context.dataStore.data.first()[OFFLINE_DB_URL] ?: ""
    }

    ScoutingBackdrop {
        ScrollPage(maxWidth = 900.dp) {
            PageHeading(
                title = "Settings",
                subtitle = "Tablet storage and the stands sync endpoint.",
            )

            Spacer(Modifier.height(18.dp))

            BrandCard {
                SectionHeading(
                    title = "Stands sync",
                    subtitle = "Reserved for the tablet-to-server handoff.",
                    action = {
                        Text(
                            text = "Not connected",
                            color = ResonanceWarning,
                            style = MaterialTheme.typography.labelMedium,
                        )
                    },
                )
                Spacer(Modifier.height(14.dp))
                BrandTextField(
                    value = offlineDBInput,
                    onValueChange = {
                        offlineDBInput = it
                        savedMessage = null
                    },
                    label = "Offline database URL",
                    placeholder = "http://stands-mini-server:5984",
                )
                Spacer(Modifier.height(10.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (savedMessage != null) {
                        Text(
                            text = savedMessage.orEmpty(),
                            color = ResonanceSuccess,
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.weight(1f),
                        )
                    } else {
                        Text(
                            text = "The field is stored locally and is not contacted by this build.",
                            color = ResonanceMuted,
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.weight(1f),
                        )
                    }
                    Spacer(Modifier.width(14.dp))
                    PrimaryButton(
                        text = "Save URL",
                        onClick = {
                            scope.launch {
                                context.dataStore.edit { settings ->
                                    settings[OFFLINE_DB_URL] = offlineDBInput.trim()
                                }
                                savedMessage = "Saved"
                            }
                        },
                        enabled = offlineDBInput.isNotBlank(),
                    )
                }
            }

            Spacer(Modifier.height(14.dp))

            BrandCard {
                SectionHeading(
                    title = "Local report storage",
                    subtitle = "Reports remain on this tablet until the stands server pulls them.",
                )
                Spacer(Modifier.height(14.dp))
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(ResonanceBlackSoft)
                        .padding(12.dp),
                ) {
                    Column {
                        Text(
                            text = "Documents directory",
                            color = ResonanceMuted,
                            style = MaterialTheme.typography.labelSmall,
                        )
                        Spacer(Modifier.height(2.dp))
                        Text(
                            text = documentsPath,
                            color = ResonanceText,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
                Spacer(Modifier.height(12.dp))
                SettingRow("Scout", AppState.scouterName.ifBlank { "Not set" })
                Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
                SettingRow("Scouting team", AppState.teamNumber.ifBlank { "Not set" })
            }

            Spacer(Modifier.height(14.dp))

            BrandCard {
                SectionHeading(title = "Application")
                Spacer(Modifier.height(10.dp))
                SettingRow("Package", "org.chatfieldrobotics.scouting")
                Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
                SettingRow("Build", "Offline match scouting · FRC 9068")
            }

            Spacer(Modifier.height(14.dp))

            UpdateCard()

            Spacer(Modifier.height(14.dp))
            TextAction(text = "← Back", onClick = onBack)
            Spacer(Modifier.height(12.dp))
        }
    }
}

private sealed interface UpdateState {
    data object Idle : UpdateState
    data object Checking : UpdateState
    data object UpToDate : UpdateState
    data class Available(val release: AppUpdater.Release) : UpdateState
    data class Downloading(val progress: Float) : UpdateState
    data class Ready(val apk: java.io.File, val version: String) : UpdateState
    data class Failed(val message: String) : UpdateState
}

@Composable
private fun UpdateCard() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val installed = remember { AppUpdater.installedVersion(context) }
    var state by remember { mutableStateOf<UpdateState>(UpdateState.Idle) }

    fun install(apk: java.io.File, version: String) {
        state = UpdateState.Ready(apk, version)
        if (AppUpdater.canInstall(context)) {
            AppUpdater.launchInstaller(context, apk)
        } else {
            AppUpdater.openInstallPermissionSettings(context)
        }
    }

    BrandCard {
        SectionHeading(
            title = "App updates",
            subtitle = "Downloads the latest release from GitHub. Needs internet; scouting does not.",
        )
        Spacer(Modifier.height(10.dp))
        SettingRow("Installed version", "v$installed")
        Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine))
        Spacer(Modifier.height(12.dp))

        val (message, color) = when (val s = state) {
            UpdateState.Idle -> "Releases: github.com/${AppUpdater.REPO}" to ResonanceMuted
            UpdateState.Checking -> "Checking GitHub…" to ResonanceMuted
            UpdateState.UpToDate -> "You're on the latest version." to ResonanceSuccess
            is UpdateState.Available -> "v${s.release.version} is available (${"%.1f".format(s.release.sizeBytes / 1_048_576f)} MB)." to ResonanceWarning
            is UpdateState.Downloading -> "Downloading… ${(s.progress * 100).toInt()}%" to ResonanceMuted
            is UpdateState.Ready -> "v${s.version} downloaded. Confirm the install prompt. If Android asked to allow installs, enable it, come back, and tap Install." to ResonanceSuccess
            is UpdateState.Failed -> s.message to ResonanceWarning
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = message,
                color = color,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(14.dp))
            when (val s = state) {
                is UpdateState.Available -> PrimaryButton(
                    text = "Update to v${s.release.version}",
                    onClick = {
                        scope.launch {
                            state = UpdateState.Downloading(0f)
                            try {
                                val apk = AppUpdater.download(context, s.release) { p ->
                                    state = UpdateState.Downloading(p)
                                }
                                install(apk, s.release.version)
                            } catch (e: Exception) {
                                state = UpdateState.Failed("Download failed: ${e.message ?: "unknown error"}")
                            }
                        }
                    },
                )
                is UpdateState.Ready -> PrimaryButton(
                    text = "Install",
                    onClick = { install(s.apk, s.version) },
                )
                else -> PrimaryButton(
                    text = "Check for updates",
                    enabled = state !is UpdateState.Checking && state !is UpdateState.Downloading,
                    onClick = {
                        scope.launch {
                            state = UpdateState.Checking
                            state = try {
                                AppUpdater.checkForUpdate(installed)
                                    ?.let { UpdateState.Available(it) }
                                    ?: UpdateState.UpToDate
                            } catch (e: Exception) {
                                UpdateState.Failed("Couldn't check: ${e.message ?: "no connection"}")
                            }
                        }
                    },
                )
            }
        }
    }
}

@Composable
private fun SettingRow(label: String, value: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            color = ResonanceMuted,
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.weight(1f),
        )
        Text(
            text = value,
            color = ResonanceText,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.SemiBold,
        )
    }
}
