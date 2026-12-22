package org.chatfieldrobotics.scouting.data

import org.chatfieldrobotics.scouting.LEGACY_DEFENSE
import org.chatfieldrobotics.scouting.MatchData
import org.chatfieldrobotics.scouting.specialOptions
import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * Report ids and the CouchDB document format, shared with the web dashboard
 * (web/src/lib/scout.ts): `m-<match>-<team>-<timestamp>-<6 hex>`, URL-safe and
 * unique per save.
 */
object Reports {
    /** "09068" → "9068", so one team's reports group together (same as the dashboard); anything but plain digits is kept. */
    fun canonicalNumber(s: String): String {
        val t = s.trim()
        return if (t.isNotEmpty() && t.all(Char::isDigit)) t.trimStart('0').ifEmpty { "0" } else t
    }

    private fun slug(s: String) = s.trim().replace(Regex("[^A-Za-z0-9]+"), "_").take(24).ifEmpty { "x" }

    fun newId(matchNumber: String, robotNumber: String, timestamp: Long, random: SecureRandom = SecureRandom()): String {
        val bytes = ByteArray(3).also(random::nextBytes)
        return id(matchNumber, robotNumber, timestamp, bytes.joinToString("") { "%02x".format(it) })
    }

    /** Reports saved before ids existed get a stable id from their file name, so they upload exactly once. */
    fun legacyId(matchNumber: String, robotNumber: String, timestamp: Long, fileName: String): String {
        val hash = MessageDigest.getInstance("SHA-256").digest(fileName.toByteArray()).take(3)
        return id(matchNumber, robotNumber, timestamp, hash.joinToString("") { "%02x".format(it) })
    }

    private fun id(matchNumber: String, robotNumber: String, timestamp: Long, suffix: String) =
        "m-${slug(matchNumber)}-${slug(robotNumber)}-$timestamp-$suffix"

    /** The document PUT to CouchDB. */
    fun toDocument(match: MatchData): JSONObject = JSONObject(match.toJsonString())
        .apply { remove("id") }
        .put("_id", match.id)
        .put("type", "match")
        .put("source", "android")

    /** A match report from a CouchDB document, or null for anything else (design docs, pit reports, ...). */
    fun fromDocument(doc: JSONObject): MatchData? {
        val id = doc.optString("_id")
        if (id.isEmpty() || id.startsWith("_design/")) return null
        if (doc.has("type") && doc.optString("type") != "match") return null
        if (!doc.has("robotNumber") || !doc.has("matchNumber")) return null
        return MatchData(
            matchNumber = canonicalNumber(doc.optString("matchNumber", "N/A")),
            scouterName = doc.optString("scouterName", "Unknown"),
            scoutingTeam = doc.optString("scoutingTeam", "Unknown"),
            robotNumber = canonicalNumber(doc.optString("robotNumber", "Unknown")),
            autoPerformance = doc.optString("autoPerformance", "0"),
            pointScoring = doc.optString("pointScoring", "0"),
            special = statusOf(doc),
            defense = defenseOf(doc),
            text = doc.optString("text", ""),
            timestamp = doc.optLong("timestamp", 0L),
            id = id,
            event = doc.optString("event"),
            answers = doc.answers(),
            corrected = doc.has("history"),
        )
    }

    /** Older reports wrote defense as the status; those read as a normal match with defense. */
    fun statusOf(doc: JSONObject): String =
        doc.optString("special", "None").let { if (it == LEGACY_DEFENSE) specialOptions.first() else it }

    fun defenseOf(doc: JSONObject): Boolean = doc.optBoolean("defense") || doc.optString("special") == LEGACY_DEFENSE

    /**
     * Whether an admin took this report out of the event on the dashboard (`type` "removed-match" or
     * "removed-pit"). It stays in the database, so it can be restored and no tablet uploads it again.
     */
    fun isRemoved(doc: JSONObject): Boolean = doc.optString("type").let { it == "removed-match" || it == "removed-pit" }

    /**
     * Tablet reports first (they're the freshest copy), then everything else from the server. [removed] ones are
     * left out. A server copy someone corrected wins, unless the scout has a fix of their own on the way ([fixing]).
     */
    fun merge(local: List<MatchData>, remote: Collection<MatchData>, removed: Set<String> = emptySet(), fixing: Set<String> = emptySet()): List<MatchData> {
        val byId = LinkedHashMap<String, MatchData>()
        remote.forEach { byId[it.id] = it }
        local.forEach { if (it.id !in removed && (byId[it.id]?.corrected != true || it.id in fixing)) byId[it.id] = it }
        return byId.values.sortedWith(compareBy({ it.matchNumber.toIntOrNull() ?: Int.MAX_VALUE }, { it.timestamp }))
    }
}
