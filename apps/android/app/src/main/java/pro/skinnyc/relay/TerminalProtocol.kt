package pro.skinnyc.relay

import org.json.JSONObject
import java.net.URLEncoder
import java.util.Base64

sealed interface TerminalFrame {
    data object Ready : TerminalFrame
    data class Output(val bytes: String, val full: Boolean) : TerminalFrame
}

fun parseTerminalFrame(text: String): TerminalFrame? =
    try {
        val obj = JSONObject(text)
        when (obj.optString("type")) {
            "ready" -> TerminalFrame.Ready
            "terminal.frame" -> {
                if (obj.optString("encoding") != "ansi") null
                else if (!obj.has("bytes")) null
                else TerminalFrame.Output(obj.getString("bytes"), obj.optBoolean("full", false))
            }
            else -> null
        }
    } catch (_: Exception) {
        null
    }

const val TERMINAL_INPUT_CHUNK = 8192

fun terminalInputMessages(bytes: ByteArray): List<String> =
    bytes.toList().chunked(TERMINAL_INPUT_CHUNK).map { slice ->
        JSONObject()
            .put("type", "terminal.input")
            .put("bytes", Base64.getEncoder().encodeToString(slice.toByteArray()))
            .toString()
    }

private fun enc(x: String) = URLEncoder.encode(x, "UTF-8").replace("+", "%20")

fun terminalResizeMessage(cols: Int, rows: Int): String =
    JSONObject()
        .put("type", "terminal.resize")
        .put("cols", cols.coerceIn(2, 300))
        .put("rows", rows.coerceIn(2, 120))
        .toString()

fun terminalPath(id: String): String = "/api/sessions/" + enc(id) + "/workbench-terminal"

fun terminalStreamPath(id: String, key: String, cols: Int, rows: Int): String =
    terminalPath(id) + "/stream?key=" + enc(key) +
        "&cols=" + cols.coerceIn(2, 300) + "&rows=" + rows.coerceIn(2, 120)

fun terminalProvisionBody(key: String): JSONObject = JSONObject().put("key", key)