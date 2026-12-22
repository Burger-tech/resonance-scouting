package org.chatfieldrobotics.scouting

import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.os.Environment
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Scaffold
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.lifecycleScope
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import org.chatfieldrobotics.scouting.data.Connection
import org.chatfieldrobotics.scouting.data.ConnectionStore
import org.chatfieldrobotics.scouting.data.SyncEngine
import org.chatfieldrobotics.scouting.ui.BrandBadge
import org.chatfieldrobotics.scouting.ui.COMPACT_WIDTH_DP
import org.chatfieldrobotics.scouting.ui.ScoutingBottomBar
import org.chatfieldrobotics.scouting.ui.ScoutingRoutes
import org.chatfieldrobotics.scouting.ui.ScoutingTopBar
import org.chatfieldrobotics.scouting.ui.theme.ResonanceBlack
import org.chatfieldrobotics.scouting.ui.theme.ScoutingTheme
import org.chatfieldrobotics.scouting.ui.theme.Contrast
import java.io.File
import androidx.navigation.NavController
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.ExperimentalLayoutApi

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
        )
        handleAuthReturn(intent)

        setContent {
            LaunchedEffect(Unit) {
                applicationContext.dataStore.data.collect { Contrast.high = it[HIGH_CONTRAST] == true }
            }
            ScoutingTheme {
                Root()
            }
        }

        // Directory setup and the schedule read are disk work. Keep them off the
        // first frame, while warming the registry so the Match tab opens instantly.
        lifecycleScope.launch(Dispatchers.IO) {
            val documentsDir = getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS)
            if (documentsDir != null) {
                File(documentsDir, "needed").mkdirs()
            }
            ScoutingRepository.loadRegistry(applicationContext)
            val prefs = applicationContext.dataStore.data.first()
            prefs[SCOUTER_NAME]?.takeIf { it.isNotBlank() }?.let { AppState.scouterName = it }
            prefs[TEAM_NUMBER]?.takeIf { it.isNotBlank() }?.let { AppState.teamNumber = it }
        }
        SyncEngine.start(applicationContext, lifecycleScope)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleAuthReturn(intent)
    }

    override fun onResume() {
        super.onResume()
        SyncEngine.requestSync()
        OAuthReturn.resumes.value++
    }

    /** Google/GitHub sign-in returns here through org.chatfieldrobotics.scouting://auth. */
    private fun handleAuthReturn(intent: Intent?) {
        val uri = intent?.data
        if (OAuthReturn.isAuthReturn(uri)) OAuthReturn.pending.value = uri
    }
}

private sealed interface Gate {
    data object Loading : Gate
    data class Ready(val connection: Connection?) : Gate
}

/** First run goes through setup; after that, straight to scouting. */
@Composable
fun Root() {
    val context = LocalContext.current
    val gate by remember { ConnectionStore.flow(context).map<Connection?, Gate> { Gate.Ready(it) } }
        .collectAsState(initial = Gate.Loading)
    when (val g = gate) {
        Gate.Loading -> Box(Modifier.fillMaxSize().background(ResonanceBlack), contentAlignment = Alignment.Center) {
            BrandBadge(size = 72.dp)
        }
        is Gate.Ready -> if (g.connection == null) SetupFlow(onDone = {}) else Shell(g.connection)
    }
}

/** Switch tabs the way the nav bar does: one copy of each screen, and each keeps its state. */
fun NavController.navigateTopLevel(route: String) {
    navigate(route) {
        popUpTo(ScoutingRoutes.HOME) { saveState = true }
        launchSingleTop = true
        restoreState = true
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun Shell(connection: Connection) {
    val context = LocalContext.current
    val navController = rememberNavController()
    val backStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = when (val route = backStackEntry?.destination?.route) {
        ScoutingRoutes.TEAM -> ScoutingRoutes.STATS
        else -> route ?: ScoutingRoutes.HOME
    }
    val sync by SyncEngine.status.collectAsState()
    val mode by SyncEngine.mode.collectAsState()
    var updateAvailable by remember { mutableStateOf(false) }
    // Reopens on sign-in when Android restarted the app while a browser sign-in from "Change server" was open.
    var changingServer by rememberSaveable { mutableStateOf(OAuthReturn.inProgress(context)) }

    // A quiet daily look for a new release; Settings has the full updater.
    LaunchedEffect(Unit) {
        updateAvailable = AppUpdater.backgroundCheck(context) != null
    }

    fun navigateTopLevel(route: String) = navController.navigateTopLevel(route)

    if (changingServer) {
        SetupFlow(onDone = { changingServer = false }, onCancel = { changingServer = false })
        return
    }

    // The app draws edge to edge, so make room for the keyboard ourselves.
    val keyboardOpen = WindowInsets.isImeVisible

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val compact = maxWidth < COMPACT_WIDTH_DP.dp
        Scaffold(
            containerColor = ResonanceBlack,
            topBar = {
                ScoutingTopBar(
                    currentRoute = currentRoute,
                    onNavigate = ::navigateTopLevel,
                    sync = sync,
                    teamNumber = connection.teamNumber.ifBlank { AppState.teamNumber.takeUnless { it == "Unknown Team" }.orEmpty() },
                    updateAvailable = updateAvailable,
                    showTabs = !compact,
                    minimal = currentRoute == ScoutingRoutes.MATCH,
                    mode = mode,
                )
            },
            bottomBar = {
                // Hidden while typing, so the field and the Save bar get the room.
                if (compact && currentRoute != ScoutingRoutes.SETTINGS && !keyboardOpen) {
                    ScoutingBottomBar(currentRoute = currentRoute, onNavigate = ::navigateTopLevel, mode = mode)
                }
            },
        ) { paddingValues ->
            NavHost(
                navController = navController,
                startDestination = ScoutingRoutes.HOME,
                modifier = Modifier
                    .padding(paddingValues)
                    .consumeWindowInsets(paddingValues)
                    .imePadding(),
                enterTransition = { EnterTransition.None },
                exitTransition = { ExitTransition.None },
                popEnterTransition = { EnterTransition.None },
                popExitTransition = { ExitTransition.None },
            ) {
                composable(ScoutingRoutes.HOME) { Homepage(navController) }
                composable(ScoutingRoutes.STATS) { Stats(navController) }
                composable(ScoutingRoutes.TEAM) { entry ->
                    Stats(navController, initialTeam = entry.arguments?.getString("number"))
                }
                composable(ScoutingRoutes.MATCH) { MatchScoring(navController) }
                composable(ScoutingRoutes.SETTINGS) {
                    Settings(
                        connection = connection,
                        sync = sync,
                        onBack = { navController.popBackStack() },
                        onChangeServer = { changingServer = true },
                        onUpdateSeen = { updateAvailable = false },
                    )
                }
                composable(ScoutingRoutes.PIT) { PitScouting(navController) }
            }
        }
    }
}
