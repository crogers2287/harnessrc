package pro.skinnyc.relay

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ToolCallsTest {
    private var seq = 0
    private fun row(kind: String, data: JSONObject) =
        ChatRow.of(ChatEvent(json("id" to "e${++seq}", "sequence" to seq, "kind" to kind, "data" to data)))

    private fun calls(rows: List<ChatRow>, active: Set<String> = emptySet()) =
        activityItems(rows, active).filterIsInstance<ActivityItem.Tool>().map { it.call }

    @Test
    fun parallelCallsPairByNativeId() {
        val a = row("tool.invocation", json("tool" to "Bash", "toolId" to "a", "input" to json("command" to "npm test")))
        val b = row("tool.invocation", json("tool" to "Read", "toolId" to "b", "input" to json("file_path" to "/src/App.kt")))
        val outB = row("tool.output", json("toolId" to "b", "text" to "line1\nline2"))
        val outA = row("tool.output", json("toolId" to "a", "text" to "FAIL", "error" to true))
        val result = calls(listOf(a, b, outB, outA))
        assertEquals(2, result.size)
        assertEquals(listOf("shell", "read"), result.map { it.kind })
        assertEquals("npm test", result[0].primary)
        assertEquals(ToolState.Failed, result[0].state)
        assertEquals("FAIL", result[0].output)
        assertEquals("/src/App.kt", result[1].primary)
        assertEquals(ToolState.Done, result[1].state)
        assertEquals(2, result[1].outputLines)
    }

    @Test
    fun runningOnlyWhileActive() {
        val a = row("tool.invocation", json("tool" to "Bash", "toolId" to "a", "input" to json("command" to "sleep 5")))
        assertEquals(ToolState.Running, calls(listOf(a), setOf(a.id)).single().state)
        assertEquals(ToolState.NoResult, calls(listOf(a)).single().state)
    }

    @Test
    fun unidentifiedResultClosesTheSingleUnidentifiedCall() {
        val a = row("tool.invocation", json("tool" to "exec", "text" to "echo test"))
        val out = row("tool.output", json("text" to "test"))
        val call = calls(listOf(a, out)).single()
        assertEquals("exec", call.primary)
        assertEquals("test", call.output)
        assertEquals(ToolState.Done, call.state)
    }

    @Test
    fun codexCompletionCarriesStatusAndOutput() {
        val start = row("tool.invocation", json("tool" to "Shell", "toolId" to "c", "input" to "bash -lc 'ls -la'", "status" to "inProgress"))
        val done = row("tool.completion", json("tool" to "Shell", "toolId" to "c", "input" to "bash -lc 'ls -la'", "output" to "total 0", "status" to "completed"))
        val call = calls(listOf(start, done)).single()
        assertEquals("ls -la", call.primary)
        assertEquals("total 0", call.output)
        assertEquals(ToolState.Done, call.state)
        val failed = row("tool.completion", json("tool" to "Shell", "toolId" to "d", "status" to "failed"))
        assertEquals(ToolState.Failed, calls(listOf(failed)).single().state)
    }

    @Test
    fun editsCarryADiffPreviewAndStat() {
        val edit = row("tool.invocation", json("tool" to "Edit", "toolId" to "e", "input" to json("file_path" to "/a.kt", "old_string" to "val a = 1", "new_string" to "val a = 2\nval b = 3")))
        val call = calls(listOf(edit)).single()
        assertEquals("edit", call.kind)
        assertEquals("/a.kt", call.path)
        assertEquals(listOf("-val a = 1", "+val a = 2", "+val b = 3"), call.diff)
        assertEquals(2, call.adds)
        assertEquals(1, call.dels)
        val patch = row("tool.invocation", json("tool" to "apply_patch", "input" to "*** Begin Patch\n*** Update File: /b.kt\n@@\n-old\n+new\n*** End Patch"))
        assertEquals("/b.kt", calls(listOf(patch)).single().primary)
        assertEquals(listOf("-old", "+new"), calls(listOf(patch)).single().diff)
        val multi = toolDiff("edit", json("edits" to JSONArray().put(json("old_string" to "x", "new_string" to "y"))))
        assertEquals(listOf("-x", "+y"), multi)
    }

    @Test
    fun reasoningAndOtherActivityKeepTheirOrder() {
        val think = row("reasoning.summary", json("text" to "Plan"))
        val tool = row("tool.invocation", json("tool" to "mcp__relay__relay_send", "input" to json("session" to "s1")))
        val items = activityItems(listOf(think, tool), emptySet())
        assertTrue(items[0] is ActivityItem.Reasoning)
        val call = (items[1] as ActivityItem.Tool).call
        assertEquals("tool", call.kind)
        assertEquals("mcp__relay__relay_send session=s1", call.primary)
        assertEquals("search", toolKind("Grep"))
        assertEquals("write", toolKind("Write"))
    }

    @Test
    fun workingPhraseNamesTheCurrentCall() {
        val shell = calls(listOf(row("tool.invocation", json("tool" to "Bash", "input" to json("command" to "npm test\nnpm run lint"))))).single()
        assertEquals("Running npm test", workingPhrase(shell))
        val read = calls(listOf(row("tool.invocation", json("tool" to "Read", "input" to json("file_path" to "/src/App.kt"))))).single()
        assertEquals("Reading App.kt", workingPhrase(read))
        assertEquals("Working", workingPhrase(null))
    }
}
