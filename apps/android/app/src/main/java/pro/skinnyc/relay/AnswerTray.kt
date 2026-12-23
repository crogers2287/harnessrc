package pro.skinnyc.relay

import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.HelpOutline
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import java.time.Instant
import kotlinx.coroutines.delay
import org.json.JSONObject

fun actionableRequest(request: JSONObject, now: Long): Boolean =
    request.str("status") in listOf("pending", "responding", "uncertain") &&
        runCatching { Instant.parse(request.str("expiresAt")).toEpochMilli() > now }.getOrDefault(false)

/** Everything the agent sent with a permission request, so nothing is approved unseen. */
fun approvalContextText(metadata: JSONObject): String {
    val top = metadata.str("command")
    val input = metadata.optJSONObject("input")
    if (top.isNotBlank() || input == null) return top
    val command = input.opt("command") as? String ?: return if (input.length() == 0) "" else input.toString(2)
    val rest = JSONObject(input.toString()).apply { remove("command") }
    return if (rest.length() == 0) command else "$command\n\n${rest.toString(2)}"
}

@Composable
fun currentRequests(vm: RelayModel): List<JSONObject> {
    val now = rememberClockUntil(vm.interactions.map { it.str("expiresAt") })
    return vm.interactions.filter { actionableRequest(it, now) }
}

/**
 * The current time, re-read only when one of [deadlines] (ISO instants) passes, instead of a
 * once-a-second clock that recomposes every card.
 */
@Composable
fun rememberClockUntil(deadlines: List<String>): Long {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    val times = remember(deadlines) { deadlines.mapNotNull { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } }
    LaunchedEffect(times, now) {
        val next = times.filter { it > now }.minOrNull() ?: return@LaunchedEffect
        delay((next - System.currentTimeMillis()).coerceAtLeast(0) + 50)
        now = System.currentTimeMillis()
    }
    return now
}

@Composable
fun AnswerTray(vm: RelayModel, open: () -> Unit) {
    val requests = currentRequests(vm)
    if (requests.isNotEmpty()) OutlinedButton(onClick = open, modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp).heightIn(min = 56.dp)) {
        Icon(Icons.Outlined.HelpOutline, null)
        Text("Needs your answer · ${requests.size}", Modifier.weight(1f).padding(horizontal = 12.dp))
        Icon(Icons.Outlined.ChevronRight, null)
    }
}

@Composable
fun QuestionsScreen(vm: RelayModel, back: () -> Unit) {
    val requests = currentRequests(vm)
    Page("Needs your answer", back) {
        if (requests.isEmpty()) Text("No unanswered requests. You’re all caught up.")
        requests.forEach { request -> key(request.str("id")) { QuestionCard(vm, request) } }
    }
}
