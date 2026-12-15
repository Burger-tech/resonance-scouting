package org.chatfieldrobotics.scouting.data

import org.json.JSONException
import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom

/** The public service: dashboard, auth service and CouchDB. */
object Cloud {
    const val DASHBOARD = "https://scout.chatfieldrobotics.org"
    private const val DEFAULT_AUTH = "https://auth.chatfieldrobotics.org"
    private const val DEFAULT_COUCH = "https://db.burgernet.work"

    /** Where Google/GitHub sign-in hands back to the app (see AndroidManifest and auth/src/api.ts). */
    const val APP_RETURN = "org.chatfieldrobotics.scouting://auth"

    data class Endpoints(val authUrl: String, val couchUrl: String)

    /** The dashboard publishes its servers in config.json; fall back to the known ones. */
    suspend fun endpoints(): Endpoints {
        val fallback = Endpoints(DEFAULT_AUTH, DEFAULT_COUCH)
        return runCatching {
            val res = Http.request("GET", "$DASHBOARD/config.json", timeoutMs = 8_000)
            if (!res.ok) return fallback
            val json = res.json()
            Endpoints(
                authUrl = json.optString("authUrl").ifBlank { DEFAULT_AUTH }.trimEnd('/'),
                couchUrl = json.optString("couchUrl").ifBlank { DEFAULT_COUCH }.trimEnd('/'),
            )
        }.getOrDefault(fallback)
    }
}

data class TeamMembership(val number: Int, val name: String, val role: String, val db: String)
data class JoinRequest(val team: Int, val name: String)
data class Me(val id: String, val name: String, val email: String, val team: TeamMembership?, val request: JoinRequest?)
data class AccessToken(val token: String, val expiresAt: Long)
data class SessionResult(val refreshToken: String, val access: AccessToken, val me: Me)

/** Client for the auth service (auth/ in this repo). */
class CloudAuth(private val base: String) {
    private fun url(path: String) = "${base.trimEnd('/')}$path"

    private suspend fun call(method: String, path: String, body: JSONObject? = null, bearer: String? = null): JSONObject {
        val headers = bearer?.let { mapOf("Authorization" to "Bearer $it") } ?: emptyMap()
        val res = Http.request(method, url(path), headers, body?.toString())
        if (!res.ok) throw Http.errorOf(res, "The sign-in service returned an error (HTTP ${res.status}).")
        return res.json()
    }

    suspend fun providers(): List<String> = runCatching {
        val arr = call("GET", "/config").optJSONArray("providers")
        (0 until (arr?.length() ?: 0)).map { arr!!.getString(it) }
    }.getOrDefault(emptyList())

    suspend fun login(email: String, password: String): SessionResult =
        session(call("POST", "/login", JSONObject().put("email", email).put("password", password)))

    suspend fun signup(name: String, email: String, password: String): SessionResult =
        session(call("POST", "/signup", JSONObject().put("name", name).put("email", email).put("password", password)))

    suspend fun exchange(code: String, verifier: String): SessionResult =
        session(call("POST", "/oauth/exchange", JSONObject().put("code", code).put("verifier", verifier)))

    /** Collects a browser sign-in with the PKCE verifier alone; null while it hasn't finished. */
    suspend fun claim(verifier: String): SessionResult? = try {
        session(call("POST", "/oauth/claim", JSONObject().put("verifier", verifier)))
    } catch (e: HttpException) {
        if (e.status == 404) null else throw e
    }

    /**
     * Finishes a browser sign-in the app started: with the code from the link back to the app,
     * or with the verifier alone. Null while the browser part hasn't finished.
     */
    suspend fun finishBrowserSignIn(code: String?, verifier: String): SessionResult? {
        if (code == null) return claim(verifier)
        return try {
            exchange(code, verifier)
        } catch (e: HttpException) {
            // The link's code lasts two minutes (or its answer got lost); the verifier still collects the sign-in.
            if (e.status == 401) claim(verifier) ?: throw e else throw e
        }
    }

    /** A fresh access token (and the latest account details) from a refresh token. */
    suspend fun refresh(refreshToken: String): Pair<AccessToken, Me> {
        val json = call("POST", "/token", JSONObject().put("refreshToken", refreshToken))
        return parsed { access(json) to parseMe(json.getJSONObject("me")) }
    }

    suspend fun logout(refreshToken: String) {
        runCatching { call("POST", "/logout", JSONObject().put("refreshToken", refreshToken)) }
    }

    /** Null when the team isn't on the service yet. */
    suspend fun teamInfo(number: Int): String? = try {
        call("GET", "/teams/$number").optString("name")
    } catch (e: HttpException) {
        if (e.status == 404) null else throw e
    }

    suspend fun createTeam(token: String, number: Int, name: String): Me =
        call("POST", "/teams", JSONObject().put("number", number).put("name", name), token).let { parsed { parseMe(it.getJSONObject("me")) } }

    suspend fun requestJoin(token: String, number: Int): Me =
        parseMe(call("POST", "/teams/$number/requests", JSONObject(), token))

    suspend fun cancelRequest(token: String): Me = parseMe(call("DELETE", "/me/request", null, token))

    fun oauthStartUrl(provider: String, challenge: String): String =
        url("/oauth/$provider/start?return=${Http.encode(Cloud.APP_RETURN)}&challenge=$challenge")

    private fun access(json: JSONObject) = AccessToken(json.getString("accessToken"), json.getLong("expiresAt"))

    private fun session(json: JSONObject) = parsed {
        SessionResult(json.getString("refreshToken"), access(json), parseMe(json.getJSONObject("me")))
    }

    companion object {
        /** A reply missing what the app expects is a server problem to retry, not a crash. */
        internal inline fun <T> parsed(block: () -> T): T = try {
            block()
        } catch (e: JSONException) {
            throw HttpException("The sign-in service's answer didn't make sense. Try again, or check for an app update.", null)
        }

        fun parseMe(json: JSONObject): Me = parsed {
            val user = json.getJSONObject("user")
            val team = json.optJSONObject("team")?.let {
                TeamMembership(it.getInt("number"), it.optString("name"), it.optString("role"), it.getString("db"))
            }
            val request = json.optJSONObject("request")?.let { JoinRequest(it.getInt("team"), it.optString("name")) }
            Me(user.getString("id"), user.optString("name"), user.optString("email"), team, request)
        }
    }
}

/** PKCE (RFC 7636) for the browser sign-in: the app keeps the verifier, the browser only sees the challenge. */
object Pkce {
    fun verifier(random: SecureRandom = SecureRandom()): String {
        val bytes = ByteArray(32).also(random::nextBytes)
        return base64Url(bytes)
    }

    fun challenge(verifier: String): String =
        base64Url(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))

    /** Unpadded base64url, without android.util so it runs in unit tests. */
    fun base64Url(bytes: ByteArray): String {
        val alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
        val out = StringBuilder()
        var i = 0
        while (i < bytes.size) {
            val b0 = bytes[i].toInt() and 0xff
            val b1 = if (i + 1 < bytes.size) bytes[i + 1].toInt() and 0xff else -1
            val b2 = if (i + 2 < bytes.size) bytes[i + 2].toInt() and 0xff else -1
            out.append(alphabet[b0 shr 2])
            out.append(alphabet[((b0 and 3) shl 4) or (if (b1 >= 0) b1 shr 4 else 0)])
            if (b1 >= 0) out.append(alphabet[((b1 and 15) shl 2) or (if (b2 >= 0) b2 shr 6 else 0)])
            if (b2 >= 0) out.append(alphabet[b2 and 63])
            i += 3
        }
        return out.toString()
    }
}
