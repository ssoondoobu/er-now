package kr.alltaxicall.core

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** 손님이 온 곳. 콜 앱이면 [id]가 안드로이드 패키지 이름이다. */
data class Source(val id: String, val name: String)

object Sources {
    val KAKAO = Source("com.kakao.taxi.driver", "카카오T")
    val STREET = Source("street", "길손님")
}

/** 운행 한 건. [fare]가 null이면 아직 요금을 적지 않은 것이다. */
data class Trip(
    val id: Long,
    val source: Source,
    val startedAt: Long,
    val endedAt: Long,
    val fare: Int?,
)

sealed interface Phase {
    /** 영업 전이거나 끝난 뒤 */
    data object OffDuty : Phase

    /** 빈차. [toResume]은 지난 운행 때 멈춰 두었을 콜 앱이다. */
    data class Waiting(val toResume: List<Source> = emptyList()) : Phase

    /** 손님을 태우러 가거나 모시는 중. [toPause]는 기사가 직접 멈춰야 하는 콜 앱이다. */
    data class Driving(val source: Source, val since: Long, val toPause: List<Source>) : Phase

    /** 운행이 끝나 요금을 기다리는 중 */
    data class AskingFare(val tripId: Long, val since: Long, val misses: Int = 0) : Phase
}

data class State(
    val phase: Phase = Phase.OffDuty,
    val trips: List<Trip> = emptyList(),
    /** 카카오T와 같이 쓰는 다른 콜 앱 */
    val others: List<Source> = emptyList(),
    /** 바로 전 상태. "취소"라고 하면 여기로 돌아간다. */
    val undo: State? = null,
) {
    val callApps: List<Source> get() = listOf(Sources.KAKAO) + others

    fun trip(id: Long): Trip? = trips.firstOrNull { it.id == id }

    fun today(now: Long, zone: ZoneId): DayTotal = totalOf(businessDay(now, zone), zone)

    fun totalOf(day: LocalDate, zone: ZoneId): DayTotal =
        DayTotal(day, trips.filter { businessDay(it.startedAt, zone) == day })
}

data class DayTotal(val day: LocalDate, val trips: List<Trip>) {
    val count: Int get() = trips.size
    val fare: Int get() = trips.sumOf { it.fare ?: 0 }
    val missingFare: Int get() = trips.count { it.fare == null }
    val bySource: List<Pair<Source, List<Trip>>>
        get() = trips.groupBy { it.source }.toList().sortedByDescending { (_, t) -> t.sumOf { it.fare ?: 0 } }
}

/** 자정을 넘겨 일하는 기사가 많아 새벽 4시를 하루의 경계로 본다. */
fun businessDay(at: Long, zone: ZoneId): LocalDate =
    Instant.ofEpochMilli(at).atZone(zone).minusHours(4).toLocalDate()

fun won(amount: Int): String = "%,d원".format(amount)
