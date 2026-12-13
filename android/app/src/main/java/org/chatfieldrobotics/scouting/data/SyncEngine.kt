package org.chatfieldrobotics.scouting.data

import android.content.Context
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.chatfieldrobotics.scouting.MatchData
import org.chatfieldrobotics.scouting.ScoutingRepository
import org.chatfieldrobotics.scouting.loadAllMatchesLocally
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

data class SyncStatus(
    val state: State = State.IDLE,
    /** Reports on this tablet the server hasn't confirmed yet. */
    val pending: Int = 0,
    val lastSync: Long? = null,
    val message: String? = null,
    /** Reports from the rest of the team, pulled from the server. */
    val teamReports: Int = 0,
) {
    enum class State { IDLE, SYNCING, SYNCED, ERROR, OFFLINE, NEEDS_TEAM }
}

/**
 * Two-way sync with the team database. Reports are always written to the
 * tablet first; this uploads the ones the server hasn't seen (one PUT per
 * report, so it works through the self-hosted dashboard proxy too) and pulls
 * everyone else's reports into a local copy, so the tablet's Teams view covers
 * the whole team. Runs while the app is open: on start, after each save, and
 * every minute.
 */
object SyncEngine {
    private const val TAG = "ScoutingSync"
    private const val INTERVAL_MS = 60_000L

    private val _status = MutableStateFlow(SyncStatus())
    val status: StateFlow<SyncStatus> = _status.asStateFlow()

    /** Bumps whenever pulled reports change, so screens can reload. */
    private val _revision = MutableStateFlow(0)
    val revision: StateFlow<Int> = _revision.asStateFlow()

    private val lock = Mutex()
    private val kicks = Channel<Unit>(Channel.CONFLATED)
    private var loop: Job? = null
    private var token: AccessToken? = null

    @Volatile private var remote: Map<String, MatchData>? = null

    /** Starts the background loop (idempotent). */
    fun start(context: Context, scope: CoroutineScope) {
        if (loop?.isActive == true) return
        val app = context.applicationContext
        loop = scope.launch(Dispatchers.IO) {
            launch {
                // Sync as soon as the connection changes (setup finished, signed out, ...).
                ConnectionStore.flow(app).distinctUntilChanged().collect {
                    token = null
                    kicks.trySend(Unit)
                }
            }
            while (true) {
                runCatching { syncNow(app) }.onFailure { Log.w(TAG, "sync failed", it) }
                withTimeoutOrNull(INTERVAL_MS) { kicks.receive() }
            }
        }
    }

    /** Ask for a sync soon (after saving a report, or from "Sync now"). */
    fun requestSync() {
        kicks.trySend(Unit)
    }

    /** Pulled reports from the team database (empty until the first sync). */
    fun remoteReports(context: Context): Collection<MatchData> {
        remote?.let { return it.values }
        val loaded = readRemote(context)
        remote = loaded
        return loaded.values
    }

    suspend fun syncNow(context: Context): SyncStatus = lock.withLock {
        withContext(Dispatchers.IO) { runSync(context) }.also { _status.value = it }
    }

    private suspend fun runSync(context: Context): SyncStatus {
        val local = loadAllMatchesLocally(context)
        val saved = ConnectionStore.current(context)
        val state = SyncState.load(context)
        if (saved == null || saved.mode == ServerMode.OFFLINE) {
            return SyncStatus(SyncStatus.State.OFFLINE, pending = local.size)
        }

        // Account sign-ins read their team (and database) from the auth service.
        val headers = mutableMapOf<String, String>()
        var conn: Connection = saved
        when (val auth = saved.auth) {
            CouchAuth.None -> Unit
            is CouchAuth.Basic -> headers["Authorization"] = Http.basic(auth.username, auth.password)
            is CouchAuth.Account -> {
                val access = try {
                    accessToken(context, saved, auth)
                } catch (e: HttpException) {
                    return failed(e, local.count { it.id !in state.syncedFor(saved.targetKey) }, state)
                }
                conn = ConnectionStore.current(context) ?: return SyncStatus(SyncStatus.State.OFFLINE, pending = local.size)
                if (conn.db.isBlank()) {
                    return SyncStatus(SyncStatus.State.NEEDS_TEAM, pending = local.size, message = "Waiting to join a team")
                }
                headers["Authorization"] = "Bearer ${access.token}"
            }
        }
        val target = conn.targetKey
        if (state.target != target) {
            // A different database: everything uploads again (duplicates are skipped) and the old team's reports go.
            state.reset(target)
            if (remote.orEmpty().isNotEmpty() || remoteFile(context).exists()) {
                remote = emptyMap()
                remoteFile(context).delete()
                ScoutingRepository.invalidateMatches()
                _revision.update { it + 1 }
            }
        }
        _status.update { it.copy(state = SyncStatus.State.SYNCING, pending = local.count { r -> r.id !in state.synced }) }

        val dbUrl = "${conn.couchUrl.trimEnd('/')}/${Http.encode(conn.db)}"

        // Push: oldest first, stop at the first failure.
        var pushError: HttpException? = null
        for (report in local.sortedBy { it.timestamp }) {
            if (report.id in state.synced) continue
            try {
                val res = Http.request("PUT", "$dbUrl/${Http.encode(report.id)}", headers, Reports.toDocument(report).toString())
                if (res.ok || res.status == 409) {
                    state.synced += report.id
                } else {
                    pushError = Http.errorOf(res, "The server refused a report (HTTP ${res.status}).")
                    if (res.status == 401) token = null
                    break
                }
            } catch (e: HttpException) {
                pushError = e
                break
            }
        }
        state.save(context)
        val pending = local.count { it.id !in state.synced }
        if (pushError != null) return failed(pushError, pending, state)

        // Pull everything new since last time.
        return try {
            val res = Http.request("GET", "$dbUrl/_changes?include_docs=true&style=main_only&since=${Http.encode(state.since)}", headers, timeoutMs = 60_000)
            if (!res.ok) throw Http.errorOf(res, "Couldn't read the team's reports (HTTP ${res.status}).")
            val json = res.json()
            val current = (remote ?: readRemote(context)).toMutableMap()
            val rows = json.optJSONArray("results") ?: JSONArray()
            var changed = false
            for (i in 0 until rows.length()) {
                val row = rows.getJSONObject(i)
                val id = row.optString("id")
                val report = if (row.optBoolean("deleted")) null else row.optJSONObject("doc")?.let(Reports::fromDocument)
                if (report != null) {
                    if (current[id] != report) changed = true
                    current[id] = report
                } else if (current.remove(id) != null) {
                    changed = true
                }
            }
            state.since = json.opt("last_seq")?.toString() ?: state.since
            if (changed) {
                writeRemote(context, current)
                remote = current
                ScoutingRepository.invalidateMatches()
                _revision.update { it + 1 }
            }
            state.lastSync = System.currentTimeMillis()
            state.save(context)
            SyncStatus(SyncStatus.State.SYNCED, pending = 0, lastSync = state.lastSync, teamReports = current.size)
        } catch (e: HttpException) {
            failed(e, 0, state)
        }
    }

    private fun failed(e: HttpException, pending: Int, state: SyncState? = null) = SyncStatus(
        SyncStatus.State.ERROR,
        pending = pending,
        lastSync = state?.lastSync,
        message = when (e.status) {
            401 -> "The server didn't accept this tablet's sign-in. Sign in again in Settings."
            403 -> "This login can't add reports to the team database."
            else -> e.message
        },
        teamReports = remote?.size ?: 0,
    )

    /** A valid access token, refreshing it (and the saved team) through the auth service when needed. */
    private suspend fun accessToken(context: Context, conn: Connection, auth: CouchAuth.Account): AccessToken {
        token?.takeIf { it.expiresAt - System.currentTimeMillis() > 60_000 }?.let { return it }
        val (fresh, me) = CloudAuth(auth.authUrl).refresh(auth.refreshToken)
        token = fresh
        val team = me.team
        val updated = conn.copy(
            db = team?.db.orEmpty(),
            teamNumber = team?.number?.toString() ?: conn.teamNumber,
            teamName = team?.name ?: conn.teamName,
            accountName = me.name,
            accountEmail = me.email,
        )
        if (updated != conn) ConnectionStore.save(context, updated)
        return fresh
    }

    /** Signs out of a cloud account on this tablet and forgets pulled reports. */
    suspend fun forget(context: Context) {
        lock.withLock {
            token = null
            remote = emptyMap()
            withContext(Dispatchers.IO) {
                File(context.filesDir, "sync").deleteRecursively()
            }
            ScoutingRepository.invalidateMatches()
            _revision.update { it + 1 }
            _status.value = SyncStatus()
        }
    }

    private fun remoteFile(context: Context) = File(File(context.filesDir, "sync"), "team-reports.json")

    private fun readRemote(context: Context): Map<String, MatchData> {
        val file = remoteFile(context)
        if (!file.exists()) return emptyMap()
        return runCatching {
            val json = JSONObject(file.readText())
            json.keys().asSequence().mapNotNull { id -> Reports.fromDocument(json.getJSONObject(id))?.let { id to it } }.toMap()
        }.getOrElse { emptyMap() }
    }

    private fun writeRemote(context: Context, reports: Map<String, MatchData>) {
        val json = JSONObject()
        reports.forEach { (id, r) -> json.put(id, JSONObject(r.toJsonString()).put("_id", id)) }
        atomicWrite(remoteFile(context), json.toString())
    }
}

/** What has been uploaded to (and pulled from) which database. */
private class SyncState(var target: String, var since: String, val synced: MutableSet<String>, var lastSync: Long?) {
    fun syncedFor(key: String): Set<String> = if (key == target) synced else emptySet()

    fun reset(newTarget: String) {
        target = newTarget
        since = "0"
        synced.clear()
        lastSync = null
    }

    fun save(context: Context) {
        val json = JSONObject()
            .put("target", target)
            .put("since", since)
            .put("synced", JSONArray(synced.toList()))
            .put("lastSync", lastSync ?: 0L)
        atomicWrite(file(context), json.toString())
    }

    companion object {
        private fun file(context: Context) = File(File(context.filesDir, "sync"), "state.json")

        fun load(context: Context): SyncState = runCatching {
            val json = JSONObject(file(context).readText())
            val arr = json.optJSONArray("synced") ?: JSONArray()
            SyncState(
                json.optString("target"),
                json.optString("since", "0"),
                (0 until arr.length()).map { arr.getString(it) }.toMutableSet(),
                json.optLong("lastSync").takeIf { it > 0 },
            )
        }.getOrElse { SyncState("", "0", mutableSetOf(), null) }
    }
}

private fun atomicWrite(file: File, text: String) {
    file.parentFile?.mkdirs()
    val tmp = File(file.parentFile, ".${file.name}.tmp")
    tmp.writeText(text)
    if (!tmp.renameTo(file)) {
        file.writeText(text)
        tmp.delete()
    }
}
