package pro.skinnyc.relay

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

// Reviewer-owned acceptance test for P2. Do not edit; see docs/specs/gallery-android/P2-android-gallery.md.
class GalleryTest {
    private fun event(id: String, sequence: Long, kind: String, body: JSONObject) =
        ChatEvent(JSONObject().put("id", id).put("sequence", sequence).put("kind", kind).put("sessionId", "s 1").put("data", body))

    @Test fun imagesMatchWebOrderKeysAndGatewayPaths() {
        val images = galleryImages(
            "s 1",
            listOf(
                event("e3", 30, "assistant.message", JSONObject().put("text", "[Report](/work/report.pdf) ![Gamma](/work/gamma.png) ![Delta](/work/delta.webp)")),
                event(
                    "e1", 10, "user.message",
                    JSONObject().put("text", "look").put(
                        "attachments",
                        JSONArray()
                            .put(JSONObject().put("id", "a1").put("name", "shot.png").put("mime", "image/png"))
                            .put(JSONObject().put("id", "a2").put("name", "notes.txt").put("mime", "text/plain")),
                    ),
                ),
                event("e2", 20, "tool.invocation", JSONObject().put("tool", "Read").put("input", JSONObject().put("file_path", "/work/seen.jpg"))),
                event("e4", 40, "tool.invocation", JSONObject().put("tool", "Bash").put("input", JSONObject().put("command", "ls /work/x.png"))),
                event("e5", 50, "assistant.message", JSONObject().put("text", "```\n![Hidden](/work/hidden.png)\n```")),
            ),
        )
        assertEquals(listOf("attachment:a1", "native:e2:0", "native:e3:0", "native:e3:1"), images.map { it.key })
        assertEquals(listOf("shot.png", "seen.jpg", "Gamma", "Delta"), images.map { it.title })
        assertEquals(listOf("shot.png", "seen.jpg", "gamma.png", "delta.webp"), images.map { it.name })
        assertEquals(
            listOf(
                "/api/sessions/s%201/attachments/a1",
                "/api/sessions/s%201/media/e2/0",
                "/api/sessions/s%201/media/e3/0",
                "/api/sessions/s%201/media/e3/1",
            ),
            images.map { it.path },
        )
    }

    @Test fun duplicatesCollapse() {
        val e = event("e1", 1, "assistant.message", JSONObject().put("text", "![A](/work/a.png) ![A again](/work/a.png)"))
        assertEquals(listOf("native:e1:0"), galleryImages("s", listOf(e, e)).map { it.key })
        assertTrue(galleryImages("s", emptyList()).isEmpty())
    }

    @Test fun zoomIsClampedAndPanNeverRevealsEmptySpace() {
        assertEquals(1f, ZoomMath.clampScale(0.4f), 0f)
        assertEquals(5f, ZoomMath.clampScale(9f), 0f)
        assertEquals(2.5f, ZoomMath.clampScale(2.5f), 0f)
        // 400px-wide fitted image in a 400px container at 2x: may move +/-200.
        assertEquals(200f, ZoomMath.clampOffset(900f, 2f, 400f, 400f), 0.01f)
        assertEquals(-200f, ZoomMath.clampOffset(-900f, 2f, 400f, 400f), 0.01f)
        assertEquals(37f, ZoomMath.clampOffset(37f, 2f, 400f, 400f), 0.01f)
        // Smaller than the container on this axis: stays centred.
        assertEquals(0f, ZoomMath.clampOffset(120f, 1.5f, 200f, 800f), 0f)
        assertEquals(0f, ZoomMath.clampOffset(-50f, 1f, 400f, 400f), 0f)
    }
}
