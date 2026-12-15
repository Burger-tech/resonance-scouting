package org.chatfieldrobotics.scouting

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings as AndroidSettings
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Checks GitHub Releases for a newer APK and hands it to the system installer.
 *
 * Only runs when the user asks; scouting never depends on the network. Releases are
 * published by `.github/workflows/android-release.yml` (monorepo root) from tags like `v1.2.0`.
 */
object AppUpdater {
    const val REPO = "Burger-tech/resonance-scouting"
    private const val LATEST_URL = "https://api.github.com/repos/$REPO/releases/latest"

    data class Release(
        val version: String,
        val apkUrl: String,
        val apkName: String,
        val sizeBytes: Long,
        val sha256: String?,
        val notes: String,
    )

    fun installedVersion(context: Context): String =
        runCatching {
            context.packageManager.getPackageInfo(context.packageName, 0).versionName
        }.getOrNull() ?: "0"

    /** Returns the latest release, or null when it is not newer than [current]. */
    suspend fun checkForUpdate(current: String): Release? = withContext(Dispatchers.IO) {
        val conn = (URL(LATEST_URL).openConnection() as HttpURLConnection).apply {
            connectTimeout = 10_000
            readTimeout = 15_000
            setRequestProperty("Accept", "application/vnd.github+json")
            setRequestProperty("User-Agent", "ResonanceScouting-Updater")
        }
        try {
            when (val code = conn.responseCode) {
                200 -> Unit
                404 -> throw IOException("No published releases yet")
                else -> throw IOException("GitHub returned HTTP $code")
            }
            val json = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
            val tag = json.getString("tag_name").removePrefix("v")
            if (compareVersions(tag, current) <= 0) return@withContext null
            val assets = json.getJSONArray("assets")
            for (i in 0 until assets.length()) {
                val a = assets.getJSONObject(i)
                val name = a.getString("name")
                if (name.endsWith(".apk")) {
                    val digest = a.optString("digest", "")
                    return@withContext Release(
                        version = tag,
                        apkUrl = a.getString("browser_download_url"),
                        apkName = name,
                        sizeBytes = a.optLong("size", -1),
                        sha256 = digest.takeIf { it.startsWith("sha256:") }?.removePrefix("sha256:"),
                        notes = json.optString("body", ""),
                    )
                }
            }
            throw IOException("Release v$tag has no APK attached")
        } finally {
            conn.disconnect()
        }
    }

    /** Downloads the APK to the app cache, verifying size and SHA-256 when available. */
    suspend fun download(
        context: Context,
        release: Release,
        onProgress: (Float) -> Unit,
    ): File = withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, "updates").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        val target = File(dir, "update.apk")
        val partial = File(dir, "update.apk.part")
        val conn = (URL(release.apkUrl).openConnection() as HttpURLConnection).apply {
            connectTimeout = 10_000
            readTimeout = 30_000
            instanceFollowRedirects = true
            setRequestProperty("User-Agent", "ResonanceScouting-Updater")
        }
        try {
            if (conn.responseCode != 200) throw IOException("Download failed: HTTP ${conn.responseCode}")
            val total = release.sizeBytes.takeIf { it > 0 } ?: conn.contentLengthLong
            val sha = MessageDigest.getInstance("SHA-256")
            var read = 0L
            conn.inputStream.use { input ->
                partial.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        sha.update(buf, 0, n)
                        read += n
                        if (total > 0) onProgress((read.toFloat() / total).coerceIn(0f, 1f))
                    }
                    out.fd.sync()
                }
            }
            if (release.sizeBytes > 0 && read != release.sizeBytes) {
                throw IOException("Download incomplete ($read of ${release.sizeBytes} bytes)")
            }
            val actual = sha.digest().joinToString("") { "%02x".format(it) }
            if (release.sha256 != null && !actual.equals(release.sha256, ignoreCase = true)) {
                throw IOException("Downloaded APK failed its checksum")
            }
            if (!partial.renameTo(target)) throw IOException("Could not finalize download")
            target
        } catch (e: Exception) {
            partial.delete()
            throw e
        } finally {
            conn.disconnect()
        }
    }

    private const val PREFS = "updater"
    private const val CHECK_EVERY_MS = 12 * 60 * 60 * 1000L

    /**
     * A quiet check, at most twice a day, for the "update available" dot.
     * Returns the newer version, or null (also when offline).
     */
    suspend fun backgroundCheck(context: Context, now: Long = System.currentTimeMillis()): String? {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val installed = installedVersion(context)
        if (now - prefs.getLong("checkedAt", 0L) >= CHECK_EVERY_MS) {
            val latest = runCatching { checkForUpdate(installed)?.version ?: installed }.getOrNull()
            if (latest != null) prefs.edit().putLong("checkedAt", now).putString("latest", latest).apply()
        }
        return prefs.getString("latest", null)?.takeIf { compareVersions(it, installed) > 0 }
    }

    /**
     * Whether the downloaded APK is signed by the same key as the installed app.
     * Android refuses an update signed by a different key (for example over a
     * debug build), so say so up front instead of letting the installer fail.
     * Null when it can't tell.
     */
    @Suppress("DEPRECATION")
    fun sameSigner(context: Context, apk: File): Boolean? = runCatching {
        val pm = context.packageManager
        fun digests(sigs: Array<android.content.pm.Signature>?) =
            sigs?.map { MessageDigest.getInstance("SHA-256").digest(it.toByteArray()).toList() }?.toSet()
        val (installed, archive) = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val flag = android.content.pm.PackageManager.GET_SIGNING_CERTIFICATES
            digests(pm.getPackageInfo(context.packageName, flag).signingInfo?.apkContentsSigners) to
                digests(pm.getPackageArchiveInfo(apk.absolutePath, flag)?.signingInfo?.apkContentsSigners)
        } else {
            val flag = android.content.pm.PackageManager.GET_SIGNATURES
            digests(pm.getPackageInfo(context.packageName, flag).signatures) to
                digests(pm.getPackageArchiveInfo(apk.absolutePath, flag)?.signatures)
        }
        if (installed == null || archive == null) null else installed == archive
    }.getOrNull()

    /** True when Android will let this app open the installer (O+ needs a per-app grant). */
    fun canInstall(context: Context): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
            context.packageManager.canRequestPackageInstalls()

    /** The per-app "install unknown apps" switch, or Security settings where a device lacks that screen. */
    fun openInstallPermissionSettings(context: Context) {
        val app = Intent(
            AndroidSettings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${context.packageName}"),
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            context.startActivity(app)
        } catch (_: android.content.ActivityNotFoundException) {
            context.startActivity(Intent(AndroidSettings.ACTION_SECURITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }

    fun launchInstaller(context: Context, apk: File) {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", apk)
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }

    /** Compares dotted numeric versions ("1.10.0" > "1.9.2"); non-numeric parts count as 0. */
    fun compareVersions(a: String, b: String): Int {
        val pa = a.split('.', '-').map { it.toIntOrNull() ?: 0 }
        val pb = b.split('.', '-').map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(pa.size, pb.size)) {
            val c = (pa.getOrElse(i) { 0 }).compareTo(pb.getOrElse(i) { 0 })
            if (c != 0) return c
        }
        return 0
    }
}
