package com.margelo.nitro.app.medianative

import android.content.Context
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.SurfaceTexture
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.PlaybackParams
import android.os.Build
import android.os.SystemClock
import android.view.Surface
import android.view.TextureView
import android.widget.FrameLayout
import android.widget.ImageView
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState

/**
 * The film: one MediaPlayer drawing into a TextureView (so the card's rounded corners clip it), with the still on
 * top until the first frame shows. It opens nothing until `loaded` (q214), and it never runs its own clock: sync()
 * says where to be, and it re-seeks only when it drifts (weak phones: no seek storm while scrubbing; one seek at a
 * time, the latest wins).
 */
class HybridFilmView private constructor(
  private val box: FilmBox,
  override val nativeState: ViewState,
) : HybridFilmViewSpec(), NativeView, ViewOperations by nativeState {
  init {
    nativeState.bind(this)
    box.owner = this
  }

  override var source: String = ""
    set(value) {
      if (field == value) return
      field = value
      box.reopen()
    }
  override var poster: String = ""
    set(value) {
      if (field == value) return
      field = value
      box.showPoster(value)
    }
  override var loaded: Boolean = false
    set(value) {
      if (field == value) return
      field = value
      box.reopen()
    }
  override var muted: Boolean = false
    set(value) {
      field = value
      box.applyVolume()
    }
  override var onReady: Callback<(durationSec: Double) -> Unit>? = null

  override fun sync(positionSec: Double, playing: Boolean, rate: Double) {
    box.follow(positionSec, playing, rate)
  }

  internal fun ready(duration: Double) {
    onReady?.callAndForget(duration)
  }

  companion object : HybridFilmViewSpec.Companion {
    override fun constructor(): HybridFilmView {
      val box = FilmBox(AndroidHost.context)
      return HybridFilmView(box, ViewState(box))
    }
  }
}

internal class FilmBox(context: Context) : FrameLayout(context), TextureView.SurfaceTextureListener {
  lateinit var owner: HybridFilmView
  private val texture = TextureView(context)
  private val still = ImageView(context)
  private var surface: Surface? = null
  private var player: MediaPlayer? = null
  private var prepared = false
  private var seeking = false
  private var pendingSeekMs = -1
  private var videoW = 0
  private var videoH = 0
  private var wantSec = 0.0
  private var wantPlaying = false
  private var wantAt = 0L
  private var rate = 1.0

  init {
    setBackgroundColor(Color.BLACK)
    texture.surfaceTextureListener = this
    addView(texture, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    still.scaleType = ImageView.ScaleType.FIT_CENTER
    addView(still, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  fun showPoster(path: String) {
    val bmp = if (path.isEmpty()) null else runCatching {
      // a still never needs more pixels than the card has
      val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeFile(path, o)
      val want = (resources.displayMetrics.widthPixels).coerceAtLeast(1)
      var s = 1
      while (o.outWidth / (s * 2) >= want) s *= 2
      BitmapFactory.decodeFile(path, BitmapFactory.Options().apply { inSampleSize = s })
    }.getOrNull()
    still.setImageBitmap(bmp)
  }

  /** The time the film should show now: the last synced time, moved on by the clock while playing. */
  private fun target(): Double =
    if (wantPlaying) wantSec + (SystemClock.uptimeMillis() - wantAt) / 1000.0 * rate else wantSec

  fun follow(sec: Double, playing: Boolean, rate: Double) {
    wantSec = sec
    wantPlaying = playing
    wantAt = SystemClock.uptimeMillis()
    val rateChanged = this.rate != rate
    this.rate = rate
    val p = player ?: return
    if (!prepared) return
    val at = runCatching { p.currentPosition / 1000.0 }.getOrDefault(0.0)
    val dur = runCatching { p.duration / 1000.0 }.getOrDefault(0.0)
    val inside = sec < dur - 0.05
    if (playing && inside) {
      if (Math.abs(at - sec) > 0.25) seekTo(sec)
      if (!p.isPlaying) runCatching { p.start() }
      if (rateChanged || p.playbackParams.speed != rate.toFloat()) runCatching { p.playbackParams = PlaybackParams().setSpeed(rate.toFloat()).setPitch(1f) }
    } else {
      // past its end the film waits on its last picture
      if (p.isPlaying) runCatching { p.pause() }
      if (Math.abs(at - sec) > 0.04) seekTo(sec.coerceAtMost(dur))
    }
  }

  private fun seekTo(sec: Double) {
    val p = player ?: return
    val ms = (sec * 1000).toInt().coerceAtLeast(0)
    if (seeking) {
      pendingSeekMs = ms
      return
    }
    seeking = true
    runCatching {
      if (Build.VERSION.SDK_INT >= 26) p.seekTo(ms.toLong(), MediaPlayer.SEEK_CLOSEST) else p.seekTo(ms)
    }.onFailure { seeking = false }
  }

  fun applyVolume() {
    val v = if (owner.muted) 0f else 1f
    runCatching { player?.setVolume(v, v) }
  }

  fun reopen() {
    release()
    still.visibility = VISIBLE
    val src = owner.source
    if (!owner.loaded || src.isEmpty()) return
    val s = surface ?: return // opens when the surface arrives
    val p = MediaPlayer()
    player = p
    p.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build())
    p.setSurface(s)
    p.setOnPreparedListener {
      if (player !== p) return@setOnPreparedListener
      prepared = true
      applyVolume()
      owner.ready(p.duration / 1000.0)
      val t = target()
      seekTo(t)
      if (wantPlaying) runCatching { p.start() }
    }
    p.setOnSeekCompleteListener {
      seeking = false
      if (still.visibility == VISIBLE && videoW > 0) still.visibility = INVISIBLE
      val next = pendingSeekMs
      pendingSeekMs = -1
      if (next >= 0) seekTo(next / 1000.0) else if (wantPlaying && Math.abs(p.currentPosition / 1000.0 - target()) > 0.25) seekTo(target())
    }
    p.setOnInfoListener { _, what, _ ->
      if (what == MediaPlayer.MEDIA_INFO_VIDEO_RENDERING_START) still.visibility = INVISIBLE
      false
    }
    p.setOnVideoSizeChangedListener { _, w, h ->
      videoW = w
      videoH = h
      fitTexture()
    }
    p.setOnCompletionListener { }
    p.setOnErrorListener { _, _, _ ->
      if (player === p) {
        release()
        owner.ready(-1.0)
      }
      true
    }
    try {
      p.setDataSource(src)
      p.prepareAsync()
    } catch (e: Throwable) {
      release()
      owner.ready(-1.0)
    }
  }

  private fun release() {
    val p = player ?: return
    player = null
    prepared = false
    seeking = false
    pendingSeekMs = -1
    runCatching { p.stop() }
    p.release()
  }

  /** Letterboxes the picture inside the card (the film's own shape, never cropped). */
  private fun fitTexture() {
    val w = width
    val h = height
    if (w == 0 || h == 0 || videoW == 0 || videoH == 0) return
    val scale = minOf(w.toFloat() / videoW, h.toFloat() / videoH)
    val fw = (videoW * scale).toInt()
    val fh = (videoH * scale).toInt()
    val lp = texture.layoutParams as LayoutParams
    if (lp.width != fw || lp.height != fh) {
      lp.width = fw
      lp.height = fh
      lp.gravity = android.view.Gravity.CENTER
      texture.layoutParams = lp
      texture.measure(MeasureSpec.makeMeasureSpec(fw, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(fh, MeasureSpec.EXACTLY))
      val l = (w - fw) / 2
      val t = (h - fh) / 2
      texture.layout(l, t, l + fw, t + fh)
    }
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    super.onLayout(changed, left, top, right, bottom)
    fitTexture()
  }

  override fun onSurfaceTextureAvailable(st: SurfaceTexture, width: Int, height: Int) {
    surface = Surface(st)
    reopen()
  }

  override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, width: Int, height: Int) {}

  override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean {
    release()
    surface?.release()
    surface = null
    return true
  }

  override fun onSurfaceTextureUpdated(st: SurfaceTexture) {}

  override fun onDetachedFromWindow() {
    release()
    super.onDetachedFromWindow()
  }
}
