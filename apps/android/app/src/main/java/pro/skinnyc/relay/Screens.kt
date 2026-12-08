@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package pro.skinnyc.relay

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject

@Composable
fun Page(title: String, back: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            ActionIcon(Icons.Outlined.ArrowBack, "Back", onClick = back)
            Text(
                title,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold,
            )
        }
        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
            content = content,
        )
    }
}

@Composable
fun MediaCard(vm: RelayModel, path: String, name: String, description: String, image: Boolean) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var expanded by remember { mutableStateOf(false) }
    var scale by remember { mutableFloatStateOf(1f) }
    var failed by remember { mutableStateOf(false) }
    val saveFile = LocalFileSaver.current
    Column(
        Modifier.fillMaxWidth()
            .padding(vertical = 8.dp)
            .clip(RoundedCornerShape(16.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant)
    ) {
        if (mediaType(name) in listOf("video", "audio")) {
            NativePlayback(vm, path, name)
        }
        if (image && !failed)
            AsyncImage(
                model = vm.api.base + path,
                contentDescription = description.ifBlank { name },
                modifier =
                    Modifier.fillMaxWidth().heightIn(min = 100.dp, max = 340.dp).clickable {
                        expanded = true
                    },
                onError = { failed = true },
            )
        ArtifactActions(vm, path, name)
        Row(Modifier.padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(
                    name,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.labelLarge,
                )
                if (failed)
                    Text(
                        "Preview unavailable · download to inspect",
                        style = MaterialTheme.typography.bodySmall,
                    )
                else if (description.isNotBlank())
                    Text(description, maxLines = 2, style = MaterialTheme.typography.bodySmall)
            }
            ActionIcon(Icons.Outlined.Download, "Save $name") { saveFile(path, name) }
        }
    }
    if (expanded)
        Dialog(
            onDismissRequest = {
                expanded = false
                scale = 1f
            },
            properties = DialogProperties(usePlatformDefaultWidth = false),
        ) {
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                Column(Modifier.safeDrawingPadding()) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        ActionIcon(Icons.Outlined.Close, "Close image") {
                            expanded = false
                            scale = 1f
                        }
                        ActionIcon(Icons.Outlined.Download, "Download image") { saveFile(path, name) }
                    }
                    Box(
                        Modifier.weight(1f).fillMaxWidth().pointerInput(Unit) {
                            detectTransformGestures { _, _, zoom, _ ->
                                scale = (scale * zoom).coerceIn(1f, 5f)
                            }
                        },
                        contentAlignment = Alignment.Center,
                    ) {
                        AsyncImage(
                            model = vm.api.base + path,
                            contentDescription = description,
                            modifier =
                                Modifier.fillMaxWidth()
                                    .graphicsLayer(scaleX = scale, scaleY = scale),
                        )
                    }
                }
            }
        }
}

@Composable
fun QuestionCard(vm: RelayModel, request: JSONObject) {
    val id = request.str("id")
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(id) { while (true) { delay(1000); now = System.currentTimeMillis() } }
    val active =
        request.str("status") == "pending" &&
            runCatching { Instant.parse(request.str("expiresAt")).toEpochMilli() > now }
                .getOrDefault(false) &&
            (vm.session?.can("answerQuestion") == true || vm.session?.can("approveAction") == true)
    val metadata = request.obj("metadata")
    val dsh = request.str("route") == "dsh-native" || metadata.str("questionFormat") == "choice-batch"
    val questions = if (dsh) metadata.rows("dshQuestions") else metadata.rows("questions")
    val answers = remember(id) { mutableStateMapOf<String, String>() }
    val choices = remember(id) { mutableStateMapOf<String, List<String>>() }
    fun respond(value: Any) {
        vm.operation("/api/interactions/$id/respond", json("response" to value))
    }
    Surface(
        shape = RoundedCornerShape(20.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(
                "Your input is needed",
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.primary,
            )
            MarkdownText(request.str("prompt"), vm.api.base)
            metadata
                .str("command")
                .takeIf { it.isNotBlank() }
                ?.let {
                    SelectionContainerCompat {
                        Text(it, style = MaterialTheme.typography.bodySmall)
                    }
                }
            if (questions.isNotEmpty()) {
                questions.forEach { q ->
                    val qid = q.str("id")
                    val selected = choices[qid] ?: emptyList()
                    if (questions.size > 1)
                        Text(q.str("question"), fontWeight = FontWeight.SemiBold)
                    q.str("detail").takeIf { it.isNotBlank() }?.let { MarkdownText(it, vm.api.base) }
                    q.rows("options").forEach { option ->
                        val label = option.str("label")
                        Row(
                            Modifier.fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .clickable(enabled = active && !vm.working) {
                                    choices[qid] =
                                        if (dsh && q.optBoolean("multiSelect")) {
                                            if (label in selected) selected - label
                                            else selected + label
                                        } else listOf(label)
                                    if (!dsh) answers[qid] = label
                                    else if (!q.optBoolean("multiSelect")) answers[qid] = ""
                                }
                                .padding(vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (q.optBoolean("multiSelect"))
                                Checkbox(checked = label in selected, onCheckedChange = null)
                            else RadioButton(selected = label in selected, onClick = null)
                            Column(Modifier.padding(start = 10.dp)) {
                                Text(label)
                                if (option.str("description").isNotBlank())
                                    Text(
                                        option.str("description"),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                            }
                        }
                    }
                    OutlinedTextField(
                        value = answers[qid] ?: "",
                        onValueChange = {
                            answers[qid] = it
                            if (!q.optBoolean("multiSelect")) choices[qid] = emptyList()
                        },
                        label = {
                            Text(
                                if (q.rows("options").isEmpty()) "Your answer" else "Other response"
                            )
                        },
                        modifier = Modifier.fillMaxWidth(),
                        enabled = active && !vm.working,
                        shape = RoundedCornerShape(14.dp),
                    )
                }
                Button(
                    onClick = {
                        if (dsh)
                            respond(
                                json(
                                    "answers" to
                                        JSONArray(
                                            questions.map { q ->
                                                json(
                                                    "id" to q.str("id"),
                                                    "selected" to
                                                        JSONArray(
                                                            choices[q.str("id")]
                                                                ?: emptyList<String>()
                                                        ),
                                                    "custom" to (answers[q.str("id")] ?: ""),
                                                )
                                            }
                                        )
                                )
                            )
                        else
                            respond(
                                json(
                                    "answers" to
                                        JSONObject().apply {
                                            questions.forEach { q ->
                                                put(
                                                    q.str("id"),
                                                    json(
                                                        "answers" to
                                                            JSONArray(
                                                                listOf(answers[q.str("id")] ?: "")
                                                            )
                                                    ),
                                                )
                                            }
                                        }
                                )
                            )
                    },
                    enabled =
                        active &&
                            !vm.working &&
                            questions.all {
                                !answers[it.str("id")].isNullOrBlank() ||
                                    !choices[it.str("id")].isNullOrEmpty()
                            },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                ) {
                    Text(if (vm.working) "Sending…" else "Send response")
                }
            } else if (request.str("type").endsWith("approval")) {
                request.rows("choices").forEach { option ->
                    OutlinedButton(
                        onClick = { respond(option.str("id")) },
                        enabled = active && !vm.working,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(option.str("label"))
                    }
                }
            } else {
                val multiple = request.str("type") == "multiple-choice"
                request.rows("choices").forEach { option ->
                    val selected = choices["answer"] ?: emptyList()
                    Row(
                        Modifier.fillMaxWidth()
                            .clickable(enabled = active && !vm.working) {
                                choices["answer"] =
                                    if (multiple) {
                                        if (option.str("id") in selected)
                                            selected - option.str("id")
                                        else selected + option.str("id")
                                    } else listOf(option.str("id"))
                                answers["answer"] = option.str("id")
                            }
                            .heightIn(min = 48.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Checkbox(option.str("id") in selected, onCheckedChange = null)
                        Text(option.str("label"), Modifier.padding(start = 8.dp))
                    }
                }
                if (request.rows("choices").isEmpty())
                    OutlinedTextField(
                        answers["answer"] ?: "",
                        { answers["answer"] = it },
                        label = { Text("Your answer") },
                        enabled = active && !vm.working,
                        modifier = Modifier.fillMaxWidth(),
                    )
                Button(
                    onClick = {
                        respond(
                            if (multiple) JSONArray(choices["answer"] ?: emptyList<String>())
                            else answers["answer"] ?: ""
                        )
                    },
                    enabled =
                        active &&
                            !vm.working &&
                            (!answers["answer"].isNullOrBlank() ||
                                !choices["answer"].isNullOrEmpty()),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("Send response")
                }
            }
            if (!active)
                Text(
                    "This request is no longer accepting an answer. Refresh the session.",
                    style = MaterialTheme.typography.bodySmall,
                )
        }
    }
}

@Composable
fun SessionActions(vm: RelayModel, session: Session, close: () -> Unit) {
    var name by remember { mutableStateOf(session.title) }
    var interrupt by remember { mutableStateOf(false) }
    var swapping by remember { mutableStateOf(false) }
    ModalBottomSheet(onDismissRequest = close) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(24.dp).navigationBarsPadding().imePadding(),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(session.title, style = MaterialTheme.typography.titleLarge)
            if (swapping) {
                ProviderSwapForm(vm, session, close)
            } else {
            OutlinedButton(onClick = { swapping = true }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text("Swap provider") }
            OutlinedTextField(
                name,
                { name = it },
                label = { Text("Session name") },
                modifier = Modifier.fillMaxWidth(),
            )
            Button(
                onClick = {
                    vm.operation(
                        "/api/sessions/${session.id}/preferences",
                        json("name" to name),
                        "PATCH",
                    ) {
                        close()
                    }
                },
                enabled = !vm.working && name.isNotBlank(),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text("Rename")
            }
            OutlinedButton(
                onClick = {
                    vm.operation(
                        "/api/sessions/${session.id}/preferences",
                        json("pinned" to !session.data.optBoolean("pinned")),
                        "PATCH",
                    ) {
                        close()
                    }
                },
                modifier = Modifier.fillMaxWidth(),
                enabled = !vm.working,
            ) {
                Text(if (session.data.optBoolean("pinned")) "Unpin" else "Pin session")
            }
            OutlinedButton(
                onClick = {
                    vm.operation(
                        "/api/sessions/${session.id}/preferences",
                        json("archived" to !session.data.optBoolean("archived")),
                        "PATCH",
                    ) {
                        close()
                    }
                },
                modifier = Modifier.fillMaxWidth(),
                enabled = !vm.working,
            ) {
                Text(
                    if (session.data.optBoolean("archived")) "Restore to inbox"
                    else "Hide from inbox"
                )
            }
            }
            if (!swapping && session.can("interruptTurn"))
                TextButton(onClick = { interrupt = true }) {
                    Text("Stop current turn", color = MaterialTheme.colorScheme.error)
                }
        }
    }
    if (interrupt)
        AlertDialog(
            onDismissRequest = { interrupt = false },
            title = { Text("Stop the active turn?") },
            text = {
                Text("This interrupts the agent's current work. The Herdr session remains open.")
            },
            confirmButton = {
                TextButton(
                    enabled = !vm.working,
                    onClick = {
                        vm.operation(
                            "/api/sessions/${session.id}/interrupt",
                            json("confirm" to true),
                        ) {
                            interrupt = false
                            close()
                        }
                    },
                ) {
                    Text("Stop turn")
                }
            },
            dismissButton = { TextButton(onClick = { interrupt = false }) { Text("Keep working") } },
        )
}

@Composable
fun ConnectionSettings(vm: RelayModel, connected: () -> Unit) {
    var endpoint by remember(vm.api.base) { mutableStateOf(vm.api.base) }
    var fallbackIp by remember(vm.api.base) { mutableStateOf(vm.api.tailnetIp) }
    Text("Your Relay server", style = MaterialTheme.typography.titleMedium)
    Text("Connect this phone and your server to Tailscale. Enter your Relay HTTPS address. Your server must authorize this Tailscale device.", color = MaterialTheme.colorScheme.onSurfaceVariant)
    OutlinedTextField(endpoint, { endpoint = it }, label = { Text("Gateway HTTPS address") },
        placeholder = { Text("https://your-server.your-tailnet.ts.net:11543") },
        singleLine = true, modifier = Modifier.fillMaxWidth())
    OutlinedTextField(fallbackIp, { fallbackIp = it }, label = { Text("Tailscale IP (optional)") },
        supportingText = { Text("Your server’s 100.x address, used only if DNS fails. HTTPS certificate checks stay enabled.") },
        singleLine = true, modifier = Modifier.fillMaxWidth())
    Button(enabled = endpoint.isNotBlank(), onClick = {
        runCatching { vm.endpoint(endpoint, fallbackIp); connected() }
            .onFailure { vm.error = it.message ?: "Invalid gateway" }
    }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text("Connect") }
    if (vm.error.isNotBlank()) Text(vm.error, color = MaterialTheme.colorScheme.error)
}

@Composable
fun SettingsScreen(vm: RelayModel, back: () -> Unit) {
    Page("Settings", back) {
        ConnectionSettings(vm, back)
        HorizontalDivider()
        Text("Appearance", style = MaterialTheme.typography.titleMedium)
        Text("Theme", color = MaterialTheme.colorScheme.onSurfaceVariant)
        listOf("system" to "System", "light" to "Light", "dark" to "Dark", "amoled" to "AMOLED black").forEach { (key, label) ->
            OutlinedButton(
                onClick = { vm.updateColorMode(key) },
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                border = if (vm.colorMode == key) androidx.compose.foundation.BorderStroke(2.dp, MaterialTheme.colorScheme.primary) else null,
            ) {
                Text(label, Modifier.weight(1f))
                if (vm.colorMode == key) Icon(Icons.Outlined.Check, "Selected")
            }
        }
        Text("Reading & interaction", style = MaterialTheme.typography.titleMedium)
        ChoiceField("Text size", listOf(json("id" to "1.0", "name" to "Standard"), json("id" to "1.15", "name" to "Large"), json("id" to "1.3", "name" to "Larger")), vm.textScale.toString()) { vm.updateReading(scale = it.toFloat()) }
        ChoiceField("Activity detail", listOf(json("id" to "responses", "name" to "Responses only"), json("id" to "grouped", "name" to "Grouped tools"), json("id" to "everything", "name" to "Everything")), vm.activityDetail) { vm.updateReading(activity = it) }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("Compact message spacing", Modifier.weight(1f))
            Switch(modifier = Modifier.semantics { contentDescription = "Compact message spacing" }, checked = vm.compactSpacing, onCheckedChange = { vm.updateReading(compact = it) })
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("Haptic feedback", Modifier.weight(1f))
            Switch(modifier = Modifier.semantics { contentDescription = "Haptic feedback" }, checked = vm.haptics, onCheckedChange = { vm.updateReading(tactile = it) })
        }
        Text("Conversation preview", style = MaterialTheme.typography.labelLarge)
        Text("Your agent’s replies use this text size and spacing.", style = MaterialTheme.typography.bodyLarge)
        Text("Color theme", color = MaterialTheme.colorScheme.onSurfaceVariant)
        listOf("teal" to "Relay teal", "blue" to "Ocean blue", "violet" to "Soft violet", "amber" to "Warm amber").forEach { (key, label) ->
            val swatch = when (key) {
                "blue" -> Color(0xFF1759A6)
                "violet" -> Color(0xFF6542A6)
                "amber" -> Color(0xFF8A4F00)
                else -> Color(0xFF246B60)
            }
            OutlinedButton(
                onClick = { vm.updateAccentTheme(key) },
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                border = if (vm.accentTheme == key) androidx.compose.foundation.BorderStroke(2.dp, MaterialTheme.colorScheme.primary) else null,
            ) {
                Box(Modifier.size(18.dp).clip(RoundedCornerShape(50)).background(swatch))
                Text(label, Modifier.weight(1f).padding(start = 12.dp))
                if (vm.accentTheme == key) Icon(Icons.Outlined.Check, "Selected")
            }
        }
        HorizontalDivider()
        Text("Voice input", style = MaterialTheme.typography.titleMedium)
        Text(
            "Records on this device, then sends audio to your gateway for its configured speech service to transcribe and clean up. Results are inserted into your draft for review. Recordings are deleted after success or cancellation."
        )
        NotificationSettings()
        Text(
            "Relay Android ${BuildConfig.VERSION_NAME}",
            style = MaterialTheme.typography.labelMedium,
        )
    }
}

@Composable
fun DetailsScreen(vm: RelayModel, openTasks: () -> Unit = {}, openSubagents: () -> Unit = {}, openQuestions: () -> Unit = {}, back: () -> Unit) {
    val s = vm.session
    var provider by remember(s?.id) { mutableStateOf("") }
    var models by remember(s?.id) { mutableStateOf<JSONObject?>(null) }
    var permissions by remember(s?.id) { mutableStateOf<JSONObject?>(null) }
    var agentMode by remember(s?.id) { mutableStateOf<JSONObject?>(null) }
    var settingKind by remember(s?.id) { mutableStateOf("permissions") }
    var settingsReload by remember { mutableStateOf(0) }
    var loadError by remember(s?.id) { mutableStateOf("") }
    var permissionChoice by remember(s?.id) { mutableStateOf<JSONObject?>(null) }
    var actionSheet by remember { mutableStateOf(false) }
    LaunchedEffect(s?.id, settingsReload, s?.can("changeModel")) {
        if (s != null) {
            val routes = if (s.can("changeModel")) listOf("models", "permissions", "mode", "provider-swap") else listOf("permissions", "mode", "provider-swap")
            routes.forEach { kind ->
                runCatching {
                    val result = vm.api.api("/api/sessions/${s.id}/$kind")
                    when (kind) {
                        "provider-swap" -> provider = result.str("currentProvider")
                        "models" -> models = result
                        "permissions" -> permissions = result
                        "mode" -> agentMode = result
                    }
                }.onFailure {
                    if (it is kotlinx.coroutines.CancellationException) throw it
                    loadError = it.message ?: "Could not load settings"
                }
            }
        }
    }
    Page("Session command center", back) {
        if (s == null) Text("Choose a session first.")
        else {
            Text(s.title, style = MaterialTheme.typography.headlineSmall)
            Text(if (vm.connected && s.data.optBoolean("connected")) "Connected" else "Reconnecting", color = MaterialTheme.colorScheme.primary)
            Text(vm.plan?.rows("steps")?.firstOrNull { it.str("status") == "in_progress" }?.str("text") ?: status(s.status))
            OutlinedButton(onClick = openTasks, modifier = Modifier.fillMaxWidth()) { Text("Tasks & progress") }
            OutlinedButton(onClick = openSubagents, modifier = Modifier.fillMaxWidth()) { Text("Sub-agent conversations") }
            AnswerTray(vm, openQuestions)
            if (s.status in listOf("idle", "done") && s.can("queueTask")) OutlinedButton(onClick = { if (vm.draft.isBlank()) vm.edit("Continue"); back() }, modifier = Modifier.fillMaxWidth()) { Text("Continue in chat") }
            OutlinedButton(onClick = { actionSheet = true }, modifier = Modifier.fillMaxWidth()) { Text("Change provider / stop / resume harness") }
            TextButton(onClick = { settingsReload++; loadError = "" }) { Text("Refresh permissions and mode") }
            if (permissions == null && loadError.isBlank()) Text("Loading session permissions…")
            models?.let { catalog ->
                HorizontalDivider()
                Text("Model for next request", style = MaterialTheme.typography.titleMedium)
                if (catalog.str("reason").isNotBlank()) Text(catalog.str("reason"), style = MaterialTheme.typography.bodySmall)
                val options =
                    catalog.rows("groups").flatMap { group ->
                        group.rows("models").map { model ->
                            json(
                                "id" to "${group.str("id")}/${model.str("id")}",
                                "name" to "${group.str("name")} · ${model.str("name")}",
                                "provider" to group.str("id"),
                                "model" to model.str("id"),
                            )
                        }
                    }
                val current = catalog.optJSONObject("current") ?: catalog.optJSONObject("default")
                var chosen by remember(catalog) { mutableStateOf(current?.let { "${it.str("provider")}/${it.str("model")}" } ?: "") }
                ChoiceField("Model", options, chosen) { chosen = it }
                Button(
                    enabled = !vm.working && chosen.isNotBlank(),
                    onClick = {
                        val choice = options.first { it.str("id") == chosen }
                        vm.operation(
                            "/api/sessions/${s.id}/model",
                            json(
                                "provider" to choice.str("provider"),
                                "model" to choice.str("model"),
                            ),
                        ) { settingsReload++ }
                    },
                ) {
                    Text("Apply model")
                }
            }
            listOf("permissions" to permissions, "mode" to agentMode).forEach { (kind, settings) ->
                settings?.let { catalog ->
                    HorizontalDivider()
                    Text(if (kind == "mode") "Agent mode" else "Permissions", style = MaterialTheme.typography.titleMedium)
                    if (catalog.optBoolean("supported")) {
                        Text("Current: ${catalog.str("currentName").ifBlank { catalog.str("current") }}")
                        if (kind == "permissions" && s.harness == "dsh")
                            Text(
                                "Sandbox changes are blocked while this agent has persistent DSH terminals open. Close them in DSH and retry; Relay will not close terminals automatically.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        if (catalog.str("reason").isNotBlank()) Text(catalog.str("reason"), style = MaterialTheme.typography.bodySmall)
                        catalog.rows("options").forEach { option ->
                            OutlinedButton(
                                enabled = !vm.working && option.str("value") != catalog.str("current"),
                                onClick = { settingKind = kind; permissionChoice = option },
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Column {
                                    Text(option.str("name"))
                                    if (option.str("description").isNotBlank())
                                        Text(
                                            option.str("description"),
                                            style = MaterialTheme.typography.bodySmall,
                                        )
                                }
                            }
                        }
                    } else Text(catalog.str("reason"), style = MaterialTheme.typography.bodyMedium)
                }
            }
            listOf(
                    "Agent" to s.agent,
                    "Profile" to s.profile,
                    "Model" to s.model,
                    "Provider" to provider.ifBlank { models?.optJSONObject("current")?.str("provider") ?: "Not reported by this harness" },
                    "Host" to s.data.str("hostId"),
                    "Directory" to s.cwd,
                    "State" to status(s.status),
                )
                .filter { it.second.isNotBlank() }
                .forEach { (label, value) ->
                    Column {
                        Text(
                            label,
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        SelectionContainerCompat { Text(value) }
                    }
                }
            OutlinedButton(onClick = { actionSheet = true }) {
                Text("Rename, pin or manage session")
            }
            if (loadError.isNotBlank()) Text(loadError, color = MaterialTheme.colorScheme.error)
            if (vm.error.isNotBlank()) Text(vm.error, color = MaterialTheme.colorScheme.error)


        }
    }
    if (actionSheet && s != null) SessionActions(vm, s) { actionSheet = false }
    permissionChoice?.let { option ->
        AlertDialog(
            onDismissRequest = { permissionChoice = null },
            title = { Text(if (settingKind == "mode") "Change agent mode?" else "Change agent permissions?") },
            text = { Text("${option.str("name")}\n${option.str("description")}") },
            confirmButton = {
                TextButton(
                    enabled = !vm.working,
                    onClick = {
                        vm.operation(
                            "/api/sessions/${s?.id}/${settingKind}",
                            json(
                                "value" to option.str("value"),
                                "expected" to (if (settingKind == "mode") agentMode else permissions)?.str("current"),
                                "confirm" to true,
                            ),
                        ) {
                            if (settingKind == "mode") agentMode = it else permissions = it
                            permissionChoice = null
                        }
                    },
                ) {
                    Text("Apply settings")
                }
            },
            dismissButton = { TextButton(onClick = { permissionChoice = null }) { Text("Cancel") } },
        )
    }
}

@Composable
fun ChoiceField(
    label: String,
    options: List<JSONObject>,
    selected: String,
    onSelect: (String) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    Column {
        Text(
            label,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        OutlinedButton(
            onClick = { expanded = true },
            modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
            shape = RoundedCornerShape(14.dp),
        ) {
            Text(
                options.find { it.str("id") == selected }?.str("name")
                    ?: "Choose ${label.lowercase()}",
                Modifier.weight(1f),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Icon(Icons.Outlined.ExpandMore, null)
        }
    }
    if (expanded)
        ModalBottomSheet(onDismissRequest = { expanded = false }) {
            var query by remember { mutableStateOf("") }
            Text(
                label,
                Modifier.padding(horizontal = 24.dp),
                style = MaterialTheme.typography.titleLarge,
            )
            OutlinedTextField(
                query,
                { query = it },
                label = { Text("Search") },
                modifier = Modifier.fillMaxWidth().padding(16.dp),
            )
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 460.dp).navigationBarsPadding()) {
                items(
                    options.filter { (it.str("name") + it.str("id")).contains(query, true) },
                    key = { it.str("id") },
                ) { option ->
                    ListItem(
                        headlineContent = { Text(option.str("name")) },
                        supportingContent = {
                            option.str("description").takeIf { it.isNotBlank() }?.let { Text(it) }
                        },
                        trailingContent = {
                            if (option.str("id") == selected) Icon(Icons.Outlined.Check, null)
                        },
                        modifier =
                            Modifier.clickable(enabled = !option.optBoolean("unavailable")) {
                                onSelect(option.str("id"))
                                expanded = false
                            },
                    )
                }
            }
        }
}

@Composable
fun AgentTasksScreen(vm: RelayModel, openQueue: () -> Unit, openSubagents: () -> Unit, back: () -> Unit) {
    LaunchedEffect(vm.selected) { while (true) { vm.refreshGoal(); delay(5000) } }
    Page("Agent tasks", back) {
        Text("${vm.session?.title.orEmpty()} · ${vm.session?.agent.orEmpty()}", style = MaterialTheme.typography.bodySmall)
        OutlinedButton(onClick = openSubagents, modifier = Modifier.heightIn(min = 48.dp)) { Text("Sub-agent conversations") }
        Text("Goal", style = MaterialTheme.typography.titleMedium)
        if (vm.goalLoading) Text("Loading goal…")
        if (vm.goalError.isNotBlank()) {
            Text("Could not load the current goal. ${vm.goalError}", color = MaterialTheme.colorScheme.error)
            OutlinedButton(onClick = { vm.refreshGoal() }, modifier = Modifier.heightIn(min = 48.dp)) { Text("Retry goal") }
        }
        val snapshot = vm.goal
        val goal = snapshot?.optJSONObject("goal")
        if (snapshot != null && !snapshot.optBoolean("supported")) Text(snapshot.str("reason"))
        else if (snapshot != null && goal == null) Text(snapshot.str("reason").ifBlank { "No goal set. Send /goal followed by your objective to start one." })
        if (goal != null) {
            val status = goal.str("status")
            Text(goalStatus(status), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
            Text(goal.str("objective"))
            val budget = if (goal.has("tokenBudget") && !goal.isNull("tokenBudget")) " / ${goal.optLong("tokenBudget")}" else ""
            val elapsed = goal.optLong("timeUsedSeconds")
            val metrics = buildList {
                if (goal.has("tokensUsed") && !goal.isNull("tokensUsed")) add("${goal.optLong("tokensUsed")}$budget tokens")
                if (goal.has("timeUsedSeconds") && !goal.isNull("timeUsedSeconds")) add("${elapsed / 60}m ${elapsed % 60}s elapsed")
            }
            if (metrics.isNotEmpty()) Text(metrics.joinToString(" · "), style = MaterialTheme.typography.bodySmall)
            val controls = if (snapshot?.has("controls") == true) snapshot.getJSONArray("controls").let { list -> (0 until list.length()).map { list.getString(it) } } else listOf("pause", "resume")
            val canControl = vm.connected && (vm.session?.can("sendMessage") == true || vm.session?.can("steerActiveTurn") == true)
            if (canControl && (if (status == "active") "pause" else "resume") in controls && status in listOf("active", "paused", "blocked", "usageLimited", "budgetLimited")) {
                OutlinedButton(onClick = { vm.command(if (status == "active") "/goal pause" else "/goal resume", preserveDraft = true) }, enabled = !vm.working && !vm.sending, modifier = Modifier.heightIn(min = 48.dp)) { Text(if (status == "active") "Pause goal" else "Resume goal") }
            }
            if (canControl && "clear" in controls && status == "active") {
                val ready = vm.session?.status in listOf("idle", "done", "working")
                OutlinedButton(onClick = { vm.command("/goal clear", preserveDraft = true) }, enabled = ready && !vm.sending && !vm.working, modifier = Modifier.heightIn(min = 48.dp)) { Text("Clear goal") }
                if (!ready) Text("Resolve the pending question before changing the Claude goal.", style = MaterialTheme.typography.bodySmall)
            }
        }
        if (vm.commandNotice.isNotBlank()) Text(vm.commandNotice)
        if (vm.error.isNotBlank()) Text(vm.error, color = MaterialTheme.colorScheme.error)
        HorizontalDivider()
        val plan = vm.plan
        val steps = plan?.rows("steps") ?: emptyList()
        if (plan == null) {
            Text("No task list shared yet", style = MaterialTheme.typography.titleMedium)
            Text("The agent’s structured plan will appear here when it shares one.")
        } else {
            Text("${steps.count { it.str("status") == "completed" }} of ${steps.size} completed",
                style = MaterialTheme.typography.titleMedium)
            LinearProgressIndicator(progress = steps.count { it.str("status") == "completed" }.toFloat() / steps.size.coerceAtLeast(1), modifier = Modifier.fillMaxWidth())
            if (plan.str("text").isNotBlank()) Text(plan.str("text"))
            steps.forEach { step ->
                Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(when (step.str("status")) { "completed" -> "✓"; "in_progress" -> "→"; else -> "○" })
                    Column {
                        Text(step.str("text"))
                        Text(when (step.str("status")) { "completed" -> "Completed"; "in_progress" -> "In progress"; else -> "Pending" },
                            style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
        HorizontalDivider()
        OutlinedButton(onClick = openQueue, modifier = Modifier.heightIn(min = 48.dp)) {
            Text("Queued messages (${vm.tasks.count { it.str("status") == "pending" }})")
        }
    }
}

@Composable
fun QueueScreen(vm: RelayModel, back: () -> Unit) {
    var edit by remember { mutableStateOf<JSONObject?>(null) }
    var prompt by remember { mutableStateOf("") }
    Page("Task queue", back) {
        val s = vm.session
        if (s != null) {
            Text("Follow-ups run in order when the agent is ready.")
            OutlinedButton(
                enabled = !vm.working,
                onClick = {
                    vm.operation(
                        "/api/sessions/${s.id}/queue",
                        json("paused" to !s.data.optBoolean("queuePaused")),
                    )
                },
            ) {
                Text(if (s.data.optBoolean("queuePaused")) "Resume queue" else "Pause queue")
            }
            if (vm.error.isNotBlank()) Text(vm.error, color = MaterialTheme.colorScheme.error)
            if (vm.tasks.isEmpty())
                Text("No queued tasks yet", color = MaterialTheme.colorScheme.onSurfaceVariant)
            vm.tasks.forEach { task ->
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant,
                ) {
                    Column(
                        Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            task.str("status"),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.primary,
                        )
                        Text(task.str("prompt"))
                        if (task.str("error").isNotBlank())
                            Text(task.str("error"), color = MaterialTheme.colorScheme.error)
                        if (task.str("status") == "pending")
                            Row {
                                TextButton(
                                    onClick = {
                                        edit = task
                                        prompt = task.str("prompt")
                                    }
                                ) {
                                    Text("Edit")
                                }
                                TextButton(
                                    enabled = !vm.working,
                                    onClick = {
                                        vm.operation(
                                            "/api/sessions/${s.id}/tasks/${task.str("id")}",
                                            JSONObject(),
                                            "DELETE",
                                        )
                                    },
                                ) {
                                    Text("Cancel")
                                }
                            }
                    }
                }
            }
        }
    }
    edit?.let { task ->
        AlertDialog(
            onDismissRequest = { edit = null },
            title = { Text("Edit queued task") },
            text = { OutlinedTextField(prompt, { prompt = it }) },
            confirmButton = {
                TextButton(
                    enabled = !vm.working && prompt.isNotBlank(),
                    onClick = {
                        vm.operation(
                            "/api/sessions/${vm.selected}/tasks/${task.str("id")}",
                            json("prompt" to prompt),
                            "PATCH",
                        ) {
                            edit = null
                        }
                    },
                ) {
                    Text("Save")
                }
            },
            dismissButton = { TextButton(onClick = { edit = null }) { Text("Cancel") } },
        )
    }
}

@Composable
fun LaunchScreen(vm: RelayModel, showSessions: () -> Unit = {}, back: () -> Unit) {
    val context = LocalContext.current
    val launchPrefs = remember {
        context.getSharedPreferences("relay", android.content.Context.MODE_PRIVATE)
    }
    val pendingLaunch = remember {
        runCatching { JSONObject(launchPrefs.getString("launch.pending:${vm.api.base}", "{}")!!) }
            .getOrDefault(JSONObject())
    }
    // A handoff from "Continue in another harness" prefills folder, name and prompt.
    val draft = remember {
        runCatching { JSONObject(launchPrefs.getString("launch.draft:${vm.api.base}", "{}")!!) }
            .getOrDefault(JSONObject())
    }
    var profiles by remember { mutableStateOf(listOf<JSONObject>()) }
    var error by remember { mutableStateOf("") }
    var profileId by rememberSaveable { mutableStateOf(pendingLaunch.str("profileId")) }
    var permission by rememberSaveable { mutableStateOf(pendingLaunch.str("permission")) }
    var permissionConfirmed by rememberSaveable { mutableStateOf(false) }
    var newFolder by remember { mutableStateOf(false) }
    var folderName by rememberSaveable { mutableStateOf("") }
    var creating by remember { mutableStateOf(false) }
    var model by rememberSaveable { mutableStateOf(pendingLaunch.str("model")) }
    var preset by rememberSaveable { mutableStateOf(pendingLaunch.str("agentPreset")) }
    var cwd by rememberSaveable { mutableStateOf(pendingLaunch.str("cwd").ifBlank { draft.str("cwd") }) }
    var name by rememberSaveable { mutableStateOf(pendingLaunch.str("name").ifBlank { draft.str("name") }) }
    var prompt by rememberSaveable { mutableStateOf(pendingLaunch.str("prompt").ifBlank { draft.str("prompt") }) }
    var requestId by rememberSaveable {
        mutableStateOf(pendingLaunch.str("requestId").ifBlank { UUID.randomUUID().toString() })
    }
    var receipt by remember { mutableStateOf<JSONObject?>(null) }
    var uncertain by rememberSaveable {
        mutableStateOf(pendingLaunch.str("requestId").isNotBlank())
    }
    var resetLaunch by remember { mutableStateOf(false) }
    var starting by remember { mutableStateOf(false) }
    var folders by remember { mutableStateOf<JSONObject?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) {
        runCatching {
                profiles = vm.api.api("/api/launch/profiles").rows("profiles")
                if (profileId.isBlank()) profileId = profiles.firstOrNull()?.str("id") ?: ""
            }
            .onFailure { error = it.message ?: "Could not load launch profiles" }
    }
    val profile = profiles.find { it.str("id") == profileId }
    LaunchedEffect(receipt?.str("terminalId"), vm.sessions) {
        receipt?.let { r ->
            vm.sessions
                .find {
                    it.data.str("hostId") == r.str("hostId") &&
                        it.data.str("terminalId") == r.str("terminalId") &&
                        !it.data.str("nativeSessionId").startsWith("unbound:")
                }
                ?.let {
                    launchPrefs.edit().remove("launch.pending:${vm.api.base}").apply()
                    vm.choose(it.id)
                    back()
                }
        }
    }
    LaunchedEffect(receipt, uncertain) {
        while (receipt?.str("status") == "starting" || uncertain) {
            delay(2000)
            runCatching {
                    val found = vm.api.api("/api/launch/$requestId")
                    receipt = found
                    uncertain = false
                    vm.reload()
                }
                .onFailure {
                    if (it is ApiFailure && it.status == 404) {
                        error = "No launch receipt found. Check your session list before retrying."
                        launchPrefs.edit().remove("launch.pending:${vm.api.base}").apply()
                        uncertain = false
                    }
                }
        }
    }
    fun browse(path: String? = null) {
        scope.launch {
            runCatching {
                    folders =
                        vm.api.api(
                            "/api/launch/folders?profileId=${encode(profileId)}" +
                                (path?.let { "&path=${encode(it)}" } ?: "")
                        )
                }
                .onFailure { error = it.message ?: "Could not list folders" }
        }
    }
    Page("New session", back) {
        Text(profile?.str("hostId")?.takeIf { it.isNotBlank() }?.let { "Start on $it" } ?: "Start a session", style = MaterialTheme.typography.headlineSmall)
        Text(
            "Choose the folder and agent. Herdr owns the session, so it keeps working when you leave.",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (receipt != null || uncertain || starting) {
            if (starting || uncertain || receipt?.str("status") == "starting")
                LinearProgressIndicator(Modifier.fillMaxWidth())
            Text(
                receipt?.str("diagnostic")?.ifBlank { "Starting your session…" }
                    ?: "Checking launch delivery…"
            )
            if (!starting) {
                Button(onClick = { showSessions() }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
                    Text("View sessions")
                }
                OutlinedButton(onClick = { uncertain = true }, enabled = !uncertain,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text("Check launch again") }
                if (receipt != null && receipt?.str("status") != "starting") {
                    TextButton(onClick = { resetLaunch = true }, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text("Return to saved form")
                    }
                }
            }
        } else {
            ChoiceField(
                "Agent",
                profiles.map { JSONObject(it.toString()).put("name", it.str("label")) },
                profileId,
            ) {
                profileId = it
                model = ""
                permission = ""
                permissionConfirmed = false
                newFolder = false
                preset = ""
                cwd = ""
            }
            if (profile != null) {
                if (profile.rows("agentPresets").isNotEmpty())
                    ChoiceField(
                        "Agent profile",
                        profile.rows("agentPresets"),
                        preset.ifBlank { profile.str("defaultAgentPreset") },
                    ) {
                        preset = it
                    }
                ChoiceField(
                    "Model",
                    profile.rows("models"),
                    model.ifBlank { profile.str("defaultModel") },
                ) {
                    model = it
                }
                if (profile.optBoolean("allowCustomModel"))
                    OutlinedTextField(
                        model,
                        { model = it },
                        label = { Text("Custom model (optional)") },
                        modifier = Modifier.fillMaxWidth(),
                    )
                OutlinedTextField(
                    cwd,
                    { cwd = it },
                    label = { Text("Working directory on ${profile.str("hostId")}") },
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedButton(onClick = { browse(cwd.takeIf { it.startsWith('/') }) }) {
                    Icon(Icons.Outlined.FolderOpen, null)
                    Text("Browse folders", Modifier.padding(start = 8.dp))
                }
                OutlinedButton(onClick = { newFolder = !newFolder }) { Text("New project folder") }
                if (newFolder) {
                    Text("Create in ${profile.str("projectHome")}")
                    OutlinedTextField(folderName, { folderName = it }, label = { Text("Project folder name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Button(enabled = folderName.isNotBlank() && !creating, onClick = {
                        creating = true
                        scope.launch {
                            runCatching { vm.api.api("/api/launch/folders", "POST", json("profileId" to profileId, "name" to folderName.trim())) }
                                .onSuccess { cwd = it.str("path"); newFolder = false; folderName = ""; error = "" }
                                .onFailure { error = it.message ?: "Could not create folder" }
                            creating = false
                        }
                    }) { Text(if (creating) "Creating…" else "Create and use folder") }
                }
                ChoiceField("Session permissions", listOf(json("id" to "", "name" to "Use host default")) + profile.rows("permissions"), permission) {
                    permission = it; permissionConfirmed = false
                }
                Text(profile.rows("permissions").find { it.str("id") == permission }?.str("description") ?: "Uses the agent’s configured permission policy.", style = MaterialTheme.typography.bodySmall)
                if (permission.isNotBlank()) Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = permissionConfirmed, onCheckedChange = { permissionConfirmed = it })
                    Text("Use these permissions for the new session")
                }
                OutlinedTextField(
                    name,
                    { name = it },
                    label = { Text("Session name (optional)") },
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    prompt,
                    { prompt = it },
                    label = { Text("First instruction") },
                    modifier = Modifier.fillMaxWidth(),
                    minLines = 3,
                )
                Button(
                    enabled = cwd.startsWith('/') && profile.optBoolean("connected") && !starting && !creating && prompt.isNotBlank() && (permission.isBlank() || permissionConfirmed),
                    onClick = {
                        starting = true
                        error = ""
                        scope.launch {
                            try {
                                val launchRequest = json(
                                        "requestId" to requestId,
                                        "profileId" to profileId,
                                        "cwd" to cwd,
                                        "name" to name.ifBlank { cwd.substringAfterLast('/') },
                                        "model" to model,
                                        "permission" to permission.takeIf { it.isNotBlank() },
                                        "permissionConfirmed" to permissionConfirmed,
                                        "prompt" to prompt,
                                        "agentPreset" to
                                            preset
                                                .ifBlank { profile.str("defaultAgentPreset") }
                                                .takeIf { it.isNotBlank() },
                                    )
                                check(
                                    launchPrefs
                                        .edit()
                                        .putString("launch.pending:${vm.api.base}", launchRequest.toString())
                                        .remove("launch.draft:${vm.api.base}")
                                        .commit()
                                ) {
                                    "Could not preserve launch recovery. No request was sent."
                                }
                                receipt = vm.api.api("/api/launch", "POST", launchRequest)
                                vm.reload()
                            } catch (e: Exception) {
                                error = e.message ?: "Launch failed"
                                uncertain = true
                            } finally {
                                starting = false
                            }
                        }
                    },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
                ) {
                    Text("Start session")
                }
            }
        }
        if (error.isNotBlank()) Text(error, color = MaterialTheme.colorScheme.error)
    }
    if (resetLaunch) AlertDialog(
        onDismissRequest = { resetLaunch = false },
        title = { Text("Checked your sessions?") },
        text = { Text("If this session already exists, open it from the session list. Returning to the form keeps your settings and prompt; starting it again creates another session.") },
        confirmButton = { TextButton(onClick = {
            launchPrefs.edit().remove("launch.pending:${vm.api.base}").commit()
            receipt = null
            uncertain = false
            requestId = UUID.randomUUID().toString()
            permissionConfirmed = false
            error = ""
            resetLaunch = false
        }) { Text("Return to form") } },
        dismissButton = { TextButton(onClick = { resetLaunch = false }) { Text("Cancel") } },
    )
    folders?.let { listing ->
        ModalBottomSheet(onDismissRequest = { folders = null }) {
            Column(Modifier.fillMaxWidth().padding(20.dp)) {
                Text(listing.str("path"), style = MaterialTheme.typography.titleMedium)
                Button(
                    onClick = {
                        cwd = listing.str("path")
                        folders = null
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("Use this folder")
                }
                listing
                    .str("parent")
                    .takeIf { it.isNotBlank() }
                    ?.let { parent ->
                        TextButton(onClick = { browse(parent) }) { Text("↑ Parent folder") }
                    }
                LazyColumn(Modifier.heightIn(max = 380.dp)) {
                    items(listing.rows("directories"), key = { it.str("path") }) { folder ->
                        ListItem(
                            headlineContent = { Text(folder.str("name")) },
                            leadingContent = { Icon(Icons.Outlined.Folder, null) },
                            modifier = Modifier.clickable { browse(folder.str("path")) },
                        )
                    }
                }
            }
        }
    }
}


@Composable
fun SubagentsScreen(vm: RelayModel, back: () -> Unit) {
    var child by rememberSaveable(vm.selected) { mutableStateOf("") }
    var activity by rememberSaveable(vm.selected) { mutableStateOf(false) }
    androidx.activity.compose.BackHandler(enabled = child.isNotBlank()) { child = "" }
    Column(Modifier.fillMaxSize().safeDrawingPadding()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            ActionIcon(Icons.Outlined.ArrowBack, "Back") { if (child.isNotBlank()) child = "" else back() }
            Text(vm.session?.title ?: "Conversations", style = MaterialTheme.typography.titleMedium)
        }
        AgentConversationNavigation(vm, child, activity, { child = it; activity = false }, { activity = it })
        if (child.isNotBlank()) AgentConversation(vm, child, activity, Modifier.weight(1f))
        else {
            Text("Choose a sub-agent above to read its work.", Modifier.padding(20.dp))
            TextButton(onClick = back) { Text("Return to Main conversation") }
        }
    }
}
