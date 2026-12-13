package org.chatfieldrobotics.scouting

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import org.chatfieldrobotics.scouting.ui.BrandCard
import org.chatfieldrobotics.scouting.ui.PageHeading
import org.chatfieldrobotics.scouting.ui.ScoutingBackdrop
import org.chatfieldrobotics.scouting.ui.ScoutingRoutes
import org.chatfieldrobotics.scouting.ui.ScrollPage
import org.chatfieldrobotics.scouting.ui.SectionHeading
import org.chatfieldrobotics.scouting.ui.StatusPill
import org.chatfieldrobotics.scouting.ui.TextAction
import org.chatfieldrobotics.scouting.ui.theme.ResonanceLine
import org.chatfieldrobotics.scouting.ui.theme.ResonanceMuted
import org.chatfieldrobotics.scouting.ui.theme.ResonanceAccent
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSilver
import org.chatfieldrobotics.scouting.ui.theme.ResonanceText
import org.chatfieldrobotics.scouting.ui.theme.ResonanceWarning

@Composable
fun PitScouting(navController: NavController) {
    ScoutingBackdrop {
        ScrollPage(maxWidth = 860.dp) {
            PageHeading(
                title = "Pit scouting",
                subtitle = "Pit reporting is staged for a later build. Match data remains fully offline.",
                trailing = {
                    StatusPill(text = "Planned", color = ResonanceWarning)
                },
            )

            Spacer(Modifier.height(18.dp))

            BrandCard {
                SectionHeading(
                    title = "Planned pit report",
                    subtitle = "This will be a separate local JSON form, using the same export folder as match reports.",
                )
                Spacer(Modifier.height(16.dp))
                PlanRow("Drivetrain", "Motor type, gearing, speed, and wheel layout.")
                PlanRow("Scoring", "What the robot can score, from where, and how reliably.")
                PlanRow("Autonomous", "Starting position, preferred path, and auto scoring.")
                PlanRow("Endgame", "Climb mechanism, height, and time required.")
            }

            Spacer(Modifier.height(14.dp))

            BrandCard {
                SectionHeading(
                    title = "Current build",
                    subtitle = "This screen does not write pit records yet.",
                )
                Spacer(Modifier.height(10.dp))
                Text(
                    text = "Match scouting is unaffected and continues to write local JSON reports.",
                    color = ResonanceMuted,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }

            Spacer(Modifier.height(14.dp))
            TextAction(
                text = "Back to home",
                onClick = { navController.navigateTopLevel(ScoutingRoutes.HOME) },
            )
            Spacer(Modifier.height(12.dp))
        }
    }
}

@Composable
private fun PlanRow(title: String, detail: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 9.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Box(
            modifier = Modifier
                .padding(top = 7.dp)
                .size(5.dp)
                .background(ResonanceAccent, RoundedCornerShape(1.dp)),
        )
        Spacer(Modifier.width(10.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                color = ResonanceText,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = detail,
                color = ResonanceMuted,
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
}
