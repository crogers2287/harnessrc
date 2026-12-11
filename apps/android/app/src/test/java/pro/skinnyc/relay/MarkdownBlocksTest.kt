package pro.skinnyc.relay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownBlocksTest {
    @Test
    fun splitsAtBlankLinesOutsideFences() {
        val text = "# Title\n\nFirst para\nstill first\n\n```kotlin\nval a = 1\n\nval b = 2\n```\n\n- a\n- b"
        assertEquals(
            listOf("# Title", "First para\nstill first", "```kotlin\nval a = 1\n\nval b = 2\n```", "- a\n- b"),
            splitMarkdownBlocks(text),
        )
    }

    @Test
    fun openFenceStaysInTheTrailingBlock() {
        val blocks = splitMarkdownBlocks("Intro\n\n~~~\ncode\n\nmore")
        assertEquals(listOf("Intro", "~~~\ncode\n\nmore"), blocks)
        assertTrue(splitMarkdownBlocks("").isEmpty())
    }

    @Test
    fun closedBlocksAreStableAsTheTailGrows() {
        val early = splitMarkdownBlocks("One\n\nTw")
        val later = splitMarkdownBlocks("One\n\nTwo and more")
        assertEquals(early.dropLast(1), later.dropLast(1))
    }
}
