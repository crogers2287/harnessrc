package pro.skinnyc.relay

enum class DotTone { WAIT, RUN, FAIL, IDLE }

fun dotTone(s: Session): DotTone =
    when {
        s.pending > 0 || s.status == "blocked" -> DotTone.WAIT
        s.status == "working" -> DotTone.RUN
        s.status == "offline" || s.status == "ended" -> DotTone.FAIL
        else -> DotTone.IDLE
    }

fun projectName(s: Session): String =
    s.cwd.split("/").lastOrNull { it.isNotBlank() }
        ?: s.data.str("project").ifBlank { "No directory" }

data class ProjectGroup(
    val key: String,
    val name: String,
    val host: String,
    val cwd: String,
    val sessions: List<Session>,
)

fun projectGroups(sessions: List<Session>, lastOpened: Map<String, Long>): List<ProjectGroup> =
    sessions
        .groupBy { it.data.str("hostId") + "\u0000" + it.cwd }
        .map { (key, members) ->
            val sorted = sortedSessions(members, lastOpened)
            val head = sorted.first()
            ProjectGroup(
                key = key,
                name = projectName(head),
                host = head.data.str("hostId"),
                cwd = head.cwd,
                sessions = sorted,
            )
        }
        .sortedByDescending { group -> group.sessions.maxOf { sessionRecencyMillis(it, lastOpened) } }

object OpenTabs {
    const val CAP = 20

    fun open(ids: List<String>, id: String): List<String> {
        if (id in ids) return ids
        return (ids + id).takeLast(CAP)
    }

    fun close(ids: List<String>, id: String, selected: String?): Pair<List<String>, String?> {
        val index = ids.indexOf(id)
        if (index < 0) return ids to selected
        val remaining = ids.filterIndexed { i, _ -> i != index }
        if (id != selected) return remaining to selected
        val next = remaining.getOrNull(index) ?: remaining.getOrNull(index - 1)
        return remaining to next
    }

    fun prune(ids: List<String>, existing: Set<String>): List<String> = ids.filter { it in existing }

    fun encode(ids: List<String>): String = ids.joinToString("\n")

    fun decode(s: String?): List<String> =
        s?.takeUnless { it.isBlank() }?.split("\n").orEmpty()
}

fun paletteMatches(query: String, text: String): Boolean {
    val lower = text.lowercase()
    return query.lowercase().split(Regex("\\s+")).filter { it.isNotBlank() }.all { it in lower }
}