package org.chatfieldrobotics.scouting

import org.chatfieldrobotics.scouting.data.AnswerSummary
import org.chatfieldrobotics.scouting.data.Answers
import org.chatfieldrobotics.scouting.data.EventPlan
import org.chatfieldrobotics.scouting.data.Question
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

/** Same cases as web/src/lib/answers.test.ts, so the tablet and the dashboard agree. */
class AnswersTest {
    private fun report(match: String, answers: Map<String, String>) =
        MatchData(match, "Ana", "9068", "7", "3", "3", "None", "", match.toLong(), "m-$match", "2026test", answers)

    private val fields = listOf(
        Question("match", "Fuel", "counter"),
        Question("match", "Climbed", "check"),
        Question("match", "Start", "choice", listOf("Left", "Right")),
        Question("match", "Driver", "text"),
        Question("pit", "Battery count", "text"),
    )

    @Test fun averagesCountsChoicesAndLatestText() {
        val rows = Answers.summarize(listOf(
            report("1", mapOf("Fuel" to "4", "Climbed" to "Yes", "Start" to "Left", "Driver" to "calm")),
            report("2", mapOf("Fuel" to "8", "Climbed" to "No", "Start" to "Left")),
            report("3", mapOf("Fuel" to "", "Climbed" to "Yes", "Start" to "Right", "Driver" to "aggressive")),
        ), fields)
        assertEquals(listOf(
            AnswerSummary("Fuel", "6.0", "average of 2 matches, best 8"),
            AnswerSummary("Climbed", "67%", "yes in 2 of 3 matches"),
            AnswerSummary("Start", "Left", "Left 2, Right 1"),
            AnswerSummary("Driver", "aggressive", "latest of 2 matches, M3"),
        ), rows)
    }

    @Test fun keepsAnswersToRemovedQuestions() {
        assertEquals(listOf(AnswerSummary("Old", "kept", "latest of 1 match, M1")), Answers.summarize(listOf(report("1", mapOf("Old" to "kept"))), fields))
    }

    @Test fun readsChoiceOptionsFromThePlan() {
        val plan = EventPlan.parse("2026test", JSONObject("""{"event":"2026test","fields":[{"form":"match","label":"Start","kind":"choice","options":["Left","Right"]}]}"""))
        assertEquals(listOf("Left", "Right"), plan.fields.single().options)
    }
}
