package pro.skinnyc.relay

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.util.concurrent.TimeUnit

fun protectedSessionIds(
    sessions: List<Session>,
    openIds: List<String>,
    hasDraft: (String) -> Boolean,
): List<String> =
    sessions.filter { it.id in openIds || hasDraft(it.id) }.map { it.id }

fun cleanupCandidates(
    sessions: List<Session>,
    openIds: List<String>,
    lastOpened: Map<String, Long>,
    now: Long = System.currentTimeMillis(),
    hasDraft: (String) -> Boolean,
): List<Session> {
    val protectedIds = protectedSessionIds(sessions, openIds, hasDraft)
    val cutoff = now - TimeUnit.DAYS.toMillis(30)
    return sessions.filter { s ->
        s.data.optBoolean("canManage") &&
            !s.data.optBoolean("archived") &&
            !s.data.optBoolean("pinned") &&
            s.id !in protectedIds &&
            s.pending == 0 &&
            s.queued == 0 &&
            s.status !in setOf("working", "blocked", "unknown") &&
            (s.status == "ended" ||
                (s.data.str("presence") == "saved" && !s.data.optBoolean("connected"))) &&
            runCatching { Instant.parse(s.data.str("lastActivity")) }.isSuccess &&
            sessionRecencyMillis(s, lastOpened) <= cutoff
    }
}

fun archiveRequestBody(ids: List<String>, protectedIds: List<String>): JSONObject =
    JSONObject()
        .put("ids", JSONArray(ids))
        .put("protectedIds", JSONArray(protectedIds))

private data class ArchiveResult(val title: String, val archived: Boolean, val reason: String)

@Composable
fun WorkspaceCleanupDialog(vm: RelayModel, onDismiss: () -> Unit) {
    val candidates =
        remember(vm.sessions, vm.openTabs, vm.lastOpenedAt) {
            cleanupCandidates(vm.sessions, vm.openTabs, vm.lastOpenedAt, hasDraft = vm::hasDraft)
        }
    val protectedIds =
        remember(vm.sessions, vm.openTabs, vm.lastOpenedAt) {
            protectedSessionIds(vm.sessions, vm.openTabs, vm::hasDraft)
        }
    val selected =
        rememberSaveable(saver = listSaver(save = { it.toList() }, restore = { mutableStateListOf<String>().apply { addAll(it) } })) {
            mutableStateListOf<String>()
        }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var results by remember { mutableStateOf<List<ArchiveResult>?>(null) }
    val scope = rememberCoroutineScope()

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Clean up workspace") },
        text = {
            Column(
                modifier = Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    "Ended or saved sessions idle for 30+ days. Archiving hides them; native sessions are not terminated.",
                    style = MaterialTheme.typography.bodyMedium,
                )
                error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
                val rows = results
                when {
                    rows != null ->
                        rows.forEach { r ->
                            Row(modifier = Modifier.heightIn(min = 48.dp)) {
                                Column {
                                    Text(r.title)
                                    Text(
                                        if (r.archived) "Archived" else r.reason,
                                        style = MaterialTheme.typography.labelSmall,
                                        color =
                                            if (r.archived) MaterialTheme.colorScheme.onSurfaceVariant
                                            else MaterialTheme.colorScheme.error,
                                    )
                                }
                            }
                        }
                    candidates.isEmpty() -> Text("Nothing to clean up.")
                    else -> {
                        candidates.forEach { s ->
                            val checked = s.id in selected
                            Row(
                                modifier =
                                    Modifier
                                        .heightIn(min = 48.dp)
                                        .clickable {
                                            selected.remove(s.id)
                                            if (!checked) selected.add(s.id)
                                        },
                            ) {
                                Checkbox(checked = checked, onCheckedChange = null)
                                Column {
                                    Text(s.title)
                                    Text(
                                        "${s.data.str("hostId")} · ${s.cwd}",
                                        style = MaterialTheme.typography.labelSmall,
                                    )
                                }
                            }
                        }
                        Text(
                            "${selected.size} of ${candidates.size} selected",
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
            }
        },
        confirmButton = {
            TextButton(
                enabled = selected.isNotEmpty() && !busy,
                onClick = {
                    busy = true
                    error = null
                    scope.launch {
                        runCatching {
                                vm.api.api(
                                    "/api/workbench/archive",
                                    "POST",
                                    archiveRequestBody(selected.toList(), protectedIds),
                                )
                            }
                            .onSuccess { body ->
                                val titles = vm.sessions.associate { it.id to it.title }
                                results =
                                    body.rows("results").map { r ->
                                        ArchiveResult(
                                            titles[r.str("id")] ?: r.str("id"),
                                            r.optBoolean("archived"),
                                            r.str("reason"),
                                        )
                                    }
                                selected.clear()
                                vm.reload()
                            }
                            .onFailure { error = it.message ?: "Archive failed" }
                        busy = false
                    }
                },
            ) { Text("Archive ${selected.size} sessions") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Close") } },
    )
}