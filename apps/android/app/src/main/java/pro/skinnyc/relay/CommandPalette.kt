package pro.skinnyc.relay

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.*
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

data class PaletteAction(val label: String, val enabled: Boolean = true, val run: () -> Unit)

data class PaletteItem(val id: String, val label: String, val detail: String, val enabled: Boolean)

fun paletteItems(query: String, actions: List<PaletteAction>, sessions: List<Session>): List<PaletteItem> {
    val actionItems = actions.filter { paletteMatches(query, it.label) }
        .map { PaletteItem("action:" + it.label, it.label, "Command", it.enabled) }
    val sessionItems = sessions.filter { session ->
        paletteMatches(
            query,
            listOf(session.title, session.data.str("hostId"), session.cwd, session.agent, session.model)
                .joinToString(" "),
        )
    }.take(80).map { session ->
        val hostId = session.data.str("hostId")
        PaletteItem(session.id, session.title, "$hostId · ${session.cwd}", true)
    }
    return actionItems + sessionItems
}

@Composable
fun CommandPalette(
    sessions: List<Session>,
    actions: List<PaletteAction>,
    onChooseSession: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var query by remember { mutableStateOf("") }
    val items = paletteItems(query, actions, sessions)
    var highlighted by remember { mutableIntStateOf(0) }
    LaunchedEffect(query) { highlighted = 0 }
    val safeHighlight = if (items.isEmpty()) 0 else highlighted.coerceIn(0, items.lastIndex)
    val listState = rememberLazyListState()
    val fr = remember { FocusRequester() }
    LaunchedEffect(Unit) { fr.requestFocus() }
    LaunchedEffect(safeHighlight) { listState.animateScrollToItem(safeHighlight) }

    fun choose(item: PaletteItem?) {
        val target = item ?: items.getOrNull(safeHighlight) ?: return
        if (target.id.startsWith("action:")) {
            val action = actions.firstOrNull { it.label == target.id.removePrefix("action:") }
            if (action != null && action.enabled) {
                onDismiss()
                action.run()
            }
        } else {
            onDismiss()
            onChooseSession(target.id)
        }
    }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize()) {
            Column(
                Modifier
                    .statusBarsPadding()
                    .navigationBarsPadding()
                    .imePadding()
                    .onPreviewKeyEvent { event ->
                        if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                        when (event.key) {
                            Key.DirectionDown -> {
                                highlighted = (safeHighlight + 1).coerceIn(0, (items.size - 1).coerceAtLeast(0))
                                true
                            }
                            Key.DirectionUp -> {
                                highlighted = (safeHighlight - 1).coerceIn(0, (items.size - 1).coerceAtLeast(0))
                                true
                            }
                            Key.Enter, Key.NumPadEnter -> {
                                choose(null)
                                true
                            }
                            Key.Escape -> {
                                onDismiss()
                                true
                            }
                            else -> false
                        }
                    },
            ) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    OutlinedTextField(
                        value = query,
                        onValueChange = { query = it },
                        modifier = Modifier.weight(1f).focusRequester(fr),
                        singleLine = true,
                        placeholder = { Text("Search commands and sessions") },
                        leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Go),
                        keyboardActions = KeyboardActions(onGo = { choose(null) }),
                    )
                    IconButton(onClick = onDismiss) {
                        Icon(Icons.Filled.Close, contentDescription = "Close command palette")
                    }
                }
                if (items.isEmpty()) {
                    Text("No matching commands or sessions", Modifier.padding(24.dp))
                } else {
                    LazyColumn(state = listState, modifier = Modifier.fillMaxWidth().weight(1f)) {
                        itemsIndexed(items, key = { _, item -> item.id }) { index, item ->
                            val selected = index == safeHighlight
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 56.dp)
                                    .background(
                                        if (selected) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent,
                                    )
                                    .graphicsLayer { alpha = if (item.enabled) 1f else 0.38f }
                                    .clickable(enabled = item.enabled) { choose(item) }
                                    .padding(horizontal = 16.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(item.label, style = MaterialTheme.typography.bodyLarge)
                                    Text(
                                        if (item.enabled) item.detail else "${item.detail} · Unavailable",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}