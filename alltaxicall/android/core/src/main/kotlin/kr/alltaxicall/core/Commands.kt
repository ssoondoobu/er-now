package kr.alltaxicall.core

/** 기사가 한 말을 [Event]로 바꾼다. */
object Commands {
    private val NOT_CAUGHT = Regex("(^|\\s)(안|못)\\s*(잡|받)|못\\s*(잡|받)|놓쳤|놓친")
    private val CAUGHT = Regex("잡았[가-힣]*|잡아써[가-힣]*|잡아서|자바[써서][가-힣]*|잡혔[가-힣]*|잡음|받았[가-힣]*|받아써[가-힣]*|수락[가-힣]*|배차[가-힣]*")
    private val STREET = Regex("길\\s*손님|태웠|태워써|손님\\s*탔|손님\\s*타")
    private val UNDO = Regex("취소|되돌|잘못")
    private val END_DUTY = Regex("(영업|장사|일)\\s*(끝|마감|종료)|퇴근")
    private val START_DUTY = Regex("(영업|장사|일)\\s*시작|출근")
    private val FINISH = Regex("끝|내렸|내려써|하차|도착")
    private val TOTAL = Regex("오늘|얼마|합계|수입|벌었")
    private val SKIP_FARE = Regex("나중|몰라|모르|넘겨|넘어가|됐어|건너")
    private val FILLER = Regex("방금|지금|여기|콜|택시|하나|나|내가|음|어|네|예|아")

    private val ALIASES = mapOf(
        Sources.KAKAO.id to listOf("카카오", "까까오", "가카오", "카카호", "kakao"),
        "com.ubercab.driver" to listOf("우버", "우보", "uber"),
        "com.thinkware.inaviair.tmoney" to listOf("티머니", "온다"),
    )

    /** 음성 인식은 후보를 여러 개 준다. 앞에서부터 뜻이 통하는 첫 번째를 고른다. */
    fun parse(heard: List<String>, state: State): Event? =
        heard.firstNotNullOfOrNull { parseOne(it, state) }

    private fun parseOne(text: String, state: State): Event? {
        val asking = state.phase is Phase.AskingFare
        if (UNDO.containsMatchIn(text)) return Event.Undo
        if (NOT_CAUGHT.containsMatchIn(text)) return Event.NotCaught
        CAUGHT.find(text)?.let { return caught(text.removeRange(it.range), state) }
        if (END_DUTY.containsMatchIn(text)) return Event.EndDuty
        if (START_DUTY.containsMatchIn(text)) return Event.StartDuty
        if (asking) {
            Fare.asAnswer(text)?.let { return Event.FareGiven(it) }
            if (SKIP_FARE.containsMatchIn(text)) return Event.FareSkipped
        }
        if (STREET.containsMatchIn(text)) return Event.Caught(Sources.STREET)
        if (FINISH.containsMatchIn(text)) return Event.Finish(Fare.inSentence(text))
        if (TOTAL.containsMatchIn(text)) return Event.AskTotal
        return null
    }

    private fun caught(rest: String, state: State): Event {
        val said = normalize(rest)
        state.callApps.firstOrNull { app -> namesOf(app).any { it in said } }?.let { return Event.Caught(it) }
        if (STREET.containsMatchIn(rest)) return Event.Caught(Sources.STREET)
        // 이름 없이 "잡았어"만 하면 카카오T로 본다. 모르는 이름을 댔으면 넘겨짚지 않는다.
        return if (said.replace(FILLER, "").isEmpty()) Event.Caught(Sources.KAKAO) else Event.UnknownSource
    }

    private fun namesOf(app: Source): List<String> =
        ALIASES[app.id].orEmpty() + listOf(normalize(app.name)).filter { it.length >= 2 }

    /** 띄어쓰기와 "기사용", "택시" 같은 군더더기를 떼어 비교하기 쉽게 만든다. */
    private fun normalize(s: String): String =
        s.lowercase().filter { it.isLetterOrDigit() }.replace(Regex("기사님?용?|driver|택시"), "")
}
