package org.chatfieldrobotics.scouting

import org.chatfieldrobotics.scouting.data.EventPlan
import org.chatfieldrobotics.scouting.data.Reports
import org.chatfieldrobotics.scouting.data.PitReport
import org.chatfieldrobotics.scouting.data.Question
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class EventTest {
    private val match = MatchData("1","Ana","9068","7","5","2","None","",1,"m-a","2026test",mapOf("Fuel" to "8"))

    @Test fun reportsKeepTheirEventAndCustomAnswers() {
        assertEquals(match, Reports.fromDocument(Reports.toDocument(match)))
        val pit = PitReport("p-1","7","Ana","9068",1,"Tank",null,emptyList(),"","","","","2026test",match.answers,"data:image/jpeg;base64,AAAA")
        assertEquals(pit,PitReport.fromDocument(pit.toDocument()))
        val edited = Reports.fromDocument(Reports.toDocument(match).put("history", org.json.JSONArray()).put("robotNumber","8"))!!
        assertEquals("8",Reports.merge(listOf(match),listOf(edited)).single().robotNumber)
    }

    @Test fun independentObserversDoNotOverweightOneMatch() {
        val row = processRobotStats(listOf(match, match.copy(id="m-b"),match.copy(matchNumber="2",autoPerformance="1"))).single()
        assertEquals(3f,row.avgAuto)
        assertEquals(3,row.matches.size)
    }

    @Test fun numberQuestionsAverageLikeTheDashboard() {
        fun scouted(m: String, fuel: String) = match.copy(id = "m-$m-$fuel", matchNumber = m, answers = mapOf("Fuel" to fuel, "Color" to "2"))
        val rows = listOf(scouted("1", "10"), scouted("1", "20"), scouted("2", " 3.5 "), scouted("3", ""), scouted("4", "lots"))
        val questions = listOf(Question("match", "Hoops", "number"), Question("match", "Fuel", "number"), Question("match", "Color", "text"))
        assertEquals(listOf(AnswerAverage("Fuel", 9.25, 3.5, 15.0, 2)), answerAverages(rows, questions))
    }

    @Test fun assignmentsBreaksAndLegacySeats() {
        val plan = EventPlan.parse("2026test",JSONObject("""{
          "event":"2026test","schedule":[{"match":"1","teams":["7","2","3","4","5","6"]}],
          "shifts":[{"from":1,"to":1,"names":["Ana","","","Kai","",""]},{"from":2,"to":3,"names":["Kai","","","","",""]}]
        }"""))
        assertEquals("4",robotAt(plan.schedule["1"],plan.seat("1","KAI")))
        assertEquals("", plan.seat("2","Ana"))
        assertNull(plan.seat("2","Jay"))
        assertNull(plan.seat("8","Ana"))
        // Playoffs keep the last shift's seats; a blank or half-typed match has none.
        assertEquals("R1", plan.seat("sf2m1","Kai"))
        assertEquals("", plan.seat("sf2m1","Ana"))
        assertNull(plan.seat("","Kai"))
        assertNull(plan.seat("sf","Kai"))
    }

    @Test fun scoutNamesComeFromShiftsNotTheTeamRoster() {
        val plan = EventPlan.parse("2026test",JSONObject("""{
          "event":"2026test","roster":["254","1678"],
          "shifts":[{"from":1,"to":2,"names":["Ana","","","Kai","",""]},{"from":3,"to":4,"names":[" kai","Jo","","","",""]}]
        }"""))
        assertEquals(listOf("Ana","Kai","Jo"), plan.scoutNames)
        assertTrue(EventPlan("2026test", roster = listOf("254")).scoutNames.isEmpty())
    }
}
