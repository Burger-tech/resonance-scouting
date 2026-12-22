package org.chatfieldrobotics.scouting

import org.chatfieldrobotics.scouting.data.AnswerSummary
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import org.chatfieldrobotics.scouting.data.AiStats
import org.chatfieldrobotics.scouting.data.PitReport
import org.chatfieldrobotics.scouting.ui.BrandCard
import org.chatfieldrobotics.scouting.ui.SectionHeading
import org.chatfieldrobotics.scouting.ui.theme.ResonanceBlackSoft
import org.chatfieldrobotics.scouting.ui.theme.ResonanceCardHover
import org.chatfieldrobotics.scouting.ui.theme.ResonanceLine
import org.chatfieldrobotics.scouting.ui.theme.ResonanceMuted
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSuccess
import org.chatfieldrobotics.scouting.ui.theme.ResonanceSilver
import org.chatfieldrobotics.scouting.ui.theme.ResonanceText
import org.chatfieldrobotics.scouting.ui.theme.ResonanceWarning
import java.util.Locale

/** One Parallax number, how to show it, and the event rank that goes with it. */
internal data class AiMetric(val key: String, val label: String, val short: String, val rank: String?, val format: (Double) -> String)

private fun pct(v: Double) = "${Math.round(v * 100)}%"
private fun dec(v: Double, places: Int) = String.format(Locale.US, "%.${places}f", v)

/** Same set and order as the web dashboard (web/src/components/ai.tsx). */
internal val AI_METRICS = listOf(
    AiMetric("cyclesTeleop", "Teleop cycles", "Teleop", "cycles") { dec(it, 1) },
    AiMetric("cyclesAuto", "Auto cycles", "Auto", null) { dec(it, 1) },
    AiMetric("cycleS", "Cycle time", "Cycle", null) { "${dec(it, 1)} s" },
    AiMetric("avgSpeed", "Average speed", "Speed", "movement") { "${dec(it, 2)} m/s" },
    AiMetric("movingFrac", "Time moving", "Moving", null, ::pct),
    AiMetric("oppSideS", "Time on the far side", "Far side", "defense") { "${Math.round(it)} s" },
    AiMetric("autoRoutines", "Auto routines", "Autos", null) { dec(it, 0) },
    AiMetric("coverage", "Tracked", "Tracked", null, ::pct),
)

/** Parallax's numbers for one team, with event ranks. */
@Composable
fun AiStatsCard(ai: AiStats, modifier: Modifier = Modifier) {
    BrandCard(modifier = modifier) {
        SectionHeading(title = "AI match stats", subtitle = "From Parallax at ${ai.event}")
        if (ai.lowData) {
            Spacer(Modifier.height(10.dp))
            Text(
                "Only a few matches were tracked well enough to count, so treat these with care.",
                color = ResonanceWarning,
                style = MaterialTheme.typography.bodySmall,
            )
        }
        Spacer(Modifier.height(6.dp))
        AI_METRICS.forEach { m ->
            val v = ai[m.key] ?: return@forEach
            val rank = m.rank?.let { ai.ranks[it] }?.takeIf { it.first != null }
            KeyValue(label = m.label, value = m.format(v), note = rank?.let { "#${it.first} of ${it.second}" })
        }
        ai["matches"]?.let { n ->
            val counted = ai["counted"]
            KeyValue("Matches analysed", if (counted != null && counted != n) "${counted.toInt()} counted of ${n.toInt()}" else n.toInt().toString())
        }
    }
}

/** A team's answers to the event's own questions: averages, how often, the usual choice and the latest text. */
@Composable
fun AnswerAveragesCard(averages: List<AnswerAverage>, answered: List<AnswerSummary> = emptyList(), modifier: Modifier = Modifier) {
    BrandCard(modifier = modifier) {
        SectionHeading(title = "Your questions", subtitle = "This event's own questions, over every match scouted.")
        Spacer(Modifier.height(6.dp))
        averages.forEach { a ->
            val range = if (a.games > 1) " · ${dec(a.min, 1)} to ${dec(a.max, 1)}" else ""
            KeyValue(a.label, dec(a.average, 1), note = "${a.games} ${if (a.games == 1) "match" else "matches"}$range")
        }
        answered.forEach { KeyValue(it.label, it.value, note = it.detail) }
    }
}

/** What a pit visit found. */
@Composable
fun PitFactsCard(pit: PitReport?, modifier: Modifier = Modifier, title: String = "Pit report", action: (@Composable RowScope.() -> Unit)? = null) {
    BrandCard(modifier = modifier) {
        SectionHeading(
            title = title,
            subtitle = pit?.let { "${it.scouterName.ifBlank { "Unknown scout" }} · ${relativeTime(it.timestamp)}" } ?: "Nobody has visited this team's pit yet.",
            action = action,
        )
        if (pit == null) return@BrandCard
        Spacer(Modifier.height(6.dp))
        KeyValue("Drivetrain", pit.drivetrain.ifBlank { "—" })
        KeyValue("Weight", pit.weightLb?.let { "${PitReport.formatWeight(it)} lb" } ?: "—")
        KeyValue("Auto starts", pit.autoStarts.joinToString(", ").ifBlank { "—" })
        KeyValue("Auto routines", pit.autoRoutines.ifBlank { "—" })
        KeyValue("Endgame", pit.endgame.ifBlank { "—" })
        if (pit.scoring.isNotBlank()) KeyValue("Scoring", pit.scoring)
        RobotPhoto(pit.photo)
        pit.answers.forEach { (label, value) -> KeyValue(label, value) }
        if (pit.notes.isNotBlank()) {
            Spacer(Modifier.height(8.dp))
            Text(pit.notes, color = ResonanceText, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
internal fun KeyValue(label: String, value: String, note: String? = null) {
    Column {
        Box(Modifier.fillMaxWidth().height(1.dp).background(ResonanceLine.copy(alpha = 0.6f)))
        Row(Modifier.fillMaxWidth().padding(vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(label, color = ResonanceMuted, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
            if (note != null) {
                Text(note, color = ResonanceMuted, style = MaterialTheme.typography.bodySmall)
                Spacer(Modifier.width(10.dp))
            }
            // A long answer wraps instead of squeezing out the label.
            Text(
                value,
                color = ResonanceText,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.End,
                modifier = Modifier.widthIn(max = 200.dp),
            )
        }
    }
}

/** A thin progress track: part of a whole (teams visited, matches analysed). */
@Composable
fun ProgressTrack(value: Int, total: Int, modifier: Modifier = Modifier) {
    val fraction = if (total <= 0) 0f else (value.toFloat() / total).coerceIn(0f, 1f)
    Box(
        modifier
            .fillMaxWidth()
            .height(6.dp)
            .clip(RoundedCornerShape(3.dp))
            .background(ResonanceSilver.copy(alpha = 0.12f))
            .semantics { contentDescription = "$value of $total" },
    ) {
        Box(Modifier.fillMaxHeight().fillMaxWidth(fraction).clip(RoundedCornerShape(3.dp)).background(ResonanceSuccess))
    }
}

/** Two or three mutually exclusive views (People / AI). */
@Composable
fun Segmented(options: List<String>, selected: String, onSelect: (String) -> Unit, modifier: Modifier = Modifier) {
    Row(
        modifier
            .clip(RoundedCornerShape(10.dp))
            .border(1.dp, ResonanceLine, RoundedCornerShape(10.dp))
            .background(ResonanceBlackSoft)
            .padding(3.dp)
            .selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        options.forEach { option ->
            val on = option == selected
            Text(
                option,
                color = if (on) ResonanceText else ResonanceMuted,
                style = MaterialTheme.typography.labelLarge,
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .background(if (on) ResonanceCardHover else ResonanceBlackSoft)
                    .selectable(selected = on, role = Role.Tab, onClick = { onSelect(option) })
                    .padding(horizontal = 16.dp, vertical = 9.dp),
            )
        }
    }
}

internal fun relativeTime(timestamp: Long): String =
    android.text.format.DateUtils.getRelativeTimeSpanString(timestamp, System.currentTimeMillis(), android.text.format.DateUtils.MINUTE_IN_MILLIS).toString()
