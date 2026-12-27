package kr.alltaxicall.core

import java.time.LocalDateTime
import java.time.ZoneId
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ReducerTest {
    private val zone = ZoneId.of("Asia/Seoul")
    private val uber = Source("com.ubercab.driver", "우버")
    private val local = Source("kr.example.seongnam", "성남콜")
    private var now = at("2026-12-27T14:00")
    private var state = State(others = listOf(uber, local))
    private lateinit var last: Step

    private fun at(t: String) = LocalDateTime.parse(t).atZone(zone).toInstant().toEpochMilli()
    private fun send(e: Event, afterMinutes: Long = 5): Step {
        now += afterMinutes * 60_000
        last = Reducer(zone).reduce(state, e, now)
        state = last.state
        return last
    }

    @Test fun `버튼 하나로 하루가 돌아간다`() {
        send(Event.Press); assertIs<Phase.Waiting>(state.phase)
        send(Event.Press)
        assertEquals(Phase.Driving(Sources.KAKAO, now, listOf(uber, local)), state.phase)
        assertEquals("카카오T 운행으로 적었습니다. 우버, 성남콜은 콜 멈춤으로 바꿔 주세요.", last.say)
        send(Event.Press, 20)
        assertIs<Phase.AskingFare>(state.phase); assertTrue(last.listen)
        send(Event.FareGiven(12_000), 0)
        assertEquals("12,000원 적었습니다. 오늘 1건, 12,000원입니다. 멈춰 둔 우버, 성남콜을 다시 켜 주세요.", last.say)
        assertIs<Phase.Waiting>(state.phase)
    }

    @Test fun `다른 콜을 잡으면 카카오T를 멈추라고 알려 준다`() {
        send(Event.StartDuty); send(Event.Caught(uber))
        assertEquals("우버 운행으로 적었습니다. 카카오T, 성남콜은 콜 멈춤으로 바꿔 주세요.", last.say)
    }

    @Test fun `카카오T만 쓰면 멈추라는 말이 없다`() {
        state = State(); send(Event.StartDuty); send(Event.Press)
        assertEquals("카카오T 운행으로 적었습니다.", last.say)
        send(Event.Finish(9_000))
        assertEquals("9,000원 적었습니다. 오늘 1건, 9,000원입니다.", last.say)
    }

    @Test fun `연달아 눌러도 바로 끝난 운행이 되지 않는다`() {
        send(Event.StartDuty); send(Event.Press); send(Event.Press, 0)
        send(Event.Caught(Sources.KAKAO), 0)
        assertIs<Phase.Driving>(state.phase); assertEquals(0, state.trips.size)
    }

    @Test fun `요금을 안 적어도 다음 콜을 잡을 수 있다`() {
        send(Event.StartDuty); send(Event.Press); send(Event.Press, 20)
        send(Event.Misheard, 0); assertIs<Phase.AskingFare>(state.phase); assertTrue(last.listen)
        send(Event.Misheard, 0); assertIs<Phase.Waiting>(state.phase)
        assertNull(state.trips.single().fare)
        send(Event.Press); assertIs<Phase.Driving>(state.phase)
    }

    @Test fun `요금 질문이 오래 떠 있으면 버튼은 새 콜이다`() {
        send(Event.StartDuty); send(Event.Press); send(Event.Press, 20); send(Event.Press, 2)
        assertIs<Phase.Driving>(state.phase); assertEquals(1, state.trips.size)
    }

    @Test fun `끝났다고 안 하고 새 콜을 잡으면 앞 운행도 남는다`() {
        send(Event.StartDuty); send(Event.Press); send(Event.Caught(uber), 30)
        assertEquals(Sources.KAKAO, state.trips.single().source)
        assertEquals(uber, assertIs<Phase.Driving>(state.phase).source)
    }

    @Test fun `취소하면 바로 전으로 돌아간다`() {
        send(Event.StartDuty); send(Event.Press)
        val driving = state.phase
        send(Event.Finish(12_000)); send(Event.Undo)
        assertEquals(driving, state.phase); assertEquals(0, state.trips.size)
        send(Event.Undo); assertEquals("되돌릴 것이 없습니다.", last.say)
    }

    @Test fun `운행 중에는 영업을 끝내지 않는다`() {
        send(Event.StartDuty); send(Event.Press); send(Event.EndDuty)
        assertIs<Phase.Driving>(state.phase)
        send(Event.Finish(5_000)); send(Event.EndDuty)
        assertEquals(Phase.OffDuty, state.phase)
        assertEquals("오늘도 수고하셨습니다. 오늘 1건, 5,000원입니다.", last.say)
    }

    @Test fun `자정을 넘긴 운행은 같은 날 장부에 들어간다`() {
        now = at("2026-12-27T23:30"); send(Event.StartDuty, 0); send(Event.Press, 0); send(Event.Finish(10_000), 20)
        now = at("2026-12-28T01:00"); send(Event.Press, 0); send(Event.Finish(20_000), 20)
        assertEquals(30_000, state.today(now, zone).fare)
        assertEquals(0, state.today(at("2026-12-28T04:00"), zone).count)
    }

    @Test fun `장부 고치기`() {
        send(Event.StartDuty); send(Event.Press); send(Event.Finish(1_000)); send(Event.Press); send(Event.Finish(2_000))
        val (a, b) = state.trips
        send(Event.SetFare(a.id, 11_000)); send(Event.DeleteTrip(b.id))
        assertEquals(11_000, state.trips.single().fare); assertNull(state.undo)
    }

    @Test fun `저장했다 읽으면 그대로다`() {
        send(Event.StartDuty); send(Event.Press); send(Event.Press, 20)
        fun check() = assertEquals(state.copy(undo = null), Codec.decode(Codec.encode(state)))
        check(); send(Event.FareGiven(7_700)); check(); send(Event.Caught(uber)); check(); send(Event.Finish(3_000)); send(Event.EndDuty); check()
    }

    @Test fun `저장 파일이 깨져도 남은 장부는 살린다`() {
        send(Event.StartDuty); send(Event.Press); send(Event.Finish(7_700))
        val broken = Codec.encode(state) + "trip\t12\tabc\nphase\n쓰레기\n"
        assertEquals(1, Codec.decode(broken).trips.size)
        assertFalse(Codec.decode("").trips.isNotEmpty())
    }
}
