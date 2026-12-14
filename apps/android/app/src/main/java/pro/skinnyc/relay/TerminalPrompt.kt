package pro.skinnyc.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Terminal
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONObject

/** Most characters shown; the gateway already caps the screen, this guards the UI. */
const val TERMINAL_PROMPT_MAX_CHARS = 12_000

private val OPEN_REQUESTS = setOf("pending", "responding", "answered", "uncertain")

/**
 * Herdr says the agent is blocked but Relay holds no question it can still act on: the prompt was
 * asked only in the terminal (for example while Relay was down). Mirrors the gateway's check.
 */
fun terminalPromptEligible(session: Session?, interactions: List<JSONObject>, now: Long): Boolean =
    session != null &&
        session.status == "blocked" &&
        session.data.str("ownership") == "herdr-cli" &&
        interactions.none { request ->
            request.str("status") in OPEN_REQUESTS &&
                runCatching { Instant.parse(request.str("expiresAt")).toEpochMilli() > now }.getOrDefault(false)
        }

/** Screen text from `GET /api/sessions/:id/terminal-prompt`, without terminal controls, tail kept. */
fun terminalPromptText(result: JSONObject): String? {
    if (!result.has("text")) return null
    val clean = result.optString("text")
        .replace(Regex("\u001b\\[[0-?]*[ -/]*[@-~]"), "")
        .replace(Regex("[\u0000-\u0008\u000b-\u001f\u007f]"), "")
        .trimEnd()
    return if (clean.length <= TERMINAL_PROMPT_MAX_CHARS) clean
    else clean.takeLast(TERMINAL_PROMPT_MAX_CHARS).substringAfter('\n')
}

@Composable
fun TerminalPromptCard(vm: RelayModel, canEscape: Boolean) {
    val session = vm.session
    val now = rememberClockUntil(vm.interactions.map { it.str("expiresAt") })
    val eligible = terminalPromptEligible(session, vm.interactions, now)
    val id = session?.id ?: ""
    var text by remember(id) { mutableStateOf<String?>(null) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(id, eligible, lifecycle) {
        text = null
        if (!eligible || id.isBlank()) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                text = try {
                    terminalPromptText(vm.api.api("/api/sessions/$id/terminal-prompt"))
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    null
                }
                delay(3000)
            }
        }
    }
    val screen = text ?: return
    if (!eligible) return
    val vertical = rememberScrollState()
    // The prompt and its choices sit at the bottom of the screen.
    LaunchedEffect(screen) { vertical.scrollTo(vertical.maxValue) }
    Surface(
        Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 4.dp),
        shape = WorkbenchShape,
        color = wb.notice,
        contentColor = wb.noticeText,
        border = BorderStroke(1.dp, wb.amber),
    ) {
        Column {
            Row(
                Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(Icons.Outlined.Terminal, null, Modifier.size(18.dp))
                Text(
                    "Waiting on a prompt in the terminal",
                    Modifier.semantics { heading() },
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
            }
            Box(
                Modifier.fillMaxWidth()
                    .heightIn(max = 220.dp)
                    .background(wb.term)
                    .verticalScroll(vertical)
                    .horizontalScroll(rememberScrollState())
                    .semantics { contentDescription = "Terminal screen (read-only)" }
                    .padding(horizontal = 10.dp, vertical = 8.dp)
            ) {
                Text(
                    screen.ifBlank { "(The terminal screen is empty.)" },
                    color = wb.text,
                    fontFamily = FontFamily.Monospace,
                    style = MaterialTheme.typography.bodySmall,
                    softWrap = false,
                )
            }
            Text(
                "Press Esc, then send your answer as a normal message.",
                Modifier.padding(start = 10.dp, end = 10.dp, top = 8.dp),
                style = MaterialTheme.typography.bodySmall,
            )
            if (canEscape)
                OutlinedButton(
                    onClick = { vm.command("/esc", preserveDraft = true) },
                    enabled = !vm.sending && !vm.working,
                    modifier = Modifier.fillMaxWidth().padding(10.dp).heightIn(min = 48.dp),
                    shape = WorkbenchShape,
                    border = BorderStroke(1.dp, wb.amber),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = wb.noticeText),
                ) {
                    Text("Esc (cancel prompt)")
                }
            else Spacer(Modifier.height(8.dp))
        }
    }
}
