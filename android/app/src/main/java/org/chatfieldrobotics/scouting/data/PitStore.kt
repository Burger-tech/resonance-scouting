package org.chatfieldrobotics.scouting.data

import android.content.Context
import android.os.Environment
import android.util.Log
import org.json.JSONObject
import java.io.File

/**
 * This tablet's pit reports, one JSON file each in Documents/pit (beside the
 * match reports, which live in Documents itself). Like match reports they stay
 * on the tablet and upload through SyncEngine.
 */
object PitStore {
    private const val TAG = "ScoutingPit"

    private fun dir(context: Context): File? = context.getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS)?.let { File(it, "pit") }

    /** Writes the report; false if storage isn't available. */
    fun save(context: Context, report: PitReport): Boolean = try {
        val folder = dir(context) ?: return false
        atomicWrite(File(folder, "${report.id}.json"), report.toDocument().toString(2))
        true
    } catch (e: Exception) {
        Log.e(TAG, "Failed to save pit report ${report.id}", e)
        false
    }

    fun loadAll(context: Context): List<PitReport> {
        val files = dir(context)?.listFiles { _, name -> name.endsWith(".json") } ?: return emptyList()
        return files.mapNotNull { file ->
            runCatching { PitReport.fromDocument(JSONObject(file.readText())) }
                .onFailure { Log.e(TAG, "Couldn't read ${file.name}", it) }
                .getOrNull()
        }
    }
}
