package pro.skinnyc.relay

import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.width

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsPropertyReceiver
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

@Composable
fun StatusDot(tone: DotTone, modifier: Modifier = Modifier) {
    val color = when (tone) {
        DotTone.WAIT -> Color(0xFFD29922)
        DotTone.RUN -> Color(0xFF3FB950)
        DotTone.FAIL -> Color(0xFFE5534B)
        DotTone.IDLE -> MaterialTheme.colorScheme.outline
    }
    Box(
        modifier
            .size(8.dp)
            .clip(CircleShape)
            .background(color)
    )
}

private fun SemanticsPropertyReceiver.setTabSelected(value: Boolean) {
    selected = value
}

@Composable
fun OpenSessionTabs(
    sessions: List<Session>,
    ids: List<String>,
    selected: String,
    onSelect: (String) -> Unit,
    onClose: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val byId = sessions.associateBy { it.id }
    val visible = ids.mapNotNull { byId[it] }
    val listState = rememberLazyListState()
    LaunchedEffect(selected, visible) {
        val index = visible.indexOfFirst { it.id == selected }
        if (index >= 0) listState.animateScrollToItem(index)
    }
    Column(modifier.background(MaterialTheme.colorScheme.surface)) {
        LazyRow(state = listState) {
            items(visible.size) { i ->
                val s = visible[i]
                val isSelected = s.id == selected
                // Intrinsic width so the selected underline spans the tab inside the unbounded LazyRow.
                Column(Modifier.width(IntrinsicSize.Max)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .height(48.dp)
                            .clickable { onSelect(s.id) }
                            .padding(start = 12.dp)
                            .semantics {
                                setTabSelected(isSelected)
                                role = Role.Tab
                            },
                    ) {
                        StatusDot(dotTone(s))
                        Text(
                            "${projectName(s)} / ${s.title}",
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier
                                .padding(start = 8.dp)
                                .widthIn(max = 220.dp),
                            style = MaterialTheme.typography.labelLarge,
                            color = if (isSelected) {
                                MaterialTheme.colorScheme.onSurface
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            },
                        )
                        IconButton(
                            onClick = { onClose(s.id) },
                            modifier = Modifier.size(40.dp),
                        ) {
                            Icon(
                                Icons.Outlined.Close,
                                contentDescription = "Close tab ${s.title}",
                                modifier = Modifier.size(18.dp),
                            )
                        }
                    }
                    if (isSelected) {
                        Box(
                            Modifier
                                .fillMaxWidth()
                                .height(2.dp)
                                .background(MaterialTheme.colorScheme.primary)
                        )
                    }
                }
            }
        }
        HorizontalDivider(thickness = 1.dp)
    }
}

@Composable
fun WorkspaceStatusBar(
    connected: Boolean,
    host: String,
    working: Int,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .height(24.dp)
            .background(MaterialTheme.colorScheme.surfaceContainer)
            .padding(horizontal = 12.dp)
            .semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        val style = MaterialTheme.typography.labelSmall
        val color = MaterialTheme.colorScheme.onSurfaceVariant
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            StatusDot(if (connected) DotTone.RUN else DotTone.WAIT)
            Text(
                if (connected) "Connected" else "Reconnecting…",
                style = style,
                color = color,
            )
        }
        if (host.isNotBlank()) {
            Text(host, style = style, color = color)
        }
        Text(
            if (working == 1) "1 agent working" else "$working agents working",
            style = style,
            color = color,
        )
    }
}

@Composable
fun ProjectHeader(
    group: ProjectGroup,
    collapsed: Boolean,
    onToggle: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val urgency = mapOf(
        DotTone.WAIT to 0,
        DotTone.RUN to 1,
        DotTone.IDLE to 2,
        DotTone.FAIL to 3,
    )
    val tone = group.sessions
        .map { dotTone(it) }
        .minByOrNull { urgency.getValue(it) }
        ?: DotTone.IDLE
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .background(MaterialTheme.colorScheme.surfaceContainer)
            .clickable(onClick = onToggle)
            .semantics {
                contentDescription =
                    (if (collapsed) "Expand project " else "Collapse project ") + group.name
                stateDescription = if (collapsed) "Collapsed" else "Expanded"
            }
            .padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            if (collapsed) Icons.Outlined.ChevronRight else Icons.Outlined.ExpandMore,
            contentDescription = null,
        )
        StatusDot(tone, Modifier.padding(start = 4.dp))
        Column(
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = 8.dp),
        ) {
            Text(
                group.name,
                style = MaterialTheme.typography.titleSmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                group.host + " · " + group.cwd,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Text("${group.sessions.size}", style = MaterialTheme.typography.labelMedium)
    }
}