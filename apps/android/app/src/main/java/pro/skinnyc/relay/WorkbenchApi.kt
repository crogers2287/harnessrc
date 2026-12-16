package pro.skinnyc.relay

import java.net.URI
import java.net.URLEncoder

private fun escapeJsonString(s: String): String {
    val sb = StringBuilder()
    var i = 0
    while (i < s.length) {
        val c = s[i]
        when {
            c == '"' -> sb.append("\\\"")
            c == '\\' -> sb.append("\\\\")
            c == '\b' -> sb.append("\\b")
            c == '\u000C' -> sb.append("\\f")
            c == '\n' -> sb.append("\\n")
            c == '\r' -> sb.append("\\r")
            c == '\t' -> sb.append("\\t")
            c.code < 0x20 -> sb.append("\\u00").append(String.format("%02x", c.code))
            Character.isHighSurrogate(c) -> {
                if (i + 1 < s.length && Character.isLowSurrogate(s[i + 1])) {
                    sb.append(c).append(s[i + 1])
                    i++
                } else {
                    sb.append("\\u").append(String.format("%04x", c.code))
                }
            }
            Character.isLowSurrogate(c) -> sb.append("\\u").append(String.format("%04x", c.code))
            else -> sb.append(c)
        }
        i++
    }
    return sb.toString()
}

fun jsonStringify(values: List<String>): String {
    val sb = StringBuilder("[")
    values.forEachIndexed { i, v ->
        if (i > 0) sb.append(',')
        sb.append('"').append(escapeJsonString(v)).append('"')
    }
    return sb.append(']').toString()
}

fun terminalContextKey(s: Session): String? {
    val id = s.id
    val hostId = s.data.str("hostId")
    val generation = s.data.str("generation")
    val cwd = s.cwd
    if (id.isEmpty() || hostId.isEmpty() || generation.isEmpty()) return null
    if (!cwd.startsWith('/') || cwd.indexOf('\u0000') >= 0) return null
    return jsonStringify(listOf(id, hostId, cwd, generation))
}

object WorkbenchPaths {
    const val PREVIEW_ORIGINS = "/api/workbench/preview-origins"

    private fun enc(x: String): String =
        URLEncoder.encode(x, "UTF-8").replace("+", "%20")

    fun artifacts(id: String, before: Long?): String {
        val base = "/api/sessions/${enc(id)}/workbench-artifacts"
        return if (before != null) "$base?before=$before" else base
    }

    fun files(id: String, relative: String, key: String): String =
        "/api/sessions/${enc(id)}/workbench-files?relative=${enc(relative)}&context=${enc(key)}"

    fun file(id: String, relative: String, key: String): String =
        "/api/sessions/${enc(id)}/workbench-file?relative=${enc(relative)}&context=${enc(key)}"
}

fun parentRelative(rel: String): String {
    if (rel.isEmpty()) return ""
    val idx = rel.lastIndexOf('/')
    return if (idx < 0) "" else rel.substring(0, idx)
}

fun childRelative(dir: String, name: String): String =
    if (dir.isEmpty()) name else "$dir/$name"

fun previewAllowed(url: String, origins: List<String>): Boolean {
    return try {
        val uri = URI(url)
        if (uri.scheme != "https") return false
        val host = uri.host ?: return false
        val port = uri.port
        val origin = buildString {
            append("https://")
            append(host.lowercase())
            if (port != -1 && port != 443) {
                append(':').append(port)
            }
        }
        origins.any { it.trimEnd('/').lowercase() == origin }
    } catch (e: Exception) {
        false
    }
}

fun isImageName(name: String): Boolean {
    val dot = name.lastIndexOf('.')
    if (dot < 0) return false
    return name.substring(dot + 1).lowercase() in
        setOf("png", "jpg", "jpeg", "gif", "webp", "bmp")
}

fun looksLikeText(bytes: ByteArray): Boolean =
    bytes.size <= 256 * 1024 && bytes.none { it == 0.toByte() }

const val MAX_WORKBENCH_UPLOAD = 20 * 1024 * 1024