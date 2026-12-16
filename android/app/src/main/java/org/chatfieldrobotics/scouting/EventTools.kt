package org.chatfieldrobotics.scouting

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

@Composable
fun ExtraFields(plan: EventPlan, form: String, values: Map<String,String>, change: (Map<String,String>) -> Unit) {
    for (q in plan.fields.filter { it.form == form }) {
        Spacer(Modifier.height(10.dp))
        if (q.kind == "check") {
            Row {
                Checkbox(values[q.label] == "Yes", { change(values + (q.label to if (it) "Yes" else "No")) })
                Text(q.label, color = ResonanceText)
            }
        } else {
            BrandTextField(values[q.label].orEmpty(), { change(values + (q.label to it)) }, q.label,
                keyboardType = if (q.kind == "number") KeyboardType.Decimal else KeyboardType.Text)
        }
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
