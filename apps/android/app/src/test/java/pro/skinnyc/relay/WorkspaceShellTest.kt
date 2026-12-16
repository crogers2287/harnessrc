package pro.skinnyc.relay

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

// Reviewer-owned acceptance test for P3. Do not edit; see docs/specs/gallery-android/P3-android-shell.md.
class WorkspaceShellTest {
    private fun session(id: String, cwd: String, host: String = "fred", status: String = "idle", pending: Int = 0, activity: String = "2026-12-01T10:00:00Z", project: String = "") =
        Session(
            JSONObject().put("id", id).put("cwd", cwd).put("hostId", host).put("status", status)
                .put("pendingCount", pending).put("lastActivity", activity).put("project", project).put("harness", "claude")
        )

    @Test fun dotToneMatchesWeb() {
        assertEquals(DotTone.WAIT, dotTone(session("a", "/x", pending = 1, status = "working")))
        assertEquals(DotTone.WAIT, dotTone(session("a", "/x", status = "blocked")))
        assertEquals(DotTone.RUN, dotTone(session("a", "/x", status = "working")))
        assertEquals(DotTone.FAIL, dotTone(session("a", "/x", status = "ended")))
        assertEquals(DotTone.FAIL, dotTone(session("a", "/x", status = "offline")))
        assertEquals(DotTone.IDLE, dotTone(session("a", "/x", status = "idle")))
    }

    @Test fun projectNameIsLastPathSegment() {
        assertEquals("relay", projectName(session("a", "/home/u/relay/")))
        assertEquals("Proj", projectName(session("a", "", project = "Proj")))
        assertEquals("No directory", projectName(session("a", "")))
    }

    @Test fun projectGroupsByHostAndCwdMostRecentFirst() {
        val old = session("old", "/w/alpha", activity = "2026-12-01T09:00:00Z")
        val newer = session("new", "/w/alpha", activity = "2026-12-01T12:00:00Z")
        val beta = session("beta", "/w/beta", activity = "2026-12-01T11:00:00Z")
        val otherHost = session("randy", "/w/alpha", host = "randy", activity = "2026-12-01T08:00:00Z")
        val groups = projectGroups(listOf(old, beta, otherHost, newer), emptyMap())
        assertEquals(listOf("alpha", "beta", "alpha"), groups.map { it.name })
        assertEquals(listOf("fred", "fred", "randy"), groups.map { it.host })
        assertEquals(listOf("new", "old"), groups[0].sessions.map { it.id })
        assertNotEquals(groups[0].key, groups[2].key)
        // Opening a session counts as activity, like the existing drawer order.
        val reordered = projectGroups(listOf(old, beta, otherHost, newer), mapOf("randy" to java.time.Instant.parse("2026-12-02T00:00:00Z").toEpochMilli()))
        assertEquals("randy", reordered[0].host)
    }

    @Test fun openTabsAppendDedupeAndCap() {
        var ids = listOf<String>()
        ids = OpenTabs.open(ids, "a"); ids = OpenTabs.open(ids, "b"); ids = OpenTabs.open(ids, "a")
        assertEquals(listOf("a", "b"), ids)
        ids = (1..OpenTabs.CAP).map { "s$it" }
        ids = OpenTabs.open(ids, "new")
        assertEquals(OpenTabs.CAP, ids.size)
        assertEquals("new", ids.last())
        assertFalse("s1" in ids)
    }

    @Test fun closingSelectsNeighbour() {
        val ids = listOf("a", "b", "c")
        assertEquals(listOf("a", "c") to "c", OpenTabs.close(ids, "b", selected = "b"))
        assertEquals(listOf("a", "b") to "b", OpenTabs.close(ids, "c", selected = "c"))
        assertEquals(listOf("b", "c") to "c", OpenTabs.close(ids, "a", selected = "c"))
        assertEquals(emptyList<String>() to null, OpenTabs.close(listOf("a"), "a", selected = "a"))
    }

    @Test fun pruneAndPersistRoundTrip() {
        assertEquals(listOf("a", "c"), OpenTabs.prune(listOf("a", "gone", "c"), setOf("a", "c", "d")))
        val ids = listOf("a", "b c", "d")
        assertEquals(ids, OpenTabs.decode(OpenTabs.encode(ids)))
        assertEquals(emptyList<String>(), OpenTabs.decode(""))
        assertEquals(emptyList<String>(), OpenTabs.decode(null))
    }

    @Test fun paletteRequiresEveryWord() {
        assertTrue(paletteMatches("rel fred", "Relay fix · fred · /home/u/relay"))
        assertTrue(paletteMatches("  ", "anything"))
        assertTrue(paletteMatches("FRED", "fred"))
        assertFalse(paletteMatches("relay randy", "Relay fix · fred · /home/u/relay"))
    }
}
