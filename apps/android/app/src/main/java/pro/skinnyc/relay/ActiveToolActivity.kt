package pro.skinnyc.relay

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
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
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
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
        }
        if (working) {
            active.zip(calls).forEach { (event, call) ->
                val seconds = seconds(event)
                val shape = RoundedCornerShape(6.dp)
                Column(
                    Modifier.fillMaxWidth().clip(shape).background(wb.tool).border(1.dp, wb.line, shape)
                ) {
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp)
                            .background(wb.blue.copy(alpha = 0.10f).compositeOver(wb.tool))
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        KindBadge(call.kind, if (call.kind == "edit") wb.amber else if (call.kind == "write") wb.green else wb.blue)
                        Text(call.primary, Modifier.weight(1f), color = wb.text, fontFamily = FontFamily.Monospace, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text("${event.body.str("tool", "Tool")} · ${seconds / 60}m ${seconds % 60}s", color = wb.blue, fontSize = 12.sp)
                    }
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        val command = toolCommand(event)
                        if (command.isNotBlank()) SelectionContainerCompat {
                            Text("$ $command", Modifier.heightIn(max = 160.dp).verticalScroll(rememberScrollState()), fontFamily = FontFamily.Monospace, color = wb.blue, style = MaterialTheme.typography.bodySmall)
                        }
                        Text("No tool result received yet.", style = MaterialTheme.typography.bodySmall, color = wb.muted)
                        if (vm.terminalOutput.isNotBlank()) SelectionContainerCompat {
                            Text(vm.terminalOutput, Modifier.fillMaxWidth().background(wb.bg).padding(8.dp).heightIn(max = 200.dp).verticalScroll(rememberScrollState()), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
                        }
                        if (seconds >= 30 && vm.terminalOutput.isBlank()) Text("The tool may still be running or waiting for terminal input. Live terminal output is not available here. You can stop the turn to regain control.", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
            if (active.isNotEmpty() && vm.session?.can("interruptTurn") == true) OutlinedButton(
                onClick = { vm.command("/stop") }, enabled = vm.connected && !vm.sending && !vm.working,
                modifier = Modifier.heightIn(min = 48.dp),
            ) { Text("Stop current turn") }
        }
    }
}
