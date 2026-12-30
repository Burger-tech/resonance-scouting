package org.chatfieldrobotics.scouting

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.sp
import org.chatfieldrobotics.scouting.ui.theme.DisplayFont
import org.chatfieldrobotics.scouting.ui.theme.ResonanceBlackSoft
import org.chatfieldrobotics.scouting.ui.theme.ResonanceLine
import org.chatfieldrobotics.scouting.ui.theme.ResonanceMuted
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSilver
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.Alignment
import androidx.compose.ui.semantics.Role
import android.content.Context
import android.graphics.Bitmap
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import org.chatfieldrobotics.scouting.data.SyncState
import org.chatfieldrobotics.scouting.ui.KeepScreenOn
import org.chatfieldrobotics.scouting.ui.PrimaryButton
import kotlinx.coroutines.withContext
import org.chatfieldrobotics.scouting.data.EventPlan
import org.chatfieldrobotics.scouting.data.PitStore
import org.chatfieldrobotics.scouting.data.Reports
import org.chatfieldrobotics.scouting.data.SyncEngine
import org.chatfieldrobotics.scouting.ui.BrandCard
import org.chatfieldrobotics.scouting.ui.BrandTextField
import org.chatfieldrobotics.scouting.ui.SecondaryButton
import org.chatfieldrobotics.scouting.ui.SectionHeading
import org.chatfieldrobotics.scouting.ui.theme.ResonanceText
import org.json.JSONObject

/** Local drafts are never included in USB or network report uploads. */
class Draft(context: Context, private val key: String, file: String = FORMS) {
    private val store = context.getSharedPreferences(file, Context.MODE_PRIVATE)
    fun read(): JSONObject? = store.getString(key, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
    fun write(value: JSONObject?) = store.edit().putString(key, value?.toString()).apply()

    companion object {
        const val FORMS = "scout-drafts"

        /** Apart from the forms: Android writes the whole file again with each change. */
        const val PHOTOS = "scout-photo-drafts"

        fun clear(context: Context) = listOf(FORMS, PHOTOS).forEach { context.getSharedPreferences(it, Context.MODE_PRIVATE).edit().clear().apply() }
    }
}

/** The event's own questions. Counters, choices and ratings are taps, so they're quick during a match. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ExtraFields(plan: EventPlan, form: String, values: Map<String,String>, change: (Map<String,String>) -> Unit) {
    for (q in plan.fields.filter { it.form == form }) {
        val value = values[q.label].orEmpty()
        fun set(v: String) = change(values + (q.label to v))
        Spacer(Modifier.height(12.dp))
        when (q.kind) {
            "check" -> Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(value == "Yes", role = Role.Checkbox) { set(if (it) "Yes" else "No") },
            ) {
                Checkbox(value == "Yes", null)
                Text(q.label, color = ResonanceText)
            }
            "counter" -> {
                val n = value.toIntOrNull() ?: 0
                Text(q.label, color = ResonanceText, style = MaterialTheme.typography.titleMedium)
                Spacer(Modifier.height(6.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CounterButton("−", "${q.label}: one less", enabled = n > 0) { set((n - 1).coerceAtLeast(0).toString()) }
                    Text(n.toString(), color = ResonanceText, fontFamily = DisplayFont, fontWeight = FontWeight.Bold, fontSize = 30.sp,
                        textAlign = TextAlign.Center, modifier = Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite })
                    CounterButton("+", "${q.label}: one more") { set((n + 1).toString()) }
                }
            }
            "choice", "rating" -> {
                Text(q.label, color = ResonanceText, style = MaterialTheme.typography.titleMedium)
                Spacer(Modifier.height(6.dp))
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    (if (q.kind == "rating") listOf("1", "2", "3", "4", "5") else q.options).forEach { o ->
                        ChoiceChip(o, selected = value == o, color = ResonanceSilver, onClick = { set(if (value == o) "" else o) })
                    }
                }
            }
            else -> BrandTextField(value, ::set, q.label,
                keyboardType = if (q.kind == "number") KeyboardType.Decimal else KeyboardType.Text)
        }
    }
}

@Composable
private fun CounterButton(label: String, description: String, enabled: Boolean = true, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .size(56.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(ResonanceBlackSoft)
            .border(1.dp, ResonanceLine, RoundedCornerShape(8.dp))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = description },
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = if (enabled) ResonanceText else ResonanceMuted, fontSize = 26.sp, fontWeight = FontWeight.SemiBold)
    }
}

/** How long each code stays up while playing: long enough for a camera to catch it. */
private const val FRAME_MS = 900L

@Composable
fun TransferCard() {
    val context = LocalContext.current
    var open by remember { mutableStateOf(false) }
    var waitingOnly by remember { mutableStateOf(true) }
    var playing by remember { mutableStateOf(false) }
    val plan by SyncEngine.plan.collectAsState()
    // id, label, document text
    var docs by remember(open, plan, waitingOnly) { mutableStateOf(emptyList<Triple<String, String, String>>()) }
    var doc by remember(open, plan, waitingOnly) { mutableIntStateOf(0) }
    var frame by remember(open, plan, waitingOnly) { mutableIntStateOf(0) }
    var loading by remember(open, plan, waitingOnly) { mutableStateOf(open) }
    LaunchedEffect(open, plan, waitingOnly) {
        if (!open) return@LaunchedEffect
        docs = withContext(Dispatchers.IO) {
            val uploaded = if (waitingOnly) SyncState.load(context).let { state -> state.keys().flatMap { state.of(it).synced }.toSet() } else emptySet()
            val matches = loadAllMatchesLocally(context).filter { it.event == plan.event && it.id !in uploaded }
                .map { Triple(it.timestamp, "M${it.matchNumber} · ${it.robotNumber}", Reports.toDocument(it)) }
            val pits = PitStore.loadAll(context).filter { it.event == plan.event && it.id !in uploaded }
                .map { Triple(it.timestamp, "Pit · ${it.team}", it.copy(photo = qrRobotPhoto(it.photo)).toDocument()) }
            (matches + pits).sortedByDescending { it.first }
                .map { Triple(it.third.getString("_id"), it.second, it.third.toString()) }
        }
        loading = false
    }
    fun codesOf(i: Int) = docs.getOrNull(i)?.let { (it.third.toByteArray().size + 719) / 720 } ?: 0
    // Playing is hands-free for minutes, so the screen stays on meanwhile.
    if (playing) KeepScreenOn()
    // Playing walks through every code of every report, then starts over.
    LaunchedEffect(playing, docs) {
        while (playing && docs.isNotEmpty()) {
            delay(FRAME_MS)
            if (frame + 1 < codesOf(doc)) frame++ else { frame = 0; doc = (doc + 1) % docs.size }
        }
    }
    BrandCard {
        SectionHeading(title = "QR transfer", subtitle = "Read the codes in Events → Reports on the receiving dashboard. Its camera scanner reads a playing set by itself.")
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            SecondaryButton(if (open) "Hide reports" else "Show this tablet's reports", { open = !open; playing = false })
        }
        if (open) {
            Spacer(Modifier.height(8.dp))
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(waitingOnly, role = Role.Checkbox) { waitingOnly = it }) {
                Checkbox(waitingOnly, null)
                Text("Only reports that haven't uploaded yet", color = ResonanceText)
            }
            val current = docs.getOrNull(doc)
            if (loading) Text("Loading reports…", color = ResonanceText)
            else if (current == null) Text(if (waitingOnly) "No reports for this event are waiting to upload." else "No local reports for this event.", color = ResonanceText)
            else {
                val bytes = remember(current) { current.third.toByteArray() }
                val count = (bytes.size + 719) / 720
                Text("${current.second} · Report ${doc + 1} of ${docs.size} · Code ${frame + 1} of $count", color = ResonanceText)
                val bitmap = remember(current, frame) {
                    val part = Base64.encodeToString(bytes, frame*720, minOf(720,bytes.size-frame*720), Base64.NO_WRAP)
                    val matrix = QRCodeWriter().encode("RS1:${current.first}:$frame:$count:$part", BarcodeFormat.QR_CODE, 600, 600)
                    Bitmap.createBitmap(IntArray(600*600) { if (matrix[it%600,it/600]) -16777216 else -1 },
                        600,600,Bitmap.Config.ARGB_8888).asImageBitmap()
                }
                Image(bitmap, "Report QR", Modifier.fillMaxWidth().heightIn(max = 460.dp))
                Spacer(Modifier.height(8.dp))
                PrimaryButton(if (playing) "Pause" else "Play all codes", { playing = !playing }, Modifier.fillMaxWidth())
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SecondaryButton("Back", { frame = (frame - 1).coerceAtLeast(0) }, enabled = !playing && frame > 0)
                    SecondaryButton("Next code", { frame = (frame + 1).coerceAtMost(count - 1) }, enabled = !playing && frame+1 < count)
                }
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SecondaryButton("Newer", { doc = (doc - 1).coerceAtLeast(0); frame = 0 }, enabled = !playing && doc > 0)
                    SecondaryButton("Older", { doc = (doc + 1).coerceAtMost(docs.lastIndex); frame = 0 }, enabled = !playing && doc+1 < docs.size)
                }
            }
        }
    }
}
