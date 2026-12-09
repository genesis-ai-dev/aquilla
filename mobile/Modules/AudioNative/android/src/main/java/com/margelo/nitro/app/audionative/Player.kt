package com.margelo.nitro.app.audionative

import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.PlaybackParams
import android.media.audiofx.LoudnessEnhancer
import android.os.Build
import android.os.Handler
import android.os.Looper

/**
 * One MediaPlayer. A path plays from the file; an http(s) URL streams (MediaPlayer buffers only around what is
 * playing, q142), so a long recording is never loaded whole. A 20 ms check on the main Looper stops at `toSec`,
 * jumps over a deleted part and sets the volume for the Station's gain and fades (nothing is decoded or rewritten:
 * the edits are applied as it plays, and the server renders them for export).
 */
internal class Player {
  private var player: MediaPlayer? = null
  private val handler = Handler(Looper.getMainLooper())
  private var toMs = 0
  private var fromMs = 0
  private var skipFromMs = 0
  private var skipToMs = 0
  private var gainDb = 0.0
  private var fadeInMs = 0
  private var fadeOutMs = 0
  private var enhancer: LoudnessEnhancer? = null
  private var rate = 1.0
  private var buffering = false
  var onEnded: ((failed: Boolean) -> Unit)? = null

  private val watch = object : Runnable {
    override fun run() {
      val p = player ?: return
      val at = runCatching { p.currentPosition }.getOrDefault(0)
      if (p.isPlaying && toMs > 0 && at >= toMs) {
        p.pause()
        onEnded?.invoke(false)
        return
      }
      if (p.isPlaying && skipToMs > skipFromMs && at >= skipFromMs && at < skipToMs) {
        if (Build.VERSION.SDK_INT >= 26) p.seekTo(skipToMs.toLong(), MediaPlayer.SEEK_CLOSEST) else p.seekTo(skipToMs)
      }
      applyVolume(p, at)
      handler.postDelayed(this, 20)
    }
  }

  fun play(source: String, fromSec: Double, toSec: Double, rate: Double, started: (Throwable?) -> Unit) {
    release()
    this.rate = rate
    toMs = (toSec * 1000).toInt()
    fromMs = (fromSec * 1000).toInt()
    skipFromMs = 0
    skipToMs = 0
    gainDb = 0.0
    fadeInMs = 0
    fadeOutMs = 0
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

  fun setEdits(skipFromSec: Double, skipToSec: Double, gainDb: Double, fadeInSec: Double, fadeOutSec: Double) {
    skipFromMs = (skipFromSec * 1000).toInt()
    skipToMs = (skipToSec * 1000).toInt()
    this.gainDb = gainDb.coerceIn(-30.0, 12.0)
    fadeInMs = (fadeInSec * 1000).toInt()
    fadeOutMs = (fadeOutSec * 1000).toInt()
    player?.let { applyVolume(it, runCatching { it.currentPosition }.getOrDefault(0)) }
  }

  /** Below 0 dB the player's own volume turns it down; above, a LoudnessEnhancer on its session boosts it. */
  private fun applyVolume(p: MediaPlayer, at: Int) {
    var v = if (gainDb < 0) Math.pow(10.0, gainDb / 20.0) else 1.0
    if (fadeInMs > 0 && at - fromMs < fadeInMs) v *= ((at - fromMs).coerceAtLeast(0).toDouble() / fadeInMs)
    val end = if (toMs > 0) toMs else runCatching { p.duration }.getOrDefault(0)
    if (fadeOutMs > 0 && end > 0 && end - at < fadeOutMs) v *= ((end - at).coerceAtLeast(0).toDouble() / fadeOutMs)
    runCatching { p.setVolume(v.toFloat(), v.toFloat()) }
    if (gainDb > 0) {
      val e = enhancer ?: runCatching { LoudnessEnhancer(p.audioSessionId) }.getOrNull()?.also { enhancer = it }
      runCatching {
        e?.setTargetGain((gainDb * 100).toInt())
        e?.enabled = true
      }
    } else enhancer?.let { runCatching { it.enabled = false } }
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
    enhancer?.let { runCatching { it.release() } }
    enhancer = null
    val p = player ?: return
    player = null
    buffering = false
    runCatching { p.stop() }
    p.release()
  }
}
