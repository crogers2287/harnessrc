package pro.skinnyc.relay

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class TeamBoardTest {
    private fun agent(id: String, kind: String = "", group: String = "", label: String = "", phase: String = "", status: String = "working") =
        TeamAgent(JSONObject().put("id", id).put("name", id).put("kind", kind).put("group", group).put("groupLabel", label).put("phase", phase).put("status", status))

    @Test fun groupsTeamsAndWorkflowPhasesBeforePlainSubagents() {
        val groups = agentGroups(listOf(
            agent("explore"),
            agent("core", "workflow", "wf_1", "game-build", "Build"),
            agent("counter", "teammate", "session-a", "session-a"),
            agent("qa", "workflow", "wf_1", "game-build", "Verify", "ended"),
            agent("poet", "teammate", "session-a", "session-a"),
        ))
        assertEquals(listOf("Workflow game-build", "Team session-a", "Sub-agents"), groups.map { it.title })
        assertEquals(listOf("Build", "Verify"), groups[0].phases.map { it.first })
        assertTrue(groups[1].teammates)
        assertEquals(listOf("counter", "poet"), groups[1].phases.single().second.map { it.name })
        assertFalse(groups[2].teammates)
    }

    @Test fun liveStatusAndMissingFieldsAreSafe() {
        val blank = TeamAgent(JSONObject().put("id", "x"))
        assertEquals("Agent", blank.name)
        assertEquals("subagent", blank.kind)
        assertFalse(blank.live)
        assertTrue(agent("w", status = "blocked").live)
        assertEquals("Ended", agentStatusLabel("ended"))
        assertEquals("Recorded", agentStatusLabel("observed"))
    }

    @Test fun relativeTimes() {
        val now = java.time.Instant.parse("2026-12-13T12:00:00Z").toEpochMilli()
        assertEquals("just now", teamAgo("2026-12-13T11:59:55Z", now))
        assertEquals("30s ago", teamAgo("2026-12-13T11:59:30Z", now))
        assertEquals("5m ago", teamAgo("2026-12-13T11:55:00Z", now))
        assertEquals("2h ago", teamAgo("2026-12-13T10:00:00Z", now))
        assertEquals("", teamAgo("not a time", now))
    }
}
