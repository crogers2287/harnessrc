package pro.skinnyc.relay

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/*
 * Tool calls, reasoning and other agent activity, presented the way Pimote does (SPEC-B2 §2.5-2.6):
 * one card per call with a kind badge, the command/path in mono, a trailing status (running spinner,
 * completed check, error cross, diff stat for edits), an output strip, a one-line edit preview when
 * collapsed and a bounded, scrollable body when open. Colours come from Relay's wb tokens.
 */

private val CardShape = RoundedCornerShape(6.dp)
private val Mono = FontFamily.Monospace

@Composable
private fun kindToken(kind: String): Color =
    when (kind) {
        "shell", "read", "search" -> wb.blue
        "write" -> wb.green
        "edit" -> wb.amber
        else -> wb.muted
    }

private fun kindIcon(kind: String): ImageVector =
    when (kind) {
        "shell" -> Icons.Outlined.Terminal
        "read" -> Icons.Outlined.Visibility
        "edit", "write" -> Icons.Outlined.Edit
        "search" -> Icons.Outlined.Search
        else -> Icons.Outlined.Build
    }

@Composable
fun KindBadge(text: String, token: Color) {
    Box(
        Modifier.clip(RoundedCornerShape(3.dp))
            .background(token.copy(alpha = 0.20f).compositeOver(wb.tool))
            .border(1.dp, token.copy(alpha = 0.48f).compositeOver(wb.tool), RoundedCornerShape(3.dp))
            .padding(horizontal = 5.dp, vertical = 1.dp)
    ) {
        Text(text.uppercase(), color = token, fontSize = 11.sp, fontWeight = FontWeight.Bold, maxLines = 1)
    }
}

@Composable
private fun Chevron(expanded: Boolean, openAngle: Float = 90f) {
    val angle by animateFloatAsState(if (expanded) openAngle else 0f, label = "chevron")
    Icon(Icons.Outlined.ChevronRight, null, Modifier.size(16.dp).rotate(angle), tint = wb.muted)
}

@Composable
private fun StatusLabel(call: ToolCall) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        if ((call.kind == "edit" || call.kind == "write") && (call.adds + call.dels) > 0) {
            Text("+${call.adds}", color = wb.green, fontSize = 12.sp, fontFamily = Mono)
            if (call.dels > 0) Text("-${call.dels}", color = wb.red, fontSize = 12.sp, fontFamily = Mono)
        }
        when (call.state) {
            ToolState.Running -> {
                CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.5.dp, color = wb.blue)
                Text("running", color = wb.blue, fontSize = 12.sp)
            }
            ToolState.Done -> Icon(Icons.Outlined.Check, "Completed", Modifier.size(14.dp), tint = wb.muted)
            ToolState.Failed -> {
                Icon(Icons.Outlined.Close, null, Modifier.size(14.dp), tint = wb.red)
                Text(call.rawStatus.ifBlank { "error" }, color = wb.red, fontSize = 12.sp)
            }
            ToolState.NoResult -> Text("no result", color = wb.subtle, fontSize = 12.sp)
        }
    }
}

/** One tool call. Opens on tap; a failed call starts open. The user's choice survives scrolling. */
@Composable
fun ToolCallCard(call: ToolCall, env: RowEnv) {
    var override by rememberSaveable(call.key) { mutableStateOf<Boolean?>(null) }
    val expanded = override ?: (call.state == ToolState.Failed)
    val running = call.state == ToolState.Running
    val wash = when {
        running -> wb.blue.copy(alpha = 0.10f).compositeOver(wb.tool)
        call.state == ToolState.Failed -> wb.red.copy(alpha = 0.10f).compositeOver(wb.tool)
        else -> wb.tool
    }
    Column(
        Modifier.fillMaxWidth()
            .clip(CardShape)
            .background(wb.tool)
            .border(1.dp, wb.line, CardShape)
            .expandMotion()
    ) {
        Row(
            Modifier.fillMaxWidth()
                .heightIn(min = 48.dp)
                .background(wash)
                .clickable { override = !expanded }
                .padding(horizontal = 12.dp, vertical = 6.dp)
                .semantics(mergeDescendants = true) {
                    role = Role.Button
                    stateDescription = if (expanded) "Expanded" else "Collapsed"
                },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(kindIcon(call.kind), null, Modifier.size(16.dp), tint = kindToken(call.kind))
            KindBadge(call.kind, kindToken(call.kind))
            Text(
                call.primary,
                Modifier.weight(1f).semantics { contentDescription = call.primary },
                color = wb.text,
                fontFamily = Mono,
                fontSize = 13.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            StatusLabel(call)
            Chevron(expanded, openAngle = 90f)
        }
        // Output strip: present whenever output exists, open or not.
        if (call.output.isNotBlank())
            Row(
                Modifier.fillMaxWidth().background(wb.bg).heightIn(min = 28.dp).padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "output · ${call.outputLines} line${if (call.outputLines == 1) "" else "s"}",
                    color = wb.muted, fontSize = 11.sp, fontFamily = Mono,
                )
                if (!expanded)
                    Text(
                        "  " + call.output.lineSequence().lastOrNull { it.isNotBlank() }.orEmpty().trim(),
                        Modifier.weight(1f),
                        color = wb.subtle, fontSize = 11.sp, fontFamily = Mono,
                        maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
            }
        // Collapsed edit preview: first changed line and how many more.
        if (!expanded && call.diff.isNotEmpty() && call.kind == "edit") {
            val first = call.diff.first()
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    first, Modifier.weight(1f, fill = false),
                    color = if (first.startsWith("+")) wb.green else wb.red,
                    fontSize = 12.sp, fontFamily = Mono, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
                if (call.diff.size > 1) Text(" … ${call.diff.size - 1} more lines", color = wb.muted, fontSize = 11.sp, fontFamily = Mono)
            }
        }
        if (expanded) {
            Column(Modifier.fillMaxWidth().heightIn(max = 400.dp).verticalScroll(rememberScrollState())) {
                SelectionContainerCompat {
                    Column(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 8.dp)) {
                        when (call.kind) {
                            "shell" -> {
                                Text("$ " + toolCommand(call.rows.first().event).ifBlank { call.primary }, color = wb.blue, fontFamily = Mono, fontSize = 13.sp)
                                if (call.output.isNotBlank()) Text(call.output.take(24000), Modifier.padding(top = 6.dp), color = if (call.state == ToolState.Failed) wb.red else wb.text, fontFamily = Mono, fontSize = 13.sp, lineHeight = 19.sp)
                            }
                            "edit", "write" ->
                                if (call.diff.isNotEmpty())
                                    call.diff.take(400).forEach { line ->
                                        Text(
                                            line,
                                            color = if (line.startsWith("+")) wb.green else if (line.startsWith("-")) wb.red else wb.text,
                                            fontFamily = Mono, fontSize = 12.sp,
                                        )
                                    }
                                else RawBody(call)
                            else -> RawBody(call)
                        }
                    }
                }
                if (call.kind == "edit" || call.kind == "write")
                    if (call.output.isNotBlank()) Text(call.output.take(4000), Modifier.padding(horizontal = 12.dp, vertical = 6.dp), color = if (call.state == ToolState.Failed) wb.red else wb.muted, fontFamily = Mono, fontSize = 12.sp)
            }
        }
        ToolMediaStrip(env, call.rows)
    }
}

@Composable
private fun RawBody(call: ToolCall) {
    val text = call.output.ifBlank {
        if (call.state == ToolState.Running) "…"
        else call.rows.first().let { it.text.ifBlank { it.event.body.toString(2) } }
    }
    Text(text.take(24000), color = if (call.state == ToolState.Failed) wb.red else wb.text, fontFamily = Mono, fontSize = 12.sp, lineHeight = 18.sp)
}

/** Reasoning: a muted "Thinking" disclosure, its text on a tinted panel when open. */
@Composable
fun ThinkingRow(row: ChatRow) {
    var expanded by rememberSaveable(row.id) { mutableStateOf(false) }
    val lines = if (row.text.isEmpty()) 0 else row.text.count { it == '\n' } + 1
    val clock = remember(row.timestamp) {
        runCatching { java.time.Instant.parse(row.timestamp).atZone(java.time.ZoneId.systemDefault()).format(java.time.format.DateTimeFormatter.ofPattern("HH:mm")) }.getOrNull()
    }
    Column(Modifier.fillMaxWidth().expandMotion()) {
        Row(
            Modifier.heightIn(min = 48.dp)
                .clip(RoundedCornerShape(3.dp))
                .clickable { expanded = !expanded }
                .padding(end = 8.dp)
                .semantics(mergeDescendants = true) {
                    role = Role.Button
                    stateDescription = if (expanded) "Expanded" else "Collapsed"
                },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Chevron(expanded)
            Icon(Icons.Outlined.Psychology, null, Modifier.padding(start = 4.dp).size(14.dp), tint = wb.muted)
            Text("Thinking", Modifier.padding(start = 6.dp), color = wb.muted, fontSize = 12.sp)
            if (lines > 1) Text(" · $lines lines", color = wb.muted, fontSize = 12.sp)
            if (clock != null) Text(" · $clock", color = wb.muted, fontSize = 12.sp)
        }
        if (expanded && row.text.isNotEmpty())
            Box(Modifier.fillMaxWidth().padding(bottom = 8.dp).background(wb.tool, CardShape).padding(10.dp)) {
                SelectionContainerCompat { Text(row.text.take(24000), color = wb.muted, fontSize = 14.sp, lineHeight = 20.sp) }
            }
    }
}

/** Diffs, file changes and other native activity: a card with the kind and its raw detail. */
@Composable
fun OtherActivityCard(row: ChatRow, env: RowEnv) {
    var expanded by rememberSaveable(row.id) { mutableStateOf(false) }
    val title = row.event.body.str("tool").ifBlank { row.kind.replace('.', ' ') }
    Column(Modifier.fillMaxWidth().clip(CardShape).background(wb.tool).border(1.dp, wb.line, CardShape).expandMotion()) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable { expanded = !expanded }.padding(horizontal = 12.dp)
                .semantics(mergeDescendants = true) { role = Role.Button; stateDescription = if (expanded) "Expanded" else "Collapsed" },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            KindBadge(if (row.kind == "diff" || row.kind == "file.change") "edit" else "tool", if (row.kind == "diff" || row.kind == "file.change") wb.amber else wb.muted)
            Text(title, Modifier.weight(1f), color = wb.text, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Chevron(expanded)
        }
        if (expanded)
            Box(Modifier.fillMaxWidth().heightIn(max = 400.dp).verticalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 8.dp)) {
                SelectionContainerCompat {
                    Text(row.text.ifBlank { row.event.body.toString(2) }.take(24000), color = wb.text, fontFamily = Mono, fontSize = 12.sp)
                }
            }
        ToolMediaStrip(env, listOf(row))
    }
}

@Composable
fun ActivityItemRow(item: ActivityItem, env: RowEnv) {
    when (item) {
        is ActivityItem.Tool -> ToolCallCard(item.call, env)
        is ActivityItem.Reasoning -> ThinkingRow(item.row)
        is ActivityItem.Other -> OtherActivityCard(item.row, env)
    }
}

/** Activity rendered card by card, without a group header (the "Everything" detail level). */
@Composable
fun ActivityRun(group: RowGroup, env: RowEnv, active: Set<String>) {
    val items = remember(group, active) { activityItems(group.rows, active) }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        items.forEach { item -> key(item.key) { ActivityItemRow(item, env) } }
    }
}

/**
 * Adjacent activity under one "Agent activity · N" disclosure (the "Grouped" detail level). The
 * header summarises kinds and status; collapsed, running calls stay visible so live work is never
 * hidden; open, every call is a card.
 */
@Composable
fun ActivityGroup(group: RowGroup, env: RowEnv, active: Set<String> = emptySet()) {
    val events = group.rows
    var expanded by rememberSaveable(events.first().id) { mutableStateOf(false) }
    val items = remember(group, active) { activityItems(events, active) }
    val calls = items.filterIsInstance<ActivityItem.Tool>().map { it.call }
    val running = calls.count { it.state == ToolState.Running }
    val failed = calls.count { it.state == ToolState.Failed }
    val kinds = calls.groupingBy { it.kind }.eachCount().entries.sortedByDescending { it.value }.take(3)
    Column(Modifier.fillMaxWidth().expandMotion(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(
            Modifier.fillMaxWidth()
                .clip(RoundedCornerShape(4.dp))
                .semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" }
                .clickable(role = Role.Button) { expanded = !expanded }
                .heightIn(min = 48.dp)
                .padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Chevron(expanded)
            Text("Agent activity · ${events.size}", color = wb.muted, fontSize = 14.sp)
            // Badges give way first on narrow screens; the status always stays visible.
            Row(Modifier.weight(1f).clipToBounds(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                kinds.forEach { (kind, count) -> KindBadge(if (count > 1) "$kind ×$count" else kind, kindToken(kind)) }
            }
            when {
                running > 0 -> {
                    CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.5.dp, color = wb.blue)
                    Text("running", color = wb.blue, fontSize = 12.sp)
                }
                failed > 0 -> {
                    Icon(Icons.Outlined.Close, null, Modifier.size(14.dp), tint = wb.red)
                    Text("$failed failed", color = wb.red, fontSize = 12.sp)
                }
                calls.isNotEmpty() && calls.all { it.state == ToolState.Done } ->
                    Icon(Icons.Outlined.Check, "Completed", Modifier.size(14.dp), tint = wb.muted)
            }
        }
        if (expanded)
            Column(Modifier.padding(start = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                items.forEach { item -> key(item.key) { ActivityItemRow(item, env) } }
            }
        else {
            items.forEach { item ->
                if (item is ActivityItem.Tool && item.call.state == ToolState.Running) key(item.key) { ToolCallCard(item.call, env) }
            }
            ToolMediaStrip(env, events)
        }
    }
}

/** Compatibility entry point taking raw events (instrumentation tests, other hosts). */
@Composable
fun ActivityGroup(vm: RelayModel, events: List<ChatEvent>) {
    val rows = remember(events) { RowGroup(events.map(ChatRow::of)) }
    val env = remember(vm) { RowEnv(vm, vm.selected, vm.api.base, vm.session?.agent ?: "Agent") }
    ActivityGroup(rows, env)
}
