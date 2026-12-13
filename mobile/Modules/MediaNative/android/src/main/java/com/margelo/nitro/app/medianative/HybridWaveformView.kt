package com.margelo.nitro.app.medianative

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.view.View
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import kotlin.math.max
import kotlin.math.min

/**
 * A recording's full waveform (Sam, Dec 12: never bars), the laptop's look: one filled shape mirrored about the
 * middle. It is redrawn only when a property changes; drawing walks the view's pixel columns once, so a 30-minute
 * reading costs the same as a 3-second take.
 */
class HybridWaveformView private constructor(
  private val wave: WaveCanvas,
  override val nativeState: ViewState,
) : HybridWaveformViewSpec(), NativeView, ViewOperations by nativeState {
  init {
    nativeState.bind(this)
  }

  override var peaks: DoubleArray = DoubleArray(0)
    set(value) { field = value; wave.peaks = FloatArray(value.size) { value[it].toFloat() }; wave.invalidate() }
  override var extent: Double = 1.0
    set(value) { field = value; wave.extent = value.toFloat(); wave.invalidate() }
  override var color: String = "#169A5C"
    set(value) { field = value; wave.color = parse(value, wave.color); wave.invalidate() }
  override var progress: Double = -1.0
    set(value) { field = value; wave.progress = value.toFloat(); wave.invalidate() }
  override var dimFrom: Double = 0.0
    set(value) { field = value; wave.dimFrom = value.toFloat(); wave.invalidate() }
  override var dimTo: Double = 1.0
    set(value) { field = value; wave.dimTo = value.toFloat(); wave.invalidate() }
  override var head: Double = -1.0
    set(value) { field = value; wave.head = value.toFloat(); wave.invalidate() }
  override var headColor: String = "#E53935"
    set(value) { field = value; wave.headColor = parse(value, wave.headColor); wave.invalidate() }

  private fun parse(s: String, old: Int): Int = runCatching { Color.parseColor(s) }.getOrDefault(old)

  companion object : HybridWaveformViewSpec.Companion {
    override fun constructor(): HybridWaveformView {
      val c = WaveCanvas(AndroidHost.context)
      return HybridWaveformView(c, ViewState(c))
    }
  }
}

internal class WaveCanvas(context: Context) : View(context) {
  var peaks = FloatArray(0)
  var extent = 1f
  var color = Color.parseColor("#169A5C")
  var progress = -1f
  var dimFrom = 0f
  var dimTo = 1f
  var head = -1f
  var headColor = Color.parseColor("#E53935")

  private val d = resources.displayMetrics.density
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val path = Path()
  private var top = FloatArray(0)

  override fun onDraw(canvas: Canvas) {
    val w = width.toFloat()
    val h = height.toFloat()
    if (w <= 0 || h <= 0) return
    val mid = h / 2
    val half = h / 2 * 0.94f
    val cols = max(1, (w * extent.coerceIn(0f, 1f)).toInt())
    if (top.size < cols + 1) top = FloatArray(cols + 1)
    val p = peaks
    // each pixel column takes the loudest level it covers (or the nearest one when there are fewer levels than pixels)
    for (x in 0..cols) {
      var m = 0f
      if (p.isNotEmpty()) {
        val i0 = (x.toFloat() / cols * p.size).toInt().coerceIn(0, p.size - 1)
        val i1 = ((x + 1).toFloat() / cols * p.size).toInt().coerceIn(i0 + 1, p.size)
        for (i in i0 until i1) if (p[i] > m) m = p[i]
      }
      // never thinner than a hairline, so silence still reads as a line through the middle
      top[x] = max(0.6f * d, min(1f, m) * half)
    }
    path.reset()
    path.moveTo(0f, mid - top[0])
    for (x in 1..cols) path.lineTo(x.toFloat(), mid - top[x])
    for (x in cols downTo 0) path.lineTo(x.toFloat(), mid + top[x])
    path.close()
    val faded = (color and 0x00FFFFFF) or (((Color.alpha(color) * 0.32f).toInt()) shl 24)
    // played / not yet played, and the parts a trim leaves out, are the same shape in a fainter colour
    val a = if (progress >= 0) progress.coerceIn(0f, 1f) * w else w
    val lo = dimFrom.coerceIn(0f, 1f) * w
    val hi = dimTo.coerceIn(0f, 1f) * w
    fun band(x0: Float, x1: Float, c: Int) {
      if (x1 <= x0) return
      canvas.save()
      canvas.clipRect(x0, 0f, x1, h)
      fill.color = c
      canvas.drawPath(path, fill)
      canvas.restore()
    }
    band(0f, min(lo, w), faded)
    band(lo, min(a, hi), color)
    band(max(lo, a), hi, faded)
    band(hi, w, faded)
    if (head >= 0) {
      fill.color = headColor
      val hx = head.coerceIn(0f, 1f) * w
      canvas.drawRect(hx - 1f * d, 0f, hx + 1f * d, h, fill)
    }
  }
}
