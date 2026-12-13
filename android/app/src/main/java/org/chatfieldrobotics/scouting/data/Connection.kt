package org.chatfieldrobotics.scouting.data

import android.content.Context
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import org.chatfieldrobotics.scouting.dataStore

/**
 * Where this tablet sends its reports.
 *
 *  - CLOUD: the public service (scout.chatfieldrobotics.org). Sign in with an
 *    account, or with a team's tablet login from the dashboard.
 *  - SELF_HOSTED: a team's own server on the event network. No sign-in; just
 *    the address of the install (dashboard or CouchDB).
 *  - OFFLINE: reports stay on the tablet until a server is set up.
 */
enum class ServerMode { CLOUD, SELF_HOSTED, OFFLINE }

/** How the tablet authenticates to CouchDB. */
sealed interface CouchAuth {
    data object None : CouchAuth
    data class Basic(val username: String, val password: String) : CouchAuth
    /** Account sign-in: short-lived JWTs from the auth service, refreshed with [refreshToken]. */
    data class Account(val authUrl: String, val refreshToken: String) : CouchAuth
}

data class Connection(
    val mode: ServerMode,
    /** CouchDB server root, e.g. https://db.example.org or http://10.0.0.5:8080/couchdb */
    val couchUrl: String = "",
    val db: String = "",
    val auth: CouchAuth = CouchAuth.None,
    /** FRC team the tablet scouts for, when the server knows it. */
    val teamNumber: String = "",
    val teamName: String = "",
    /** Signed-in account (cloud accounts only), for display. */
    val accountName: String = "",
    val accountEmail: String = "",
    /** What the user typed for a self-hosted server, shown back in Settings. */
    val address: String = "",
) {
    val canSync: Boolean get() = mode != ServerMode.OFFLINE && couchUrl.isNotBlank() && db.isNotBlank()

    /** Identifies the database; sync state is kept per target so switching servers re-uploads everything. */
    val targetKey: String get() = "${couchUrl.trimEnd('/')}|$db"

    val summary: String
        get() = when (mode) {
            ServerMode.CLOUD -> if (teamNumber.isNotBlank()) "Cloud · FRC $teamNumber" else "Cloud"
            ServerMode.SELF_HOSTED -> "Self-hosted · ${address.ifBlank { couchUrl }.removePrefix("http://").removePrefix("https://")}"
            ServerMode.OFFLINE -> "This tablet only"
        }
}

object ConnectionStore {
    private val MODE = stringPreferencesKey("server_mode")
    private val COUCH_URL = stringPreferencesKey("couch_url")
    private val DB = stringPreferencesKey("couch_db")
    private val AUTH_KIND = stringPreferencesKey("auth_kind")
    private val USERNAME = stringPreferencesKey("auth_username")
    private val PASSWORD = stringPreferencesKey("auth_password")
    private val AUTH_URL = stringPreferencesKey("auth_url")
    private val REFRESH_TOKEN = stringPreferencesKey("auth_refresh_token")
    private val TEAM = stringPreferencesKey("server_team_number")
    private val TEAM_NAME = stringPreferencesKey("server_team_name")
    private val ACCOUNT_NAME = stringPreferencesKey("account_name")
    private val ACCOUNT_EMAIL = stringPreferencesKey("account_email")
    private val ADDRESS = stringPreferencesKey("server_address")

    /** Null until the first-run setup has been completed. */
    fun flow(context: Context): Flow<Connection?> = context.dataStore.data.map(::read)

    suspend fun current(context: Context): Connection? = flow(context).first()

    private fun read(p: Preferences): Connection? {
        val mode = p[MODE]?.let { runCatching { ServerMode.valueOf(it) }.getOrNull() } ?: return null
        val auth = when (p[AUTH_KIND]) {
            "basic" -> CouchAuth.Basic(p[USERNAME].orEmpty(), p[PASSWORD].orEmpty())
            "account" -> CouchAuth.Account(p[AUTH_URL].orEmpty(), p[REFRESH_TOKEN].orEmpty())
            else -> CouchAuth.None
        }
        return Connection(
            mode = mode,
            couchUrl = p[COUCH_URL].orEmpty(),
            db = p[DB].orEmpty(),
            auth = auth,
            teamNumber = p[TEAM].orEmpty(),
            teamName = p[TEAM_NAME].orEmpty(),
            accountName = p[ACCOUNT_NAME].orEmpty(),
            accountEmail = p[ACCOUNT_EMAIL].orEmpty(),
            address = p[ADDRESS].orEmpty(),
        )
    }

    suspend fun save(context: Context, c: Connection) {
        context.dataStore.edit { p ->
            p[MODE] = c.mode.name
            p[COUCH_URL] = c.couchUrl
            p[DB] = c.db
            p[TEAM] = c.teamNumber
            p[TEAM_NAME] = c.teamName
            p[ACCOUNT_NAME] = c.accountName
            p[ACCOUNT_EMAIL] = c.accountEmail
            p[ADDRESS] = c.address
            listOf(USERNAME, PASSWORD, AUTH_URL, REFRESH_TOKEN).forEach { p.remove(it) }
            when (val a = c.auth) {
                CouchAuth.None -> p[AUTH_KIND] = "none"
                is CouchAuth.Basic -> {
                    p[AUTH_KIND] = "basic"
                    p[USERNAME] = a.username
                    p[PASSWORD] = a.password
                }
                is CouchAuth.Account -> {
                    p[AUTH_KIND] = "account"
                    p[AUTH_URL] = a.authUrl
                    p[REFRESH_TOKEN] = a.refreshToken
                }
            }
        }
    }

    /** Back to first-run setup. Reports on the tablet are kept. */
    suspend fun clear(context: Context) {
        context.dataStore.edit { p ->
            listOf(MODE, COUCH_URL, DB, AUTH_KIND, USERNAME, PASSWORD, AUTH_URL, REFRESH_TOKEN, TEAM, TEAM_NAME, ACCOUNT_NAME, ACCOUNT_EMAIL, ADDRESS)
                .forEach { p.remove(it) }
        }
    }
}
