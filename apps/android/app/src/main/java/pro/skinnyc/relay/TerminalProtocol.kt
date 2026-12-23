package pro.skinnyc.relay

import org.json.JSONObject
import java.net.URLEncoder
import java.util.Base64

sealed interface TerminalFrame {
    data object Ready : TerminalFrame
    data class Output(val bytes: String, val full: Boolean) : TerminalFrame
    /** The gateway did not pass typed text on, because a request is waiting for an answer. */
    data class Refused(val approval: Boolean) : TerminalFrame
}

fun parseTerminalFrame(text: String): TerminalFrame? =
    try {
        val obj = JSONObject(text)
        when (obj.optString("type")) {
            "ready" -> TerminalFrame.Ready
            "refused" -> TerminalFrame.Refused(obj.optString("reason") == "approval-open")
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

/** Close code: another device has the keyboard of this agent's terminal. */
const val AGENT_PANE_TAKEN = 4409

/** The agent's own terminal. One device controls it; the others watch until they take over. */
fun agentPaneStreamPath(id: String, key: String, cols: Int, rows: Int, control: Boolean, takeover: Boolean): String =
    "/api/sessions/" + enc(id) + "/agent-pane/stream?key=" + enc(key) +
        "&mode=" + (if (control) "control" else "observe") +
        "&cols=" + cols.coerceIn(2, 300) + "&rows=" + rows.coerceIn(2, 120) +
        (if (takeover) "&takeover=1" else "")

fun agentTypeAnywayMessage(): String = JSONObject().put("type", "agent.type-anyway").toString()

fun terminalProvisionBody(key: String): JSONObject = JSONObject().put("key", key)
