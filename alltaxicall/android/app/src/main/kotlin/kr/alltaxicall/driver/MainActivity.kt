package kr.alltaxicall.driver

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.widget.LinearLayout
import android.widget.ScrollView
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import kr.alltaxicall.core.Event
import kr.alltaxicall.core.Fare
import kr.alltaxicall.core.Phase
import kr.alltaxicall.core.Source
import kr.alltaxicall.core.Sources
import kr.alltaxicall.core.Trip
import kr.alltaxicall.core.businessDay
import kr.alltaxicall.core.friendlyName
import kr.alltaxicall.core.looksLikeCallApp
import kr.alltaxicall.core.won

class MainActivity : Activity() {
    private enum class Tab(val label: String) { DRIVE("운행"), LEDGER("장부"), SETTINGS("설정") }

    private val ui by lazy { Ui(this) }
    private val main = Handler(Looper.getMainLooper())
    private lateinit var scroll: ScrollView
    private lateinit var root: LinearLayout

    private var tab = Tab.DRIVE
    private var picking = false
    private var editing: Long? = null    // 장부에서 요금을 고치는 운행
    private var typed = ""
    private var daysBack = 0L
    private var installed: List<Pair<Source, String>> = emptyList()
    private var place: Any? = null       // 화면이 바뀌었을 때만 맨 위로 올린다

    private val redraw: () -> Unit = { render() }
    // 운행 시간만 흘러간다. 다른 화면을 다시 그리면 누르던 버튼이 사라질 수 있다.
    private val clockTick = object : Runnable {
        override fun run() {
            if (tab == Tab.DRIVE && desk.state.phase is Phase.Driving) render()
            main.postDelayed(this, 30_000)
        }
    }

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(getColor(R.color.bg))
            setOnApplyWindowInsetsListener { v, insets ->
                if (Build.VERSION.SDK_INT >= 30) {
                    val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                    v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
                } else {
                    @Suppress("DEPRECATION")
                    v.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
                }
                insets
            }
        }
        scroll = ScrollView(this).apply { isFillViewport = true }
        setContentView(root)
    }

    override fun onStart() {
        super.onStart()
        desk.watch(redraw)
        desk.keepAlive()
        render()
        main.postDelayed(clockTick, 30_000)
    }

    override fun onStop() {
        main.removeCallbacks(clockTick)
        desk.unwatch(redraw)
        super.onStop()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        show(Tab.DRIVE)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        when {
            picking -> { picking = false; render() }
            editing != null -> { editing = null; typed = ""; render() }
            tab != Tab.DRIVE -> show(Tab.DRIVE)
            else -> moveTaskToBack(true)
        }
    }

    /** 키보드처럼 연결되는 리모컨은 이 화면이 앞에 있을 때만 듣는다. */
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        val go = keyCode == KeyEvent.KEYCODE_ENTER || keyCode == KeyEvent.KEYCODE_SPACE
        if (go && desk.usesButton && tab == Tab.DRIVE && currentFocus !is android.widget.Button) {
            if (event.repeatCount == 0) desk.buttonPressed { desk.send(Event.Press) }
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, permissions, results)
        desk.keepAlive()
        render()
    }

    private fun show(next: Tab) {
        tab = next; picking = false; editing = null; typed = ""; daysBack = 0
        render()
    }

    private fun render() {
        val keepAt = scroll.scrollY
        val here = listOf(tab, picking, editing, daysBack, if (tab == Tab.DRIVE) desk.state.phase::class else null)
        val moved = here != place
        if (moved && desk.state.phase !is Phase.AskingFare && editing == null) typed = ""
        place = here

        root.removeAllViews()
        scroll.removeAllViews()
        val body = when {
            picking -> picker()
            editing != null -> desk.state.trip(editing!!)?.let(::fareEditor) ?: ledger()
            tab == Tab.LEDGER -> ledger()
            tab == Tab.SETTINGS -> settings()
            else -> drive()
        }
        body.setPadding(ui.dp(16), ui.dp(4), ui.dp(16), ui.dp(16))
        root.addView(header(), LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        scroll.addView(body)
        root.addView(scroll, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        root.addView(tabs(), LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        if (moved) scroll.scrollTo(0, 0) else scroll.post { scroll.scrollTo(0, keepAt) }
    }

    /* ---------- 머리와 탭 ---------- */

    private fun header(): View {
        val (word, tint) = when (desk.state.phase) {
            Phase.OffDuty -> "쉼" to R.color.lamp_off
            is Phase.Driving -> "주행" to R.color.lamp_driving
            else -> "빈차" to R.color.lamp_vacant
        }
        return ui.row {
            setPadding(ui.dp(16), ui.dp(10), ui.dp(16), ui.dp(10))
            addView(ui.text("올택시콜", 22f, true).apply { layoutParams = ui.share() })
            addView(ui.text(word, 26f, true, tint).apply {
                layoutParams = LinearLayout.LayoutParams(ui.dp(104), WRAP_CONTENT)
                gravity = Gravity.CENTER
                background = ui.box(R.color.lamp_bg, R.color.lamp_bg, 8, 1)
                setPadding(0, ui.dp(6), 0, ui.dp(6))
            })
        }
    }

    private fun tabs(): View = ui.row(0) {
        setBackgroundColor(getColor(R.color.surface))
        Tab.entries.forEach { t ->
            val on = t == tab
            addView(ui.text(t.label, 21f, true, if (on) R.color.accent else R.color.muted).apply {
                layoutParams = ui.share()
                gravity = Gravity.CENTER
                minHeight = ui.dp(64)
                isClickable = true
                isSelected = on
                setOnClickListener { show(t) }
            })
        }
    }

    /* ---------- 운행 ---------- */

    private fun drive(): LinearLayout = ui.column(14) {
        val now = System.currentTimeMillis()
        val phase = desk.state.phase
        if (phase is Phase.AskingFare) {
            // 숫자판과 저장 버튼이 한 화면에 다 들어와야 하므로 안내 글은 제목 하나로 줄인다
            addView(ui.text(if (desk.listening) "듣고 있습니다" else DriverService.title(phase), 30f, true))
        } else {
            addView(ui.text(DriverService.title(phase), 30f, true))
            addView(ui.card { addView(ui.text(if (desk.listening) "듣고 있습니다. 말씀하세요." else desk.caption, 20f)) })
        }
        when (phase) {
            Phase.OffDuty -> {
                addView(ui.button("영업 시작", "누르면 핸들 버튼과 알림이 켜집니다", Ui.Tone.ACCENT, 34f, 170) { startDuty() })
                addView(today(now))
            }
            is Phase.Waiting -> {
                addView(ui.button("카카오 잡았어", "카카오T에서 수락한 뒤 누르세요", Ui.Tone.KAKAO, 36f, 170) { desk.send(Event.Caught(Sources.KAKAO)) })
                (desk.state.others + Sources.STREET).chunked(2).forEach { pair ->
                    addView(ui.row {
                        pair.forEach { s ->
                            val label = if (s == Sources.STREET) "길손님 탔어" else "${s.name} 잡았어"
                            addView(ui.button(label) { desk.send(Event.Caught(s)) }.apply { layoutParams = ui.share() })
                        }
                    })
                }
                if (phase.toResume.isNotEmpty()) addView(openApps("멈춰 둔 콜 앱 다시 켜기", phase.toResume))
                addView(ui.row {
                    addView(ui.button("카카오T 열기") { open(Sources.KAKAO) }.apply { layoutParams = ui.share() })
                    addView(talkButton().apply { layoutParams = ui.share() })
                })
                addView(today(now))
                addView(ui.button("영업 끝") { desk.send(Event.EndDuty) })
            }
            is Phase.Driving -> {
                addView(ui.button("운행 끝났어", drivingFor(now - phase.since), Ui.Tone.GO, 36f, 170) { desk.send(Event.Finish()) })
                if (phase.toPause.isNotEmpty()) addView(openApps("콜 멈춤으로 바꿀 앱", phase.toPause))
                addView(ui.row {
                    addView(ui.button("잘못 눌렀어") { desk.send(Event.Undo) }.apply { layoutParams = ui.share() })
                    addView(talkButton().apply { layoutParams = ui.share() })
                })
            }
            is Phase.AskingFare -> {
                keypad { desk.send(Event.FareGiven(it)) }
                addView(ui.row {
                    addView(ui.button("나중에 적기") { desk.send(Event.FareSkipped) }.apply { layoutParams = ui.share() })
                    addView(talkButton().apply { layoutParams = ui.share() })
                })
            }
        }
    }

    private fun drivingFor(ms: Long): String =
        if (ms < 60_000) "방금 시작했습니다" else "${ms / 60_000}분째 운행 중"

    private fun today(now: Long): View {
        val t = desk.state.today(now, desk.zone)
        return ui.card {
            addView(ui.text("오늘 ${t.count}건", 18f, color = R.color.muted))
            addView(ui.text(won(t.fare), 32f, true))
            if (t.missingFare > 0) addView(ui.text("요금을 안 적은 운행 ${t.missingFare}건", 18f, color = R.color.muted))
        }
    }

    private fun openApps(title: String, apps: List<Source>): View = ui.card(10) {
        addView(ui.text(title, 18f, true, R.color.muted))
        apps.forEach { a -> addView(ui.button("${a.name} 열기") { open(a) }) }
    }

    private fun talkButton() = ui.button(if (desk.listening) "듣기 멈춤" else "말하기", tone = if (desk.listening) Ui.Tone.ACCENT else Ui.Tone.PLAIN) {
        if (granted(Manifest.permission.RECORD_AUDIO)) desk.talk() else ask(Manifest.permission.RECORD_AUDIO)
    }

    private fun startDuty() {
        desk.send(Event.StartDuty)
        val wanted = buildList {
            if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
            add(Manifest.permission.RECORD_AUDIO)
        }.filterNot(::granted)
        if (wanted.isNotEmpty()) requestPermissions(wanted.toTypedArray(), 1)
    }

    private fun open(app: Source) {
        val intent = packageManager.getLaunchIntentForPackage(app.id)
        if (intent == null) {
            AlertDialog.Builder(this).setMessage("${app.name} 앱이 이 휴대폰에 없습니다.").setPositiveButton("확인", null).show()
        } else {
            startActivity(intent)
        }
    }

    /* ---------- 요금 숫자판 ---------- */

    private fun LinearLayout.keypad(onSave: (Int) -> Unit) {
        val amount = typed.toIntOrNull() ?: 0
        addView(ui.text(if (typed.isEmpty()) "0원" else won(amount), 44f, true).apply { gravity = Gravity.END })
        listOf("123", "456", "789", "⌫0+").forEach { keys ->
            addView(ui.row {
                keys.forEach { k ->
                    val label = if (k == '+') "00" else k.toString()
                    addView(ui.button(label, sp = 30f, height = 60) { type(label) }.apply {
                        layoutParams = ui.share()
                        if (k == '⌫') contentDescription = "지우기"
                    })
                }
            })
        }
        val ok = amount in Fare.RANGE
        addView(ui.button("${if (ok) won(amount) else "요금"} 저장", tone = Ui.Tone.GO, sp = 28f, height = 88) { onSave(amount) }.apply {
            isEnabled = ok
            alpha = if (ok) 1f else 0.45f
        })
    }

    private fun type(key: String) {
        typed = if (key == "⌫") typed.dropLast(1) else (typed + key).trimStart('0').take(6)
        render()
    }

    private fun fareEditor(t: Trip): LinearLayout = ui.column(12) {
        addView(ui.text("${t.source.name} 요금 고치기", 28f, true))
        addView(ui.text("${clock(t.startedAt)} 출발 · 지금 ${t.fare?.let(::won) ?: "안 적음"}", 20f, color = R.color.muted))
        keypad { desk.send(Event.SetFare(t.id, it)); editing = null; typed = ""; render() }
        addView(ui.row {
            addView(ui.button("그만두기") { editing = null; typed = ""; render() }.apply { layoutParams = ui.share() })
            addView(ui.button("이 운행 지우기") { confirmDelete(t) }.apply { layoutParams = ui.share() })
        })
    }

    private fun confirmDelete(t: Trip) {
        AlertDialog.Builder(this)
            .setMessage("${clock(t.startedAt)} ${t.source.name} 운행을 장부에서 지울까요? 되돌릴 수 없습니다.")
            .setPositiveButton("지우기") { _, _ -> editing = null; typed = ""; desk.send(Event.DeleteTrip(t.id)); render() }
            .setNegativeButton("그대로 두기", null)
            .show()
    }

    /* ---------- 장부 ---------- */

    private fun ledger(): LinearLayout = ui.column(12) {
        val day = businessDay(System.currentTimeMillis(), desk.zone).minusDays(daysBack)
        val total = desk.state.totalOf(day, desk.zone)
        addView(ui.row {
            addView(ui.button("이전") { daysBack++; render() }.apply { layoutParams = LinearLayout.LayoutParams(ui.dp(84), WRAP_CONTENT) })
            addView(ui.text(dayName(day), 22f, true).apply { layoutParams = ui.share(); gravity = Gravity.CENTER })
            addView(ui.button("다음") { if (daysBack > 0) { daysBack--; render() } }.apply {
                layoutParams = LinearLayout.LayoutParams(ui.dp(84), WRAP_CONTENT)
                isEnabled = daysBack > 0
                alpha = if (daysBack > 0) 1f else 0.4f
            })
        })
        addView(ui.card {
            addView(ui.text("${total.count}건", 18f, color = R.color.muted))
            addView(ui.text(won(total.fare), 36f, true))
            total.bySource.forEach { (source, trips) ->
                addView(ui.row {
                    addView(ui.text("${source.name} ${trips.size}건", 19f).apply { layoutParams = ui.share() })
                    addView(ui.text(won(trips.sumOf { it.fare ?: 0 }), 19f, true).apply { layoutParams = LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT) })
                })
            }
        })
        if (total.trips.isEmpty()) addView(ui.text("이날은 적힌 운행이 없습니다.", 20f, color = R.color.muted))
        else addView(ui.text("운행을 누르면 요금을 고칠 수 있습니다", 17f, color = R.color.muted))
        total.trips.asReversed().forEach { t ->
            addView(ui.button("${clock(t.startedAt)}  ${t.source.name}", t.fare?.let(::won) ?: "요금 적기", sp = 21f) {
                editing = t.id; typed = ""; render()
            })
        }
    }

    private fun dayName(day: LocalDate): String =
        day.format(DateTimeFormatter.ofPattern("M월 d일 (E)", Locale.KOREAN)) + when (daysBack) { 0L -> "\n오늘"; 1L -> "\n어제"; else -> "" }

    private fun clock(at: Long): String =
        Instant.ofEpochMilli(at).atZone(desk.zone).format(DateTimeFormatter.ofPattern("HH:mm"))

    /* ---------- 설정 ---------- */

    private fun settings(): LinearLayout = ui.column(14) {
        val others = desk.state.others
        addView(section("같이 쓰는 콜 앱"))
        addView(ui.card {
            addView(ui.text(listOf(Sources.KAKAO).plus(others).joinToString(", ") { it.name }, 22f, true))
            addView(ui.button("콜 앱 고르기") { installed = launchable(); picking = true; render() })
        })
        addView(section("핸들 버튼"))
        addView(ui.card {
            addView(ui.text(
                desk.lastButtonAt?.let { "버튼이 잘 눌립니다. 마지막 ${clock(it)}" }
                    ?: "블루투스 리모컨을 휴대폰에 연결한 뒤, 영업 시작을 누르고 버튼을 눌러 보세요. 눌리면 여기에 시각이 나옵니다.", 19f))
            addView(ui.text("한 번: 카카오 잡았어 / 운행 끝났어\n두 번: 말하기\n이전 곡 버튼: 취소", 18f, color = R.color.muted))
            addView(toggle("핸들 버튼 쓰기", desk.usesButton) { desk.usesButton = it })
        })
        addView(section("소리"))
        addView(toggle("말로 알려 주기", desk.speaks) { desk.speaks = it })
        val missing = buildList {
            if (!granted(Manifest.permission.RECORD_AUDIO)) add("마이크" to Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= 33 && !granted(Manifest.permission.POST_NOTIFICATIONS)) add("알림" to Manifest.permission.POST_NOTIFICATIONS)
        }
        missing.forEach { (name, permission) ->
            addView(ui.button("$name 허용하기", if (name == "마이크") "말로 하려면 필요합니다" else "카카오T를 보는 중에도 버튼이 뜹니다", Ui.Tone.ACCENT) { ask(permission) })
        }
        addView(section("지키는 것"))
        addView(ui.text(
            "올택시콜은 카카오T 화면을 읽거나 대신 누르지 않습니다. 콜은 기사님이 카카오T에서 직접 수락합니다.\n\n" +
                "인터넷을 쓰지 않으며 장부는 이 휴대폰에만 있습니다. 앱을 지우면 장부도 사라집니다.\n\n" +
                "말하기를 쓸 때 목소리는 휴대폰의 음성 인식 서비스(대개 구글)가 처리합니다.", 18f, color = R.color.muted))
    }

    private fun section(title: String) = ui.text(title, 20f, true, R.color.muted)

    private fun toggle(label: String, on: Boolean, set: (Boolean) -> Unit) =
        ui.button("$label: ${if (on) "켜짐" else "꺼짐"}", tone = if (on) Ui.Tone.ACCENT else Ui.Tone.PLAIN) { set(!on) }

    private fun picker(): LinearLayout = ui.column(10) {
        addView(ui.text("같이 쓰는 콜 앱", 28f, true))
        addView(ui.text("카카오T는 이미 들어 있습니다. 다른 콜 앱을 누르면 파랗게 켜집니다.", 19f, color = R.color.muted))
        addView(ui.button("다 골랐어요", tone = Ui.Tone.GO) { picking = false; render() })
        val chosen = desk.state.others
        val (likely, rest) = installed.partition { (s, label) -> chosen.any { it.id == s.id } || looksLikeCallApp(s.id, label) }
        fun add(list: List<Pair<Source, String>>) = list.forEach { (s, label) ->
            val on = chosen.any { it.id == s.id }
            addView(ui.button(label, tone = if (on) Ui.Tone.ACCENT else Ui.Tone.PLAIN, sp = 20f, height = 64) {
                desk.send(Event.SetOthers(if (on) chosen.filter { it.id != s.id } else chosen + s))
            })
        }
        if (likely.isNotEmpty()) addView(section("콜 앱으로 보이는 것"))
        add(likely)
        addView(section("다른 앱"))
        add(rest)
    }

    private fun launchable(): List<Pair<Source, String>> =
        packageManager.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
            .map { it.activityInfo.packageName to it.loadLabel(packageManager).toString() }
            .distinctBy { it.first }
            .filter { (id, _) -> id != packageName && id != Sources.KAKAO.id }
            .map { (id, label) -> Source(id, friendlyName(id, label)) to label }
            .sortedBy { it.second }

    private fun granted(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    /** 두 번 거절하면 안드로이드가 다시 묻지 않으므로 설정 화면으로 보낸다. */
    private fun ask(permission: String) {
        val asked = getSharedPreferences("settings", MODE_PRIVATE)
        if (asked.getBoolean(permission, false) && !shouldShowRequestPermissionRationale(permission)) {
            startActivity(
                Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                    .setData(android.net.Uri.fromParts("package", packageName, null))
            )
        } else {
            asked.edit().putBoolean(permission, true).apply()
            requestPermissions(arrayOf(permission), 1)
        }
    }
}
