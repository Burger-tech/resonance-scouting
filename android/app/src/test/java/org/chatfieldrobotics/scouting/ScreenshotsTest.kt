package org.chatfieldrobotics.scouting

import android.content.Context
import android.graphics.Bitmap
import android.os.Environment
import android.graphics.Canvas
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.performClick
import androidx.datastore.preferences.core.edit
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.runBlocking
import org.chatfieldrobotics.scouting.data.Connection
import org.chatfieldrobotics.scouting.data.ServerMode
import org.chatfieldrobotics.scouting.data.SyncEngine
import org.chatfieldrobotics.scouting.ui.theme.ScoutingTheme
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * Renders the main screens to PNGs for design review. Skipped unless a folder is given:
 *   ./gradlew testDebugUnitTest --tests '*ScreenshotsTest*' -Pscreenshots=/tmp/shots
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class ScreenshotsTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val out = System.getProperty("screenshots").orEmpty()
    private val context: Context get() = ApplicationProvider.getApplicationContext()

    private val phone = "w411dp-h891dp-xhdpi"
    private val tablet = "w800dp-h1280dp-mdpi"
    private val landscape = "w1280dp-h800dp-mdpi"

    @Before
    fun seed() {
        assumeTrue("pass -Pscreenshots=<dir> to render screenshots", out.isNotBlank())
        File(out).mkdirs()
        runBlocking {
            context.dataStore.edit {
                it[SCOUTER_NAME] = "Tyler"
                it[TEAM_NUMBER] = "9068"
                it[STATION] = "R2"
            }
        }
        val docs = context.getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS)!!
        val teams = listOf("1619", "254", "9068", "118", "2056", "4414", "1678", "971", "6328", "3476", "2910", "5940")
        File(docs, "needed").apply { mkdirs() }.resolve("registry.txt").writeText(
            buildString {
                appendLine("event,level,set,type,match,time,red1,red2,red3,blue1,blue2,blue3")
                for (m in 1..40) {
                    val pick = (0 until 6).map { teams[(m * 5 + it * 7) % teams.size] }
                    appendLine("2026cocc,qm,1,qm,$m,0,${pick.joinToString(",")}")
                }
            },
        )
        val notes = listOf("Fast cycles from the source", "Strong defense on red side", "", "Intake jammed twice", "Quick climb", "")
        val specials = specialOptions
        var n = 0
        for (m in 1..9) for (t in teams.shuffled(java.util.Random(m.toLong())).take(5)) {
            saveMatchLocally(
                context,
                MatchData(
                    matchNumber = "$m", scouterName = listOf("Ava", "Sam", "Riley", "Tyler")[n % 4], scoutingTeam = "9068",
                    robotNumber = t, autoPerformance = "${1 + (n * 3) % 5}", pointScoring = "${1 + (n * 7 + 2) % 5}",
                    special = specials[if (n % 4 == 0) (n / 4) % specials.size else 0], text = notes[n % notes.size],
                    timestamp = 1_765_500_000_000L + n * 240_000L,
                ),
            )
            n++
        }
    }

    private fun shoot(name: String) {
        // Let loads (DataStore, files) finish and animations settle.
        repeat(6) {
            compose.mainClock.advanceTimeBy(250)
            Thread.sleep(80)
            shadowOf(Looper.getMainLooper()).idle()
        }
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(out, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun tap(text: String) {
        compose.onAllNodesWithText(text).onFirst().performClick()
        compose.waitForIdle()
    }

    private fun setup(size: String, tag: String) {
        RuntimeEnvironment.setQualifiers(size)
        compose.setContent { ScoutingTheme { SetupFlow(onDone = {}) } }
        shoot("$tag-setup-choose")
        tap("No account")
        shoot("$tag-setup-selfhosted")
    }

    private fun app(size: String, tag: String) {
        RuntimeEnvironment.setQualifiers(size)
        val connection = Connection(
            mode = ServerMode.SELF_HOSTED, couchUrl = "http://192.168.1.20:8080/couchdb", db = "scouting",
            teamNumber = "9068", address = "192.168.1.20:8080",
        )
        compose.setContent { ScoutingTheme { Shell(connection) } }
        shoot("$tag-home")
        tap("Scout")
        shoot("$tag-scout")
        tap("Save report")
        shoot("$tag-scout-missing")
        tap("Teams")
        shoot("$tag-teams")
        tap("1619")
        shoot("$tag-team-detail")
        tap("Pit")
        shoot("$tag-pit")
    }

    @Test fun setupPhone() = setup(phone, "phone")
    @Test fun setupTablet() = setup(tablet, "tablet")
    @Test fun appPhone() = app(phone, "phone")
    @Test fun appTablet() = app(tablet, "tablet")
    @Test fun appLandscape() = app(landscape, "landscape")

    @Test fun settingsPhone() {
        RuntimeEnvironment.setQualifiers(phone)
        val connection = Connection(mode = ServerMode.SELF_HOSTED, couchUrl = "http://192.168.1.20:8080/couchdb", db = "scouting", teamNumber = "9068", address = "192.168.1.20:8080")
        compose.setContent {
            ScoutingTheme {
                Settings(connection = connection, sync = SyncEngine.status.value, onBack = {}, onChangeServer = {}, onUpdateSeen = {})
            }
        }
        shoot("phone-settings")
    }
}
