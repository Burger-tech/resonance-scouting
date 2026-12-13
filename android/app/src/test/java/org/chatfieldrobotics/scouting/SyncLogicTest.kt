package org.chatfieldrobotics.scouting

import org.chatfieldrobotics.scouting.data.Pkce
import org.chatfieldrobotics.scouting.data.Reports
import org.chatfieldrobotics.scouting.data.SelfHosted
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SyncLogicTest {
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

    @Test fun selfHostedAddresses() {
        assertEquals("http://10.0.0.5:8080", SelfHosted.normalize(" 10.0.0.5:8080/ "))
        assertEquals("https://scout.example.org", SelfHosted.normalize("https://scout.example.org"))
        assertNull(SelfHosted.normalize("not an address"))
        assertEquals(
            listOf("http://10.0.0.5", "http://10.0.0.5:8080", "http://10.0.0.5:5984"),
            SelfHosted.candidates("http://10.0.0.5"),
        )
        assertEquals(listOf("http://10.0.0.5:5984"), SelfHosted.candidates("http://10.0.0.5:5984"))
        assertEquals("http://10.0.0.5:8080/couchdb", SelfHosted.resolve("http://10.0.0.5:8080", "/couchdb"))
        assertEquals("http://db.local:5984", SelfHosted.resolve("http://10.0.0.5:8080", "http://db.local:5984/"))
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

    @Test fun suggestsTheScoutsNextMatch() {
        fun report(match: String, scout: String) = MatchData(match, scout, "9068", "254", "3", "3", "None / Normal Operation", "")
        val schedule = mapOf("3" to MatchSchedule("3", listOf("1", "2", "3"), listOf("4", "5", "6")), "4" to MatchSchedule("4", emptyList(), emptyList()))
        val reports = listOf(report("7", "Ava"), report("12", "Sam"), report("9", "ava"), report("SF1", "Ava"))
        assertEquals("10", suggestNextMatch(reports, "Ava", schedule))
        assertEquals("3", suggestNextMatch(reports, "Riley", schedule))
        assertEquals("1", suggestNextMatch(emptyList(), "", emptyMap()))
    }

    @Test fun pluralizesMatches() {
        assertEquals("1 match", pluralize(1, "match"))
        assertEquals("9 matches", pluralize(9, "match"))
        assertEquals("2 teams", pluralize(2, "team"))
    }
}
