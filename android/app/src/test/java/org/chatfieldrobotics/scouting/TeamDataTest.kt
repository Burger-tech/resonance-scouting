package org.chatfieldrobotics.scouting

import org.chatfieldrobotics.scouting.data.AiStats
import org.chatfieldrobotics.scouting.data.EventRoster
import org.chatfieldrobotics.scouting.data.MatchScoutingMode
import org.chatfieldrobotics.scouting.data.PitForm
import org.chatfieldrobotics.scouting.data.PitReport
import org.chatfieldrobotics.scouting.data.Reports
import org.chatfieldrobotics.scouting.data.TeamData
import org.chatfieldrobotics.scouting.data.settingsModeOf
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TeamDataTest {
    private val now = 1_750_000_000_000L

    private fun pit(team: String, ts: Long, id: String = "p-$team-$ts-aaaaaa") = PitForm(team = team, drivetrain = "Swerve")
        .toReport("Ada", "9068", ts, id)

    @Test fun pitFormValidates() {
        assertEquals(listOf("team", "drivetrain", "scout"), PitForm().problems(""))
        assertEquals(listOf("weight"), PitForm(team = "254", drivetrain = "Tank", weightLb = "1500").problems("Ada"))
        assertEquals(listOf("team"), PitForm(team = "0", drivetrain = "Tank").problems("Ada"))
        assertTrue(PitForm(team = "254", drivetrain = "Tank", weightLb = "118.5").problems("Ada").isEmpty())
    }

    @Test fun pitReportsRoundTripLikeTheWeb() {
        val report = PitForm(
            team = " 254 ",
            drivetrain = "Swerve",
            weightLb = "118.25",
            autoStarts = listOf("Right", "Left"),
            autoRoutines = "2",
            endgame = "High climb",
            notes = " ok ",
        ).toReport(" Ada ", "9068", now, "p-254-$now-abcdef")
        val doc = report.toDocument()
        assertEquals("pit", doc.getString("type"))
        assertEquals("android", doc.getString("source"))
        assertEquals("p-254-$now-abcdef", doc.getString("_id"))
        assertEquals(118.3, doc.getDouble("weightLb"), 0.0001)
        assertEquals(listOf("Left", "Right"), report.autoStarts)
        assertEquals("ok", report.notes)
        assertEquals(report, PitReport.fromDocument(JSONObject(doc.toString())))
        assertEquals("Swerve · 118.3 lb · 2 autos · High climb", report.summary())
        assertEquals(PitForm(team = "254", drivetrain = "Swerve", weightLb = "118.3", autoStarts = listOf("Left", "Right"), autoRoutines = "2", endgame = "High climb", notes = "ok"), PitForm.from(report))
        assertTrue(Regex("^p-254-5-[0-9a-f]{6}$").matches(PitReport.newId("254", 5)))
    }

    @Test fun pitDocsAreNotMatchReports() {
        val doc = pit("254", now).toDocument()
        assertNull(Reports.fromDocument(doc))
        assertNull(PitReport.fromDocument(Reports.toDocument(MatchData("1", "A", "9068", "254", "3", "3", "x", "", now, "m-1"))))
        assertNull(PitReport.fromDocument(JSONObject().put("type", "pit").put("team", "254")))
    }

    @Test fun readsParallaxResults() {
        val doc = JSONObject(
            """{"_id":"ai-2026test-254","type":"ai","event":"2026test","team":"254","updatedAt":5,
               "summary":{"cyclesTeleop":7.5,"avgSpeed":1.4,"coverage":"lots","lowData":true,"matches":6},
               "ranks":{"cycles":{"rank":2,"of":40},"movement":{"rank":null,"of":40},"bad":3},
               "routines":[{"id":0},{"id":1}],
               "matches":[{"key":"2026test_qm3","alliance":"red","cyclesTeleop":8,"counted":false},"x"]}""",
        )
        val ai = AiStats.fromDocument(doc)!!
        assertEquals(7.5, ai["cyclesTeleop"]!!, 0.0)
        assertNull(ai["coverage"])
        assertTrue(ai.lowData)
        assertEquals(2 to 40, ai.ranks["cycles"])
        assertEquals(null to 40, ai.ranks["movement"])
        assertFalse("bad" in ai.ranks)
        assertEquals(2, ai.routines)
        assertEquals(1, ai.matches.size)
        assertFalse(ai.matches[0].counted)
        assertNull(AiStats.fromDocument(JSONObject().put("type", "gpu")))
    }

    @Test fun picksTheNewestAiEvent() {
        fun ai(event: String, team: String, at: Long) = AiStats(event, team, at, emptyMap(), false, emptyMap(), 0, emptyList())
        val current = TeamData.currentAi(listOf(ai("2025old", "1", 900), ai("2026new", "2", 100), ai("2026new", "3", 1000)))
        assertEquals(setOf("2", "3"), current.keys)
        assertTrue(TeamData.currentAi(emptyList()).isEmpty())
    }

    @Test fun readsSettingsAndRosters() {
        assertEquals(MatchScoutingMode.AI, settingsModeOf(JSONObject().put("_id", "team-settings").put("matchScouting", "ai")))
        assertEquals(MatchScoutingMode.BOTH, settingsModeOf(JSONObject().put("_id", "team-settings").put("matchScouting", "robots")))
        assertNull(settingsModeOf(JSONObject().put("_id", "m-1")))

        val gpu = JSONObject("""{"_id":"gpu-a","type":"gpu","updatedAt":10,"parallax":{"event":"2026test","teams":[254,"1241","frc9","123456"]}}""")
        assertEquals(EventRoster("2026test", listOf("254", "1241"), 10), EventRoster.fromDocument(gpu))
        assertEquals(EventRoster(null, emptyList(), 3), EventRoster.fromDocument(JSONObject("""{"type":"gpu","updatedAt":3}""")))
    }

    @Test fun checklistPrefersTheEventRoster() {
        val old = EventRoster("2025old", listOf("1", "2"), 1)
        val a = EventRoster("2026test", listOf("2102", "254"), 100)
        val b = EventRoster("2026test", listOf("4414"), 90)
        assertEquals(listOf("254", "2102", "4414"), TeamData.roster(listOf(old, a, b)))
        assertEquals(
            listOf("254", "2102", "4414"),
            TeamData.pitChecklist(listOf(old, a, b), scheduled = listOf("9"), reported = emptyList(), ai = emptyList(), pits = emptyList()),
        )
        // No roster: everything we've seen, numbers only, in team order.
        assertEquals(
            listOf("9", "118", "254", "9068"),
            TeamData.pitChecklist(emptyList(), scheduled = listOf("254", "9"), reported = listOf("9068", "Unknown", ""), ai = listOf("254"), pits = listOf("118")),
        )
    }

    @Test fun keepsTheNewestPitVisit() {
        val latest = TeamData.latestPits(listOf(pit("254", 1), pit("254", 3), pit("118", 2)))
        assertEquals(3L, latest["254"]!!.timestamp)
        assertNotNull(latest["118"])
    }

    @Test fun robotStatusKeepsDefenseApartFromProblems() {
        val special = joinProblems(listOf("Tipped Over", "Lost Connection / Died"))
        assertEquals(listOf("Tipped Over", "Lost Connection / Died"), problemsOf(special))
        assertEquals(specialOptions.first(), joinProblems(emptyList()))
        val match = MatchData("1", "A", "9068", "254", "3", "3", special, "", now, "m-1", defense = true)
        assertEquals(match, Reports.fromDocument(Reports.toDocument(match)))
        val old = Reports.fromDocument(JSONObject().put("_id", "m-2").put("matchNumber", "2").put("robotNumber", "254").put("special", LEGACY_DEFENSE))!!
        assertEquals(specialOptions.first(), old.special)
        assertTrue(old.defense)
        assertEquals("Tipped over, Lost connection, Defense", statusLabel(match))
        assertTrue(statusMatches(old, "defense"))
        assertTrue(statusMatches(match, "tipped"))
        assertFalse(statusMatches(old, "tipped"))
    }
}
