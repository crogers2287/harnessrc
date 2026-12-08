package pro.skinnyc.relay

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

// Reviewer-owned acceptance test for P6. Do not edit; mirrors web cleanupCandidates() in WorkspaceCleanup.tsx.
class WorkspaceCleanupTest {
    private val now = java.time.Instant.parse("2026-12-08T00:00:00Z").toEpochMilli()
    private val old = "2026-10-01T00:00:00Z"
    private fun s(id: String, status: String = "ended", activity: String = old, f: JSONObject.() -> Unit = {}) =
        Session(JSONObject().put("id", id).put("status", status).put("lastActivity", activity).put("canManage", true).apply(f))

    @Test fun onlyOldInactiveManageableSessionsAreCandidates() {
        val sessions = listOf(
            s("ended-old"),
            s("saved-old", status = "idle") { put("presence", "saved"); put("connected", false) },
            s("saved-connected", status = "idle") { put("presence", "saved"); put("connected", true) },
            s("recent", activity = "2026-12-01T00:00:00Z"),
            s("working", status = "working"),
            s("blocked", status = "blocked"),
            s("unknown", status = "unknown"),
            s("idle-live", status = "idle"),
            s("pinned") { put("pinned", true) },
            s("archived") { put("archived", true) },
            s("unmanaged") { put("canManage", false) },
            s("pending") { put("pendingCount", 1) },
            s("queued") { put("queuedCount", 2) },
            s("open-tab"),
            s("drafted"),
            s("recently-opened"),
            s("bad-date", activity = "nope"),
        )
        val got = cleanupCandidates(
            sessions,
            openIds = listOf("open-tab"),
            lastOpened = mapOf("recently-opened" to java.time.Instant.parse("2026-12-07T00:00:00Z").toEpochMilli()),
            now = now,
            hasDraft = { it == "drafted" },
        ).map { it.id }
        assertEquals(listOf("ended-old", "saved-old"), got)
    }

    @Test fun protectedIdsAreOpenTabsAndDrafts() {
        val sessions = listOf(s("a"), s("b"), s("c"))
        assertEquals(listOf("a", "c"), protectedSessionIds(sessions, listOf("a"), hasDraft = { it == "c" }))
    }

    @Test fun archiveBody() {
        val body = archiveRequestBody(listOf("x", "y"), listOf("p"))
        assertEquals("[\"x\",\"y\"]", body.getJSONArray("ids").toString())
        assertEquals("[\"p\"]", body.getJSONArray("protectedIds").toString())
        assertEquals(2, body.length())
    }
}
