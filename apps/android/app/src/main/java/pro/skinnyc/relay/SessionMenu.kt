package pro.skinnyc.relay

import android.content.Context
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONObject

private val uuid = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", RegexOption.IGNORE_CASE)
private val piSessionId = Regex("_([0-9a-f-]{36})\\.jsonl$", RegexOption.IGNORE_CASE)

/** Saved, closed or ended sessions can be started again from their folder (web SessionActions). */
val Session.restartable
    get() = data.optBoolean("canManage") &&
        (data.optBoolean("archived") || !data.optBoolean("connected") || status == "ended")

/** The launch draft "Restart with new settings" hands to the new-session form; same fields as the web. */
fun restartDraft(s: Session, requestId: String = UUID.randomUUID().toString()): JSONObject {
    val raw = s.data.str("nativeSessionId")
    // Agampo (pi) sessions are identified by transcript path; resume takes the id from its name.
    val native = if (s.harness == "pi") piSessionId.find(raw)?.groupValues?.get(1) ?: raw else raw
    return json(
        "requestId" to requestId,
        "profileId" to "",
        "cwd" to s.cwd,
        "name" to s.title,
        "model" to "",
        "prompt" to "",
        // Keep the old harness selected even when its conversation cannot be resumed.
        "resumeHarness" to s.harness,
        "resume" to native.takeIf { s.harness in listOf("claude", "codex", "pi") && uuid.matches(it) },
        "resumeOn" to (s.harness in listOf("claude", "codex", "pi") && uuid.matches(native)).takeIf { it },
    )
}

/** Quick restart and restart-with-settings, shared by the long-press menu and the action sheet. */
class RestartState {
    var busy by mutableStateOf(false)
    var note by mutableStateOf("")
    // Reused after an uncertain delivery so a second tap cannot start a second session.
    var requestId = UUID.randomUUID().toString()
}

suspend fun quickRestart(vm: RelayModel, s: Session, st: RestartState): Boolean {
    st.busy = true
    st.note = ""
    try {
        val receipt = vm.api.api("/api/sessions/${s.id}/relaunch", "POST", json("requestId" to st.requestId))
        st.requestId = UUID.randomUUID().toString()
        vm.reload()
        if (receipt.str("status") == "started") return true
        st.note = receipt.str("diagnostic").ifBlank { "Restart status: ${receipt.str("status")}" }
    } catch (e: Exception) {
        if (e is CancellationException) throw e
        st.note = e.message ?: "Restart failed"
    } finally {
        st.busy = false
    }
    return false
}

fun restartWithSettings(vm: RelayModel, context: Context, s: Session) {
    context.getSharedPreferences("relay", Context.MODE_PRIVATE).edit()
        .remove("launch.pending:${vm.api.base}")
        .putString("launch.draft:${vm.api.base}", restartDraft(s).toString())
        .commit()
    vm.commandAction = "new"
}

@Composable
private fun MenuAction(label: String, icon: ImageVector, enabled: Boolean = true, danger: Boolean = false, onClick: () -> Unit) {
    val color = if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface
    DropdownMenuItem(
        text = { Text(label, color = if (enabled) color else color.copy(alpha = 0.38f)) },
        leadingIcon = { Icon(icon, null, tint = if (danger) color else MaterialTheme.colorScheme.onSurfaceVariant) },
        enabled = enabled,
        onClick = onClick,
        modifier = Modifier.heightIn(min = 48.dp),
    )
}

/**
 * The small anchored long-press menu for a session row (web REQ-020 pointer menu). Forms that need
 * room (swap, rename, stop) open the full action sheet in that mode.
 */
@Composable
fun SessionRowMenu(vm: RelayModel, s: Session, expanded: Boolean, dismiss: () -> Unit, openSheet: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val restart = remember(s.id) { RestartState() }
    val manage = s.data.optBoolean("canManage")
    DropdownMenu(expanded, dismiss, Modifier.widthIn(min = 220.dp, max = 320.dp)) {
        Text(s.title, Modifier.padding(horizontal = 16.dp, vertical = 8.dp), style = MaterialTheme.typography.labelLarge, maxLines = 1)
        if (s.restartable) {
            MenuAction(if (restart.busy) "Restarting…" else "Quick restart", Icons.Outlined.PlayArrow, !restart.busy) {
                scope.launch { if (quickRestart(vm, s, restart)) dismiss() }
            }
            MenuAction("Restart with new settings…", Icons.Outlined.Tune, !restart.busy) {
                dismiss(); restartWithSettings(vm, context, s)
            }
            if (restart.note.isNotBlank())
                Text(restart.note, Modifier.padding(horizontal = 16.dp, vertical = 6.dp).widthIn(max = 288.dp),
                    color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            HorizontalDivider()
        }
        if (manage) {
            MenuAction("Switch provider or harness", Icons.Outlined.SwapHoriz) { dismiss(); openSheet("swap") }
            MenuAction("Rename", Icons.Outlined.Edit) { dismiss(); openSheet("rename") }
            MenuAction(if (s.data.optBoolean("pinned")) "Unpin" else "Pin to top", Icons.Outlined.PushPin, !vm.working) {
                vm.operation("/api/sessions/${s.id}/preferences", json("pinned" to !s.data.optBoolean("pinned")), "PATCH") { dismiss() }
            }
            MenuAction(if (s.data.optBoolean("archived")) "Restore to inbox" else "Hide from inbox", Icons.Outlined.Archive, !vm.working) {
                vm.operation("/api/sessions/${s.id}/preferences", json("archived" to !s.data.optBoolean("archived")), "PATCH") { dismiss() }
            }
        }
        if (s.can("interruptTurn"))
            MenuAction("Stop current turn", Icons.Outlined.StopCircle, danger = true) { dismiss(); openSheet("interrupt") }
        if (!manage && !s.can("interruptTurn"))
            Text("You can view this session but not manage it.", Modifier.padding(16.dp), style = MaterialTheme.typography.bodySmall)
    }
}
