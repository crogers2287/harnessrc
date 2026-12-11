package pro.skinnyc.relay

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ConversationReducerTest {
    private fun event(id: String, seq: Int, kind: String, text: String = "", item: String = "i", extra: JSONObject = JSONObject()) =
        ChatEvent(
            json(
                "id" to id,
                "sequence" to seq,
                "sourceId" to id,
                "kind" to kind,
                "timestamp" to "2026-10-11T15:00:0${seq % 10}Z",
                "data" to JSONObject(extra.toString()).put("text", text).put("itemId", item),
            )
        )

    private fun reducer(vararg events: ChatEvent) =
        ConversationReducer().apply { reset("s"); merge(events.toList()) }

    @Test
    fun deltasAppendToOneRowAndOnlyThatRowChanges() {
        val r = reducer(event("u", 1, "user.message", "Hi"), event("d1", 2, "assistant.delta", "Hel"))
        val before = r.snapshot()
        assertTrue(r.merge(listOf(event("d2", 3, "assistant.delta", "lo"))))
        val after = r.snapshot()
        assertEquals(2, after.rows.size)
        assertEquals("Hello", after.rows.last().text)
        assertEquals("d1", after.rows.last().id)
        assertEquals(2L, after.rows.last().sequence)
        // The user row is the same instance: the UI can skip it.
        assertSame(before.rows.first(), after.rows.first())
        assertTrue(after.rows.first().agentResponded)
        assertTrue(after.revision > before.revision)
    }

    @Test
    fun completeMessageReplacesItsStream() {
        val r = reducer(event("d1", 1, "assistant.delta", "Hel"), event("d2", 2, "assistant.delta", "lo"))
        r.merge(listOf(event("m", 3, "assistant.message", "Hello!")))
        assertEquals(listOf("m"), r.snapshot().rows.map { it.id })
        assertEquals("Hello!", r.snapshot().rows.single().display)
        // A late delta for a completed item does not resurrect the stream.
        r.merge(listOf(event("d3", 4, "assistant.delta", "x")))
        assertEquals(listOf("m"), r.snapshot().rows.map { it.id })
    }

    @Test
    fun duplicateEventsAreIgnored() {
        val a = event("a", 1, "user.message", "Hi")
        val r = reducer(a)
        val before = r.snapshot()
        assertFalse(r.merge(listOf(event("a", 1, "user.message", "Hi"))))
        assertSame(before, r.snapshot())
    }

    @Test
    fun outOfOrderEventsSortBySequence() {
        val r = reducer(event("c", 3, "assistant.message", "Three", item = "c"))
        r.merge(listOf(event("a", 1, "user.message", "One"), event("b", 2, "tool.invocation", "", extra = json("tool" to "Read"))))
        assertEquals(listOf("a", "b", "c"), r.snapshot().rows.map { it.id })
        assertEquals(listOf("a", "b", "c"), r.snapshot().events.map { it.id })
        assertTrue(r.snapshot().rows.first().agentResponded)
    }

    @Test
    fun historyPageMergesBeforeLiveRowsAndKeepsTheirInstances() {
        val live = event("m", 10, "assistant.message", "Live", item = "m")
        val r = reducer(live)
        val liveRow = r.snapshot().rows.single()
        r.merge((1..5).map { event("h$it", it, "user.message", "Old $it") })
        val rows = r.snapshot().rows
        assertEquals(listOf("h1", "h2", "h3", "h4", "h5", "m"), rows.map { it.id })
        assertSame(liveRow, rows.last())
        assertTrue(rows.dropLast(1).all { it.agentResponded })
    }

    @Test
    fun refetchedIdenticalEventsKeepRowIdentity() {
        val r = reducer(event("a", 1, "user.message", "Hi"), event("b", 2, "assistant.message", "Yo", item = "b"))
        val rows = r.snapshot().rows
        assertFalse(r.merge(listOf(event("a", 1, "user.message", "Hi"), event("b", 2, "assistant.message", "Yo", item = "b"))))
        assertSame(rows[0], r.snapshot().rows[0])
        assertSame(rows[1], r.snapshot().rows[1])
    }

    @Test
    fun changedEventContentReplacesTheRow() {
        val r = reducer(event("a", 1, "tool.output", "partial"))
        assertTrue(r.merge(listOf(event("a", 1, "tool.output", "final"))))
        assertEquals("final", r.snapshot().rows.single().text)
    }

    @Test
    fun staleCacheNeverOverridesFresherEvents() {
        val r = reducer(event("a", 1, "tool.output", "final"))
        r.merge(listOf(event("a", 1, "tool.output", "stale"), event("z", 0, "user.message", "Earlier")), preferExisting = true)
        assertEquals(listOf("z", "a"), r.snapshot().rows.map { it.id })
        assertEquals("final", r.snapshot().rows.last().text)
    }

    @Test
    fun reconnectResetsAndReloadsWithoutDuplicates() {
        val r = reducer(event("a", 1, "user.message", "Hi"), event("d", 2, "assistant.delta", "Partial"))
        r.reset("s")
        assertTrue(r.snapshot().rows.isEmpty())
        r.merge(listOf(event("a", 1, "user.message", "Hi"), event("m", 3, "assistant.message", "Done", item = "i")))
        r.merge(listOf(event("d", 2, "assistant.delta", "Partial")))
        assertEquals(listOf("a", "m"), r.snapshot().rows.map { it.id })
    }

    @Test
    fun sourceReplacementRemovesSupersededEventsAndBlocksTheirReturn() {
        val r = reducer(event("old", 1, "user.message", "Old"))
        r.merge(listOf(event("new", 2, "user.message", "New", extra = json("replacesEventSourceIds" to JSONArray(listOf("old"))))))
        assertEquals(listOf("new"), r.snapshot().rows.map { it.id })
        r.merge(listOf(event("old", 1, "user.message", "Old")))
        assertEquals(listOf("new"), r.snapshot().rows.map { it.id })
    }

    @Test
    fun activeToolsAndGalleryTrackAppends() {
        val read = json("tool" to "Read", "toolCallId" to "t1", "input" to json("file_path" to "/tmp/a.png"))
        val r = reducer(event("t", 1, "tool.invocation", extra = read))
        assertEquals(listOf("t"), r.snapshot().activeTools.map { it.id })
        assertEquals(listOf("native:t:0"), r.snapshot().gallery.map { it.key })
        r.merge(listOf(event("o", 2, "tool.output", "ok", extra = json("toolCallId" to "t1"))))
        assertTrue(r.snapshot().activeTools.isEmpty())
    }

    @Test
    fun incrementalReductionMatchesFullRebuild() {
        val random = java.util.Random(7)
        val kinds = listOf("user.message", "assistant.delta", "assistant.delta", "assistant.message", "tool.invocation", "tool.output", "reasoning.summary", "turn.completed")
        repeat(40) { round ->
            val events = (1..30).map { n ->
                val kind = kinds[random.nextInt(kinds.size)]
                event("e$round-$n", n, kind, "t$n ", item = "i${random.nextInt(3)}", extra = json("toolCallId" to "c${random.nextInt(2)}"))
            }
            val shuffled = events.shuffled(random)
            val live = ConversationReducer().apply { reset("s") }
            // Mostly in-order single events with occasional reordering and duplicates.
            shuffled.chunked(1 + random.nextInt(3)).forEach { live.merge(it); if (random.nextInt(5) == 0) live.merge(it) }
            val full = ConversationReducer().apply { reset("s"); merge(events.sortedBy { it.sequence }.reversed()) }
            val expected = conversationRows(events)
            fun shape(s: ChatSnapshot) = s.rows.map { listOf(it.id, it.kind, it.text, it.agentResponded) }
            assertEquals(expected.map { it.id to it.text }, live.snapshot().rows.map { it.id to it.text })
            assertEquals(shape(full.snapshot()), shape(live.snapshot()))
            assertEquals(activeToolCalls(events).map { it.id }, live.snapshot().activeTools.map { it.id })
            assertEquals(galleryImages("s", events), live.snapshot().gallery)
            val responded = expected.filter { it.kind == "user.message" }.associate { user ->
                user.id to events.any { it.sequence > user.sequence && it.kind in listOf("assistant.message", "assistant.delta") }
            }
            assertEquals(responded, live.snapshot().rows.filter { it.user }.associate { it.id to it.agentResponded })
        }
    }

    @Test
    fun displayDataIsPrecomputed() {
        val row = ChatRow.of(event("u", 1, "user.message", "Fix it\n[Relay request 0a1b2c3d-0000-0000-0000-000000000000]"))
        assertEquals("Fix it", row.display)
        assertEquals(listOf(RichPart("text", "Fix it")), row.parts)
        assertNull(row.notice)
        assertTrue(ChatRow.of(event("t", 1, "tool.invocation")).activity)
    }
}
