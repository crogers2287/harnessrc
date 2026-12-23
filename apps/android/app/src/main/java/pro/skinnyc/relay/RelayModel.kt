package pro.skinnyc.relay

import android.app.Application
import android.net.Uri
import android.provider.OpenableColumns
import androidx.compose.runtime.*
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import java.io.File
import java.net.URLEncoder
import java.util.UUID
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import okhttp3.*
import org.json.JSONArray
import org.json.JSONObject

class RelayModel @JvmOverloads constructor(application: Application, private val selectionKey: String = "session") : AndroidViewModel(application) {
    private val prefs = application.getSharedPreferences("relay", 0)
    /** Which terminal is open under the chat: "agent", "shell", or none. */
    var terminalView by mutableStateOf<String?>(null)
    var colorMode by mutableStateOf(prefs.getString("colorMode", "system") ?: "system")
        private set
    var accentTheme by mutableStateOf(prefs.getString("accentTheme", "teal") ?: "teal")
        private set

    var textScale by mutableStateOf(prefs.getFloat("textScale", 1f))
        private set
    var compactSpacing by mutableStateOf(prefs.getBoolean("compactSpacing", false))
        private set
    var activityDetail by mutableStateOf(prefs.getString("activityDetail", "grouped") ?: "grouped")
        private set
    var haptics by mutableStateOf(prefs.getBoolean("haptics", true))
        private set
    var groupByDir by mutableStateOf(prefs.getBoolean("groupByDir", true))
        private set
    fun updateGroupByDir(value: Boolean) {
        groupByDir = value
        prefs.edit().putBoolean("groupByDir", value).apply()
    }
    fun updateReading(scale: Float = textScale, compact: Boolean = compactSpacing, activity: String = activityDetail, tactile: Boolean = haptics) {
        textScale = scale.coerceIn(1f, 1.3f)
        compactSpacing = compact
        activityDetail = if (activity in setOf("responses", "grouped", "everything")) activity else "grouped"
        haptics = tactile
        prefs.edit().putFloat("textScale", textScale).putBoolean("compactSpacing", compactSpacing).putString("activityDetail", activityDetail).putBoolean("haptics", haptics).apply()
    }

    fun updateColorMode(value: String) {
        if (value !in setOf("system", "light", "dark", "amoled")) return
        colorMode = value
        prefs.edit().putString("colorMode", value).apply()
    }

    fun updateAccentTheme(value: String) {
        if (value !in setOf("teal", "blue", "violet", "amber")) return
        accentTheme = value
        prefs.edit().putString("accentTheme", value).apply()
    }
    val api = RelayApi(prefs.getString("endpoint", RelayApi.DEFAULT_ENDPOINT)!!, prefs.getString("tailnetIp", "")!!)
    var configured by mutableStateOf(api.base.isNotBlank())
        private set
    val gatewayName get() = Uri.parse(api.base).host.orEmpty()
    var sessions by mutableStateOf(listOf<Session>())
        private set

    var selected by mutableStateOf(prefs.getString(selectionKey, "")!!)
        private set

    var lastOpenedAt by mutableStateOf(readLastOpened())
        private set

    /** Sessions opened this run as workspace tabs (web parity); persisted, capped, pruned against the session list. */
    var openTabs by mutableStateOf(OpenTabs.decode(prefs.getString("openTabs", null)))
        private set

    /** True when a session has an unsent draft, attachments or an outgoing message (web: protected from cleanup). */
    fun hasDraft(id: String): Boolean {
        if (id == selected) return draft.isNotBlank() || attachments.isNotEmpty() || outgoing != null
        val saved = runCatching { JSONObject(prefs.getString("draft:${api.base}:$id", "{}")!!) }.getOrElse { return true }
        return saved.optString("text").isNotBlank() || (saved.optJSONArray("attachments")?.length() ?: 0) > 0 || saved.has("outgoing") && !saved.isNull("outgoing")
    }

    fun updateOpenTabs(ids: List<String>) {
        if (ids == openTabs) return
        openTabs = ids
        prefs.edit().putString("openTabs", OpenTabs.encode(ids)).apply()
    }

    private fun readLastOpened(): Map<String, Long> = runCatching {
        val value = JSONObject(prefs.getString("session-opened", "{}")!!)
        value.keys().asSequence().associateWith { value.optLong(it) }
    }.getOrDefault(emptyMap())

    private fun markOpened(id: String) {
        if (id.isBlank()) return
        val updated = (lastOpenedAt + (id to System.currentTimeMillis()))
            .entries.sortedByDescending { it.value }.take(500).associate { it.key to it.value }
        lastOpenedAt = updated
        prefs.edit().putString(
            "session-opened",
            JSONObject().apply { updated.forEach { (key, timestamp) -> put(key, timestamp) } }.toString(),
        ).apply()
    }

    val session
        get() = sessions.find { it.id == selected }

    var slashCommands by mutableStateOf(slashShortcuts)
        private set
    var goal by mutableStateOf<JSONObject?>(null)
        private set
    var goalError by mutableStateOf("")
        private set
    var goalLoading by mutableStateOf(false)
        private set
    private var goalJob: Job? = null
    fun refreshGoal() {
        val id = selected
        if (goalJob?.isActive == true) return
        goalJob = viewModelScope.launch {
            goalLoading = goal == null
            try {
                val result = api.api("/api/sessions/$id/goal")
                if (selected == id) { goal = result; goalError = "" }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (selected == id) goalError = friendly(e)
            } finally { if (selected == id) goalLoading = false }
        }
    }

    var plan by mutableStateOf<JSONObject?>(null)
    var terminalOutput by mutableStateOf("")
        private set
    /**
     * The selected conversation, reduced off the main thread. Frames are parsed on the socket
     * thread; merging, row building, gallery and active-tool tracking run on one serial
     * background dispatcher and publish an immutable snapshot per batch.
     */
    private val chatState = MutableStateFlow(ChatSnapshot.EMPTY)
    val chat: StateFlow<ChatSnapshot> = chatState
    val events: List<ChatEvent>
        get() = chatState.value.takeIf { it.sessionId == selected }?.events ?: emptyList()

    private sealed interface ChatOp {
        class Reset(val session: String) : ChatOp
        class Merge(
            val session: String,
            val events: List<ChatEvent>,
            val preferExisting: Boolean = false,
            val reply: CompletableDeferred<ChatSnapshot>? = null,
        ) : ChatOp
    }
    @OptIn(ExperimentalCoroutinesApi::class)
    private val chatScope = CoroutineScope(SupervisorJob() + Dispatchers.Default.limitedParallelism(1))
    private val chatOps = Channel<ChatOp>(Channel.UNLIMITED)
    private val reducer = ConversationReducer()

    init {
        chatScope.launch {
            val replies = mutableListOf<CompletableDeferred<ChatSnapshot>>()
            for (first in chatOps) {
                var op: ChatOp? = first
                var echo = false
                // Drain whatever arrived meanwhile so a token burst publishes once.
                while (op != null) {
                    when (op) {
                        is ChatOp.Reset -> reducer.reset(op.session)
                        is ChatOp.Merge -> {
                            if (op.session == reducer.sessionId) {
                                reducer.merge(op.events, op.preferExisting)
                                if (op.reply == null && op.events.any { it.kind == "user.message" }) echo = true
                            }
                            op.reply?.let(replies::add)
                        }
                    }
                    op = chatOps.tryReceive().getOrNull()
                }
                val snapshot = reducer.snapshot()
                chatState.value = snapshot
                replies.forEach { it.complete(snapshot) }
                replies.clear()
                if (echo) viewModelScope.launch { reconcileOutgoingEcho(snapshot.sessionId) }
            }
        }
    }

    init {
        resetConversation(selected)
    }

    private fun resetConversation(id: String) {
        chatOps.trySend(ChatOp.Reset(id))
    }

    private suspend fun mergeConversation(id: String, rows: List<ChatEvent>, preferExisting: Boolean = false): ChatSnapshot {
        val reply = CompletableDeferred<ChatSnapshot>()
        chatOps.trySend(ChatOp.Merge(id, rows, preferExisting, reply))
        return reply.await()
    }

    var interactions by mutableStateOf(listOf<JSONObject>())
        private set

    var tasks by mutableStateOf(listOf<JSONObject>())
        private set

    private var draftRevision = 0L
    var draft by mutableStateOf("")
        private set

    var attachments by mutableStateOf(listOf<JSONObject>())
        private set

    var outgoing by mutableStateOf<JSONObject?>(null)
        private set

    var connected by mutableStateOf(false)
        private set

    var loading by mutableStateOf(true)
        private set

    var uploading by mutableStateOf(0)
        private set

    var sending by mutableStateOf(false)
        private set

    var working by mutableStateOf(false)
        private set

    var error by mutableStateOf("")
    var notice by mutableStateOf("")
    var hasOlder by mutableStateOf(false)
        private set

    var voiceEnabled by mutableStateOf(false)
        private set

    var transcribing by mutableStateOf(false)
        private set

    var voiceOriginal by mutableStateOf("")
        private set

    private val uploadSlots = kotlinx.coroutines.sync.Semaphore(2)
    private var socket: WebSocket? = null
    @Volatile private var lastMessage = 0L
    private var lastEventFrame = 0L
    private var lastHistoryRead = 0L
    private var foreground = false
    private var retry: Job? = null
    private var refresh: Job? = null
    private var terminalPoll: Job? = null
    private var conversationPoll: Job? = null
    private var voiceJob: Job? = null
    private var retryAudio: File? = null
    private var retrySession = ""
    private val cache
        get() = File(getApplication<Application>().filesDir, "conversations").apply { mkdirs() }

    private fun cachedConversation(id: String): File {
        val key =
            java.security.MessageDigest.getInstance("SHA-256")
                .digest((api.base + "\n" + id).toByteArray())
                .joinToString("") { "%02x".format(it) }
        return File(cache, "$key.json")
    }

    var notificationTarget by mutableStateOf<Pair<String, Boolean>?>(null)

    fun start() {
        if (foreground || !configured) { if (!configured) loading = false; return }
        // A socket kept open through a short background stint missed nothing: no full refresh.
        closing?.cancel()
        closing = null
        val warm = socket != null && connected
        foreground = true
        if (selectionKey == "session") RelayNotifications.visibleSession = selected
        markOpened(selected)
        terminalPoll?.cancel()
        terminalPoll = viewModelScope.launch {
            while (foreground) {
                delay(3000)
                // The gateway pushes at least every 10s; prolonged silence means a dead socket.
                if (socket != null && System.currentTimeMillis() - lastMessage > 25000) socket?.cancel()
                // Live terminal output is only shown under a running tool; it is not pushed.
                if (connected && session?.harness == "dsh" && session?.status == "working" && chat.value.activeTools.isNotEmpty()) detail(selected)
            }
        }
        conversationPoll?.cancel()
        conversationPoll = viewModelScope.launch {
            while (foreground) {
                delay(2000)
                // History reads recover frames a healthy socket may still have dropped, but never
                // while events are streaming in, and at most every 10s.
                val now = System.currentTimeMillis()
                if (now - lastHistoryRead >= 10000 && (!connected || now - lastEventFrame >= 10000)) loadCurrent()
            }
        }
        viewModelScope.launch {
            if (!warm) refreshSessions()
            connect()
        }
    }

    private var closing: Job? = null

    /** Leaves the socket open briefly so a quick app switch resumes without a full refresh. */
    fun stop(immediate: Boolean = false) {
        foreground = false
        terminalPoll?.cancel()
        conversationPoll?.cancel()
        if (selectionKey == "session") RelayNotifications.visibleSession = null
        retry?.cancel()
        flushDraft()
        closing?.cancel()
        closing = null
        if (immediate || socket == null) closeSocket()
        else closing = viewModelScope.launch {
            delay(30000)
            if (!foreground) closeSocket()
        }
    }

    private fun closeSocket() {
        socket?.close(1000, "Background")
        socket = null
        connected = false
    }

    private fun connect() {
        if (!foreground || socket != null) return
        lastMessage = System.currentTimeMillis()
        socket =
            api.websocket(
                object : WebSocketListener() {
                    override fun onOpen(ws: WebSocket, response: Response) {
                        lastMessage = System.currentTimeMillis()
                        viewModelScope.launch {
                            if (socket !== ws) return@launch
                            connected = true
                            refreshSessions()
                            loadCurrent()
                        }
                    }

                    override fun onMessage(ws: WebSocket, text: String) {
                        lastMessage = System.currentTimeMillis()
                        // Parse on the socket thread; the main thread only routes the result.
                        val value = runCatching { JSONObject(text) }.getOrNull() ?: return
                        when (value.str("type")) {
                            "invalidate" -> {
                                val updated = runCatching { value.rows("sessions").map(::Session) }.getOrNull() ?: return
                                viewModelScope.launch {
                                    if (socket !== ws) return@launch
                                    sessions = updated
                                    successorSession(sessions, selected)?.let(::choose)
                                    refresh?.cancel()
                                    refresh =
                                        viewModelScope.launch {
                                            delay(250)
                                            detail(selected)
                                        }
                                }
                            }
                            "event" -> {
                                val event = ChatEvent(value.obj("event"))
                                val session = event.data.str("sessionId")
                                viewModelScope.launch {
                                    if (socket !== ws || session != selected) return@launch
                                    lastEventFrame = System.currentTimeMillis()
                                    chatOps.trySend(ChatOp.Merge(session, listOf(event)))
                                }
                            }
                        }
                    }

                    override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                        reconnect(ws)
                    }

                    override fun onClosed(ws: WebSocket, code: Int, reason: String) {
                        reconnect(ws)
                    }
                }
            )
    }

    private fun reconnect(ws: WebSocket) {
        viewModelScope.launch {
            if (socket !== ws) return@launch
            socket = null
            connected = false
            retry?.cancel()
            if (foreground)
                retry =
                    viewModelScope.launch {
                        delay(3000)
                        connect()
                    }
        }
    }

    suspend fun refreshSessions() {
        try {
            sessions = api.api("/api/sessions").rows("sessions").map(::Session)
            if (selectionKey == "session") successorSession(sessions, selected)?.let(::choose)
            voiceEnabled = api.api("/api/voice").optBoolean("enabled")
            val previousSelection = selected
            if (selectionKey == "session" && sessions.none { it.id == selected })
                selected =
                    sessions
                        .firstOrNull { it.data.str("presence") != "saved" && it.status != "ended" }
                        ?.id ?: sessions.firstOrNull()?.id ?: ""
            if (selected != previousSelection) {
                markOpened(selected)
                resetConversation(selected)
            }
            if (draft.isEmpty() && events.isEmpty()) restoreDraft()
            loadCurrent()
            error = ""
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            error = friendly(e)
        } finally {
            loading = false
        }
    }

    fun choose(id: String) {
        commandNotice = ""
        if (id == selected) return
        saveDraft()
        cancelVoice()
        selected = id
        if (foreground && selectionKey == "session") RelayNotifications.visibleSession = id
        markOpened(id)
        prefs.edit().putString(selectionKey, id).apply()
        draft = ""
        voiceOriginal = ""
        attachments = emptyList()
        outgoing = null
        plan = null
        resetConversation(id)
        terminalOutput = ""
        interactions = emptyList()
        tasks = emptyList()
        goal = null
        goalError = ""
        goalLoading = false
        slashCommands = slashShortcuts
        notice = ""
        error = ""
        restoreDraft()
        viewModelScope.launch { loadCurrent() }
    }

    private fun restoreDraft() {
        if (selected.isBlank()) return
        runCatching {
            val saved = JSONObject(prefs.getString("draft:${api.base}:$selected", "{}")!!)
            draftRevision = saved.optLong("draftRevision", 0)
            draft = saved.str("text")
            voiceOriginal = saved.str("voiceOriginal")
            attachments = saved.rows("attachments")
            outgoing = saved.optJSONObject("outgoing")
            if (outgoing != null && outgoing!!.str("state") == "sending")
                outgoing = JSONObject(outgoing.toString()).put("state", "uncertain")
        }
        // The last-seen transcript shows immediately; it never overrides fresher events.
        val id = selected
        val file = cachedConversation(id)
        viewModelScope.launch {
            val cached =
                withContext(Dispatchers.IO) {
                    runCatching { if (file.exists()) JSONArray(file.readText()).objects().map(::ChatEvent) else null }.getOrNull()
                }
            if (!cached.isNullOrEmpty() && selected == id) mergeConversation(id, cached, preferExisting = true)
        }
    }

    private fun saveDraft(durable: Boolean = false): Boolean {
        // Any explicit save covers a pending debounced one.
        draftSave?.cancel()
        draftSave = null
        if (selected.isBlank()) return false
        val editor =
            prefs
                .edit()
                .putString(
                    "draft:${api.base}:$selected",
                    json(
                            "text" to draft,
                            "draftRevision" to draftRevision,
                            "voiceOriginal" to voiceOriginal,
                            "attachments" to JSONArray(attachments),
                            "outgoing" to outgoing,
                        )
                        .toString(),
                )
        if (durable) return editor.commit()
        editor.apply()
        return true
    }

    private var draftSave: Job? = null

    /** Keystrokes update the draft at once; persisting it is debounced off the typing path. */
    fun edit(text: String) {
        commandNotice = ""
        draftRevision++
        draft = text
        draftSave?.cancel()
        draftSave = viewModelScope.launch {
            delay(400)
            draftSave = null
            saveDraft()
        }
    }

    private fun flushDraft() {
        if (draftSave?.isActive == true) {
            draftSave?.cancel()
            draftSave = null
            saveDraft()
        }
    }

    fun removeAttachment(id: String) {
        attachments = attachments.filterNot { it.str("id") == id }
        saveDraft()
    }

    private var cachedRevision = ""

    suspend fun loadCurrent(older: Boolean = false) {
        val id = selected
        if (id.isBlank()) return
        if (!older) lastHistoryRead = System.currentTimeMillis()
        try {
            val before =
                if (older) events.minOfOrNull { it.sequence } ?: Long.MAX_VALUE
                else 9007199254740991L
            val rows =
                api.api("/api/sessions/$id/events?before=$before&limit=100&conversation=1")
                    .rows("events")
                    .map(::ChatEvent)
            if (selected != id) return
            val merged = mergeConversation(id, rows)
            if (selected != id) return
            reconcileOutgoingEcho(id)
            if (older || merged.events.size <= 100) hasOlder = rows.size == 100
            val revision = "$id:${merged.revision}"
            if (revision != cachedRevision) {
                val file = cachedConversation(id)
                withContext(Dispatchers.IO) {
                    file.writeText(JSONArray(merged.events.takeLast(200).map { it.data }).toString())
                }
                cachedRevision = revision
            }
            detail(id)
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            if (id == selected) error = friendly(e)
        }
    }

    private fun reconcileOutgoingEcho(id: String) {
        val pending = outgoing ?: return
        if (selected != id || !hasNativeEcho(pending, events)) return
        val sent = pending.optJSONArray("attachments") ?: JSONArray()
        attachments = attachments.filterNot { file ->
            (0 until sent.length()).any { sent.optString(it) == file.str("id") }
        }
        outgoing = null
        error = ""
        notice = "Sent"
        saveDraft()
    }

    private suspend fun detail(id: String) {
        if (id.isBlank()) return
        try {
            val data = api.api("/api/sessions/$id")
            if (selected != id) return
            terminalOutput = data.str("terminalOutput")
            interactions = data.rows("interactions")
            tasks = data.rows("tasks")
            plan = data.optJSONObject("plan")
            nativeCommands = data.rows("commands").map { it.str("name") }
            slashCommands = nativeCommands.ifEmpty { slashShortcuts }
            data.optJSONObject("session")?.let { updated ->
                sessions = sessions.map { if (it.id == id) Session(updated) else it }
            }
            outgoing?.let { pending ->
                val key = pending.str("idempotencyKey")
                val receipt = api.api("/api/sessions/$id/message-receipts/$key")
                if (
                    selected == id &&
                        outgoing?.str("idempotencyKey") == key &&
                        receipt.optBoolean("lost") &&
                        !receipt.optBoolean("nativeSeen") &&
                        !hasNativeEcho(pending, events)
                ) {
                    // The hook took this steer but never confirmed it reached the agent.
                    if (pending.str("state") != "uncertain")
                        outgoing = JSONObject(pending.toString()).put("state", "uncertain").put("lost", true)
                    saveDraft()
                } else if (
                    selected == id &&
                        outgoing?.str("idempotencyKey") == key &&
                        // A confirmed gateway receipt means the harness accepted
                        // the prompt, not that it has appeared in native history.
                        (receipt.optBoolean("confirmed") || receipt.optBoolean("nativeSeen") || hasNativeEcho(pending, events))
                ) {
                    if (pending.str("state") == "uncertain" &&
                        (!pending.has("restoredRevision") || pending.optLong("restoredRevision") == draftRevision) &&
                        draft.trim() == pending.str("originalDraft").ifBlank { pending.str("prompt") }.trim()) {
                        draft = ""
                        if (voiceOriginal == pending.str("voiceOriginal")) voiceOriginal = ""
                    }
                    val sent = pending.optJSONArray("attachments") ?: JSONArray()
                    attachments =
                        attachments.filterNot { file ->
                            (0 until sent.length()).any { sent.optString(it) == file.str("id") }
                        }
                    outgoing = if (receipt.optBoolean("nativeSeen") || hasNativeEcho(pending, events)) null
                        else JSONObject(pending.toString()).put("state", "accepted")
                    error = ""
                    notice = "Delivery confirmed"
                    saveDraft()
                }
            }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            if (selected == id) error = friendly(e)
        }
    }

    fun addUri(uri: Uri, permissionLease: Any? = null) {
        val id = selected
        if (id.isBlank() || session?.can("attachFiles") != true) {
            error = "Attachments are unavailable for this session."
            return
        }
        if (attachments.size + uploading >= 10) {
            error = "Up to 10 attachments per message."
            return
        }
        uploading++
        viewModelScope.launch {
            var acquired = false
            try {
                uploadSlots.acquire()
                acquired = true
                val (bytes, name, mime) =
                    withContext(Dispatchers.IO) {
                        val resolver = getApplication<Application>().contentResolver
                        require(uri.scheme == "content") {
                            "Only shared Android content can be attached."
                        }
                        val name =
                            resolver
                                .query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                                ?.use { if (it.moveToFirst()) it.getString(0) else null }
                                ?: "Screenshot.png"
                        val mime = resolver.getType(uri) ?: "application/octet-stream"
                        val bytes =
                            resolver.openInputStream(uri)?.use { stream ->
                                val output = java.io.ByteArrayOutputStream()
                                val buffer = ByteArray(16384)
                                while (true) {
                                    val n = stream.read(buffer)
                                    if (n < 0) break
                                    require(output.size() + n <= 20 * 1024 * 1024) {
                                        "Files must be 20 MB or smaller."
                                    }
                                    output.write(buffer, 0, n)
                                }
                                output.toByteArray()
                            }
                                ?: error(
                                    "This image is no longer available. Copy it again or use Photos."
                                )
                        // Keep the IME permission lease reachable until its content has been
                        // copied.
                        java.lang.ref.Reference.reachabilityFence(permissionLease)
                        Triple(bytes, name, mime)
                    }
                val result =
                    api.binary(
                            "/api/sessions/$id/attachments?name=${encode(name)}&mime=${encode(mime)}",
                            bytes,
                        )
                        .obj("attachment")
                if (selected == id) {
                    attachments = attachments + result
                    saveDraft()
                } else { // Preserve the completed upload in the session it was started from.
                    val saved = JSONObject(prefs.getString("draft:${api.base}:$id", "{}")!!)
                    saved.put("attachments", JSONArray(saved.rows("attachments") + result))
                    prefs.edit().putString("draft:${api.base}:$id", saved.toString()).apply()
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                error = friendly(e)
            } finally {
                if (acquired) uploadSlots.release()
                uploading--
            }
        }
    }

    var commandNotice by mutableStateOf("")
    var commandAction by mutableStateOf("")
    /** Commands the gateway reports for the selected session (empty until loaded). */
    var nativeCommands by mutableStateOf<List<String>>(emptyList())
    var compacting by mutableStateOf(false)
    /** Compact now: the gateway stops a running turn, waits for idle, then runs /compact. */
    fun compactNow() {
        val s = session ?: return
        if (compacting || "compact" !in nativeCommands) return
        val id = s.id
        val key = "compact:${api.base}:$id"
        val previous = runCatching { JSONObject(prefs.getString(key, "")!!) }.getOrNull()
        val payload = previous?.takeIf { it.str("generation") == s.data.str("generation") }
            ?: json("generation" to s.data.str("generation"), "requestId" to UUID.randomUUID().toString())
        if (!prefs.edit().putString(key, payload.toString()).commit()) { error = "Could not save the request. Nothing was sent."; return }
        compacting = true
        commandNotice = if (s.data.str("status") in setOf("working", "blocked")) "Stopping the turn, then compacting…" else "Compacting…"
        viewModelScope.launch {
            try {
                val result = api.api("/api/sessions/$id/compact-now", "POST", payload)
                prefs.edit().remove(key).commit()
                if (selected == id) { notice = result.str("message"); commandNotice = result.str("message") }
                loadCurrent()
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                error = friendly(e); commandNotice = ""
            } finally {
                compacting = false
            }
        }
    }
    fun command(line: String, preserveDraft: Boolean = false) {
        val s = session ?: return
        if (sending || working) return
        if (!s.can("sendMessage") && !s.can("steerActiveTurn")) { error = "This conversation is read-only"; return }
        if (attachments.isNotEmpty() && draft.trim() == line) { error = "Send slash commands without attachments"; return }
        val id = s.id
        val key = "command:${api.base}:$id"
        val previous = runCatching { JSONObject(prefs.getString(key, "")!!) }.getOrNull()
        val payload = previous?.takeIf { it.str("line") == line && it.str("generation") == s.data.str("generation") }
            ?: json("line" to line, "generation" to s.data.str("generation"), "requestId" to UUID.randomUUID().toString())
        if (!prefs.edit().putString(key, payload.toString()).commit()) { error = "Could not save command recovery. Nothing was sent."; return }
        commandNotice = "Sending command…"
        operation("/api/sessions/$id/commands", payload, failure = { commandNotice = "" }) { result ->
            prefs.edit().remove(key).commit()
            if (selected == id) {
                if (!preserveDraft && draft.trim() == line) { draft = ""; voiceOriginal = ""; saveDraft() }
                notice = result.str("message")
                commandNotice = result.str("message")
                commandAction = result.str("action")
                if (line.startsWith("/goal")) refreshGoal()
                viewModelScope.launch { loadCurrent() }
            }
        }
    }
    fun quickReply(text: String) {
        if (text !in listOf("Yes", "Continue", "No") || sending || working || uploading > 0 || transcribing || outgoing?.str("state") == "uncertain") return
        val s = session ?: return
        val mode = s.modes().firstOrNull { it != "queue" } ?: return
        submit(s.id, json("prompt" to text, "idempotencyKey" to UUID.randomUUID().toString(), "attachments" to JSONArray()), mode, text)
    }
    fun send(mode: String) {
        if (isSlashCommand(draft)) {
            if (mode == "queue") { error = "Slash commands cannot be queued. Choose Send to run the command."; return }
            command(draft.trim()); return
        }
        if (sending || uploading > 0 || transcribing || outgoing?.str("state") == "uncertain")
            return
        val s = session ?: return
        if (mode !in s.modes()) {
            error = "This action is no longer available. Check the session state."
            return
        }
        val prompt =
            draft.trim().ifBlank {
                if (attachments.isNotEmpty()) "Please review the attached files." else return
            }
        val payload =
            json(
                "prompt" to prompt,
                "idempotencyKey" to UUID.randomUUID().toString(),
                "attachments" to JSONArray(attachments.map { it.str("id") }),
            )
        submit(s.id, payload, mode, draft)
    }

    private fun submit(id: String, payload: JSONObject, mode: String, original: String) {
        sending = true
        error = ""
        val previous = outgoing
        val consumed = draft.trim() == original.trim() &&
            (previous?.str("state") != "uncertain" || !previous.has("restoredRevision") || previous.optLong("restoredRevision") == draftRevision)
        val submittedRevision = draftRevision
        val submittedVoice = if (consumed) voiceOriginal else ""
        val recovery = JSONObject(payload.toString()).put("mode", mode)
            .put("originalDraft", original).put("voiceOriginal", submittedVoice)
            .put("startedAtMillis", if (previous?.str("idempotencyKey") == payload.str("idempotencyKey")) previous.optLong("startedAtMillis", System.currentTimeMillis()) else System.currentTimeMillis())
        outgoing = JSONObject(recovery.toString()).put("state", "sending")
        if (consumed) {
            draft = ""
            voiceOriginal = ""
        }
        if (!saveDraft(durable = true)) {
            if (consumed) {
                draft = original
                voiceOriginal = submittedVoice
            }
            sending = false
            outgoing = null
            error =
                "Could not save delivery recovery. Nothing was sent. Free some device storage and try again."
            return
        }
        viewModelScope.launch {
            try {
                val result =
                    api.api(
                        "/api/sessions/$id/${if (mode == "queue") "tasks" else "messages"}",
                        "POST",
                        payload,
                    )
                if (selected == id) {
                    val sent = payload.optJSONArray("attachments") ?: JSONArray()
                    attachments =
                        attachments.filterNot { file ->
                            (0 until sent.length()).any { sent.optString(it) == file.str("id") }
                        }
                    outgoing =
                        if (mode == "queue") null
                        else
                            JSONObject(recovery.toString())
                                .put("state", "accepted")
                                .put("mode", mode)
                    notice =
                        when {
                            mode == "queue" -> "Queued for a later turn"
                            result.str("mode") == "steer" ->
                                "Steering accepted · applies at the next supported step"
                            else -> "Sent"
                        }
                    saveDraft()
                    loadCurrent()
                } else {
                    val saved = JSONObject(prefs.getString("draft:${api.base}:$id", "{}")!!)
                    val ids = payload.optJSONArray("attachments") ?: JSONArray()
                    saved.put(
                        "attachments",
                        JSONArray(
                            saved.rows("attachments").filterNot { file ->
                                (0 until ids.length()).any { ids.optString(it) == file.str("id") }
                            }
                        ),
                    )
                    saved.put(
                        "outgoing",
                        if (mode == "queue") JSONObject.NULL
                        else
                            JSONObject(recovery.toString())
                                .put("state", "accepted")
                                .put("mode", mode),
                    )
                    prefs.edit().putString("draft:${api.base}:$id", saved.toString()).apply()
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (selected == id) {
                    if (consumed && draft.isEmpty() && draftRevision == submittedRevision) {
                        draft = original
                        voiceOriginal = submittedVoice
                        recovery.put("restoredRevision", draftRevision)
                    }
                    if (e is ApiFailure && e.status in listOf(400, 401, 403, 413, 422, 429))
                        outgoing = null
                    else
                        outgoing =
                            JSONObject(recovery.toString())
                                .put("state", "uncertain")
                                .put("mode", mode)
                    error =
                        if (outgoing != null)
                            "Delivery not confirmed. Check the conversation or retry this same request safely."
                        else friendly(e)
                    saveDraft()
                } else {
                    val saved = JSONObject(prefs.getString("draft:${api.base}:$id", "{}")!!)
                    if (consumed && saved.str("text").isEmpty() && saved.optLong("draftRevision") == submittedRevision) {
                        saved.put("text", original).put("voiceOriginal", submittedVoice)
                        recovery.put("restoredRevision", submittedRevision)
                    }
                    saved.put("outgoing", if (e is ApiFailure && e.status in listOf(400, 401, 403, 413, 422, 429)) JSONObject.NULL else JSONObject(recovery.toString()).put("state", "uncertain"))
                    prefs.edit().putString("draft:${api.base}:$id", saved.toString()).apply()
                }
            } finally {
                sending = false
            }
        }
    }

    fun retrySend() {
        val pending = outgoing ?: return
        if (sending || pending.str("state") != "uncertain") return
        submit(
            selected,
            json(
                "prompt" to pending.str("prompt"),
                "idempotencyKey" to pending.str("idempotencyKey"),
                "attachments" to pending.optJSONArray("attachments"),
            ),
            pending.str("mode"),
            pending.str("originalDraft").ifBlank { pending.str("prompt") },
        )
    }

    /** Hide a delivered bubble that is still waiting for its echo; nothing is resent. */
    fun dismissAccepted(requestId: String) {
        val pending = outgoing ?: return
        if (pending.str("state") != "accepted" || pending.str("idempotencyKey") != requestId) return
        outgoing = null
        saveDraft()
    }

    fun dismissUncertain(requestId: String) {
        val pending = outgoing ?: return
        if (sending || pending.str("state") != "uncertain" || pending.str("idempotencyKey") != requestId) return
        if (draft.isEmpty()) {
            draft = pending.str("originalDraft").ifBlank { pending.str("prompt") }
            draftRevision++
        }
        outgoing = null
        error = ""
        saveDraft()
    }

    var preparedDownload by mutableStateOf<PreparedDownload?>(
        runCatching { prefs.getString("download.prepared", null)?.let { text ->
            val p = JSONObject(text)
            PreparedDownload(p.str("file"), p.str("name"), p.str("stage"), p.str("uri"))
        } }.getOrNull()
    )
        private set
    var preparingDownload by mutableStateOf(false)
        private set

    private fun persistDownload(value: PreparedDownload?) {
        preparedDownload = value
        if (value == null) prefs.edit().remove("download.prepared").commit()
        else prefs.edit().putString("download.prepared", json("file" to value.file, "name" to value.name, "stage" to value.stage, "uri" to value.uri).toString()).commit()
    }
    private var downloadPreparation: Job? = null
    fun cancelDownloadPreparation() { downloadPreparation?.cancel(); preparingDownload = false }
    fun prepareDownload(path: String, name: String) {
        if (preparingDownload || preparedDownload?.stage == "saving") { error = "Finish the current file save first"; return }
        // A save picker that never reported back must not block every later download.
        if (preparedDownload != null) savePreparedDownload(null)
        preparingDownload = true
        error = ""
        downloadPreparation = viewModelScope.launch {
            val file = File(getApplication<Application>().cacheDir, "relay-download-${UUID.randomUUID()}")
            try {
                api.downloadTo(path, file)
                persistDownload(PreparedDownload(file.absolutePath, name.take(200)))
            } catch (e: Exception) {
                file.delete()
                if (e is CancellationException) throw e
                error = "Download failed: ${e.message}"
            } finally { preparingDownload = false }
        }
    }
    fun markDownloadChoosing() { preparedDownload?.let { persistDownload(it.copy(stage = "choosing")) } }
    fun savePreparedDownload(uri: android.net.Uri?) {
        val pending = preparedDownload ?: return
        val file = File(pending.file)
        if (uri == null) { if (file.canonicalFile.parentFile == getApplication<Application>().cacheDir.canonicalFile && file.name.startsWith("relay-download-")) file.delete(); persistDownload(null); return }
        persistDownload(pending.copy(stage = "saving", uri = uri.toString()))
        val resolver = getApplication<Application>().contentResolver
        runCatching { resolver.takePersistableUriPermission(uri, android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION or android.content.Intent.FLAG_GRANT_WRITE_URI_PERMISSION) }
        viewModelScope.launch {
            try {
                withContext(Dispatchers.IO) {
                    check(file.canonicalFile.parentFile == getApplication<Application>().cacheDir.canonicalFile && file.name.startsWith("relay-download-") && file.length() > 0) { "Prepared download is unavailable; download again" }
                    val output = resolver.openOutputStream(uri, "wt") ?: error("Cannot write the selected file")
                    file.inputStream().use { input -> output.use { copyDownload(input, it, file.length()) } }
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                error = "Could not save file: ${e.message}"
            } finally { file.delete(); persistDownload(null) }
        }
    }
    init {
        if (!prefs.getBoolean("serverScopedDrafts", false)) {
            val editor = prefs.edit().putBoolean("serverScopedDrafts", true)
            if (api.base.isNotBlank()) {
                prefs.all.filterKeys { it.startsWith("draft:") }.forEach { (key, value) ->
                    if (value is String) editor.putString("draft:${api.base}:${key.removePrefix("draft:")}", value)
                }
                prefs.getString("launch.pending", null)?.let { editor.putString("launch.pending:${api.base}", it) }
            }
            editor.apply()
        }
        preparedDownload?.takeIf { it.stage == "saving" && it.uri.isNotBlank() }?.let { savePreparedDownload(android.net.Uri.parse(it.uri)) }
    }

    fun operation(
        path: String,
        body: JSONObject,
        method: String = "POST",
        failure: (Exception) -> Unit = {},
        done: (JSONObject) -> Unit = {},
    ) {
        if (working) return
        working = true
        error = ""
        viewModelScope.launch {
            try {
                val result = api.api(path, method, body)
                done(result)
                refreshSessions()
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                error = friendly(e)
                failure(e)
                detail(selected)
            } finally {
                working = false
            }
        }
    }

    fun older() {
        viewModelScope.launch { loadCurrent(true) }
    }

    fun reload() {
        if (!configured) return
        viewModelScope.launch { refreshSessions() }
    }

    fun endpoint(value: String, fallbackIp: String = "") {
        val origin = gatewayOrigin(value)
        val ip = fallbackIp.trim()
        validateTailnetIp(ip)
        saveDraft()
        cancelVoice()
        stop(immediate = true)
        viewModelScope.coroutineContext.cancelChildren()
        api.client.dispatcher.cancelAll()
        val changed = origin != api.base
        api.base = origin
        api.tailnetIp = ip
        configured = true
        notificationTarget = null
        voiceOriginal = ""
        notice = ""
        prefs.edit().putString("endpoint", origin).putString("tailnetIp", ip)
            .remove("session").remove("notificationCursor").remove("notificationSeen")
            .putLong("notificationSince", System.currentTimeMillis()).apply()
        if (changed) {
            // Keep saved drafts on disk, but never carry server-owned IDs into another gateway.
            prefs.edit().remove("session-opened").apply()
            lastOpenedAt = emptyMap()
        }
        RelayNotifications.sync(getApplication())
        selected = ""
        draft = ""
        attachments = emptyList()
        outgoing = null
        plan = null
        interactions = emptyList()
        tasks = emptyList()
        goal = null
        goalError = ""
        goalLoading = false
        slashCommands = slashShortcuts
        resetConversation("")
        sessions = emptyList()
        error = ""
        loading = true
        start()
    }

    fun transcribe(file: File) {
        if (transcribing) return
        val id = selected
        if (id.isBlank()) return
        retryAudio?.takeIf { it != file }?.delete()
        retryAudio = file
        retrySession = id
        transcribing = true
        error = ""
        voiceOriginal = ""
        voiceJob =
            viewModelScope.launch {
                try {
                    val data =
                        api.binary(
                            "/api/sessions/$id/dictation?mime=audio%2Fmp4",
                            withContext(Dispatchers.IO) { file.readBytes() },
                        )
                    val text = data.str("text")
                    require(text.isNotBlank()) { "No speech detected. Record again." }
                    if (selected == id) {
                        edit(
                            listOf(draft.trimEnd(), text)
                                .filter { it.isNotBlank() }
                                .joinToString("\n")
                        )
                        voiceOriginal = data.str("original")
                        saveDraft()
                        notice =
                            data.str("warning").ifBlank {
                                "Dictation added · review before sending"
                            }
                        retryAudio = null
                        file.delete()
                    }
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    error = "${friendly(e)} Your recording is available to retry."
                } finally {
                    transcribing = false
                }
            }
    }

    fun retryVoice() {
        retryAudio?.takeIf { retrySession == selected }?.let(::transcribe)
    }

    val canRetryVoice
        get() = retryAudio != null && !transcribing && retrySession == selected

    fun cancelVoice() {
        voiceJob?.cancel()
        transcribing = false
        retryAudio?.delete()
        retryAudio = null
    }

    override fun onCleared() {
        stop(immediate = true)
        cancelVoice()
        chatScope.cancel()
    }

    private fun friendly(e: Exception) =
        if (e is ApiFailure && e.status == 401)
            "Connect Tailscale on this phone, then reconnect. The gateway must authorize this device."
        else e.message ?: "Connection failed. Check Tailscale and try again."
}

fun encode(value: String): String = URLEncoder.encode(value, "UTF-8")
