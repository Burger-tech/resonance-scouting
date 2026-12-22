package org.chatfieldrobotics.scouting.data

import android.content.Context
import org.chatfieldrobotics.scouting.MatchData
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Fixes a scout made on this tablet to a report it saved. Sync sends each one over the
 * server's copy, changing only what the scout changed and keeping the server's earlier
 * values in the report's history, the way a fix on the dashboard does. An entry goes
 * once the server has the fix.
 */
internal object Corrections {
    /** How long a scout can fix a report after saving it; the dashboard uses the same window. */
    const val WINDOW_MS = 30 * 60_000L

    /** Long enough for a tablet that's offline all day to sync its fixes later. */
    private const val KEEP_MS = 7 * 86_400_000L

    /** The fields a scout can change. */
    private val FIELDS = listOf("matchNumber", "robotNumber", "autoPerformance", "pointScoring", "special", "defense", "text", "answers")

    /** [before] holds the report as the scout first saved it, so only what they changed is sent. */
    data class Fix(val by: String, val at: Long, val before: String)

    fun canFix(match: MatchData, now: Long = System.currentTimeMillis()) = match.timestamp > 0 && now - match.timestamp in 0 until WINDOW_MS

    /** The scout's fields of [match], as its document has them. */
    fun before(match: MatchData): String = fieldsOf(Reports.toDocument(match)).toString()

    private fun fieldsOf(doc: JSONObject) = JSONObject().apply { for (key in FIELDS) if (doc.has(key)) put(key, doc.get(key)) }

    private fun same(a: Any?, b: Any?): Boolean = when {
        a == null || b == null -> a == null && b == null
        a is JSONObject && b is JSONObject -> a.keys().asSequence().toSet() == b.keys().asSequence().toSet() && a.keys().asSequence().all { same(a.opt(it), b.opt(it)) }
        else -> a.toString() == b.toString()
    }

    /**
     * What to PUT over the server's [current] copy: the fields the scout changed from [Fix.before],
     * with the server's earlier values added to history. Null when there's nothing to send: the server
     * already has these values, already has this fix, or an admin removed the report.
     */
    fun patch(current: JSONObject, local: JSONObject, fix: Fix): JSONObject? {
        if (current.optString("type", "match") != "match") return null
        val history = current.optJSONArray("history") ?: JSONArray()
        for (i in 0 until history.length()) {
            val entry = history.optJSONObject(i) ?: continue
            if (entry.optLong("at") == fix.at && entry.optString("by") == fix.by) return null
        }
        val saved = runCatching { JSONObject(fix.before) }.getOrDefault(JSONObject())
        val changed = FIELDS.filter { it != "answers" && !same(local.opt(it), saved.opt(it)) && !same(local.opt(it), current.opt(it)) }
        // Answers go one question at a time, so an admin's change to another question stays.
        val mine = local.optJSONObject("answers") ?: JSONObject()
        val first = saved.optJSONObject("answers") ?: JSONObject()
        val theirs = current.optJSONObject("answers") ?: JSONObject()
        val questions = (mine.keys().asSequence() + first.keys().asSequence()).toSet()
            .filter { !same(mine.opt(it), first.opt(it)) && !same(mine.opt(it), theirs.opt(it)) }
        if (changed.isEmpty() && questions.isEmpty()) return null
        val next = JSONObject(current.toString())
        for (key in changed) if (local.has(key)) next.put(key, local.get(key)) else next.remove(key)
        if (questions.isNotEmpty()) {
            val answers = JSONObject(theirs.toString())
            for (q in questions) if (mine.has(q)) answers.put(q, mine.get(q)) else answers.remove(q)
            next.put("answers", answers)
        }
        history.put(JSONObject().put("by", fix.by).put("at", fix.at).put("before", fieldsOf(current).toString()))
        return next.put("history", history)
    }

    private fun file(context: Context) = File(context.filesDir, "corrections.json")

    fun load(context: Context, now: Long = System.currentTimeMillis()): MutableMap<String, Fix> = runCatching {
        val o = JSONObject(file(context).readText())
        o.keys().asSequence().mapNotNull { id ->
            o.optJSONObject(id)?.let { id to Fix(it.optString("by"), it.optLong("at"), it.optString("before")) }
        }.filter { now - it.second.at < KEEP_MS }.toMap(mutableMapOf())
    }.getOrElse { mutableMapOf() }

    private fun save(context: Context, all: Map<String, Fix>) = atomicWrite(
        file(context),
        JSONObject(all.mapValues { (_, f) -> JSONObject().put("by", f.by).put("at", f.at).put("before", f.before) } as Map<*, *>).toString(),
    )

    /** Records a fix. A fix still waiting keeps its first [Fix.before], so the two go up as one. */
    fun add(context: Context, id: String, fix: Fix) {
        val all = load(context)
        all[id] = all[id]?.let { fix.copy(before = it.before) } ?: fix
        save(context, all)
    }

    /** The server has [id]'s fix made at [at] (or none is needed); a newer fix stays. */
    fun done(context: Context, id: String, at: Long) {
        val all = load(context)
        if (all[id]?.at == at && all.remove(id) != null) save(context, all)
    }
}
