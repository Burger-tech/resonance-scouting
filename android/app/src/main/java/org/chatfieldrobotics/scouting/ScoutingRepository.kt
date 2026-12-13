package org.chatfieldrobotics.scouting

import android.content.Context
import android.os.Environment
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.chatfieldrobotics.scouting.data.Reports
import org.chatfieldrobotics.scouting.data.SyncEngine
import java.io.File

/**
 * Process-wide cache for data that is otherwise re-read from flash on every
 * screen visit: this tablet's reports merged with the team's reports pulled by
 * SyncEngine. The tablet's own files remain the source of truth.
 */
object ScoutingRepository {
    private val registryLock = Mutex()
    private val matchesLock = Mutex()

    @Volatile
    private var registry: Map<String, MatchSchedule>? = null

    @Volatile
    private var matches: List<MatchData>? = null

    fun registrySnapshot(): Map<String, MatchSchedule>? = registry

    fun matchesSnapshot(): List<MatchData>? = matches

    suspend fun loadRegistry(context: Context): Map<String, MatchSchedule> {
        registry?.let { return it }
        return registryLock.withLock {
            registry ?: withContext(Dispatchers.IO) {
                parseRegistryFromDisk(context).toMap().also { registry = it }
            }
        }
    }

    suspend fun loadMatches(
        context: Context,
        forceRefresh: Boolean = false,
    ): List<MatchData> {
        if (!forceRefresh) matches?.let { return it }
        return matchesLock.withLock {
            if (!forceRefresh) matches?.let { return@withLock it }
            withContext(Dispatchers.IO) {
                Reports.merge(loadAllMatchesLocally(context), SyncEngine.remoteReports(context)).also { matches = it }
            }
        }
    }

    @Synchronized
    fun onReportSaved(match: MatchData) {
        matches?.let { current -> matches = Reports.merge(listOf(match), current) }
        SyncEngine.requestSync()
    }

    @Synchronized
    fun invalidateMatches() {
        matches = null
    }

    @Synchronized
    fun invalidateRegistry() {
        registry = null
    }
}

private fun parseRegistryFromDisk(context: Context): Map<String, MatchSchedule> {
    val registryMap = mutableMapOf<String, MatchSchedule>()
    try {
        val baseDir = context.getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS)
        val file = File(File(baseDir, "needed"), "registry.txt")
        if (file.exists()) {
            file.bufferedReader().useLines { lines ->
                lines.drop(1).forEach { line ->
                    val parts = line.split(",")
                    if (parts.size >= 12) {
                        val matchNum = parts[4].trim()
                        val redTeams = listOf(parts[6].trim(), parts[7].trim(), parts[8].trim())
                        val blueTeams = listOf(parts[9].trim(), parts[10].trim(), parts[11].trim())
                        registryMap[matchNum] = MatchSchedule(matchNum, redTeams, blueTeams)
                    }
                }
            }
            Log.d("ScoutingApp", "Loaded ${registryMap.size} matches from Documents/needed")
        } else {
            Log.e("ScoutingApp", "File NOT FOUND at: ${file.absolutePath}")
        }
    } catch (e: Exception) {
        Log.e("ScoutingApp", "Error reading registry: ${e.message}")
    }
    return registryMap
}
