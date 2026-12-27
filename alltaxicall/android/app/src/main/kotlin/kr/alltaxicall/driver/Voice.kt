package kr.alltaxicall.driver

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale

/** 말하기와 듣기. 듣기는 기사가 버튼을 누르거나 요금을 물었을 때만 켠다. */
class Voice(
    private val context: Context,
    private val onHeard: (List<String>) -> Unit,
    private val onListening: (Boolean) -> Unit,
    private val onUnavailable: (String) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private val audio = context.getSystemService(AudioManager::class.java)
    private val guidance = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
    // 라디오나 길 안내를 끊지 않고 잠깐 줄이기만 한다
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
        .setAudioAttributes(guidance)
        .build()

    private var tts: TextToSpeech? = null
    private var ready = false
    private var silent = false   // 한국어 음성이 없는 휴대폰
    private var waiting: Pair<String, (() -> Unit)?>? = null
    private var turn = 0
    private var after: (() -> Unit)? = null
    private var recognizer: SpeechRecognizer? = null

    val canListen: Boolean
        get() = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED &&
            SpeechRecognizer.isRecognitionAvailable(context)

    fun speak(text: String, then: (() -> Unit)? = null) {
        if (silent) { then?.invoke(); return }
        val engine = tts
        if (engine == null) {
            waiting = text to then
            tts = TextToSpeech(context) { status -> main.post { started(status) } }
            return
        }
        if (!ready) { waiting = text to then; return }
        after = then
        audio.requestAudioFocus(focus)
        val result = engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, (++turn).toString())
        if (result != TextToSpeech.SUCCESS) finished(turn)
    }

    private fun started(status: Int) {
        val engine = tts ?: return
        val (text, then) = waiting ?: (null to null)
        waiting = null
        val korean = status == TextToSpeech.SUCCESS && engine.setLanguage(Locale.KOREAN) >= TextToSpeech.LANG_AVAILABLE
        if (!korean) {
            engine.shutdown()
            tts = null
            silent = true
            onUnavailable(listOfNotNull(text, "(휴대폰에 한국어 음성이 없어 글자로만 알려 드립니다)").joinToString("\n"))
            then?.invoke()
            return
        }
        engine.setAudioAttributes(guidance)
        engine.setSpeechRate(0.95f)
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String) = Unit
            override fun onDone(id: String) = done(id)
            @Deprecated("Deprecated in Java")
            override fun onError(id: String) = done(id)
            override fun onError(id: String, code: Int) = done(id)
            private fun done(id: String) { main.post { finished(id.toInt()) } }
        })
        ready = true
        text?.let { speak(it, then) }
    }

    /** 새 말에 밀려난 옛 말이 끝났다는 신호는 무시한다. */
    private fun finished(id: Int) {
        if (id != turn) return
        audio.abandonAudioFocusRequest(focus)
        after.also { after = null }?.invoke()
    }

    fun listen() {
        stop()
        if (!canListen) {
            onUnavailable("말로 하려면 설정에서 마이크를 허용해 주세요.")
            return
        }
        val r = SpeechRecognizer.createSpeechRecognizer(context)
        recognizer = r
        r.setRecognitionListener(object : RecognitionListener {
            override fun onResults(results: Bundle) = finish(r) {
                onHeard(results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty())
            }
            override fun onError(error: Int) = finish(r) {
                when (error) {
                    SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> onHeard(emptyList())
                    else -> onUnavailable("지금은 말을 들을 수 없습니다. 버튼을 눌러 주세요.")
                }
            }
            override fun onReadyForSpeech(params: Bundle?) = Unit
            override fun onBeginningOfSpeech() = Unit
            override fun onRmsChanged(rmsdB: Float) = Unit
            override fun onBufferReceived(buffer: ByteArray?) = Unit
            override fun onEndOfSpeech() = Unit
            override fun onPartialResults(partialResults: Bundle?) = Unit
            override fun onEvent(eventType: Int, params: Bundle?) = Unit
        })
        r.startListening(
            Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ko-KR")
                .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
        )
        onListening(true)
    }

    private fun finish(r: SpeechRecognizer, then: () -> Unit) {
        if (recognizer !== r) return
        close()
        then()
    }

    private fun close() {
        recognizer?.destroy()
        recognizer = null
        onListening(false)
    }

    /** 하던 말과 듣기를 모두 멈춘다. */
    fun stop() {
        turn++
        after = null
        waiting = null
        if (ready) tts?.stop()
        audio.abandonAudioFocusRequest(focus)
        if (recognizer != null) close()
    }
}
