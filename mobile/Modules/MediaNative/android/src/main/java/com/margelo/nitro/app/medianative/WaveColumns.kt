package com.margelo.nitro.app.medianative

import kotlin.math.floor

/**
 * The height (0–1) of each of `cols + 1` pixel columns for a waveform of `peaks` levels spread across them. Plain JVM
 * (no Android), so it is tested on the Mac (mobile/tests/nativeWave.test.ts).
 *
 * More levels than columns: each column takes the loudest level it covers. Fewer: the shape runs in straight lines
 * between the levels' centres, as the laptop draws a saved take (src/lib/audio/waveform-shape.ts). Each column used to
 * take its nearest level, which drew 57 live levels across 800 pixels as flat-topped stair steps (Dec 14, S23).
 */
internal fun waveColumns(peaks: FloatArray, cols: Int, out: FloatArray = FloatArray(cols + 1)): FloatArray {
  val n = peaks.size
  if (n == 0 || cols <= 0) {
    for (x in 0..cols.coerceAtLeast(0)) if (x < out.size) out[x] = 0f
    return out
  }
  if (n >= cols) {
    for (x in 0..cols) {
      val i0 = (x.toFloat() / cols * n).toInt().coerceIn(0, n - 1)
      val i1 = ((x + 1).toFloat() / cols * n).toInt().coerceIn(i0 + 1, n)
      var m = 0f
      for (i in i0 until i1) if (peaks[i] > m) m = peaks[i]
      out[x] = m
    }
  } else {
    for (x in 0..cols) {
      // where this column's centre falls among the levels' centres
      val pos = ((x + 0.5f) / cols * n - 0.5f).coerceIn(0f, (n - 1).toFloat())
      val j = floor(pos).toInt().coerceIn(0, n - 1)
      val k = (j + 1).coerceAtMost(n - 1)
      val f = pos - j
      out[x] = peaks[j] + (peaks[k] - peaks[j]) * f
    }
  }
  return out
}
