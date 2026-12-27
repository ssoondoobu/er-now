package kr.alltaxicall.driver

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.text.SpannableString
import android.text.Spanned
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/** 화면을 쌓는 작은 도구. 운전석에서 팔 길이로 읽히도록 글자와 버튼을 크게 잡는다. */
class Ui(private val context: Context) {
    enum class Tone(val fill: Int, val ink: Int, val border: Int) {
        PLAIN(R.color.surface, R.color.ink, R.color.muted),
        ACCENT(R.color.accent, R.color.on_accent, R.color.accent),
        GO(R.color.go, R.color.on_go, R.color.go),
        KAKAO(R.color.kakao, R.color.on_kakao, R.color.kakao),
    }

    fun dp(v: Int): Int = (v * context.resources.displayMetrics.density).toInt()
    fun color(id: Int): Int = context.getColor(id)

    fun column(gap: Int = 12, build: LinearLayout.() -> Unit): LinearLayout = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        build()
        spread(this, gap)
    }

    fun row(gap: Int = 10, build: LinearLayout.() -> Unit): LinearLayout = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        build()
        spread(this, gap)
    }

    private fun spread(box: LinearLayout, gap: Int) {
        for (i in 1 until box.childCount) {
            val lp = box.getChildAt(i).layoutParams as LinearLayout.LayoutParams
            if (box.orientation == LinearLayout.VERTICAL) lp.topMargin = dp(gap) else lp.marginStart = dp(gap)
        }
    }

    fun full(height: Int = WRAP_CONTENT) = LinearLayout.LayoutParams(MATCH_PARENT, height)
    fun share(weight: Float = 1f, height: Int = WRAP_CONTENT) = LinearLayout.LayoutParams(0, height, weight)

    fun text(value: CharSequence, sp: Float = 20f, bold: Boolean = false, color: Int = R.color.ink): TextView =
        TextView(context).apply {
            text = value
            textSize = sp
            setTextColor(color(color))
            if (bold) typeface = Typeface.DEFAULT_BOLD
            layoutParams = full()
        }

    /** 큰 글자와 그 아래 작은 설명이 있는 버튼 */
    fun button(label: String, sub: String? = null, tone: Tone = Tone.PLAIN, sp: Float = 22f, height: Int = 72, onClick: () -> Unit): Button =
        Button(context).apply {
            text = if (sub == null) label else SpannableString("$label\n$sub").apply {
                setSpan(RelativeSizeSpan(maxOf(0.5f, 16f / sp)), label.length, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                setSpan(StyleSpan(Typeface.BOLD), 0, label.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
            textSize = sp
            typeface = if (sub == null) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
            isAllCaps = false
            stateListAnimator = null
            setTextColor(color(tone.ink))
            background = RippleDrawable(
                ColorStateList.valueOf(0x33888888),
                box(tone.fill, tone.border, 16, 2), null
            )
            setPadding(dp(12), dp(10), dp(12), dp(10))
            minHeight = dp(height)
            minimumHeight = dp(height)
            layoutParams = full()
            setOnClickListener { onClick() }
        }

    fun card(gap: Int = 8, build: LinearLayout.() -> Unit): LinearLayout = column(gap, build).apply {
        background = box(R.color.surface, R.color.line, 14, 1)
        setPadding(dp(16), dp(14), dp(16), dp(14))
        layoutParams = full()
    }

    fun box(fill: Int, border: Int, radius: Int, width: Int) = GradientDrawable().apply {
        setColor(color(fill))
        cornerRadius = dp(radius).toFloat()
        setStroke(dp(width), color(border))
    }

    fun spacer(): View = View(context).apply { layoutParams = share(1f, 1) }
}
