package pro.skinnyc.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import org.json.JSONObject

/** Options matching a picker query by name, id or description (web REQ-025 combobox). */
fun filterChoices(options: List<JSONObject>, query: String): List<JSONObject> {
    val q = query.trim()
    if (q.isEmpty()) return options
    return options.filter { listOf(it.str("name"), it.str("id"), it.str("description")).any { v -> v.contains(q, true) } }
}

/** The free-text value a combobox offers, or null when it already matches an option. */
fun customChoice(options: List<JSONObject>, query: String): String? =
    query.trim().takeIf { it.isNotEmpty() && options.none { o -> o.str("id") == it } }

/** One menu row: name, muted description and a check for the selected value. */
@Composable
fun ChoiceMenuItem(name: String, description: String, selected: Boolean, enabled: Boolean = true, onClick: () -> Unit) {
    DropdownMenuItem(
        text = {
            Column(Modifier.padding(vertical = 4.dp)) {
                Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (description.isNotBlank())
                    Text(
                        description,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
            }
        },
        trailingIcon = {
            if (selected) Icon(Icons.Outlined.Check, "Selected", tint = MaterialTheme.colorScheme.primary)
            else Spacer(Modifier.size(24.dp))
        },
        enabled = enabled,
        onClick = onClick,
        modifier = Modifier.heightIn(min = 48.dp),
    )
}

/**
 * A labelled picker that opens a small anchored menu instead of a full-height sheet.
 * Long lists get a search field; with [allowCustom] the search doubles as free text (model IDs).
 */
@Composable
fun ChoiceField(
    label: String,
    options: List<JSONObject>,
    selected: String,
    allowCustom: Boolean = false,
    onSelect: (String) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    val current = options.find { it.str("id") == selected }
    val searchable = allowCustom || options.size > 6
    Column(Modifier.fillMaxWidth()) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Box {
            Surface(
                onClick = { query = ""; expanded = true },
                shape = RoundedCornerShape(6.dp),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                color = MaterialTheme.colorScheme.surface,
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
                    .semantics { contentDescription = "$label: ${current?.str("name") ?: selected.ifBlank { "not chosen" }}" },
            ) {
                Row(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(
                            current?.str("name") ?: selected.ifBlank { "Choose ${label.lowercase()}" },
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        current?.str("description")?.takeIf { it.isNotBlank() }?.let {
                            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                    Icon(Icons.Outlined.ExpandMore, null, Modifier.rotate(if (expanded) 180f else 0f), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            DropdownMenu(
                expanded = expanded,
                onDismissRequest = { expanded = false },
                modifier = Modifier.widthIn(min = 260.dp, max = 420.dp).heightIn(max = 440.dp),
            ) {
                if (searchable)
                    OutlinedTextField(
                        query,
                        { query = it },
                        placeholder = { Text(if (allowCustom) "Search or type an ID" else "Search") },
                        leadingIcon = { Icon(Icons.Outlined.Search, null) },
                        singleLine = true,
                        shape = RoundedCornerShape(6.dp),
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                val filtered = filterChoices(options, query)
                filtered.forEach { option ->
                    ChoiceMenuItem(
                        option.str("name").ifBlank { option.str("id") },
                        option.str("description"),
                        option.str("id") == selected,
                        enabled = !option.optBoolean("unavailable"),
                    ) {
                        onSelect(option.str("id"))
                        expanded = false
                    }
                }
                val custom = if (allowCustom) customChoice(options, query) else null
                if (custom != null)
                    DropdownMenuItem(
                        text = { Text("Use “$custom”", maxLines = 1, overflow = TextOverflow.Ellipsis) },
                        leadingIcon = { Icon(Icons.Outlined.Edit, null) },
                        onClick = { onSelect(custom); expanded = false },
                        modifier = Modifier.heightIn(min = 48.dp),
                    )
                if (filtered.isEmpty() && custom == null)
                    Text("No matches", Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}
