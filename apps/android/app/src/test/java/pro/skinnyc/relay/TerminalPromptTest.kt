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
        // Live sessions qualify; the gateway decides whether a prompt or menu is on screen.
        assertTrue(terminalPromptEligible(session("working"), emptyList(), now))
        assertTrue(terminalPromptEligible(session("idle"), emptyList(), now))
        for (status in listOf("ended", "offline", "done"))
            assertFalse(status, terminalPromptEligible(session(status), emptyList(), now))
        assertFalse(terminalPromptEligible(session(ownership = "gateway-native"), emptyList(), now))
        assertFalse(terminalPromptEligible(null, emptyList(), now))
        // Claude's folder-trust question comes before it has a session of its own.
        val starting = session(ownership = "observed")
        assertFalse(terminalPromptEligible(starting, emptyList(), now))
        starting.data.put("nativeSessionId", "unbound:term")
        assertTrue(terminalPromptEligible(starting, emptyList(), now))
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

    @Test fun menuIsReadAndAnsweredWithWhatWasSeen() {
        val body = JSONObject().put("text", "trust?")
            .put("menu", JSONObject().put("options", org.json.JSONArray(listOf("No, exit", "Yes, I trust this folder"))).put("selected", 1))
        val menu = terminalMenu(body)!!
        assertEquals(listOf("No, exit", "Yes, I trust this folder"), menu.options)
        assertEquals(1, menu.selected)
        val answer = terminalChoiceBody(menu, 0)
        assertEquals(0, answer.getInt("choice"))
        assertEquals(1, answer.getJSONObject("seen").getInt("selected"))
        assertEquals("No, exit", answer.getJSONObject("seen").getJSONArray("options").getString(0))
        assertNull(terminalMenu(JSONObject().put("text", "plain")))
        assertNull(terminalMenu(JSONObject().put("menu", JSONObject().put("options", org.json.JSONArray(listOf("Only"))).put("selected", 0))))
        assertNull(terminalMenu(JSONObject().put("menu", JSONObject().put("options", org.json.JSONArray(listOf("A", "B"))).put("selected", 5))))
    }
}
