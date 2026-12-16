package pro.skinnyc.relay

import androidx.compose.foundation.layout.width

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.ui.draw.drawBehind
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

@Composable
fun StatusDot(tone: DotTone, modifier: Modifier = Modifier) {
    val color = when (tone) {
        DotTone.WAIT -> wb.amber
        DotTone.RUN -> wb.green
        DotTone.FAIL -> wb.red
        DotTone.IDLE -> wb.subtle
    }
    Box(
        modifier
            .size(8.dp)
            .clip(CircleShape)
            .background(color)
    )
}

@Composable
fun WorkspaceStatusBar(
    connected: Boolean,
    host: String,
    working: Int,
    modifier: Modifier = Modifier,
) {
    val lineColor = wb.line
    Row(
        modifier = modifier
            .fillMaxWidth()
            .background(wb.status)
            .drawBehind { drawRect(lineColor, size = androidx.compose.ui.geometry.Size(size.width, 1.dp.toPx())) }
            .height(24.dp)
            .padding(horizontal = 10.dp)
            .semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        val style = MaterialTheme.typography.labelSmall
        val color = wb.muted
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            StatusDot(if (connected) DotTone.RUN else DotTone.WAIT)
            Text(
                if (connected) "Connected" else "Reconnecting…",
                style = style,
                color = if (connected) wb.green else wb.amber,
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
    // Web .wb-project row: chevron, folder, name, count on the sidebar panel colour.
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 40.dp)
            .background(wb.panel)
            .clickable(onClick = onToggle)
            .semantics {
                contentDescription =
                    (if (collapsed) "Expand project " else "Collapse project ") + group.name
                stateDescription = if (collapsed) "Collapsed" else "Expanded"
            }
            .padding(start = 10.dp, end = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            if (collapsed) Icons.Outlined.ChevronRight else Icons.Outlined.ExpandMore,
            contentDescription = null,
            modifier = Modifier.size(18.dp),
            tint = wb.muted,
        )
        Icon(Icons.Outlined.Folder, null, Modifier.padding(start = 4.dp).size(16.dp), tint = wb.muted)
        Text(
            group.name,
            style = MaterialTheme.typography.bodyMedium,
            color = wb.text,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(start = 8.dp).weight(1f, fill = false),
        )
        StatusDot(tone, Modifier.padding(start = 8.dp))
        Text(
            group.host,
            style = MaterialTheme.typography.labelSmall,
            color = wb.subtle,
            maxLines = 1,
            modifier = Modifier.padding(start = 8.dp).weight(1f),
        )
        Text("${group.sessions.size}", style = MaterialTheme.typography.labelSmall, color = wb.muted)
    }
}
