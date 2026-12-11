@file:OptIn(
    androidx.compose.material3.ExperimentalMaterial3Api::class,
    androidx.compose.foundation.ExperimentalFoundationApi::class,
)

package pro.skinnyc.relay

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.*
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil.compose.AsyncImage
import io.noties.markwon.Markwon
import io.noties.markwon.ext.strikethrough.StrikethroughPlugin
import io.noties.markwon.ext.tables.TablePlugin
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.conflate
import org.json.JSONArray
import org.json.JSONObject

@Composable
fun ActionIcon(icon: ImageVector, label: String, enabled: Boolean = true, onClick: () -> Unit) {
    val haptics = LocalHapticFeedback.current
    IconButton(onClick = { haptics.performHapticFeedback(androidx.compose.ui.hapticfeedback.HapticFeedbackType.LongPress); onClick() }, enabled = enabled, modifier = Modifier.size(48.dp)) {
        Icon(icon, label, modifier = Modifier.size(23.dp))
    }
}

@Composable
fun RelayApp(
    vm: RelayModel,
    shared: Intent?,
    nativeKeyboardVisible: Boolean,
    consumeShare: () -> Unit,
) {
    val density = LocalDensity.current
    val nativeHaptics = LocalHapticFeedback.current
    val feedback = remember(vm.haptics, nativeHaptics) {
        object : androidx.compose.ui.hapticfeedback.HapticFeedback {
            override fun performHapticFeedback(hapticFeedbackType: androidx.compose.ui.hapticfeedback.HapticFeedbackType) {
                if (vm.haptics) nativeHaptics.performHapticFeedback(hapticFeedbackType)
            }
        }
    }
    CompositionLocalProvider(LocalDensity provides Density(density.density, density.fontScale * vm.textScale), LocalHapticFeedback provides feedback) {
        DownloadController(vm) { RelayAppContent(vm, shared, nativeKeyboardVisible, consumeShare) }
    }
}

@Composable
private fun RelayAppContent(vm: RelayModel, shared: Intent?, nativeKeyboardVisible: Boolean, consumeShare: () -> Unit) {
    if (!vm.configured) {
        Page("Connect to Relay", {}) { ConnectionSettings(vm) {} }
        return
    }

    val drawer = rememberDrawerState(DrawerValue.Closed)
    val scope = rememberCoroutineScope()
    val conversationState = androidx.compose.runtime.saveable.rememberSaveableStateHolder()
    var screen by rememberSaveable { mutableStateOf("") }
    var quickShortcuts by remember { mutableStateOf(false) }
    var helperOpen by rememberSaveable { mutableStateOf(false) }
    var conversationAgent by rememberSaveable(vm.selected) { mutableStateOf("") }
    var conversationActivity by rememberSaveable(vm.selected) { mutableStateOf(false) }
    var palette by rememberSaveable { mutableStateOf(false) }
    var workbench by rememberSaveable { mutableStateOf(false) }
    var terminal by rememberSaveable { mutableStateOf(false) }
    var cleanup by rememberSaveable { mutableStateOf(false) }
    val wide = LocalConfiguration.current.screenWidthDp >= 840
    LaunchedEffect(vm.selected) { if (vm.selected.isNotBlank()) vm.updateOpenTabs(OpenTabs.open(vm.openTabs, vm.selected)) }
    LaunchedEffect(vm.sessions) {
        if (vm.sessions.isNotEmpty()) vm.updateOpenTabs(OpenTabs.prune(vm.openTabs, vm.sessions.map { it.id }.toSet()))
    }
    LaunchedEffect(vm.commandAction) {
        if (vm.commandAction == "help") quickShortcuts = true
        else if (vm.commandAction.isNotEmpty()) screen = commandScreen(vm.commandAction)
        vm.commandAction = ""
    }
    if (quickShortcuts) QuickShortcuts(vm) { quickShortcuts = false }

    LaunchedEffect(vm.notificationTarget, vm.sessions) {
        vm.notificationTarget?.let { (id, question) ->
            if (vm.sessions.any { it.id == id }) {
                vm.choose(id)
                screen = if (question) "questions" else ""
                vm.notificationTarget = null
            }
        }
    }
    var rowActions by remember { mutableStateOf<Session?>(null) }
    var confirmShare by remember(shared) { mutableStateOf(shared != null) }
    val context = LocalContext.current
    BackHandler(enabled = screen.isNotEmpty()) { screen = "" }
    BackHandler(enabled = screen.isEmpty()) {
        scope.launch {
            when {
                drawer.targetValue != DrawerValue.Closed -> drawer.close()
                conversationAgent.isNotEmpty() -> { conversationAgent = ""; conversationActivity = false }
                else -> drawer.open()
            }
        }
    }
    Box(Modifier.fillMaxSize()) {
    ModalNavigationDrawer(
        modifier = if(helperOpen) Modifier.clearAndSetSemantics { } else Modifier,
        drawerState = drawer,
        drawerContent = {
            ModalDrawerSheet(
                modifier = Modifier.widthIn(max = 340.dp).fillMaxHeight(),
                drawerShape = androidx.compose.ui.graphics.RectangleShape,
                drawerContainerColor = wb.panel,
            ) {
                // Web Workbench sidebar: PROJECTS header with +, filter field, filters, grouped sessions.
                Row(
                    Modifier.fillMaxWidth().padding(start = 14.dp, top = 6.dp, end = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        "PROJECTS",
                        Modifier.weight(1f).semantics { contentDescription = "Projects" },
                        style = MaterialTheme.typography.labelMedium.copy(letterSpacing = 0.6.sp),
                        fontWeight = FontWeight.Bold,
                        color = wb.text,
                    )
                    ActionIcon(Icons.Outlined.Add, "New session") {
                        screen = "new"
                        scope.launch { drawer.close() }
                    }
                    ActionIcon(Icons.Outlined.Close, "Close sessions") {
                        scope.launch { drawer.close() }
                    }
                }
                var query by rememberSaveable { mutableStateOf("") }
                var agent by rememberSaveable { mutableStateOf("All") }
                var showSaved by rememberSaveable { mutableStateOf(false) }
                var attentionOnly by rememberSaveable { mutableStateOf(false) }
                var collapsedProjects by rememberSaveable { mutableStateOf("") }
                val collapsed = collapsedProjects.split('\n').filter { it.isNotEmpty() }.toSet()
                androidx.compose.foundation.text.BasicTextField(
                    query,
                    { query = it },
                    singleLine = true,
                    textStyle = MaterialTheme.typography.bodyMedium.copy(color = wb.text),
                    cursorBrush = androidx.compose.ui.graphics.SolidColor(wb.blue),
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)
                        .semantics { contentDescription = "Filter projects or sessions" },
                    decorationBox = { field ->
                        Box(
                            Modifier.fillMaxWidth().heightIn(min = 36.dp)
                                .background(wb.field, WorkbenchShape)
                                .border(1.dp, wb.fieldLine, WorkbenchShape)
                                .padding(horizontal = 9.dp),
                            contentAlignment = Alignment.CenterStart,
                        ) {
                            if (query.isEmpty()) Text("Filter projects or sessions", style = MaterialTheme.typography.bodyMedium, color = wb.subtle)
                            field()
                        }
                    },
                )
                LazyRow(
                    contentPadding = PaddingValues(horizontal = 12.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(listOf("All") + vm.sessions.map { it.agent }.distinct().sorted()) { name
                        ->
                        FilterChip(
                            selected = agent == name,
                            onClick = { agent = name },
                            label = { Text(name) },
                        )
                    }
                    item {
                        FilterChip(
                            selected = vm.groupByDir,
                            onClick = { vm.updateGroupByDir(!vm.groupByDir) },
                            label = { Text("Group by folder") },
                        )
                    }
                }
                val rows =
                    vm.sessions
                        .filter { s ->
                            (agent == "All" || s.agent == agent) &&
                                (!attentionOnly || s.pending > 0 || s.status == "blocked") &&
                                (showSaved ||
                                    (!s.data.optBoolean("archived") &&
                                        s.status != "ended" &&
                                        s.data.str("presence") != "saved")) &&
                                (s.title + s.cwd + s.subtitle + s.data.str("hostId")).contains(
                                    query,
                                    true,
                                )
                        }
                        .let { matching -> sortedSessions(matching.filter { child -> matching.none { it.id == child.data.str("parentSessionId") } }, vm.lastOpenedAt) }
                LazyColumn(Modifier.weight(1f)) {
                    if (rows.isEmpty())
                        item {
                            Text(
                                "No matching sessions",
                                Modifier.padding(24.dp),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    (if (vm.groupByDir) projectGroups(rows, vm.lastOpenedAt) else listOf(ProjectGroup("", "", "", "", rows))).forEach { group ->
                    val isCollapsed = vm.groupByDir && group.key.replace('\n', ' ') in collapsed
                    val members = if (isCollapsed) emptyList() else group.sessions
                    if (vm.groupByDir)
                        stickyHeader(key = "dir:${group.key}") {
                            ProjectHeader(group, isCollapsed, onToggle = {
                                val k = group.key.replace('\n', ' ')
                                collapsedProjects = (if (isCollapsed) collapsed - k else collapsed + k).joinToString("\n")
                            })
                        }
                    items(members, key = { it.id }) { s ->
                        val active = s.id == vm.selected
                        val accentRule = wb.blue
                        Row(
                            Modifier.fillMaxWidth()
                                .background(if (active) wb.active else Color.Transparent)
                                .drawBehind { if (active) drawRect(accentRule, size = androidx.compose.ui.geometry.Size(2.dp.toPx(), size.height)) }
                                .combinedClickable(
                                    onClick = {
                                        vm.choose(s.id)
                                        screen = ""
                                        scope.launch { drawer.close() }
                                    },
                                    onLongClick = { rowActions = s },
                                )
                                .padding(start = if (vm.groupByDir) 30.dp else 14.dp, end = 14.dp, top = 8.dp, bottom = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            StatusDot(dotTone(s))
                            Column(Modifier.weight(1f).padding(start = 9.dp)) {
                                Text(
                                    s.title,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = if (active) wb.activeText else wb.text,
                                )
                                Text(
                                    listOf(s.data.str("hostId"), s.profile.ifBlank { s.agent }, status(s.status), if (s.queued > 0) "${s.queued} queued" else "")
                                        .filter { it.isNotBlank() }
                                        .joinToString(" · "),
                                    style = MaterialTheme.typography.labelSmall.copy(letterSpacing = 0.sp),
                                    color = wb.muted,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            if (s.pending > 0) Badge(containerColor = wb.accent, contentColor = Color.White) { Text("${s.pending}") }
                        }
                    }
                    }
                }
                // Web sidebar footer: one row per workspace action, with counts.
                HorizontalDivider(color = wb.line)
                @Composable
                fun FooterRow(icon: ImageVector, label: String, count: String = "", onClick: () -> Unit) =
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 40.dp).clickable(onClick = onClick).padding(horizontal = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(icon, null, Modifier.size(17.dp), tint = wb.muted)
                        Text(label, Modifier.weight(1f).padding(start = 10.dp), style = MaterialTheme.typography.bodyMedium, color = wb.text)
                        if (count.isNotEmpty()) Text(count, style = MaterialTheme.typography.labelSmall, color = wb.muted)
                    }
                FooterRow(
                    Icons.Outlined.NotificationsNone,
                    if (attentionOnly) "Show all sessions" else "Needs attention",
                    "${vm.sessions.count { it.pending > 0 || it.status == "blocked" }}",
                ) { attentionOnly = !attentionOnly }
                FooterRow(Icons.Outlined.Inventory2, "Workspace cleanup") { cleanup = true; scope.launch { drawer.close() } }
                FooterRow(Icons.Outlined.History, if (showSaved) "Hide saved sessions" else "Show saved sessions") { showSaved = !showSaved }
                FooterRow(Icons.Outlined.SupportAgent, "Relay helper") { helperOpen = true; scope.launch { drawer.close() } }
                FooterRow(Icons.Outlined.Settings, "Settings") { screen = "settings"; scope.launch { drawer.close() } }
            }
        },
    ) {
        Surface(Modifier.fillMaxSize().pointerInput(Unit) {
            val edge = 40.dp.toPx()
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                if (down.position.x < size.width - edge) return@awaitEachGesture
                val origin = down.position
                while (true) {
                    val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: break
                    if (!change.pressed) break
                    val delta = change.position - origin
                    if (kotlin.math.abs(delta.y) > edge && kotlin.math.abs(delta.y) > kotlin.math.abs(delta.x)) break
                    if (delta.x < -55.dp.toPx() && kotlin.math.abs(delta.x) > kotlin.math.abs(delta.y) * 1.5f) {
                        change.consume(); helperOpen = true; break
                    }
                }
            }
        }) {
            when (screen) {
                "settings" -> SettingsScreen(vm) { screen = "" }
                "new" -> LaunchScreen(vm, showSessions = { screen = ""; scope.launch { drawer.open() } }) { screen = "" }
                "details" -> DetailsScreen(vm, openTasks = { screen = "tasks" }, openSubagents = { screen = "subagents" }, openQuestions = { screen = "questions" }) { screen = "" }
                "questions" -> QuestionsScreen(vm) { screen = "" }
                "subagents" -> SubagentsScreen(vm) { screen = "" }
                "tasks" -> AgentTasksScreen(vm, openQueue = { screen = "queue" }, openSubagents = { screen = "subagents" }) { screen = "" }
                "queue" -> QueueScreen(vm) { screen = "" }
                else ->
                    Row(Modifier.fillMaxSize()) {
                    Column(
                        Modifier.weight(1f).fillMaxHeight()
                            .statusBarsPadding()
                            .navigationBarsPadding()
                            .imePadding()
                    ) {
                        val keyboard =
                            nativeKeyboardVisible ||
                                WindowInsets.ime.getBottom(LocalDensity.current) > 0
                        if (!keyboard) {
                            // Web Workbench top bar: sidebar toggle, product name, palette field, terminal, Workbench.
                            Row(
                                Modifier.fillMaxWidth().background(wb.top).height(44.dp).padding(horizontal = 2.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                ActionIcon(Icons.Outlined.Menu, "Open sessions") {
                                    scope.launch { drawer.open() }
                                }
                                Text("Relay", style = MaterialTheme.typography.titleSmall, color = wb.text)
                                Spacer(Modifier.width(10.dp))
                                Row(
                                    Modifier.weight(1f).height(30.dp)
                                        .clip(WorkbenchShape)
                                        .background(wb.field)
                                        .border(1.dp, wb.fieldLine, WorkbenchShape)
                                        .clickable(onClickLabel = "Command palette") { palette = true }
                                        .semantics { contentDescription = "Command palette" }
                                        .padding(horizontal = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Icon(Icons.Outlined.Search, null, Modifier.size(16.dp), tint = wb.muted)
                                    Text(
                                        "Find a session or action",
                                        Modifier.padding(start = 6.dp),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = wb.subtle,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                ActionIcon(Icons.Outlined.Terminal, "Terminal", enabled = vm.session != null) { terminal = !terminal }
                                OutlinedButton(
                                    onClick = { workbench = !workbench },
                                    enabled = vm.session != null,
                                    modifier = Modifier.padding(end = 6.dp).height(30.dp),
                                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                                ) {
                                    Icon(Icons.Outlined.Dashboard, null, Modifier.size(16.dp))
                                    Text("Workbench", Modifier.padding(start = 5.dp), style = MaterialTheme.typography.bodySmall)
                                }
                            }
                            HorizontalDivider(color = wb.line)
                        }
                        if (!keyboard && vm.openTabs.isNotEmpty())
                            OpenSessionTabs(
                                vm.sessions,
                                vm.openTabs,
                                vm.selected,
                                onSelect = { id -> vm.choose(id); conversationAgent = "" },
                                onClose = { id ->
                                    val (ids, next) = OpenTabs.close(vm.openTabs, id, vm.selected)
                                    vm.updateOpenTabs(ids)
                                    when {
                                        next == null -> scope.launch { drawer.open() }
                                        next != vm.selected -> { vm.choose(next); conversationAgent = "" }
                                    }
                                },
                            )
                        if (!keyboard) vm.session?.let { current ->
                            Row(
                                Modifier.fillMaxWidth()
                                    .clickable(onClickLabel = "Session details") { screen = "details" }
                                    .padding(start = 14.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(current.title, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    Text(
                                        listOf(projectName(current), current.data.str("hostId"), current.subtitle).filter { it.isNotBlank() }.joinToString(" / "),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = wb.muted,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                Text(status(current.status), style = MaterialTheme.typography.bodySmall, color = wb.muted, modifier = Modifier.padding(horizontal = 6.dp))
                                ActionIcon(Icons.Outlined.MoreHoriz, "Session details") { screen = "details" }
                            }
                        }
                        if (!vm.connected)
                            Row(
                                Modifier.fillMaxWidth()
                                    .background(MaterialTheme.colorScheme.surfaceVariant)
                                    .padding(horizontal = 16.dp, vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    "Connecting · check Tailscale",
                                    Modifier.weight(1f),
                                    style = MaterialTheme.typography.labelMedium,
                                )
                                TextButton(onClick = vm::reload) { Text("Retry") }
                            }
                        if (vm.session != null) AgentConversationNavigation(vm, conversationAgent, conversationActivity, { conversationAgent = it; conversationActivity = false }, { conversationActivity = it }, showBar = !keyboard)
                        if (vm.session == null)
                            Box(
                                Modifier.weight(1f).fillMaxWidth(),
                                contentAlignment = Alignment.Center,
                            ) {
                                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                    if (vm.loading) CircularProgressIndicator()
                                    else {
                                        Text(
                                            "Your agents, wherever you are",
                                            style = MaterialTheme.typography.titleLarge,
                                        )
                                        TextButton(onClick = { scope.launch { drawer.open() } }) {
                                            Text("Choose a session")
                                        }
                                    }
                                }
                            }
                        else if (conversationAgent.isNotEmpty()) conversationState.SaveableStateProvider("${vm.selected}:agent:$conversationAgent:$conversationActivity") { AgentConversation(vm, conversationAgent, conversationActivity, Modifier.weight(1f)) }
                        else conversationState.SaveableStateProvider("${vm.selected}:parent:$conversationActivity") { Chat(vm, Modifier.weight(1f), conversationActivity) }
                        if (vm.error.isNotBlank())
                            ErrorNotice(vm.error, onDismiss = { vm.error = "" })
                        if (terminal && vm.session != null) TerminalPanel(vm, onHide = { terminal = false })
                        if (vm.session != null && conversationAgent.isEmpty()) {
                            AnswerTray(vm) { screen = "questions" }
                            Composer(vm)
                        }
                        if (!keyboard)
                            WorkspaceStatusBar(
                                vm.connected,
                                vm.session?.data?.str("hostId")?.ifBlank { null } ?: vm.gatewayName,
                                vm.sessions.count { it.status == "working" },
                            )
                    }
                    if (workbench && wide && vm.session != null) {
                        VerticalDivider()
                        WorkbenchPanel(vm, onClose = { workbench = false }, Modifier.width(400.dp).fillMaxHeight().statusBarsPadding().navigationBarsPadding())
                    }
                    }
            }
        }
    }
    if (workbench && !wide && vm.session != null) WorkbenchSheet(vm) { workbench = false }
    if (palette)
        CommandPalette(
            vm.sessions,
            listOf(
                PaletteAction("New session") { screen = "new" },
                PaletteAction("Open workbench", enabled = vm.session != null) { workbench = true },
                PaletteAction("Open terminal", enabled = vm.session != null) { terminal = true },
                PaletteAction("Agent tasks", enabled = vm.session != null) { screen = "tasks" },
                PaletteAction("Relay helper") { helperOpen = true },
                PaletteAction("Clean up workspace") { cleanup = true },
                PaletteAction("Settings") { screen = "settings" },
            ),
            onChooseSession = { id -> vm.choose(id); screen = ""; conversationAgent = "" },
            onDismiss = { palette = false },
        )
    if (cleanup) WorkspaceCleanupDialog(vm) { cleanup = false }
    if (helperOpen) HelperDrawer(vm, openSession = { id -> vm.choose(id); helperOpen = false; screen = "questions" }) { helperOpen = false }
    }
    if (vm.preparingDownload) AlertDialog(onDismissRequest = vm::cancelDownloadPreparation, title = { Text("Preparing download") }, text = { LinearProgressIndicator(Modifier.fillMaxWidth()) }, confirmButton = {}, dismissButton = { TextButton(onClick = vm::cancelDownloadPreparation) { Text("Cancel") } })
    rowActions?.let { s -> SessionActions(vm, vm.sessions.find { it.id == s.id } ?: s) { rowActions = null } }
    if (confirmShare && shared != null)
        AlertDialog(
            onDismissRequest = {
                confirmShare = false
                consumeShare()
            },
            title = { Text("Add to this conversation?") },
            text = {
                Text(
                    "Shared content will be added to ${vm.session?.title ?: "the selected session"} as a draft. Nothing is sent automatically."
                )
            },
            confirmButton = {
                TextButton(
                    enabled = vm.session != null,
                    onClick = {
                        shared.getStringExtra(Intent.EXTRA_TEXT)?.let {
                            vm.edit((vm.draft + "\n" + it).trim())
                        }
                        @Suppress("DEPRECATION")
                        val single = shared.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
                        @Suppress("DEPRECATION")
                        val multiple =
                            shared.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
                                ?: arrayListOf()
                        (listOfNotNull(single) + multiple).distinct().take(10).forEach {
                            vm.addUri(it, shared)
                        }
                        confirmShare = false
                        consumeShare()
                    },
                ) {
                    Text("Add to draft")
                }
            },
            dismissButton = {
                TextButton(
                    onClick = {
                        confirmShare = false
                        consumeShare()
                    }
                ) {
                    Text("Cancel")
                }
            },
        )
}

fun status(value: String) =
    when (value) {
        "working" -> "Working"
        "blocked" -> "Needs your answer"
        "idle" -> "Ready"
        "done" -> "Finished"
        "offline" -> "Disconnected"
        "ended" -> "Ended"
        else -> "Checking status"
    }

@Composable
fun ErrorNotice(text: String, onDismiss: () -> Unit) {
    Row(
        Modifier.fillMaxWidth()
            .background(MaterialTheme.colorScheme.errorContainer)
            .padding(start = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text,
            Modifier.weight(1f),
            color = MaterialTheme.colorScheme.onErrorContainer,
            style = MaterialTheme.typography.bodySmall,
        )
        ActionIcon(Icons.Outlined.Close, "Dismiss error", onClick = onDismiss)
    }
}

@Composable
fun Chat(vm: RelayModel, modifier: Modifier, activityOnly: Boolean = false) {
    val chat by vm.chat.collectAsStateWithLifecycle()
    val current = chat.takeIf { it.sessionId == vm.selected } ?: ChatSnapshot.EMPTY
    GalleryImagesHost(vm, current.gallery) {
    val rows = remember(current.rows, activityOnly) { if (activityOnly) current.rows.filter { it.grouped } else current.rows }
    val groups = remember(rows, vm.activityDetail, activityOnly) {
        (if (activityOnly) groupRows(rows) else when (vm.activityDetail) {
            "responses" -> rows.filterNot { it.grouped }.map { listOf(it) }
            "everything" -> rows.map { listOf(it) }
            else -> groupRows(rows)
        }).map(::RowGroup)
    }
    val agent = vm.session?.agent ?: "Agent"
    val env = remember(vm, vm.selected, vm.api.base, agent) { RowEnv(vm, vm.selected, vm.api.base, agent) }
    val groupedActivity = vm.activityDetail == "grouped"
    // New rows fade and rise in; rows present when the conversation opened do not.
    val seen = remember(vm.selected) { SeenRows() }
    val now = System.currentTimeMillis()
    val freshKeys = groups.asReversed().asSequence().take(8).filter { seen.fresh(it.first, now) }.map { it.first.id }.toSet()
    SideEffect { seen.record(rows, now) }
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    var follow by rememberSaveable(vm.selected) { mutableStateOf(true) }
    // Only a user's scroll can change follow intent. Programmatic scrolling and
    // incoming layout changes must never turn it back on while reading history.
    val readerScroll =
        remember(vm.selected, list) {
            object : NestedScrollConnection {
                override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                    if (source == NestedScrollSource.Drag && available.y != 0f) follow = false
                    return Offset.Zero
                }
            }
        }
    // Follow-bottom (Pimote's TimelineList approach): any growth of the content (new rows, a
    // streaming row getting longer, cards appearing or expanding) re-pins the bottom in the next
    // frame, with no debounce. Only the reader detaches; returning near the bottom re-attaches.
    val threshold = with(LocalDensity.current) { 64.dp.toPx() }
    val nearBottom by remember(list) {
        derivedStateOf {
            val info = list.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull() ?: return@derivedStateOf true
            last.index == info.totalItemsCount - 1 && last.offset + last.size <= info.viewportEndOffset + threshold
        }
    }
    val latestRows by rememberUpdatedState(rows)
    val growth by remember(list) {
        derivedStateOf {
            val info = list.layoutInfo
            val tail = info.visibleItemsInfo.lastOrNull()
            listOf(latestRows.size, latestRows.lastOrNull()?.text?.length ?: 0, info.totalItemsCount, tail?.index ?: -1, tail?.size ?: 0)
        }
    }
    LaunchedEffect(list) {
        snapshotFlow { growth to follow }.collect { (_, following) ->
            val count = list.layoutInfo.totalItemsCount
            if (following && count > 0 && !list.isScrollInProgress) {
                list.scrollToItem(count - 1)
                list.scrollBy(1_000_000f) // clamped to the end of the last item
            }
        }
    }
    LaunchedEffect(list) {
        // A scroll or fling that settles near the bottom resumes following; a plain tap (for
        // example to select text) keeps it paused.
        snapshotFlow { list.isScrollInProgress }.collect { scrolling -> if (!scrolling && nearBottom) follow = true }
    }
    Box(modifier.fillMaxWidth()) {
        LazyColumn(
            state = list,
            modifier = Modifier.fillMaxSize().nestedScroll(readerScroll)
                .pointerInput(vm.selected) {
                    awaitEachGesture {
                        // Pause before touch slop/drag recognition, including selectable text.
                        awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                        follow = false
                    }
                }.testTag("conversation"),
            contentPadding = PaddingValues(horizontal = 20.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(if (vm.compactSpacing) 8.dp else 20.dp),
        ) {
            if (vm.hasOlder)
                item("older") { TextButton(onClick = vm::older) { Text("Load earlier messages") } }
            items(
                groups,
                key = { it.first.id },
                contentType = { group ->
                    val row = group.first
                    when {
                        groupedActivity && row.grouped -> "activity-group"
                        row.notice != null -> "notice"
                        row.activity -> "activity"
                        row.user -> "user"
                        else -> "assistant"
                    }
                },
            ) { group ->
                EnterOnce(group.first.id in freshKeys) {
                    if (groupedActivity && group.first.grouped) ActivityGroup(group, env)
                    else Message(group.first, env)
                }
            }
            items(
                vm.interactions.filter {
                    it.str("status") in listOf("pending", "responding", "uncertain")
                },
                key = { "question:${it.str("id")}" },
                contentType = { "question" },
            ) {
                QuestionCard(vm, it)
            }
            vm.outgoing?.let { pending ->
                item("delivery") {
                    // The sent message shows at once, before the gateway answers.
                    EnterOnce(pending.str("state") == "sending") {
                    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) {
                        Surface(
                            color = MaterialTheme.colorScheme.surfaceVariant,
                            shape = WorkbenchShape,
                            modifier = Modifier.widthIn(max = 620.dp).fillMaxWidth(0.9f),
                        ) {
                            Text(
                                pending.str("prompt"),
                                Modifier.padding(16.dp),
                                style = MaterialTheme.typography.bodyLarge,
                            )
                        }
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Icon(
                            Icons.Outlined.Check,
                            null,
                            Modifier.size(16.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text(
                            when (pending.str("state")) {
                                "sending" -> "Sending…"
                                "uncertain" -> "Delivery not confirmed"
                                else -> "Delivered · waiting for agent response"
                            },
                            Modifier.weight(1f).padding(start = 8.dp),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        if (pending.str("state") == "uncertain")
                            TextButton(enabled = !vm.sending, onClick = vm::retrySend) {
                                Text("Retry safely")
                            }
                        }
                        if (pending.str("state") == "uncertain") {
                            var dismiss by remember(pending.str("idempotencyKey")) { mutableStateOf(false) }
                            TextButton(enabled = !vm.sending, onClick = { dismiss = true }) { Text("Keep draft / clear notice") }
                            if (dismiss) AlertDialog(
                                onDismissRequest = { dismiss = false },
                                title = { Text("Clear delivery notice?") },
                                text = { Text("The agent may have received this message. Your draft stays editable; check the conversation before sending the same instruction again. This does not resend anything.") },
                                confirmButton = { TextButton(onClick = { vm.dismissUncertain(pending.str("idempotencyKey")); dismiss = false }) { Text("Keep draft") } },
                                dismissButton = { TextButton(onClick = { dismiss = false }) { Text("Cancel") } },
                            )
                        }
                    }
                    }
                }
            }
            if (vm.session?.busy == true)
                item("working") {
                    ActiveToolActivity(vm, current.activeTools)

                }
            if (rows.isEmpty())
                item("empty") {
                    Column(
                        Modifier.fillMaxWidth().padding(top = 70.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(
                            "${vm.session?.agent ?: "Agent"}, at your fingertips",
                            style = MaterialTheme.typography.titleLarge,
                        )
                        Text(
                            vm.session?.cwd ?: "",
                            Modifier.padding(top = 12.dp),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            style = MaterialTheme.typography.bodySmall,
                        )
                        vm.session
                            ?.data
                            ?.str("diagnostic")
                            ?.takeIf { it.isNotBlank() }
                            ?.let {
                                Text(
                                    it,
                                    Modifier.padding(top = 12.dp),
                                    style = MaterialTheme.typography.bodySmall,
                                )
                            }
                    }
                }
        }
        androidx.compose.animation.AnimatedVisibility(
            list.canScrollForward,
            Modifier.align(Alignment.BottomEnd),
            enter = androidx.compose.animation.fadeIn() + androidx.compose.animation.scaleIn(initialScale = 0.8f),
            exit = androidx.compose.animation.fadeOut() + androidx.compose.animation.scaleOut(targetScale = 0.8f),
        ) {
            SmallFloatingActionButton(
                onClick = {
                    follow = true
                    scope.launch {
                        list.animateScrollToItem(
                            (list.layoutInfo.totalItemsCount - 1).coerceAtLeast(0)
                        )
                    }
                },
                modifier = Modifier.padding(12.dp),
                containerColor = MaterialTheme.colorScheme.surfaceVariant,
            ) {
                Icon(Icons.Outlined.ArrowDownward, "Latest messages")
            }
        }
    }
    }
}

@Composable
fun Message(row: ChatRow, env: RowEnv) {
    val vm = env.host
    val event = row.event
    val user = row.user
    val notice = row.notice
    if (notice != null) {
        var expanded by remember(row.id) { mutableStateOf(false) }
        Column(Modifier.expandMotion()) {
            TextButton(onClick = { expanded = !expanded }) {
                Icon(if (expanded) Icons.Outlined.ExpandMore else Icons.Outlined.ChevronRight, null)
                Text(notice.title)
            }
            Text(notice.summary, style = MaterialTheme.typography.bodyMedium)
            MessageTime(row.timestamp, "Received")
            if (expanded)
                notice.details.forEach { (label, value) ->
                    Text(
                        label,
                        style = MaterialTheme.typography.labelMedium,
                        modifier = Modifier.padding(top = 8.dp),
                    )
                    SelectionContainerCompat {
                        Text(value, style = MaterialTheme.typography.bodySmall)
                    }
                }
        }
        return
    }
    if (row.activity) {
        var expanded by remember(row.id) { mutableStateOf(false) }
        Column(Modifier.expandMotion()) {
            Row(
                Modifier.fillMaxWidth()
                    .clip(RoundedCornerShape(4.dp))
                    .clickable { expanded = !expanded }
                    .heightIn(min = 48.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    if (expanded) Icons.Outlined.ExpandMore else Icons.Outlined.ChevronRight,
                    null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    event.body.str("tool").ifBlank { row.kind.replace('.', ' ') },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (expanded)
                SelectionContainerCompat {
                    Text(
                        row.text.ifBlank { event.body.toString(2) }.take(24000),
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            ToolMediaStrip(env, remember(row) { listOf(row) })
        }
        return
    }
    val native = row.native
    val saveFile = LocalFileSaver.current
    val text = row.display
    Column(
        Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.Start,
    ) {
        Column(
            Modifier.widthIn(max = 820.dp)
                .then(
                    if (user) {
                        val rule = wb.userRule
                        Modifier.fillMaxWidth()
                            .background(wb.user)
                            .drawBehind { drawRect(rule, size = androidx.compose.ui.geometry.Size(2.dp.toPx(), size.height)) }
                            .padding(start = 16.dp, end = 14.dp, top = 10.dp, bottom = 10.dp)
                    } else Modifier
                )
        ) {
            if (row.kind == "artifact.created" && event.body.str("openui").isNotBlank()) RichArtifact(vm, event.body.str("openui"), row.id)
            row.parts.forEachIndexed { partIndex, part ->
                if (part.kind == "openui") RichArtifact(vm, part.text, "${row.id}:$partIndex", row.streaming)
                else {
            if (part.text.isNotBlank()) MarkdownText(part.text, env.baseUrl, streaming = row.streaming) { link ->
                val index = native.indexOfFirst { it.str("path") == link || android.net.Uri.encode(it.str("path"), "/") == link }
                if (index < 0) false else {
                    saveFile("/api/sessions/${env.sessionId}/media/${row.id}/$index", native[index].str("path").substringAfterLast('/'))
                    true
                }
            }
                }
            }
            native.forEachIndexed { index, item ->
                MediaCard(
                    vm,
                    "/api/sessions/${env.sessionId}/media/${row.id}/$index",
                    item.str("path").substringAfterLast('/'),
                    item.str("description"),
                    imageFile.containsMatchIn(item.str("path")),
                    galleryKey = "native:${row.id}:$index",
                )
            }
            val attached = remember(row) { rowAttachments(row) }
            attached.forEach { (id, obj) ->
                    MediaCard(
                        vm,
                        "/api/sessions/${env.sessionId}/attachments/$id",
                        obj?.str("name") ?: "Attachment",
                        "",
                        obj?.str("mime")?.startsWith("image/") == true,
                        galleryKey = "attachment:$id",
                    )
            }
        }
        val context = LocalContext.current
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                if (!user)
                    Text(
                        env.agent,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                MessageTime(row.timestamp, if (user) "Delivered" else "Received")
                if (user && row.agentResponded) Text("Agent responded", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            ActionIcon(Icons.Outlined.ContentCopy, "Copy message") {
                (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager)
                    .setPrimaryClip(ClipData.newPlainText("Message", text))
            }
        }
    }
}

@Composable
fun ActivityGroup(group: RowGroup, env: RowEnv) {
    val events = group.rows
    var expanded by rememberSaveable(events.first().id) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().expandMotion()) {
        Row(
            Modifier.fillMaxWidth()
                .clip(RoundedCornerShape(4.dp))
                .semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" }
                .clickable(role = androidx.compose.ui.semantics.Role.Button) { expanded = !expanded }
                .heightIn(min = 48.dp)
                .padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                if (expanded) Icons.Outlined.ExpandMore else Icons.Outlined.ChevronRight,
                null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                "Agent activity · ${events.size}",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (expanded) Column(Modifier.padding(start = 12.dp)) {
            events.forEach { event -> key(event.id) { Message(event, env) } }
        } else ToolMediaStrip(env, events)
    }
}

/** Images and videos an agent opened, as tappable tiles under its activity. */
@Composable
fun ToolMediaStrip(env: RowEnv, events: List<ChatRow>) {
    val items = remember(events) {
        events.filter { it.kind == "tool.invocation" }
            .mapNotNull { e -> conversationFiles(e.kind, e.event.body).firstOrNull()?.let { e to it.str("path") } }
            .takeLast(12)
    }
    if (items.isEmpty()) return
    val gallery = LocalGallery.current
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        items.forEach { (event, path) ->
            val name = path.substringAfterLast('/')
            Box(
                Modifier.size(112.dp)
                    .clip(RoundedCornerShape(4.dp))
                    .background(MaterialTheme.colorScheme.surfaceVariant)
                    .clickable(onClickLabel = "Open $name") {
                        val key = "native:${event.id}:0"
                        gallery?.invoke(key, GalleryImage(key, "/api/sessions/${env.sessionId}/media/${event.id}/0", name, name))
                    },
                contentAlignment = Alignment.Center,
            ) {
                if (mediaType(path) == "image")
                    AsyncImage(
                        model = env.baseUrl + "/api/sessions/${env.sessionId}/media/${event.id}/0",
                        contentDescription = name,
                        contentScale = androidx.compose.ui.layout.ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                else Icon(Icons.Outlined.PlayArrow, "Play $name", Modifier.size(40.dp))
            }
        }
    }
}

private val imageFile = Regex("\\.(png|jpe?g|webp|gif|avif)$", RegexOption.IGNORE_CASE)
private val attachmentId = Regex("[a-fA-F0-9-]{36}")

private fun rowAttachments(row: ChatRow): List<Pair<String, JSONObject?>> {
    val attached = row.event.body.optJSONArray("attachments") ?: return emptyList()
    return (0 until attached.length()).mapNotNull { i ->
        val value = attached.opt(i)
        val obj = value as? JSONObject
        val id = obj?.str("id") ?: value.toString()
        if (id.matches(attachmentId)) id to obj else null
    }
}

/**
 * What a conversation row needs from its surroundings, as plain data. [host] is only handed to
 * media leaf widgets (playback, artifact actions, viewer); rows never read model state from it.
 */
@Immutable
class RowEnv(val host: RelayModel, val sessionId: String, val baseUrl: String, val agent: String)

/** Adjacent activity rows; equal when they hold the same row instances, so unchanged groups skip. */
@Immutable
data class RowGroup(val rows: List<ChatRow>) {
    val first get() = rows.first()
}

@Composable
fun MessageTime(timestamp: String, direction: String) {
    val formatted = remember(timestamp) { messageTimestamp(timestamp) }
    formatted?.let { time ->
        Text(
            "$direction · $time",
            modifier = Modifier.padding(vertical = 4.dp),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
fun SelectionContainerCompat(content: @Composable () -> Unit) {
    androidx.compose.foundation.text.selection.SelectionContainer(content = content)
}

/** One Markwon for the whole app; links dispatch through the view that was tapped. */
object RelayMarkdown {
    @Volatile private var instance: Markwon? = null

    fun get(context: Context): Markwon =
        instance ?: synchronized(this) {
            instance ?: build(context.applicationContext).also { instance = it }
        }

    private fun build(context: Context): Markwon =
        Markwon.builder(context)
            .usePlugin(
                object : io.noties.markwon.AbstractMarkwonPlugin() {
                    override fun configureConfiguration(
                        builder: io.noties.markwon.MarkwonConfiguration.Builder
                    ) {
                        builder.linkResolver { view, link ->
                            val markdown = view as? SelectableMarkdownView
                            if (markdown == null) openChatLink(view.context, RelayApi.DEFAULT_ENDPOINT, link)
                            else if (!markdown.nativeLink(link)) openChatLink(view.context, markdown.linkBase, link)
                        }
                    }
                }
            )
            .usePlugin(TablePlugin.create(context))
            .usePlugin(StrikethroughPlugin.create())
            .build()
}

/**
 * Markdown in a native TextView. A [streaming] reply is split into top-level blocks: closed blocks
 * are set once and never re-parsed, and only the trailing open block re-renders, off the main
 * thread and at most every 50 ms.
 */
@Composable
fun MarkdownText(
    text: String,
    baseUrl: String = RelayApi.DEFAULT_ENDPOINT,
    streaming: Boolean = false,
    onNativeLink: (String) -> Boolean = { false },
) {
    if (!streaming) {
        MarkdownBlock(text, baseUrl, onNativeLink)
        return
    }
    val blocks = remember(text) { splitMarkdownBlocks(text) }
    val tail = blocks.lastOrNull().orEmpty()
    val context = LocalContext.current
    val latestTail by rememberUpdatedState(tail)
    var rendered by remember { mutableStateOf<Pair<String, android.text.Spanned>?>(null) }
    LaunchedEffect(context) {
        val markwon = RelayMarkdown.get(context)
        snapshotFlow { latestTail }
            .conflate()
            .collect { value ->
                if (value.isNotEmpty() && value != rendered?.first)
                    rendered = value to withContext(Dispatchers.Default) { markwon.toMarkdown(value) }
                delay(50)
            }
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        blocks.forEachIndexed { index, block ->
            key(index) {
                if (index < blocks.lastIndex) MarkdownBlock(block, baseUrl, onNativeLink)
                else {
                    // The last parsed tail is shown while it is still a prefix of the live tail;
                    // a block that just opened renders directly once.
                    val ready = rendered?.takeIf { block.startsWith(it.first) }
                    MarkdownBlock(ready?.first ?: block, baseUrl, onNativeLink, ready?.second)
                }
            }
        }
    }
}

@Composable
private fun MarkdownBlock(
    text: String,
    baseUrl: String,
    onNativeLink: (String) -> Boolean,
    parsed: android.text.Spanned? = null,
) {
    val context = LocalContext.current
    val nativeLink by rememberUpdatedState(onNativeLink)
    val renderer = remember(context) { RelayMarkdown.get(context) }
    val color = MaterialTheme.colorScheme.onSurface.toArgb()
    val scaledTextPx = with(LocalDensity.current) { 17.sp.toPx() }
    AndroidView(
        factory = {
            SelectableMarkdownView(it).apply {
                textSize = 17f
                setTextIsSelectable(true)
                setLineSpacing(4 * resources.displayMetrics.density, 1.12f)
            }
        },
        modifier = Modifier.fillMaxWidth(),
        update = { view ->
            view.linkBase = baseUrl
            view.nativeLink = { link -> nativeLink(link) }
            if (view.currentTextColor != color) view.setTextColor(color)
            if (view.textSize != scaledTextPx) view.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, scaledTextPx)
            if (view.tag != text) {
                if (parsed != null) renderer.setParsedMarkdown(view, parsed) else renderer.setMarkdown(view, text)
                view.tag = text
            }
        },
    )
}

@Composable
fun Composer(vm: RelayModel) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current
    val recorder = remember { NativeRecorder(context.applicationContext) }
    val live = remember { LiveDictation(context.applicationContext) }
    // Live text lands after whatever was already in the box; Cancel puts that back.
    var liveBase by remember { mutableStateOf("") }
    live.onText = { text -> vm.edit(listOf(liveBase.trimEnd(), text).filter { it.isNotBlank() }.joinToString("\n")) }
    live.onError = { vm.error = it }
    val listening = recorder.recording || live.recording
    fun startDictation() {
        if (live.available) {
            liveBase = vm.draft
            live.start()
        } else
            runCatching { recorder.start() }
                .onFailure { vm.error = it.message ?: "Microphone unavailable" }
    }
    val scope = rememberCoroutineScope()
    var menu by remember { mutableStateOf(false) }
    var modeMenu by remember { mutableStateOf(false) }
    var chosenMode by remember(vm.selected) { mutableStateOf<String?>(null) }
    val modes = vm.session?.modes() ?: emptyList()
    val mode =
        chosenMode?.takeIf { it in modes }
            ?: modes.firstOrNull { it != "queue" }
            ?: if (vm.session?.busy == true) "steer" else "send"
    val canAttach = vm.session?.can("attachFiles") == true
    val canEscape = vm.session?.let { it.data.optBoolean("connected") && (it.can("sendEscape") || it.can("interruptTurn")) && (it.can("sendMessage") || it.can("steerActiveTurn")) } == true
    val showStop = canEscape && vm.session?.busy == true && vm.draft.isBlank() && vm.attachments.isEmpty()
    var cameraUri by remember { mutableStateOf<Uri?>(null) }
    val camera =
        rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
            if (ok) cameraUri?.let { vm.addUri(it) }
            cameraUri = null
        }
    val pick =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { values
            ->
            values.forEach { vm.addUri(it) }
        }
    val permission =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (granted) startDictation()
            else {
                vm.error =
                    "Microphone permission is needed for dictation. You can enable it in Android app settings."
            }
        }
    fun finish() {
        live.finish()
        recorder.finish()?.let(vm::transcribe)
    }
    DisposableEffect(lifecycle, vm.selected) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) finish()
        }
        lifecycle.lifecycle.addObserver(observer)
        onDispose {
            lifecycle.lifecycle.removeObserver(observer)
            recorder.cancel()
            live.cancel()
        }
    }
    LaunchedEffect(recorder.recording) {
        while (recorder.recording) {
            delay(100)
            recorder.tick()
            if (recorder.seconds >= 180) finish()
        }
    }
    LaunchedEffect(live.recording) {
        while (live.recording) {
            delay(250)
            live.tick()
        }
    }
    Surface(
        Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp),
        shape = WorkbenchShape,
        color = wb.user,
        border = androidx.compose.foundation.BorderStroke(1.dp, wb.composerLine),
    ) {
        Column(Modifier.padding(horizontal = 10.dp, vertical = 4.dp)) {
            if (vm.attachments.isNotEmpty())
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(vm.attachments, key = { it.str("id") }) { file ->
                        InputChip(
                            selected = false,
                            onClick = {},
                            label = {
                                Text(
                                    file.str("name"),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.widthIn(max = 140.dp),
                                )
                            },
                            leadingIcon = {
                                if (file.str("mime").startsWith("image/"))
                                    AsyncImage(
                                        model =
                                            vm.api.base +
                                                "/api/sessions/${vm.selected}/attachments/${file.str("id")}",
                                        contentDescription = "Preview of ${file.str("name")}",
                                        modifier =
                                            Modifier.size(32.dp).clip(RoundedCornerShape(6.dp)),
                                    )
                                else
                                    Icon(Icons.Outlined.InsertDriveFile, null, Modifier.size(18.dp))
                            },
                            trailingIcon = {
                                IconButton(onClick = { vm.removeAttachment(file.str("id")) }) {
                                    Icon(Icons.Outlined.Close, "Remove ${file.str("name")}")
                                }
                            },
                        )
                    }
                }
            if (vm.uploading > 0) {
                LinearProgressIndicator(Modifier.fillMaxWidth())
                Text(
                    "Uploading ${vm.uploading} attachment${if (vm.uploading > 1) "s" else ""}…",
                    style = MaterialTheme.typography.labelSmall,
                )
            }
            if (listening || vm.transcribing) {
                Row(
                    Modifier.heightIn(min = 64.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (vm.transcribing)
                        CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                    else
                        Row(
                            Modifier.width(74.dp).height(32.dp),
                            horizontalArrangement = Arrangement.spacedBy(3.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            repeat(10) { index ->
                                Box(
                                    Modifier.width(4.dp)
                                        .height((4 + (if (live.recording) live.level else recorder.level) * (14 + (index % 4) * 5)).dp)
                                        .clip(RoundedCornerShape(2.dp))
                                        .background(MaterialTheme.colorScheme.primary)
                                )
                            }
                        }
                    Text(
                        if (vm.transcribing) "Transcribing and cleaning…"
                        else
                            (if (live.recording) live.seconds else recorder.seconds).let {
                            "Listening · ${it / 60}:${(it % 60).toString().padStart(2, '0')}"
                        },
                        Modifier.weight(1f).padding(horizontal = 10.dp),
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    ActionIcon(Icons.Outlined.Close, "Cancel dictation") {
                        recorder.cancel()
                        if (live.recording) {
                            live.cancel()
                            vm.edit(liveBase)
                        }
                        vm.cancelVoice()
                    }
                }
                if (listening)
                    FilledTonalButton(onClick = { finish() }, modifier = Modifier.fillMaxWidth()) {
                        Icon(Icons.Outlined.Check, null)
                        Text("Finish dictation", Modifier.padding(start = 8.dp))
                    }
            }
            if (vm.draft.startsWith("/")) LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(vm.slashCommands) { name -> AssistChip(onClick = { vm.command("/$name") }, label = { Text("/$name") }, enabled = !vm.working && !vm.sending) }
            }
            NativeComposer(
                vm.draft,
                wb.text,
                wb.subtle,
                vm::edit,
                { uri, lease -> vm.addUri(uri, lease) },
                Modifier.fillMaxWidth().heightIn(min = 48.dp, max = 164.dp),
                onSubmit = { if (!listening && !vm.working) vm.send(mode) },
                onEscape = { if (canEscape) vm.command("/esc", preserveDraft = true) },
            )
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Box {
                    ActionIcon(
                        Icons.Outlined.Add,
                        "Add attachment",
                        canAttach && vm.attachments.size + vm.uploading < 10,
                    ) {
                        menu = true
                    }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        DropdownMenuItem(
                            text = { Text("Photos") },
                            leadingIcon = { Icon(Icons.Outlined.Image, null) },
                            onClick = {
                                menu = false
                                pick.launch(arrayOf("image/*"))
                            },
                        )
                        DropdownMenuItem(
                            text = { Text("Camera") },
                            leadingIcon = { Icon(Icons.Outlined.PhotoCamera, null) },
                            onClick = {
                                menu = false
                                runCatching {
                                        val file =
                                            java.io
                                                .File(
                                                    context.cacheDir,
                                                    "shared/camera-${System.currentTimeMillis()}.jpg",
                                                )
                                                .apply { parentFile!!.mkdirs() }
                                        cameraUri =
                                            androidx.core.content.FileProvider.getUriForFile(
                                                context,
                                                "${context.packageName}.files",
                                                file,
                                            )
                                        camera.launch(cameraUri!!)
                                    }
                                    .onFailure {
                                        vm.error = "No camera app is available. Use Photos instead."
                                    }
                            },
                        )
                        DropdownMenuItem(
                            text = { Text("Files") },
                            leadingIcon = { Icon(Icons.Outlined.InsertDriveFile, null) },
                            onClick = {
                                menu = false
                                pick.launch(arrayOf("*/*"))
                            },
                        )
                        DropdownMenuItem(
                            text = { Text("Paste image") },
                            leadingIcon = { Icon(Icons.Outlined.ContentPaste, null) },
                            onClick = {
                                menu = false
                                val clip =
                                    (context.getSystemService(Context.CLIPBOARD_SERVICE)
                                            as ClipboardManager)
                                        .primaryClip
                                val uris =
                                    clip?.let {
                                        (0 until it.itemCount).mapNotNull { index ->
                                            it.getItemAt(index).uri
                                        }
                                    } ?: emptyList()
                                if (uris.isEmpty())
                                    vm.error = "Copy an image first, or choose Photos."
                                else uris.forEach { vm.addUri(it, clip) }
                            },
                        )
                    }
                }
                if (vm.voiceEnabled || live.available)
                    ActionIcon(
                        Icons.Outlined.Mic,
                        "Dictate message",
                        !listening && !vm.transcribing,
                    ) {
                        if (
                            ContextCompat.checkSelfPermission(
                                context,
                                Manifest.permission.RECORD_AUDIO,
                            ) == PackageManager.PERMISSION_GRANTED
                        )
                            startDictation()
                        else permission.launch(Manifest.permission.RECORD_AUDIO)
                    }
                Spacer(Modifier.weight(1f))
                ActionIcon(Icons.Outlined.Keyboard, "Quick shortcuts", !vm.working && !vm.sending && (vm.session?.can("sendMessage") == true || vm.session?.can("steerActiveTurn") == true)) { vm.commandAction = "help" }
                Box {
                    TextButton(
                        onClick = { modeMenu = true },
                        enabled = modes.isNotEmpty(),
                        colors = ButtonDefaults.textButtonColors(contentColor = wb.muted),
                    ) {
                        Text(
                            when (mode) {
                                "steer" -> "Steer turn"
                                "queue" -> "Queue"
                                else -> "Send message"
                            },
                            style = MaterialTheme.typography.bodySmall,
                        )
                        Icon(Icons.Outlined.ExpandMore, null, Modifier.size(16.dp))
                    }
                    DropdownMenu(expanded = modeMenu, onDismissRequest = { modeMenu = false }) {
                        modes.forEach { value ->
                            DropdownMenuItem(
                                text = {
                                    Text(
                                        when (value) {
                                            "steer" -> "Steer active turn"
                                            "queue" -> "Queue for later"
                                            else -> "Send message"
                                        }
                                    )
                                },
                                onClick = {
                                    chosenMode = value
                                    modeMenu = false
                                },
                            )
                        }
                    }
                }
                // A springy press and a settle when the button becomes ready (Pimote's send motion).
                val sendPress = remember { androidx.compose.foundation.interaction.MutableInteractionSource() }
                val pressed by sendPress.collectIsPressedAsState()
                val ready = vm.draft.isNotBlank() || vm.attachments.isNotEmpty() || showStop
                val reduced = rememberReducedMotion()
                val sendScale by androidx.compose.animation.core.animateFloatAsState(
                    when { reduced -> 1f; pressed -> 0.9f; ready -> 1f; else -> 0.94f },
                    androidx.compose.animation.core.spring(dampingRatio = 0.45f, stiffness = androidx.compose.animation.core.Spring.StiffnessMedium),
                    label = "send",
                )
                Button(
                    onClick = { if (showStop) vm.command("/esc", preserveDraft = true) else vm.send(mode) },
                    interactionSource = sendPress,
                    enabled =
                        if (showStop) !vm.working && !vm.sending else
                        (mode in modes || (isSlashCommand(vm.draft) && vm.session?.can("sendMessage") == true)) &&
                            !vm.working &&
                            !vm.sending &&
                            !vm.transcribing &&
                            !listening &&
                            vm.uploading == 0 &&
                            (vm.draft.isNotBlank() || vm.attachments.isNotEmpty()) &&
                            vm.outgoing?.str("state") != "uncertain",
                    modifier = Modifier.heightIn(min = 36.dp).graphicsLayer { scaleX = sendScale; scaleY = sendScale }.semantics {
                        contentDescription = if (showStop) "Stop turn" else "${mode.replaceFirstChar { it.uppercase() }} instruction"
                    },
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                ) {
                    if (vm.sending)
                        CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                    else
                        Text(
                            if (showStop) "Stop" else when (mode) { "steer" -> "Steer"; "queue" -> "Queue"; else -> "Send" },
                            style = MaterialTheme.typography.labelLarge,
                        )
                }
            }

            ComposerStatus(vm)
            if (vm.commandNotice.isNotBlank()) Text(vm.commandNotice, Modifier.padding(horizontal = 6.dp, vertical = 6.dp), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (vm.voiceOriginal.isNotBlank()) {
                var showOriginal by remember(vm.voiceOriginal) { mutableStateOf(false) }
                Text(
                    vm.notice,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                TextButton(onClick = { showOriginal = !showOriginal }) {
                    Text(if (showOriginal) "Hide original" else "Original transcription")
                }
                if (showOriginal)
                    Text(
                        vm.voiceOriginal,
                        style = MaterialTheme.typography.bodySmall,
                        modifier =
                            Modifier.heightIn(max = 120.dp).verticalScroll(rememberScrollState()),
                    )
            }
            if (vm.canRetryVoice)
                TextButton(onClick = vm::retryVoice) { Text("Retry saved recording") }
            if (mode !in modes)
                Text(
                    if ((vm.session?.pending ?: 0) > 0)
                        "Answer the question above, or choose Queue for a later turn."
                    else
                        vm.session?.data?.str("diagnostic")?.ifBlank {
                            "This session is not ready for messages."
                        } ?: "",
                    style = MaterialTheme.typography.labelSmall,
                )
        }
    }
}
