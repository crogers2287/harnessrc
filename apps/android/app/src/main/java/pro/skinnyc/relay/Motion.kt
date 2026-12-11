package pro.skinnyc.relay

import android.provider.Settings
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.slideInVertically
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.animation.animateContentSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp

/** Material 3 emphasized-decelerate, as in Pimote's row enter motion. */
val EmphasizedDecelerate = CubicBezierEasing(0.05f, 0.7f, 0.1f, 1f)

/** True when the system "Remove animations" setting (animator duration scale 0) is on. */
@Composable
fun rememberReducedMotion(): Boolean {
    val context = LocalContext.current
    return remember(context) {
        runCatching { Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }
            .getOrDefault(false)
    }
}

/** Fades and slides [content] up 8dp once when [animate] is true at first composition. */
@Composable
fun EnterOnce(animate: Boolean, content: @Composable () -> Unit) {
    val reduced = rememberReducedMotion()
    val state = remember { MutableTransitionState(!animate || reduced).apply { targetState = true } }
    val rise = with(LocalDensity.current) { 8.dp.roundToPx() }
    AnimatedVisibility(
        visibleState = state,
        enter = fadeIn(tween(180, easing = EmphasizedDecelerate)) +
            slideInVertically(tween(180, easing = EmphasizedDecelerate)) { rise },
        exit = ExitTransition.None,
    ) { content() }
}

/** Remembers which rows a conversation has already shown so only genuinely new ones animate. */
class SeenRows {
    var hydratedAt = 0L
    var maxSequence = Long.MIN_VALUE
    val streamingItems = HashSet<String>()

    /** Rows at first load (and for a moment after, while the cache and network settle) do not animate. */
    fun fresh(row: ChatRow, now: Long): Boolean =
        hydratedAt != 0L && now - hydratedAt > 1500 && row.sequence > maxSequence && !row.user &&
            !(row.kind == "assistant.message" && row.event.item in streamingItems)

    fun record(rows: List<ChatRow>, now: Long) {
        if (rows.isEmpty()) return
        if (hydratedAt == 0L) hydratedAt = now
        maxSequence = maxOf(maxSequence, rows.last().sequence)
        rows.asReversed().asSequence().take(8).filter { it.streaming }.forEach { streamingItems.add(it.event.item) }
    }
}

/** Disclosure rows grow and shrink smoothly unless the system removes animations. */
fun Modifier.expandMotion(): Modifier = composed {
    if (rememberReducedMotion()) this else animateContentSize(androidx.compose.animation.core.spring(stiffness = androidx.compose.animation.core.Spring.StiffnessMediumLow))
}
