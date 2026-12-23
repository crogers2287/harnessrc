package pro.skinnyc.relay

import android.annotation.SuppressLint
import android.graphics.Color
import android.view.MotionEvent
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import kotlinx.coroutines.delay
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

@Composable
fun TerminalPanel(vm: RelayModel, onHide: () -> Unit, modifier: Modifier = Modifier) {
    val session = vm.session ?: return
    val key = terminalContextKey(session)
    BackHandler(onBack = onHide)
    key(session.id, key, vm.terminalView) {
        TerminalBody(vm, session, key, onHide, modifier)
    }
}

@Composable
private fun TerminalBody(
    vm: RelayModel,
    session: Session,
    key: String?,
    onHide: () -> Unit,
    modifier: Modifier,
) {
    val configuration = LocalConfiguration.current
    val density = LocalDensity.current
    // The agent's prompts are often longer than a small panel.
    var fraction by rememberSaveable { mutableFloatStateOf(if (vm.terminalView == "agent") 0.6f else 0.4f) }
    val hostId = session.data.str("hostId")

    Column(
        modifier
            .fillMaxWidth()
            .height((configuration.screenHeightDp * fraction).dp)
            .background(MaterialTheme.colorScheme.surfaceContainer)
    ) {
        Box(
            Modifier
                .fillMaxWidth()
                .height(20.dp)
                .semantics { contentDescription = "Resize terminal" }
                .draggable(
                    orientation = Orientation.Vertical,
                    state = rememberDraggableState { dy ->
                        fraction =
                            (fraction - dy / with(density) { configuration.screenHeightDp.dp.toPx() })
                                .coerceIn(0.25f, 0.8f)
                    },
                ),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier
                    .width(32.dp)
                    .height(4.dp)
                    .background(
                        MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f),
                        RoundedCornerShape(2.dp),
                    )
            )
        }

        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("agent" to "Agent (${session.data.str("harness")})", "shell" to "Your shell").forEach { (view, label) ->
                FilterChip(selected = vm.terminalView == view, onClick = { vm.terminalView = view }, label = { Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis) }, modifier = Modifier.weight(1f).heightIn(min = 48.dp))
            }
        }

        if (key == null) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        "Terminal · ${session.title}",
                        style = MaterialTheme.typography.titleSmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        "$hostId · ${session.cwd}",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                ActionIcon(Icons.Outlined.Close, "Hide terminal", onClick = onHide)
            }
            Text(
                "Terminal unavailable: this session has no absolute working directory.",
                Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.error,
            )
            return@Column
        }

        TerminalSession(vm, session, key, vm.terminalView == "agent", onHide, density, Modifier.fillMaxWidth().weight(1f))
    }
}

@Composable
private fun TerminalSession(
    vm: RelayModel,
    session: Session,
    key: String,
    agent: Boolean,
    onHide: () -> Unit,
    density: Density,
    modifier: Modifier,
) {
    val context = LocalContext.current
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    val fontScale = density.fontScale
    var attempt by remember(session.id, key) { mutableIntStateOf(0) }
    var status by remember(session.id, key) { mutableStateOf("Checking…") }
    var errorMessage by remember(session.id, key) { mutableStateOf<String?>(null) }
    var canRetryProvision by remember(session.id, key) { mutableStateOf(false) }
    var control by remember(session.id, key) { mutableStateOf(true) }
    var takeover by remember(session.id, key) { mutableStateOf(false) }
    var live by remember(session.id, key) { mutableStateOf(false) }
    var refused by remember(session.id, key) { mutableStateOf<TerminalFrame.Refused?>(null) }
    val harness = session.data.str("harness")
    var ctrlArmed by remember(session.id, key) { mutableStateOf(false) }
    val webViewRef = remember(session.id, key) { AtomicReference<WebView?>(null) }
    val socketRef = remember(session.id, key) { AtomicReference<WebSocket?>(null) }
    val ready = remember(session.id, key) { AtomicBoolean(false) }
    val cols = remember(session.id, key) { AtomicInteger(80) }
    val rows = remember(session.id, key) { AtomicInteger(24) }
    val inputEpoch = remember(session.id, key) { AtomicInteger(0) }
    val sized = remember(session.id, key) { AtomicBoolean(false) }

    val bridge: TerminalBridge = remember(session.id, key) { TerminalBridge(ready, socketRef, cols, rows, sized, inputEpoch) }

    @SuppressLint("SetJavaScriptEnabled")
    fun buildWebView(): WebView = WebView(context).apply {
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
        // WRAP_CONTENT (the default) makes the page's 100% height resolve to its 0px content.
        layoutParams = android.view.ViewGroup.LayoutParams(android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT)
        settings.javaScriptEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.domStorageEnabled = false
        settings.setSupportZoom(false)
        setBackgroundColor(Color.TRANSPARENT)
        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context))
            .build()
        addJavascriptInterface(bridge as TerminalBridge, "RelayTerminal")
        webViewClient = object : WebViewClientCompat() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse =
                assetLoader.shouldInterceptRequest(request.url)
                    ?: WebResourceResponse(
                        "text/plain", "utf-8", 403, "Blocked", emptyMap(),
                        java.io.ByteArrayInputStream(ByteArray(0)),
                    )

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
            override fun onPageFinished(view: WebView, url: String) {
                view.evaluateJavascript("window.relayTheme($dark,${13 * fontScale})", null)
            }
        }
        setOnTouchListener { v, event ->
            if (event.action == MotionEvent.ACTION_DOWN) {
                v.requestFocus()
                evaluateJavascript("window.relayFocus()", null)
            }
            false
        }
        loadUrl("https://appassets.androidplatform.net/assets/terminal/index.html")
    }

    LaunchedEffect(session.id, key, attempt) {
        // One socket per context: drop any previous one before a manual retry/reconnect.
        ready.set(false)
        live = false
        refused = null
        socketRef.getAndSet(null)?.close(1000, null)
        status = "Checking…"
        errorMessage = null
        canRetryProvision = false
        val check = try {
            vm.api.api(terminalPath(session.id))
        } catch (e: Exception) {
            status = ""
            errorMessage = e.message
            return@LaunchedEffect
        }
        if (!check.optBoolean("available")) {
            status = ""
            errorMessage = check.optString("reason", "").ifBlank { "Terminal unavailable" }
            canRetryProvision = true
            return@LaunchedEffect
        }
        if (!agent) {
            status = "Starting shell…"
            try {
                vm.api.api(terminalPath(session.id), "POST", terminalProvisionBody(key))
            } catch (e: Exception) {
                status = ""
                errorMessage = e.message
                canRetryProvision = true
                return@LaunchedEffect
            }
        }
        canRetryProvision = false
        status = "Connecting…"
        // Wait for the page to report its fitted size (fallback 80x24 after 1.5 s).
        repeat(30) { if (!sized.get()) delay(50) }
        val listener = object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                if (socketRef.get() !== webSocket) return
                when (val frame = parseTerminalFrame(text)) {
                    TerminalFrame.Ready -> {
                        // Watchers may not type; the gateway ignores their input too.
                        ready.set(!agent || control)
                        live = true
                        status = when {
                            !agent -> "Connected"
                            control -> "Keys go to $harness"
                            else -> "Watching"
                        }
                        if (agent && !control) return
                        socketRef.get()?.send(terminalResizeMessage(cols.get(), rows.get()))
                    }
                    is TerminalFrame.Output -> {
                        val bytes = frame.bytes
                        val full = frame.full
                        val wv = webViewRef.get() ?: return
                        wv.post {
                            wv.evaluateJavascript(
                                "window.relayWrite(${JSONObject.quote(bytes)},$full)", null
                            )
                        }
                    }
                    is TerminalFrame.Refused -> refused = frame
                    null -> Unit
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (socketRef.get() !== webSocket) return
                ready.set(false)
                live = false
                if (agent && code == AGENT_PANE_TAKEN) {
                    // Keep watching; taking the keyboard back is the user's choice.
                    control = false
                    takeover = false
                    attempt++
                    return
                }
                status = ""
                errorMessage = reason.ifBlank { "Terminal disconnected" }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (socketRef.get() !== webSocket) return
                ready.set(false)
                live = false
                status = ""
                errorMessage = t.message?.ifBlank { "Terminal disconnected" } ?: "Terminal disconnected"
            }
        }
        val path =
            if (agent) agentPaneStreamPath(session.id, key, cols.get(), rows.get(), control, takeover)
            else terminalStreamPath(session.id, key, cols.get(), rows.get())
        socketRef.set(vm.api.websocket(path, listener))
    }

    DisposableEffect(session.id, key) {
        onDispose {
            ready.set(false)
            socketRef.getAndSet(null)?.close(1000, null)
        }
    }

    // Disarm the Ctrl highlight when the bridge receives the next input.
    LaunchedEffect(refused) {
        if (refused != null) {
            delay(10_000)
            refused = null
        }
    }

    LaunchedEffect(ctrlArmed) {
        if (!ctrlArmed) return@LaunchedEffect
        val start = inputEpoch.get()
        while (true) {
            delay(200)
            if (inputEpoch.get() > start) {
                ctrlArmed = false
                webViewRef.get()?.evaluateJavascript("window.relayCtrl(false)", null)
                break
            }
        }
    }

    val imeVisible = WindowInsets.ime.getBottom(density) > 0

    Column(modifier) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(
                    (if (agent) "Agent terminal · " else "Your shell · ") + session.title,
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    "${session.data.str("hostId")} · ${session.cwd}",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            // Errors are shown in full below with Retry/Reconnect; the header only shows progress.
            if (errorMessage == null && status.isNotEmpty())
                Text(
                    status,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = 160.dp).padding(end = 8.dp),
                )
            if (agent && live && !control)
                TextButton(onClick = { control = true; takeover = true; attempt++ }) { Text("Take control") }
            ActionIcon(Icons.Outlined.Close, "Hide terminal", onClick = onHide)
        }

        Box(Modifier.fillMaxWidth().weight(1f)) {
            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = { buildWebView().also { webViewRef.set(it) } },
                onRelease = {
                    webViewRef.set(null)
                    it.removeJavascriptInterface("RelayTerminal")
                    it.stopLoading()
                    it.destroy()
                },
            )
            val message = errorMessage
            if (message != null) {
                Column(
                    Modifier
                        .align(Alignment.BottomStart)
                        .fillMaxWidth()
                        .background(MaterialTheme.colorScheme.surfaceContainer)
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                ) {
                    Text(
                        message,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.error,
                    )
                    Button(onClick = { control = true; takeover = false; attempt++ }) {
                        Text(if (canRetryProvision) "Retry" else "Reconnect")
                    }
                }
            }
        }

        refused?.let { held ->
            Row(
                Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.errorContainer).padding(horizontal = 12.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    if (held.approval) "Not typed: a permission request is waiting, and a letter could approve it. Use the arrows, Enter or Esc, or answer the request in the chat."
                    else "Not typed: a prompt is open, and a letter could answer it.",
                    Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onErrorContainer,
                )
                if (!held.approval)
                    TextButton(onClick = { socketRef.get()?.send(agentTypeAnywayMessage()); refused = null }) { Text("Type anyway") }
            }
        }

        // The agent's prompts are answered with these keys, so they stay visible without the keyboard.
        if (if (agent) live && control else imeVisible) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surfaceContainerHigh)
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 4.dp, vertical = 2.dp),
                horizontalArrangement = Arrangement.SpaceEvenly,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                fun sendKey(s: String) {
                    webViewRef.get()?.evaluateJavascript("window.relayKey(${JSONObject.quote(s)})", null)
                }
                if (agent) TextButton(onClick = { sendKey("\u0001") }) { Text("View all (Ctrl+A)") }
                if (agent) TextButton(onClick = { sendKey("\r") }) { Text("Enter") }
                TextButton(onClick = { sendKey("\u001b") }) { Text("Esc") }
                TextButton(onClick = { sendKey("\t") }) { Text("Tab") }
                TextButton(
                    onClick = {
                        ctrlArmed = !ctrlArmed
                        webViewRef.get()?.evaluateJavascript("window.relayCtrl($ctrlArmed)", null)
                    },
                ) {
                    Text(
                        "Ctrl",
                        color = if (ctrlArmed) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                    )
                }
                TextButton(onClick = { sendKey("\u001b[A") }) { Text("↑") }
                TextButton(onClick = { sendKey("\u001b[B") }) { Text("↓") }
                TextButton(onClick = { sendKey("\u001b[D") }) { Text("←") }
                TextButton(onClick = { sendKey("\u001b[C") }) { Text("→") }
                if (agent) TextButton(onClick = { sendKey("\u001b[5~") }) { Text("PgUp") }
                if (agent) TextButton(onClick = { sendKey("\u001b[6~") }) { Text("PgDn") }
            }
        }
    }
}
/** The only object exposed to the terminal page: input and resize, nothing else. */
private class TerminalBridge(
    private val ready: AtomicBoolean,
    private val socketRef: AtomicReference<WebSocket?>,
    private val cols: AtomicInteger,
    private val rows: AtomicInteger,
    private val sized: AtomicBoolean,
    private val inputEpoch: AtomicInteger,
) {
    @JavascriptInterface
    fun input(b64: String) {
        inputEpoch.incrementAndGet()
        if (!ready.get()) return
        val bytes = try {
            android.util.Base64.decode(b64, android.util.Base64.NO_WRAP)
        } catch (_: IllegalArgumentException) {
            return
        }
        terminalInputMessages(bytes).forEach { socketRef.get()?.send(it) }
    }

    @JavascriptInterface
    fun resize(c: Int, r: Int) {
        cols.set(c)
        rows.set(r)
        sized.set(true)
        if (ready.get()) socketRef.get()?.send(terminalResizeMessage(c, r))
    }
}
