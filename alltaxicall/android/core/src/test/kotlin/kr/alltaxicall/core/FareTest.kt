package kr.alltaxicall.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class FareTest {
    @Test fun `요금을 물었을 때의 대답`() {
        val cases = mapOf(
            "12,000원" to 12_000,
            "12000" to 12_000,
            "만 이천 원" to 12_000,
            "만이천" to 12_000,
            "만 이천오백 원이요" to 12_500,
            "1만 2천원" to 12_000,
            "1만2500원" to 12_500,
            "1만 2천 500원" to 12_500,
            "만 2천 원" to 12_000,
            "팔천사백원" to 8_400,
            "8천 4백 원입니다" to 8_400,
            "이만" to 20_000,
            "이만 삼천칠백 원" to 23_700,
            "십만 오천 원" to 105_000,
            "십오만원" to 150_000,
            "육천 원" to 6_000,
            "4800원" to 4_800,
        )
        cases.forEach { (said, won) -> assertEquals(won, Fare.asAnswer(said), said) }
    }

    @Test fun `요금이 아닌 말은 넘겨짚지 않는다`() {
        listOf("", "몰라", "인천", "나중에", "백천 원", "이이천 원", "삼백 원", "구백만 원", "123456789원")
            .forEach { assertNull(Fare.asAnswer(it), it) }
    }

    @Test fun `문장 속에서는 원이 붙거나 네 자리 숫자여야 요금이다`() {
        assertEquals(12_000, Fare.inSentence("운행 끝났어 만 이천 원"))
        assertEquals(15_300, Fare.inSentence("끝났어 15,300"))
        assertNull(Fare.inSentence("인천 손님 내렸어"))
        assertNull(Fare.inSentence("부천에서 끝났어"))
    }

    @Test fun `조사는 받침에 맞춘다`() {
        assertEquals("우버는", josa("우버", "은", "는"))
        assertEquals("성남콜은", josa("성남콜", "은", "는"))
        assertEquals("카카오T를", josa("카카오T", "을", "를"))
    }

    @Test fun `앱 이름을 부르기 쉽게 줄인다`() {
        assertEquals("우버", friendlyName("com.ubercab.driver", "Uber Driver"))
        assertEquals("성남콜", friendlyName("kr.x", "성남콜 택시 기사용"))
        assertEquals("성남콜", friendlyName("kr.x", "성남콜(기사님용)"))
        assertEquals("기사용", friendlyName("kr.x", "기사용"))
    }
}
