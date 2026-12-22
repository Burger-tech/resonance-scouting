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
import android.graphics.BitmapFactory
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import java.io.ByteArrayOutputStream
import org.json.JSONObject

/** Local drafts are never included in USB or network report uploads. */
class Draft(context: Context, private val key: String) {
    private val store = context.getSharedPreferences("scout-drafts", Context.MODE_PRIVATE)
    fun read(): JSONObject? = store.getString(key, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
    fun write(value: JSONObject?) = store.edit().putString(key, value?.toString()).apply()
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

@Composable
fun RobotPhoto(data: String) {
    if (data.isEmpty()) return
    val image = remember(data) {
        runCatching {
            val bytes = Base64.decode(data.substringAfter(','), Base64.DEFAULT)
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            if (bounds.outWidth in 1..1024 && bounds.outHeight in 1..1024)
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap() else null
        }.getOrNull()
    }
    image?.let { Image(it, "Robot", Modifier.fillMaxWidth().heightIn(max = 240.dp)) }
}

@Composable
fun PhotoPicker(current: String, change: (String) -> Unit) {
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicturePreview()) { bitmap ->
        bitmap?.let {
            val bytes = ByteArrayOutputStream()
            it.compress(Bitmap.CompressFormat.JPEG, 75, bytes)
            change("data:image/jpeg;base64," + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP))
        }
    }
    var error by remember { mutableStateOf(false) }
    RobotPhoto(current)
    SecondaryButton("Take robot photo", { runCatching { camera.launch(null) }.onFailure { error = true } })
    if (error) Text("No camera available.", color = ResonanceText)
    if (current.isNotEmpty()) SecondaryButton("Remove photo", { change("") })
}

@Composable
fun TransferCard() {
    val context = LocalContext.current
    var open by remember { mutableStateOf(false) }
    val plan by SyncEngine.plan.collectAsState()
    var docs by remember(open, plan) { mutableStateOf(emptyList<Pair<String, String>>()) }
    var doc by remember(open, plan) { mutableIntStateOf(0) }
    var frame by remember(open, plan) { mutableIntStateOf(0) }
    var loading by remember(open, plan) { mutableStateOf(open) }
    LaunchedEffect(open, plan) {
        if (!open) return@LaunchedEffect
        docs = withContext(Dispatchers.IO) {
            val matches = loadAllMatchesLocally(context).filter { it.event == plan.event }
                .map { Triple(it.timestamp, "M${it.matchNumber} · ${it.robotNumber}", Reports.toDocument(it)) }
            val pits = PitStore.loadAll(context).filter { it.event == plan.event }
                .map { Triple(it.timestamp, "Pit · ${it.team}", it.toDocument()) }
            (matches + pits).sortedByDescending { it.first }.map { it.second to it.third.toString() }
        }
        loading = false
    }
    BrandCard {
        SectionHeading(title = "QR transfer", subtitle = "Read each code in Events → Reports on the receiving dashboard.")
        SecondaryButton(if (open) "Hide reports" else "Show this tablet's reports", { open = !open })
        if (open) {
            val current = docs.getOrNull(doc)
            if (loading) Text("Loading reports…", color = ResonanceText)
            else if (current == null) Text("No local reports for this event.", color = ResonanceText)
            else {
                val bytes = remember(current) { current.second.toByteArray() }
                val count = (bytes.size + 719) / 720
                Text("${current.first} · Code ${frame + 1} of $count", color = ResonanceText)
                val bitmap = remember(current, frame) {
                    val part = Base64.encodeToString(bytes, frame*720, minOf(720,bytes.size-frame*720), Base64.NO_WRAP)
                    val id = JSONObject(current.second).getString("_id")
                    val matrix = QRCodeWriter().encode("RS1:$id:$frame:$count:$part", BarcodeFormat.QR_CODE, 600, 600)
                    Bitmap.createBitmap(IntArray(600*600) { if (matrix[it%600,it/600]) -16777216 else -1 },
                        600,600,Bitmap.Config.ARGB_8888).asImageBitmap()
                }
                Image(bitmap, "Report QR", Modifier.fillMaxWidth().heightIn(max = 460.dp))
                if (count > 1) Row {
                    SecondaryButton("Back", { frame = (frame - 1).coerceAtLeast(0) }, enabled = frame > 0)
                    SecondaryButton("Next code", { frame = (frame + 1).coerceAtMost(count - 1) }, enabled = frame+1 < count)
                }
                Row {
                    SecondaryButton("Newer", { doc = (doc - 1).coerceAtLeast(0); frame = 0 }, enabled = doc > 0)
                    SecondaryButton("Older", { doc = (doc + 1).coerceAtMost(docs.lastIndex); frame = 0 }, enabled = doc+1 < docs.size)
                }
            }
        }
    }
}
