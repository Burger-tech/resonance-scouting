package org.chatfieldrobotics.scouting.data

import org.chatfieldrobotics.scouting.MatchData

/** One yes-or-no, choice or text question summed up over a robot's matches. */
data class AnswerSummary(val label: String, val value: String, val detail: String)

/**
 * Yes-or-no, choice and text answers, as the dashboard sums them up (web/src/lib/answers.ts).
 * Number, counter and rating questions are averaged by answerAverages in Stats.kt.
 */
object Answers {
    /** Each match's answer once: the most common one among its scouts, the latest report breaking a tie. */
    private fun perMatch(given: List<Pair<MatchData, String>>): List<Pair<MatchData, String>> =
        given.groupBy { it.first.event to it.first.matchNumber }.values.map { xs ->
            val counts = xs.groupingBy { it.second }.eachCount()
            val top = counts.values.max()
            xs.sortedByDescending { it.first.timestamp }.first { counts[it.second] == top }
        }

    /** Untouched counters and checkboxes, saved as 0 and No so those matches still count. */
    fun fillUntouched(answers: Map<String, String>, fields: List<Question>): Map<String, String> {
        val filled = answers.toMutableMap()
        for (q in fields) {
            if (q.form != "match" || !filled[q.label].isNullOrBlank()) continue
            when (q.kind) {
                "counter" -> filled[q.label] = "0"
                "check" -> filled[q.label] = "No"
            }
        }
        return filled
    }

    fun summarize(reports: List<MatchData>, fields: List<Question>): List<AnswerSummary> =
        fields.filter { it.form == "match" && it.kind in setOf("check", "choice", "text") }.mapNotNull { q ->
            val given = perMatch(reports.mapNotNull { r -> r.answers[q.label]?.trim()?.takeIf(String::isNotEmpty)?.let { r to it } })
            if (given.isEmpty()) return@mapNotNull null
            val of = "${given.size} ${if (given.size == 1) "match" else "matches"}"
            when (q.kind) {
                "check" -> {
                    val yes = given.count { it.second == "Yes" }
                    AnswerSummary(q.label, "${Math.round(yes * 100.0 / given.size)}%", "yes in $yes of $of")
                }
                "choice" -> {
                    val counts = given.groupingBy { it.second }.eachCount().entries.sortedWith(compareBy({ -it.value }, { it.key }))
                    AnswerSummary(q.label, counts.first().key, counts.joinToString(", ") { "${it.key} ${it.value}" })
                }
                else -> {
                    val latest = given.maxBy { it.first.timestamp }
                    AnswerSummary(q.label, latest.second, "latest of $of, M${latest.first.matchNumber}")
                }
            }
        }
}
