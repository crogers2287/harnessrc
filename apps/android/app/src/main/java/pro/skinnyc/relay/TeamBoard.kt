package pro.skinnyc.relay

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.OpenInNew
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONObject

/** One agent row from `/api/sessions/:id/subagents` (teammate, workflow agent or plain sub-agent). */
data class TeamAgent(
    val id: String,
    val name: String,
    val status: String,
    val model: String,
    val updatedAt: String,
    val kind: String,
    val group: String,
    val groupLabel: String,
    val phase: String,
    val color: String,
    val description: String,
    val lastAction: String,
) {
    constructor(o: JSONObject) : this(
        o.str("id"), o.str("name", "Agent"), o.str("status"), o.str("model"), o.str("updatedAt"),
        o.str("kind", "subagent"), o.str("group"), o.str("groupLabel"), o.str("phase"), o.str("color"),
        o.str("description"), o.str("lastAction"),
    )
    val live get() = status == "working" || status == "blocked"
}
data class TeamMessage(val from: String, val to: String, val summary: String, val at: String) {
    constructor(o: JSONObject) : this(o.str("from"), o.str("to"), o.str("summary"), o.str("at"))
}
data class AgentGroup(val key: String, val title: String, val teammates: Boolean, val phases: List<Pair<String, List<TeamAgent>>>)

/** Teams and workflow runs first (workflow agents split by phase), plain sub-agents last. */
fun agentGroups(agents: List<TeamAgent>): List<AgentGroup> {
    val order = LinkedHashMap<String, MutableList<TeamAgent>>()
    agents.forEach { a -> order.getOrPut(if (a.group.isBlank()) "subagent" else "${a.kind}:${a.group}") { mutableListOf() }.add(a) }
    return order.entries.sortedBy { it.key == "subagent" }.map { (key, list) ->
        val first = list.first()
        val label = first.groupLabel.ifBlank { first.group }
        val title = when {
            key == "subagent" -> "Sub-agents"
            first.kind == "teammate" -> "Team $label"
            first.kind == "workflow" -> "Workflow $label"
            else -> label
        }
        val phases = if (first.kind == "workflow" && key != "subagent")
            list.groupBy { it.phase }.toList() else listOf("" to list.toList())
        AgentGroup(key, title, first.kind == "teammate" && key != "subagent", phases)
    }
}

fun teamAgo(iso: String, now: Long = System.currentTimeMillis()): String {
    val at = runCatching { java.time.Instant.parse(iso).toEpochMilli() }.getOrNull() ?: return ""
    val s = ((now - at) / 1000).coerceAtLeast(0)
    return when {
        s < 10 -> "just now"
        s < 60 -> "${s}s ago"
        s < 3600 -> "${s / 60}m ago"
        s < 86400 -> "${s / 3600}h ago"
        else -> "${s / 86400}d ago"
    }
}

fun agentStatusLabel(value: String) = when (value) {
    "working" -> "Working"; "blocked" -> "Waiting"; "idle" -> "Ready"; "done" -> "Finished"
    "offline" -> "Offline"; "ended" -> "Ended"; else -> "Recorded"
}

private fun teamColor(name: String): Color? = when (name) {
    "red" -> Color(0xFFE98F8F); "blue" -> Color(0xFF8BB4FF); "green" -> Color(0xFF76C5A0)
    "yellow" -> Color(0xFFE6C36F); "purple" -> Color(0xFFC4A2F0); "orange" -> Color(0xFFEBA56F)
    "pink" -> Color(0xFFEE9AC6); "cyan" -> Color(0xFF79CFD8); else -> null
}

private const val WATCH_LIMIT = 6

@Composable
fun TeamBoard(vm: RelayModel, open: (String) -> Unit, modifier: Modifier = Modifier) {
    val parent = vm.selected
    var agents by remember(parent) { mutableStateOf<List<TeamAgent>>(emptyList()) }
    var messages by remember(parent) { mutableStateOf<List<TeamMessage>>(emptyList()) }
    var supported by remember(parent) { mutableStateOf(true) }
    var loading by remember(parent) { mutableStateOf(true) }
    var error by remember(parent) { mutableStateOf("") }
    var mode by rememberSaveable(parent) { mutableStateOf("board") }
    var picked by rememberSaveable(parent) { mutableStateOf<List<String>?>(null) }
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(parent, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                try {
                    val result = vm.api.api("/api/sessions/$parent/subagents")
                    agents = result.rows("subagents").map(::TeamAgent)
                    messages = result.rows("messages").map(::TeamMessage)
                    supported = result.optBoolean("supported"); error = ""
                } catch (e: Exception) { if (e is CancellationException) throw e; error = e.message ?: "Could not load agents" }
                loading = false
                now = System.currentTimeMillis()
                delay(if (agents.any { it.live }) 2000 else 5000)
            }
        }
    }
    val watched = (picked ?: (agents.filter { it.live }.ifEmpty { agents }).map { it.id })
        .filter { id -> agents.any { it.id == id } }.take(WATCH_LIMIT)
    val toggle: (String) -> Unit = { id ->
        val base = picked ?: watched
        picked = if (id in base) base - id else (base + id).takeLast(WATCH_LIMIT)
    }
    Column(modifier.fillMaxSize()) {
        val working = agents.count { it.live }
        val finished = agents.count { it.status in setOf("ended", "done", "idle") }
        Text(
            buildString {
                append("${agents.size} agent${if (agents.size == 1) "" else "s"}")
                if (working > 0) append(" · $working working")
                if (finished > 0) append(" · $finished finished or idle")
            },
            Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
            style = MaterialTheme.typography.bodySmall, color = wb.muted,
        )
        Row(Modifier.padding(horizontal = 12.dp).border(1.dp, wb.line, WorkbenchShape)) {
            listOf("board" to "Board", "watch" to "Watch ${watched.size}", "messages" to "Messages ${messages.size}").forEach { (id, label) ->
                val on = mode == id
                Text(
                    label,
                    Modifier.background(if (on) wb.active else Color.Transparent)
                        .selectable(selected = on, role = Role.Tab, onClick = { mode = id })
                        .heightIn(min = 40.dp).padding(horizontal = 14.dp, vertical = 10.dp),
                    style = MaterialTheme.typography.bodySmall,
                    color = if (on) wb.activeText else wb.muted,
                )
            }
        }
        if (loading) LinearProgressIndicator(Modifier.fillMaxWidth().padding(top = 8.dp))
        if (error.isNotBlank()) Text(error, Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error)
        if (!loading && agents.isEmpty()) Text(
            if (supported) "No agents yet. Sub-agents, agent-team teammates and workflow agents show up here while they work."
            else "This harness does not expose linked agents to Relay yet.",
            Modifier.padding(16.dp), color = wb.muted,
        )
        when (mode) {
            "watch" -> WatchPager(vm, agents.filter { it.id in watched }.sortedBy { watched.indexOf(it.id) }, open, toggle, Modifier.weight(1f))
            "messages" -> MessageFeed(messages, agents, now, open, Modifier.weight(1f))
            else -> LazyColumn(Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                agentGroups(agents).forEach { group ->
                    item(key = "h:" + group.key) {
                        Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.Bottom) {
                            Text(group.title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = wb.text)
                            val count = group.phases.sumOf { it.second.size }
                            Text("  $count ${if (group.teammates) "teammates" else "agents"}", style = MaterialTheme.typography.labelSmall, color = wb.muted)
                        }
                    }
                    group.phases.forEach { (phase, list) ->
                        if (phase.isNotBlank()) item(key = "p:${group.key}:$phase") {
                            Text(phase.uppercase(), style = MaterialTheme.typography.labelSmall, color = wb.muted)
                        }
                        items(list, key = { it.id }) { a -> AgentCard(a, a.id in watched, now, { open(a.id) }, { toggle(a.id) }) }
                    }
                }
            }
        }
    }
}

@Composable
private fun StatusDot(agent: TeamAgent) {
    val color = when (agent.status) {
        "working" -> wb.green; "blocked" -> wb.amber; "idle", "done" -> wb.blue; else -> wb.subtle
    }
    val motion = LocalContext.current.let { android.provider.Settings.Global.getFloat(it.contentResolver, android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 1f) != 0f }
    val pulse = if (agent.status == "working" && motion) rememberInfiniteTransition(label = "dot")
        .animateFloat(1f, 0.35f, infiniteRepeatable(tween(700), RepeatMode.Reverse), label = "pulse").value else 1f
    Box(Modifier.size(8.dp).alpha(pulse).clip(CircleShape).background(color))
}

@Composable
private fun StatusPill(status: String) = Text(
    agentStatusLabel(status),
    Modifier.clip(WorkbenchShape).background(wb.hover).padding(horizontal = 6.dp, vertical = 1.dp),
    style = MaterialTheme.typography.labelSmall, color = wb.muted,
)

@Composable
private fun AgentCard(a: TeamAgent, watched: Boolean, now: Long, open: () -> Unit, toggle: () -> Unit) {
    val stripe = teamColor(a.color) ?: wb.line
    Row(
        Modifier.fillMaxWidth().clip(WorkbenchShape)
            .border(1.dp, if (a.live) stripe.copy(alpha = 0.6f) else wb.line, WorkbenchShape)
            .background(wb.panel).height(IntrinsicSize.Min),
    ) {
        Box(Modifier.width(3.dp).fillMaxHeight().background(stripe))
        Column(Modifier.weight(1f).clickable(onClick = open).padding(horizontal = 12.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                StatusDot(a)
                Text(a.name, Modifier.weight(1f), fontWeight = FontWeight.SemiBold, color = wb.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                StatusPill(a.status)
            }
            if (a.description.isNotBlank() && a.description != a.name)
                Text(a.description, style = MaterialTheme.typography.bodySmall, color = wb.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(a.lastAction.ifBlank { "No tool calls yet" }, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, color = wb.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("${a.model.ifBlank { "Model not reported" }} · ${teamAgo(a.updatedAt, now)}", style = MaterialTheme.typography.labelSmall, color = wb.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        IconButton(onClick = toggle, modifier = Modifier.fillMaxHeight().width(48.dp)) {
            Icon(
                if (watched) Icons.Outlined.Visibility else Icons.Outlined.VisibilityOff,
                if (watched) "Stop watching ${a.name}" else "Watch ${a.name}",
                tint = if (watched) wb.blue else wb.muted,
            )
        }
    }
}

@Composable
private fun WatchPager(vm: RelayModel, agents: List<TeamAgent>, open: (String) -> Unit, toggle: (String) -> Unit, modifier: Modifier) {
    if (agents.isEmpty()) {
        Text("Pick agents to watch with the eye button on the Board.", Modifier.padding(16.dp), color = wb.muted)
        return
    }
    val pager = rememberPagerState { agents.size }
    Column(modifier.fillMaxWidth().padding(top = 8.dp)) {
        // Swipe sideways between live agents; dots show where you are.
        HorizontalPager(pager, Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(horizontal = 12.dp), pageSpacing = 8.dp, key = { agents[it].id }) { page ->
            val a = agents[page]
            val stripe = teamColor(a.color) ?: wb.line
            Column(Modifier.fillMaxSize().clip(WorkbenchShape).border(1.dp, wb.line, WorkbenchShape).background(wb.panel)) {
                Box(Modifier.fillMaxWidth().height(3.dp).background(stripe))
                Row(Modifier.padding(start = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    StatusDot(a)
                    Text(a.name, Modifier.weight(1f), fontWeight = FontWeight.SemiBold, color = wb.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    StatusPill(a.status)
                    IconButton(onClick = { open(a.id) }) { Icon(Icons.Outlined.OpenInNew, "Open ${a.name}") }
                    IconButton(onClick = { toggle(a.id) }) { Icon(Icons.Outlined.Close, "Stop watching ${a.name}") }
                }
                Text(
                    a.lastAction.ifBlank { "No tool calls yet" },
                    Modifier.fillMaxWidth().background(wb.bg).padding(horizontal = 10.dp, vertical = 5.dp),
                    fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, color = wb.text, maxLines = 2, overflow = TextOverflow.Ellipsis,
                )
                AgentConversation(vm, a.id, activity = false, modifier = Modifier.weight(1f), compact = true)
            }
        }
        Row(Modifier.fillMaxWidth().padding(8.dp), horizontalArrangement = Arrangement.Center) {
            repeat(agents.size) { i ->
                Box(Modifier.padding(3.dp).size(7.dp).clip(CircleShape).background(if (pager.currentPage == i) wb.text else wb.subtle)
                    .semantics { contentDescription = "Agent ${i + 1} of ${agents.size}" })
            }
        }
    }
}

@Composable
private fun MessageFeed(messages: List<TeamMessage>, agents: List<TeamAgent>, now: Long, open: (String) -> Unit, modifier: Modifier) {
    if (messages.isEmpty()) {
        Text("No messages between agents yet. Agent teams message each other here.", Modifier.padding(16.dp), color = wb.muted)
        return
    }
    val byName = agents.associateBy { it.name }
    LazyColumn(modifier.fillMaxWidth(), contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp)) {
        items(messages.asReversed(), key = { "${it.at}:${it.from}:${it.to}:${it.summary}" }) { m ->
            Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    NameChip(m.from, byName[m.from], open)
                    Text("  →  ", color = wb.muted, style = MaterialTheme.typography.bodySmall)
                    NameChip(m.to, byName[m.to], open)
                    Spacer(Modifier.weight(1f))
                    Text(teamAgo(m.at, now), style = MaterialTheme.typography.labelSmall, color = wb.muted)
                }
                Text(m.summary, style = MaterialTheme.typography.bodyMedium, color = wb.text)
            }
            HorizontalDivider(color = wb.line)
        }
    }
}

@Composable
private fun NameChip(name: String, agent: TeamAgent?, open: (String) -> Unit) {
    val color = agent?.let { teamColor(it.color) } ?: wb.blue
    if (agent == null) Text(name, fontWeight = FontWeight.SemiBold, color = wb.text, style = MaterialTheme.typography.bodySmall)
    else Text(
        name,
        Modifier.clip(WorkbenchShape).clickable(role = Role.Button) { open(agent.id) }.heightIn(min = 32.dp).padding(horizontal = 4.dp, vertical = 6.dp),
        fontWeight = FontWeight.SemiBold, color = color, style = MaterialTheme.typography.bodySmall,
    )
}
