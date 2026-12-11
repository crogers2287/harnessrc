package pro.skinnyc.relay

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.launch
import org.json.JSONObject

val WorkbenchTabs = listOf("Artifacts", "Files", "Plan", "Queue", "Agents", "Preview")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WorkbenchPanel(vm: RelayModel, onClose: () -> Unit, modifier: Modifier = Modifier) {
    var tab by rememberSaveable { mutableIntStateOf(0) }
    Column(modifier) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                "Workbench",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.weight(1f)
            )
            ActionIcon(Icons.Outlined.Close, "Close workbench", onClick = onClose)
        }
        ScrollableTabRow(selectedTabIndex = tab, edgePadding = 8.dp) {
            WorkbenchTabs.forEachIndexed { index, name ->
                Tab(
                    selected = tab == index,
                    onClick = { tab = index },
                    text = { Text(name) },
                    modifier = Modifier.heightIn(min = 48.dp)
                )
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            key(vm.selected) {
                when (tab) {
                    0 -> ArtifactsTab(vm)
                    // Files sit outside the chat's gallery host; images open as a single-image gallery.
                    1 -> GalleryHost(vm, emptyList()) { WorkbenchFilesTab(vm) }
                    2 -> AgentTasksScreen(vm, openQueue = { tab = 3 }, openSubagents = { tab = 4 }, back = onClose)
                    3 -> QueueScreen(vm, back = onClose)
                    4 -> SubagentsScreen(vm, back = onClose)
                    else -> PreviewTab(vm)
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WorkbenchSheet(vm: RelayModel, onClose: () -> Unit) {
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ) {
        WorkbenchPanel(vm, onClose, Modifier.fillMaxWidth().fillMaxHeight(0.92f))
    }
}

private fun JSONObject.eventPage(): List<ChatEvent> {
    val array = optJSONArray("events") ?: return emptyList()
    return (0 until array.length()).map { ChatEvent(array.getJSONObject(it)) }
}

private fun mergeArtifacts(existing: List<ChatEvent>, page: List<ChatEvent>): List<ChatEvent> =
    (existing + page).associateBy { it.id }.values.sortedByDescending { it.sequence }

@Composable
private fun ArtifactsTab(vm: RelayModel) {
    var items by remember(vm.selected) { mutableStateOf(emptyList<ChatEvent>()) }
    var hasMore by remember(vm.selected) { mutableStateOf(false) }
    var error by remember(vm.selected) { mutableStateOf<String?>(null) }
    var loading by remember(vm.selected) { mutableStateOf(true) }
    var loadingMore by remember(vm.selected) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    suspend fun refreshFirstPage() {
        try {
            val response = vm.api.api(WorkbenchPaths.artifacts(vm.selected, null))
            items = mergeArtifacts(items, response.eventPage())
            hasMore = response.optBoolean("hasMore")
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = e.message
        }
        loading = false
    }

    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(vm.selected, lifecycle) {
        lifecycle.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.STARTED) {
            while (true) {
                refreshFirstPage()
                delay(5000)
            }
        }
    }

    fun loadEarlier() {
        if (items.isEmpty() || loadingMore) return
        loadingMore = true
        scope.launch {
            try {
                val response =
                    vm.api.api(WorkbenchPaths.artifacts(vm.selected, items.minOf { it.sequence }))
                items = mergeArtifacts(items, response.eventPage())
                hasMore = response.optBoolean("hasMore")
                error = null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e.message
            }
            loadingMore = false
        }
    }

    val agent = vm.session?.agent ?: "Agent"
    val env = remember(vm, vm.selected, vm.api.base, agent) { RowEnv(vm, vm.selected, vm.api.base, agent) }
    GalleryHost(vm, items) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            items(items, key = { it.id }) { Message(remember(it) { ChatRow.of(it) }, env) }
            val message = error
            if (message != null) {
                item {
                    Text(message, color = MaterialTheme.colorScheme.error)
                    TextButton(onClick = {
                        error = null
                        loading = true
                        scope.launch { refreshFirstPage() }
                    }) { Text("Retry") }
                }
            }
            if (items.isEmpty() && !loading && error == null) {
                item { Text("No artifacts in this session yet.") }
            }
            if (hasMore && items.isNotEmpty()) {
                item {
                    OutlinedButton(
                        onClick = { loadEarlier() },
                        enabled = !loadingMore,
                        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
                    ) { Text("Earlier artifacts") }
                }
            }
        }
    }
}

@Composable
private fun PreviewTab(vm: RelayModel) {
    var origins by remember(vm.selected) { mutableStateOf<List<String>?>(null) }
    var error by remember(vm.selected) { mutableStateOf<String?>(null) }
    var openError by remember(vm.selected) { mutableStateOf<String?>(null) }
    var url by rememberSaveable { mutableStateOf("") }
    val context = LocalContext.current

    LaunchedEffect(vm.selected) {
        try {
            val array = vm.api.api(WorkbenchPaths.PREVIEW_ORIGINS).optJSONArray("origins")
            origins = (0 until (array?.length() ?: 0)).map { array.getString(it) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = e.message
        }
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        val message = error
        if (message != null) Text(message, color = MaterialTheme.colorScheme.error)
        val list = origins
        when {
            list == null -> {}
            list.isEmpty() -> Text(
                "No approved preview origins. Configure a separate HTTPS development-server origin in the gateway."
            )
            else -> {
                Text("Approved origins", style = MaterialTheme.typography.titleMedium)
                list.forEach { origin ->
                    Text(origin, style = MaterialTheme.typography.bodySmall)
                }
                val trimmed = url.trim()
                val invalid = trimmed.isNotEmpty() && !previewAllowed(trimmed, list)
                OutlinedTextField(
                    value = url,
                    onValueChange = { url = it; openError = null },
                    label = { Text("Preview URL") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                    modifier = Modifier.fillMaxWidth()
                )
                Text(
                    "Only https URLs on an approved origin",
                    style = MaterialTheme.typography.bodySmall,
                    color =
                        if (invalid) MaterialTheme.colorScheme.error
                        else MaterialTheme.colorScheme.onSurfaceVariant
                )
                val failure = openError
                if (failure != null) Text(failure, color = MaterialTheme.colorScheme.error)
                Button(
                    onClick = {
                        try {
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(trimmed)))
                        } catch (e: ActivityNotFoundException) {
                            openError = e.message
                        }
                    },
                    enabled = previewAllowed(trimmed, list)
                ) { Text("Open preview") }
            }
        }
    }
}