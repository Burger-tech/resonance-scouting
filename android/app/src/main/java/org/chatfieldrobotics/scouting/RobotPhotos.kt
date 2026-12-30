package org.chatfieldrobotics.scouting

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.chatfieldrobotics.scouting.data.HttpException
import org.chatfieldrobotics.scouting.data.PitReport
import org.chatfieldrobotics.scouting.data.SyncEngine
import org.chatfieldrobotics.scouting.ui.SecondaryButton
import org.chatfieldrobotics.scouting.ui.theme.ResonanceMuted
import org.chatfieldrobotics.scouting.ui.theme.ResonanceText
import java.io.ByteArrayOutputStream
import java.io.File

/**
 * Robot photos travel inside pit reports as JPEG data URLs. Both limits are shared with the dashboard
 * (web/src/lib/photo.ts), which drops anything longer; app versions up to 1.7.0 don't show anything wider.
 */
internal const val PHOTO_SIDE = 1024
internal const val PHOTO_LIMIT = 220_000

/** For QR transfer, where every 720 characters are another code to show: about half a minute a photo. */
internal const val QR_PHOTO_LIMIT = 24_000
private const val PHOTO_PREFIX = "data:image/jpeg;base64,"

/** Where the camera saves a robot photo until it's in the form (see res/xml/update_paths.xml). */
private fun cameraFile(context: Context) = File(File(context.cacheDir, "photos").apply { mkdirs() }, "robot.jpg")

/** The camera's photo in [file], upright and as sharp as fits in a report, or null if it isn't a picture. */
internal fun readRobotPhoto(file: File): String? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, bounds)
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= PHOTO_SIDE) sample *= 2
    val raw = BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample }) ?: return null
    // Cameras save the picture as the sensor saw it, and how to turn it beside it.
    val turn = when (ExifInterface(file.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
        ExifInterface.ORIENTATION_ROTATE_90 -> 90f
        ExifInterface.ORIENTATION_ROTATE_180 -> 180f
        ExifInterface.ORIENTATION_ROTATE_270 -> 270f
        else -> 0f
    }
    encodeRobotPhoto(raw, turn)
}.getOrNull()

/** [picture] as a data URL within [limit]: less JPEG quality first, then fewer pixels. */
internal fun encodeRobotPhoto(picture: Bitmap, turn: Float = 0f, limit: Int = PHOTO_LIMIT, sides: List<Int> = listOf(PHOTO_SIDE, 800, 640)): String? {
    for (side in sides) {
        val scale = minOf(1f, side.toFloat() / maxOf(picture.width, picture.height))
        val bitmap = Bitmap.createBitmap(picture, 0, 0, picture.width, picture.height, Matrix().apply { postScale(scale, scale); postRotate(turn) }, true)
        for (quality in listOf(85, 75, 65, 55)) {
            val bytes = ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.JPEG, quality, it) }.toByteArray()
            if (PHOTO_PREFIX.length + (bytes.size + 2) / 3 * 4 <= limit) return PHOTO_PREFIX + Base64.encodeToString(bytes, Base64.NO_WRAP)
        }
    }
    return null
}

/** The picture in a data URL, at most twice [PHOTO_SIDE] a side so a huge one can't fill the memory. */
private fun decodeRobotPhoto(data: String): Bitmap? = runCatching {
    val bytes = Base64.decode(data.substringAfter(','), Base64.DEFAULT)
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    var sample = 1
    while (maxOf(options.outWidth, options.outHeight) / sample > 2 * PHOTO_SIDE) sample *= 2
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
}.getOrNull()

/** [data] small enough to send by QR code. The tablet gives the server the full one when it syncs. "" if it can't be shrunk. */
internal fun qrRobotPhoto(data: String): String =
    if (data.length <= QR_PHOTO_LIMIT) data
    else decodeRobotPhoto(data)?.let { encodeRobotPhoto(it, limit = QR_PHOTO_LIMIT, sides = listOf(480, 320, 240)) }.orEmpty()

/** A robot photo. Tapping it fills the screen. */
@Composable
fun RobotPhoto(data: String) {
    if (data.isEmpty()) return
    val image by produceState<ImageBitmap?>(null, data) { value = withContext(Dispatchers.Default) { decodeRobotPhoto(data)?.asImageBitmap() } }
    var open by remember { mutableStateOf(false) }
    image?.let {
        Image(it, "Robot", Modifier.fillMaxWidth().heightIn(max = 240.dp).clickable(onClickLabel = "View full screen", role = Role.Button) { open = true })
        if (open) Dialog({ open = false }, DialogProperties(usePlatformDefaultWidth = false)) {
            Box(Modifier.fillMaxSize().background(Color.Black).clickable(onClickLabel = "Close") { open = false }, contentAlignment = Alignment.Center) {
                Image(it, "Robot", Modifier.fillMaxSize())
            }
        }
    }
}

/** The robot photo with a pit report. A teammate's isn't on the tablet, so it loads from the team database when it's looked at. */
@Composable
fun PitPhoto(report: PitReport) {
    val source = SyncEngine.photoSource(report) ?: return RobotPhoto(report.photo)
    val context = LocalContext.current
    val sync by SyncEngine.status.collectAsState()
    var photo by remember(source) { mutableStateOf(SyncEngine.photoSnapshot(source)) }
    var unreachable by remember(source) { mutableStateOf(false) }
    // Without a connection it tries again after each sync.
    LaunchedEffect(source, sync.lastSync) {
        if (photo != null) return@LaunchedEffect
        try {
            photo = SyncEngine.photo(context, source)
        } catch (e: HttpException) {
            unreachable = true
        }
    }
    val data = photo
    if (data != null) RobotPhoto(data)
    else if (unreachable) Text("The server can't be reached, so a robot photo can't load.", color = ResonanceMuted, style = MaterialTheme.typography.bodySmall)
}

/** The camera for a pit report's photo. Made by the form, not by the layout inside it, so turning the tablet keeps it. */
class RobotCamera internal constructor(taken: MutableState<Boolean>) {
    /** A photo is on its way into the form. */
    var busy by taken
        internal set
    var error by mutableStateOf<String?>(null)
        internal set
    var take: () -> Unit = {}
        internal set
}

/** [ready]: the draft is back, so a photo taken before Android closed the app can go in. */
@Composable
fun rememberRobotCamera(ready: Boolean, change: (String) -> Unit): RobotCamera {
    val context = LocalContext.current
    val taken = rememberSaveable { mutableStateOf(false) }
    val camera = remember { RobotCamera(taken) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        if (ok) camera.busy = true else cameraFile(context).delete()
    }
    camera.take = {
        camera.error = null
        runCatching { launcher.launch(FileProvider.getUriForFile(context, "${context.packageName}.updates", cameraFile(context))) }
            .onFailure { camera.error = "No camera available." }
    }
    LaunchedEffect(camera.busy, ready) {
        if (!camera.busy || !ready) return@LaunchedEffect
        val photo = withContext(Dispatchers.Default) { readRobotPhoto(cameraFile(context)) }
        if (photo != null) change(photo) else camera.error = "Couldn't read that photo. Take it again."
        // Last, so being interrupted before this starts over rather than losing the photo.
        camera.busy = false
        cameraFile(context).delete()
    }
    return camera
}

/** The robot's photo on the pit form. [keeping]: the report keeps an earlier visit's photo that hasn't loaded. */
@Composable
fun PhotoPicker(camera: RobotCamera, current: String, keeping: Boolean, remove: () -> Unit) {
    RobotPhoto(current)
    val label = if (camera.busy) "Adding photo…" else if (current.isNotEmpty() || keeping) "Retake robot photo" else "Take robot photo"
    SecondaryButton(label, camera.take, enabled = !camera.busy)
    camera.error?.let { Text(it, color = ResonanceText) }
    if (keeping) Text("Keeps the last visit's photo, if it had one. It hasn't loaded yet.", color = ResonanceMuted, style = MaterialTheme.typography.bodySmall)
    if (current.isNotEmpty() || keeping) SecondaryButton("Remove photo", remove)
}
