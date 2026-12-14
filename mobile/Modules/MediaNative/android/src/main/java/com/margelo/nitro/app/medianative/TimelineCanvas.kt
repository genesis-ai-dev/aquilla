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
 * is drawn (a clip's full waveform is one filled shape built per visible pixel column from its peaks, which arrive
 * as `perSec` levels a second), and playback moves the picture on the Choreographer, not through JavaScript.
 *
 * The laptop's look (Sam, Dec 12: "closer to the laptop"; the approved "in between" mock-up): one white panel with
 * the laptop's ruler, then each lane with its small name and coloured dot above it (q212); line chips are white with
 * a thin grey edge, the line's words and the speaker under them, edge to edge, the current one outlined in bright
 * blue; takes are the laptop's green clips with a "Take 1 ✓✓" strip over the full waveform; a line with no take is a
 * dashed "Record" slot. The dark playhead stays still in the middle (q211).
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
    /** 0 none, 1 some approvals, 2 approved (the laptop's ✓ / ✓✓). */
    val ticks: Int,
  )

  private class LineBox(val id: String, val at: Double, val len: Double, val label: String, val text: String, val speaker: String)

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

  private val rulerH = 24 * d
  private val stripH = 22 * d
  private val mono: Typeface = Typeface.MONOSPACE
  private val radius = 7 * d

  // the laptop's colours (_scratch-keep/phone-notes-1212/desktop/README.md §2 and the approved mock-up)
  private var kPanel = Color.WHITE
  private var kRule = Color.parseColor("#E3E6EA")
  private var kSub = Color.parseColor("#6B7280")
  private var kText = Color.parseColor("#1D2430")
  private var kChipEdge = Color.parseColor("#DFE3E8")
  private var kChipSub = Color.parseColor("#8A929C")
  private var kSelected = Color.parseColor("#1D9BE6")
  private var kTake = Color.parseColor("#23C179")
  private var kTakeBody = Color.parseColor("#C2ECD6")
  private var kTakeEdge = Color.parseColor("#61CF98")
  private var kTakeStrip = Color.parseColor("#5CC98F")
  private var kTakeWave = Color.parseColor("#169A5C")
  private var kAiBody = Color.parseColor("#E4D8FF")
  private var kAiEdge = Color.parseColor("#B79BFF")
  private var kAiStrip = Color.parseColor("#9F7AFF")
  private var kAiWave = Color.parseColor("#6E3FE0")
  private var kSrcBody = Color.parseColor("#CFE7F7")
  private var kSrcEdge = Color.parseColor("#7DB8E3")
  private var kSrcWave = Color.parseColor("#0E9BD6")
  private var kLinesDot = Color.parseColor("#8EC3EA")
  private var kFilmDot = Color.parseColor("#43464E")
  private var kEmpty = Color.parseColor("#B8BFC8")
  private var kHead = Color.parseColor("#1C2433")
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
      // the laptop's timeline colours, light or dark (screens/audio/parts.tsx DESK_LIGHT / DESK_DARK)
      kPanel = col("kPanel", kPanel)
      kRule = col("kRule", kRule)
      kSub = col("kSub", kSub)
      kText = col("kText", kText)
      kChipEdge = col("kChipEdge", kChipEdge)
      kChipSub = col("kChipSub", kChipSub)
      kSelected = col("kSelected", kSelected)
      kTake = col("kTake", kTake)
      kTakeBody = col("kTakeBody", kTakeBody)
      kTakeEdge = col("kTakeEdge", kTakeEdge)
      kTakeStrip = col("kTakeStrip", kTakeStrip)
      kTakeWave = col("kTakeWave", kTakeWave)
      kAiBody = col("kAiBody", kAiBody)
      kAiEdge = col("kAiEdge", kAiEdge)
      kAiStrip = col("kAiStrip", kAiStrip)
      kAiWave = col("kAiWave", kAiWave)
      kSrcBody = col("kSrcBody", kSrcBody)
      kSrcEdge = col("kSrcEdge", kSrcEdge)
      kSrcWave = col("kSrcWave", kSrcWave)
      kLinesDot = col("kLinesDot", kLinesDot)
      kFilmDot = col("kFilmDot", kFilmDot)
      kEmpty = col("kEmpty", kEmpty)
      kHead = col("kHead", kHead)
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
        o.optString("style", "recorded"), o.optBoolean("long", false), o.optString("lineId"), o.optInt("ticks", 0),
      )
    }
    val ls = m.optJSONArray("lines")
    lines = (0 until (ls?.length() ?: 0)).map { i ->
      val o = ls!!.getJSONObject(i)
      LineBox(o.getString("id"), o.getDouble("at"), o.getDouble("len"), o.optString("label"), o.optString("text"), o.optString("speaker"))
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

  /**
   * Each lane: its name above, then its body at the model's height (the screen sizes the panel to fit them). A short
   * phone squeezes every lane by the same share, down to 55 %, so the last one is never cut off.
   */
  private fun layoutRows() {
    val strips = rows.size * (stripH + 4 * d)
    val fixedSum = rows.sumOf { it.fixed.toDouble() }.toFloat()
    val room = height - rulerH - strips - 6 * d
    val squeeze = if (height > 0 && room < fixedSum) max(0.55f, room / fixedSum) else 1f
    var y = rulerH
    for (row in rows) {
      row.top = y
      row.body = y + stripH
      row.bottom = row.body + row.fixed * squeeze
      y = row.bottom + 4 * d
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
    // the one white panel, rounded, holding the ruler and the lanes
    r.set(0f, 0f, width.toFloat(), height.toFloat())
    path.reset()
    path.addRoundRect(r, 14 * d, 14 * d, Path.Direction.CW)
    canvas.clipPath(path)
    canvas.drawColor(kPanel)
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
    // the still playhead: the laptop's dark line with a round head at the ruler's foot
    val x = w / 2f
    fill.color = if (liveRow.isNotEmpty()) cRed else kHead
    canvas.drawRect(x - 1f * d, rulerH - 2 * d, x + 1f * d, height.toFloat(), fill)
    canvas.drawCircle(x, rulerH, 6 * d, fill)
    if (drag in 2..4) drawMagnifier(canvas)
  }

  /** The laptop's ruler: a tick down from near the top at each step, the time just right of it in small mono. */
  private fun drawRuler(canvas: Canvas, left: Double, right: Double) {
    val steps = doubleArrayOf(0.5, 1.0, 2.0, 5.0, 10.0, 15.0, 30.0, 60.0, 120.0, 300.0)
    val step = steps.firstOrNull { it * pps >= 80 } ?: 600.0
    text.typeface = mono
    text.textSize = 11 * d
    text.color = kSub
    text.textAlign = Paint.Align.LEFT
    fill.color = kRule
    canvas.drawRect(0f, rulerH - 1 * d, width.toFloat(), rulerH, fill)
    var s = floor(max(0.0, left - step) / step) * step
    while (s <= min(dur, right + step)) {
      val x = xOf(s)
      canvas.drawRect(x, 5 * d, x + 1 * d, rulerH, fill)
      canvas.drawText(clock(s, step < 1), x + 4 * d, 16 * d, text)
      s += step
    }
  }

  private fun clock(s: Double, tenths: Boolean): String {
    val m = (s / 60).toInt()
    val sec = s - m * 60
    return if (tenths) "$m:${String.format(java.util.Locale.ROOT, "%04.1f", sec)}" else "$m:${String.format(java.util.Locale.ROOT, "%02d", sec.roundToInt())}"
  }

  /** A lane's small name above it, after a dot in its colour (the laptop's track header, phone sized). */
  private fun drawName(canvas: Canvas, row: Row) {
    text.typeface = bold
    text.textSize = 12.5f * d
    text.color = if (row.id in muted) kChipSub else kSub
    val x = 12 * d
    val base = row.body - 6 * d
    fill.color = when (row.kind) { "lines" -> kLinesDot; "film" -> kFilmDot; else -> if (row.id == "src") kSrcWave else kTake }
    canvas.drawCircle(x + 3.5f * d, base - 4.5f * d, 3.5f * d, fill)
    val words = if (row.id in muted) "${row.name} · muted" else row.name
    canvas.drawText(words, x + 12 * d, base, text)
    row.nameRect.set(0f, row.top, x + 12 * d + text.measureText(words) + 14 * d, row.body)
  }

  /** Line chips, the laptop's: white with a thin grey edge, edge to edge; the words, the speaker small under them. */
  private fun drawLines(canvas: Canvas, row: Row, left: Double, right: Double) {
    val cur = lines.firstOrNull { t >= it.at && t < it.at + it.len }
    for (l in lines) {
      if (l.at + l.len < left || l.at > right) continue
      val x0 = xOf(l.at)
      val x1 = xOf(l.at + l.len)
      r.set(x0 + 0.5f * d, row.body + 1 * d, x1 - 0.5f * d, row.bottom - 1 * d)
      val on = l === cur
      fill.color = kPanel
      canvas.drawRoundRect(r, radius, radius, fill)
      stroke.color = if (on) kSelected else kChipEdge
      stroke.strokeWidth = (if (on) 2f else 1f) * d
      if (on) r.inset(1 * d, 1 * d)
      canvas.drawRoundRect(r, radius, radius, stroke)
      // the words start at the screen's left when the line began off screen
      val tx = max(r.left, 0f) + 9 * d
      val room = r.right - tx - 8 * d
      if (room < 10 * d) continue
      val h = r.bottom - r.top
      val hasSpeaker = l.speaker.isNotEmpty() && h > 34 * d
      text.typeface = plain
      text.textSize = 13 * d
      text.color = kText
      val y = if (hasSpeaker) r.top + h / 2 - 1 * d else (r.top + r.bottom) / 2 + 4.5f * d
      drawFitted(canvas, l.text, tx, y, room)
      if (hasSpeaker) {
        text.textSize = 11 * d
        text.color = kChipSub
        drawFitted(canvas, l.speaker, tx, y + 15 * d, room)
      }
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

  /**
   * Take clips, the laptop's: the track's green (violet for an AI voice, blue for the source recording) with a strip
   * across the top holding "Take 1" and its ✓ / ✓✓, and the full waveform under it. A line with no take is a dashed
   * "Record" slot.
   */
  private fun drawClips(canvas: Canvas, row: Row, left: Double, right: Double) {
    for (c in clips) {
      if (c.row != row.id) continue
      val v = clipView(c)
      val at = v[0]
      val len = v[1]
      if (at + len < left || at > right) continue
      val x0 = xOf(at)
      val x1 = xOf(at + len)
      r.set(x0 + 0.5f * d, row.body + 1 * d, x1 - 0.5f * d, row.bottom - 1 * d)
      if (c.style == "empty") {
        dashed.color = kEmpty; dashed.strokeWidth = 1.2f * d
        canvas.drawRoundRect(r, radius, radius, dashed)
        text.typeface = bold; text.textSize = 13 * d; text.color = kSub
        drawFitted(canvas, c.label, max(r.left, 0f) + 10 * d, (r.top + r.bottom) / 2 + 4.5f * d, r.right - max(r.left, 0f) - 16 * d)
        continue
      }
      val body: Int
      val edge: Int
      val strip: Int
      val ink: Int
      when (c.style) {
        "ai" -> { body = kAiBody; edge = kAiEdge; strip = kAiStrip; ink = kAiWave }
        "source" -> { body = kSrcBody; edge = kSrcEdge; strip = kSrcEdge; ink = kSrcWave }
        else -> { body = kTakeBody; edge = kTakeEdge; strip = kTakeStrip; ink = kTakeWave }
      }
      fill.color = body
      canvas.drawRoundRect(r, radius, radius, fill)
      val hasStrip = c.style != "source"
      val stripB = r.top + 17 * d
      if (hasStrip) {
        canvas.save()
        canvas.clipRect(r.left, r.top, r.right, stripB)
        fill.color = strip
        canvas.drawRoundRect(r, radius, radius, fill)
        canvas.restore()
      }
      if (c.style == "free") {
        dashed.color = kTakeWave; dashed.strokeWidth = 1.5f * d
        canvas.drawRoundRect(r, radius, radius, dashed)
      } else {
        stroke.color = edge; stroke.strokeWidth = 1 * d
        canvas.drawRoundRect(r, radius, radius, stroke)
      }
      if (c.long) {
        stroke.color = cAmber; stroke.strokeWidth = 2.5f * d
        canvas.drawRoundRect(r, radius, radius, stroke)
      }
      drawWave(canvas, c.peaks, c.perSec, v[2], at, len, if (hasStrip) stripB + 3 * d else r.top + 4 * d, r.bottom - 4 * d, ink)
      if (hasStrip) {
        // "Take 1" at its left (or at the screen's left when it began off screen), ✓ / ✓✓ at its right
        val ticks = when (c.ticks) { 2 -> "✓✓"; 1 -> "✓"; else -> "" }
        text.typeface = bold; text.textSize = 11.5f * d; text.color = Color.WHITE
        val tw = if (ticks.isEmpty()) 0f else text.measureText(ticks)
        val words = if (c.long) (if (c.label.isEmpty()) "runs long" else "${c.label} · runs long") else c.label
        val lx = max(r.left, 0f) + 6 * d
        drawFitted(canvas, words, lx, stripB - 4.5f * d, min(r.right, width.toFloat()) - lx - tw - 12 * d)
        if (ticks.isNotEmpty() && r.right - r.left > tw + 16 * d) canvas.drawText(ticks, min(r.right, width.toFloat()) - tw - 6 * d, stripB - 4.5f * d, text)
      }
      if (c.id == selected) drawPicked(canvas)
    }
    if (liveRow == row.id) drawLive(canvas, row)
  }

  /**
   * A clip's FULL waveform (never bars): one filled shape mirrored about the middle, built over the visible pixel
   * columns from the peaks (`perSec` a second, from `from` seconds into the file), clipped to the clip.
   */
  private fun drawWave(canvas: Canvas, p: FloatArray, perSec: Double, from: Double, at: Double, len: Double, top: Float, bottom: Float, color: Int) {
    if (p.isEmpty() || bottom <= top) return
    val mid = (top + bottom) / 2
    val half = (bottom - top) / 2 * 0.94f
    val start = xOf(at) + 1 * d
    val x1 = min(xOf(at + len) - 1 * d, width.toFloat())
    val step = 1.5f * d
    // columns stay fixed to the clip, not the screen, so a clip entering from the left doesn't shimmer as it moves
    val x0 = if (start >= 0f) start else start + kotlin.math.ceil(-start / step) * step
    if (x1 <= x0) return
    val n = ((x1 - x0) / step).toInt() + 1
    if (waveTop.size < n + 1) waveTop = FloatArray(n + 1)
    for (k in 0..n) {
      val x = min(x1, x0 + k * step)
      val s0 = secOf(x) - at + from
      val s1 = secOf(x + step) - at + from
      val i0 = max(0, (s0 * perSec).toInt())
      val i1 = min(p.size, max(i0 + 1, (s1 * perSec).toInt()))
      var m = 0f
      for (i in i0 until i1) if (p[i] > m) m = p[i]
      waveTop[k] = max(0.6f * d, min(1f, m) * half)
    }
    path.reset()
    path.moveTo(x0, mid - waveTop[0])
    for (k in 1..n) path.lineTo(min(x1, x0 + k * step), mid - waveTop[k])
    for (k in n downTo 0) path.lineTo(min(x1, x0 + k * step), mid + waveTop[k])
    path.close()
    fill.color = color
    canvas.drawPath(path, fill)
  }

  private var waveTop = FloatArray(0)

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
    drawWave(canvas, livePeaks, livePerSec, 0.0, liveAt, len, r.top + 24 * d, r.bottom - 8 * d, cPlum)
    fill.color = cRed
    val lx = max(r.left, 0f) + 14 * d
    canvas.drawCircle(lx, r.top + 14 * d, 4 * d, fill)
    text.typeface = bold; text.textSize = 14 * d; text.color = cPlum
    canvas.drawText(String.format(java.util.Locale.ROOT, "%.1f s", len), lx + 9 * d, r.top + 19 * d, text)
  }

  /** The picked clip: a blue frame and a big grip on each edge (q213). */
  private fun drawPicked(canvas: Canvas) {
    stroke.color = kSelected
    stroke.strokeWidth = 2 * d
    canvas.drawRoundRect(r, radius, radius, stroke)
    fill.color = kSelected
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
    // the full waveform around the edge: the kept side in green, the part cut away in grey
    val lenSec = span
    val fromSec = edgeFile - span / 2
    canvas.save()
    if (drag == 3) canvas.clipRect(wl, r.top, (wl + wr) / 2, r.bottom) else if (drag == 2) canvas.clipRect((wl + wr) / 2, r.top, wr, r.bottom)
    drawMagWave(canvas, c, fromSec, lenSec, wl, wr, mid, half, kTakeWave)
    canvas.restore()
    if (drag == 2 || drag == 3) {
      canvas.save()
      if (drag == 3) canvas.clipRect((wl + wr) / 2, r.top, wr, r.bottom) else canvas.clipRect(wl, r.top, (wl + wr) / 2, r.bottom)
      drawMagWave(canvas, c, fromSec, lenSec, wl, wr, mid, half, kEmpty)
      canvas.restore()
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

  /** The magnifier's waveform: `lenSec` of the file from `fromSec`, across [wl, wr], as one filled shape. */
  private fun drawMagWave(canvas: Canvas, c: Clip, fromSec: Double, lenSec: Double, wl: Float, wr: Float, mid: Float, half: Float, color: Int) {
    val p = c.peaks
    if (p.isEmpty()) return
    val step = 1.5f * d
    val n = ((wr - wl) / step).toInt() + 1
    if (waveTop.size < n + 1) waveTop = FloatArray(n + 1)
    for (k in 0..n) {
      val s0 = fromSec + (k * step) / (wr - wl) * lenSec
      val s1 = fromSec + ((k + 1) * step) / (wr - wl) * lenSec
      var m = 0f
      if (s1 > 0 && s0 < c.fileDur) {
        val i0 = max(0, (s0 * c.perSec).toInt())
        val i1 = min(p.size, max(i0 + 1, (s1 * c.perSec).toInt()))
        for (i in i0 until i1) if (p[i] > m) m = p[i]
      }
      waveTop[k] = max(0.6f * d, min(1f, m) * half)
    }
    path.reset()
    path.moveTo(wl, mid - waveTop[0])
    for (k in 1..n) path.lineTo(min(wr, wl + k * step), mid - waveTop[k])
    for (k in n downTo 0) path.lineTo(min(wr, wl + k * step), mid + waveTop[k])
    path.close()
    fill.color = color
    canvas.drawPath(path, fill)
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
        "source" -> ev.tap("source", c.lineId)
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
