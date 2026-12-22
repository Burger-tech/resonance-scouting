package org.chatfieldrobotics.scouting.data

import org.chatfieldrobotics.scouting.MatchData

/** One yes-or-no, choice or text question summed up over a robot's matches. */
data class AnswerSummary(val label: String, val value: String, val detail: String)

/**
 * Yes-or-no, choice and text answers, as the dashboard sums them up (web/src/lib/answers.ts).
 * Number, counter and rating questions are averaged by answerAverages in Stats.kt.
 */
object Answers {
    fun summarize(reports: List<MatchData>, fields: List<Question>): List<AnswerSummary> =
        fields.filter { it.form == "match" && it.kind in setOf("check", "choice", "text") }.mapNotNull { q ->
            val given = reports.mapNotNull { r -> r.answers[q.label]?.trim()?.takeIf(String::isNotEmpty)?.let { r to it } }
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
