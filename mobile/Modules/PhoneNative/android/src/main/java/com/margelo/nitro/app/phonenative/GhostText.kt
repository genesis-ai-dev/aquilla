package com.margelo.nitro.app.phonenative

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable
import android.os.Build
import android.text.Editable
import android.text.Layout
import android.text.SpannableString
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextWatcher
import android.text.style.ForegroundColorSpan
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.widget.EditText
import java.lang.ref.WeakReference
import java.util.WeakHashMap
import kotlin.math.abs

/**
 * Grey words drawn straight after an EditText's typed text, on the same line and wrapping exactly like the text
 * (q188). They live in the view's overlay, so they are never part of the value, never take the cursor and never
 * reach the keyboard. The typed text and the grey words are laid out together with the field's own paint, width
 * and line spacing, with the typed part transparent, so the grey words start where the typed text ends, in either
 * direction (right-to-left text included). The field grows to fit them (its minimum height), up to the height its
 * layout allows, after which the field scrolls as usual.
 *
 * A tap on the grey words or Tab calls [onAccept]. Between a keystroke and the app's next suggestion the grey words
 * keep showing only while the typed text still runs along them, so they never show stale letters.
 */
internal class GhostText private constructor(private val view: EditText) :
  Drawable(), TextWatcher, View.OnLayoutChangeListener, View.OnTouchListener, View.OnKeyListener {
  private var base = ""
  private var ghost = ""
  private var color = Color.GRAY
  private var onAccept: (() -> Unit)? = null
  private var cached: StaticLayout? = null
  private var cachedKey: Any? = null
  private var downX = 0f
  private var downY = 0f
  private var downOnGhost = false
  private val slop = ViewConfiguration.get(view.context).scaledTouchSlop

  init {
    view.overlay.add(this)
    setBounds(0, 0, view.width, view.height)
    view.addTextChangedListener(this)
    view.addOnLayoutChangeListener(this)
    view.setOnTouchListener(this)
    view.setOnKeyListener(this)
  }

  fun update(ghost: String, color: Int, onAccept: () -> Unit) {
    this.base = view.text.toString()
    this.ghost = ghost
    this.color = color
    this.onAccept = onAccept
    cached = null
    resize()
    invalidateSelf()
  }

  /** The grey words to draw now: what is left of the typed text plus the suggestion after what is typed now. */
  private fun remaining(): Pair<String, String> {
    val typed = view.text.toString()
    if (ghost.isEmpty()) return typed to ""
    val whole = base + ghost
    if (typed.length > whole.length || !whole.startsWith(typed)) return typed to ""
    return typed to whole.substring(typed.length)
  }

  private fun layoutFor(typed: String, rest: String): StaticLayout? {
    val width = view.layout?.width ?: return null
    if (width <= 0 || rest.isEmpty()) return null
    val key = listOf(typed, rest, color, width, view.textSize, view.typeface, view.lineSpacingExtra, view.lineSpacingMultiplier)
    cached?.let { if (cachedKey == key) return it }
    val text = SpannableString(typed + rest)
    text.setSpan(ForegroundColorSpan(Color.TRANSPARENT), 0, typed.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    text.setSpan(ForegroundColorSpan(color), typed.length, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    val paint = TextPaint(view.paint)
    val builder = StaticLayout.Builder.obtain(text, 0, text.length, paint, width)
      .setAlignment(Layout.Alignment.ALIGN_NORMAL)
      .setLineSpacing(view.lineSpacingExtra, view.lineSpacingMultiplier)
      .setIncludePad(view.includeFontPadding)
      .setBreakStrategy(view.breakStrategy)
      .setHyphenationFrequency(view.hyphenationFrequency)
    if (Build.VERSION.SDK_INT >= 28) builder.setUseLineSpacingFromFallbacks(view.isFallbackLineSpacing)
    if (Build.VERSION.SDK_INT >= 29) builder.setTextDirection(view.textDirectionHeuristic)
    val layout = builder.build()
    cached = layout
    cachedKey = key
    return layout
  }

  /** Lets the field grow to show every grey line. */
  private fun resize() {
    val (typed, rest) = remaining()
    val layout = layoutFor(typed, rest)
    val needed = if (layout == null) 0 else layout.height + view.compoundPaddingTop + view.compoundPaddingBottom
    if (view.minHeight != needed) {
      view.minHeight = needed
      onHeightChange?.invoke()
    }
  }

  /** Set by the module: asks NitroUI to measure the field again. */
  var onHeightChange: (() -> Unit)? = null

  override fun draw(canvas: Canvas) {
    val (typed, rest) = remaining()
    val layout = layoutFor(typed, rest) ?: return
    // The overlay draws in the view's own coordinates, while the text is drawn scrolled; follow its scroll.
    val left = view.compoundPaddingLeft.toFloat()
    val top = view.extendedPaddingTop.toFloat()
    canvas.save()
    canvas.clipRect(left, top, (view.width - view.compoundPaddingRight).toFloat(), (view.height - view.extendedPaddingBottom).toFloat())
    canvas.translate(left - view.scrollX, top - view.scrollY)
    layout.draw(canvas)
    canvas.restore()
  }

  /** Whether a touch at (x, y) in the view lands on the grey words. */
  private fun isOnGhost(x: Float, y: Float): Boolean {
    val (typed, rest) = remaining()
    val layout = layoutFor(typed, rest) ?: return false
    val lx = x - view.compoundPaddingLeft + view.scrollX
    val ly = (y - view.extendedPaddingTop + view.scrollY).toInt()
    if (ly < 0 || ly > layout.height) return false
    val line = layout.getLineForVertical(ly)
    if (lx < layout.getLineLeft(line) || lx > layout.getLineRight(line)) return false
    return layout.getOffsetForHorizontal(line, lx) > typed.length
  }

  override fun onTouch(v: View, event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        downX = event.x
        downY = event.y
        downOnGhost = isOnGhost(event.x, event.y)
      }
      MotionEvent.ACTION_UP -> {
        val moved = abs(event.x - downX) > slop || abs(event.y - downY) > slop
        if (downOnGhost && !moved && isOnGhost(event.x, event.y)) {
          downOnGhost = false
          onAccept?.invoke()
          return true
        }
      }
      MotionEvent.ACTION_CANCEL -> downOnGhost = false
    }
    return false
  }

  override fun onKey(v: View, keyCode: Int, event: KeyEvent): Boolean {
    if (keyCode != KeyEvent.KEYCODE_TAB || event.hasModifiers(KeyEvent.META_SHIFT_ON)) return false
    if (remaining().second.isEmpty()) return false
    if (event.action == KeyEvent.ACTION_UP) onAccept?.invoke()
    return true
  }

  override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit

  override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit

  override fun afterTextChanged(s: Editable?) {
    resize()
    invalidateSelf()
  }

  override fun onLayoutChange(v: View, l: Int, t: Int, r: Int, b: Int, ol: Int, ot: Int, or: Int, ob: Int) {
    setBounds(0, 0, r - l, b - t)
    if (r - l != or - ol) {
      cached = null
      resize()
    }
    invalidateSelf()
  }

  override fun setAlpha(alpha: Int) = Unit

  override fun setColorFilter(colorFilter: ColorFilter?) = Unit

  @Deprecated("Deprecated in Java")
  override fun getOpacity(): Int = PixelFormat.TRANSLUCENT

  companion object {
    // The value is weak too: a GhostText holds its view, so a strong value would keep every field it ever drew on
    // alive. The view itself keeps its GhostText (its overlay and listeners), so the pair lives exactly as long as
    // the field.
    private val all = WeakHashMap<EditText, WeakReference<GhostText>>()

    fun of(view: EditText): GhostText =
      all[view]?.get() ?: GhostText(view).also { all[view] = WeakReference(it) }
  }
}
