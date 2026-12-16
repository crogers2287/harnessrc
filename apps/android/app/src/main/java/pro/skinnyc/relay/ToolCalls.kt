package pro.skinnyc.relay

import androidx.compose.runtime.Immutable
import org.json.JSONArray
import org.json.JSONObject

enum class ToolState { Running, Done, Failed, NoResult }

/**
 * One tool call as Pimote presents it: the invocation and its result folded into a single card.
 * [kind] is shell | read | edit | write | search | tool; [primary] is the command, path, query or
 * tool name with its first argument. Built from native events only; nothing is inferred from text.
 */
@Immutable
class ToolCall(
    val key: String,
    val name: String,
    val kind: String,
    val primary: String,
    val state: ToolState,
    val rawStatus: String,
    val output: String,
    val path: String?,
    /** Unified-style preview lines (`+`/`-` prefixed) for edits and writes. */
    val diff: List<String>,
    val adds: Int,
    val dels: Int,
    val rows: List<ChatRow>,
) {
    val outputLines = if (output.isEmpty()) 0 else output.count { it == '\n' } + 1
}

@Immutable
sealed interface ActivityItem {
    val key: String

    class Tool(val call: ToolCall) : ActivityItem {
        override val key get() = call.key
    }

    class Reasoning(val row: ChatRow) : ActivityItem {
        override val key get() = row.id
    }

    /** Diffs, file changes, plans: rendered as a plain disclosure card. */
    class Other(val row: ChatRow) : ActivityItem {
        override val key get() = row.id
    }
}

private fun identity(row: ChatRow) =
    listOf("toolCallId", "toolId", "callId").firstNotNullOfOrNull { row.event.body.str(it).takeIf { v -> v.isNotBlank() } }

private fun input(row: ChatRow): Any? =
    when (val raw = row.event.body.opt("input")) {
        is String -> runCatching { JSONObject(raw) }.getOrElse { raw }
        else -> raw
    }

private val shellTools = setOf("bash", "shell", "exec", "exec_command", "run_shell_command", "local_shell", "terminal", "command")
private val readTools = setOf("read", "view", "read_file", "view_image", "cat", "notebookread")
private val editTools = setOf("edit", "multiedit", "str_replace", "str_replace_based_edit_tool", "apply_patch", "replace", "notebookedit")
private val writeTools = setOf("write", "create", "write_file", "create_file")
private val searchTools = setOf("grep", "glob", "search", "find", "ls", "list", "web_search", "websearch", "webfetch", "fetch", "codebase_search")

fun toolKind(name: String): String {
    val n = name.lowercase().substringAfterLast("__")
    return when (n) {
        in shellTools -> "shell"
        in readTools -> "read"
        in editTools -> "edit"
        in writeTools -> "write"
        in searchTools -> "search"
        else -> "tool"
    }
}

private fun JSONObject.firstString(vararg keys: String) =
    keys.firstNotNullOfOrNull { k -> (opt(k) as? String)?.takeIf { it.isNotBlank() } }

private fun commandText(value: Any?): String =
    when (value) {
        is String -> value
        is JSONArray -> (0 until value.length()).joinToString(" ") { value.optString(it) }
        is JSONObject -> value.firstString("command", "cmd")
            ?: (value.opt("command") as? JSONArray)?.let(::commandText)
            ?: value.firstString("description").orEmpty()
        else -> ""
    }

private fun primaryOf(kind: String, name: String, input: Any?): Pair<String, String?> {
    val obj = input as? JSONObject
    return when (kind) {
        "shell" -> commandText(input).let { cmd ->
            // Codex wraps commands as ["bash", "-lc", "…"]; show the script.
            Regex("^(?:/bin/)?(?:ba|z)?sh -lc (.*)$", RegexOption.DOT_MATCHES_ALL).find(cmd)?.groupValues?.get(1)?.trim('\'', '"') ?: cmd
        } to null
        "read", "edit", "write" -> {
            val path = obj?.firstString("file_path", "path", "filePath", "notebook_path", "image_path")
                ?: (input as? String)?.let { patchPath(it) }
            (path ?: name) to path
        }
        "search" -> (obj?.firstString("pattern", "query", "glob", "url", "path") ?: name) to null
        else -> {
            val first = obj?.keys()?.asSequence()?.firstNotNullOfOrNull { k -> (obj.opt(k) as? String)?.takeIf { it.isNotBlank() }?.let { "$k=$it" } }
            (if (first == null) name else "$name $first") to null
        }
    }
}

private fun patchPath(patch: String) =
    Regex("^\\*\\*\\* (?:Update|Add|Delete) File: (.+)$", RegexOption.MULTILINE).find(patch)?.groupValues?.get(1)?.trim()

private fun lines(text: String) = if (text.isEmpty()) emptyList() else text.split('\n')

/** `+`/`-` preview lines for an edit or write, from the native input only. */
fun toolDiff(kind: String, input: Any?): List<String> {
    if (kind == "write") {
        val content = (input as? JSONObject)?.firstString("content", "file_text") ?: return emptyList()
        return lines(content).map { "+$it" }
    }
    if (kind != "edit") return emptyList()
    if (input is String) // apply_patch
        return input.split('\n').filter { (it.startsWith("+") && !it.startsWith("+++")) || (it.startsWith("-") && !it.startsWith("---")) }
    val obj = input as? JSONObject ?: return emptyList()
    fun pair(edit: JSONObject) =
        lines(edit.str("old_string", edit.str("old_str"))).map { "-$it" } + lines(edit.str("new_string", edit.str("new_str"))).map { "+$it" }
    val edits = obj.optJSONArray("edits")
    if (edits != null) return edits.objects().flatMap(::pair)
    (obj.opt("patch") as? String)?.let { return toolDiff("edit", it) }
    return pair(obj)
}

private fun resultText(row: ChatRow): String {
    val body = row.event.body
    return body.str("text").ifBlank {
        when (val output = body.opt("output")) {
            is String -> output
            null, JSONObject.NULL -> ""
            else -> output.toString()
        }
    }
}

private fun failed(row: ChatRow): Boolean {
    val body = row.event.body
    return body.optBoolean("error") || body.optBoolean("isError") ||
        body.str("status").lowercase() in setOf("failed", "error", "declined", "rejected")
}

/**
 * Pairs tool invocations with their outputs/completions by native call ID (an unidentified result
 * closes the single unidentified open call, as in [activeToolCalls]) and keeps reasoning and other
 * activity in order. [active] holds the IDs of invocations that are still running.
 */
fun activityItems(rows: List<ChatRow>, active: Set<String>): List<ActivityItem> {
    class Open(val invocation: ChatRow?, val results: MutableList<ChatRow> = mutableListOf())
    val order = mutableListOf<Any>() // Open or ActivityItem
    val open = mutableListOf<Open>()
    rows.forEach { row ->
        when (row.kind) {
            "tool.invocation" -> Open(row).also { open.add(it); order.add(it) }
            "tool.output", "tool.completion" -> {
                val id = identity(row)
                var target = if (id == null) null else open.firstOrNull { it.invocation != null && identity(it.invocation) == id }
                if (target == null && id == null) target = open.singleOrNull { it.invocation != null && identity(it.invocation) == null }
                if (target == null) target = Open(null).also { order.add(it) } else open.remove(target)
                target.results.add(row)
            }
            "reasoning.summary" -> order.add(ActivityItem.Reasoning(row))
            else -> order.add(ActivityItem.Other(row))
        }
    }
    return order.map { entry ->
        if (entry is ActivityItem) entry
        else {
            entry as Open
            val first = entry.invocation ?: entry.results.first()
            val name = first.event.body.str("tool").ifBlank { entry.results.firstNotNullOfOrNull { it.event.body.str("tool").ifBlank { null } } ?: "tool" }
            val kind = toolKind(name)
            val args = input(first)
            val (found, path) = primaryOf(kind, name, args)
            val primary = found.ifBlank { name }
            val result = entry.results.lastOrNull()
            val raw = result?.event?.body?.str("status").orEmpty()
            val state = when {
                entry.results.any(::failed) -> ToolState.Failed
                result != null && raw.lowercase() !in setOf("inprogress", "in_progress", "running", "pending") -> ToolState.Done
                entry.invocation != null && entry.invocation.id in active -> ToolState.Running
                result != null -> ToolState.Running
                else -> ToolState.NoResult
            }
            val diff = toolDiff(kind, args)
            ActivityItem.Tool(
                ToolCall(
                    key = first.id,
                    name = name,
                    kind = kind,
                    primary = primary,
                    state = state,
                    rawStatus = raw,
                    output = entry.results.joinToString("\n") { resultText(it) }.trimEnd(),
                    path = path,
                    diff = diff,
                    adds = diff.count { it.startsWith("+") },
                    dels = diff.count { it.startsWith("-") },
                    rows = listOfNotNull(entry.invocation) + entry.results,
                )
            )
        }
    }
}
