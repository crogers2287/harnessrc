package pro.skinnyc.relay

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class TerminalPromptTest {
    private val now = java.time.Instant.parse("2026-12-14T12:00:00Z").toEpochMilli()

    private fun session(status: String = "blocked", ownership: String = "herdr-cli") =
        Session(JSONObject().put("id", "s1").put("status", status).put("ownership", ownership))

    private fun request(status: String, expiresAt: String = "2026-12-14T12:10:00Z") =
        JSONObject().put("id", "i1").put("status", status).put("expiresAt", expiresAt)

    @Test fun blockedCliSessionWithoutOpenRequestShowsTheTerminal() {
        assertTrue(terminalPromptEligible(session(), emptyList(), now))
        // Finished or expired requests no longer explain the block.
        assertTrue(terminalPromptEligible(session(), listOf(request("resolved"), request("expired")), now))
        assertTrue(terminalPromptEligible(session(), listOf(request("pending", "2026-12-14T11:59:00Z")), now))
    }

    @Test fun openRequestsOtherStatesAndOwnersAreLeftAlone() {
        for (status in listOf("pending", "responding", "answered", "uncertain"))
            assertFalse(status, terminalPromptEligible(session(), listOf(request(status)), now))
        assertFalse(terminalPromptEligible(session("working"), emptyList(), now))
        assertFalse(terminalPromptEligible(session("idle"), emptyList(), now))
        assertFalse(terminalPromptEligible(session(ownership = "gateway-native"), emptyList(), now))
        assertFalse(terminalPromptEligible(null, emptyList(), now))
    }

    @Test fun screenTextIsCleanedAndCappedToItsTail() {
        assertNull(terminalPromptText(JSONObject().put("error", "No terminal prompt to show")))
        assertEquals(
            "☐ Deploy\n\n❯ 1. Yes\n  2. No",
            terminalPromptText(JSONObject().put("text", "\u001b[1m☐ Deploy\u001b[0m\n\n❯ 1. Yes\n  2. No\u0007\n\n")),
        )
        assertEquals("", terminalPromptText(JSONObject().put("text", "")))
        val long = (0 until 2000).joinToString("\n") { "line $it ${"x".repeat(20)}" }
        val capped = terminalPromptText(JSONObject().put("text", long))!!
        assertTrue(capped.length <= TERMINAL_PROMPT_MAX_CHARS)
        assertTrue(capped.startsWith("line "))
        assertTrue(capped.endsWith("line 1999 ${"x".repeat(20)}"))
    }
}
