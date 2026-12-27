package kr.alltaxicall.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class CommandsTest {
    private val uber = Source("com.ubercab.driver", "Uber Driver")
    private val local = Source("kr.example.seongnam", "성남콜 기사용")
    private val waiting = State(Phase.Waiting(), others = listOf(uber, local))
    private val driving = waiting.copy(phase = Phase.Driving(Sources.KAKAO, 0, emptyList()))
    private val asking = waiting.copy(phase = Phase.AskingFare(1, 0), trips = listOf(Trip(1, Sources.KAKAO, 0, 1, null)))

    private fun State.hears(vararg said: String) = Commands.parse(said.toList(), this)

    @Test fun `콜 잡았다는 말`() {
        listOf("카카오 잡았어", "카카오잡았어요", "카카오T 잡았어", "카카오 자바써", "카카오 콜 받았어", "까까오 잡았다", "잡았어", "방금 잡았어")
            .forEach { assertEquals(Event.Caught(Sources.KAKAO), waiting.hears(it), it) }
        listOf("우버 잡았어", "우버 택시 잡았어요").forEach { assertEquals(Event.Caught(uber), waiting.hears(it), it) }
        listOf("성남콜 잡았어", "성남 콜 받았어").forEach { assertEquals(Event.Caught(local), waiting.hears(it), it) }
        listOf("길손님 태웠어", "손님 탔어", "길에서 태웠어").forEach { assertEquals(Event.Caught(Sources.STREET), waiting.hears(it), it) }
    }

    @Test fun `못 잡았다는 말을 잡은 것으로 적지 않는다`() {
        listOf("카카오 못 잡았어", "카카오 안 잡았어", "못잡았어", "카카오 놓쳤어").forEach { assertEquals(Event.NotCaught, waiting.hears(it), it) }
    }

    @Test fun `모르는 앱 이름은 카카오로 넘겨짚지 않는다`() {
        assertEquals(Event.UnknownSource, waiting.hears("타다 잡았어"))
    }

    @Test fun `운행 끝`() {
        listOf("운행 끝났어", "끝", "손님 내렸어", "도착했어").forEach { assertEquals(Event.Finish(null), driving.hears(it), it) }
        assertEquals(Event.Finish(12_000), driving.hears("끝났어 만 이천 원"))
        assertEquals(Event.Finish(null), driving.hears("인천 손님 내렸어"))
    }

    @Test fun `요금 대답`() {
        assertEquals(Event.FareGiven(8_400), asking.hears("팔천사백"))
        assertEquals(Event.FareSkipped, asking.hears("나중에 할게"))
        assertNull(asking.hears("날씨가 좋네"))
        assertEquals(Event.FareGiven(8_400), asking.hears("발전사 배", "팔천사백"))
    }

    @Test fun `그 밖의 말`() {
        assertEquals(Event.Undo, driving.hears("취소"))
        assertEquals(Event.Undo, driving.hears("잘못 눌렀어"))
        assertEquals(Event.AskTotal, waiting.hears("오늘 얼마 벌었어"))
        assertEquals(Event.EndDuty, waiting.hears("영업 끝"))
        assertEquals(Event.EndDuty, waiting.hears("퇴근할게"))
        assertNull(waiting.hears("라디오 틀어 줘"))
    }
}
