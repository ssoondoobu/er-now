package kr.alltaxicall.core

/** 상태를 휴대폰에 저장할 글자로 바꾼다. 한 줄에 하나씩, 칸은 탭으로 나눈다. */
object Codec {
    private const val HEADER = "alltaxicall 1"

    fun encode(s: State): String = buildString {
        appendLine(HEADER)
        s.others.forEach { line("other", it.id, it.name) }
        when (val p = s.phase) {
            Phase.OffDuty -> line("phase", "off")
            is Phase.Waiting -> line("phase", "waiting", *p.toResume.map { it.id }.toTypedArray())
            is Phase.Driving -> line("phase", "driving", p.source.id, p.source.name, p.since, *p.toPause.map { it.id }.toTypedArray())
            is Phase.AskingFare -> line("phase", "fare", p.tripId, p.since)
        }
        s.trips.forEach { line("trip", it.id, it.source.id, it.source.name, it.startedAt, it.endedAt, it.fare ?: "-") }
    }

    /** 깨진 줄은 건너뛰어 나머지 장부를 살린다. */
    fun decode(text: String): State {
        val rows = text.lineSequence().drop(1).filter { it.isNotBlank() }.map { it.split('\t') }.toList()
        val others = rows.mapNotNull { r -> attempt { r.takeIf { it[0] == "other" }?.let { Source(it[1], it[2]) } } }
        val trips = rows.mapNotNull { r ->
            attempt {
                r.takeIf { it[0] == "trip" }?.let {
                    Trip(it[1].toLong(), Source(it[2], it[3]), it[4].toLong(), it[5].toLong(), it[6].toIntOrNull())
                }
            }
        }
        val apps = (listOf(Sources.KAKAO) + others).associateBy { it.id }
        fun known(ids: List<String>) = ids.mapNotNull { apps[it] }
        val phase = rows.lastOrNull { it[0] == "phase" }?.let { r ->
            attempt {
                when (r[1]) {
                    "waiting" -> Phase.Waiting(known(r.drop(2)))
                    "driving" -> Phase.Driving(Source(r[2], r[3]), r[4].toLong(), known(r.drop(5)))
                    "fare" -> Phase.AskingFare(r[2].toLong(), r[3].toLong()).takeIf { f -> trips.any { it.id == f.tripId } } ?: Phase.Waiting()
                    else -> Phase.OffDuty
                }
            }
        } ?: Phase.OffDuty
        return State(phase, trips, others)
    }

    private fun StringBuilder.line(vararg cells: Any) {
        appendLine(cells.joinToString("\t") { it.toString().replace(Regex("[\\t\\r\\n]"), " ") })
    }

    private inline fun <T> attempt(block: () -> T?): T? =
        try { block() } catch (e: IndexOutOfBoundsException) { null } catch (e: NumberFormatException) { null }
}
