package org.chatfieldrobotics.scouting

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.chatfieldrobotics.scouting.data.CloudAuth
import org.chatfieldrobotics.scouting.data.HttpException
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.net.InetSocketAddress

/** Google/GitHub sign-in when the browser can't (or doesn't) open the app again. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class BrowserSignInTest {
    private val context: Context get() = ApplicationProvider.getApplicationContext()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    private var claim: Pair<Int, String> = 404 to """{"error":"pending","message":"Sign-in hasn't finished in the browser yet."}"""
    private val claimBodies = mutableListOf<String>()

    init {
        server.createContext("/oauth/claim") { ex ->
            claimBodies += ex.requestBody.readBytes().decodeToString()
            val (status, body) = claim
            val bytes = body.toByteArray()
            ex.responseHeaders.add("Content-Type", "application/json")
            ex.sendResponseHeaders(status, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        server.start()
    }

    @After fun stop() {
        server.stop(0)
        OAuthReturn.clear(context)
        OAuthReturn.pending.value = null
    }

    private val auth get() = CloudAuth("http://127.0.0.1:${server.address.port}")

    @Test fun claimWaitsUntilTheBrowserIsDone() = runBlocking {
        assertNull(auth.claim("v".repeat(43)))
        assertTrue(claimBodies.single().contains("\"verifier\":\"${"v".repeat(43)}\""))

        claim = 200 to """{"refreshToken":"r1","accessToken":"a1","expiresAt":1,"me":{"user":{"id":"u1","name":"Ada","email":"ada@example.com"},"team":null,"request":null}}"""
        val session = auth.claim("v".repeat(43))!!
        assertEquals("r1", session.refreshToken)
        assertEquals("Ada", session.me.name)
    }

    @Test fun claimReportsRealErrors() = runBlocking {
        claim = 400 to """{"error":"bad_request","message":"That isn't a sign-in verifier."}"""
        try {
            auth.claim("short")
            fail("expected an error")
        } catch (e: HttpException) {
            assertEquals(400, e.status)
            assertEquals("That isn't a sign-in verifier.", e.message)
        }
    }

    @Test fun claimSaysWhyTheBrowserSignInFailed() = runBlocking {
        // The browser may never hand back to the app, so a failed sign-in reaches it through the claim.
        claim = 400 to """{"error":"sign_in_failed","message":"Sign-in was cancelled."}"""
        try {
            auth.claim("v".repeat(43))
            fail("expected an error")
        } catch (e: HttpException) {
            assertEquals(400, e.status)
            assertEquals("sign_in_failed", e.code)
            assertEquals("Sign-in was cancelled.", e.message)
        }
    }

    @Test fun aSignInInProgressSurvivesARestart() {
        assertFalse(OAuthReturn.inProgress(context))
        OAuthReturn.saveVerifier(context, "the-verifier")
        assertEquals("the-verifier", OAuthReturn.verifier(context))
        assertTrue(OAuthReturn.inProgress(context))
        OAuthReturn.clear(context)
        assertNull(OAuthReturn.verifier(context))
        assertFalse(OAuthReturn.inProgress(context))
    }

    @Test fun anOldSignInIsForgotten() {
        OAuthReturn.saveVerifier(context, "stale")
        context.getSharedPreferences("oauth", Context.MODE_PRIVATE).edit()
            .putLong("startedAt", System.currentTimeMillis() - 11 * 60 * 1000L).apply()
        assertNull(OAuthReturn.verifier(context))
        assertFalse(OAuthReturn.inProgress(context))
    }
}
