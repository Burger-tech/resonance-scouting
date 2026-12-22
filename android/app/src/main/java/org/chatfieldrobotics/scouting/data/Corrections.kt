package org.chatfieldrobotics.scouting.data

import android.content.Context
import org.chatfieldrobotics.scouting.MatchData
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Fixes a scout made on this tablet to a report it had already uploaded. Sync
 * sends each one again over the server's copy, keeping the earlier fields in
 * the report's history the way a fix on the dashboard does.
 */
internal object Corrections {
    /** How long a scout can fix a report after saving it; the dashboard uses the same window. */
    const val WINDOW_MS = 30 * 60_000L

    /** Long enough for a tablet that's offline all day to sync its fixes later. */
    private const val KEEP_MS = 7 * 86_400_000L

    /** The fields a scout can change. */
    private val FIELDS = listOf("matchNumber", "robotNumber", "autoPerformance", "pointScoring", "special", "defense", "text", "answers")

    data class Fix(val by: String, val at: Long, val before: String)

    fun canFix(match: MatchData, now: Long = System.currentTimeMillis()) = match.timestamp > 0 && now - match.timestamp in 0 until WINDOW_MS

    /** The earlier fields, as the dashboard's history keeps them. */
    fun before(match: MatchData): String = JSONObject()
        .put("matchNumber", match.matchNumber)
        .put("robotNumber", match.robotNumber)
        .put("autoPerformance", match.autoPerformance)
        .put("pointScoring", match.pointScoring)
        .put("special", match.special)
        .put("text", match.text)
        .toString()

    /** What to PUT over the server's [current] copy, or null when the fix is already there or the report was removed. */
    fun patch(current: JSONObject, local: JSONObject, fix: Fix): JSONObject? {
        if (current.optString("type", "match") != "match") return null
        val history = current.optJSONArray("history") ?: JSONArray()
        for (i in 0 until history.length()) {
            val entry = history.optJSONObject(i) ?: continue
            if (entry.optLong("at") == fix.at && entry.optString("by") == fix.by) return null
        }
        val next = JSONObject(current.toString())
        for (key in FIELDS) if (local.has(key)) next.put(key, local.get(key)) else next.remove(key)
        history.put(JSONObject().put("by", fix.by).put("at", fix.at).put("before", fix.before))
        return next.put("history", history)
    }

    private fun file(context: Context) = File(context.filesDir, "corrections.json")

    fun load(context: Context, now: Long = System.currentTimeMillis()): MutableMap<String, Fix> = runCatching {
        val o = JSONObject(file(context).readText())
        o.keys().asSequence().mapNotNull { id ->
            o.optJSONObject(id)?.let { id to Fix(it.optString("by"), it.optLong("at"), it.optString("before")) }
        }.filter { now - it.second.at < KEEP_MS }.toMap(mutableMapOf())
    }.getOrElse { mutableMapOf() }

    fun add(context: Context, id: String, fix: Fix) {
        val all = load(context)
        all[id] = fix
        atomicWrite(file(context), JSONObject(all.mapValues { (_, f) -> JSONObject().put("by", f.by).put("at", f.at).put("before", f.before) } as Map<*, *>).toString())
    }
}
