package kr.alltaxicall.core

import java.time.ZoneId

sealed interface Event {
    data object StartDuty : Event
    data object EndDuty : Event

    /** 핸들 버튼을 한 번 누름. 지금 상황에서 다음에 할 일을 한다. */
    data object Press : Event

    /** 기사가 [source]의 콜을 직접 잡았다고 알려 줌 */
    data class Caught(val source: Source) : Event
    data object NotCaught : Event
    data object UnknownSource : Event
    data class Finish(val fare: Int? = null) : Event
    data class FareGiven(val amount: Int) : Event
    data object FareSkipped : Event

    /** 말을 못 알아들었거나 아무 말도 없었음 */
    data object Misheard : Event
    data object Undo : Event
    data object AskTotal : Event

    /** 장부와 설정에서 고친 것 */
    data class SetFare(val tripId: Long, val amount: Int?) : Event
    data class DeleteTrip(val tripId: Long) : Event
    data class SetOthers(val others: List<Source>) : Event
}

/** 새 상태와 기사에게 할 말. [listen]이 참이면 말한 뒤 대답을 듣는다. */
data class Step(val state: State, val say: String? = null, val listen: Boolean = false)

class Reducer(private val zone: ZoneId) {

    fun reduce(s: State, e: Event, now: Long): Step = when (e) {
        Event.StartDuty -> startDuty(s)
        Event.EndDuty -> endDuty(s, now)
        Event.Press -> press(s, now)
        is Event.Caught -> caught(s, e.source, now)
        Event.NotCaught -> if (s.phase is Phase.Waiting) Step(s, "알겠습니다. 계속 기다립니다.") else Step(s, describe(s))
        Event.UnknownSource -> Step(s, "어느 콜인지 못 알아들었습니다. “카카오 잡았어”처럼 말해 주세요.")
        is Event.Finish -> finish(s, e.fare, now)
        is Event.FareGiven -> fareGiven(s, e.amount, now)
        Event.FareSkipped -> fareSkipped(s)
        Event.Misheard -> misheard(s)
        Event.Undo -> undo(s)
        Event.AskTotal -> Step(s, totalText(s, now))
        // 장부를 고친 뒤 "취소"를 하면 고친 것까지 사라지므로 되돌리기를 비운다
        is Event.SetFare -> Step(s.editTrip(e.tripId) { it.copy(fare = e.amount) }.copy(undo = null))
        is Event.DeleteTrip -> deleteTrip(s, e.tripId)
        is Event.SetOthers -> Step(s.copy(others = e.others.filter { it.id != Sources.KAKAO.id }, undo = null))
    }

    private fun startDuty(s: State): Step =
        if (s.phase != Phase.OffDuty) Step(s, describe(s))
        else Step(s.to(Phase.Waiting()), "영업을 시작합니다. 콜을 잡으면 알려 주세요.")

    private fun endDuty(s: State, now: Long): Step = when (s.phase) {
        Phase.OffDuty -> Step(s, "이미 영업을 끝냈습니다.")
        is Phase.Driving -> Step(s, "아직 운행 중입니다. 먼저 “운행 끝났어”라고 알려 주세요.")
        else -> Step(s.to(Phase.OffDuty), "오늘도 수고하셨습니다. " + totalText(s, now))
    }

    private fun press(s: State, now: Long): Step = when (val p = s.phase) {
        Phase.OffDuty -> startDuty(s)
        is Phase.Waiting -> caught(s, Sources.KAKAO, now)
        // 콜을 잡고 버튼을 두 번 누르는 일이 흔하다. 바로 끝난 운행으로 적히지 않게 한다.
        is Phase.Driving ->
            if (now - p.since < DOUBLE_PRESS_GUARD) justStarted(s, p)
            else finish(s, null, now)
        // 요금을 묻고 한참 지났으면 이 버튼은 새 콜을 잡았다는 뜻이다
        is Phase.AskingFare ->
            if (now - p.since > FARE_QUESTION_EXPIRES) caught(s, Sources.KAKAO, now) else fareSkipped(s)
    }

    private fun justStarted(s: State, p: Phase.Driving) =
        Step(s, "방금 ${p.source.name} 운행을 시작했습니다. 운행이 끝나면 다시 알려 주세요.")

    private fun caught(s: State, source: Source, now: Long): Step {
        val p = s.phase
        if (p is Phase.Driving && p.source.id == source.id && now - p.since < DOUBLE_PRESS_GUARD) return justStarted(s, p)
        // 끝났다고 알리지 않은 앞 운행이 있으면 요금을 비운 채 적어 둔다
        val before = if (p is Phase.Driving) s.addTrip(p, null, now) else s
        val toPause = s.callApps.filter { it.id != source.id }
        val next = before.copy(phase = Phase.Driving(source, now, toPause), undo = s.copy(undo = null))
        val say = buildString {
            if (p is Phase.Driving) append("앞 운행은 요금을 비워 두고 적었습니다. ")
            append("${source.name} 운행으로 적었습니다.")
            if (toPause.isNotEmpty()) append(" ${josa(names(toPause), "은", "는")} 콜 멈춤으로 바꿔 주세요.")
        }
        return Step(next, say)
    }

    private fun finish(s: State, fare: Int?, now: Long): Step {
        val p = s.phase as? Phase.Driving ?: return Step(s, "지금은 운행 중이 아닙니다.")
        val added = s.addTrip(p, fare, now)
        val waiting = Phase.Waiting(p.toPause)
        if (fare != null) {
            val next = added.copy(phase = waiting, undo = s.copy(undo = null))
            return Step(next, savedText(next, fare, now))
        }
        val next = added.copy(phase = Phase.AskingFare(added.trips.last().id, now), undo = s.copy(undo = null))
        return Step(next, ASK_FARE, listen = true)
    }

    private fun fareGiven(s: State, amount: Int, now: Long): Step {
        val p = s.phase as? Phase.AskingFare ?: return Step(s, "지금은 요금을 적을 운행이 없습니다.")
        val next = s.editTrip(p.tripId) { it.copy(fare = amount) }.to(waitingAfter(s, p), from = s)
        return Step(next, savedText(next, amount, now))
    }

    private fun fareSkipped(s: State): Step {
        val p = s.phase as? Phase.AskingFare ?: return Step(s, describe(s))
        val next = s.to(waitingAfter(s, p))
        return Step(next, "요금은 나중에 장부에서 적어 주세요." + resumeText(next))
    }

    private fun misheard(s: State): Step {
        val p = s.phase as? Phase.AskingFare ?: return Step(s, "못 알아들었습니다. 다시 말씀해 주세요.")
        if (p.misses >= 1) return fareSkipped(s)
        return Step(s.copy(phase = p.copy(misses = p.misses + 1)), "요금을 다시 말씀해 주세요.", listen = true)
    }

    private fun undo(s: State): Step {
        val back = s.undo ?: return Step(s, "되돌릴 것이 없습니다.")
        return Step(back, "되돌렸습니다. " + describe(back), listen = back.phase is Phase.AskingFare)
    }

    private fun deleteTrip(s: State, id: Long): Step {
        val phase = s.phase.let { if (it is Phase.AskingFare && it.tripId == id) Phase.Waiting() else it }
        return Step(s.copy(phase = phase, trips = s.trips.filter { it.id != id }, undo = null))
    }

    private fun describe(s: State): String = when (val p = s.phase) {
        Phase.OffDuty -> "영업을 시작하지 않았습니다."
        is Phase.Waiting -> "콜을 기다리는 중입니다."
        is Phase.Driving -> "${p.source.name} 운행 중입니다."
        is Phase.AskingFare -> ASK_FARE
    }

    private fun totalText(s: State, now: Long): String {
        val t = s.today(now, zone)
        if (t.count == 0) return "오늘은 아직 운행이 없습니다."
        val missing = if (t.missingFare > 0) " 요금을 안 적은 운행이 ${t.missingFare}건 있습니다." else ""
        return "오늘 ${t.count}건, ${won(t.fare)}입니다.$missing"
    }

    private fun savedText(s: State, fare: Int, now: Long) =
        "${won(fare)} 적었습니다. ${totalText(s, now)}" + resumeText(s)

    private fun resumeText(s: State): String {
        val apps = (s.phase as? Phase.Waiting)?.toResume.orEmpty()
        return if (apps.isEmpty()) "" else " 멈춰 둔 ${josa(names(apps), "을", "를")} 다시 켜 주세요."
    }

    private fun names(apps: List<Source>) = apps.joinToString(", ") { it.name }

    private fun waitingAfter(s: State, p: Phase.AskingFare): Phase.Waiting {
        val source = s.trip(p.tripId)?.source ?: return Phase.Waiting()
        return Phase.Waiting(s.callApps.filter { it.id != source.id })
    }

    private fun State.to(phase: Phase, from: State = this) = copy(phase = phase, undo = from.copy(undo = null))

    private fun State.addTrip(p: Phase.Driving, fare: Int?, now: Long): State {
        val id = maxOf(p.since, (trips.maxOfOrNull { it.id } ?: 0) + 1)
        return copy(trips = trips + Trip(id, p.source, p.since, now, fare))
    }

    private fun State.editTrip(id: Long, change: (Trip) -> Trip) =
        copy(trips = trips.map { if (it.id == id) change(it) else it })

    companion object {
        const val DOUBLE_PRESS_GUARD = 20_000L
        const val FARE_QUESTION_EXPIRES = 60_000L
        const val ASK_FARE = "수고하셨습니다. 요금이 얼마였습니까?"
    }
}
