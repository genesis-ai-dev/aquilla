package com.margelo.nitro.app.audionative

import java.nio.FloatBuffer
import java.nio.ShortBuffer
import kotlin.math.abs
import kotlin.math.max

/**
 * Folds decoded audio into `count` waveform levels, each the loudest sample in its stretch of the file. Plain JVM (no
 * Android), so it is tested on the Mac (mobile/tests/nativeWave.test.ts).
 *
 * Every SAMPLE goes to the level its own time falls in (the buffer's start time plus its place in the buffer, at the
 * decoder's sample rate and channel count). A decoded buffer can be a third of a second long (Android's WAV reader hands
 * over 32 KB at a time), so folding a whole buffer into the level its first sample falls in left most levels empty;
 * filling those from a neighbour then drew the take as a sawtooth (Dec 14, S23).
 */
internal class PeakFold(private val count: Int, durationUs: Long) {
  private val out = DoubleArray(count)
  private val touched = BooleanArray(count)
  private val durationUs = max(1L, durationUs)

  /** One decoded buffer of 16-bit PCM, channels interleaved, starting at `startUs`. */
  fun addPcm16(samples: ShortBuffer, startUs: Long, sampleRate: Int, channels: Int) {
    val ch = max(1, channels)
    val frames = samples.remaining() / ch
    fold(startUs, sampleRate, frames) { f ->
      var m = 0.0
      val base = samples.position() + f * ch
      for (c in 0 until ch) m = max(m, abs(samples.get(base + c).toDouble()) / 32768.0)
      m
    }
  }

  /** One decoded buffer of float PCM, channels interleaved, starting at `startUs`. */
  fun addFloat(samples: FloatBuffer, startUs: Long, sampleRate: Int, channels: Int) {
    val ch = max(1, channels)
    val frames = samples.remaining() / ch
    fold(startUs, sampleRate, frames) { f ->
      var m = 0.0
      val base = samples.position() + f * ch
      for (c in 0 until ch) m = max(m, abs(samples.get(base + c).toDouble()))
      m
    }
  }

  private inline fun fold(startUs: Long, sampleRate: Int, frames: Int, level: (Int) -> Double) {
    if (frames <= 0) return
    val rate = if (sampleRate > 0) sampleRate.toLong() else 48000L
    // in whole frames (timestamps are whole microseconds, so they are rounded back to the frame they mark): level i
    // holds frames [i, i+1) * total / count, and frame k lands in floor(k * count / total)
    val total = max(1L, (durationUs * rate + 500_000) / 1_000_000)
    val first = (startUs * rate + 500_000) / 1_000_000
    var f = 0
    while (f < frames) {
      val k = first + f
      val i = ((k * count) / total).toInt().coerceIn(0, count - 1)
      // the first frame of the next level: the smallest k with k * count >= (i + 1) * total
      val next = ((i + 1).toLong() * total + count - 1) / count
      val until = if (i == count - 1) frames else (next - first).coerceIn((f + 1).toLong(), frames.toLong()).toInt()
      var m = out[i]
      for (j in f until until) m = max(m, level(j))
      out[i] = m.coerceAtMost(1.0)
      touched[i] = true
      f = until
    }
  }

  /**
   * The levels. A level no sample fell in (more levels than samples, or a gap in the stream) takes the one before it.
   * A level that heard silence stays silent: silence is never filled in from the sound before it.
   */
  fun finish(): DoubleArray {
    var held = 0.0
    var seen = false
    for (i in 0 until count) {
      if (touched[i]) {
        held = out[i]
        seen = true
      } else if (seen) out[i] = held
    }
    // leading levels before the first sample take the first one heard
    val first = touched.indexOfFirst { it }
    if (first > 0) for (i in 0 until first) out[i] = out[first]
    return out
  }
}

/**
 * The live waveform's levels while recording: the loudest of each 20 ms of microphone input, kept until the screen
 * takes them. Plain JVM so it is tested on the Mac.
 */
internal class LevelWindows(sampleRate: Int) {
  private val window = max(1, sampleRate / LEVELS_PER_SEC)
  private var inWindow = 0
  private var peak = 0
  private val pending = ArrayList<Double>()
  private val lock = Any()

  /** 16-bit samples just read from the microphone (mono). */
  fun add(samples: ShortArray, n: Int) {
    for (i in 0 until n) {
      val s = abs(samples[i].toInt())
      if (s > peak) peak = s
      if (++inWindow == window) {
        val l = (peak / 32767.0).coerceIn(0.0, 1.0)
        synchronized(lock) { pending.add(l) }
        inWindow = 0
        peak = 0
      }
    }
  }

  /** One finished window measured elsewhere (the compressed recorder's own meter). */
  fun push(level: Double) {
    synchronized(lock) { pending.add(level.coerceIn(0.0, 1.0)) }
  }

  /** Every level since the last call. */
  fun drain(): DoubleArray = synchronized(lock) {
    val a = DoubleArray(pending.size) { pending[it] }
    pending.clear()
    a
  }

  companion object {
    /** Matches LEVELS_PER_SEC in mobile/src/native/audio.ts. */
    const val LEVELS_PER_SEC = 50
  }
}
