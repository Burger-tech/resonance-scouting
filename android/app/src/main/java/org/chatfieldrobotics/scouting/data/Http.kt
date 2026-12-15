package org.chatfieldrobotics.scouting.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** An HTTP error with the server's reason, or a network failure when [status] is null. */
class HttpException(message: String, val status: Int?, val code: String? = null) : IOException(message) {
    /** Offline, busy or briefly broken: worth trying again rather than giving up. */
    val transient: Boolean get() = status == null || status >= 500 || status == 408 || status == 429
}

data class HttpResponse(val status: Int, val body: String) {
    val ok: Boolean get() = status in 200..299
    /**
     * The body as JSON. Anything else (a Wi-Fi sign-in page, a proxy's error page)
     * is a network problem rather than an answer from the server.
     */
    fun json(): JSONObject = if (body.isBlank()) JSONObject() else try {
        JSONObject(body)
    } catch (e: JSONException) {
        throw HttpException(NOT_JSON, null)
    }

    /** CouchDB's answer to a saved document: {"ok": true, "id": ..., "rev": ...}. */
    val savedDocument: Boolean get() = ok && runCatching { json().optBoolean("ok") }.getOrDefault(false)

    companion object {
        const val NOT_JSON = "Got a web page instead of the server's answer. If the Wi-Fi has a sign-in page, open a browser and sign in first."
    }
}

/** Small blocking-IO wrapper around HttpURLConnection, run on Dispatchers.IO. */
object Http {
    private const val USER_AGENT = "ResonanceScouting-Android"

    suspend fun request(
        method: String,
        url: String,
        headers: Map<String, String> = emptyMap(),
        body: String? = null,
        timeoutMs: Int = 15_000,
    ): HttpResponse = withContext(Dispatchers.IO) {
        val conn = try {
            (URL(url).openConnection() as HttpURLConnection)
        } catch (e: Exception) {
            throw HttpException("That address isn't valid.", null)
        }
        try {
            conn.requestMethod = method
            conn.connectTimeout = 10_000
            conn.readTimeout = timeoutMs
            conn.instanceFollowRedirects = true
            conn.setRequestProperty("User-Agent", USER_AGENT)
            conn.setRequestProperty("Accept", "application/json")
            headers.forEach { (k, v) -> conn.setRequestProperty(k, v) }
            if (body != null) {
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json")
                conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val status = conn.responseCode
            val stream = if (status in 200..399) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            HttpResponse(status, text)
        } catch (e: HttpException) {
            throw e
        } catch (e: IOException) {
            throw HttpException("Can't reach ${hostOf(url)}. Check the Wi-Fi and the address.", null)
        } finally {
            conn.disconnect()
        }
    }

    /** The server's error message from a CouchDB ({reason}) or auth-service ({error, code}) body. */
    /** The auth service says `{error: <code>, message: <for people>}`; CouchDB says `{error, reason}`. */
    fun errorOf(res: HttpResponse, fallback: String): HttpException {
        val json = runCatching { res.json() }.getOrNull()
        val message = json?.optString("message")?.takeIf { it.isNotBlank() }
            ?: json?.optString("reason")?.takeIf { it.isNotBlank() }
            ?: json?.optString("error")?.takeIf { it.isNotBlank() && it != "unauthorized" && it != "forbidden" }
            ?: fallback
        val code = json?.optString("code")?.takeIf { it.isNotBlank() } ?: json?.optString("error")?.takeIf { it.isNotBlank() }
        return HttpException(message, res.status, code)
    }

    fun hostOf(url: String): String = runCatching { URL(url).host }.getOrNull()?.takeIf { it.isNotBlank() } ?: url

    fun basic(username: String, password: String): String =
        "Basic " + android.util.Base64.encodeToString("$username:$password".toByteArray(Charsets.UTF_8), android.util.Base64.NO_WRAP)

    fun encode(segment: String): String = java.net.URLEncoder.encode(segment, "UTF-8").replace("+", "%20")
}
