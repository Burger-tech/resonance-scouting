package org.chatfieldrobotics.scouting.data

import java.net.URI

/**
 * Finds the scouting database from whatever address a team types for its own
 * server: the dashboard (http://10.0.0.5:8080, which publishes config.json and
 * proxies CouchDB at /couchdb), CouchDB itself (http://10.0.0.5:5984), or a
 * database URL (http://10.0.0.5:5984/scouting).
 */
object SelfHosted {
    const val DEFAULT_DB = "scouting"

    data class Found(val couchUrl: String, val db: String, val teamNumber: String, val address: String)

    /** "10.0.0.5:8080/" -> "http://10.0.0.5:8080". Null when it can't be an address. */
    fun normalize(input: String): String? {
        var s = input.trim().trimEnd('/')
        if (s.isEmpty() || s.contains(' ')) return null
        val scheme = Regex("^https?://", RegexOption.IGNORE_CASE).find(s)
        s = if (scheme == null) "http://$s" else scheme.value.lowercase() + s.substring(scheme.value.length)
        return runCatching { URI(s) }.getOrNull()?.takeIf { !it.host.isNullOrBlank() }?.let { s }
    }

    /** Candidate base addresses: as typed, then the installer's default ports when none was given. */
    fun candidates(base: String): List<String> {
        val uri = URI(base)
        if (uri.port != -1 || !uri.path.isNullOrEmpty()) return listOf(base)
        val root = "${uri.scheme}://${uri.host}"
        return listOf(base, "$root:8080", "$root:5984").distinct()
    }

    /** Resolves a possibly relative couchUrl from config.json against the dashboard address. */
    fun resolve(base: String, couchUrl: String): String =
        URI("$base/").resolve(couchUrl.trim()).toString().trimEnd('/')

    suspend fun discover(input: String): Found {
        val base = normalize(input) ?: throw HttpException("Enter the server's address, like 192.168.1.20:8080.", null)
        var lastError: HttpException? = null
        for (candidate in candidates(base)) {
            try {
                probe(candidate)?.let { return it.copy(address = candidate) }
            } catch (e: HttpException) {
                lastError = e
            }
        }
        throw lastError ?: HttpException(
            "Found something at ${Http.hostOf(base)}, but not a Resonance Scouting server. Use the address the installer printed.",
            null,
        )
    }

    private suspend fun probe(base: String): Found? {
        // A dashboard install: config.json says where CouchDB and the database are.
        val config = runCatching { Http.request("GET", "$base/config.json", timeoutMs = 6_000) }.getOrNull()
        if (config != null && config.ok) {
            val json = runCatching { config.json() }.getOrNull()
            if (json != null && json.has("couchUrl")) {
                val couch = resolve(base, json.optString("couchUrl").ifBlank { "/couchdb" })
                val db = json.optString("db").ifBlank { DEFAULT_DB }
                checkDb(couch, db)
                return Found(couch, db, json.optString("teamNumber"), base)
            }
        }
        val root = Http.request("GET", base, timeoutMs = 6_000)
        val json = runCatching { root.json() }.getOrNull() ?: return null
        return when {
            // CouchDB's welcome message: use the default database.
            root.ok && json.has("couchdb") -> {
                checkDb(base, DEFAULT_DB)
                Found(base, DEFAULT_DB, "", base)
            }
            // A database URL.
            root.ok && json.has("db_name") -> {
                val db = json.getString("db_name")
                Found(base.removeSuffix("/$db").removeSuffix("/" + Http.encode(db)), db, "", base)
            }
            else -> null
        }
    }

    private suspend fun checkDb(couch: String, db: String) {
        val res = Http.request("GET", "$couch/${Http.encode(db)}", timeoutMs = 6_000)
        when {
            res.ok -> if (!res.json().has("db_name")) throw HttpException(HttpResponse.NOT_JSON, null)
            res.status == 404 -> throw HttpException("The server is up, but it has no \"$db\" database yet. Re-run the installer on that computer.", 404)
            res.status == 401 || res.status == 403 ->
                throw HttpException("The server needs a login for \"$db\". Self-hosted installs are normally open; check the server.", res.status)
            else -> throw Http.errorOf(res, "The server answered with HTTP ${res.status}.")
        }
    }
}
