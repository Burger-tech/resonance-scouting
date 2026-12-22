package org.chatfieldrobotics.scouting

import android.content.Context
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.io.File
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.edit
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.chatfieldrobotics.scouting.data.Cloud
import org.chatfieldrobotics.scouting.data.CloudAuth
import org.chatfieldrobotics.scouting.data.Connection
import org.chatfieldrobotics.scouting.data.ConnectionStore
import org.chatfieldrobotics.scouting.data.CouchAuth
import org.chatfieldrobotics.scouting.data.Http
import org.chatfieldrobotics.scouting.data.HttpException
import org.chatfieldrobotics.scouting.data.Me
import org.chatfieldrobotics.scouting.data.Pkce
import org.chatfieldrobotics.scouting.data.SelfHosted
import org.chatfieldrobotics.scouting.data.ServerMode
import org.chatfieldrobotics.scouting.data.SessionResult
import org.chatfieldrobotics.scouting.data.SyncEngine
import org.chatfieldrobotics.scouting.ui.BrandLockup
import org.chatfieldrobotics.scouting.ui.BrandCard
import org.chatfieldrobotics.scouting.ui.BrandTextField
import org.chatfieldrobotics.scouting.ui.PrimaryButton
import org.chatfieldrobotics.scouting.ui.SecondaryButton
import org.chatfieldrobotics.scouting.ui.TextAction
import org.chatfieldrobotics.scouting.ui.TintedIcon
import org.chatfieldrobotics.scouting.ui.StatusPill
import org.chatfieldrobotics.scouting.ui.theme.SeriesAuto
import org.chatfieldrobotics.scouting.ui.theme.ResonanceAccent
import org.chatfieldrobotics.scouting.ui.theme.ResonanceBlack
import org.chatfieldrobotics.scouting.ui.theme.ResonanceBlackSoft
import org.chatfieldrobotics.scouting.ui.theme.ResonanceCard
import org.chatfieldrobotics.scouting.ui.theme.ResonanceError
import org.chatfieldrobotics.scouting.ui.theme.ResonanceLine
import org.chatfieldrobotics.scouting.ui.theme.ResonanceMuted
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSilver
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSuccess
import org.chatfieldrobotics.scouting.ui.theme.ResonanceText
import org.chatfieldrobotics.scouting.ui.theme.ResonanceWarning

/**
 * Google/GitHub sign-in happens in a browser tab, which hands a one-time code
 * back through org.chatfieldrobotics.scouting://auth (MainActivity forwards it
 * here). Some browsers won't open the app from that page, so when the person
 * switches back by hand the app collects the sign-in with its PKCE verifier
 * instead. The verifier is kept on disk in case Android stops the app while the
 * browser is open.
 */
object OAuthReturn {
    val pending = MutableStateFlow<Uri?>(null)
    /** Bumped each time the app comes back to the front (MainActivity.onResume). */
    val resumes = MutableStateFlow(0)
    private const val PREFS = "oauth"
    /** Matches how long the auth service keeps a sign-in to collect. */
    private const val MAX_AGE_MS = 10 * 60 * 1000L

    fun saveVerifier(context: Context, verifier: String) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString("verifier", verifier)
            .putLong("startedAt", System.currentTimeMillis())
            .apply()

    /** The verifier of a browser sign-in still in progress, if any. */
    fun verifier(context: Context): String? {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val verifier = prefs.getString("verifier", null) ?: return null
        if (System.currentTimeMillis() - prefs.getLong("startedAt", 0L) > MAX_AGE_MS) {
            clear(context)
            return null
        }
        return verifier
    }

    fun clear(context: Context) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove("verifier").remove("startedAt").apply()

    /** Setup reopens on the sign-in step when the app restarted in the middle of one. */
    fun inProgress(context: Context) = pending.value != null || verifier(context) != null

    fun isAuthReturn(uri: Uri?) = uri != null && uri.toString().startsWith(Cloud.APP_RETURN)
}

private sealed interface Step {
    data object Choose : Step
    data object SelfHostedAddress : Step
    data object CloudSignIn : Step
    data object TabletLogin : Step
    data class Team(val session: CloudSession) : Step
    data class Identity(val connection: Connection) : Step
}

/** A signed-in account during setup. */
private data class CloudSession(val authUrl: String, val couchUrl: String, val refreshToken: String, val accessToken: String, val me: Me)

/**
 * First run (and "Change server" in Settings): pick where reports go.
 * Self-hosted needs only the server's address; the cloud needs a sign-in.
 */
@Composable
fun SetupFlow(onDone: () -> Unit, onCancel: (() -> Unit)? = null) {
    val context = LocalContext.current
    var step by remember { mutableStateOf<Step>(if (OAuthReturn.inProgress(context)) Step.CloudSignIn else Step.Choose) }
    val back: (() -> Unit)? = when (val current = step) {
        Step.Choose -> onCancel
        Step.TabletLogin -> ({ step = Step.CloudSignIn })
        // Leaving the sign-in step abandons a browser sign-in, so a restart doesn't come back to it.
        Step.CloudSignIn -> ({
            OAuthReturn.clear(context)
            OAuthReturn.pending.value = null
            step = Step.Choose
        })
        is Step.Identity -> if (current.connection.mode == ServerMode.OFFLINE) ({ step = Step.Choose }) else null
        else -> ({ step = Step.Choose })
    }
    BackHandler(enabled = back != null) { back?.invoke() }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(ResonanceBlack)
            .safeDrawingPadding()
            .imePadding(),
    ) {
        Column(
            modifier = Modifier
                .align(if (step == Step.Choose) Alignment.Center else Alignment.TopCenter)
                .widthIn(max = 560.dp)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 28.dp),
        ) {
            BrandLockup(badge = 44.dp, fontSize = 24.sp)
            Spacer(Modifier.height(28.dp))
            when (val s = step) {
                Step.Choose -> ChooseStep(
                    onCloud = { step = Step.CloudSignIn },
                    onSelfHosted = { step = Step.SelfHostedAddress },
                    onOffline = { step = Step.Identity(Connection(ServerMode.OFFLINE)) },
                )
                Step.SelfHostedAddress -> SelfHostedStep(onConnected = { step = Step.Identity(it) })
                Step.CloudSignIn -> CloudSignInStep(
                    onSignedIn = { session ->
                        step = if (session.me.team != null) Step.Identity(session.toConnection()) else Step.Team(session)
                    },
                    onTabletLogin = { step = Step.TabletLogin },
                )
                Step.TabletLogin -> TabletLoginStep(onConnected = { step = Step.Identity(it) })
                is Step.Team -> TeamStep(
                    session = s.session,
                    onReady = { step = Step.Identity(it) },
                )
                is Step.Identity -> IdentityStep(connection = s.connection, onDone = onDone)
            }
            if (back != null) {
                Spacer(Modifier.height(18.dp))
                TextAction(text = "← Back", onClick = back, color = ResonanceMuted)
            }
        }
    }
}

private fun CloudSession.toConnection() = Connection(
    mode = ServerMode.CLOUD,
    couchUrl = couchUrl,
    db = me.team?.db.orEmpty(),
    auth = CouchAuth.Account(authUrl, refreshToken),
    teamNumber = me.team?.number?.toString().orEmpty(),
    teamName = me.team?.name.orEmpty(),
    accountName = me.name,
    accountEmail = me.email,
)

@Composable
private fun StepTitle(title: String, body: String) {
    Text(title, color = ResonanceText, style = MaterialTheme.typography.headlineLarge)
    Spacer(Modifier.height(6.dp))
    Text(body, color = ResonanceMuted, style = MaterialTheme.typography.bodyMedium)
    Spacer(Modifier.height(20.dp))
}

@Composable
private fun ErrorText(message: String?) {
    if (message == null) return
    Spacer(Modifier.height(10.dp))
    Text(message, color = ResonanceError, style = MaterialTheme.typography.bodySmall)
}

@Composable
private fun ChooseStep(onCloud: () -> Unit, onSelfHosted: () -> Unit, onOffline: () -> Unit) {
    StepTitle("Set up scouting", "Choose where to share reports. This tablet saves a copy first, even without Wi-Fi.")
    OptionCard(
        title = "Cloud",
        detail = "Sign in at scout.chatfieldrobotics.org to share reports with your team from anywhere.",
        badge = "Sign in",
        icon = R.drawable.ic_cloud,
        color = SeriesAuto,
        onClick = onCloud,
    )
    Spacer(Modifier.height(12.dp))
    OptionCard(
        title = "Self-hosted",
        detail = "Enter your team’s server address. Sync over Wi-Fi or plug into the server computer by USB.",
        badge = "No account",
        icon = R.drawable.ic_server,
        color = ResonanceAccent,
        onClick = onSelfHosted,
    )
    Spacer(Modifier.height(12.dp))
    OptionCard(
        title = "Set up later",
        detail = "Scout offline now. Connect a server later or copy reports to a self-hosted server by USB.",
        badge = "Offline",
        icon = R.drawable.ic_tablet,
        color = ResonanceSuccess,
        onClick = onOffline,
    )
    Spacer(Modifier.height(18.dp))
    Text("You can change this in Settings.", color = ResonanceMuted, style = MaterialTheme.typography.bodySmall)
}

@Composable
private fun OptionCard(title: String, detail: String, badge: String, icon: Int, color: Color, onClick: () -> Unit) {
    val shape = RoundedCornerShape(14.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(ResonanceCard)
            .border(1.dp, ResonanceLine, shape)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(16.dp),
        verticalAlignment = Alignment.Top,
    ) {
        TintedIcon(icon, color, 42.dp)
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(title, color = ResonanceText, style = MaterialTheme.typography.titleLarge)
                StatusPill(text = badge, color = color)
            }
            Spacer(Modifier.height(6.dp))
            Text(detail, color = ResonanceSilver, style = MaterialTheme.typography.bodyMedium)
        }
        Spacer(Modifier.width(8.dp))
        Text("›", color = ResonanceMuted, fontSize = 26.sp, modifier = Modifier.align(Alignment.CenterVertically))
    }
}

@Composable
private fun SelfHostedStep(onConnected: (Connection) -> Unit) {
    val scope = rememberCoroutineScope()
    var address by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    fun connect() {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            try {
                val found = SelfHosted.discover(address)
                onConnected(
                    Connection(
                        mode = ServerMode.SELF_HOSTED,
                        couchUrl = found.couchUrl,
                        db = found.db,
                        teamNumber = found.teamNumber,
                        address = found.address,
                    ),
                )
            } catch (e: HttpException) {
                error = e.message
            } finally {
                busy = false
            }
        }
    }

    StepTitle("Your server", "Enter the address the installer printed on your team's computer. Both the dashboard (port 8080) and CouchDB (port 5984) work.")
    BrandTextField(
        value = address,
        onValueChange = {
            address = it.trim()
            error = null
        },
        label = "Server address",
        placeholder = "192.168.1.20:8080",
        keyboardType = KeyboardType.Uri,
        isError = error != null,
        supportingText = if (error == null) "For example 192.168.1.20:8080" else null,
    )
    ErrorText(error)
    Spacer(Modifier.height(16.dp))
    PrimaryButton(
        text = if (busy) "Connecting…" else "Connect",
        onClick = ::connect,
        enabled = !busy && address.isNotBlank(),
        modifier = Modifier.fillMaxWidth(),
    )
    Spacer(Modifier.height(10.dp))
    Text(
        "The tablet needs to be on the same Wi-Fi as the server. No Wi-Fi at the event? Plugging the tablet into the server computer by USB syncs it too. Nothing leaves your network.",
        color = ResonanceMuted,
        style = MaterialTheme.typography.bodySmall,
    )
}

@Composable
private fun CloudSignInStep(onSignedIn: (CloudSession) -> Unit, onTabletLogin: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var endpoints by remember { mutableStateOf<Cloud.Endpoints?>(null) }
    var providers by remember { mutableStateOf<List<String>>(emptyList()) }
    var creating by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        val e = Cloud.endpoints()
        endpoints = e
        providers = CloudAuth(e.authUrl).providers()
    }

    suspend fun finish(result: SessionResult, e: Cloud.Endpoints) {
        onSignedIn(CloudSession(e.authUrl, e.couchUrl, result.refreshToken, result.access.token, result.me))
    }

    var waiting by remember { mutableStateOf(OAuthReturn.verifier(context) != null) }
    var collecting by remember { mutableStateOf(false) }
    val finishing = remember { Mutex() }

    /**
     * Finishes a browser sign-in, once: with the code from the link back to the
     * app, or without a link by collecting it with the verifier. Returns false
     * when the browser hasn't finished yet.
     */
    suspend fun completeBrowserSignIn(e: Cloud.Endpoints, link: Uri?, quiet: Boolean = false): Boolean = finishing.withLock {
        val verifier = OAuthReturn.verifier(context) ?: return@withLock true
        val code = link?.getQueryParameter("code")
        if (link != null && code == null) {
            OAuthReturn.clear(context)
            waiting = false
            error = link.getQueryParameter("error") ?: "Sign-in didn't finish. Try again."
            return@withLock true
        }
        // A background check stays quiet until there's something to show.
        if (!quiet) {
            busy = true
            collecting = true
            error = null
        }
        try {
            val auth = CloudAuth(e.authUrl)
            // Once the request is out, the server has spent the code: never drop its answer halfway.
            val result = withContext(NonCancellable) { auth.finishBrowserSignIn(code, verifier) } ?: return@withLock false
            // Back was pressed meanwhile: this sign-in was abandoned.
            if (OAuthReturn.verifier(context) != verifier) return@withLock true
            OAuthReturn.clear(context)
            waiting = false
            error = null
            finish(result, e)
        } catch (ex: HttpException) {
            // Offline or a server hiccup during a background check: try again on the next one.
            if (quiet && ex.transient) return@withLock false
            // A hiccup keeps the verifier, so the next check (or coming back later) still finishes it.
            if (!ex.transient) {
                OAuthReturn.clear(context)
                waiting = false
            }
            error = ex.message
        } finally {
            if (!quiet) {
                busy = false
                collecting = false
            }
        }
        true
    }

    // Back from the browser through the app link. One long-running collector, so taking the link
    // off the queue doesn't restart this effect and cancel the request finishing the sign-in.
    LaunchedEffect(endpoints) {
        val e = endpoints ?: return@LaunchedEffect
        OAuthReturn.pending.collect { uri ->
            if (uri == null) return@collect
            OAuthReturn.pending.value = null
            completeBrowserSignIn(e, uri)
        }
    }

    // While the browser is open, keep checking: the sign-in completes as soon as it's done
    // there, whether or not the browser hands back to the app, and however the person returns.
    LaunchedEffect(waiting, endpoints) {
        val e = endpoints ?: return@LaunchedEffect
        if (!waiting) return@LaunchedEffect
        while (OAuthReturn.verifier(context) != null) {
            delay(2_500)
            if (OAuthReturn.pending.value != null) continue
            if (completeBrowserSignIn(e, null, quiet = true)) return@LaunchedEffect
        }
        waiting = false // the 10 minutes ran out
    }

    // Back by hand (the browser didn't open the app, or Android restarted it):
    // collect the finished sign-in. A few tries, in case the browser is a moment behind.
    LaunchedEffect(endpoints) {
        val e = endpoints ?: return@LaunchedEffect
        OAuthReturn.resumes.collect {
            repeat(3) { attempt ->
                if (OAuthReturn.pending.value != null || OAuthReturn.verifier(context) == null) return@collect
                if (completeBrowserSignIn(e, null)) return@collect
                if (attempt < 2) delay(1_500)
            }
        }
    }

    fun browserSignIn(provider: String) {
        val e = endpoints ?: return
        // Tapped again (or twice): keep the same verifier, so whichever browser tab finishes counts.
        val verifier = OAuthReturn.verifier(context) ?: Pkce.verifier()
        OAuthReturn.saveVerifier(context, verifier)
        waiting = true
        error = null
        val url = CloudAuth(e.authUrl).oauthStartUrl(provider, Pkce.challenge(verifier))
        // In its own task: switching back from recents or the app icon then lands on the app, not on the browser.
        openInBrowser(context, url, ownTask = true)
    }

    fun submit() {
        val e = endpoints ?: return
        if (busy) return
        busy = true
        error = null
        scope.launch {
            try {
                val auth = CloudAuth(e.authUrl)
                finish(if (creating) auth.signup(name.trim(), email.trim(), password) else auth.login(email.trim(), password), e)
            } catch (ex: HttpException) {
                error = ex.message
            } finally {
                busy = false
            }
        }
    }

    StepTitle(
        if (creating) "Create your account" else "Sign in",
        "Use the same account as the dashboard at scout.chatfieldrobotics.org.",
    )
    if (endpoints == null) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            CircularProgressIndicator(color = ResonanceAccent, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(10.dp))
            Text("Contacting the server…", color = ResonanceMuted, style = MaterialTheme.typography.bodyMedium)
        }
        return
    }
    providers.forEach { p ->
        ProviderButton(
            label = "Continue with ${if (p == "github") "GitHub" else "Google"}",
            onClick = { browserSignIn(p) },
            enabled = !busy,
        )
        Spacer(Modifier.height(10.dp))
    }
    if (waiting || collecting) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(bottom = 6.dp)) {
            if (collecting) {
                CircularProgressIndicator(color = ResonanceAccent, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(10.dp))
            }
            Text(
                if (collecting) "Finishing sign-in…" else "Finish signing in in the browser, then come back here. If the app doesn't open by itself, switch back to it.",
                color = ResonanceMuted,
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
    if (providers.isNotEmpty()) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 8.dp)) {
            Box(Modifier.weight(1f).height(1.dp).background(ResonanceLine))
            Text("  or with email  ", color = ResonanceMuted, style = MaterialTheme.typography.labelSmall)
            Box(Modifier.weight(1f).height(1.dp).background(ResonanceLine))
        }
    }
    if (creating) {
        BrandTextField(value = name, onValueChange = { name = it }, label = "Your name")
        Spacer(Modifier.height(10.dp))
    }
    BrandTextField(value = email, onValueChange = { email = it }, label = "Email", keyboardType = KeyboardType.Email)
    Spacer(Modifier.height(10.dp))
    BrandTextField(
        value = password,
        onValueChange = { password = it },
        label = "Password",
        keyboardType = KeyboardType.Password,
        password = true,
        supportingText = if (creating) "At least 8 characters" else null,
    )
    ErrorText(error)
    Spacer(Modifier.height(14.dp))
    PrimaryButton(
        text = when {
            busy -> "Please wait…"
            creating -> "Create account"
            else -> "Sign in"
        },
        onClick = ::submit,
        enabled = !busy && email.isNotBlank() && password.isNotBlank() && (!creating || name.isNotBlank()),
        modifier = Modifier.fillMaxWidth(),
    )
    if (!creating) {
        Spacer(Modifier.height(4.dp))
        // Resetting happens on the dashboard: the emailed link opens there, and the new password works here too.
        TextAction(text = "Forgot your password?", onClick = { openInBrowser(context, "${Cloud.DASHBOARD}/#/forgot") }, color = ResonanceSilver)
    }
    Spacer(Modifier.height(8.dp))
    Row(verticalAlignment = Alignment.CenterVertically) {
        TextAction(text = if (creating) "I have an account" else "Create an account", onClick = {
            creating = !creating
            error = null
        })
        Spacer(Modifier.weight(1f))
        TextAction(text = "Use a tablet login", onClick = onTabletLogin, color = ResonanceSilver)
    }
}

@Composable
private fun ProviderButton(label: String, onClick: () -> Unit, enabled: Boolean) {
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.fillMaxWidth().height(48.dp),
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(1.dp, ResonanceLine),
        colors = ButtonDefaults.buttonColors(containerColor = ResonanceBlackSoft, contentColor = ResonanceText),
    ) {
        Text(label, style = MaterialTheme.typography.labelLarge)
    }
}

/** Team admins can hand out the team's shared tablet login (Settings → Tablets on the dashboard). */
@Composable
private fun TabletLoginStep(onConnected: (Connection) -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    fun connect() {
        val team = Regex("^team-(\\d+)-sync$").find(username.trim())?.groupValues?.get(1)
        if (team == null) {
            error = "Tablet logins look like team-9068-sync."
            return
        }
        busy = true
        error = null
        scope.launch {
            try {
                val e = Cloud.endpoints()
                val db = "team-$team"
                val res = Http.request("GET", "${e.couchUrl}/$db", mapOf("Authorization" to Http.basic(username.trim(), password)))
                if (!res.ok) {
                    throw if (res.status == 401) HttpException("That username or password isn't right.", 401) else Http.errorOf(res, "The server said HTTP ${res.status}.")
                }
                onConnected(
                    Connection(
                        mode = ServerMode.CLOUD,
                        couchUrl = e.couchUrl,
                        db = db,
                        auth = CouchAuth.Basic(username.trim(), password),
                        teamNumber = team,
                    ),
                )
            } catch (ex: HttpException) {
                error = ex.message
            } finally {
                busy = false
            }
        }
    }

    // The dashboard shows the login as a QR code right after a tablet password is made.
    val photo = remember { setupCodePhoto(context) }
    val scanner = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        if (!ok) {
            forgetSetupCodePhoto(context)
            return@rememberLauncherForActivityResult
        }
        scope.launch {
            val login = withContext(Dispatchers.Default) {
                // The photo holds the team's sync password, so it's gone as soon as it's read.
                readQrCode(context, photo).also { forgetSetupCodePhoto(context) }
            }?.let(::parseSetupCode)
            if (login == null) {
                error = "No tablet setup code found. Fill the frame with the code and try again, or type the login."
                return@launch
            }
            username = login.first
            password = login.second
            connect()
        }
    }

    StepTitle("Tablet login", "For shared team tablets: a team admin finds this on the dashboard under Settings → Tablets. No personal account needed.")
    SecondaryButton(
        text = "Scan setup code",
        onClick = { error = null; runCatching { scanner.launch(photo) }.onFailure { error = "No camera app found. Type the login instead." } },
        enabled = !busy,
        modifier = Modifier.fillMaxWidth(),
    )
    Spacer(Modifier.height(10.dp))
    BrandTextField(value = username, onValueChange = { username = it }, label = "Username", placeholder = "team-9068-sync")
    Spacer(Modifier.height(10.dp))
    BrandTextField(value = password, onValueChange = { password = it }, label = "Password", keyboardType = KeyboardType.Password, password = true)
    ErrorText(error)
    Spacer(Modifier.height(14.dp))
    PrimaryButton(
        text = if (busy) "Checking…" else "Connect",
        onClick = ::connect,
        enabled = !busy && username.isNotBlank() && password.isNotBlank(),
        modifier = Modifier.fillMaxWidth(),
    )
}

/** Signed in, but not on a team yet: join an existing team (admins approve) or create it. */
@Composable
private fun TeamStep(session: CloudSession, onReady: (Connection) -> Unit) {
    val scope = rememberCoroutineScope()
    var current by remember { mutableStateOf(session) }
    var number by remember { mutableStateOf("") }
    var found by remember { mutableStateOf<Pair<Int, String?>?>(null) }
    var teamName by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val auth = remember(session.authUrl) { CloudAuth(session.authUrl) }

    fun act(block: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            try {
                block()
            } catch (e: HttpException) {
                error = e.message
            } finally {
                busy = false
            }
        }
    }

    fun updated(me: Me) {
        current = current.copy(me = me)
        if (me.team != null) onReady(current.toConnection())
    }

    /** Calls the auth service with the access token, renewing it once if it ran out (it lasts 15 minutes). */
    suspend fun <T> signedIn(call: suspend (token: String) -> T): T = try {
        call(current.accessToken)
    } catch (e: HttpException) {
        if (e.status != 401) throw e
        val (access, me) = auth.refresh(current.refreshToken)
        current = current.copy(accessToken = access.token, me = me)
        call(access.token)
    }

    val request = current.me.request
    if (request != null) {
        StepTitle("Waiting for approval", "You asked to join FRC ${request.team}${if (request.name.isNotBlank()) " · ${request.name}" else ""}. A team admin approves you on the dashboard.")
        BrandCard {
            Text("Scouting works now: reports save on this tablet and upload as soon as you're approved.", color = ResonanceSilver, style = MaterialTheme.typography.bodyMedium)
        }
        ErrorText(error)
        Spacer(Modifier.height(14.dp))
        PrimaryButton(
            text = if (busy) "Checking…" else "Check again",
            onClick = { act { val (access, me) = auth.refresh(current.refreshToken); current = current.copy(accessToken = access.token); updated(me) } },
            enabled = !busy,
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(10.dp))
        SecondaryButton(text = "Continue and scout while I wait", onClick = { onReady(current.toConnection()) }, modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(8.dp))
        TextAction(text = "Cancel request", onClick = { act { updated(signedIn { auth.cancelRequest(it) }) } }, color = ResonanceMuted)
        return
    }

    StepTitle("Your team", "Hi ${current.me.name.substringBefore(' ')}. Enter your FRC team number to join it, or to set it up if you're first.")
    BrandTextField(
        value = number,
        onValueChange = {
            number = it.filter(Char::isDigit).take(5)
            found = null
            error = null
        },
        label = "FRC team number",
        placeholder = "9068",
        keyboardType = KeyboardType.Number,
    )
    val lookup = found
    when {
        lookup == null -> {
            ErrorText(error)
            Spacer(Modifier.height(14.dp))
            PrimaryButton(
                text = if (busy) "Looking…" else "Continue",
                onClick = { act { val n = number.toInt(); found = n to auth.teamInfo(n) } },
                enabled = !busy && number.isNotEmpty(),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        lookup.second != null -> {
            Spacer(Modifier.height(12.dp))
            Text("FRC ${lookup.first} · ${lookup.second} is already here. Ask to join; a team admin approves you.", color = ResonanceSilver, style = MaterialTheme.typography.bodyMedium)
            ErrorText(error)
            Spacer(Modifier.height(14.dp))
            PrimaryButton(
                text = if (busy) "Sending…" else "Ask to join FRC ${lookup.first}",
                onClick = { act { updated(signedIn { auth.requestJoin(it, lookup.first) }) } },
                enabled = !busy,
                modifier = Modifier.fillMaxWidth(),
            )
        }
        else -> {
            Spacer(Modifier.height(12.dp))
            Text("FRC ${lookup.first} isn't set up yet. You'll be its first admin.", color = ResonanceSilver, style = MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(10.dp))
            BrandTextField(value = teamName, onValueChange = { teamName = it }, label = "Team name", placeholder = "Resonance")
            ErrorText(error)
            Spacer(Modifier.height(14.dp))
            PrimaryButton(
                text = if (busy) "Creating…" else "Create FRC ${lookup.first}",
                onClick = { act { updated(signedIn { auth.createTeam(it, lookup.first, teamName.trim()) }) } },
                enabled = !busy && teamName.isNotBlank(),
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

/** Last step: who is scouting on this tablet. Saves the connection and starts syncing. */
@Composable
private fun IdentityStep(connection: Connection, onDone: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var scout by remember { mutableStateOf("") }
    var team by remember { mutableStateOf(connection.teamNumber) }
    var busy by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        val prefs = context.dataStore.data.first()
        scout = prefs[SCOUTER_NAME].orEmpty().ifBlank { connection.accountName }
        if (team.isBlank()) team = prefs[TEAM_NUMBER].orEmpty()
    }

    val where = when (connection.mode) {
        ServerMode.CLOUD -> if (connection.db.isNotBlank()) "Connected to FRC ${connection.teamNumber}'s cloud database." else "Signed in. Sync starts once you're on a team."
        ServerMode.SELF_HOSTED -> "Connected to ${connection.address.removePrefix("http://")} (database \"${connection.db}\")."
        ServerMode.OFFLINE -> "Reports stay on this tablet. Plug it into a self-hosted server's computer by USB to copy them over, or connect a server any time in Settings."
    }

    StepTitle("Who's scouting?", where)
    BrandTextField(value = scout, onValueChange = { scout = it }, label = "Scout name", placeholder = "First name")
    Spacer(Modifier.height(10.dp))
    BrandTextField(
        value = team,
        onValueChange = { team = it.filter(Char::isDigit).take(5) },
        label = "Your FRC team",
        placeholder = "9068",
        keyboardType = KeyboardType.Number,
        readOnly = connection.mode == ServerMode.CLOUD && connection.teamNumber.isNotBlank(),
        supportingText = "Saved with each report so the dashboard knows who scouted it.",
    )
    Spacer(Modifier.height(16.dp))
    PrimaryButton(
        text = if (busy) "Saving…" else "Start scouting",
        onClick = {
            busy = true
            scope.launch {
                context.dataStore.edit {
                    it[SCOUTER_NAME] = scout.trim()
                    it[TEAM_NUMBER] = team.trim()
                }
                AppState.scouterName = scout.trim()
                AppState.teamNumber = team.trim()
                ConnectionStore.save(context, connection.copy(teamNumber = connection.teamNumber.ifBlank { team.trim() }))
                SyncEngine.requestSync()
                busy = false
                onDone()
            }
        },
        enabled = !busy && scout.isNotBlank() && team.isNotBlank(),
        modifier = Modifier.fillMaxWidth(),
    )
    Spacer(Modifier.height(10.dp))
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(7.dp).background(if (connection.mode == ServerMode.OFFLINE) ResonanceWarning else ResonanceSuccess, RoundedCornerShape(4.dp)))
        Spacer(Modifier.width(8.dp))
        Text(connection.summary, color = ResonanceMuted, style = MaterialTheme.typography.bodySmall)
    }
}

/** Opens a sign-in page in a Custom Tab (falls back to the browser). */
fun openInBrowser(context: Context, url: String, ownTask: Boolean = false) {
    val uri = Uri.parse(url)
    try {
        CustomTabsIntent.Builder()
            .setShowTitle(true)
            .build()
            .apply { if (ownTask) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
            .launchUrl(context, uri)
    } catch (e: Exception) {
        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }
}

/** Where the camera saves a photo of a tablet setup code (see res/xml/update_paths.xml). */
private fun setupCodePhoto(context: Context): Uri {
    val dir = File(context.cacheDir, "scan").apply { mkdirs() }
    return FileProvider.getUriForFile(context, "${context.packageName}.updates", File(dir, "setup-code.jpg"))
}

private fun forgetSetupCodePhoto(context: Context) {
    File(File(context.cacheDir, "scan"), "setup-code.jpg").delete()
}

/** "RSTAB1:<username>:<password>", as the dashboard's Settings → Tablets shows it, or null. */
internal fun parseSetupCode(text: String): Pair<String, String>? {
    val parts = text.split(":", limit = 3)
    if (parts.size != 3 || parts[0] != "RSTAB1" || !Regex("^team-\\d+-sync$").matches(parts[1]) || parts[2].isEmpty()) return null
    return parts[1] to parts[2]
}

/** The text of the QR code in a photo, or null if there isn't one it can read. */
internal fun readQrCode(context: Context, uri: Uri): String? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 1600) sample *= 2
    val bitmap = context.contentResolver.openInputStream(uri)?.use {
        BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
    } ?: return null
    val pixels = IntArray(bitmap.width * bitmap.height)
    bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
    val source = RGBLuminanceSource(bitmap.width, bitmap.height, pixels)
    QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source)), mapOf(DecodeHintType.TRY_HARDER to true)).text
}.getOrNull()
