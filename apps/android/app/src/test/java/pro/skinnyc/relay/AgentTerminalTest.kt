package pro.skinnyc.relay

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AgentTerminalTest {
    @Test fun agentStreamPathCarriesModeAndTakeover() {
        assertEquals(
            "/api/sessions/s%201/agent-pane/stream?key=k&mode=control&cols=80&rows=24",
            agentPaneStreamPath("s 1", "k", 80, 24, control = true, takeover = false),
        )
        assertTrue(agentPaneStreamPath("s", "k", 80, 24, control = true, takeover = true).endsWith("&takeover=1"))
        assertTrue(agentPaneStreamPath("s", "k", 999, 1, control = false, takeover = false).endsWith("&mode=observe&cols=300&rows=2"))
    }

    @Test fun refusalsSayWhichPromptIsOpen() {
        assertEquals(TerminalFrame.Refused(true), parseTerminalFrame("""{"type":"refused","reason":"approval-open"}"""))
        assertEquals(TerminalFrame.Refused(false), parseTerminalFrame("""{"type":"refused","reason":"prompt-open"}"""))
    }

    @Test fun approvalShowsTheWholeRequest() {
        assertEquals("ls", approvalContextText(JSONObject("""{"command":"ls"}""")))
        assertEquals("", approvalContextText(JSONObject("{}")))
        val text = approvalContextText(JSONObject("""{"input":{"command":"rm a\nrm b","dangerouslyDisableSandbox":true}}"""))
        assertTrue(text.startsWith("rm a\nrm b\n\n"))
        assertTrue(text.contains("dangerouslyDisableSandbox"))
        assertTrue(approvalContextText(JSONObject("""{"input":{"file_path":"/x"}}""")).contains("file_path"))
    }
}
