package com.margelo.nitro.app.medianative

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.os.SystemClock
import android.view.Choreographer
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.widget.OverScroller
import org.json.JSONObject
import java.io.File
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The phone timeline, drawn on one Canvas. Weak phones: nothing is allocated while drawing, only what is on screen
 * is drawn (bars are computed per visible pixel column from the clip's peaks, which arrive in chunks of
 * `perSec` levels a second), and playback moves the picture on the Choreographer, not through JavaScript.
 *
 * Layout from the top: the time ruler, then each row as a thin strip with its floating name (q212) and the row's
 * body. The playhead is a still line in the middle (q211); the clock time sits under it.
 */
internal class TimelineCanvas(context: Context) : View(context) {
  interface Events {
    fun touch()
    fun scrub(t: Double, done: Boolean)
    fun tap(kind: String, id: String)
    fun edit(id: String, kind: String, value: Double, done: Boolean)
    fun zoom(pps: Double)
  }

  var events: Events? = null

  private class Row(val id: String, val kind: String, val name: String, val weight: Float, val fixed: Float) {
    var top = 0f
    var body = 0f
    var bottom = 0f
    val nameRect = RectF()
  }

  private class Clip(
    val id: String,
    val row: String,
    var at: Double,
    var len: Double,
    var from: Double,
    val fileDur: Double,
    val peaks: FloatArray,
    val perSec: Double,
    val label: String,
    val style: String,
    val long: Boolean,
    val lineId: String,
  )

  private class LineBox(val id: String, val at: Double, val len: Double, val label: String, val text: String)

  private val d = resources.displayMetrics.density
  private var rows = emptyList<Row>()
  private var clips = emptyList<Clip>()
  private var lines = emptyList<LineBox>()
  private var dur = 1.0
  private var snap = true
  private var thumbs: Bitmap? = null
  private var thumbsPath = ""
  private var thumbEvery = 2.0
  private var thumbCount = 0

  // colours
  private var cPlum = Color.parseColor("#984780")
  private var cPaper = Color.WHITE
  private var cInk = Color.parseColor("#16203A")
  private var cQuiet = Color.parseColor("#5B6B86")
  private var cSlate = Color.parseColor("#3D4B63")
  private var cBlue = Color.parseColor("#0E6EAC")
  private var cBlueWash = Color.parseColor("#E3F0FB")
  private var cLine = Color.parseColor("#D9E1EC")
  private var cAmber = Color.parseColor("#B7791F")
  private var cViolet = Color.parseColor("#7656C9")
  private var cMist = Color.parseColor("#EEF2F8")

  // the clock
  private var t = 0.0
  private var playing = false
  private var rate = 1.0
  private var syncedAt = 0L
  private var syncedT = 0.0
  private var pps = 90.0 // points per second

  // picking and editing
  private var selected = ""
  private var drag = 0 // 0 none, 1 scroll, 2 start grip, 3 end grip, 4 move, 5 pending hold
  private var downX = 0f
  private var downY = 0f
  private var lastX = 0f
  private var downT = 0.0
  private var editDelta = 0.0
  private var editBase = doubleArrayOf(0.0, 0.0, 0.0) // at, len, from at the start of the drag
  private var editValue = 0.0
  private var lastTick = Double.NaN
  private var lastReport = 0L
  private var pinching = false
  private val slop = ViewConfiguration.get(context).scaledTouchSlop
  private var velocity: VelocityTracker? = null
  private val scroller = OverScroller(context)
  private var flinging = false

  // drawing tools, made once
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
  private val dashed = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    pathEffect = DashPathEffect(floatArrayOf(6 * d, 5 * d), 0f)
  }
  private val text = Paint(Paint.ANTI_ALIAS_FLAG)
  // the app's own fonts (Schibsted Grotesk, Literata), loaded from the names the model sends; the system's until then
  private var serif: Typeface = Typeface.create(Typeface.SERIF, Typeface.NORMAL)
  private var bold: Typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
  private var plain: Typeface = Typeface.DEFAULT
  private var fontNames = ""
  private var muted = emptySet<String>()
  // a recording being made on the timeline: it grows from liveAt to the playhead
  private var liveRow = ""
  private var liveAt = 0.0
  private var livePeaks = FloatArray(0)
  private var livePerSec = 10.0
  private var cRed = Color.parseColor("#C8443A")
  private val r = RectF()
  private val r2 = RectF()
  private val src = Rect()
  private val dst = RectF()
  private val path = Path()

  private val rulerH = 26 * d
  private val stripH = 18 * d
  private val gripW = 22 * d

  // ---------------------------------------------------------------- model

  fun setModel(json: String) {
    val m = runCatching { JSONObject(json) }.getOrNull() ?: return
    dur = max(1.0, m.optDouble("dur", 1.0))
    snap = m.optBoolean("snap", true)
    m.optJSONObject("colors")?.let { c ->
      fun col(k: String, old: Int) = runCatching { Color.parseColor(c.getString(k)) }.getOrDefault(old)
      cPlum = col("plum", cPlum); cPaper = col("paper", cPaper); cInk = col("ink", cInk); cQuiet = col("quiet", cQuiet)
      cSlate = col("slate", cSlate); cBlue = col("blue", cBlue); cBlueWash = col("blueWash", cBlueWash); cLine = col("line", cLine)
      cAmber = col("amber", cAmber); cViolet = col("violet", cViolet); cMist = col("mist", cMist); cRed = col("red", cRed)
    }
    m.optJSONObject("fonts")?.let { f ->
      val names = "${f.optString("plain")}|${f.optString("bold")}|${f.optString("serif")}"
      if (names != fontNames) {
        fontNames = names
        plain = loadFont(f.optString("plain"), Typeface.DEFAULT)
        bold = loadFont(f.optString("bold"), Typeface.create(Typeface.DEFAULT, Typeface.BOLD))
        serif = loadFont(f.optString("serif"), Typeface.create(Typeface.SERIF, Typeface.NORMAL))
      }
    }
    val mu = m.optJSONArray("muted")
    muted = (0 until (mu?.length() ?: 0)).map { mu!!.optString(it) }.toSet()
    val lv = m.optJSONObject("live")
    if (lv == null) liveRow = "" else {
      liveRow = lv.optString("row", "dub")
      liveAt = lv.optDouble("at", 0.0)
      livePerSec = lv.optDouble("perSec", 10.0)
      val lp = lv.optJSONArray("peaks")
      livePeaks = FloatArray(lp?.length() ?: 0) { k -> lp!!.optDouble(k, 0.0).toFloat() }
    }
    val rs = m.optJSONArray("rows")
    rows = (0 until (rs?.length() ?: 0)).map { i ->
      val o = rs!!.getJSONObject(i)
      Row(o.getString("id"), o.getString("kind"), o.optString("name"), o.optDouble("grow", 0.0).toFloat(), o.optDouble("h", 50.0).toFloat() * d)
    }
    val cs = m.optJSONArray("clips")
    clips = (0 until (cs?.length() ?: 0)).map { i ->
      val o = cs!!.getJSONObject(i)
      val p = o.optJSONArray("peaks")
      val peaks = FloatArray(p?.length() ?: 0) { k -> p!!.optDouble(k, 0.0).toFloat() }
      Clip(
        o.getString("id"), o.getString("row"), o.getDouble("at"), o.getDouble("len"), o.optDouble("from", 0.0),
        o.optDouble("fileDur", o.getDouble("len")), peaks, o.optDouble("perSec", 10.0), o.optString("label"),
        o.optString("style", "recorded"), o.optBoolean("long", false), o.optString("lineId"),
      )
    }
    val ls = m.optJSONArray("lines")
    lines = (0 until (ls?.length() ?: 0)).map { i ->
      val o = ls!!.getJSONObject(i)
      LineBox(o.getString("id"), o.getDouble("at"), o.getDouble("len"), o.optString("label"), o.optString("text"))
    }
    val film = m.optJSONObject("film")
    val tp = film?.optString("thumbs") ?: ""
    thumbEvery = film?.optDouble("every", 2.0) ?: 2.0
    thumbCount = film?.optInt("count", 0) ?: 0
    if (tp != thumbsPath) {
      thumbsPath = tp
      thumbs?.recycle()
      thumbs = if (tp.isEmpty()) null else runCatching { BitmapFactory.decodeFile(tp) }.getOrNull()
    }
    if (drag == 0) layoutRows()
    invalidate()
  }

  /**
   * A bundled font by its NitroUI name: the dev server registers fonts as files in cache/fonts, a release build
   * packs them as font resources. Anything missing falls back to the system's face, so drawing never fails.
   */
  private fun loadFont(name: String, fallback: Typeface): Typeface {
    if (name.isEmpty()) return fallback
    return runCatching {
      val f = File(File(context.cacheDir, "fonts"), name)
      if (f.exists()) Typeface.createFromFile(f)
      else {
        val id = resources.getIdentifier(name, "font", context.packageName)
        if (id != 0) resources.getFont(id) else fallback
      }
    }.getOrDefault(fallback)
  }

  fun select(id: String) {
    selected = id
    invalidate()
  }

  fun setZoom(value: Double) {
    pps = value.coerceIn(minPps(), MAX_PPS)
    invalidate()
  }

  fun sync(sec: Double, playing: Boolean, rate: Double) {
    // a finger on the tracks wins over the clock
    if (drag == 1 || flinging) return
    t = sec.coerceIn(0.0, dur)
    syncedT = t
    syncedAt = SystemClock.uptimeMillis()
    this.rate = rate
    val was = this.playing
    this.playing = playing
    if (playing && !was) Choreographer.getInstance().postFrameCallback(frame)
    invalidate()
  }

  private val frame = object : Choreographer.FrameCallback {
    override fun doFrame(frameTimeNanos: Long) {
      if (!playing) return
      t = (syncedT + (SystemClock.uptimeMillis() - syncedAt) / 1000.0 * rate).coerceAtMost(dur)
      invalidate()
      Choreographer.getInstance().postFrameCallback(this)
    }
  }

  private fun minPps(): Double = if (width == 0) 3.0 else max(3.0, (width / d - 48) / dur)

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    layoutRows()
  }

  /** Fixed rows keep their height; rows that grow share what is left (the tracks fill the phone). */
  private fun layoutRows() {
    val strips = rows.size * (stripH + 2 * d)
    val fixedSum = rows.sumOf { it.fixed.toDouble() }.toFloat()
    val grow = rows.sumOf { it.weight.toDouble() }.toFloat()
    val room = height - rulerH - strips - 6 * d
    // a short phone (or four tracks): every track gives up the same share of its height, down to 55 %, so the
    // last track is never drawn under the bottom bar
    val squeeze = if (height > 0 && room < fixedSum) max(0.55f, room / fixedSum) else 1f
    val spare = max(0f, room - fixedSum * squeeze)
    var y = rulerH
    for (row in rows) {
      row.top = y
      row.body = y + stripH
      val h = row.fixed * squeeze + if (grow > 0) spare * row.weight / grow else 0f
      row.bottom = row.body + h
      y = row.bottom + 2 * d
    }
    // the system's back swipe would steal a grip dragged at the screen's edge: keep the recordings row's edges
    // for the timeline (Android allows 200 dp a side)
    val dub = rows.firstOrNull { it.kind == "audio" }
    if (dub != null && width > 0 && android.os.Build.VERSION.SDK_INT >= 29) {
      val top = dub.body.toInt()
      val bottom = min(dub.bottom, dub.body + 200 * d).toInt()
      val edge = (48 * d).toInt()
      systemGestureExclusionRects = listOf(Rect(0, top, edge, bottom), Rect(width - edge, top, width, bottom))
    }
  }

  // ---------------------------------------------------------------- drawing

  private fun xOf(sec: Double): Float = (width / 2f + ((sec - t) * pps * d)).toFloat()
  private fun secOf(x: Float): Double = t + (x - width / 2f) / (pps * d)

  private fun clipView(c: Clip): DoubleArray {
    if (c.id == selected && (drag in 2..4)) {
      val at = editBase[0]
      val len = editBase[1]
      val from = editBase[2]
      return when (drag) {
        2 -> doubleArrayOf(at + (editValue - from), len - (editValue - from), editValue)
        3 -> doubleArrayOf(at, editValue - from, from)
        else -> doubleArrayOf(editValue, len, from)
      }
    }
    return doubleArrayOf(c.at, c.len, c.from)
  }

  override fun onDraw(canvas: Canvas) {
    canvas.clipRect(0, 0, width, height)
    val w = width.toFloat()
    val left = secOf(0f)
    val right = secOf(w)
    drawRuler(canvas, left, right)
    for (row in rows) {
      drawName(canvas, row)
      when (row.kind) {
        "lines" -> drawLines(canvas, row, left, right)
        "film" -> drawFilm(canvas, row)
        else -> drawClips(canvas, row, left, right)
      }
    }
    // the still playhead
    val x = w / 2f
    fill.color = if (liveRow.isNotEmpty()) cRed else cInk
    val bottom = rows.lastOrNull()?.bottom ?: height.toFloat()
    canvas.drawRect(x - 1.25f * d, rulerH - 6 * d, x + 1.25f * d, bottom + 4 * d, fill)
    canvas.drawCircle(x, rulerH - 6 * d, 6 * d, fill)
    if (drag in 2..4) drawMagnifier(canvas)
  }

  private fun drawRuler(canvas: Canvas, left: Double, right: Double) {
    val steps = doubleArrayOf(0.5, 1.0, 2.0, 5.0, 10.0, 15.0, 30.0, 60.0, 120.0, 300.0)
    val step = steps.firstOrNull { it * pps >= 150 } ?: 600.0
    text.typeface = plain
    text.textSize = 13 * d
    text.color = cQuiet
    text.textAlign = Paint.Align.CENTER
    fill.color = cLine
    var s = floor(max(0.0, left) / step) * step
    while (s <= min(dur, right + step)) {
      val x = xOf(s)
      canvas.drawText(clock(s, step < 1), x, 17 * d, text)
      canvas.drawRect(x - 0.5f * d, 20 * d, x + 0.5f * d, 24 * d, fill)
      s += step
    }
    text.textAlign = Paint.Align.LEFT
  }

  private fun clock(s: Double, tenths: Boolean): String {
    val m = (s / 60).toInt()
    val sec = s - m * 60
    return if (tenths) "$m:${String.format(java.util.Locale.ROOT, "%04.1f", sec)}" else "$m:${String.format(java.util.Locale.ROOT, "%02d", sec.roundToInt())}"
  }

  private fun drawName(canvas: Canvas, row: Row) {
    text.typeface = bold
    text.textSize = 14 * d
    text.color = cQuiet
    var x = 14 * d
    val base = row.body - 4 * d
    if (row.kind == "audio") {
      // a small speaker
      stroke.color = cQuiet
      stroke.strokeWidth = 1.5f * d
      path.reset()
      path.moveTo(x, base - 7 * d); path.lineTo(x + 3 * d, base - 7 * d); path.lineTo(x + 7 * d, base - 10 * d)
      path.lineTo(x + 7 * d, base + 1 * d); path.lineTo(x + 3 * d, base - 2 * d); path.lineTo(x, base - 2 * d); path.close()
      canvas.drawPath(path, stroke)
      r.set(x + 6 * d, base - 9 * d, x + 12 * d, base)
      if (row.id in muted) {
        // muted: a cross instead of the sound waves
        canvas.drawLine(x + 9 * d, base - 7 * d, x + 14 * d, base - 2 * d, stroke)
        canvas.drawLine(x + 14 * d, base - 7 * d, x + 9 * d, base - 2 * d, stroke)
      } else canvas.drawArc(r, -60f, 120f, false, stroke)
      x += 20 * d
    } else if (row.kind == "film") {
      stroke.color = cQuiet
      stroke.strokeWidth = 1.5f * d
      r.set(x, base - 11 * d, x + 13 * d, base + 1 * d)
      canvas.drawRoundRect(r, 2 * d, 2 * d, stroke)
      canvas.drawLine(x + 3.5f * d, base - 11 * d, x + 3.5f * d, base + 1 * d, stroke)
      canvas.drawLine(x + 9.5f * d, base - 11 * d, x + 9.5f * d, base + 1 * d, stroke)
      x += 20 * d
    }
    canvas.drawText(row.name, x, base, text)
    row.nameRect.set(0f, row.top, x + text.measureText(row.name) + 14 * d, row.body)
  }

  private fun drawLines(canvas: Canvas, row: Row, left: Double, right: Double) {
    val cur = lines.firstOrNull { t >= it.at && t < it.at + it.len }
    for (l in lines) {
      if (l.at + l.len < left || l.at > right) continue
      val x0 = xOf(l.at) + 1 * d
      val x1 = xOf(l.at + l.len) - 1 * d
      r.set(x0, row.body + 2 * d, x1, row.bottom - 2 * d)
      val on = l === cur
      fill.color = if (on) cBlueWash else cPaper
      canvas.drawRoundRect(r, 12 * d, 12 * d, fill)
      stroke.color = if (on) cBlue else cLine
      stroke.strokeWidth = (if (on) 2f else 1f) * d
      canvas.drawRoundRect(r, 12 * d, 12 * d, stroke)
      // the words start at the left of the screen when the line began off screen
      val tx = max(x0, 0f) + 12 * d
      val room = x1 - tx - 10 * d
      if (room < 12 * d) continue
      // the words fit the row: 18 pt at most, smaller in a short row
      val size = min(18 * d, (r.bottom - r.top) * 0.56f)
      val y = (r.top + r.bottom) / 2 + size * 0.34f
      text.typeface = bold
      text.textSize = size * 0.95f
      text.color = cBlue
      var used = 0f
      if (l.label.isNotEmpty()) {
        canvas.drawText(l.label, tx, y, text)
        used = text.measureText(l.label) + 6 * d
      }
      text.typeface = serif
      text.textSize = size
      text.color = cInk
      drawFitted(canvas, l.text, tx + used, y, room - used)
    }
  }

  private fun drawFitted(canvas: Canvas, s: String, x: Float, y: Float, room: Float) {
    if (room <= 0) return
    val n = text.breakText(s, true, room, null)
    if (n >= s.length) canvas.drawText(s, x, y, text)
    else {
      val e = text.breakText(s, true, room - text.measureText("…"), null).coerceAtLeast(0)
      canvas.drawText(s.substring(0, e).trimEnd() + "…", x, y, text)
    }
  }

  private fun drawFilm(canvas: Canvas, row: Row) {
    val bmp = thumbs
    val h = row.bottom - row.body
    val tileW = h * 16f / 9f
    // tiles sit on the clock, each showing the picture at its own left edge
    val tileSec = tileW / (pps * d)
    var s = floor(max(0.0, secOf(0f)) / tileSec) * tileSec
    while (s < dur && xOf(s) < width) {
      val x = xOf(s)
      dst.set(x, row.body, x + tileW - 1 * d, row.bottom)
      if (bmp != null && thumbCount > 0) {
        val i = min(thumbCount - 1, (s / thumbEvery).toInt())
        val tw = bmp.width / thumbCount
        src.set(i * tw, 0, (i + 1) * tw, bmp.height)
        canvas.drawBitmap(bmp, src, dst, null)
      } else {
        fill.color = cSlate
        canvas.drawRect(dst, fill)
      }
      s += tileSec
    }
  }

  private fun drawClips(canvas: Canvas, row: Row, left: Double, right: Double) {
    for (c in clips) {
      if (c.row != row.id) continue
      val v = clipView(c)
      val at = v[0]
      val len = v[1]
      if (at + len < left || at > right) continue
      val x0 = xOf(at)
      val x1 = xOf(at + len)
      r.set(x0 + 1 * d, row.body + 2 * d, x1 - 1 * d, row.bottom - 2 * d)
      val rad = 14 * d
      var bar = cPlum
      when (c.style) {
        "approved" -> { fill.color = cPlum; canvas.drawRoundRect(r, rad, rad, fill); bar = Color.WHITE }
        "ai" -> { fill.color = cViolet; canvas.drawRoundRect(r, rad, rad, fill); bar = Color.WHITE }
        "source" -> {
          fill.color = cPaper; canvas.drawRoundRect(r, rad, rad, fill)
          stroke.color = cLine; stroke.strokeWidth = 1 * d; canvas.drawRoundRect(r, rad, rad, stroke); bar = cSlate
        }
        "free" -> {
          fill.color = cPaper; canvas.drawRoundRect(r, rad, rad, fill)
          dashed.color = cPlum; dashed.strokeWidth = 2 * d; canvas.drawRoundRect(r, rad, rad, dashed)
        }
        "empty" -> {
          dashed.color = cQuiet; dashed.strokeWidth = 1.5f * d; canvas.drawRoundRect(r, rad, rad, dashed)
          text.typeface = bold; text.textSize = 15 * d; text.color = cQuiet
          drawFitted(canvas, c.label, max(r.left, 0f) + 14 * d, (r.top + r.bottom) / 2 + 5 * d, r.right - max(r.left, 0f) - 20 * d)
          continue
        }
        else -> {
          fill.color = cPaper; canvas.drawRoundRect(r, rad, rad, fill)
          stroke.color = cPlum; stroke.strokeWidth = 2 * d; canvas.drawRoundRect(r, rad, rad, stroke)
        }
      }
      if (c.long) {
        stroke.color = cAmber; stroke.strokeWidth = 3 * d
        canvas.drawRoundRect(r, rad, rad, stroke)
      }
      val top = if (c.label.isNotEmpty() || c.long) r.top + 22 * d else r.top + 8 * d
      drawBars(canvas, c, v, top, r.bottom - 8 * d, bar)
      // its label at its left (or at the screen's left when it began off screen)
      val words = if (c.long) (if (c.label.isEmpty()) "runs long" else "${c.label} · runs long") else c.label
      if (words.isNotEmpty()) {
        text.typeface = bold; text.textSize = 14 * d
        text.color = if (c.style == "approved" || c.style == "ai") Color.WHITE else cPlum
        drawFitted(canvas, words, max(r.left, 0f) + 12 * d, r.top + 18 * d, r.right - max(r.left, 0f) - 18 * d)
      }
      if (c.id == selected) drawPicked(canvas)
    }
    if (liveRow == row.id) drawLive(canvas, row)
  }

  /** The recording being made: a plum wash from where it started to the playhead, its levels, and its length. */
  private fun drawLive(canvas: Canvas, row: Row) {
    val len = max(0.05, t - liveAt)
    val x0 = xOf(liveAt)
    val x1 = xOf(liveAt + len)
    r.set(x0 + 1 * d, row.body + 2 * d, max(x0 + 8 * d, x1), row.bottom - 2 * d)
    val rad = 14 * d
    fill.color = cPaper
    canvas.drawRoundRect(r, rad, rad, fill)
    fill.color = (cPlum and 0x00FFFFFF) or 0x29000000
    canvas.drawRoundRect(r, rad, rad, fill)
    stroke.color = cPlum; stroke.strokeWidth = 2 * d
    canvas.drawRoundRect(r, rad, rad, stroke)
    val p = livePeaks
    val top = r.top + 24 * d
    val bottom = r.bottom - 8 * d
    val mid = (top + bottom) / 2
    val half = (bottom - top) / 2
    fill.color = cPlum
    val pitch = 5 * d
    var x = max(r.left + 8 * d, 0f)
    while (x < min(r.right - 6 * d, width.toFloat())) {
      val s = secOf(x) - liveAt
      val i = (s * livePerSec).toInt()
      val m = if (i in p.indices) min(1f, p[i] * 1.4f) else 0f
      if (m < 0.06f) canvas.drawCircle(x + 1.3f * d, mid, 1.3f * d, fill)
      else {
        val h = max(3 * d, m * half)
        r2.set(x, mid - h, x + 2.6f * d, mid + h)
        canvas.drawRoundRect(r2, 1.3f * d, 1.3f * d, fill)
      }
      x += pitch
    }
    fill.color = cRed
    val lx = max(r.left, 0f) + 14 * d
    canvas.drawCircle(lx, r.top + 14 * d, 4 * d, fill)
    text.typeface = bold; text.textSize = 14 * d; text.color = cPlum
    canvas.drawText(String.format(java.util.Locale.ROOT, "%.1f s", len), lx + 9 * d, r.top + 19 * d, text)
  }

  private fun drawBars(canvas: Canvas, c: Clip, v: DoubleArray, top: Float, bottom: Float, color: Int) {
    val p = c.peaks
    if (p.isEmpty() || bottom <= top) return
    val at = v[0]
    val len = v[1]
    val from = v[2]
    val pitch = 5 * d
    val bw = 2.6f * d
    val mid = (top + bottom) / 2
    val half = (bottom - top) / 2
    fill.color = color
    val x0 = max(xOf(at) + 8 * d, 0f)
    val x1 = min(xOf(at + len) - 8 * d, width.toFloat())
    // columns sit on the clock, so bars don't shimmer while the tracks slide
    val first = floor((x0 - xOf(0.0)) / pitch).toInt()
    var k = first
    while (true) {
      val x = xOf(0.0) + k * pitch
      if (x > x1) break
      k++
      if (x < x0) continue
      val s0 = secOf(x) - at + from
      val s1 = secOf(x + pitch) - at + from
      val i0 = max(0, (s0 * c.perSec).toInt())
      val i1 = min(p.size, max(i0 + 1, (s1 * c.perSec).toInt()))
      var m = 0f
      for (i in i0 until i1) if (p[i] > m) m = p[i]
      if (m < 0.06f) canvas.drawCircle(x + bw / 2, mid, 1.3f * d, fill)
      else {
        val h = max(3 * d, m * half)
        r2.set(x, mid - h, x + bw, mid + h)
        canvas.drawRoundRect(r2, bw / 2, bw / 2, fill)
      }
    }
  }

  /** The picked clip: a blue frame and a big grip on each edge (q213). */
  private fun drawPicked(canvas: Canvas) {
    stroke.color = cBlue
    stroke.strokeWidth = 3 * d
    canvas.drawRoundRect(r, 14 * d, 14 * d, stroke)
    fill.color = cBlue
    r2.set(r.left - gripW + 4 * d, r.top, r.left + 4 * d, r.bottom)
    canvas.drawRoundRect(r2, 8 * d, 8 * d, fill)
    r2.set(r.right - 4 * d, r.top, r.right + gripW - 4 * d, r.bottom)
    canvas.drawRoundRect(r2, 8 * d, 8 * d, fill)
    fill.color = Color.WHITE
    for (gx in floatArrayOf(r.left - gripW / 2 + 4 * d, r.right + gripW / 2 - 4 * d)) {
      val cy = (r.top + r.bottom) / 2
      canvas.drawRect(gx - 3 * d, cy - 12 * d, gx - 1.5f * d, cy + 12 * d, fill)
      canvas.drawRect(gx + 1.5f * d, cy - 12 * d, gx + 3 * d, cy + 12 * d, fill)
    }
  }

  /** While a grip moves: the waveform around the edge, much larger, with where it lands on the file's clock. */
  private fun drawMagnifier(canvas: Canvas) {
    val c = clips.firstOrNull { it.id == selected } ?: return
    val v = clipView(c)
    val edgeClock = when (drag) { 2 -> v[0]; 3 -> v[0] + v[1]; else -> v[0] }
    val edgeFile = when (drag) { 2 -> v[2]; 3 -> v[2] + v[1]; else -> v[2] }
    val bw = 300 * d
    val bh = 196 * d
    val cx = lastX.coerceIn(bw / 2 + 8 * d, width - bw / 2 - 8 * d)
    val row = rows.firstOrNull { it.id == c.row }
    val top = max(4 * d, (row?.body ?: downY) - bh + 34 * d - 60 * d).coerceAtMost(height - bh - 4 * d)
    r.set(cx - bw / 2, top, cx + bw / 2, top + bh)
    fill.color = 0x33000000
    r2.set(r.left, r.top + 3 * d, r.right, r.bottom + 3 * d)
    canvas.drawRoundRect(r2, 22 * d, 22 * d, fill)
    fill.color = cPaper
    canvas.drawRoundRect(r, 22 * d, 22 * d, fill)
    // 1.2 s of the file around the edge
    val span = 1.2
    val wl = r.left + 18 * d
    val wr = r.right - 18 * d
    val mid = r.top + 52 * d
    val half = 38 * d
    val p = c.peaks
    val pitch = 5 * d
    var x = wl
    while (x < wr) {
      val s = edgeFile + ((x - (wl + wr) / 2) / (wr - wl)) * span
      val i0 = max(0, (s * c.perSec).toInt())
      val i1 = min(p.size, i0 + max(1, (c.perSec * span * pitch / (wr - wl)).toInt()))
      var m = 0f
      for (i in i0 until i1) if (p[i] > m) m = p[i]
      val kept = if (drag == 3) s <= edgeFile else if (drag == 2) s >= edgeFile else true
      fill.color = if (kept) cPlum else cQuiet
      if (s < 0 || s > c.fileDur || m < 0.06f || !kept) canvas.drawCircle(x + 1.3f * d, mid, 1.3f * d, fill)
      else {
        val h = max(3 * d, m * half)
        r2.set(x, mid - h, x + 2.6f * d, mid + h)
        canvas.drawRoundRect(r2, 1.3f * d, 1.3f * d, fill)
      }
      x += pitch
    }
    fill.color = cInk
    val ex = (wl + wr) / 2
    canvas.drawRect(ex - 1.25f * d, mid - half - 6 * d, ex + 1.25f * d, mid + half + 6 * d, fill)
    text.textAlign = Paint.Align.CENTER
    text.typeface = bold
    text.textSize = 20 * d
    text.color = cInk
    val word = when (drag) { 2 -> "Starts at"; 3 -> "Ends at"; else -> "Starts at" }
    canvas.drawText("$word ${clock(edgeClock, true)}", (r.left + r.right) / 2, r.top + 128 * d, text)
    text.typeface = plain
    text.textSize = 15 * d
    text.color = cQuiet
    val fine = fineFactor(lastY) < 1.0
    canvas.drawText(if (fine) "Finer steps: ${stepFor(fineFactor(lastY))} s" else "Slide up for finer steps", (r.left + r.right) / 2, r.top + 156 * d, text)
    text.textAlign = Paint.Align.LEFT
  }

  // ---------------------------------------------------------------- touch

  private var lastY = 0f

  private val scale = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
    override fun onScaleBegin(detector: ScaleGestureDetector): Boolean {
      if (drag in 2..4) return false
      pinching = true
      drag = 0
      return true
    }

    override fun onScale(detector: ScaleGestureDetector): Boolean {
      pps = (pps * detector.scaleFactor).coerceIn(minPps(), MAX_PPS)
      invalidate()
      return true
    }

    override fun onScaleEnd(detector: ScaleGestureDetector) {
      events?.zoom(pps)
    }
  })

  private val hold = Runnable {
    if (drag == 5) {
      val c = clips.firstOrNull { it.id == selected } ?: return@Runnable
      drag = 4
      editBase = doubleArrayOf(c.at, c.len, c.from)
      editValue = c.at
      editDelta = 0.0
      performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
      invalidate()
    }
  }

  override fun onTouchEvent(e: MotionEvent): Boolean {
    scale.onTouchEvent(e)
    when (e.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        parent?.requestDisallowInterceptTouchEvent(true)
        if (flinging) {
          scroller.forceFinished(true)
          flinging = false
          events?.scrub(t, true)
        }
        playing = false
        events?.touch()
        downX = e.x; downY = e.y; lastX = e.x; lastY = e.y
        downT = t
        pinching = false
        velocity?.recycle()
        velocity = VelocityTracker.obtain().also { it.addMovement(e) }
        drag = 0
        val c = clips.firstOrNull { it.id == selected }
        if (c != null) {
          val row = rows.firstOrNull { it.id == c.row }
          if (row != null && e.y >= row.body - 10 * d && e.y <= row.bottom + 10 * d) {
            val x0 = xOf(c.at)
            val x1 = xOf(c.at + c.len)
            val start = abs(e.x - (x0 - gripW / 2)) < gripW
            val end = abs(e.x - (x1 + gripW / 2)) < gripW
            if (start || end) {
              // the nearer grip wins when a short clip puts both under the finger
              drag = if (start && end) (if (abs(e.x - x0) < abs(e.x - x1)) 2 else 3) else if (start) 2 else 3
              editBase = doubleArrayOf(c.at, c.len, c.from)
              editValue = if (drag == 2) c.from else c.from + c.len
              editDelta = 0.0
              lastTick = editValue
              performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
              invalidate()
            } else if (e.x > x0 && e.x < x1) {
              drag = 5
              postDelayed(hold, 420)
            }
          }
        }
        return true
      }
      MotionEvent.ACTION_POINTER_DOWN -> {
        removeCallbacks(hold)
        if (drag == 5 || drag == 1) drag = 0
      }
      MotionEvent.ACTION_MOVE -> {
        velocity?.addMovement(e)
        if (pinching || e.pointerCount > 1) return true
        val dx = e.x - lastX
        if (drag in 2..4) {
          editDelta += dx / (pps * d) * fineFactor(e.y)
          applyEdit()
        } else if (drag == 0 || drag == 5) {
          if (abs(e.x - downX) > slop || abs(e.y - downY) > slop) {
            removeCallbacks(hold)
            drag = 1
          }
        }
        if (drag == 1) {
          t = (downT - (e.x - downX) / (pps * d)).coerceIn(0.0, dur)
          invalidate()
          report(false)
        }
        lastX = e.x
        lastY = e.y
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        removeCallbacks(hold)
        val was = drag
        drag = 0
        if (pinching) {
          pinching = false
          return true
        }
        when (was) {
          1 -> {
            val v = velocity
            v?.computeCurrentVelocity(1000)
            val vx = v?.xVelocity ?: 0f
            if (abs(vx) > ViewConfiguration.get(context).scaledMinimumFlingVelocity * 2 && e.actionMasked == MotionEvent.ACTION_UP) {
              val px = (t * pps * d).toInt()
              scroller.fling(px, 0, -vx.toInt(), 0, 0, (dur * pps * d).toInt(), 0, 0)
              flinging = true
              postOnAnimation(flingStep)
            } else report(true)
          }
          2, 3, 4 -> {
            val c = clips.firstOrNull { it.id == selected }
            if (c != null && e.actionMasked == MotionEvent.ACTION_UP) {
              val kind = when (was) { 2 -> "start"; 3 -> "end"; else -> "move" }
              // keep the new place drawn until the screen sends the changed model
              when (was) {
                2 -> { c.at = editBase[0] + (editValue - editBase[2]); c.len = editBase[1] - (editValue - editBase[2]); c.from = editValue }
                3 -> c.len = editValue - editBase[2]
                else -> c.at = editValue
              }
              events?.edit(c.id, kind, editValue, true)
            }
            invalidate()
          }
          else -> if (e.actionMasked == MotionEvent.ACTION_UP) tap(e.x, e.y)
        }
        velocity?.recycle()
        velocity = null
      }
    }
    return true
  }

  /** Slide the finger up while dragging for finer steps: a quarter, then a tenth, of the movement. */
  private fun fineFactor(y: Float): Double {
    val up = downY - y
    return if (up > 150 * d) 0.1 else if (up > 60 * d) 0.25 else 1.0
  }

  private fun stepFor(f: Double): String = if (f <= 0.1) "0.01" else if (f <= 0.25) "0.05" else "0.1"

  private fun applyEdit() {
    val c = clips.firstOrNull { it.id == selected } ?: return
    val at = editBase[0]
    val len = editBase[1]
    val from = editBase[2]
    val f = fineFactor(lastY)
    val step = stepFor(f).toDouble()
    val minLen = 0.3
    var v = when (drag) {
      2 -> (from + editDelta).coerceIn(0.0, from + len - minLen)
      3 -> (from + len + editDelta).coerceIn(from + minLen, c.fileDur)
      else -> max(0.0, at + editDelta)
    }
    v = (v / step).roundToInt() * step
    // snapping (never while the steps are fine): line edges, the playhead, other clips' edges
    if (snap && f >= 1.0) {
      val clockEdge = when (drag) { 2 -> at + (v - from); 3 -> at + (v - from); else -> v }
      val moveEnd = if (drag == 4) v + len else Double.NaN
      var best = Double.NaN
      var bestGap = 0.1
      fun near(target: Double, edge: Double) {
        val g = abs(target - edge)
        if (g < bestGap) { bestGap = g; best = target - edge }
      }
      val edges = ArrayList<Double>(lines.size * 2 + 2)
      for (l in lines) { edges.add(l.at); edges.add(l.at + l.len) }
      edges.add(t)
      for (o in clips) if (o.id != c.id && o.row == c.row) { edges.add(o.at); edges.add(o.at + o.len) }
      for (e in edges) {
        near(e, clockEdge)
        if (!moveEnd.isNaN()) near(e, moveEnd)
      }
      if (!best.isNaN()) v += best
      v = when (drag) {
        2 -> v.coerceIn(0.0, from + len - minLen)
        3 -> v.coerceIn(from + minLen, c.fileDur)
        else -> max(0.0, v)
      }
    }
    editValue = v
    if (lastTick.isNaN() || abs(v - lastTick) >= step - 1e-6) {
      lastTick = v
      performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
    }
    val now = SystemClock.uptimeMillis()
    if (now - lastReport > 60) {
      lastReport = now
      events?.edit(c.id, when (drag) { 2 -> "start"; 3 -> "end"; else -> "move" }, v, false)
    }
    invalidate()
  }

  private fun report(done: Boolean) {
    val now = SystemClock.uptimeMillis()
    if (done || now - lastReport > 40) {
      lastReport = now
      events?.scrub(t, done)
    }
  }

  private val flingStep = object : Runnable {
    override fun run() {
      if (!flinging) return
      if (scroller.computeScrollOffset()) {
        t = (scroller.currX / (pps * d)).coerceIn(0.0, dur)
        invalidate()
        report(false)
        postOnAnimation(this)
      } else {
        flinging = false
        report(true)
      }
    }
  }

  private fun tap(x: Float, y: Float) {
    val ev = events ?: return
    for (row in rows) {
      if (row.nameRect.contains(x, y)) { ev.tap("name", row.id); return }
      if (y < row.body || y > row.bottom) continue
      val s = secOf(x)
      if (row.kind == "lines") {
        val l = lines.firstOrNull { s >= it.at && s < it.at + it.len }
        ev.tap(if (l != null) "line" else "none", l?.id ?: "")
        return
      }
      // the picked clip's grips are generous; any clip is picked by its body
      // the topmost (last drawn) clip under the finger wins
      val c = clips.lastOrNull { it.row == row.id && s >= it.at - 0.05 && s <= it.at + it.len + 0.05 }
      if (c == null) { ev.tap("none", row.id); return }
      when (c.style) {
        "empty" -> ev.tap("empty", c.lineId)
        "source" -> ev.tap("line", c.lineId)
        else -> ev.tap("clip", c.id)
      }
      return
    }
    ev.tap("none", "")
  }

  override fun onDetachedFromWindow() {
    playing = false
    flinging = false
    removeCallbacks(hold)
    super.onDetachedFromWindow()
  }

  companion object {
    const val MAX_PPS = 400.0
  }
}
