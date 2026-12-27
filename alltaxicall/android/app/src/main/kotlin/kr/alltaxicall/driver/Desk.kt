package kr.alltaxicall.driver

import android.content.Context
import android.content.Intent
import android.util.AtomicFile
import android.util.Log
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.time.ZoneId
import kr.alltaxicall.core.Codec
import kr.alltaxicall.core.Commands
import kr.alltaxicall.core.Event
import kr.alltaxicall.core.Phase
import kr.alltaxicall.core.Reducer
import kr.alltaxicall.core.State

/**
 * 앱 전체가 함께 쓰는 상태. 화면, 알림, 핸들 버튼, 음성이 모두 [send]로 들어온다.
 * 기사가 무언가 했을 때만 말한다. 카카오T 콜이 울리는 동안 끼어들지 않기 위해서다.
 * 메인 스레드에서만 쓴다.
 */
class Desk(private val context: Context) {
    val zone: ZoneId = ZoneId.systemDefault()
    private val reducer = Reducer(zone)
    private val file = AtomicFile(File(context.filesDir, "ledger.tsv"))
    private val prefs = context.getSharedPreferences("settings", Context.MODE_PRIVATE)
    private val voice = Voice(context, onHeard = ::heard, onListening = { listening = it; changed() }, onUnavailable = ::tell)
    private val listeners = LinkedHashSet<() -> Unit>()

    var state: State = load()
        private set
    var caption: String = if (state.phase == Phase.OffDuty) "안녕하세요. 영업 시작을 눌러 주세요." else "이어서 진행합니다."
        private set
    var listening = false
        private set

    /** 핸들 버튼이 마지막으로 눌린 때. 설정 화면에서 연결을 확인하는 데 쓴다. */
    var lastButtonAt: Long? = null
        private set

    var speaks: Boolean
        get() = prefs.getBoolean("speaks", true)
        set(on) { prefs.edit().putBoolean("speaks", on).apply(); if (!on) voice.stop(); changed() }

    var usesButton: Boolean
        get() = prefs.getBoolean("button", true)
        set(on) { prefs.edit().putBoolean("button", on).apply(); changed() }

    fun send(event: Event) {
        val before = state.phase
        val step = reducer.reduce(state, event, System.currentTimeMillis())
        voice.stop()
        state = step.state
        save()
        if ((before == Phase.OffDuty) != (state.phase == Phase.OffDuty) || !DriverService.running) keepAlive()
        step.say?.let { say ->
            caption = say
            val then = if (step.listen && voice.canListen) voice::listen else null
            if (speaks) voice.speak(say, then)
        }
        changed()
    }

    /** 기사가 "말하기"를 눌렀을 때 */
    fun talk() {
        if (listening) voice.stop() else voice.listen()
    }

    fun buttonPressed(action: () -> Unit) {
        lastButtonAt = System.currentTimeMillis()
        action()
        changed()
    }

    fun watch(listener: () -> Unit) { listeners += listener }
    fun unwatch(listener: () -> Unit) { listeners -= listener }

    /** 영업 중에는 다른 앱이 앞에 있어도 버튼과 알림이 살아 있어야 한다. */
    fun keepAlive() {
        val service = Intent(context, DriverService::class.java)
        if (state.phase == Phase.OffDuty) context.stopService(service)
        else try {
            context.startForegroundService(service)
        } catch (e: IllegalStateException) {
            Log.w(TAG, "백그라운드에서는 서비스를 새로 띄울 수 없음", e)
        }
    }

    private fun heard(said: List<String>) = send(Commands.parse(said, state) ?: Event.Misheard)

    private fun tell(message: String) { caption = message; changed() }

    private fun changed() = listeners.toList().forEach { it() }

    private fun load(): State = try {
        Codec.decode(file.readFully().decodeToString())
    } catch (e: FileNotFoundException) {
        State()
    }

    private fun save() {
        try {
            val out = file.startWrite()
            try {
                out.write(Codec.encode(state).toByteArray())
                file.finishWrite(out)
            } catch (e: IOException) {
                file.failWrite(out)
                throw e
            }
        } catch (e: IOException) {
            Log.e(TAG, "장부 저장 실패", e)
            caption = "장부를 저장하지 못했습니다. 휴대폰 저장 공간을 확인해 주세요."
        }
    }

    companion object { const val TAG = "AllTaxiCall" }
}
