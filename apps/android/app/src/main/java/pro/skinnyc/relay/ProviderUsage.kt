package pro.skinnyc.relay

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Speed
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONObject

data class UsageWindow(val label: String, val usedPercent: Double, val resetsAt: String, val detail: String)
data class UsageBalance(val label: String, val value: String)
data class UsageCard(
    val id: String,
    val name: String,
    val ok: Boolean,
    val plan: String,
    val windows: List<UsageWindow>,
    val balances: List<UsageBalance>,
    val error: String,
    val fetchedAt: String,
)

/** Parses `GET /api/provider-usage` ({providers: UsageCard[]}). */
fun parseProviderUsage(body: JSONObject): List<UsageCard> =
    body.rows("providers").map { p ->
        UsageCard(
            id = p.str("id"),
            name = p.str("name"),
            ok = p.optBoolean("ok"),
            plan = p.str("plan"),
            windows = p.rows("windows").map { UsageWindow(it.str("label"), it.optDouble("usedPercent", 0.0).takeIf { v -> v.isFinite() } ?: 0.0, it.str("resetsAt"), it.str("detail")) },
            balances = p.rows("balances").map { UsageBalance(it.str("label"), it.str("value")) },
            error = p.str("error"),
            fetchedAt = p.str("fetchedAt"),
        )
    }

/** Same wording as the web: "resets in 42m", "resets in 3h 5m", or a weekday after 48 hours. */
fun resetsIn(iso: String, nowMillis: Long, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault()): String {
    val at = runCatching { Instant.parse(iso) }.getOrNull() ?: return ""
    val ms = at.toEpochMilli() - nowMillis
    if (ms <= 0) return "resetting now"
    val m = (ms / 60000.0).roundToInt()
    if (m < 60) return "resets in ${m}m"
    val h = m / 60
    if (h < 48) return "resets in ${h}h ${m % 60}m"
    return "resets ${DateTimeFormatter.ofPattern("EEE, MMM d", locale).withZone(zone).format(at)}"
}

/** Bar tone: high at 90% and above, mid (warning) at 70% and above. */
fun usageTone(percent: Double): String = if (percent >= 90) "high" else if (percent >= 70) "mid" else "low"

/** Oldest fetch time across cards, shown as "Updated hh:mm". */
fun usageUpdatedAt(cards: List<UsageCard>): Instant? =
    cards.mapNotNull { runCatching { Instant.parse(it.fetchedAt) }.getOrNull() }.minOrNull()

/** Top-bar Usage button: account usage for the main providers, fetched by the gateway (web REQ-024). */
@Composable
fun ProviderUsageButton(vm: RelayModel) {
    var open by remember { mutableStateOf(false) }
    var forced by remember { mutableIntStateOf(0) }
    var cards by remember { mutableStateOf<List<UsageCard>?>(null) }
    var failed by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }
    LaunchedEffect(open, forced) {
        if (!open) return@LaunchedEffect
        while (true) {
            loading = true
            try {
                // Opening (or Refresh) asks the gateway to refetch anything older than 15 seconds.
                cards = parseProviderUsage(vm.api.api("/api/provider-usage?refresh=1"))
                failed = false
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                failed = true
            } finally { loading = false }
            delay(60000)
        }
    }
    Box {
        ActionIcon(Icons.Outlined.Speed, "Account usage") { open = true }
        DropdownMenu(open, { open = false }, Modifier.widthIn(min = 280.dp, max = 380.dp).heightIn(max = 560.dp)) {
            Column(Modifier.padding(horizontal = 14.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Account usage", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                    IconButton(onClick = { forced++ }, enabled = !loading, modifier = Modifier.size(48.dp)) {
                        if (loading) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                        else Icon(Icons.Outlined.Refresh, "Refresh usage", Modifier.size(18.dp))
                    }
                }
                if (failed && cards == null) UsageError("Relay could not load usage.")
                if (cards == null && loading) Text("Loading usage…", color = MaterialTheme.colorScheme.onSurfaceVariant)
                val now = System.currentTimeMillis()
                cards?.forEach { UsageCardView(it, now) }
                cards?.let { usageUpdatedAt(it) }?.let {
                    Text(
                        "Updated ${DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withZone(ZoneId.systemDefault()).format(it)}",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@Composable
private fun UsageError(text: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Outlined.WarningAmber, null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.error)
        Text(text, Modifier.padding(start = 6.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
    }
}

@Composable
private fun UsageCardView(card: UsageCard, now: Long) {
    Surface(
        shape = RoundedCornerShape(6.dp),
        color = MaterialTheme.colorScheme.surfaceVariant,
        modifier = Modifier.fillMaxWidth().semantics { contentDescription = card.name },
    ) {
        Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(card.name, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                if (card.plan.isNotBlank()) Text(card.plan, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (!card.ok) UsageError(card.error.ifBlank { "Could not read usage" })
            card.windows.forEach { w ->
                val pct = w.usedPercent.coerceIn(0.0, 100.0)
                Row {
                    Text(w.label, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                    Text("${w.usedPercent.roundToInt()}% used", style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold)
                }
                val color = when (usageTone(w.usedPercent)) {
                    "high" -> MaterialTheme.colorScheme.error
                    "mid" -> Color(0xFFD9A23A)
                    else -> MaterialTheme.colorScheme.primary
                }
                Box(
                    Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp))
                        .background(MaterialTheme.colorScheme.outlineVariant)
                        .semantics {
                            contentDescription = "${card.name} ${w.label}"
                            progressBarRangeInfo = ProgressBarRangeInfo(pct.toFloat(), 0f..100f)
                        },
                ) {
                    Box(Modifier.fillMaxWidth((pct / 100).toFloat()).fillMaxHeight().background(color))
                }
                if (w.detail.isNotBlank() || w.resetsAt.isNotBlank()) Row {
                    Text(w.detail, Modifier.weight(1f), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (w.resetsAt.isNotBlank()) Text(resetsIn(w.resetsAt, now), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            card.balances.forEach { b ->
                Row {
                    Text(b.label, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(b.value, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}
