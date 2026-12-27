package kr.alltaxicall.driver

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import java.io.File
import java.util.concurrent.TimeUnit
import kr.alltaxicall.core.Phase
import kr.alltaxicall.core.Source
import kr.alltaxicall.core.Sources
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper

@RunWith(RobolectricTestRunner::class)
class DriveFlowTest {
    private lateinit var app: App
    private lateinit var activity: ActivityController<MainActivity>

    @Before fun open() {
        app = RuntimeEnvironment.getApplication() as App
        shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS)
        install("com.kakao.taxi.driver", "카카오 T 택시 기사용")
        install("com.ubercab.driver", "Uber Driver")
        install("com.example.radio", "라디오")
        activity = Robolectric.buildActivity(MainActivity::class.java).setup()
    }

    private fun install(id: String, label: String) {
        val main = ComponentName(id, "$id.Main")
        shadowOf(app.packageManager).apply {
            addActivityIfNotPresent(main).nonLocalizedLabel = label
            addIntentFilterForActivity(main, IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) })
        }
    }

    private fun texts(v: View = activity.get().window.decorView): List<TextView> = when (v) {
        is TextView -> listOf(v)
        is ViewGroup -> (0 until v.childCount).flatMap { texts(v.getChildAt(it)) }
        else -> emptyList()
    }
    private fun sees(s: String) = texts().any { s in it.text }
    private fun tap(s: String) {
        val v = texts().firstOrNull { it.isClickable && it.isEnabled && it.text.lines().first() == s }
            ?: error("'$s' 버튼이 없음. 화면: ${texts().map { it.text }}")
        v.performClick()
        ShadowLooper.idleMainLooper()
    }
    private fun pass(seconds: Long) = ShadowLooper.idleMainLooper(seconds, TimeUnit.SECONDS)

    private fun service(intent: Intent = Intent(app, DriverService::class.java)) =
        Robolectric.buildService(DriverService::class.java, intent).create().startCommand(0, 1)

    private fun note(): Notification = shadowOf(app.getSystemService(NotificationManager::class.java)).allNotifications.last()

    private fun shoot(name: String) {
        val v = activity.get().window.decorView
        val b = Bitmap.createBitmap(v.width, v.height, Bitmap.Config.ARGB_8888)
        v.draw(Canvas(b))
        val out = File("build/shots").apply { mkdirs() }
        File(out, "$name.png").outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun `앱 고르기부터 운행 한 건까지`() {
        shoot("1-off")
        tap("설정"); shoot("7-settings")
        tap("콜 앱 고르기")
        assertFalse("카카오T는 고를 필요가 없다", texts().any { it.isClickable && "카카오 T" in it.text })
        tap("Uber Driver"); shoot("8-picker"); tap("다 골랐어요")
        assertEquals(listOf(Source("com.ubercab.driver", "우버")), app.desk.state.others)

        tap("운행"); tap("영업 시작"); shoot("2-waiting")
        tap("카카오 잡았어"); shoot("3-driving")
        assertTrue(sees("우버는 콜 멈춤으로 바꿔 주세요"))
        tap("우버 열기")
        assertEquals("com.ubercab.driver", shadowOf(activity.get()).nextStartedActivity.component?.packageName)

        tap("운행 끝났어")
        "12".forEach { tap(it.toString()) }; tap("00"); tap("0"); shoot("4-fare")
        tap("12,000원 저장"); shoot("5-after")
        assertEquals(12_000, app.desk.state.trips.single().fare)
        assertTrue(sees("멈춰 둔 우버를 다시 켜 주세요"))

        tap("장부"); shoot("6-ledger"); assertTrue(sees("12,000원"))
    }

    @Test fun `장부에서 요금을 고칠 수 있다`() {
        tap("영업 시작"); tap("길손님 탔어"); tap("운행 끝났어"); tap("나중에 적기")
        assertNull(app.desk.state.trips.single().fare)
        tap("장부")
        texts().first { it.isClickable && "길손님" in it.text }.performClick()
        tap("8"); tap("4"); tap("00"); tap("8,400원 저장")
        assertEquals(8_400, app.desk.state.trips.single().fare)
    }

    @Test fun `알림 버튼만으로 운행을 적는다`() {
        tap("영업 시작")
        val s = service()
        assertEquals("콜 기다리는 중", note().extras.getString(Notification.EXTRA_TITLE))
        assertEquals("카카오 잡았어", note().actions.first().title.toString())
        val pressed = shadowOf(note().actions.first().actionIntent).savedIntent
        s.withIntent(pressed).startCommand(0, 2)
        assertTrue(app.desk.state.phase is Phase.Driving)
        assertEquals("운행 끝났어", note().actions.first().title.toString())
        s.destroy()
    }

    @Test fun `핸들 버튼`() {
        tap("영업 시작")
        val button = HandleButton(app, app.desk)
        fun press(code: Int) {
            assertTrue(button.onKey(KeyEvent(KeyEvent.ACTION_DOWN, code)))
            assertTrue(button.onKey(KeyEvent(KeyEvent.ACTION_UP, code)))
        }
        press(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE); pass(1)
        assertEquals(Sources.KAKAO, (app.desk.state.phase as Phase.Driving).source)
        press(KeyEvent.KEYCODE_MEDIA_PREVIOUS); pass(1)
        assertTrue("이전 곡은 취소", app.desk.state.phase is Phase.Waiting)
        press(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE); press(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE); pass(1)
        assertTrue("두 번은 말하기라서 운행으로 적지 않는다", app.desk.state.phase is Phase.Waiting)
        assertFalse(button.onKey(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_VOLUME_UP)))
        button.chime(); button.release()
    }

    @Test fun `앱이 죽었다 살아나도 운행이 이어진다`() {
        tap("영업 시작"); tap("카카오 잡았어")
        assertEquals(app.desk.state.phase, Desk(app).state.phase)
    }

    @Test fun `카카오T 화면이나 인터넷에 손댈 권한이 없다`() {
        val info = app.packageManager.getPackageInfo(app.packageName, PackageManager.GET_PERMISSIONS or PackageManager.GET_SERVICES)
        val asked = info.requestedPermissions.orEmpty().toList()
        listOf("INTERNET", "SYSTEM_ALERT_WINDOW", "BIND_ACCESSIBILITY_SERVICE", "QUERY_ALL_PACKAGES").forEach { p ->
            assertFalse(p, asked.any { it.endsWith(p) })
        }
        assertEquals(listOf(DriverService::class.java.name), info.services.orEmpty().map { it.name })
    }

    @Test @Config(sdk = [28], qualifiers = "ko-rKR-w360dp-h640dp-night-xhdpi")
    fun `작은 옛 휴대폰의 밤 화면`() {
        shoot("n1-off"); tap("영업 시작"); shoot("n2-waiting"); tap("카카오 잡았어"); shoot("n3-driving"); tap("운행 끝났어"); shoot("n4-fare")
    }
}
