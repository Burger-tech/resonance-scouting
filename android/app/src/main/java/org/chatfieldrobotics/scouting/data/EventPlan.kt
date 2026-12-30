package org.chatfieldrobotics.scouting.data

import android.content.Context
import android.os.BatteryManager
import kotlinx.coroutines.flow.first
import org.chatfieldrobotics.scouting.MatchSchedule
import org.chatfieldrobotics.scouting.SCOUTER_NAME
import org.chatfieldrobotics.scouting.STATION
import org.chatfieldrobotics.scouting.ScoutingRepository
import org.chatfieldrobotics.scouting.suggestNextMatch
import org.chatfieldrobotics.scouting.dataStore
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** An event's own question. [options] are the choices of a "choice" question. */
data class Question(val form: String, val label: String, val kind: String, val options: List<String> = emptyList())
data class Shift(val from: Int, val to: Int, val names: List<String>)
data class EventPlan(
    val event: String = "",
    val schedule: Map<String, MatchSchedule> = emptyMap(),
    val roster: List<String> = emptyList(),
    val shifts: List<Shift> = emptyList(),
    val fields: List<Question> = emptyList(),
) {
    /** Null leaves manual seat selection in charge. An empty string denotes a break. */
    fun seat(match: String, name: String): String? {
        if (name.isBlank()) return null
        // Qualifications by number; playoffs ("sf2m1") keep the seats of the last shift; anything else has none.
        val number = match.toIntOrNull()
        val shift = when {
            number != null -> shifts.find { number in it.from..it.to }
            PLAYOFF.matches(match.trim().lowercase()) -> shifts.maxByOrNull { it.to }
            else -> null
        } ?: return null
        val index = shift.names.indexOfFirst { it.equals(name.trim(), true) }
        if (index >= 0) return listOf("R1","R2","R3","B1","B2","B3").getOrNull(index)
        return if (shifts.any { s -> s.names.any { it.equals(name.trim(), true) } }) "" else null
    }

    /** Everyone on the shifts, once each: the names scouts pick from. The roster lists teams, not scouts. */
    val scoutNames: List<String> by lazy {
        shifts.flatMap { it.names }.map(String::trim).filter(String::isNotEmpty).distinctBy(String::lowercase)
    }

    companion object {
        private val PLAYOFF = Regex("^(ef|qf|sf|f)\\d+m\\d+$")

        fun parse(key: String, doc: JSONObject?): EventPlan {
            if (key.isBlank() || doc?.optString("event") != key) return EventPlan(key)
            val schedule = doc.objects("schedule").mapNotNull { row ->
                val teams = row.strings("teams")
                val match = row.optString("match")
                if (teams.size != 6 || match.isBlank()) null
                else match to MatchSchedule(match, teams.take(3), teams.drop(3), (row.optDouble("time", 0.0) * 1000).toLong())
            }.toMap()
            val shifts = doc.objects("shifts").map { Shift(it.optInt("from"), it.optInt("to"), it.strings("names")) }
            val fields = doc.objects("fields").map { Question(it.optString("form"), it.optString("label"), it.optString("kind"), it.strings("options")) }
            return EventPlan(key, schedule, doc.strings("roster"), shifts, fields)
        }

        private fun JSONObject.objects(key: String): List<JSONObject> {
            val a = optJSONArray(key) ?: return emptyList()
            return (0 until a.length()).mapNotNull { a.optJSONObject(it) }
        }
        private fun JSONObject.strings(key: String): List<String> {
            val a = optJSONArray(key) ?: JSONArray()
            return (0 until a.length()).map { a.optString(it) }
        }
    }
}

fun JSONObject.answers(): Map<String,String> {
    val a = optJSONObject("answers") ?: return emptyMap()
    return a.keys().asSequence().associateWith { a.optString(it) }
}

/** Only the active schedule, questions and assignments are needed after an offline restart. */
internal object EventCache {
    private fun prefs(context: Context) = context.getSharedPreferences("event-plan", Context.MODE_PRIVATE)
    fun restore(context: Context, target: String): EventPlan {
        val saved = prefs(context)
        if (saved.getString("target", null) != target) return EventPlan()
        return EventPlan.parse(saved.getString("active", "").orEmpty(),
            runCatching { JSONObject(saved.getString("plan", "{}").orEmpty()) }.getOrNull())
    }
    fun save(context: Context, target: String, event: String, plan: String?) {
        prefs(context).edit().putString("target", target).putString("active", event).putString("plan", plan).apply()
    }

    suspend fun heartbeat(context: Context, url: String, headers: Map<String,String>, plan: EventPlan, pending: Int) {
        val store = prefs(context)
        val id = store.getString("id", null) ?: "tablet-${UUID.randomUUID()}".also { store.edit().putString("id", it).apply() }
        val preferences = context.dataStore.data.first()
        val name = preferences[SCOUTER_NAME].orEmpty()
        val reported = ScoutingRepository.loadMatches(context)
        val next = suggestNextMatch(reported, name, plan.schedule, plan, preferences[STATION])
        val station = plan.seat(next, name) ?: preferences[STATION].orEmpty()
        val battery = context.getSystemService(BatteryManager::class.java).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        val endpoint = "$url/$id"
        val old = Http.request("GET", endpoint, headers, timeoutMs = 4000)
        if (!old.ok && old.status != 404) return
        val doc = JSONObject().put("_id", id).put("type","tablet").put("scout",name)
            .put("event",plan.event).put("at",System.currentTimeMillis()).put("pending",pending)
            .put("battery",battery).put("seat",station.ifBlank { if (plan.seat(next, name) == "") "Break" else "" })
            .put("ready", name.isNotBlank() && plan.schedule.isNotEmpty() && (station.isNotEmpty() || plan.shifts.any { s -> s.names.any { it.equals(name,true) } }))
        if (old.ok) doc.put("_rev",old.json().getString("_rev"))
        Http.request("PUT", endpoint, headers, doc.toString(), timeoutMs = 4000)
    }
}
