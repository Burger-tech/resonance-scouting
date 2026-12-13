package org.chatfieldrobotics.scouting.data

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.Settings

/**
 * The USB route to a self-hosted server.
 *
 * A self-hosted server's USB sync (selfhost/usb in the repo) watches for tablets
 * plugged into its computer with USB debugging on. It copies their report files
 * into the database itself, and opens a tunnel (adb reverse) so that, while the
 * cable is in, http://127.0.0.1:5984 on the tablet is the team's database. Sync
 * then goes over the cable: no Wi-Fi needed, which is how most events are.
 */
object UsbLink {
    const val COUCH_URL = "http://127.0.0.1:5984"
    const val DB = "scouting"

    val connection = Connection(ServerMode.SELF_HOSTED, couchUrl = COUCH_URL, db = DB, address = "USB")

    /** Sync state for reports copied over the cable. */
    val targetKey: String get() = connection.targetKey

    /** Whether a server is on the other end of the cable. Quick: nothing listens there otherwise. */
    suspend fun reachable(): Boolean {
        val res = runCatching { Http.request("GET", "$COUCH_URL/$DB", timeoutMs = 3_000) }.getOrNull() ?: return false
        return res.ok && runCatching { res.json().optString("db_name") }.getOrNull() == DB
    }

    /** USB debugging, which the server needs to see the tablet. */
    fun debuggingOn(context: Context): Boolean = global(context, Settings.Global.ADB_ENABLED)

    /** Developer options unlocked (tap Build number 7 times), where USB debugging lives. */
    fun developerOptionsOn(context: Context): Boolean = global(context, Settings.Global.DEVELOPMENT_SETTINGS_ENABLED)

    /** Opens Developer options if they're unlocked, otherwise About tablet (where Build number is). */
    fun openSettings(context: Context) {
        val action = if (developerOptionsOn(context)) Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS else Settings.ACTION_DEVICE_INFO_SETTINGS
        for (a in listOf(action, Settings.ACTION_SETTINGS)) {
            try {
                context.startActivity(Intent(a).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                return
            } catch (_: ActivityNotFoundException) {
            } catch (_: SecurityException) {
            }
        }
    }

    /** Calls [changed] when USB debugging or Developer options are switched; returns a function that stops watching. */
    fun watchSettings(context: Context, changed: () -> Unit): () -> Unit {
        val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
            override fun onChange(selfChange: Boolean) = changed()
        }
        val resolver = context.contentResolver
        runCatching {
            for (name in listOf(Settings.Global.ADB_ENABLED, Settings.Global.DEVELOPMENT_SETTINGS_ENABLED)) {
                resolver.registerContentObserver(Settings.Global.getUriFor(name), false, observer)
            }
        }
        return { runCatching { resolver.unregisterContentObserver(observer) } }
    }

    private fun global(context: Context, name: String): Boolean =
        runCatching { Settings.Global.getInt(context.contentResolver, name, 0) == 1 }.getOrDefault(false)
}
