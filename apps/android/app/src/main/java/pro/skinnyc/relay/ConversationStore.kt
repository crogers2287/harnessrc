package pro.skinnyc.relay

import androidx.compose.runtime.Immutable
import org.json.JSONObject

private val rowKinds =
    setOf(
        "user.message",
        "assistant.message",
        "reasoning.summary",
        "tool.invocation",
        "tool.output",
        "tool.completion",
        "file.change",
        "artifact.created",
        "diff",
        "plan",
        "turn.failed",
    )

private val nativeImageRef = Regex("!\\[([^]]*)]\\(<?(/[^\\s<>]+?)>?(?:\\s+\"[^\"]*\")?\\)")

/**
 * One visible conversation row with its display data precomputed off the main thread. A streamed
 * reply is one row whose [text] is the concatenation of its deltas; [event] is the most recent
 * source event (body, timestamp) while [id] and [sequence] stay those of the first delta.
 */
@Immutable
class ChatRow(
    val id: String,
    val sequence: Long,
    val kind: String,
    val text: String,
    val event: ChatEvent,
    val agentResponded: Boolean = false,
) {
    val user = kind == "user.message"
    val streaming = kind == "assistant.delta"
    val grouped = kind.startsWith("tool.") || kind == "reasoning.summary"
    /** Tool, diff and reasoning rows render as a disclosure rather than a message. */
    val activity = kind.startsWith("tool.") || kind in listOf("diff", "file.change", "reasoning.summary")
    val notice: TaskNotice? =
        if (user) compactNotice(text, event.body.optBoolean("compactSummary")) ?: taskNotice(text) else null
    val native: List<JSONObject> =
        if (notice != null || activity) emptyList() else conversationFiles(kind, event.body)
    /** Display text with transport markup and natively rendered image references removed. */
    val display: String =
        if (notice != null || activity) ""
        else {
            var value = displayText(text)
            if (native.isNotEmpty())
                nativeImageRef.findAll(text).forEach {
                    if (native.any { file -> file.str("path") == it.groupValues[2] }) value = value.replace(it.value, "")
                }
            value
        }
    val parts: List<RichPart> =
        if (notice != null || activity) emptyList()
        else if (user) listOf(RichPart("text", display)) else richParts(display)
    val timestamp: String = event.data.str("timestamp")

    internal fun sameAs(other: ChatRow) =
        id == other.id && sequence == other.sequence && kind == other.kind && text == other.text &&
            event === other.event && agentResponded == other.agentResponded

    fun withAgentResponded() = ChatRow(id, sequence, kind, text, event, true)

    companion object {
        fun of(event: ChatEvent) = ChatRow(event.id, event.sequence, event.kind, event.text, event)
    }
}

/** What the conversation UI renders; replaced whole, never mutated. */
@Immutable
class ChatSnapshot(
    val sessionId: String,
    val events: List<ChatEvent>,
    val rows: List<ChatRow>,
    val gallery: List<GalleryImage>,
    val activeTools: List<ChatEvent>,
    val revision: Long,
) {
    companion object {
        val EMPTY = ChatSnapshot("", emptyList(), emptyList(), emptyList(), emptyList(), 0)
    }
}

private fun ChatEvent.replaces(): List<String> {
    val values = body.optJSONArray("replacesEventSourceIds") ?: return emptyList()
    return (0 until values.length()).map { values.optString(it) }
}

private fun deltaKey(event: ChatEvent) = event.item.ifBlank { event.data.str("turnId", event.id) }

private fun isAssistant(kind: String) = kind == "assistant.message" || kind == "assistant.delta"

/**
 * Single-threaded conversation reducer. Merges native events by ID (never text similarity) and
 * maintains the visible rows incrementally: a streamed delta that arrives in order only touches
 * the row it extends; anything else (history pages, replacements, out-of-order events) rebuilds
 * the rows, reusing unchanged [ChatRow] instances so the UI can skip them.
 *
 * Not thread-safe: confine every call to one thread or a serial dispatcher.
 */
class ConversationReducer {
    var sessionId = ""
        private set
    private var events = ArrayList<ChatEvent>()
    private val byId = HashMap<String, ChatEvent>()
    private val replaced = HashSet<String>()
    private var rows = ArrayList<ChatRow>()
    private val rowIndex = HashMap<String, Int>()
    private val deltaRows = HashMap<String, String>()
    private val complete = HashSet<String>()
    private var lastAssistant = Long.MIN_VALUE
    private var gallery = ArrayList<GalleryImage>()
    private val galleryKeys = HashSet<String>()
    private val active = ArrayList<ChatEvent>()
    private var revision = 0L
    private var published: ChatSnapshot? = null

    fun reset(session: String) {
        sessionId = session
        events = ArrayList()
        byId.clear()
        replaced.clear()
        rows = ArrayList()
        rowIndex.clear()
        deltaRows.clear()
        complete.clear()
        lastAssistant = Long.MIN_VALUE
        gallery = ArrayList()
        galleryKeys.clear()
        active.clear()
        revision++
        published = null
    }

    /**
     * Merges [incoming]. With [preferExisting] (a stale local cache), events already known keep
     * their current version. Returns true when the visible state changed.
     */
    fun merge(incoming: List<ChatEvent>, preferExisting: Boolean = false): Boolean {
        if (incoming.isEmpty()) return false
        var changed = false
        val slow = ArrayList<ChatEvent>()
        for (event in incoming) {
            val old = byId[event.id]
            if (old != null) {
                if (preferExisting || old === event || old.data.toString() == event.data.toString()) continue
                slow.add(event)
                continue
            }
            if (slow.isEmpty() && canAppend(event)) {
                append(event)
                changed = true
            } else slow.add(event)
        }
        if (slow.isNotEmpty()) {
            events = ArrayList(mergeEvents(events, slow))
            rebuild()
            changed = true
        }
        if (changed) {
            revision++
            published = null
        }
        return changed
    }

    fun snapshot(): ChatSnapshot =
        published
            ?: ChatSnapshot(sessionId, events.toList(), rows.toList(), gallery.toList(), active.toList(), revision)
                .also { published = it }

    private fun canAppend(event: ChatEvent): Boolean {
        val last = events.lastOrNull()
        if (last != null && event.sequence < last.sequence) return false
        if (event.replaces().isNotEmpty()) return false
        return event.data.str("sourceId") !in replaced
    }

    private fun append(event: ChatEvent) {
        events.add(event)
        byId[event.id] = event
        appendRow(event)
        if (isAssistant(event.kind)) markResponded(event.sequence)
        addGallery(event)
        stepActive(active, event)
    }

    private fun appendRow(event: ChatEvent) {
        when {
            event.kind == "assistant.delta" -> {
                if (event.item in complete) return
                val key = deltaKey(event)
                val existing = deltaRows[key]?.let { rowIndex[it] }
                if (existing != null) {
                    val old = rows[existing]
                    rows[existing] = ChatRow(old.id, old.sequence, old.kind, old.text + event.text, event)
                } else {
                    deltaRows[key] = event.id
                    addRow(ChatRow.of(event))
                }
            }
            event.kind in rowKinds -> {
                if (event.kind == "assistant.message" && event.item.isNotBlank()) {
                    complete.add(event.item)
                    deltaRows.remove(event.item)?.let { id ->
                        rowIndex[id]?.let { index ->
                            rows.removeAt(index)
                            reindex()
                        }
                    }
                }
                addRow(ChatRow.of(event))
            }
        }
    }

    private fun addRow(row: ChatRow) {
        rowIndex[row.id] = rows.size
        rows.add(row)
    }

    private fun reindex() {
        rowIndex.clear()
        rows.forEachIndexed { index, row -> rowIndex[row.id] = index }
    }

    /** A user row shows "Agent responded" once any assistant event follows it. */
    private fun markResponded(sequence: Long) {
        if (sequence <= lastAssistant) return
        for (index in rows.indices.reversed()) {
            val row = rows[index]
            if (row.sequence < lastAssistant) break
            if (row.user && !row.agentResponded && row.sequence < sequence) rows[index] = row.withAgentResponded()
        }
        lastAssistant = sequence
    }

    private fun addGallery(event: ChatEvent) {
        galleryImages(sessionId, listOf(event)).forEach { if (galleryKeys.add(it.key)) gallery.add(it) }
    }

    private fun rebuild() {
        byId.clear()
        events.forEach { byId[it.id] = it }
        replaced.clear()
        events.forEach { replaced.addAll(it.replaces()) }
        lastAssistant = events.filter { isAssistant(it.kind) }.maxOfOrNull { it.sequence } ?: Long.MIN_VALUE
        complete.clear()
        deltaRows.clear()
        val previous = rowIndex.mapValues { rows[it.value] }
        val built = buildRows(events)
        rows = ArrayList(built.map { (row, _) ->
            val responded = row.user && lastAssistant > row.sequence
            val candidate = if (responded) row.withAgentResponded() else row
            previous[candidate.id]?.takeIf { it.sameAs(candidate) } ?: candidate
        })
        built.forEach { (row, key) -> if (key != null) deltaRows[key] = row.id }
        events.forEach { if (it.kind == "assistant.message" && it.item.isNotBlank()) complete.add(it.item) }
        reindex()
        gallery = ArrayList(galleryImages(sessionId, events))
        galleryKeys.clear()
        gallery.forEach { galleryKeys.add(it.key) }
        active.clear()
        events.forEach { stepActive(active, it) }
    }
}

/** Rows plus, for a streamed reply, its delta key. Linear in the number of events. */
private fun buildRows(events: List<ChatEvent>): List<Pair<ChatRow, String?>> {
    val complete =
        events.filter { it.kind == "assistant.message" && it.item.isNotBlank() }.map { it.item }.toSet()
    class Stream(val first: ChatEvent, var last: ChatEvent, val text: StringBuilder)
    val streams = linkedMapOf<String, Stream>()
    val output = mutableListOf<Pair<ChatRow, String?>>()
    events.forEach { event ->
        if (event.kind == "assistant.delta") {
            if (event.item !in complete) {
                val key = deltaKey(event)
                val stream = streams.getOrPut(key) { Stream(event, event, StringBuilder()) }
                stream.last = event
                stream.text.append(event.text)
            }
        } else if (event.kind in rowKinds) output.add(ChatRow.of(event) to null)
    }
    val deltas = streams.map { (key, s) -> ChatRow(s.first.id, s.first.sequence, "assistant.delta", s.text.toString(), s.last) to key }
    return (output + deltas).sortedBy { it.first.sequence }
}

/** Mirror native invocation identity; never let a parallel result close another tool. */
internal fun stepActive(active: MutableList<ChatEvent>, event: ChatEvent) {
    fun identity(e: ChatEvent) =
        listOf("toolCallId", "toolId", "callId").firstNotNullOfOrNull { e.body.str(it).takeIf { v -> v.isNotBlank() } }
    when (event.kind) {
        "turn.started", "turn.completed", "turn.failed" -> active.clear()
        "tool.invocation" -> active.add(event)
        "tool.output", "tool.completion" -> {
            val id = identity(event)
            var index = if (id == null) -1 else active.indexOfFirst { identity(it) == id }
            if (index < 0 && active.size == 1 && identity(active[0]) == null) index = 0
            if (index >= 0) active.removeAt(index)
        }
    }
}

/** Stream rows as events (combined delta text); used where a [ChatRow] model is not needed. */
fun conversationRowEvents(events: List<ChatEvent>): List<ChatEvent> =
    buildRows(events).map { (row, _) ->
        if (!row.streaming) row.event
        else
            ChatEvent(
                JSONObject(row.event.data.toString())
                    .put("data", JSONObject(row.event.body.toString()).put("text", row.text))
                    .put("id", row.id)
                    .put("sequence", row.sequence)
            )
    }

/** Adjacent tool and reasoning rows share one disclosure; messages remain boundaries. */
fun groupRows(rows: List<ChatRow>): List<List<ChatRow>> {
    val groups = mutableListOf<MutableList<ChatRow>>()
    rows.forEach { row ->
        val previous = groups.lastOrNull()
        if (row.grouped && previous != null && previous.first().grouped) previous.add(row)
        else groups.add(mutableListOf(row))
    }
    return groups
}
