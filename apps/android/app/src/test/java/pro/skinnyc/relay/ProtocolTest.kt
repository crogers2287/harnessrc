package pro.skinnyc.relay

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ProtocolTest {
    @Test
    fun compactionContinuationCollapsesToContextNotice() {
        val text = "This session is being continued from a previous conversation that ran out of context. Summary: Stage 1."
        assertEquals("Context compacted", compactNotice(text, false)?.title)
        assertEquals("Context compacted", compactNotice("Summary only", true)?.title)
        assertNull(compactNotice("Why did it say \"This session is being continued from a previous conversation that ran out of context.\"?", false))
    }

    @Test
    fun taskNotificationRetainsResultWithoutTransportMarkup() {
        val notice =
            taskNotice(
                "<task-notification><task-id>t1</task-id><status>completed</status><summary>Checks complete</summary><result>[\"Tests pass\"]</result></task-notification>"
            )!!
        assertEquals("Background task completed", notice.title)
        assertEquals("Checks complete", notice.summary)
        assertTrue(notice.details.contains("Result" to "[\"Tests pass\"]"))
        assertNull(
            taskNotice(
                "```xml\n<task-notification><summary>Example</summary></task-notification>\n```"
            )
        )
        assertNull(
            taskNotice(
                "<task-notification><summary>First</summary><summary>Second</summary></task-notification>"
            )
        )
        assertNull(taskNotice("<task-notification><summary>Partial"))
        assertNull(taskNotice("<div>Keep code</div>"))
    }

    @Test
    fun taskNotificationWithBackgroundWorkNoteIsStructured() {
        val notice =
            taskNotice(
                "<task-notification><task-id>ae392a3cd7cf6080f</task-id><output-file>/tmp/task.output</output-file><status>completed</status><summary>Agent \"Integrate cold read, ticket, fix kkc batch 1\" finished</summary><note>This agent stopped with background work of its own still running. It may resume on its own when that work completes or reports, and the same task-id notifies again if it does; the result below may be interim.</note><result>Waiting for the suite.</result><usage><subagent_tokens>429083</subagent_tokens><tool_uses>68</tool_uses><duration_ms>4672431</duration_ms></usage></task-notification>"
            )!!
        assertEquals("Agent \"Integrate cold read, ticket, fix kkc batch 1\" finished", notice.summary)
        assertTrue(notice.details.any { it.first == "Note" && it.second.contains("may resume on its own") })
        assertTrue(notice.details.any { it.first == "Result" && it.second == "Waiting for the suite." })
        assertTrue(notice.details.any { it.first == "Usage" && it.second.contains("subagent_tokens: 429083") })
        assertTrue(notice.details.none { it.second.contains("<note>") || it.second.contains("<subagent_tokens>") })
    }

    @Test
    fun messageTimesUseNativeTimestampAndPhoneTimezone() {
        val value =
            messageTimestamp(
                "2026-10-09T15:35:42Z",
                java.time.ZoneId.of("America/New_York"),
                java.util.Locale.US,
            )!!
        assertTrue(value.contains("11:35"))
        assertTrue(value.contains("2026"))
        assertNull(messageTimestamp(""))
        assertNull(messageTimestamp("not a timestamp"))
    }

    @Test
    fun restartedHarnessInSamePaneReplacesEndedSession() {
        fun session(id: String, status: String, time: String, pane: String = "w1:p1") =
            Session(
                json(
                    "id" to id,
                    "status" to status,
                    "lastActivity" to time,
                    "paneId" to pane,
                    "hostId" to "fred",
                )
            )
        val ended = session("old", "ended", "2026-10-19T16:00:00Z")
        assertEquals("new", successorSession(listOf(ended, session("new", "working", "2026-10-19T17:00:00Z")), "old"))
        assertNull(successorSession(listOf(ended, session("other", "working", "2026-10-19T17:00:00Z", "w1:p2")), "old"))
        assertNull(successorSession(listOf(ended, session("older", "idle", "2026-10-19T15:00:00Z")), "old"))
    }

    @Test
    fun sessionsSortPinnedFirstThenByNewestActivityRegardlessOfStatus() {
        fun session(id: String, status: String, time: String, pinned: Boolean = false) =
            Session(
                json("id" to id, "status" to status, "lastActivity" to time, "pinned" to pinned)
            )
        val rows =
            listOf(
                session("idle", "idle", "2026-10-09T15:00:00Z", true),
                session("old", "working", "2026-10-09T10:00:00Z"),
                session("ended", "ended", "2026-10-09T16:00:00Z"),
                session("question", "blocked", "2026-10-09T11:00:00Z"),
                session("new", "working", "2026-10-09T12:00:00Z"),
            )
        assertEquals(
            listOf("idle", "ended", "new", "question", "old"),
            sortedSessions(rows).map { it.id },
        )
        val lastOpened = mapOf("old" to java.time.Instant.parse("2026-10-09T17:00:00Z").toEpochMilli())
        assertEquals(
            listOf("idle", "old", "ended", "new", "question"),
            sortedSessions(rows, lastOpened).map { it.id },
        )
        assertTrue(
            sessionRecencyLabel(
                rows.first { it.id == "old" },
                lastOpened,
                lastOpened.getValue("old"),
            ).startsWith("Opened")
        )
        assertEquals(sortedSessions(rows), sortedSessions(rows.reversed()))
    }

    @Test
    fun groupingByFolderKeepsEachFolderWhereItsNewestSessionSits() {
        fun session(id: String, cwd: String) = Session(json("id" to id, "cwd" to cwd))
        val rows = listOf(session("a", "/p/api"), session("b", "/p/web"), session("c", "/p/api"))
        assertEquals(
            listOf("/p/api" to listOf("a", "c"), "/p/web" to listOf("b")),
            groupByCwd(rows).map { (cwd, members) -> cwd to members.map { it.id } },
        )
    }

    private fun event(id: String, seq: Int, kind: String, text: String, item: String = "a") =
        ChatEvent(
            json(
                "id" to id,
                "sequence" to seq,
                "sourceId" to id,
                "kind" to kind,
                "data" to json("text" to text, "itemId" to item),
            )
        )

    @Test
    fun activityGroupsPreserveMessageBoundariesAndStableIdentity() {
        val rows = listOf(
            event("a", 1, "tool.invocation", "exec"),
            event("b", 2, "tool.output", "result"),
            event("c", 3, "reasoning.summary", "summary"),
            event("d", 4, "assistant.message", "Done"),
            event("e", 5, "tool.invocation", "read"),
            event("f", 6, "artifact.created", "image"),
            event("g", 7, "question", "Choose"),
        )
        val groups = groupConversationActivity(rows)
        assertEquals(listOf(3, 1, 1, 1, 1), groups.map { it.size })
        assertEquals(rows, groups.flatten())
        assertEquals("a", groupConversationActivity(rows.take(2)).first().first().id)
        assertEquals("a", groups.first().first().id)
        assertTrue(groupConversationActivity(emptyList()).isEmpty())
    }

    @Test
    fun acceptedOutgoingBubbleReconcilesByNativeIdOrExactRecentTranscriptText() {
        val started = java.time.Instant.parse("2026-10-11T15:00:00Z").toEpochMilli()
        val outgoing =
            json(
                "idempotencyKey" to "relay-request",
                "prompt" to "Can you give me an update?",
                "startedAtMillis" to started,
                "attachments" to JSONArray(),
            )
        val echo =
            ChatEvent(
                json(
                    "id" to "native-echo",
                    "kind" to "user.message",
                    "timestamp" to "2026-10-11T15:00:03Z",
                    "data" to json("text" to "Can you give me an update?"),
                )
            )
        assertTrue(hasNativeEcho(outgoing, listOf(echo)))
        assertFalse(hasNativeEcho(outgoing, listOf(echo.copy(data = JSONObject(echo.data.toString()).put("timestamp", "2026-10-11T14:59:00Z")))))
        assertFalse(hasNativeEcho(outgoing, listOf(echo.copy(data = JSONObject(echo.data.toString()).put("kind", "assistant.message")))))
        val correlated = echo.copy(data = JSONObject(echo.data.toString()).put("data", json("requestId" to "relay-request")))
        assertTrue(hasNativeEcho(outgoing, listOf(correlated)))
    }

    @Test
    fun replayHasStableIdentityAndOrdering() {
        val a = event("a", 1, "user.message", "Same text")
        val b = event("b", 2, "user.message", "Same text")
        assertEquals(listOf("a", "b"), mergeEvents(listOf(b), listOf(a, b)).map { it.id })
    }

    @Test
    fun streamedMessageIsReplacedByAuthoritativeCompleteMessage() {
        val a = event("a", 1, "assistant.delta", "Hello ")
        val b = event("b", 2, "assistant.delta", "world")
        assertEquals("Hello world", conversationRows(listOf(a, b)).single().text)
        assertEquals(
            "Hello world!",
            conversationRows(listOf(a, b, event("c", 3, "assistant.message", "Hello world!")))
                .single()
                .text,
        )
    }

    @Test
    fun explicitSourceReplacementsRemoveSupersededEvents() {
        val old = event("old", 1, "user.message", "Old")
        val replacement = event("new", 2, "user.message", "New")
        replacement.body.put("replacesEventSourceIds", org.json.JSONArray(listOf("old")))
        assertEquals(listOf("new"), mergeEvents(listOf(old), listOf(replacement)).map { it.id })
    }

    @Test
    fun queueIsNeverTheDefaultWhenNativeSteeringIsSupported() {
        val session =
            Session(
                json(
                    "status" to "working",
                    "capabilities" to json("steerActiveTurn" to true, "queueTask" to true),
                )
            )
        assertEquals(listOf("steer", "queue"), session.modes())
    }

    @Test
    fun capabilityFlagsCannotInventSteering() {
        val session =
            Session(json("status" to "working", "capabilities" to json("sendMessage" to true)))
        assertTrue(session.modes().isEmpty())
    }

    @Test
    fun questionReplyEnvelopeBecomesReadableText() {
        assertEquals(
            "**Which?**\nAlpha",
            displayText(
                "<send_user_message_question_reply>[{\"question\":\"Which?\",\"answer\":\"Alpha\"}]</send_user_message_question_reply>"
            ),
        )
        assertEquals("Hi", displayText("Hi\n[Relay request 12ab-34cd]"))
    }

    @Test
    fun mutationsCarryExactRequestIdAndDoNotRetryOnRejection() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(
                MockResponse().setResponseCode(409).setBody("{\"error\":\"Session replaced\"}")
            )
            val api = RelayApi(server.url("/").toString().trimEnd('/'))
            try {
                api.api(
                    "/api/sessions/test/messages",
                    "POST",
                    json("prompt" to "hello", "idempotencyKey" to "stable-id"),
                )
                fail("Expected rejection")
            } catch (e: ApiFailure) {
                assertEquals(409, e.status)
            }
            val request = server.takeRequest()
            assertEquals("1", request.getHeader("X-RC-Request"))
            assertTrue(request.body.readUtf8().contains("stable-id"))
            assertEquals(1, server.requestCount)
        }
    }

    @Test
    fun pendingQuestionsBlockNewTurnsButKeepExplicitQueueAvailable() {
        val session =
            Session(
                json(
                    "status" to "blocked",
                    "pendingCount" to 1,
                    "capabilities" to json("steerActiveTurn" to true, "queueTask" to true),
                )
            )
        assertEquals(listOf("queue"), session.modes())
    }
}
