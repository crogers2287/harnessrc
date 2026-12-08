package pro.skinnyc.relay

import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ArrowUpward
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private data class WorkbenchEntry(val name: String, val kind: String)

@Composable
fun WorkbenchFilesTab(vm: RelayModel, modifier: Modifier = Modifier) {
    val session = vm.session ?: return Text("No session selected", modifier = modifier)
    val key =
        terminalContextKey(session)
            ?: return Text(
                "Files are unavailable: this session has no absolute working directory.",
                modifier = modifier,
            )
    var relative by rememberSaveable(vm.selected) { mutableStateOf("") }
    var entries by remember { mutableStateOf(listOf<WorkbenchEntry>()) }
    var error by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(false) }
    var reload by remember { mutableStateOf(0) }
    var opening by remember { mutableStateOf<String?>(null) }
    var preview by remember { mutableStateOf<Pair<String, String>?>(null) }
    var uploadNote by remember { mutableStateOf("") }

    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val gallery = LocalGallery.current
    val saveFile = LocalFileSaver.current

    LaunchedEffect(vm.selected, relative, reload) {
        loading = true
        error = ""
        try {
            val result = vm.api.api(WorkbenchPaths.files(session.id, relative, key))
            entries = result.rows("entries").map { WorkbenchEntry(it.str("name"), it.str("kind")) }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            error = e.message ?: "Could not list files"
        } finally {
            loading = false
        }
    }

    fun openFile(name: String) {
        val rel = childRelative(relative, name)
        val path = WorkbenchPaths.file(session.id, rel, key)
        if (isImageName(name)) {
            gallery?.invoke("workspace:$rel", GalleryImage("workspace:$rel", path, name, name))
            return
        }
        opening = rel
        scope.launch {
            try {
                val bytes = vm.api.bytes(path)
                if (looksLikeText(bytes)) preview = name to bytes.toString(Charsets.UTF_8)
                else saveFile(path, name)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                error = e.message ?: "Could not open $name"
            } finally {
                opening = null
            }
        }
    }

    val picker =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            if (uri == null) return@rememberLauncherForActivityResult
            error = ""
            uploadNote = ""
            scope.launch {
                try {
                    val name =
                        withContext(Dispatchers.IO) {
                            val raw =
                                context.contentResolver
                                    .query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                                    ?.use { if (it.moveToFirst()) it.getString(0) else null }
                                    ?: "upload"
                            val clean = raw.substringAfterLast('/').substringAfterLast('\\')
                            require(clean.isNotBlank() && clean != "." && clean != "..") { "Invalid file name" }
                            clean
                        }
                    val bytes =
                        withContext(Dispatchers.IO) {
                            val stream =
                                context.contentResolver.openInputStream(uri) ?: error("Could not read the selected file")
                            stream.use { input ->
                                val output = java.io.ByteArrayOutputStream()
                                val buffer = ByteArray(16384)
                                while (true) {
                                    val n = input.read(buffer)
                                    if (n < 0) break
                                    if (output.size() + n > MAX_WORKBENCH_UPLOAD) error("File is larger than 20 MB")
                                    output.write(buffer, 0, n)
                                }
                                output.toByteArray()
                            }
                        }
                    vm.api.binary(WorkbenchPaths.file(session.id, childRelative(relative, name), key), bytes)
                    uploadNote = "Uploaded $name"
                    reload++
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    error = e.message ?: "Upload failed"
                }
            }
        }

    Column(modifier.padding(horizontal = 12.dp)) {
        Text(
            session.data.str("hostId") + " · " + session.cwd + if (relative.isNotEmpty()) "/$relative" else "",
            style = MaterialTheme.typography.labelMedium,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        Row(verticalAlignment = Alignment.CenterVertically) {
            ActionIcon(Icons.Outlined.ArrowUpward, "Parent folder", enabled = relative.isNotEmpty()) {
                relative = parentRelative(relative)
            }
            ActionIcon(Icons.Outlined.Refresh, "Refresh files") { reload++ }
            Spacer(Modifier.weight(1f))
            TextButton(onClick = { picker.launch(arrayOf("*/*")) }) { Text("Upload new file") }
        }
        if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (error.isNotEmpty())
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(error, color = MaterialTheme.colorScheme.error, modifier = Modifier.weight(1f))
                TextButton(onClick = { reload++ }) { Text("Retry") }
            }
        if (uploadNote.isNotEmpty()) Text(uploadNote, style = MaterialTheme.typography.bodySmall)
        LazyColumn(Modifier.fillMaxWidth().weight(1f)) {
            items(entries) { entry ->
                val rel = childRelative(relative, entry.name)
                val supported = entry.kind != "unsupported"
                Row(
                    Modifier.fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .then(
                            when (entry.kind) {
                                "directory" -> Modifier.clickable { relative = rel }
                                "file" -> Modifier.clickable { openFile(entry.name) }
                                else -> Modifier
                            }
                        )
                        .padding(horizontal = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    val tint =
                        if (supported) MaterialTheme.colorScheme.onSurfaceVariant
                        else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.38f)
                    Icon(
                        when (entry.kind) {
                            "directory" -> Icons.Outlined.Folder
                            else -> if (isImageName(entry.name)) Icons.Outlined.Image else Icons.Outlined.Description
                        },
                        null,
                        tint = tint,
                    )
                    Text(
                        entry.name,
                        Modifier.weight(1f).padding(horizontal = 12.dp),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        color = if (supported) Color.Unspecified else tint,
                    )
                    if (opening == rel) {
                        CircularProgressIndicator(Modifier.size(18.dp).padding(start = 8.dp), strokeWidth = 2.dp)
                    } else if (entry.kind == "file") {
                        ActionIcon(Icons.Outlined.Download, "Save ${entry.name}") {
                            saveFile(WorkbenchPaths.file(session.id, rel, key), entry.name)
                        }
                    }
                }
            }
        }
    }

    preview?.let { (name, text) ->
        AlertDialog(
            onDismissRequest = { preview = null },
            title = { Text(name) },
            text = {
                SelectionContainer {
                    Column(
                        Modifier.heightIn(max = 480.dp)
                            .verticalScroll(rememberScrollState())
                            .horizontalScroll(rememberScrollState())
                    ) {
                        Text(text, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        saveFile(WorkbenchPaths.file(session.id, childRelative(relative, name), key), name)
                    }
                ) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { preview = null }) { Text("Close") } },
        )
    }
}