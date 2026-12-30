package org.chatfieldrobotics.scouting.data

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.util.Log
import android.util.LruCache
import androidx.core.content.ContextCompat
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
import org.chatfieldrobotics.scouting.Draft
import org.chatfieldrobotics.scouting.MATCH_SCOUTING_MODE
import org.chatfieldrobotics.scouting.MatchData
import org.chatfieldrobotics.scouting.ScoutingRepository
import org.chatfieldrobotics.scouting.dataStore
import org.chatfieldrobotics.scouting.loadAllMatchesLocally
import org.chatfieldrobotics.scouting.rewriteMatchLocally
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
    /** Synced through the USB cable to a self-hosted server's computer (see [UsbLink]). */
    val overUsb: Boolean = false,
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
 * scout gathered. Runs while the app is open: on start, after each save, when
 * a cable is plugged in or out, and every minute; each launch pulls the team's
 * data again from the start.
 *
 * Self-hosted and offline tablets also sync over USB: plugged into the server
 * computer, the server's USB sync gives them a tunnel to the database
 * ([UsbLink]), which is used ahead of the network.
 */
object SyncEngine {
    private const val TAG = "ScoutingSync"
    private const val INTERVAL_MS = 60_000L

    /** After plugging in, how often and for how long to look for the USB tunnel. */
    private const val CABLE_CHECK_MS = 4_000L
    private const val CABLE_WATCH_MS = 45_000L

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
        val active: String = "",
        val plans: Map<String,String> = emptyMap(),
        val matches: Map<String, MatchData> = emptyMap(),
        val pits: Map<String, PitReport> = emptyMap(),
        /** Reports taken out on the dashboard: this tablet's own copies of them don't count either. */
        val removed: Set<String> = emptySet(),
        val ai: Map<String, AiStats> = emptyMap(),
        val rosters: Map<String, EventRoster> = emptyMap(),
    )

    @Volatile private var remote = Remote()

    /** Where the changes feed left off ("0": pull everything), for this run of the app only. */
    private var since = "0"

    /** The database [since] and the pulled data are from. */
    private var route: String? = null

    /** The event the pulled data is for. */
    private var pulledEvent = ""

    /** Off for a server that only allows plain reads (a self-hosted dashboard's proxy from before this): those send everything. */
    private var filtered = true

    /** Where the last sync read the team's data, for photos. */
    private class Source(val dbUrl: String, val headers: Map<String, String>)
    @Volatile private var source: Source? = null

    /** The last few robot photos looked at, by pit report id ("": it has none). */
    private val photos = LruCache<String, String>(12)

    private val _plan = MutableStateFlow(EventPlan())
    val plan = _plan.asStateFlow()

    private fun installPlan(next: EventPlan) {
        if (_plan.value == next) return
        _plan.value = next
        ScoutingRepository.invalidateRegistry()
        ScoutingRepository.invalidateMatches()
        _revision.update { it + 1 }
    }

    private val _mode = MutableStateFlow(MatchScoutingMode.BOTH)

    /** Who scouts matches, from the team settings (cached so it's right before the first sync). */
    val mode: StateFlow<MatchScoutingMode> = _mode.asStateFlow()

    /** Starts the background loop (idempotent). */
    fun start(context: Context, scope: CoroutineScope) {
        if (loop?.isActive == true) return
        val app = context.applicationContext
        loop = scope.launch(Dispatchers.IO) {
            ConnectionStore.current(app)?.let { installPlan(EventCache.restore(app, it.targetKey)) }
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
            watchCable(app)
            while (true) {
                runCatching { syncNow(app) }.onFailure { Log.w(TAG, "sync failed", it) }
                // Just plugged in: the server's USB sync opens the tunnel a few seconds later
                // (longer if someone has to tap Allow), so look again soon.
                val justPlugged = System.currentTimeMillis() - pluggedAt < CABLE_WATCH_MS && !_status.value.overUsb
                withTimeoutOrNull(if (justPlugged) CABLE_CHECK_MS else INTERVAL_MS) { kicks.receive() }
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

    @Volatile private var pluggedAt = 0L
    private var cableWatched = false

    /** Syncs when a cable goes in (maybe the server computer's) or comes out (back to the network). */
    private fun watchCable(app: Context) {
        if (cableWatched) return
        cableWatched = true
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                pluggedAt = if (intent.action == Intent.ACTION_POWER_CONNECTED) System.currentTimeMillis() else 0L
                kicks.trySend(Unit)
            }
        }
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_POWER_CONNECTED)
            addAction(Intent.ACTION_POWER_DISCONNECTED)
        }
        runCatching { ContextCompat.registerReceiver(app, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED) }
            .onFailure { Log.w(TAG, "can't watch the USB cable", it) }
    }

    /** Ask for a sync soon (after saving a report, or from "Sync now"). */
    fun requestSync() {
        kicks.trySend(Unit)
    }

    /** Teammates' match reports (empty until the first sync of this run). */
    fun remoteReports(): Collection<MatchData> = remote.matches.values

    /** Teammates' pit reports. */
    fun remotePits(): Collection<PitReport> = remote.pits.values

    /** The report in the team database to load [report]'s photo from. Null when it's in the report, or it's this tablet's own without one. */
    fun photoSource(report: PitReport): String? = when {
        report.photo.isNotEmpty() -> null
        report.photoFrom.isNotEmpty() -> report.photoFrom
        else -> report.id.takeIf { it in remote.pits }
    }

    /** The robot photo with pit report [id] in the team database ("" if it has none). Fails with an [HttpException] when that can't be reached. */
    suspend fun photo(context: Context, id: String): String {
        photos.get(id)?.let { return it }
        var from = source ?: throw HttpException("Not connected to the team's server.", null)
        var res = Http.request("GET", "${from.dbUrl}/${Http.encode(id)}", from.headers, timeoutMs = 30_000)
        if (res.status == 401 || res.status == 403) {
            // The sign-in ran out since the last sync: that renews it.
            syncNow(context)
            from = source ?: from
            res = Http.request("GET", "${from.dbUrl}/${Http.encode(id)}", from.headers, timeoutMs = 30_000)
        }
        if (!res.ok && res.status != 404) throw Http.errorOf(res, "Couldn't load the photo (HTTP ${res.status}).")
        // Not there yet: a report still waiting to upload, so don't remember it.
        if (res.status == 404) return ""
        return res.json().optString("photo").also { photos.put(id, it) }
    }

    /** The photo with pit report [id] if it was just looked at. */
    fun photoSnapshot(id: String): String? = photos.get(id)

    /** Ids of match and pit reports an admin removed on the dashboard. */
    fun removedReports(): Set<String> = remote.removed

    /** Parallax results for every team, all events. */
    fun aiStats(): Collection<AiStats> = remote.ai.values.filter { plan.value.event.isBlank() || it.event == plan.value.event }

    /** Event team lists reported by GPU machines. */
    fun rosters(): Collection<EventRoster> {
        val active = plan.value
        return if (active.roster.isNotEmpty()) listOf(EventRoster(active.event, active.roster, 0))
        else remote.rosters.values.filter { active.event.isBlank() || it.event == active.event }
    }

    /** Guards the tablet's report files, fixes and upload record, without waiting for a sync. */
    private val fixLock = Mutex()

    /**
     * Rewrites this tablet's copy of [match] (same id) after [by] fixed it, and records the fix,
     * so the next sync sends what changed from [before] over the server's copy.
     */
    suspend fun fix(context: Context, match: MatchData, before: MatchData, by: String): Boolean {
        val done = fixLock.withLock {
            withContext(Dispatchers.IO) {
                if (!rewriteMatchLocally(context, match)) return@withContext false
                Corrections.add(context, match.id, Corrections.Fix(by, System.currentTimeMillis(), Corrections.before(before)))
                val state = SyncState.load(context)
                state.forget(match.id)
                state.save(context)
                true
            }
        }
        if (done) ScoutingRepository.onReportSaved(match, fixed = true)
        return done
    }

    /** Saves [state], first undoing uploads of reports fixed since [since], so a fix made mid-sync still goes up. */
    private suspend fun saveState(context: Context, state: SyncState, since: Long) = fixLock.withLock {
        Corrections.load(context).forEach { (id, fixes) -> if (fixes.any { it.at >= since }) state.forget(id) }
        state.save(context)
    }

    /** Sends [id]'s fixes oldest first, crossing each off as the server takes it. False: try the rest next sync. */
    private suspend fun sendFixes(context: Context, id: String, url: String, headers: Map<String, String>, local: JSONObject, fixes: List<Corrections.Fix>): Boolean {
        for (fix in fixes) {
            if (!sendFix(url, headers, local, fix)) return false
            fixLock.withLock { Corrections.done(context, id, fix.at) }
        }
        return true
    }

    suspend fun syncNow(context: Context): SyncStatus = lock.withLock {
        withContext(Dispatchers.IO) { runSync(context) }.also { _status.value = it }
    }

    private suspend fun runSync(context: Context): SyncStatus {
        val started = System.currentTimeMillis()
        // Read before the reports: a fix saved after this goes up on the next sync, never with an older copy.
        val fixes = fixLock.withLock { Corrections.load(context) }
        val localMatches = loadAllMatchesLocally(context)
        val localPits = PitStore.loadAll(context)
        // Everything this tablet scouted, as (id, document) pairs, oldest first.
        var local: List<Pair<String, () -> JSONObject>> =
            (localMatches.map { Triple(it.id, it.timestamp) { Reports.toDocument(it) } } + localPits.map { Triple(it.id, it.timestamp) { it.toDocument() } })
                .sortedBy { it.second }
                .map { it.first to it.third }
        val saved = ConnectionStore.current(context) ?: return SyncStatus(SyncStatus.State.OFFLINE, pending = local.size)
        val state = SyncState.load(context)
        // Plugged into a self-hosted server's computer: sync over the cable, ahead of the network.
        val usb = saved.mode != ServerMode.CLOUD && UsbLink.reachable()
        if (!usb && saved.mode == ServerMode.OFFLINE) {
            val copied = state.of(UsbLink.targetKey)
            return SyncStatus(
                SyncStatus.State.OFFLINE,
                pending = local.count { it.first !in copied.synced },
                lastSync = copied.lastSync,
                teamReports = remote.matches.size,
            )
        }

        // Account sign-ins read their team (and database) from the auth service.
        val headers = mutableMapOf<String, String>()
        var conn: Connection = if (usb) UsbLink.connection else saved
        when (val auth = conn.auth) {
            CouchAuth.None -> Unit
            is CouchAuth.Basic -> headers["Authorization"] = Http.basic(auth.username, auth.password)
            is CouchAuth.Account -> {
                val access = try {
                    accessToken(context, saved, auth)
                } catch (e: HttpException) {
                    val target = state.of(saved.targetKey)
                    return failed(e, local.count { it.first !in target.synced }, target.lastSync)
                }
                conn = ConnectionStore.current(context) ?: return SyncStatus(SyncStatus.State.OFFLINE, pending = local.size)
                if (conn.db.isBlank()) {
                    // The token says which team it's for: ask again next time, so an approval shows up within a sync.
                    token = null
                    return SyncStatus(SyncStatus.State.NEEDS_TEAM, pending = local.size, message = "Waiting to join a team")
                }
                headers["Authorization"] = "Bearer ${access.token}"
            }
        }
        // Each report belongs to the team (or self-hosted server) it was first synced or signed out under, and
        // goes only there: a tablet passed to another team doesn't hand it the first team's reports.
        local = withContext(Dispatchers.IO) { ReportOwners.claimAndFilter(context, local, ReportOwners.keyFor(saved.mode, conn.db)) }
        // What's been uploaded is kept per database: another one gets everything (duplicates are skipped).
        val target = state.of(conn.targetKey)
        if (route != conn.targetKey) {
            // Another database, or the same server over the cable instead of the network: pull it all again.
            // A different team's reports go now; between the cable and the network they stay until the pull replaces them.
            val sameServer = usb || route == UsbLink.targetKey
            route = conn.targetKey
            since = "0"
            filtered = true
            source = null
            if (!sameServer) photos.evictAll()
            if (!sameServer) installPlan(EventCache.restore(context, conn.targetKey))
            if (!sameServer && remote != Remote()) {
                remote = Remote()
                ScoutingRepository.invalidateMatches()
                _revision.update { it + 1 }
            }
        }
        state.use(conn.targetKey)
        // A self-hosted server over the network is the same one as over USB: a report copied either way is there.
        val viaCable = state.of(UsbLink.targetKey)
        fun waiting() = local.count { it.first !in target.synced && (saved.mode == ServerMode.CLOUD || it.first !in viaCable.synced) }
        fun failure(e: HttpException): SyncStatus =
            if (!usb && saved.mode == ServerMode.SELF_HOSTED && e.status == null && viaCable.lastSync != null) {
                // No Wi-Fi to the server (as at most events), but this tablet syncs over USB: nothing's wrong.
                SyncStatus(
                    SyncStatus.State.OFFLINE,
                    pending = waiting(),
                    lastSync = listOfNotNull(viaCable.lastSync, target.lastSync).max(),
                    message = "The server isn't reachable over Wi-Fi. Plug the tablet into the server computer to sync over USB.",
                    teamReports = remote.matches.size,
                )
            } else {
                failed(e, waiting(), target.lastSync, usb)
            }
        _status.update { it.copy(state = SyncStatus.State.SYNCING, pending = waiting(), overUsb = usb) }

        val dbUrl = "${conn.couchUrl.trimEnd('/')}/${Http.encode(conn.db)}"
        source = Source(dbUrl, headers.toMap())

        // Push: oldest first. Stop at the first failure, unless the server refused just that
        // report: then the rest still go, and that one is tried again next time.
        var pushError: HttpException? = null
        var refused: HttpException? = null
        for ((id, document) in local) {
            if (id in target.synced) continue
            try {
                val url = "$dbUrl/${Http.encode(id)}"
                val body = document()
                withPhoto(body, dbUrl, headers)
                val res = Http.request("PUT", url, headers, body.toString())
                // It got there by QR code, which carries a small photo, or as a file over USB, which can't bring a kept one along.
                if (res.status == 409 && body.optString("photo").isNotEmpty() && !addPhoto(url, headers, body.optString("photo"))) continue
                val fix = fixes[id]?.lastOrNull()
                // A fixed report is already there: send each fix over it, unless someone changed it meanwhile.
                if (res.status == 409 && fix != null) {
                    val sent = try {
                        sendFixes(context, id, url, headers, document(), fixes[id].orEmpty())
                    } catch (e: HttpException) {
                        if (!refusedOnlyThisReport(e.status)) throw e
                        refused = refused ?: e
                        continue
                    }
                    if (!sent) continue
                }
                // Only CouchDB's {"ok": true} counts: a Wi-Fi sign-in page also answers 200.
                if (res.savedDocument || res.status == 409) {
                    if (fix != null) fixLock.withLock { Corrections.done(context, id, fix.at) }
                    target.synced += id
                } else {
                    val err = if (res.ok) HttpException(HttpResponse.NOT_JSON, null)
                    else Http.errorOf(res, "The server refused a report (HTTP ${res.status}).")
                    if (res.status == 401 || res.status == 403) token = null
                    if (refusedOnlyThisReport(res.status)) {
                        refused = refused ?: err
                    } else {
                        pushError = err
                        break
                    }
                }
            } catch (e: HttpException) {
                pushError = e
                break
            }
        }
        saveState(context, state, started)
        if (pushError != null) return failure(pushError)

        // Pull everything new since last time (from the start on each launch).
        return try {
            // Which event to ask for. Nothing is pulled yet, so read it first.
            var event = if (since == "0") activeEvent(dbUrl, headers) else pulledEvent
            var (pulled, seq) = pull(dbUrl, headers, since, event)
            if (pulled.remote.active != event) {
                // The team moved to another event: get that one's reports.
                event = pulled.remote.active
                pull(dbUrl, headers, "0", event).let { pulled = it.first; seq = it.second }
            }
            since = seq
            pulledEvent = event
            pulled.mode?.let { setMode(context, it) }
            if (pulled.remote != remote || plan.value.event != pulled.remote.active) {
                // Reports, pits and AI results feed the screens; GPU heartbeats only matter for the roster.
                val screensChanged = pulled.remote.copy(rosters = remote.rosters) != remote ||
                    TeamData.roster(pulled.remote.rosters.values) != TeamData.roster(remote.rosters.values)
                if (remote.active != pulled.remote.active || remote.plans != pulled.remote.plans || plan.value.event != pulled.remote.active) {
                    val key = pulled.remote.active
                    val doc = pulled.remote.plans[key]
                    EventCache.save(context, saved.targetKey, key, doc)
                    installPlan(EventPlan.parse(key, doc?.let { JSONObject(it) }))
                }
                remote = pulled.remote
                if (screensChanged) {
                    ScoutingRepository.invalidateMatches()
                    _revision.update { it + 1 }
                }
            }
            target.lastSync = System.currentTimeMillis()
            saveState(context, state, started)
            // A failed status update must never cause reports to be retried.
            runCatching { EventCache.heartbeat(context, dbUrl, headers, plan.value, waiting()) }
                .onFailure { Log.w(TAG, "Tablet status unavailable", it) }
            // Everything else went; the refused report still waits, and says why.
            refused?.let { return failure(it) }
            SyncStatus(SyncStatus.State.SYNCED, pending = 0, lastSync = target.lastSync, teamReports = remote.matches.size, overUsb = usb)
        } catch (e: HttpException) {
            failure(e)
        }
    }

    /** Reads what changed after [from] ("0": everything) for [event], and where that leaves the feed. */
    private suspend fun pull(dbUrl: String, headers: Map<String, String>, from: String, event: String): Pair<Pulled, String> {
        val feed = "$dbUrl/_changes?include_docs=true&style=main_only&since=${Http.encode(from)}"
        var res = if (filtered) Http.request("POST", "$feed&filter=_selector", headers, TeamFeed.query(event, deleted = from != "0"), timeoutMs = 60_000) else null
        if (res == null || res.status == 403 || res.status == 404 || res.status == 405) {
            val plain = Http.request("GET", feed, headers, timeoutMs = 60_000)
            // It can be read, only not this way: don't try again on every sync.
            if (plain.ok) filtered = false
            res = plain
        }
        if (!res.ok) {
            if (res.status == 401 || res.status == 403) token = null
            throw Http.errorOf(res, "Couldn't read the team's reports (HTTP ${res.status}).")
        }
        val json = res.json()
        // From the start, the feed is everything there is: build on nothing, so anything gone from it goes here too.
        val pulled = applyChanges(if (from == "0") Remote() else remote, json.optJSONArray("results") ?: JSONArray())
            .let { if (from == "0" && it.mode == null) Pulled(it.remote, MatchScoutingMode.BOTH) else it } // no team settings
        return pulled to (json.opt("last_seq")?.toString() ?: from)
    }

    /** The team's active event from its settings ("" when there's none). */
    private suspend fun activeEvent(dbUrl: String, headers: Map<String, String>): String {
        val res = Http.request("GET", "$dbUrl/$SETTINGS_ID", headers)
        if (res.ok) return res.json().optString("activeEvent")
        if (res.status == 404) return ""
        if (res.status == 401 || res.status == 403) token = null
        throw Http.errorOf(res, "Couldn't read the team's settings (HTTP ${res.status}).")
    }

    private class Pulled(val remote: Remote, val mode: MatchScoutingMode?)

    /** Folds a page of the changes feed into what we hold. */
    private fun applyChanges(start: Remote, rows: JSONArray): Pulled {
        var active = start.active
        val plans = start.plans.toMutableMap()
        val matches = start.matches.toMutableMap()
        val pits = start.pits.toMutableMap()
        val removed = start.removed.toMutableSet()
        val ai = start.ai.toMutableMap()
        val rosters = start.rosters.toMutableMap()
        var mode: MatchScoutingMode? = null
        for (i in 0 until rows.length()) {
            val row = rows.getJSONObject(i)
            val id = row.optString("id")
            photos.remove(id)
            matches.remove(id); pits.remove(id); removed.remove(id); ai.remove(id); rosters.remove(id)
            if (id.startsWith("event-")) plans.remove(id.removePrefix("event-"))
            if (id == SETTINGS_ID) active = ""
            if (row.optBoolean("deleted")) {
                if (id == SETTINGS_ID) mode = MatchScoutingMode.BOTH
                continue
            }
            val doc = row.optJSONObject("doc") ?: continue
            if (doc.optString("type") == "event" && id == "event-" + doc.optString("event")) {
                plans[doc.getString("event")] = doc.toString()
                continue
            }
            if (Reports.isRemoved(doc)) {
                removed += id
                continue
            }
            val settings = settingsModeOf(doc)
            if (settings != null) {
                active = doc.optString("activeEvent")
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
        return Pulled(Remote(active, plans, matches, pits, removed, ai, rosters), mode)
    }

    private suspend fun setMode(context: Context, mode: MatchScoutingMode) {
        if (_mode.value == mode) return
        _mode.value = mode
        runCatching { context.dataStore.edit { it[MATCH_SCOUTING_MODE] = mode.wire } }
    }

    private fun failed(e: HttpException, pending: Int, lastSync: Long?, usb: Boolean = false) = SyncStatus(
        SyncStatus.State.ERROR,
        pending = pending,
        lastSync = lastSync,
        message = when {
            e.status == 401 -> "The server didn't accept this tablet's sign-in. Sign in again in Settings."
            e.status == 403 -> "This login can't add reports to the team database."
            usb && e.status == null -> "Lost the USB connection to the server. Check the cable and plug it back in."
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
            // Reports scouted under this account stay this team's, wherever the tablet signs in next.
            ConnectionStore.current(context)?.let { conn ->
                withContext(Dispatchers.IO) {
                    val ids = loadAllMatchesLocally(context).map { it.id } + PitStore.loadAll(context).map { it.id }
                    ReportOwners.claim(context, ids, ReportOwners.keyFor(conn.mode, conn.db))
                }
            }
            token = null
            remote = Remote()
            EventCache.save(context, "", "", null)
            Draft.clear(context)
            installPlan(EventPlan())
            since = "0"
            route = null
            source = null
            photos.evictAll()
            withContext(Dispatchers.IO) {
                File(context.filesDir, "sync").deleteRecursively()
            }
            ScoutingRepository.invalidateMatches()
            _revision.update { it + 1 }
            _status.value = SyncStatus()
        }
    }
}

/** What has been uploaded to which database (a few, most recently used first), and when each last synced. */
internal class SyncState(private val targets: MutableMap<String, Target>) {
    class Target(val synced: MutableSet<String> = mutableSetOf(), var lastSync: Long? = null)

    fun uploaded(id: String) = targets.values.any { id in it.synced }

    /** Uploads [id] again everywhere, after its scout fixed it. */
    fun forget(id: String) = targets.values.forEach { it.synced.remove(id) }

    /** Uploads to [key]; empty for a database this tablet hasn't synced with. */
    fun of(key: String): Target = targets[key] ?: Target().also { targets[key] = it }

    /** Marks [key] as the one in use, so it's kept when old ones are dropped. */
    fun use(key: String) {
        val target = of(key)
        targets.remove(key)
        val rest = targets.toMap()
        targets.clear()
        targets[key] = target
        targets.putAll(rest)
    }

    fun keys(): List<String> = targets.keys.toList()

    fun save(context: Context) = atomicWrite(file(context), toJson().toString())

    fun toJson(): JSONObject = JSONObject().put(
        "targets",
        JSONArray(targets.entries.take(MAX_TARGETS).map { (key, t) -> JSONObject().put("key", key).put("synced", JSONArray(t.synced.toList())).put("lastSync", t.lastSync ?: 0L) }),
    )

    companion object {
        /** The network server, the same one over USB, and a couple of others. */
        private const val MAX_TARGETS = 4

        private fun file(context: Context) = File(File(context.filesDir, "sync"), "state.json")

        fun load(context: Context): SyncState = runCatching { fromJson(JSONObject(file(context).readText())) }.getOrElse { SyncState(linkedMapOf()) }

        fun fromJson(json: JSONObject): SyncState {
            fun target(o: JSONObject): Target {
                val arr = o.optJSONArray("synced") ?: JSONArray()
                return Target((0 until arr.length()).map { arr.getString(it) }.toMutableSet(), o.optLong("lastSync").takeIf { it > 0 })
            }
            val targets = linkedMapOf<String, Target>()
            val saved = json.optJSONArray("targets")
            if (saved != null) {
                for (i in 0 until saved.length()) {
                    val o = saved.optJSONObject(i) ?: continue
                    o.optString("key").takeIf { it.isNotEmpty() }?.let { targets[it] = target(o) }
                }
            } else if (json.optString("target").isNotEmpty()) {
                targets[json.optString("target")] = target(json) // before tablets synced over USB: one database
            }
            return SyncState(targets)
        }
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

/**
 * [doc] as it goes to the server. A pit report started from an earlier visit while its photo couldn't be
 * loaded says where that photo is ([PitReport.photoFrom]), and gets it now.
 */
private suspend fun withPhoto(doc: JSONObject, dbUrl: String, headers: Map<String, String>) {
    val from = doc.remove("photoFrom")?.toString().orEmpty()
    if (from.isEmpty()) return
    val res = Http.request("GET", "$dbUrl/${Http.encode(from)}", headers, timeoutMs = 30_000)
    if (!res.ok && res.status != 404) throw Http.errorOf(res, "Couldn't read a pit photo (HTTP ${res.status}).")
    if (res.ok) res.json().optString("photo").takeIf { it.isNotEmpty() }?.let { doc.put("photo", it) }
}

/** Gives the server's copy of a pit report at [url] its [photo], unless it has one as good. False: someone changed it meanwhile, so try again next sync. */
private suspend fun addPhoto(url: String, headers: Map<String, String>, photo: String): Boolean {
    val current = Http.request("GET", url, headers, timeoutMs = 30_000)
    if (current.status == 404) return true
    if (!current.ok) throw Http.errorOf(current, "Couldn't read a pit report (HTTP ${current.status}).")
    val doc = current.json()
    if (doc.optString("type") != "pit" || doc.optString("photo").length >= photo.length) return true
    doc.remove("photoFrom")
    val res = Http.request("PUT", url, headers, doc.put("photo", photo).toString())
    if (res.savedDocument) return true
    if (res.status == 409) return false
    throw Http.errorOf(res, "The server refused a pit photo (HTTP ${res.status}).")
}

/** Puts [fix] over the server's copy at [url]. False: someone changed it since, so try again next sync. */
private suspend fun sendFix(url: String, headers: Map<String, String>, local: JSONObject, fix: Corrections.Fix): Boolean {
    val current = Http.request("GET", url, headers)
    if (current.status == 404) return true
    if (!current.ok) throw Http.errorOf(current, "Couldn't read a report to fix (HTTP ${current.status}).")
    val body = Corrections.patch(current.json(), local, fix) ?: return true
    val res = Http.request("PUT", url, headers, body.toString())
    if (res.savedDocument) return true
    if (res.status == 409) return false
    throw Http.errorOf(res, "The server refused a fixed report (HTTP ${res.status}).")
}

/** HTTP statuses about one report (malformed, too large), not the connection or the login. */
internal fun refusedOnlyThisReport(status: Int?): Boolean = status == 400 || status == 413 || status == 415

/**
 * Which team each report on this tablet belongs to (`cloud:<team database>`,
 * or `local` for a self-hosted server), so it uploads only there. A report is
 * claimed the first time the tablet syncs, or signs out, with it on board.
 * Kept outside the sync folder, which signing out clears.
 */
internal object ReportOwners {
    fun keyFor(mode: ServerMode, db: String): String = if (mode == ServerMode.CLOUD) "cloud:$db" else "local"

    private fun file(context: Context) = File(context.filesDir, "report-owners.json")

    private fun load(context: Context): MutableMap<String, String> = runCatching {
        val o = JSONObject(file(context).readText())
        o.keys().asSequence().associateWith { o.getString(it) }.toMutableMap()
    }.getOrElse { mutableMapOf() }

    private fun save(context: Context, owners: Map<String, String>) =
        atomicWrite(file(context), JSONObject(owners as Map<*, *>).toString())

    /** Gives [key] every report in [ids] nobody owns yet; forgets reports no longer on the tablet. */
    @VisibleForTesting
    internal fun claimInto(owners: MutableMap<String, String>, ids: Collection<String>, key: String): Boolean {
        val present = ids.toSet()
        var changed = owners.keys.retainAll(present)
        for (id in present) if (owners.putIfAbsent(id, key) == null) changed = true
        return changed
    }

    fun claim(context: Context, ids: Collection<String>, key: String) {
        val owners = load(context)
        if (claimInto(owners, ids, key)) save(context, owners)
    }

    /** Claims what's unowned for [key], then keeps only [key]'s reports. */
    fun <T> claimAndFilter(context: Context, local: List<Pair<String, T>>, key: String): List<Pair<String, T>> {
        val owners = load(context)
        if (claimInto(owners, local.map { it.first }, key)) save(context, owners)
        return local.filter { owners[it.first] == key }
    }
}
