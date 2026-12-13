package org.chatfieldrobotics.scouting.data

import android.content.Context
import android.util.Log
import androidx.annotation.VisibleForTesting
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
import androidx.datastore.preferences.core.edit
import kotlinx.coroutines.flow.first
import org.chatfieldrobotics.scouting.MATCH_SCOUTING_MODE
import org.chatfieldrobotics.scouting.MatchData
import org.chatfieldrobotics.scouting.ScoutingRepository
import org.chatfieldrobotics.scouting.dataStore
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
    /** Match reports from the rest of the team, held in memory while the app runs. */
    val teamReports: Int = 0,
) {
    enum class State { IDLE, SYNCING, SYNCED, ERROR, OFFLINE, NEEDS_TEAM }
}

/**
 * Two-way sync with the team database. This tablet's own match and pit
 * reports are written to its storage first; this uploads the ones the server
 * hasn't seen (one PUT per report, so it works through the self-hosted
 * dashboard proxy too). Everything else (teammates' reports, Parallax's AI
 * results, the event roster and the team's settings) is pulled into memory
 * only and never written to the tablet, so a tablet holds just what its own
 * scout gathered. Runs while the app is open: on start, after each save, and
 * every minute; each launch pulls the team's data again from the start.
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

    /** What the rest of the team has, by document id. Memory only. */
    private data class Remote(
        val matches: Map<String, MatchData> = emptyMap(),
        val pits: Map<String, PitReport> = emptyMap(),
        val ai: Map<String, AiStats> = emptyMap(),
        val rosters: Map<String, EventRoster> = emptyMap(),
    )

    @Volatile private var remote = Remote()

    /** Where the changes feed left off, for this run of the app only. */
    private var since = "0"

    private val _mode = MutableStateFlow(MatchScoutingMode.BOTH)

    /** Who scouts matches, from the team settings (cached so it's right before the first sync). */
    val mode: StateFlow<MatchScoutingMode> = _mode.asStateFlow()

    /** Starts the background loop (idempotent). */
    fun start(context: Context, scope: CoroutineScope) {
        if (loop?.isActive == true) return
        val app = context.applicationContext
        loop = scope.launch(Dispatchers.IO) {
            // Older builds kept the team's reports on disk; tablets now keep only their own.
            File(File(app.filesDir, "sync"), "team-reports.json").delete()
            runCatching { app.dataStore.data.first()[MATCH_SCOUTING_MODE] }.getOrNull()?.let { _mode.value = MatchScoutingMode.fromWire(it) }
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

    /** Screenshots and tests: act as if a sync brought these in. */
    @VisibleForTesting
    internal fun seedForTest(mode: MatchScoutingMode, ai: Map<String, AiStats> = emptyMap(), rosters: Map<String, EventRoster> = emptyMap()) {
        _mode.value = mode
        remote = remote.copy(ai = ai, rosters = rosters)
        ScoutingRepository.invalidateMatches()
        _revision.update { it + 1 }
    }

    /** Ask for a sync soon (after saving a report, or from "Sync now"). */
    fun requestSync() {
        kicks.trySend(Unit)
    }

    /** Teammates' match reports (empty until the first sync of this run). */
    fun remoteReports(): Collection<MatchData> = remote.matches.values

    /** Teammates' pit reports. */
    fun remotePits(): Collection<PitReport> = remote.pits.values

    /** Parallax results for every team, all events. */
    fun aiStats(): Collection<AiStats> = remote.ai.values

    /** Event team lists reported by GPU machines. */
    fun rosters(): Collection<EventRoster> = remote.rosters.values

    suspend fun syncNow(context: Context): SyncStatus = lock.withLock {
        withContext(Dispatchers.IO) { runSync(context) }.also { _status.value = it }
    }

    private suspend fun runSync(context: Context): SyncStatus {
        val localMatches = loadAllMatchesLocally(context)
        val localPits = PitStore.loadAll(context)
        // Everything this tablet scouted, as (id, document) pairs, oldest first.
        val local: List<Pair<String, () -> JSONObject>> =
            (localMatches.map { Triple(it.id, it.timestamp) { Reports.toDocument(it) } } + localPits.map { Triple(it.id, it.timestamp) { it.toDocument() } })
                .sortedBy { it.second }
                .map { it.first to it.third }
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
                    return failed(e, local.count { it.first !in state.syncedFor(saved.targetKey) }, state)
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
            since = "0"
            if (remote != Remote()) {
                remote = Remote()
                ScoutingRepository.invalidateMatches()
                _revision.update { it + 1 }
            }
        }
        _status.update { it.copy(state = SyncStatus.State.SYNCING, pending = local.count { r -> r.first !in state.synced }) }

        val dbUrl = "${conn.couchUrl.trimEnd('/')}/${Http.encode(conn.db)}"

        // Push: oldest first, stop at the first failure.
        var pushError: HttpException? = null
        for ((id, document) in local) {
            if (id in state.synced) continue
            try {
                val res = Http.request("PUT", "$dbUrl/${Http.encode(id)}", headers, document().toString())
                if (res.ok || res.status == 409) {
                    state.synced += id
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
        val pending = local.count { it.first !in state.synced }
        if (pushError != null) return failed(pushError, pending, state)

        // Pull everything new since last time (from the start on each launch).
        return try {
            val res = Http.request("GET", "$dbUrl/_changes?include_docs=true&style=main_only&since=${Http.encode(since)}", headers, timeoutMs = 60_000)
            if (!res.ok) throw Http.errorOf(res, "Couldn't read the team's reports (HTTP ${res.status}).")
            val json = res.json()
            val pulled = applyChanges(remote, json.optJSONArray("results") ?: JSONArray())
            since = json.opt("last_seq")?.toString() ?: since
            pulled.mode?.let { setMode(context, it) }
            if (pulled.remote != remote) {
                // Reports, pits and AI results feed the screens; GPU heartbeats only matter for the roster.
                val screensChanged = pulled.remote.copy(rosters = remote.rosters) != remote ||
                    TeamData.roster(pulled.remote.rosters.values) != TeamData.roster(remote.rosters.values)
                remote = pulled.remote
                if (screensChanged) {
                    ScoutingRepository.invalidateMatches()
                    _revision.update { it + 1 }
                }
            }
            state.lastSync = System.currentTimeMillis()
            state.save(context)
            SyncStatus(SyncStatus.State.SYNCED, pending = 0, lastSync = state.lastSync, teamReports = remote.matches.size)
        } catch (e: HttpException) {
            failed(e, 0, state)
        }
    }

    private class Pulled(val remote: Remote, val mode: MatchScoutingMode?)

    /** Folds a page of the changes feed into what we hold. */
    private fun applyChanges(start: Remote, rows: JSONArray): Pulled {
        val matches = start.matches.toMutableMap()
        val pits = start.pits.toMutableMap()
        val ai = start.ai.toMutableMap()
        val rosters = start.rosters.toMutableMap()
        var mode: MatchScoutingMode? = null
        for (i in 0 until rows.length()) {
            val row = rows.getJSONObject(i)
            val id = row.optString("id")
            matches.remove(id); pits.remove(id); ai.remove(id); rosters.remove(id)
            if (row.optBoolean("deleted")) {
                if (id == SETTINGS_ID) mode = MatchScoutingMode.BOTH
                continue
            }
            val doc = row.optJSONObject("doc") ?: continue
            val settings = settingsModeOf(doc)
            if (settings != null) {
                mode = settings
                continue
            }
            val match = Reports.fromDocument(doc)
            val pit = if (match == null) PitReport.fromDocument(doc) else null
            val stats = if (match == null && pit == null) AiStats.fromDocument(doc) else null
            val roster = if (match == null && pit == null && stats == null) EventRoster.fromDocument(doc) else null
            match?.let { matches[id] = it }
            pit?.let { pits[id] = it }
            stats?.let { ai[id] = it }
            roster?.let { rosters[id] = it }
        }
        return Pulled(Remote(matches, pits, ai, rosters), mode)
    }

    private suspend fun setMode(context: Context, mode: MatchScoutingMode) {
        if (_mode.value == mode) return
        _mode.value = mode
        runCatching { context.dataStore.edit { it[MATCH_SCOUTING_MODE] = mode.wire } }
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
        teamReports = remote.matches.size,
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
            remote = Remote()
            since = "0"
            withContext(Dispatchers.IO) {
                File(context.filesDir, "sync").deleteRecursively()
            }
            ScoutingRepository.invalidateMatches()
            _revision.update { it + 1 }
            _status.value = SyncStatus()
        }
    }
}

/** What has been uploaded to which database. */
private class SyncState(var target: String, val synced: MutableSet<String>, var lastSync: Long?) {
    fun syncedFor(key: String): Set<String> = if (key == target) synced else emptySet()

    fun reset(newTarget: String) {
        target = newTarget
        synced.clear()
        lastSync = null
    }

    fun save(context: Context) {
        val json = JSONObject()
            .put("target", target)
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
                (0 until arr.length()).map { arr.getString(it) }.toMutableSet(),
                json.optLong("lastSync").takeIf { it > 0 },
            )
        }.getOrElse { SyncState("", mutableSetOf(), null) }
    }
}

internal fun atomicWrite(file: File, text: String) {
    file.parentFile?.mkdirs()
    val tmp = File(file.parentFile, ".${file.name}.tmp")
    tmp.writeText(text)
    if (!tmp.renameTo(file)) {
        file.writeText(text)
        tmp.delete()
    }
}
