package org.chatfieldrobotics.scouting.data

import androidx.compose.runtime.Immutable
import org.json.JSONArray
import org.json.JSONObject
import java.security.SecureRandom

/**
 * Everything in the team database besides match reports: pit reports, the
 * Parallax (AI) results written by the Resonance agent, the GPU machines'
 * event roster and the team settings document. Shapes match the web
 * dashboard's parsers (web/src/lib/teamdocs.ts).
 */

/** Who scouts matches. The team settings document decides; "both" until someone picks. */
enum class MatchScoutingMode(val wire: String, val label: String) {
    PEOPLE("people", "People only"),
    AI("ai", "AI does matches"),
    BOTH("both", "People and AI");

    companion object {
        fun fromWire(value: String?): MatchScoutingMode = entries.firstOrNull { it.wire == value } ?: BOTH
    }
}

val DRIVETRAINS = listOf("Swerve", "Tank", "Mecanum", "Other")
val AUTO_STARTS = listOf("Left", "Center", "Right")
val AUTO_ROUTINES = listOf("None", "1", "2", "3+")
val ENDGAMES = listOf("None", "Park", "Low climb", "Mid climb", "High climb")

@Immutable
data class PitReport(
    val id: String,
    val team: String,
    val scouterName: String,
    val scoutingTeam: String,
    val timestamp: Long,
    val drivetrain: String,
    val weightLb: Double?,
    val autoStarts: List<String>,
    val autoRoutines: String,
    val scoring: String,
    val endgame: String,
    val notes: String,
    val event: String = "",
    val answers: Map<String,String> = emptyMap(),
    /** Empty for a teammate's report, which arrives without its photo ([SyncEngine.photo] loads it). */
    val photo: String = "",
    /** The earlier report whose photo this one keeps, when that couldn't be loaded before saving. */
    val photoFrom: String = "",
    val corrected: Boolean = false,
) {
    /** "Swerve · 118 lb · High climb" */
    fun summary(): String = listOfNotNull(
        drivetrain.ifBlank { null },
        weightLb?.let { "${formatWeight(it)} lb" },
        autoRoutines.takeIf { it.isNotBlank() && it != "None" }?.let { if (it == "1") "1 auto" else "$it autos" },
        endgame.takeIf { it.isNotBlank() && it != "None" },
    ).joinToString(" · ")

    /** The document PUT to CouchDB (and the file kept on the tablet). */
    fun toDocument(): JSONObject = JSONObject()
        .put("_id", id)
        .put("type", "pit")
        .put("source", "android")
        .put("team", team)
        .put("scouterName", scouterName)
        .put("scoutingTeam", scoutingTeam)
        .put("timestamp", timestamp)
        .put("drivetrain", drivetrain)
        .put("weightLb", weightLb ?: JSONObject.NULL)
        .put("autoStarts", JSONArray(autoStarts))
        .put("autoRoutines", autoRoutines)
        .put("scoring", scoring)
        .put("endgame", endgame)
        .put("notes", notes)
        .apply {
            if (event.isNotEmpty()) put("event", event)
            if (answers.isNotEmpty()) put("answers", JSONObject(answers))
            if (photo.isNotEmpty()) put("photo", photo) else if (photoFrom.isNotEmpty()) put("photoFrom", photoFrom)
        }

    companion object {
        /** `p-<team>-<timestamp>-<6 hex>`, the same scheme as the web dashboard. */
        fun newId(team: String, timestamp: Long, random: SecureRandom = SecureRandom()): String {
            val bytes = ByteArray(3).also(random::nextBytes)
            val digits = team.filter(Char::isDigit).ifEmpty { "x" }
            return "p-$digits-$timestamp-${bytes.joinToString("") { "%02x".format(it) }}"
        }

        fun fromDocument(doc: JSONObject): PitReport? {
            if (doc.optString("type") != "pit") return null
            val team = Reports.canonicalNumber(doc.opt("team")?.toString().orEmpty())
            val timestamp = doc.optLong("timestamp", 0L)
            if (team.isEmpty() || team == "null" || timestamp <= 0L) return null
            val starts = doc.optJSONArray("autoStarts")
            return PitReport(
                id = doc.optString("_id").ifEmpty { doc.optString("id") },
                team = team,
                scouterName = doc.optString("scouterName"),
                scoutingTeam = doc.optString("scoutingTeam"),
                timestamp = timestamp,
                drivetrain = doc.optString("drivetrain"),
                weightLb = doc.opt("weightLb").let { (it as? Number)?.toDouble()?.takeIf { w -> w.isFinite() && w > 0 } },
                autoStarts = (0 until (starts?.length() ?: 0)).mapNotNull { starts?.opt(it) as? String },
                autoRoutines = doc.optString("autoRoutines"),
                scoring = doc.optString("scoring"),
                endgame = doc.optString("endgame"),
                notes = doc.optString("notes"),
                event = doc.optString("event"),
                answers = doc.answers(),
                photo = doc.optString("photo"),
                photoFrom = doc.optString("photoFrom"),
                corrected = doc.has("history"),
            )
        }

        fun formatWeight(w: Double): String = if (w % 1.0 == 0.0) w.toLong().toString() else "%.1f".format(java.util.Locale.US, w)
    }
}

/** What a scout typed on the pit form, before it becomes a report. */
data class PitForm(
    val team: String = "",
    val drivetrain: String = "",
    val weightLb: String = "",
    val autoStarts: List<String> = emptyList(),
    val autoRoutines: String = "",
    val scoring: String = "",
    val endgame: String = "",
    val notes: String = "",
) {
    /** Field names still needing attention, in screen order. */
    fun problems(scoutName: String): List<String> = buildList {
        val t = team.trim()
        if (t.isEmpty() || !t.all(Char::isDigit) || t.length > 5 || t.toIntOrNull() == 0) add("team")
        if (drivetrain.isBlank()) add("drivetrain")
        val w = weightLb.trim()
        if (w.isNotEmpty() && (w.toDoubleOrNull()?.let { it <= 0 || it >= 1000 } != false)) add("weight")
        if (scoutName.isBlank()) add("scout")
    }

    fun toReport(scoutName: String, scoutingTeam: String, timestamp: Long, id: String = PitReport.newId(team, timestamp)): PitReport {
        val w = weightLb.trim().toDoubleOrNull()
        return PitReport(
            id = id,
            team = team.trim(),
            scouterName = scoutName.trim(),
            scoutingTeam = scoutingTeam.trim(),
            timestamp = timestamp,
            drivetrain = drivetrain,
            weightLb = w?.let { Math.round(it * 10) / 10.0 },
            autoStarts = AUTO_STARTS.filter { it in autoStarts },
            autoRoutines = autoRoutines,
            scoring = scoring.trim(),
            endgame = endgame,
            notes = notes.trim(),
        )
    }

    companion object {
        fun from(report: PitReport) = PitForm(
            team = report.team,
            drivetrain = report.drivetrain,
            weightLb = report.weightLb?.let(PitReport::formatWeight).orEmpty(),
            autoStarts = report.autoStarts,
            autoRoutines = report.autoRoutines,
            scoring = report.scoring,
            endgame = report.endgame,
            notes = report.notes,
        )
    }
}

/** Parallax's numbers for one team at one event (`ai-<event>-<team>`). */
@Immutable
data class AiStats(
    val event: String,
    val team: String,
    val updatedAt: Long,
    val values: Map<String, Double>,
    val lowData: Boolean,
    val ranks: Map<String, Pair<Int?, Int>>,
    val routines: Int,
    val matches: List<AiMatch>,
) {
    operator fun get(key: String): Double? = values[key]

    companion object {
        private val KEYS = listOf(
            "matches", "counted", "coverage", "avgSpeed", "movingFrac", "topSpeed",
            "cyclesPerMin", "cyclesTeleop", "cyclesAuto", "cycleS", "oppSideFrac", "oppSideS", "autoRoutines",
        )

        fun fromDocument(doc: JSONObject): AiStats? {
            if (doc.optString("type") != "ai") return null
            val event = doc.optString("event")
            val team = Reports.canonicalNumber(doc.opt("team")?.toString().orEmpty())
            if (event.isEmpty() || team.isEmpty()) return null
            val summary = doc.optJSONObject("summary") ?: JSONObject()
            val values = KEYS.mapNotNull { k -> (summary.opt(k) as? Number)?.toDouble()?.takeIf { it.isFinite() }?.let { k to it } }.toMap()
            val ranks = doc.optJSONObject("ranks")?.let { r ->
                r.keys().asSequence().mapNotNull { k ->
                    val o = r.optJSONObject(k) ?: return@mapNotNull null
                    val of = (o.opt("of") as? Number)?.toInt() ?: return@mapNotNull null
                    k to ((o.opt("rank") as? Number)?.toInt() to of)
                }.toMap()
            }.orEmpty()
            val rows = doc.optJSONArray("matches") ?: JSONArray()
            val matches = (0 until rows.length()).mapNotNull { i ->
                val m = rows.optJSONObject(i) ?: return@mapNotNull null
                AiMatch(
                    key = m.optString("key"),
                    alliance = m.optString("alliance").takeIf { it.isNotEmpty() && it != "null" },
                    cyclesTeleop = (m.opt("cyclesTeleop") as? Number)?.toDouble(),
                    cyclesAuto = (m.opt("cyclesAuto") as? Number)?.toDouble(),
                    coverage = (m.opt("coverage") as? Number)?.toDouble(),
                    counted = m.optBoolean("counted", true),
                )
            }
            return AiStats(
                event = event,
                team = team,
                updatedAt = doc.optLong("updatedAt", 0L),
                values = values,
                lowData = summary.optBoolean("lowData", false),
                ranks = ranks,
                routines = doc.optJSONArray("routines")?.length() ?: 0,
                matches = matches,
            )
        }
    }
}

@Immutable
data class AiMatch(
    val key: String,
    val alliance: String?,
    val cyclesTeleop: Double?,
    val cyclesAuto: Double?,
    val coverage: Double?,
    val counted: Boolean,
)

/** The bit of a GPU machine's status the tablet uses: the event's team list. */
@Immutable
data class EventRoster(val event: String?, val teams: List<String>, val updatedAt: Long) {
    companion object {
        fun fromDocument(doc: JSONObject): EventRoster? {
            if (doc.optString("type") != "gpu") return null
            val p = doc.optJSONObject("parallax") ?: return EventRoster(null, emptyList(), doc.optLong("updatedAt"))
            val arr = p.optJSONArray("teams") ?: JSONArray()
            val teams = (0 until arr.length()).map { arr.opt(it).toString() }.filter { it.isNotEmpty() && it.length <= 5 && it.all(Char::isDigit) }
            return EventRoster(p.optString("event").takeIf { it.isNotEmpty() && it != "null" }, teams, doc.optLong("updatedAt"))
        }
    }
}

const val SETTINGS_ID = "team-settings"

fun settingsModeOf(doc: JSONObject): MatchScoutingMode? =
    if (doc.optString("_id") == SETTINGS_ID) MatchScoutingMode.fromWire(doc.optString("matchScouting")) else null

object TeamData {
    /** Newest pit report per team. */
    fun latestPits(pits: Collection<PitReport>): Map<String, PitReport> =
        pits.groupBy { it.team }.mapValues { (_, list) -> list.maxBy { it.timestamp } }

    /** AI results for the event with the newest data, by team. */
    fun currentAi(ai: Collection<AiStats>): Map<String, AiStats> {
        val event = ai.groupBy { it.event }.maxByOrNull { (_, list) -> list.maxOf { it.updatedAt } }?.key ?: return emptyMap()
        return ai.filter { it.event == event }.associateBy { it.team }
    }

    /** The event's teams from the GPU machine heard from most recently, merged across machines at that event. */
    fun roster(rosters: Collection<EventRoster>): List<String> {
        val withTeams = rosters.filter { it.teams.isNotEmpty() }
        val newest = withTeams.maxByOrNull { it.updatedAt } ?: return emptyList()
        return withTeams.filter { it.event == newest.event }.flatMap { it.teams }.distinct().sortedWith(teamOrder)
    }

    /**
     * Teams to visit in the pits: Parallax's event roster when there is one,
     * otherwise every team on the match schedule or seen in reports, AI results or pit visits.
     */
    fun pitChecklist(
        rosters: Collection<EventRoster>,
        scheduled: Collection<String>,
        reported: Collection<String>,
        ai: Collection<String>,
        pits: Collection<String>,
    ): List<String> {
        roster(rosters).takeIf { it.isNotEmpty() }?.let { return it }
        return (scheduled + reported + ai + pits)
            .map { it.trim() }
            .filter { it.isNotEmpty() && it.length <= 5 && it.all(Char::isDigit) }
            .distinct()
            .sortedWith(teamOrder)
    }

    val teamOrder: Comparator<String> = compareBy<String>({ it.toIntOrNull() ?: Int.MAX_VALUE }, { it })
}
