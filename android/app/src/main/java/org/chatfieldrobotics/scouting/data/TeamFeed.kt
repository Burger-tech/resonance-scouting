package org.chatfieldrobotics.scouting.data

import org.json.JSONArray
import org.json.JSONObject

/**
 * What the tablet asks the team database for. The database also holds every past event, a photo with each
 * pit report and Parallax's robot paths, which together are most of its size, so CouchDB picks out the
 * active event's documents and leaves out the big fields. Photos load one at a time ([SyncEngine.photo]).
 */
internal object TeamFeed {
    /**
     * Every field the tablet reads from a team document, except pit photos. A field missing here never
     * reaches the tablet, so add new ones (TeamFeedTest checks the report fields).
     */
    val FIELDS = listOf(
        "_id", "type", "event", "timestamp", "scouterName", "scoutingTeam", "answers", "history",
        // Match reports
        "matchNumber", "robotNumber", "autoPerformance", "pointScoring", "special", "defense", "text",
        // Pit reports
        "team", "drivetrain", "weightLb", "autoStarts", "autoRoutines", "scoring", "endgame", "notes", "photoFrom",
        // Team settings and event plans
        "activeEvent", "matchScouting", "schedule", "roster", "shifts", "fields",
        // Parallax results and GPU machines
        "updatedAt", "summary", "ranks", "matches", "parallax.event", "parallax.teams",
    )

    /** The body of `_changes?filter=_selector`: what belongs to [event] ("": reports from before events), and [deleted] ones. */
    fun query(event: String, deleted: Boolean): String {
        val here = if (event.isNotEmpty()) JSONObject().put("event", event)
        else any(JSONObject().put("event", exists(false)), JSONObject().put("event", ""))
        val report = any(
            JSONObject().put("type", oneOf("match", "pit", "removed-match", "removed-pit")),
            // The oldest match reports have no type.
            JSONObject().put("type", exists(false)).put("robotNumber", exists(true)),
        )
        val wanted = mutableListOf(
            JSONObject().put("_id", if (event.isEmpty()) SETTINGS_ID else oneOf(SETTINGS_ID, "event-$event")),
            JSONObject().put("type", "gpu"),
            // Without an active event, the tablet shows the event with the newest results.
            JSONObject().put("type", "ai").apply { if (event.isNotEmpty()) put("event", event) },
            JSONObject().put("\$and", JSONArray(listOf(here, report))),
        )
        if (deleted) wanted += JSONObject().put("_deleted", true)
        return JSONObject().put("selector", any(*wanted.toTypedArray())).put("fields", JSONArray(FIELDS)).toString()
    }

    private fun any(vararg of: JSONObject) = JSONObject().put("\$or", JSONArray(of.toList()))
    private fun oneOf(vararg of: String) = JSONObject().put("\$in", JSONArray(of.toList()))
    private fun exists(yes: Boolean) = JSONObject().put("\$exists", yes)
}
