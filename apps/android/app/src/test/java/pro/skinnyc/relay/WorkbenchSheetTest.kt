package pro.skinnyc.relay

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

// Reviewer-owned acceptance test for P4. Do not edit; see docs/specs/gallery-android/P4-android-workbench.md.
// Expected keys were produced by the web's JSON.stringify([id, hostId, cwd, generation]) (Node 22).
class WorkbenchSheetTest {
    private fun session(id: String, host: String, cwd: String, generation: String) =
        Session(JSONObject().put("id", id).put("hostId", host).put("cwd", cwd).put("generation", generation))

    @Test fun contextKeyMatchesTypeScript() {
        assertEquals("[\"s1\",\"fred\",\"/home/u/relay\",\"g7\"]", terminalContextKey(session("s1", "fred", "/home/u/relay", "g7")))
        assertEquals(
            "[\"id \\\"q\\\"\",\"h\\\\x\",\"/a/b c/ü/😀/x\\u0001\\u001f\\t\\n\",\"/g\"]",
            terminalContextKey(session("id \"q\"", "h\\x", "/a/b c/ü/😀/x\u0001\u001f\t\n", "/g")),
        )
        // U+2028 stays raw, a lone surrogate is escaped in lower case; '/' is never escaped.
        assertEquals("[\"s\",\"h\",\"/p \\ud800\",\"x\"]", terminalContextKey(session("s", "h", "/p \ud800", "x")))
    }

    @Test fun contextKeyRejectsInvalidContexts() {
        assertNull(terminalContextKey(session("s", "h", "relative/path", "g")))
        assertNull(terminalContextKey(session("s", "h", "/nul\u0000", "g")))
        assertNull(terminalContextKey(session("s", "h", "/ok", "")))
        assertNull(terminalContextKey(session("s", "", "/ok", "g")))
        assertNull(terminalContextKey(session("", "h", "/ok", "g")))
    }

    @Test fun requestPaths() {
        assertEquals("/api/sessions/s%201/workbench-artifacts", WorkbenchPaths.artifacts("s 1", null))
        assertEquals("/api/sessions/s%201/workbench-artifacts?before=42", WorkbenchPaths.artifacts("s 1", 42))
        assertEquals(
            "/api/sessions/s%201/workbench-files?relative=a%20b%2Fc&context=%5B%22k%22%5D",
            WorkbenchPaths.files("s 1", "a b/c", "[\"k\"]"),
        )
        assertEquals("/api/sessions/s/workbench-file?relative=x.png&context=k", WorkbenchPaths.file("s", "x.png", "k"))
        assertEquals("/api/workbench/preview-origins", WorkbenchPaths.PREVIEW_ORIGINS)
    }

    @Test fun relativeNavigation() {
        assertEquals("a", parentRelative("a/b"))
        assertEquals("", parentRelative("a"))
        assertEquals("", parentRelative(""))
        assertEquals("n.txt", childRelative("", "n.txt"))
        assertEquals("a/b/n.txt", childRelative("a/b", "n.txt"))
    }

    @Test fun previewOnlyHttpsApprovedOrigins() {
        val origins = listOf("https://dev.example.ts.net", "https://app.example.ts.net:8443")
        assertTrue(previewAllowed("https://dev.example.ts.net/some/page?q=1", origins))
        assertTrue(previewAllowed("https://app.example.ts.net:8443/", origins))
        assertTrue(previewAllowed("https://dev.example.ts.net:443/x", origins))
        assertFalse(previewAllowed("http://dev.example.ts.net/", origins))
        assertFalse(previewAllowed("https://app.example.ts.net/", origins))
        assertFalse(previewAllowed("https://dev.example.ts.net.evil.com/", origins))
        assertFalse(previewAllowed("javascript:alert(1)", origins))
        assertFalse(previewAllowed("not a url", origins))
    }

    @Test fun fileKinds() {
        assertTrue(isImageName("Shot.PNG"))
        assertTrue(isImageName("a.webp"))
        assertFalse(isImageName("a.svg"))
        assertTrue(looksLikeText("hello\nworld".toByteArray()))
        assertFalse(looksLikeText(byteArrayOf(0x50, 0x00, 0x4b)))
        assertFalse(looksLikeText(ByteArray(256 * 1024 + 1) { 'a'.code.toByte() }))
        assertEquals(20 * 1024 * 1024, MAX_WORKBENCH_UPLOAD)
    }
}
