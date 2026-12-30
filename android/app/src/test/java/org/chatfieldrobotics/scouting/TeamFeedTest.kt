package org.chatfieldrobotics.scouting

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.chatfieldrobotics.scouting.data.Connection
import org.chatfieldrobotics.scouting.data.ConnectionStore
import org.chatfieldrobotics.scouting.data.HttpException
import org.chatfieldrobotics.scouting.data.PitForm
import org.chatfieldrobotics.scouting.data.PitStore
import org.chatfieldrobotics.scouting.data.Reports
import org.chatfieldrobotics.scouting.data.ServerMode
import org.chatfieldrobotics.scouting.data.SyncEngine
import org.chatfieldrobotics.scouting.data.SyncStatus
import org.chatfieldrobotics.scouting.data.TeamFeed
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.net.InetSocketAddress
import java.net.URLDecoder

/** The tablet's sync against a small stand-in for CouchDB: what it asks for, and what it leaves on the server. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TeamFeedTest {
    private val context: Context get() = ApplicationProvider.getApplicationContext()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)

    /** The database, in the order it changed. A deleted document is a tombstone. */
    private val docs = LinkedHashMap<String, JSONObject>()
    private var seq = 0
    private val seqs = mutableMapOf<String, Int>()
    private val requests = mutableListOf<String>()
    private var sent = ""

    /** A self-hosted dashboard's proxy from before tablets asked this way: reads and single documents only. */
    private var readOnlyProxy = false

    private fun put(doc: JSONObject) {
        val id = doc.getString("_id")
        docs.remove(id)
        docs[id] = doc
        seqs[id] = ++seq
        doc.put("_rev", "$seq")
    }

    private fun put(id: String, vararg fields: Pair<String, Any>) = put(JSONObject().put("_id", id).apply { fields.forEach { (k, v) -> put(k, v) } })
    private fun delete(id: String) = put(id, "_deleted" to true)

    /** CouchDB's selector rules for what the tablet uses. A missing field only matches `$exists: false`. */
    private fun matches(selector: JSONObject, doc: JSONObject): Boolean = selector.keys().asSequence().all { key ->
        val want = selector.get(key)
        when {
            key == "\$or" -> (want as JSONArray).let { a -> (0 until a.length()).any { matches(a.getJSONObject(it), doc) } }
            key == "\$and" -> (want as JSONArray).let { a -> (0 until a.length()).all { matches(a.getJSONObject(it), doc) } }
            want is JSONObject && want.has("\$exists") -> doc.has(key) == want.getBoolean("\$exists")
            !doc.has(key) -> false
            want is JSONObject -> want.getJSONArray("\$in").let { a -> (0 until a.length()).any { a.get(it) == doc.get(key) } }
            else -> doc.get(key) == want
        }
    }

    private fun project(doc: JSONObject, fields: JSONArray) = JSONObject().apply {
        for (i in 0 until fields.length()) {
            val path = fields.getString(i).split(".")
            val value = doc.opt(path[0]) ?: continue
            if (path.size == 1) put(path[0], value)
            else (value as JSONObject).opt(path[1])?.let { put(path[0], (optJSONObject(path[0]) ?: JSONObject()).put(path[1], it)) }
        }
    }

    init {
        server.createContext("/") { ex ->
            val path = ex.requestURI.path.removePrefix("/scouting").removePrefix("/")
            val query = ex.requestURI.rawQuery.orEmpty().split("&").filter { "=" in it }.associate { it.substringBefore("=") to URLDecoder.decode(it.substringAfter("="), "UTF-8") }
            val body = ex.requestBody.readBytes().decodeToString()
            requests += "${ex.requestMethod} $path"
            val (status, answer) = when {
                path == "_changes" && ex.requestMethod == "POST" && readOnlyProxy -> 403 to "<html>403 Forbidden</html>"
                path == "_changes" -> {
                    val ask = if (ex.requestMethod == "POST") JSONObject(body) else null
                    val rows = docs.values.filter { seqs.getValue(it.getString("_id")) > query.getValue("since").toInt() && (ask == null || matches(ask.getJSONObject("selector"), it)) }.map {
                        JSONObject().put("id", it.getString("_id")).put("doc", if (ask == null) it else project(it, ask.getJSONArray("fields")))
                            .apply { if (it.has("_deleted")) put("deleted", true) }
                    }
                    sent = JSONArray(rows).toString()
                    200 to JSONObject().put("results", JSONArray(rows)).put("last_seq", seq.toString()).toString()
                }
                ex.requestMethod == "PUT" -> if (docs[path]?.getString("_rev") != JSONObject(body).opt("_rev")) 409 to """{"error":"conflict"}""" else {
                    put(JSONObject(body))
                    201 to """{"ok":true}"""
                }
                path in docs -> 200 to docs.getValue(path).toString()
                else -> 404 to """{"error":"not_found"}"""
            }
            val bytes = answer.toByteArray()
            ex.sendResponseHeaders(status, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        server.start()
    }

    @Before fun connect() = runBlocking {
        SyncEngine.forget(context)
        ConnectionStore.save(context, Connection(ServerMode.SELF_HOSTED, "http://127.0.0.1:${server.address.port}", "scouting", teamNumber = "9068"))
        put("team-settings", "activeEvent" to "2026now")
        for (event in listOf("2026now", "2025old")) {
            put("event-$event", "type" to "event", "event" to event, "roster" to JSONArray(listOf("254")))
            put("m-1-254-$event", "type" to "match", "event" to event, "matchNumber" to "1", "robotNumber" to "254", "timestamp" to 5L)
            put("p-254-$event", "type" to "pit", "event" to event, "team" to "254", "timestamp" to 5L, "drivetrain" to "Swerve", "photo" to PHOTO)
            put("ai-$event-254", "type" to "ai", "event" to event, "team" to "254", "summary" to JSONObject().put("cyclesTeleop", 3), "routines" to JSONArray(listOf("PATH")))
            put("ai-match-$event-1", "type" to "ai-match", "event" to event, "robots" to "PATH")
        }
        put("m-old", "matchNumber" to "3", "robotNumber" to "118", "timestamp" to 1L) // from before events, and types
        put("gpu-a", "type" to "gpu", "updatedAt" to 9L, "parallax" to JSONObject().put("event", "2026now").put("teams", JSONArray(listOf("254"))).put("jobs", "BIG"))
        put("tablet-a", "type" to "tablet")
    }

    @After fun stop() {
        runBlocking { SyncEngine.forget(context) }
        server.stop(0)
    }

    private fun sync() = runBlocking {
        SyncEngine.syncNow(context).also { assertEquals(it.message, SyncStatus.State.SYNCED, it.state) }
    }

    private fun reports() = SyncEngine.remoteReports().map { it.id }.toSet()

    @Test fun readsOnlyTheActiveEventWithoutPhotosOrPaths() {
        sync()
        assertEquals(setOf("m-1-254-2026now"), reports())
        assertEquals(listOf("Swerve"), SyncEngine.remotePits().map { it.drivetrain })
        assertEquals(listOf(3.0), SyncEngine.aiStats().map { it["cyclesTeleop"] })
        assertEquals("2026now", SyncEngine.plan.value.event)
        assertEquals(listOf("254"), SyncEngine.plan.value.roster)
        for (big in listOf(PHOTO, "PATH", "BIG", "2025old", "tablet-a")) assertFalse(big, big in sent)
    }

    @Test fun followsNewRemovedAndDeletedReports() {
        sync()
        put("m-2-118-x", "type" to "match", "event" to "2026now", "matchNumber" to "2", "robotNumber" to "118", "timestamp" to 6L)
        put("m-2-118-y", "type" to "match", "event" to "2025old", "matchNumber" to "2", "robotNumber" to "118", "timestamp" to 6L)
        delete("m-1-254-2026now")
        sync()
        assertEquals(setOf("m-2-118-x"), reports())
        put("m-2-118-x", "type" to "removed-match", "event" to "2026now", "matchNumber" to "2", "robotNumber" to "118")
        sync()
        assertEquals(emptySet<String>(), reports())
        assertEquals(setOf("m-2-118-x"), SyncEngine.removedReports())
    }

    @Test fun anotherActiveEventBringsItsReports() {
        sync()
        put("team-settings", "activeEvent" to "2025old")
        sync()
        assertEquals(setOf("m-1-254-2025old"), reports())
        assertEquals("2025old", SyncEngine.plan.value.event)
        assertEquals(listOf("254"), SyncEngine.plan.value.roster)
        // No event: the reports from before events, and the newest AI results.
        put("team-settings", "activeEvent" to "")
        sync()
        assertEquals(setOf("m-old"), reports())
        assertEquals(2, SyncEngine.aiStats().size)
    }

    @Test fun readsEverythingFromAServerThatCantPick() {
        readOnlyProxy = true
        sync()
        assertTrue("m-1-254-2026now" in reports())
        requests.clear()
        put("m-2-118-x", "type" to "match", "event" to "2026now", "matchNumber" to "2", "robotNumber" to "118", "timestamp" to 6L)
        sync()
        assertTrue("m-2-118-x" in reports())
        assertFalse("POST _changes" in requests)
    }

    @Test fun aPhotoLoadsWhenItsLookedAt() = runBlocking {
        sync()
        val pit = SyncEngine.remotePits().single()
        assertEquals("", pit.photo)
        assertEquals(pit.id, SyncEngine.photoSource(pit))
        assertEquals(null, SyncEngine.photoSource(pit.copy(id = "p-1-1-mine")))
        assertEquals(PHOTO, SyncEngine.photo(context, pit.id))
        requests.clear()
        assertEquals(PHOTO, SyncEngine.photo(context, pit.id))
        assertEquals(emptyList<String>(), requests)
        // A changed report's photo is read again.
        put("p-254-2026now", "type" to "pit", "event" to "2026now", "team" to "254", "timestamp" to 5L)
        sync()
        assertEquals("", SyncEngine.photo(context, pit.id))
        SyncEngine.forget(context)
        assertTrue(runCatching { SyncEngine.photo(context, pit.id) }.exceptionOrNull() is HttpException)
    }

    @Test fun aReportStartedFromAnEarlierVisitKeepsItsPhoto() {
        val report = PitForm(team = "254", drivetrain = "Tank").toReport("Ada", "9068", 9L, "p-254-9-aaaaaa").copy(event = "2026now", photoFrom = "p-254-2026now")
        assertTrue(PitStore.save(context, report))
        assertEquals("p-254-2026now", SyncEngine.photoSource(PitStore.loadAll(context).single()))
        sync()
        val doc = docs.getValue("p-254-9-aaaaaa")
        assertEquals(PHOTO, doc.getString("photo"))
        assertFalse(doc.has("photoFrom"))
    }

    @Test fun aReportThatWentAheadWithoutItsPhotoGetsIt() {
        fun save(id: String) = PitStore.save(context, PitForm(team = "254", drivetrain = "Tank").toReport("Ada", "9068", 9L, id).copy(event = "2026now", photoFrom = "p-254-2026now"))
        listOf("p-254-9-qr", "p-254-9-usb", "p-254-9-own").forEach(::save)
        put("p-254-9-qr", "type" to "pit", "event" to "2026now", "team" to "254", "timestamp" to 9L, "notes" to "from QR")
        put("p-254-9-usb", "type" to "pit", "event" to "2026now", "team" to "254", "timestamp" to 9L, "photoFrom" to "p-254-2026now")
        put("p-254-9-own", "type" to "pit", "event" to "2026now", "team" to "254", "timestamp" to 9L, "photo" to "$PHOTO-LONGER")
        sync()
        assertEquals(PHOTO, docs.getValue("p-254-9-qr").getString("photo"))
        assertEquals("from QR", docs.getValue("p-254-9-qr").getString("notes"))
        assertEquals(PHOTO, docs.getValue("p-254-9-usb").getString("photo"))
        assertFalse(docs.getValue("p-254-9-usb").has("photoFrom"))
        assertEquals("$PHOTO-LONGER", docs.getValue("p-254-9-own").getString("photo"))
    }

    @Test fun theFullPhotoReplacesTheSmallOneFromAQrCode() {
        PitStore.save(context, PitForm(team = "254", drivetrain = "Tank").toReport("Ada", "9068", 9L, "p-254-9-qr").copy(event = "2026now", photo = "$PHOTO-FULL"))
        put("p-254-9-qr", "type" to "pit", "event" to "2026now", "team" to "254", "timestamp" to 9L, "photo" to PHOTO)
        put("p-254-9-gone", "type" to "removed-pit", "event" to "2026now", "team" to "254", "timestamp" to 9L)
        PitStore.save(context, PitForm(team = "254", drivetrain = "Tank").toReport("Ada", "9068", 9L, "p-254-9-gone").copy(event = "2026now", photo = PHOTO))
        sync()
        assertEquals("$PHOTO-FULL", docs.getValue("p-254-9-qr").getString("photo"))
        assertFalse(docs.getValue("p-254-9-gone").has("photo"))
    }

    /** A field the tablet writes but doesn't ask for would go missing from teammates' reports. */
    @Test fun asksForEveryReportField() {
        val match = Reports.toDocument(MatchData("1", "Ada", "9068", "254", "3", "3", "x", "n", 1L, "m-1", defense = true, event = "e", answers = mapOf("a" to "b")))
        val pit = PitForm(team = "254").toReport("Ada", "9068", 1L).copy(event = "e", answers = mapOf("a" to "b"), photo = PHOTO).toDocument()
        assertEquals(setOf("source", "photo"), (match.keys().asSequence().toSet() + pit.keys().asSequence()) - TeamFeed.FIELDS.toSet())
    }

    private companion object {
        const val PHOTO = "data:image/jpeg;base64,PHOTO"
    }
}
