package org.chatfieldrobotics.scouting.data

import org.chatfieldrobotics.scouting.MatchData

/** One event question summed up over a robot's matches. The dashboard's lib/answers.ts works the same way. */
data class AnswerSummary(val label: String, val value: String, val detail: String)

object Answers {
    private val numeric = setOf("number", "counter", "rating")

    fun summarize(reports: List<MatchData>, fields: List<Question>): List<AnswerSummary> {
        val asked = fields.filter { it.form == "match" }
        val labels = asked.map { it.label }.toSet()
        val removed = reports.flatMap { it.answers.keys }.distinct().filter { it !in labels }.sorted()
        val questions = asked + removed.map { Question("match", it, "text") }
        return questions.mapNotNull { q ->
            val given = reports.mapNotNull { r -> r.answers[q.label]?.trim()?.takeIf(String::isNotEmpty)?.let { r to it } }
            if (given.isEmpty()) return@mapNotNull null
            val of = "${given.size} ${if (given.size == 1) "match" else "matches"}"
            when (q.kind) {
                in numeric -> {
                    val nums = given.mapNotNull { it.second.toDoubleOrNull() }
                    if (nums.isEmpty()) null
                    else AnswerSummary(q.label, String.format(java.util.Locale.US, "%.1f", nums.average()),
                        "average of ${nums.size} ${if (nums.size == 1) "match" else "matches"}, best ${nums.max().let { if (it % 1.0 == 0.0) it.toLong().toString() else it.toString() }}")
                }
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
}
