package pro.skinnyc.relay

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import java.time.Instant

/** Pimote's status-line phrase for what the agent is doing right now. */
fun workingPhrase(call: ToolCall?): String =
    when (call?.kind) {
        null -> "Working"
        "shell" -> "Running ${call.primary.lineSequence().firstOrNull().orEmpty()}"
        "read" -> "Reading ${call.primary.substringAfterLast('/')}"
        "edit" -> "Editing ${call.primary.substringAfterLast('/')}"
        "write" -> "Writing ${call.primary.substringAfterLast('/')}"
        "search" -> "Searching"
        else -> "Using ${call.name}"
    }

@Composable
fun ActiveToolActivity(vm: RelayModel, active: List<ChatEvent>) {
    val calls = remember(active) {
        activityItems(active.map(ChatRow::of), active.map { it.id }.toSet()).filterIsInstance<ActivityItem.Tool>().map { it.call }
    }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(vm.selected) {
        while (true) { now = System.currentTimeMillis(); delay(1000) }
    }
    fun seconds(event: ChatEvent) =
        runCatching { ((now - Instant.parse(event.data.str("timestamp")).toEpochMilli()) / 1000).coerceAtLeast(0) }.getOrDefault(0)
    val waiting = (vm.session?.pending ?: 0) > 0
    val working = vm.session?.status == "working"
    // One status line only: the running tool itself is already shown, with its own
    // "running" state and details, in the conversation above. Repeating it here as a
    // full card pushed the last message off screen.
    var expanded by rememberSaveable(vm.selected) { mutableStateOf(false) }
    val longRunning = working && active.isNotEmpty() && seconds(active.first()) >= 30
    val hasDetail = working && (vm.terminalOutput.isNotBlank() || longRunning)
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp).animateContentSize(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 40.dp)
                .then(if (hasDetail) Modifier.clickable(onClickLabel = if (expanded) "Hide details" else "Show details") { expanded = !expanded } else Modifier),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (!waiting) CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.5.dp, color = wb.blue)
            Text(
                if (waiting) "Waiting for your answer" else if (working && calls.isNotEmpty()) workingPhrase(calls.last()) else "${vm.session?.agent} is working",
                Modifier.weight(1f, fill = false).semantics { liveRegion = LiveRegionMode.Polite },
                style = MaterialTheme.typography.bodyMedium,
                color = if (waiting) wb.amber else wb.text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (working && active.isNotEmpty()) {
                val s = seconds(active.first())
                Text("· ${s / 60}:${(s % 60).toString().padStart(2, '0')}", color = wb.muted, style = MaterialTheme.typography.bodySmall)
            }
            if (hasDetail) Icon(
                if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                contentDescription = null,
                tint = wb.muted,
                modifier = Modifier.size(18.dp),
            )
        }
        if (hasDetail && expanded) {
            if (vm.terminalOutput.isNotBlank()) SelectionContainerCompat {
                Text(vm.terminalOutput, Modifier.fillMaxWidth().background(wb.bg).padding(8.dp).heightIn(max = 200.dp).verticalScroll(rememberScrollState()), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
            }
            if (longRunning && vm.terminalOutput.isBlank()) Text("The tool may still be running or waiting for terminal input. Use Stop in the message bar to regain control.", style = MaterialTheme.typography.bodySmall, color = wb.muted)
        }
    }
}
