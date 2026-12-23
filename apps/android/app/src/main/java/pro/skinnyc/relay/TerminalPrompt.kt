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
import androidx.compose.ui.platform.LocalConfiguration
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
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/** Most characters shown; the gateway already caps the screen, this guards the UI. */
const val TERMINAL_PROMPT_MAX_CHARS = 12_000

private val OPEN_REQUESTS = setOf("pending", "responding", "answered", "uncertain")

private val ENDED = setOf("ended", "offline", "done")

/** A startup question comes before the agent has a native session, so Relay lists it as unbound. */
fun hasTerminal(session: Session): Boolean =
    session.data.str("ownership") == "herdr-cli" ||
        (session.data.str("ownership") == "observed" && session.data.str("nativeSessionId").startsWith("unbound:"))

/**
 * A live terminal session with no question Relay can still act on. The gateway then shows the
 * screen only when the agent is blocked or a highlighted menu (trust prompt, picker) is on screen.
 * Mirrors the gateway's check.
 */
fun terminalPromptEligible(session: Session?, interactions: List<JSONObject>, now: Long): Boolean =
    session != null &&
        session.status !in ENDED &&
        hasTerminal(session) &&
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

/** A menu the gateway found on screen: its options and the highlighted one. */
data class TerminalMenu(val options: List<String>, val selected: Int)

data class TerminalScreen(val text: String, val menu: TerminalMenu?, val truncated: Boolean = false, val pager: Boolean = false)

fun terminalMenu(result: JSONObject): TerminalMenu? {
    val menu = result.optJSONObject("menu") ?: return null
    val array = menu.optJSONArray("options") ?: return null
    val options = (0 until array.length()).map { array.optString(it) }
    val selected = menu.optInt("selected", -1)
    return if (options.size in 2..12 && selected in options.indices) TerminalMenu(options, selected) else null
}

/** Body for `POST /terminal-prompt/answer`: the option plus the menu it was picked from. */
fun terminalChoiceBody(menu: TerminalMenu, choice: Int): JSONObject =
    JSONObject()
        .put("choice", choice)
        .put("seen", JSONObject().put("options", JSONArray(menu.options)).put("selected", menu.selected))

@Composable
fun TerminalPromptCard(vm: RelayModel, canEscape: Boolean) {
    val session = vm.session
    val now = rememberClockUntil(vm.interactions.map { it.str("expiresAt") })
    val eligible = terminalPromptEligible(session, vm.interactions, now)
    val id = session?.id ?: ""
    var current by remember(id) { mutableStateOf<TerminalScreen?>(null) }
    var refresh by remember(id) { mutableIntStateOf(0) }
    var answering by remember(id) { mutableStateOf(false) }
    var result by remember(id) { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val blocked = session?.status == "blocked"
    LaunchedEffect(id, eligible, lifecycle, refresh) {
        if (refresh == 0) current = null
        if (!eligible || id.isBlank()) { current = null; return@LaunchedEffect }
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                current = try {
                    val body = vm.api.api("/api/sessions/$id/terminal-prompt")
                    terminalPromptText(body)?.let { TerminalScreen(it, terminalMenu(body), body.optBoolean("truncated"), body.optBoolean("pager")) }
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    null
                }
                delay(if (blocked) 3000 else 4000)
            }
        }
    }
    val shown = current ?: return
    if (!eligible) return
    val screen = shown.text
    val menu = shown.menu
    val canAnswer = session?.data?.optBoolean("connected") == true && (session.can("sendMessage") || session.can("steerActiveTurn") || session.data.str("ownership") == "observed")
    fun answer(body: JSONObject) {
        if (answering) return
        answering = true
        result = ""
        scope.launch {
            try {
                vm.api.api("/api/sessions/$id/terminal-prompt/answer", "POST", body)
                result = "Sent to the terminal."
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                result = if (e is ApiFailure && e.status == 409) "The prompt changed. Check the screen and try again."
                else e.message ?: "Could not send to the terminal."
            } finally {
                answering = false
                delay(600)
                refresh++
            }
        }
    }
    var expanded by remember(id) { mutableStateOf(false) }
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
                    if (menu != null) "The terminal is asking" else "Waiting on a prompt in the terminal",
                    Modifier.weight(1f).semantics { heading() },
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                TextButton(onClick = { expanded = !expanded }) { Text(if (expanded) "Shrink" else "Expand", color = wb.noticeText) }
            }
            if (shown.pager || shown.truncated)
                Column(Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        if (shown.pager) "Showing the full request. Close it to get back to the choices."
                        else "Part of this request is hidden. Read all of it before you approve.",
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    if (canAnswer)
                        Button(
                            onClick = {
                                if (!shown.pager) expanded = true
                                answer(JSONObject().put("key", if (shown.pager) "q" else "ctrl+a"))
                            },
                            enabled = !answering,
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                            shape = WorkbenchShape,
                        ) { Text(if (shown.pager) "Close full request" else "View all (Ctrl+A)") }
                }
            Box(
                Modifier.fillMaxWidth()
                    .heightIn(max = if (expanded) (LocalConfiguration.current.screenHeightDp * 0.5f).dp else 220.dp)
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
            if (canAnswer && menu != null)
                Column(
                    Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, top = 8.dp)
                        .semantics { contentDescription = "Terminal options" },
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    menu.options.forEachIndexed { index, option ->
                        val chosen = index == menu.selected
                        val modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
                        if (chosen)
                            Button(
                                onClick = { answer(terminalChoiceBody(menu, index)) },
                                enabled = !answering,
                                modifier = modifier,
                                shape = WorkbenchShape,
                            ) { Text(option) }
                        else
                            OutlinedButton(
                                onClick = { answer(terminalChoiceBody(menu, index)) },
                                enabled = !answering,
                                modifier = modifier,
                                shape = WorkbenchShape,
                                border = BorderStroke(1.dp, wb.amber),
                                colors = ButtonDefaults.outlinedButtonColors(contentColor = wb.noticeText),
                            ) { Text(option) }
                    }
                }
            if (canAnswer)
                Row(
                    Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, top = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    listOf("up" to "↑", "down" to "↓", "enter" to "Enter").forEach { (key, label) ->
                        OutlinedButton(
                            onClick = { answer(JSONObject().put("key", key)) },
                            enabled = !answering,
                            modifier = Modifier.weight(1f).heightIn(min = 48.dp).semantics {
                                contentDescription = when (key) { "up" -> "Up arrow"; "down" -> "Down arrow"; else -> "Enter" }
                            },
                            shape = WorkbenchShape,
                            border = BorderStroke(1.dp, wb.amber),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = wb.noticeText),
                        ) { Text(label) }
                    }
                }
            Text(
                if (menu != null && canAnswer) "Pick an option above, or use the keys."
                else "Press Esc, then send your answer as a normal message.",
                Modifier.padding(start = 10.dp, end = 10.dp, top = 8.dp),
                style = MaterialTheme.typography.bodySmall,
            )
            TextButton(onClick = { vm.terminalView = "agent" }, modifier = Modifier.padding(horizontal = 4.dp).heightIn(min = 48.dp)) {
                Text("Open agent terminal", color = wb.noticeText)
            }
            if (result.isNotBlank())
                Text(result, Modifier.padding(start = 10.dp, end = 10.dp, top = 4.dp), style = MaterialTheme.typography.bodySmall)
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
