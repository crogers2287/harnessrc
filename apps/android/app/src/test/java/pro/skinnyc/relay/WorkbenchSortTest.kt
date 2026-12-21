package pro.skinnyc.relay

import org.junit.Assert.assertEquals
import org.junit.Test

class WorkbenchSortTest {
    private val entries = listOf(
        WorkbenchEntry("b.png", "file", 20, "2026-12-21T10:00:00.000Z"),
        WorkbenchEntry("A.mp4", "file", 900, "2026-12-20T10:00:00.000Z"),
        WorkbenchEntry("sub", "directory", null, "2026-12-01T10:00:00.000Z"),
        WorkbenchEntry("c.mp4", "file", 5, "2026-12-22T10:00:00.000Z"),
    )
    private fun names(sort: WorkbenchSort) = sortEntries(entries, sort).map { it.name }

    @Test fun foldersStayFirstInEveryOrder() {
        assertEquals(listOf("sub", "A.mp4", "b.png", "c.mp4"), names(WorkbenchSort.NAME))
        assertEquals(listOf("sub", "c.mp4", "b.png", "A.mp4"), names(WorkbenchSort.NEWEST))
        assertEquals(listOf("sub", "A.mp4", "b.png", "c.mp4"), names(WorkbenchSort.OLDEST))
        assertEquals(listOf("sub", "A.mp4", "b.png", "c.mp4"), names(WorkbenchSort.LARGEST))
        assertEquals(listOf("sub", "A.mp4", "c.mp4", "b.png"), names(WorkbenchSort.TYPE))
    }

    @Test fun sizesReadNaturally() {
        assertEquals("12 B", fileSizeLabel(12))
        assertEquals("41.5 MB", fileSizeLabel(43_489_960))
    }
}
