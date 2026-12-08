package pro.skinnyc.relay

import java.net.URLEncoder
import org.json.JSONObject

data class GalleryImage(val key: String, val path: String, val name: String, val title: String)

private fun enc(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

private val imageMimes = setOf("image/png", "image/jpeg", "image/webp", "image/gif")

fun galleryImages(sessionId: String, events: List<ChatEvent>): List<GalleryImage> {
    val images = mutableListOf<GalleryImage>()
    val seenKeys = mutableSetOf<String>()
    val seenEvents = mutableSetOf<String>()
    for (event in events.sortedBy { it.sequence }) {
        if (!seenEvents.add(event.id)) continue
        val body = event.body
        val seenPaths = mutableSetOf<String>()
        body.optJSONArray("attachments")?.let { attachments ->
            for (i in 0 until attachments.length()) {
                val att = attachments.optJSONObject(i) ?: continue
                if (att.str("mime") !in imageMimes) continue
                val key = "attachment:${att.str("id")}"
                if (!seenKeys.add(key)) continue
                val name = att.str("name")
                images.add(GalleryImage(key, "/api/sessions/${enc(sessionId)}/attachments/${enc(att.str("id"))}", name, name))
            }
        }
        conversationFiles(event.kind, body).forEachIndexed { index, file ->
            val path = file.str("path")
            if (mediaType(path) != "image" || !seenPaths.add(path)) return@forEachIndexed
            val key = "native:${event.id}:$index"
            if (!seenKeys.add(key)) return@forEachIndexed
            val name = path.substringAfterLast('/')
            images.add(GalleryImage(key, "/api/sessions/${enc(sessionId)}/media/${enc(event.id)}/$index", name, file.str("description").ifBlank { name }))
        }
    }
    return images
}

object ZoomMath {
    const val MIN = 1f; const val MAX = 5f
    fun clampScale(scale: Float): Float = scale.coerceIn(MIN, MAX)
    fun clampOffset(offset: Float, scale: Float, content: Float, container: Float): Float {
        val maxTravel = ((content * scale - container) / 2f).coerceAtLeast(0f)
        return offset.coerceIn(-maxTravel, maxTravel)
    }
}