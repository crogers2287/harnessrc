package pro.skinnyc.relay

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.Base64

// Reviewer-owned acceptance test for P5. Do not edit; see docs/specs/gallery-android/P5-android-terminal.md.
class TerminalProtocolTest {
    @Test fun parsesServerFrames() {
        assertEquals(TerminalFrame.Ready, parseTerminalFrame("{\"type\":\"ready\"}"))
        assertEquals(
            TerminalFrame.Output("aGk=", full = true),
            parseTerminalFrame("{\"type\":\"terminal.frame\",\"encoding\":\"ansi\",\"bytes\":\"aGk=\",\"full\":true}"),
        )
        assertEquals(
            TerminalFrame.Output("aGk=", full = false),
            parseTerminalFrame("{\"type\":\"terminal.frame\",\"encoding\":\"ansi\",\"bytes\":\"aGk=\"}"),
        )
        assertNull(parseTerminalFrame("{\"type\":\"terminal.frame\",\"encoding\":\"ansi\"}"))
        assertNull(parseTerminalFrame("{\"type\":\"other\"}"))
        assertNull(parseTerminalFrame("not json"))
    }

    @Test fun inputIsChunkedAt8192RawBytes() {
        val bytes = ByteArray(8192 * 2 + 5) { (it % 251).toByte() }
        val messages = terminalInputMessages(bytes)
        assertEquals(3, messages.size)
        val decoded = messages.map { JSONObject(it) }
        decoded.forEach { assertEquals("terminal.input", it.getString("type")); assertEquals(2, it.length()) }
        val sizes = decoded.map { Base64.getDecoder().decode(it.getString("bytes")).size }
        assertEquals(listOf(8192, 8192, 5), sizes)
        val joined = decoded.flatMap { Base64.getDecoder().decode(it.getString("bytes")).toList() }.toByteArray()
        assertArrayEquals(bytes, joined)
        assertEquals(emptyList<String>(), terminalInputMessages(ByteArray(0)))
    }

    @Test fun resizeIsClamped() {
        fun r(cols: Int, rows: Int) = JSONObject(terminalResizeMessage(cols, rows))
        assertEquals(2, r(1, 1).getInt("cols")); assertEquals(2, r(1, 1).getInt("rows"))
        assertEquals(300, r(999, 999).getInt("cols")); assertEquals(120, r(999, 999).getInt("rows"))
        assertEquals("terminal.resize", r(80, 24).getString("type"))
        assertEquals(3, r(80, 24).length())
    }

    @Test fun streamAndProvisionPaths() {
        assertEquals(
            "/api/sessions/s%201/workbench-terminal/stream?key=%5B%22k%22%5D&cols=80&rows=24",
            terminalStreamPath("s 1", "[\"k\"]", 80, 24),
        )
        assertEquals("/api/sessions/s%201/workbench-terminal", terminalPath("s 1"))
        assertEquals("{\"key\":\"[\\\"a\\\"]\"}", terminalProvisionBody("[\"a\"]").toString())
    }
}
