package com.margelo.nitro.app.audionative

import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.PlaybackParams
import android.os.Build
import android.os.Handler
import android.os.Looper

/**
 * One MediaPlayer. A path plays from the file; an http(s) URL streams (MediaPlayer buffers only around what is
 * playing, q142), so a long recording is never loaded whole. A 50 ms check on the main Looper stops at `toSec`.
 */
internal class Player {
  private var player: MediaPlayer? = null
  private val handler = Handler(Looper.getMainLooper())
  private var toMs = 0
  private var rate = 1.0
  private var buffering = false
  var onEnded: ((failed: Boolean) -> Unit)? = null

  private val watch = object : Runnable {
    override fun run() {
      val p = player ?: return
      if (p.isPlaying && toMs > 0 && p.currentPosition >= toMs) {
        p.pause()
        onEnded?.invoke(false)
        return
      }
      handler.postDelayed(this, 50)
    }
  }

  fun play(source: String, fromSec: Double, toSec: Double, rate: Double, started: (Throwable?) -> Unit) {
    release()
    this.rate = rate
    toMs = (toSec * 1000).toInt()
    val p = MediaPlayer()
    player = p
    p.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
    p.setOnErrorListener { _, _, _ ->
      handler.removeCallbacks(watch)
      if (player === p) onEnded?.invoke(true)
      true
    }
    p.setOnCompletionListener {
      handler.removeCallbacks(watch)
      if (player === p) onEnded?.invoke(false)
    }
    p.setOnInfoListener { _, what, _ ->
      if (what == MediaPlayer.MEDIA_INFO_BUFFERING_START) buffering = true
      if (what == MediaPlayer.MEDIA_INFO_BUFFERING_END) buffering = false
      false
    }
    p.setOnPreparedListener {
      if (player !== p) return@setOnPreparedListener
      try {
        val fromMs = (fromSec * 1000).toInt()
        if (fromMs > 0) {
          if (Build.VERSION.SDK_INT >= 26) p.seekTo(fromMs.toLong(), MediaPlayer.SEEK_CLOSEST) else p.seekTo(fromMs)
        }
        applyRate(p)
        p.start()
        handler.post(watch)
        started(null)
      } catch (e: Throwable) {
        started(e)
      }
    }
    try {
      p.setDataSource(source)
      p.prepareAsync()
    } catch (e: Throwable) {
      release()
      started(e)
    }
  }

  private fun applyRate(p: MediaPlayer) {
    if (rate == 1.0 && !p.isPlaying) return
    runCatching { p.playbackParams = (p.playbackParams ?: PlaybackParams()).setSpeed(rate.toFloat()).setPitch(1f) }
  }

  fun pause() {
    player?.takeIf { it.isPlaying }?.pause()
  }

  fun resume() {
    val p = player ?: return
    if (toMs > 0 && p.currentPosition >= toMs - 30) return
    p.start()
    applyRate(p)
    handler.removeCallbacks(watch)
    handler.post(watch)
  }

  fun seek(sec: Double) {
    val p = player ?: return
    val ms = (sec * 1000).toInt()
    if (Build.VERSION.SDK_INT >= 26) p.seekTo(ms.toLong(), MediaPlayer.SEEK_CLOSEST) else p.seekTo(ms)
  }

  fun setRate(value: Double) {
    rate = value
    val p = player ?: return
    if (p.isPlaying) applyRate(p)
  }

  fun state(): DoubleArray {
    val p = player ?: return doubleArrayOf(0.0, 0.0, 0.0, 0.0)
    return runCatching {
      doubleArrayOf(p.currentPosition / 1000.0, p.duration.coerceAtLeast(0) / 1000.0, if (p.isPlaying) 1.0 else 0.0, if (buffering) 1.0 else 0.0)
    }.getOrDefault(doubleArrayOf(0.0, 0.0, 0.0, 1.0))
  }

  fun release() {
    handler.removeCallbacks(watch)
    val p = player ?: return
    player = null
    buffering = false
    runCatching { p.stop() }
    p.release()
  }
}
