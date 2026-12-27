package kr.alltaxicall.driver

import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.KeyEvent
import kotlin.math.PI
import kotlin.math.min
import kotlin.math.sin
import kr.alltaxicall.core.Event

/**
 * 핸들에 다는 블루투스 리모컨. 음악용 재생 버튼으로 연결되므로 그 신호를 받는다.
 * 한 번 = 다음 할 일, 두 번(또는 다음 곡) = 말하기, 이전 곡 = 취소.
 */
class HandleButton(context: Context, private val desk: Desk) {
    private val main = Handler(Looper.getMainLooper())
    private val session = MediaSession(context, "alltaxicall")
    private var waitingSecond = false
    private val single = Runnable {
        waitingSecond = false
        desk.buttonPressed { desk.send(Event.Press) }
    }

    init {
        session.setCallback(object : MediaSession.Callback() {
            override fun onMediaButtonEvent(intent: Intent): Boolean {
                @Suppress("DEPRECATION")
                val key = intent.getParcelableExtra<KeyEvent>(Intent.EXTRA_KEY_EVENT) ?: return false
                return onKey(key)
            }
        }, main)
        session.setPlaybackState(
            PlaybackState.Builder()
                .setActions(
                    PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
                        PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS
                )
                .setState(PlaybackState.STATE_PLAYING, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 0f)
                .build()
        )
        session.isActive = true
    }

    fun onKey(key: KeyEvent): Boolean {
        val pressed = key.action == KeyEvent.ACTION_DOWN && key.repeatCount == 0
        when (key.keyCode) {
            KeyEvent.KEYCODE_HEADSETHOOK, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
            KeyEvent.KEYCODE_MEDIA_PLAY, KeyEvent.KEYCODE_MEDIA_PAUSE -> if (pressed) mainKey()
            KeyEvent.KEYCODE_MEDIA_NEXT -> if (pressed) desk.buttonPressed { desk.talk() }
            KeyEvent.KEYCODE_MEDIA_PREVIOUS -> if (pressed) desk.buttonPressed { desk.send(Event.Undo) }
            else -> return false
        }
        return true
    }

    private fun mainKey() {
        if (waitingSecond) {
            waitingSecond = false
            main.removeCallbacks(single)
            desk.buttonPressed { desk.talk() }
        } else {
            waitingSecond = true
            main.postDelayed(single, DOUBLE_PRESS_MS)
        }
    }

    /**
     * 짧은 확인음. 안드로이드는 마지막으로 소리를 낸 앱에 재생 버튼 신호를 보내므로,
     * 이 소리는 핸들 버튼이 우리 앱으로 오게 하는 역할도 한다.
     */
    fun chime() {
        try {
            val rate = 22_050
            val samples = ShortArray(rate / 5) { i ->
                val hz = if (i < rate / 10) 880.0 else 1175.0
                val fade = min(1.0, (rate / 5 - i) / (rate / 20.0)) * min(1.0, i / 200.0)
                (sin(2 * PI * hz * i / rate) * fade * 6_000).toInt().toShort()
            }
            val track = AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
                )
                .setAudioFormat(
                    AudioFormat.Builder().setSampleRate(rate).setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()
                )
                .setTransferMode(AudioTrack.MODE_STATIC)
                .setBufferSizeInBytes(samples.size * 2)
                .build()
            track.write(samples, 0, samples.size)
            track.play()
            main.postDelayed({ track.release() }, 600)
        } catch (e: IllegalStateException) {
            Log.w(Desk.TAG, "확인음을 내지 못함", e)
        } catch (e: UnsupportedOperationException) {
            Log.w(Desk.TAG, "확인음을 내지 못함", e)
        }
    }

    fun release() {
        main.removeCallbacks(single)
        session.release()
    }

    companion object { const val DOUBLE_PRESS_MS = 400L }
}
