package org.chatfieldrobotics.scouting

import android.graphics.Color
import android.os.Bundle
import android.os.Environment
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Scaffold
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.lifecycleScope
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.chatfieldrobotics.scouting.ui.ScoutingRoutes
import org.chatfieldrobotics.scouting.ui.ScoutingTopBar
import org.chatfieldrobotics.scouting.ui.theme.ResonanceBlack
import org.chatfieldrobotics.scouting.ui.theme.ScoutingTheme
import java.io.File

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
        )

        setContent {
            ScoutingTheme {
                Shell()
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
        }
    }
}

@Composable
fun Shell() {
    val navController = rememberNavController()
    val backStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = backStackEntry?.destination?.route ?: ScoutingRoutes.HOME

    fun navigateTopLevel(route: String) {
        navController.navigate(route) {
            popUpTo(ScoutingRoutes.HOME) { saveState = true }
            launchSingleTop = true
            restoreState = true
        }
    }

    Scaffold(
        containerColor = ResonanceBlack,
        topBar = {
            ScoutingTopBar(
                currentRoute = currentRoute,
                onNavigate = ::navigateTopLevel,
            )
        },
    ) { paddingValues ->
        NavHost(
            navController = navController,
            startDestination = ScoutingRoutes.HOME,
            modifier = Modifier.padding(paddingValues),
            enterTransition = { EnterTransition.None },
            exitTransition = { ExitTransition.None },
            popEnterTransition = { EnterTransition.None },
            popExitTransition = { ExitTransition.None },
        ) {
            composable(ScoutingRoutes.HOME) { Homepage(navController) }
            composable(ScoutingRoutes.STATS) { Stats(navController) }
            composable(ScoutingRoutes.MATCH) { MatchScoring(navController) }
            composable(ScoutingRoutes.SETTINGS) {
                Settings(onBack = { navController.popBackStack() })
            }
            composable(ScoutingRoutes.PIT) { PitScouting(navController) }
        }
    }
}
