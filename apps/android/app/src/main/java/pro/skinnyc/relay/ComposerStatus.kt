package pro.skinnyc.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.text.NumberFormat
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

private fun counter(value: JSONObject?, key: String): String =
    if (value == null || !value.has(key) || value.isNull(key)) "Not reported"
    else NumberFormat.getIntegerInstance().format(value.optLong(key))

/** Native settings shared by the composer bar (model, thinking) and the context row (tokens, permissions, mode). */
class ComposerStatusState(val sessionId: String) {
    var models by mutableStateOf<JSONObject?>(null)
    var permissions by mutableStateOf<JSONObject?>(null)
    var mode by mutableStateOf<JSONObject?>(null)
    var usage by mutableStateOf<JSONObject?>(null)
    var loadError by mutableStateOf("")
    var revision by mutableIntStateOf(0)
    val current: JSONObject? get() = models?.optJSONObject("current") ?: models?.optJSONObject("default")
}

@Composable
fun rememberComposerStatus(vm: RelayModel): ComposerStatusState? {
    val session = vm.session ?: return null
    val st = remember(session.id) { ComposerStatusState(session.id) }
    LaunchedEffect(session.id, session.data.str("generation"), session.data.optBoolean("connected"), session.can("changeModel"), st.revision) {
        var cycle = 0
        while (true) {
            if (session.data.optBoolean("connected")) {
                try {
                    st.usage = vm.api.api("/api/sessions/${session.id}/usage")
                    if (cycle % 6 == 0) {
                        if (session.can("changeModel")) st.models = vm.api.api("/api/sessions/${session.id}/models")
                        st.permissions = vm.api.api("/api/sessions/${session.id}/permissions")
                        st.mode = vm.api.api("/api/sessions/${session.id}/mode")
                    }
                    st.loadError = ""
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    st.loadError = e.message ?: "Could not load native settings"
                }
            }
            cycle++
            delay(10000)
        }
    }
    return st
}

/** A compact pill that shrinks and ellipsizes instead of wrapping (web REQ-023). */
@Composable
fun ComposerPill(text: String, description: String, modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit) {
    Surface(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(6.dp),
        color = MaterialTheme.colorScheme.surfaceVariant,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier.heightIn(min = 48.dp).padding(vertical = 8.dp).semantics { contentDescription = description },
    ) {
        Row(Modifier.padding(start = 8.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(text, Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelMedium)
            Icon(Icons.Outlined.ExpandMore, null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** Model and thinking pills for the composer bar; each opens a one-click anchored menu. */
@Composable
fun RowScope.ComposerModelPills(vm: RelayModel, st: ComposerStatusState) {
    val session = vm.session ?: return
    var open by remember(session.id) { mutableStateOf("") }
    val current = st.current
    val selected = current?.let { c -> st.models?.rows("groups")?.find { it.str("id") == c.str("provider") }?.rows("models")?.find { it.str("id") == c.str("model") } }
    val efforts = selected?.optJSONArray("reasoningEfforts")
    Box(Modifier.weight(1f, fill = false)) {
        ComposerPill(current?.str("model")?.ifBlank { null } ?: session.model.ifBlank { "Model" }, "Quick model settings") { open = "model" }
        ModelMenu(vm, session, st, "model", open == "model") { open = "" }
    }
    Spacer(Modifier.width(4.dp))
    Box(Modifier.weight(1f, fill = false)) {
        ComposerPill(
            current?.str("reasoningEffort")?.ifBlank { null }?.let { "Think: $it" }
                ?: if (efforts != null && efforts.length() > 0) "Think: Default" else "Think",
            "Quick thinking settings",
        ) { open = "thinking" }
        ModelMenu(vm, session, st, "thinking", open == "thinking") { open = "" }
    }
}

/** Token usage, permissions and mode above the composer, as on the web context row. */
@Composable
fun ComposerContextRow(vm: RelayModel, st: ComposerStatusState) {
    val session = vm.session ?: return
    var open by remember(session.id) { mutableStateOf("") }
    val usage = st.usage
    val usageText = if (usage?.optBoolean("supported") == true) {
        val key = if (usage.has("contextUsed")) "contextUsed" else "total"
        "${counter(usage, key)}${if (usage.has("contextWindow")) " / ${counter(usage, "contextWindow")}" else ""} tokens"
    } else "Tokens"
    Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp).semantics { contentDescription = "Native session settings" }, verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f, fill = false)) {
            ComposerPill(usageText, "Token usage") { open = "usage" }
            DropdownMenu(open == "usage", { open = "" }, Modifier.widthIn(min = 240.dp, max = 340.dp)) {
                Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Token usage", style = MaterialTheme.typography.titleSmall)
                    if (usage?.optBoolean("supported") == true) {
                        Text("Current context: ${counter(usage, "contextUsed")}${if (usage.has("contextWindow")) " of ${counter(usage, "contextWindow")}" else ""}")
                        Text("Session input: ${counter(usage, "input")}\nSession output: ${counter(usage, "output")}\nSession total: ${counter(usage, "total")}${if (usage.optBoolean("partial")) " (retained history)" else ""}")
                        Text("Native reported counters. Context use and accumulated session use are different measurements.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    } else Text(usage?.str("reason")?.ifBlank { st.loadError } ?: st.loadError.ifBlank { "Waiting for native usage counters." })
                }
            }
        }
        if (session.data.optBoolean("connected") && "compact" in vm.nativeCommands) {
            Spacer(Modifier.width(4.dp))
            ComposerPill(
                if (vm.compacting) "Compacting…" else "Compact",
                if (session.data.str("status") in setOf("working", "blocked")) "Compact: stop the turn and run /compact now" else "Compact: run /compact now",
                enabled = !vm.compacting,
            ) { vm.compactNow() }
        }
        Spacer(Modifier.width(8.dp))
        Row(Modifier.weight(1f), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f, fill = false)) {
            val p = st.permissions
            ComposerPill(p?.str("currentName")?.ifBlank { p.str("current") }?.ifBlank { null } ?: "Permissions", "Quick permission settings") { open = "permissions" }
            PolicyMenu(vm, session, "permissions", p, open == "permissions", { st.revision++; vm.reload() }) { open = "" }
        }
        val m = st.mode
        if (m?.optBoolean("supported") == true) {
            Spacer(Modifier.width(4.dp))
            Box(Modifier.weight(1f, fill = false)) {
                ComposerPill("Mode: ${m.str("currentName").ifBlank { m.str("current") }}", "Quick agent mode") { open = "mode" }
                PolicyMenu(vm, session, "mode", m, open == "mode", { st.revision++; vm.reload() }) { open = "" }
            }
        }
        }
    }
}

/** One click picks a model or thinking level and applies it (web ModelMenu). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ModelMenu(vm: RelayModel, session: Session, st: ComposerStatusState, kind: String, expanded: Boolean, close: () -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf("") }
    var notice by remember { mutableStateOf("") }
    var fallback by remember { mutableStateOf(false) }
    val catalog = st.models
    DropdownMenu(expanded, { if (busy.isBlank()) { notice = ""; close() } }, Modifier.widthIn(min = 240.dp, max = 360.dp).heightIn(max = 460.dp)) {
        if (catalog == null) {
            Text(st.loadError.ifBlank { "This harness does not expose live model or thinking changes." }, Modifier.padding(16.dp))
            if (kind == "model") DropdownMenuItem(text = { Text("Swap provider…") }, onClick = { close(); fallback = true }, modifier = Modifier.heightIn(min = 48.dp))
            return@DropdownMenu
        }
        val current = catalog.optJSONObject("current") ?: catalog.obj("default")
        val disabled = busy.isNotBlank() || !session.data.optBoolean("connected") || !session.can("changeModel")
        fun apply(key: String, provider: String, model: String, effort: String?) {
            busy = key; notice = ""
            scope.launch {
                try {
                    val restartProfile = catalog.str("restartProfile")
                    if (restartProfile.isBlank() || model == current.str("model")) {
                        val body = json("provider" to provider, "model" to model).apply { if (!effort.isNullOrBlank()) put("reasoningEffort", effort) }
                        vm.api.api("/api/sessions/${session.id}/model", "POST", body, session.data.str("generation"))
                    } else {
                        // A pinned model changes by resuming the conversation in a new process.
                        var receipt = vm.api.api("/api/sessions/${session.id}/provider-swap", "POST", json(
                            "requestId" to UUID.randomUUID().toString(),
                            "generation" to session.data.str("generation"),
                            "profileId" to restartProfile,
                            "model" to model,
                            "confirm" to true,
                        ))
                        var i = 0
                        while (receipt.str("status") == "restarting" && i++ < 60) {
                            delay(2000)
                            receipt = vm.api.api("/api/sessions/${session.id}/provider-swap/${receipt.str("requestId")}")
                        }
                        if (receipt.str("status") != "started")
                            throw IllegalStateException(receipt.str("diagnostic").ifBlank { "The switch is unconfirmed. Check the Agent pane before retrying." })
                    }
                    st.revision++
                    vm.reload()
                    close()
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    notice = e.message ?: "Could not change model"
                } finally { busy = "" }
            }
        }
        if (kind == "thinking") {
            val selected = catalog.rows("groups").find { it.str("id") == current.str("provider") }?.rows("models")?.find { it.str("id") == current.str("model") }
            val efforts = selected?.optJSONArray("reasoningEfforts")
            if (efforts == null || efforts.length() == 0) Text("This model does not expose thinking levels.", Modifier.padding(16.dp))
            else (0 until efforts.length()).map { efforts.getString(it) }.forEach { e ->
                val checked = e == current.str("reasoningEffort")
                ChoiceMenuItem(if (busy == e) "$e…" else e, "", checked, enabled = !disabled) {
                    if (checked) close() else apply(e, current.str("provider"), current.str("model"), e)
                }
            }
        } else {
            val groups = catalog.rows("groups")
            groups.forEach { g ->
                if (groups.size > 1) Text(g.str("name"), Modifier.padding(horizontal = 16.dp, vertical = 6.dp), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                g.rows("models").forEach { m ->
                    val key = "${g.str("id")}/${m.str("id")}"
                    val checked = g.str("id") == current.str("provider") && m.str("id") == current.str("model")
                    ChoiceMenuItem(if (busy == key) "${m.str("name")}…" else m.str("name").ifBlank { m.str("id") }, m.str("description"), checked, enabled = !disabled) {
                        if (checked) close() else apply(key, g.str("id"), m.str("id"), m.str("defaultReasoningEffort").takeIf { it.isNotBlank() })
                    }
                }
            }
        }
        if (notice.isNotBlank()) Text(notice, Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error)
    }
    if (fallback) ModalBottomSheet(onDismissRequest = { fallback = false }) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).navigationBarsPadding().imePadding(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            ProviderSwapForm(vm, session) { fallback = false }
            Spacer(Modifier.height(16.dp))
        }
    }
}

/** Permission presets and agent mode: pick an option, confirm, apply. */
@Composable
private fun PolicyMenu(vm: RelayModel, session: Session, kind: String, settings: JSONObject?, expanded: Boolean, saved: () -> Unit, close: () -> Unit) {
    var choice by remember(settings?.toString()) { mutableStateOf(settings?.str("current").orEmpty()) }
    var confirmed by remember(choice) { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    DropdownMenu(expanded, { if (!busy) { notice = ""; close() } }, Modifier.widthIn(min = 260.dp, max = 360.dp).heightIn(max = 480.dp)) {
        Text(if (kind == "mode") "Agent mode" else "Permissions", Modifier.padding(horizontal = 16.dp, vertical = 6.dp), style = MaterialTheme.typography.titleSmall)
        if (settings?.optBoolean("supported") != true) {
            Text(settings?.str("reason")?.ifBlank { "This harness does not expose these settings." } ?: "Waiting for native settings.", Modifier.padding(16.dp))
            return@DropdownMenu
        }
        Text(settings.str("note").ifBlank { settings.str("reason") }.ifBlank { "Controls this agent's subsequent turns." }, Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        settings.rows("options").forEach { o ->
            ChoiceMenuItem(o.str("name").ifBlank { o.str("value") }, o.str("description"), o.str("value") == choice, enabled = !busy) { choice = o.str("value"); notice = "" }
        }
        if (choice != settings.str("current")) {
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Checkbox(confirmed, { confirmed = it }, enabled = !busy)
                Text("Apply this change to this session", style = MaterialTheme.typography.bodySmall)
            }
            Button(enabled = confirmed && !busy && session.data.optBoolean("connected"), onClick = {
                busy = true
                scope.launch {
                    try {
                        vm.api.api("/api/sessions/${session.id}/$kind", "POST", json("value" to choice, "expected" to settings.str("current"), "confirm" to confirmed), session.data.str("generation"))
                        saved()
                        close()
                    } catch (e: Exception) { if (e is CancellationException) throw e; notice = e.message ?: "Could not change settings" }
                    finally { busy = false }
                }
            }, modifier = Modifier.padding(horizontal = 16.dp).fillMaxWidth().heightIn(min = 48.dp)) { Text(if (busy) "Applying…" else "Apply settings") }
        }
        if (notice.isNotBlank()) Text(notice, Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error)
    }
}
