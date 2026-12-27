package kr.alltaxicall.core

/** 받침에 맞는 조사를 붙인다. josa("우버", "은", "는") == "우버는" */
fun josa(word: String, withFinal: String, without: String): String =
    word + if (hasFinal(word)) withFinal else without

private fun hasFinal(word: String): Boolean {
    val c = word.lastOrNull { it.isLetterOrDigit() } ?: return false
    return when (c) {
        in '가'..'힣' -> (c - '가') % 28 != 0
        in '0'..'9' -> c in "013678"          // 영 일 삼 육 칠 팔
        else -> c.uppercaseChar() in "LMNR"   // 엘 엠 엔 알
    }
}

/** 말이나 글로 들어온 택시 요금을 읽는다. */
object Fare {
    /** 이 범위를 벗어난 값은 잘못 들은 것으로 본다. */
    val RANGE = 1_000..500_000

    private const val DIGITS = "영일이삼사오육칠팔구"
    private const val CHARS = "0-9,영일이삼사오육륙칠팔구십백천만"
    private val WITH_WON = Regex("([$CHARS]+)원")
    private val LONG_DIGITS = Regex("[0-9][0-9,]{3,}")
    private val ONLY_NUMBER = Regex("[$CHARS]+")

    /**
     * 문장 속의 요금. "원"이 붙었거나 네 자리 이상 숫자일 때만 요금으로 본다.
     * "인천"의 "천" 같은 글자를 요금으로 오해하지 않기 위해서다.
     */
    fun inSentence(text: String): Int? {
        val t = compact(text)
        val found = WITH_WON.findAll(t).lastOrNull()?.groupValues?.get(1)
            ?: LONG_DIGITS.findAll(t).lastOrNull()?.value
            ?: return null
        return valueOf(found)
    }

    /** 요금을 물은 뒤의 대답. "만 이천"처럼 숫자만 말해도 받는다. */
    fun asAnswer(text: String): Int? {
        inSentence(text)?.let { return it }
        val t = compact(text).removeSuffix("이요").removeSuffix("이에요").removeSuffix("입니다").removeSuffix("요")
        return if (ONLY_NUMBER.matches(t)) valueOf(t) else null
    }

    private fun compact(text: String) = text.filterNot { it.isWhitespace() || it == '.' }

    private fun valueOf(raw: String): Int? = parse(raw)?.takeIf { it in RANGE }?.toInt()

    /** "12,000", "만이천", "1만2천500" 을 모두 읽는다. 말이 안 되는 숫자는 null. */
    private fun parse(raw: String): Long? {
        val s = raw.replace(",", "").replace('륙', '육')
        if (s.isEmpty()) return null
        var total = 0L      // 만 단위까지 끝난 값
        var section = 0L    // 만 아래에서 쌓는 값
        var number: Long? = null
        var i = 0
        while (i < s.length) {
            val c = s[i]
            when {
                c.isDigit() -> {
                    if (number != null) return null
                    val run = s.substring(i).takeWhile { it.isDigit() }
                    if (run.length > 7) return null
                    number = run.toLong()
                    i += run.length
                    continue
                }
                c in DIGITS -> {
                    if (number != null) return null
                    number = DIGITS.indexOf(c).toLong()
                }
                c == '만' -> {
                    if (total != 0L) return null
                    val head = section + (number ?: 0)
                    total = (if (head == 0L) 1 else head) * 10_000
                    section = 0; number = null
                }
                else -> {
                    val unit = when (c) { '십' -> 10L; '백' -> 100L; '천' -> 1_000L; else -> return null }
                    // 단위는 큰 것부터 나와야 한다: "백천"은 숫자가 아니다
                    if (section != 0L && section % (unit * 10) != 0L) return null
                    section += (number ?: 1) * unit
                    number = null
                }
            }
            i++
        }
        return total + section + (number ?: 0)
    }
}

private val FRIENDLY = mapOf(
    "com.kakao.taxi.driver" to "카카오T",
    "com.ubercab.driver" to "우버",
    "com.thinkware.inaviair.tmoney" to "티머니GO",
)

/** 앱 이름을 소리 내어 부르기 쉽게 줄인다. "성남콜 택시 기사용" → "성남콜" */
fun friendlyName(packageName: String, label: String): String =
    FRIENDLY[packageName] ?: label
        .replace(Regex("\\(?\\s*(택시)?\\s*(기사님용|기사용|기사님|드라이버|driver)\\s*\\)?", RegexOption.IGNORE_CASE), " ")
        .replace(Regex("[\\s\\-_()]+"), " ").trim()
        .ifEmpty { label.trim() }

/** 콜 앱으로 보이는지. 고르는 화면에서 위로 올리는 데만 쓴다. */
fun looksLikeCallApp(packageName: String, label: String): Boolean =
    packageName in FRIENDLY || Regex("택시|콜|기사|driver|taxi", RegexOption.IGNORE_CASE).containsMatchIn("$packageName $label")
