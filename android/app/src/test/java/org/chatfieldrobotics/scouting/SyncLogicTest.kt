package org.chatfieldrobotics.scouting

import org.chatfieldrobotics.scouting.data.CloudAuth
import org.chatfieldrobotics.scouting.data.Corrections
import org.chatfieldrobotics.scouting.data.EventPlan
import org.chatfieldrobotics.scouting.data.HttpException
import org.chatfieldrobotics.scouting.data.HttpResponse
import org.chatfieldrobotics.scouting.data.Pkce
import org.chatfieldrobotics.scouting.data.ReportOwners
import org.chatfieldrobotics.scouting.data.Reports
import org.chatfieldrobotics.scouting.data.ServerMode
import org.chatfieldrobotics.scouting.data.SelfHosted
import org.chatfieldrobotics.scouting.data.Shift
import org.chatfieldrobotics.scouting.data.SyncState
import org.chatfieldrobotics.scouting.data.SyncStatus
import org.chatfieldrobotics.scouting.data.UsbLink
import org.chatfieldrobotics.scouting.ui.syncLabel
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class SyncLogicTest {
    @Test
    fun reportsStayWithTheTeamTheyWereScoutedFor() {
        val a = ReportOwners.keyFor(ServerMode.CLOUD, "team-9068")
        val b = ReportOwners.keyFor(ServerMode.CLOUD, "team-254")
        assertEquals("local", ReportOwners.keyFor(ServerMode.SELF_HOSTED, "scouting"))
        val owners = mutableMapOf<String, String>()
        // Signed in to 9068: its reports are claimed for 9068.
        assertTrue(ReportOwners.claimInto(owners, listOf("m-1", "m-2"), a))
        // Signed out, then in to 254, with one new report: only that one is 254's.
        assertTrue(ReportOwners.claimInto(owners, listOf("m-1", "m-2", "m-3"), b))
        assertEquals(mapOf("m-1" to a, "m-2" to a, "m-3" to b), owners)
        assertFalse(ReportOwners.claimInto(owners, listOf("m-1", "m-2", "m-3"), b))
        // Deleted reports are forgotten.
        assertTrue(ReportOwners.claimInto(owners, listOf("m-3"), b))
        assertEquals(mapOf("m-3" to b), owners)
    }

    private fun report(id: String, match: String = "12", robot: String = "9068", ts: Long = 1L) =
        MatchData(match, "Avery", "9068", robot, "4", "5", "None / Normal Operation", "", ts, id)

    @Test fun pkceMatchesTheRfcExample() {
        // RFC 7636, appendix B.
        assertEquals(
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
            Pkce.challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
        )
        val v = Pkce.verifier()
        assertEquals(43, v.length)
        assertTrue(v.all { it.isLetterOrDigit() || it == '-' || it == '_' })
    }

    @Test fun reportIdsAreUrlSafeAndStable() {
        assertTrue(Regex("^m-SF_2_1-254-5-[0-9a-f]{6}$").matches(Reports.newId("SF 2-1", "254", 5)))
        val legacy = Reports.legacyId("12", "9068", 99, "12_2026-01-01_Avery.json")
        assertEquals(legacy, Reports.legacyId("12", "9068", 99, "12_2026-01-01_Avery.json"))
        assertNotEquals(legacy, Reports.legacyId("12", "9068", 99, "12_2026-01-01_Sam.json"))
        // The self-hosted server's USB sync (selfhost/usb) has the same vectors: a report gets one id however it arrives.
        assertEquals("m-12-9068-99-47458e", legacy)
        assertEquals("m-SF_2_1-254-0-4dc52b", Reports.legacyId("SF 2-1", "254", 0, "SF 2-1_254_2026-03-14_Sam O'Neil.json"))
    }

    @Test fun syncStateKeepsEachDatabaseApart() {
        // Saved before tablets synced over USB: one database.
        val old = SyncState.fromJson(JSONObject("""{"target":"http://10.0.0.5:5984|scouting","synced":["a","b"],"lastSync":7}"""))
        assertEquals(setOf("a", "b"), old.of("http://10.0.0.5:5984|scouting").synced)
        assertEquals(7L, old.of("http://10.0.0.5:5984|scouting").lastSync)

        old.of(UsbLink.targetKey).synced += "c"
        old.use(UsbLink.targetKey)
        val again = SyncState.fromJson(old.toJson())
        assertEquals(listOf(UsbLink.targetKey, "http://10.0.0.5:5984|scouting"), again.keys())
        assertEquals(setOf("c"), again.of(UsbLink.targetKey).synced)
        assertNull(again.of(UsbLink.targetKey).lastSync)
        assertEquals(setOf("a", "b"), again.of("http://10.0.0.5:5984|scouting").synced)

        // Only the few most recently used are kept.
        for (i in 1..5) again.use("db$i")
        assertEquals(listOf("db5", "db4", "db3", "db2"), SyncState.fromJson(again.toJson()).keys())
        assertTrue(SyncState.fromJson(JSONObject("{}")).keys().isEmpty())
    }

    @Test fun syncLabelsSayWhereReportsAre() {
        assertEquals("Synced over USB", syncLabel(SyncStatus(SyncStatus.State.SYNCED, overUsb = true)).first)
        assertEquals("Synced", syncLabel(SyncStatus(SyncStatus.State.SYNCED)).first)
        assertEquals("On tablet · 3", syncLabel(SyncStatus(SyncStatus.State.OFFLINE, pending = 3)).first)
        assertEquals("All copied", syncLabel(SyncStatus(SyncStatus.State.OFFLINE, lastSync = 5)).first)
        assertEquals("On tablet", syncLabel(SyncStatus(SyncStatus.State.OFFLINE)).first)
        assertEquals("http://127.0.0.1:5984|scouting", UsbLink.targetKey)
    }

    @Test fun documentsRoundTrip() {
        val doc = Reports.toDocument(report("m-12-9068-1-aa"))
        assertEquals("m-12-9068-1-aa", doc.getString("_id"))
        assertEquals("match", doc.getString("type"))
        assertTrue(!doc.has("id"))
        assertEquals(report("m-12-9068-1-aa"), Reports.fromDocument(doc))
        // Design docs and other document types are not reports.
        assertNull(Reports.fromDocument(JSONObject().put("_id", "_design/x").put("robotNumber", "1").put("matchNumber", "1")))
        assertNull(Reports.fromDocument(JSONObject(doc.toString()).put("type", "pit")))
        // Dashboard-scouted reports read the same way.
        val web = JSONObject(doc.toString()).put("source", "web")
        assertEquals("9068", Reports.fromDocument(web)?.robotNumber)
    }

    @Test fun mergePrefersTheTabletCopyAndSortsByMatch() {
        val remote = listOf(report("a", match = "3"), report("b", match = "1"), report("c", match = "2").copy(text = "server"))
        val local = listOf(report("c", match = "2").copy(text = "tablet"))
        val merged = Reports.merge(local, remote)
        assertEquals(listOf("b", "c", "a"), merged.map { it.id })
        assertEquals("tablet", merged[1].text)
    }

    @Test fun removedReportsLeaveOutTheTabletCopyToo() {
        val removed = Reports.toDocument(report("a")).put("type", "removed-match")
        assertTrue(Reports.isRemoved(removed))
        assertNull(Reports.fromDocument(removed))
        assertFalse(Reports.isRemoved(Reports.toDocument(report("a"))))
        val merged = Reports.merge(listOf(report("a"), report("b")), listOf(report("c")), setOf("a"))
        assertEquals(setOf("b", "c"), merged.map { it.id }.toSet())
    }

    @Test fun selfHostedAddresses() {
        assertEquals("http://10.0.0.5:8080", SelfHosted.normalize(" 10.0.0.5:8080/ "))
        assertEquals("https://scout.example.org", SelfHosted.normalize("https://scout.example.org"))
        assertNull(SelfHosted.normalize("not an address"))
        assertEquals("http://10.0.0.5:8080", SelfHosted.normalize("HTTP://10.0.0.5:8080"))
        assertEquals(
            listOf("http://10.0.0.5", "http://10.0.0.5:8080", "http://10.0.0.5:5984"),
            SelfHosted.candidates("http://10.0.0.5"),
        )
        assertEquals(listOf("http://10.0.0.5:5984"), SelfHosted.candidates("http://10.0.0.5:5984"))
        assertEquals("http://10.0.0.5:8080/couchdb", SelfHosted.resolve("http://10.0.0.5:8080", "/couchdb"))
        assertEquals("http://db.local:5984", SelfHosted.resolve("http://10.0.0.5:8080", "http://db.local:5984/"))
    }

    @Test fun aWifiSignInPageIsNotAnUpload() {
        val portal = HttpResponse(200, "<html><body>Accept the terms to get online</body></html>")
        assertFalse(portal.savedDocument)
        try {
            portal.json()
            fail("expected an error")
        } catch (e: HttpException) {
            assertTrue(e.transient)
        }
        assertTrue(HttpResponse(201, """{"ok":true,"id":"m-1","rev":"1-a"}""").savedDocument)
        assertFalse(HttpResponse(201, "").savedDocument)
    }

    @Test fun aSignInReplyMissingItsFieldsIsAnErrorNotACrash() {
        try {
            CloudAuth.parseMe(JSONObject("""{"user":{}}"""))
            fail("expected an error")
        } catch (e: HttpException) {
            assertTrue(e.transient)
        }
    }

    @Test fun seatPicksTheRobotAndMatchesAdvance() {
        val schedule = MatchSchedule("12", listOf("1", "2", "3"), listOf("4", "5", "6"))
        assertEquals("2", robotAt(schedule, "R2"))
        assertEquals("6", robotAt(schedule, "B3"))
        assertNull(robotAt(schedule, null))
        assertNull(robotAt(null, "R1"))
        assertEquals("13", nextMatchNumber("12"))
        assertEquals("SF1", nextMatchNumber("SF1"))
    }

    private val reds = listOf("1", "2", "3")
    private val blues = listOf("4", "5", "6")

    private fun rated(match: String, scout: String, robot: String = "1", at: Long = 0) =
        MatchData(match, scout, "9068", robot, "3", "3", "None / Normal Operation", "", timestamp = at)

    /** Matches 1 to [count], three hours apart when [timed]. */
    private fun registry(count: Int, timed: Boolean = false) =
        (1..count).associate { "$it" to MatchSchedule("$it", reds, blues, if (timed) START + (it - 1) * 3 * HOUR else 0L) }

    @Test fun suggestsTheMatchAfterTheScoutsLastWithNoSchedule() {
        val reports = listOf(rated("7", "Ava"), rated("12", "Sam"), rated("9", "ava"), rated("SF1", "Ava"))
        assertEquals("10", suggestNextMatch(reports, "Ava", emptyMap()))
        assertEquals("1", suggestNextMatch(reports, "Riley", emptyMap()))
        assertEquals("1", suggestNextMatch(emptyList(), "", emptyMap()))
    }

    @Test fun someoneJoiningLateStartsWhereEveryoneIs() {
        val played = (1..40).flatMap { m -> (reds + blues).map { rated("$m", "Scout $it", it) } }
        assertEquals("1", suggestNextMatch(emptyList(), "Riley", registry(80)))
        assertEquals("41", suggestNextMatch(played, "Riley", registry(80)))
        // Someone else saved 41 first: its other robots still need a report, and so does this seat's.
        val underway = played + rated("41", "Scout 1", "1")
        assertEquals("41", suggestNextMatch(underway, "Riley", registry(80), station = "R2"))
        assertEquals("42", suggestNextMatch(underway, "Riley", registry(80), station = "R1"))
        assertEquals("42", suggestNextMatch(underway, "Scout 1", registry(80)))
        // A robot missed long ago can't be watched any more.
        assertEquals("41", suggestNextMatch(played.filterNot { it.matchNumber == "3" }, "Riley", registry(80), station = "R1"))
        assertEquals("", suggestNextMatch(played, "Riley", registry(40)))
    }

    @Test fun breaksArePassedOver() {
        val plan = EventPlan(
            "2026test", registry(9),
            shifts = listOf(
                Shift(1, 3, listOf("Ava", "", "", "", "", "")),
                Shift(4, 6, listOf("Sam", "", "", "", "", "")),
                Shift(7, 9, listOf("", "Ava", "", "", "", "")),
            ),
        )
        val reports = (1..3).map { rated("$it", "Ava") }
        fun next(scout: String, station: String? = null, extra: List<MatchData> = emptyList()) = suggestNextMatch(reports + extra, scout, plan.schedule, plan, station)
        assertEquals("7", next("Ava"))
        assertEquals("4", next("Sam"))
        // Sam's shift is over: still a match, shown as a break.
        assertEquals("7", next("Sam", extra = (4..6).map { rated("$it", "Sam") }))
        // The shift's seat wins over the tablet's own, and someone on no shift uses the tablet's.
        assertEquals("7", next("Ava", "B3"))
        assertEquals("3", next("Riley", "B3"))
        assertEquals("7", matchAfterSaving(reports.last(), reports, "Ava", plan.schedule, plan, null))
        assertEquals("8", matchAfterSaving(rated("7", "Ava", "2"), reports, "Ava", plan.schedule, plan, null))
    }

    @Test fun aMistypedMatchMovesNobody() {
        val schedule = registry(80, timed = true)
        val reports = (1..5).map { rated("$it", "Ava", at = START + (it - 1) * 3 * HOUR) }
        val typo = rated("66", "Ava", at = START + 15 * HOUR) // 66 for 6, with 66's own robot in this seat
        val none = EventPlan()
        assertEquals("6", suggestNextMatch(reports + typo, "Ava", schedule, station = "R1"))
        assertEquals("5", suggestNextMatch(reports + typo, "Sam", schedule, station = "R2"))
        assertEquals("6", matchAfterSaving(typo, reports, "Ava", schedule, none, "R1"))
        // A robot that isn't in the match.
        assertEquals("6", suggestNextMatch(reports + rated("66", "Sam", "99"), "Ava", schedule, station = "R1"))
        // When 66 really comes, the mistyped report doesn't count as done.
        val real = rated("65", "Ava", at = START + 64 * 3 * HOUR)
        assertEquals("66", suggestNextMatch(reports + typo + real, "Ava", schedule, station = "R1"))
    }

    @Test fun theFormStaysOnAMatchUntilItsOver() {
        val schedule = registry(80)
        val none = EventPlan()
        fun follow(shown: String, reports: List<MatchData>, changed: Boolean = false) = followMatch(shown, changed, reports, "Ava", schedule, none, "R1")
        val five = listOf(rated("5", "Ava"))
        assertEquals("6", follow("", five))
        // Someone else covers this seat's robot while Ava is still watching.
        val second = five + rated("6", "Sam", "1")
        assertEquals("6", follow("6", second))
        assertEquals("7", follow("6", second, changed = true))
        // Back from a break: the team is on match 40, and this robot already has a report there.
        assertEquals("41", follow("6", five + rated("40", "Sam", "1")))
        // A robot that isn't in match 7 is a mistyped report.
        assertEquals("6", follow("6", five + rated("7", "Sam", "99")))
        assertFalse(matchIsOver("6", second, schedule))
        // With no schedule, the scout's own later reports arriving move it on, and nobody else's do.
        fun unscheduled(reports: List<MatchData>) = followMatch("1", false, reports, "Ava", emptyMap(), none, null)
        assertEquals("10", unscheduled(listOf(rated("9", "Ava"))))
        assertEquals("1", unscheduled(listOf(rated("9", "Sam"))))
    }

    @Test fun practiceBeforeTheEventStillMovesOn() {
        val schedule = registry(9, timed = true)
        val first = rated("1", "Ava", at = START - 48 * HOUR)
        val second = rated("2", "Ava", at = START - 47 * HOUR)
        assertEquals("2", matchAfterSaving(first, emptyList(), "Ava", schedule, EventPlan(), "R1"))
        assertEquals("3", matchAfterSaving(second, listOf(first), "Ava", schedule, EventPlan(), "R1"))
    }

    @Test fun playoffsTypedByHandDontGoBackToTheQualifications() {
        assertEquals("", suggestNextMatch(listOf(rated("3", "Ava"), rated("sf1m1", "Ava")), "Sam", registry(3)))
        assertEquals("3", suggestNextMatch(listOf(rated("3", "Ava"), rated("300", "Ava")), "Sam", registry(3)))
    }

    @Test fun playoffsFollowQualificationsInPlayingOrder() {
        val none = MatchSchedule("", emptyList(), emptyList())
        val registry = listOf("79", "80", "sf2m1", "sf1m1", "f1m1", "sf13m1").associateWith { none }
        val order = scheduleOrder(registry)
        assertEquals(listOf("79", "80", "sf1m1", "sf2m1", "sf13m1", "f1m1"), order)
        // After the last qualification comes the first playoff, not a made-up match 81.
        assertEquals("sf1m1", nextMatchNumber("80", order))
        assertEquals("sf13m1", nextMatchNumber("sf2m1", order))
        assertEquals("80", previousMatchNumber("sf1m1", order))
        // Past the end of the schedule: blank, for the scout to type, rather than a guess.
        assertEquals("", nextMatchNumber("f1m1", order))
        assertEquals("12", previousMatchNumber("13"))
        // A scout who just did a playoff is sent to the next one.
        assertEquals("sf2m1", suggestNextMatch(listOf(rated("79", "Ava"), rated("sf1m1", "Ava")), "Ava", registry))
        assertTrue(matchRank("sf1m1") > matchRank("80") && matchRank("f1m1") > matchRank("sf13m1"))
    }

    @Test fun pluralizesMatches() {
        assertEquals("1 match", pluralize(1, "match"))
        assertEquals("9 matches", pluralize(9, "match"))
        assertEquals("2 teams", pluralize(2, "team"))
    }

    @Test
    fun leadingZerosDontMakeANewTeam() {
        assertEquals("9068", Reports.canonicalNumber(" 09068 "))
        assertEquals("0", Reports.canonicalNumber("000"))
        assertEquals("QF1", Reports.canonicalNumber("QF1"))
        val doc = org.json.JSONObject().put("_id", "m-1").put("matchNumber", "007").put("robotNumber", "0254")
        val r = Reports.fromDocument(doc)!!
        assertEquals("7", r.matchNumber)
        assertEquals("254", r.robotNumber)
    }

    @Test
    fun oneRefusedReportDoesntHoldUpTheRest() {
        assertTrue(org.chatfieldrobotics.scouting.data.refusedOnlyThisReport(400))
        assertTrue(org.chatfieldrobotics.scouting.data.refusedOnlyThisReport(413))
        // The login, the server or the connection: stop and try everything later.
        for (s in listOf(401, 403, 404, 500, 502, 503, null)) {
            assertFalse(org.chatfieldrobotics.scouting.data.refusedOnlyThisReport(s))
        }
    }

    @Test fun aFixGoesOverTheServersCopyOnce() {
        val match = MatchData("12", "Ana", "9068", "254", "4", "3", "Tipped Over", "fast", 1_000L, "m-12")
        val fix = Corrections.Fix("Ana", 2_000L, Corrections.before(match))
        // An admin corrected the notes after upload; the scout then fixes only the team.
        val server = JSONObject(Reports.toDocument(match).toString()).put("_rev", "1-a").put("event", "2026test").put("text", "very fast")
        val local = Reports.toDocument(match.copy(robotNumber = "118"))
        val body = Corrections.patch(server, local, fix)!!
        assertEquals("1-a", body.getString("_rev"))
        assertEquals("118", body.getString("robotNumber"))
        assertEquals("very fast", body.getString("text"))
        assertEquals("2026test", body.getString("event"))
        val before = JSONObject(body.getJSONArray("history").getJSONObject(0).getString("before"))
        assertEquals("254", before.getString("robotNumber"))
        assertEquals("very fast", before.getString("text"))
        assertNull(Corrections.patch(body, local, fix))
        // A later fix with nothing new for the server adds no history.
        assertNull(Corrections.patch(body, local, fix.copy(at = 3_000L)))
        assertNull(Corrections.patch(JSONObject(server.toString()).put("type", "removed-match"), local, fix))
        assertTrue(Corrections.canFix(match, now = 1_000L + 29 * 60_000L))
        assertFalse(Corrections.canFix(match, now = 1_000L + 31 * 60_000L))
    }

    @Test fun aFixChangesOnlyTheAnswersTheScoutChanged() {
        val match = MatchData("12", "Ana", "9068", "254", "4", "3", "None", "", 1_000L, "m-12", answers = mapOf("Fuel" to "3", "Climbed" to "No"))
        val fix = Corrections.Fix("Ana", 2_000L, Corrections.before(match))
        val server = JSONObject(Reports.toDocument(match).toString()).put("answers", JSONObject().put("Fuel", "5").put("Climbed", "No"))
        val local = Reports.toDocument(match.copy(answers = mapOf("Fuel" to "3", "Climbed" to "Yes")))
        val answers = Corrections.patch(server, local, fix)!!.getJSONObject("answers")
        assertEquals("5", answers.getString("Fuel"))
        assertEquals("Yes", answers.getString("Climbed"))
    }

    @Test fun aSecondFixCanUndoTheFirst() {
        val saved = MatchData("12", "Ana", "9068", "254", "4", "3", "None", "", 1_000L, "m-12")
        val first = saved.copy(robotNumber = "118")
        val fix1 = Corrections.Fix("Ana", 2_000L, Corrections.before(saved))
        val fix2 = Corrections.Fix("Ana", 3_000L, Corrections.before(first))
        val server = JSONObject(Reports.toDocument(saved).toString()).put("_rev", "1-a")
        val local = Reports.toDocument(saved)
        val afterFirst = Corrections.patch(server, Reports.toDocument(first), fix1)!!
        assertNull(Corrections.patch(afterFirst, local, fix1))
        assertEquals("254", Corrections.patch(afterFirst, local, fix2)!!.getString("robotNumber"))
    }

    @Test fun aScoutsPendingFixWinsOverACorrectedServerCopy() {
        val server = MatchData("12", "Ana", "9068", "254", "4", "3", "None", "", 1_000L, "m-12", corrected = true)
        val fixed = server.copy(robotNumber = "118", corrected = false)
        assertEquals("254", Reports.merge(listOf(fixed), listOf(server)).single().robotNumber)
        assertEquals("118", Reports.merge(listOf(fixed), listOf(server), fixing = setOf("m-12")).single().robotNumber)
    }

    @Test fun aFixedReportUploadsAgainEverywhere() {
        val state = SyncState.fromJson(JSONObject("""{"targets":[{"key":"a","synced":["m-1","m-2"]},{"key":"b","synced":["m-1"]}]}"""))
        assertTrue(state.uploaded("m-1"))
        state.forget("m-1")
        assertFalse(state.uploaded("m-1"))
        assertTrue(state.uploaded("m-2"))
    }

    private companion object {
        const val START = 1_800_000_000_000L
        const val HOUR = 3_600_000L
    }
}
