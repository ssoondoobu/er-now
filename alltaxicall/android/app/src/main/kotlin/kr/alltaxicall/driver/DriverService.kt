package kr.alltaxicall.driver

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.os.Build
import android.os.IBinder
import kr.alltaxicall.core.Event
import kr.alltaxicall.core.Phase
import kr.alltaxicall.core.Sources

/** 영업 중에 카카오T가 앞에 있어도 알림 버튼과 핸들 버튼이 듣게 해 준다. */
class DriverService : Service() {
    private var button: HandleButton? = null
    private var shown: Phase? = null
    private val refresh: () -> Unit = {
        fitButton()
        if (shown != desk.state.phase) {
            shown = desk.state.phase
            button?.chime()
        }
        getSystemService(NotificationManager::class.java).notify(NOTE_ID, notification())
    }

    override fun onCreate() {
        super.onCreate()
        running = true
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "영업 중 표시", NotificationManager.IMPORTANCE_LOW)
                .apply { description = "카카오T를 쓰는 동안 콜 잡았어 버튼을 보여 줍니다"; setShowBadge(false) }
        )
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        goForeground()
        if (shown == null) {
            desk.watch(refresh)
            refresh()
        }
        when (intent?.action) {
            CAUGHT_KAKAO -> desk.send(Event.Caught(Sources.KAKAO))
            FINISH -> desk.send(Event.Finish())
            SKIP_FARE -> desk.send(Event.FareSkipped)
            UNDO -> desk.send(Event.Undo)
            TALK -> desk.talk()
        }
        if (desk.state.phase == Phase.OffDuty) stopSelf()
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        desk.unwatch(refresh)
        button?.release()
        button = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun fitButton() {
        if (desk.usesButton && button == null) button = HandleButton(this, desk)
        if (!desk.usesButton) { button?.release(); button = null }
    }

    private fun goForeground() {
        if (Build.VERSION.SDK_INT < 34) { startForeground(NOTE_ID, notification()); return }
        val special = ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        val mic = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        try {
            startForeground(NOTE_ID, notification(), if (mic) special or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else special)
        } catch (e: SecurityException) {
            // 화면이 안 보이는 때 되살아나면 마이크를 쓸 수 없다. 버튼과 장부만이라도 살린다.
            startForeground(NOTE_ID, notification(), special)
        }
    }

    private fun notification(): Notification {
        val phase = desk.state.phase
        val b = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_lamp)
            .setColor(getColor(R.color.accent))
            .setContentTitle(title(phase))
            .setContentText(if (desk.listening) "듣고 있습니다" else desk.caption)
            .setStyle(Notification.BigTextStyle().bigText(if (desk.listening) "듣고 있습니다" else desk.caption))
            .setContentIntent(open())
            .setOngoing(true)
            .setShowWhen(false)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setCategory(Notification.CATEGORY_SERVICE)
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        when (phase) {
            is Phase.Waiting -> { b.act("카카오 잡았어", CAUGHT_KAKAO); b.act("말하기", TALK) }
            is Phase.Driving -> { b.act("운행 끝났어", FINISH); b.act("취소", UNDO) }
            is Phase.AskingFare -> { b.act("요금 말하기", TALK); b.act("나중에", SKIP_FARE) }
            Phase.OffDuty -> Unit
        }
        return b.build()
    }

    private fun Notification.Builder.act(label: String, action: String) {
        val intent = Intent(this@DriverService, DriverService::class.java).setAction(action)
        val pending = PendingIntent.getForegroundService(this@DriverService, 0, intent, PendingIntent.FLAG_IMMUTABLE)
        addAction(Notification.Action.Builder(Icon.createWithResource(this@DriverService, R.drawable.ic_lamp), label, pending).build())
    }

    private fun open(): PendingIntent =
        PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)

    companion object {
        private const val CHANNEL = "duty"
        private const val NOTE_ID = 1
        const val CAUGHT_KAKAO = "caught-kakao"
        const val FINISH = "finish"
        const val SKIP_FARE = "skip-fare"
        const val UNDO = "undo"
        const val TALK = "talk"

        var running = false
            private set

        fun title(phase: Phase): String = when (phase) {
            Phase.OffDuty -> "영업 전"
            is Phase.Waiting -> "콜 기다리는 중"
            is Phase.Driving -> "${phase.source.name} 운행 중"
            is Phase.AskingFare -> "요금이 얼마였나요?"
        }
    }
}
