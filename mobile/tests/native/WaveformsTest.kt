// The recorder's waveform code (Modules/AudioNative PeakFold.kt, Modules/MediaNative WaveColumns.kt) fed a real WAV
// the way the phone feeds it, and checked against levels worked out independently from the same samples. Compiled
// and run on the Mac by tests/nativeWave.test.ts (needs a JDK and Gradle's cached Kotlin compiler; skipped without).
//
// Usage: WaveformsTestKt <file.wav>   prints "ok" and exits 0, or prints what failed and exits 1.

import com.margelo.nitro.app.audionative.LevelWindows
import com.margelo.nitro.app.audionative.PeakFold
import com.margelo.nitro.app.medianative.waveColumns
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.max
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private fun check(ok: Boolean, what: String) {
  if (!ok) failures.add(what)
}

private class Wav(val rate: Int, val samples: ShortArray)

private fun readWav(f: File): Wav {
  val b = ByteBuffer.wrap(f.readBytes()).order(ByteOrder.LITTLE_ENDIAN)
  require(String(b.array(), 0, 4) == "RIFF" && String(b.array(), 8, 4) == "WAVE")
  var p = 12
  var rate = 0
  var bits = 0
  var channels = 0
  while (p + 8 <= b.limit()) {
    val id = String(b.array(), p, 4)
    val size = b.getInt(p + 4)
    if (id == "fmt ") {
      channels = b.getShort(p + 10).toInt()
      rate = b.getInt(p + 12)
      bits = b.getShort(p + 22).toInt()
    } else if (id == "data") {
      require(channels == 1 && bits == 16) { "the fixture is 16-bit mono" }
      val s = ShortArray(size / 2) { b.getShort(p + 8 + it * 2) }
      return Wav(rate, s)
    }
    p += 8 + size + (size and 1)
  }
  error("no data chunk")
}

/** Independent reference: the loudest sample whose time falls in each of `count` equal stretches. */
private fun referencePeaks(s: ShortArray, count: Int): DoubleArray {
  val out = DoubleArray(count)
  for (i in s.indices) {
    val bin = ((i.toLong() * count) / s.size).toInt().coerceIn(0, count - 1)
    out[bin] = max(out[bin], abs(s[i].toDouble()) / 32768.0)
  }
  return out
}

/** Feeds the samples to PeakFold in buffers of `frames` frames, each stamped with its start time, as MediaCodec does. */
private fun fold(s: ShortArray, rate: Int, count: Int, frames: Int, channels: Int = 1): DoubleArray {
  val durationUs = s.size * 1_000_000L / rate
  val f = PeakFold(count, durationUs)
  var at = 0
  while (at < s.size) {
    val n = minOf(frames, s.size - at)
    val buf = ShortArray(n * channels) { s[at + it / channels] }
    f.addPcm16(java.nio.ShortBuffer.wrap(buf), at * 1_000_000L / rate, rate, channels)
    at += n
  }
  return f.finish()
}

private fun maxDiff(a: DoubleArray, b: DoubleArray): Double {
  var m = 0.0
  for (i in a.indices) m = max(m, abs(a[i] - b[i]))
  return m
}

fun main(args: Array<String>) {
  val wav = readWav(File(args[0]))
  val rate = wav.rate
  val s = wav.samples
  val seconds = s.size.toDouble() / rate

  // ---- The captured take: the file read back into levels
  // Android's WAV reader hands the decoder 32 KB at a time (16,384 frames, a third of a second at 48 kHz); AAC
  // decodes 1,024 frames at a time; a stereo decoder output of a mono file doubles the samples, not the time.
  for (count in intArrayOf(120, 180, 320)) {
    val ref = referencePeaks(s, count)
    check(maxDiff(fold(s, rate, count, 16384), ref) < 1e-9, "captured, WAV-sized buffers, $count levels: differs from the file by ${maxDiff(fold(s, rate, count, 16384), ref)}")
    check(maxDiff(fold(s, rate, count, 1024), ref) < 1e-9, "captured, AAC-sized buffers, $count levels")
    check(maxDiff(fold(s, rate, count, 1024, channels = 2), ref) < 1e-9, "captured, stereo decoder output, $count levels")
  }
  // a silent stretch after speech stays silent (no tail falling away from the last word)
  run {
    val ref = referencePeaks(s, 320)
    val got = fold(s, rate, 320, 16384)
    for (i in got.indices) if (ref[i] < 0.002) check(got[i] < 0.002, "captured: silent level $i drawn at ${got[i]}")
  }

  // ---- The live waveform: the recorder's 20 ms levels, read from the microphone 40 ms at a time
  val live = ArrayList<Double>()
  run {
    val w = LevelWindows(rate)
    val read = rate / 25
    var at = 0
    var sinceDrain = 0
    while (at < s.size) {
      val n = minOf(read, s.size - at)
      w.add(s.copyOfRange(at, at + n), n)
      at += n
      sinceDrain += n
      // the screen takes them every 100 ms
      if (sinceDrain >= rate / 10) {
        live.addAll(w.drain().toList())
        sinceDrain = 0
      }
    }
    live.addAll(w.drain().toList())
    val windows = s.size / (rate / LevelWindows.LEVELS_PER_SEC)
    check(live.size == windows, "live: ${live.size} levels for $seconds s (want $windows, ${LevelWindows.LEVELS_PER_SEC} a second)")
    val ref = referencePeaks(s.copyOfRange(0, windows * (rate / LevelWindows.LEVELS_PER_SEC)), windows)
    for (i in 0 until minOf(windows, live.size)) check(abs(live[i] - ref[i]) < 1e-4, "live: level $i is ${live[i]}, the file's 20 ms peak is ${ref[i]}")
  }

  // ---- Drawing: the take so far across the box's pixel columns, as the S23 drew it at REC 0:05.7
  run {
    val at = 5.7
    val boxPx = 930
    val spanSec = at * 1.15
    val cols = (boxPx * at / spanSec).toInt()
    // the levels measured by then, however many a second the recorder gives
    val levels = live.subList(0, (at * live.size / seconds).toInt())
    val loud = levels.max()
    val peaks = FloatArray(levels.size) { (levels[it] / loud).toFloat() }
    val drawn = waveColumns(peaks, cols)
    // the file's own shape at the same columns, through the same 20 ms windows (what a waveform of this take can show)
    val cut = s.copyOfRange(0, (at * rate).toInt())
    val ref = referencePeaks(cut, cols).map { it / (loud * 32767.0 / 32768.0) }
    // flat tops: neighbouring columns drawn the same height where the sound itself is changing
    var flat = 0
    var changing = 0
    for (x in 1 until cols) {
      if (abs(ref[x] - ref[x - 1]) > 0.02) {
        changing++
        if (drawn[x] == drawn[x - 1]) flat++
      }
    }
    check(flat.toDouble() / max(1, changing) < 0.1, "drawing: $flat of $changing changing columns drawn flat (stair steps)")
    // and the drawn shape follows the file's
    var err = 0.0
    for (x in 0 until cols) err += abs(drawn[x] - ref[x].coerceAtMost(1.0))
    err /= cols
    check(err < 0.08, "drawing: drawn shape differs from the file's by ${"%.3f".format(err)} on average")
    println("drawing: $flat/$changing flat, mean error ${"%.3f".format(err)}")
  }

  if (failures.isEmpty()) {
    println("ok")
    return
  }
  // a few of each kind (captured, live, drawing), then how many there were
  for ((kind, list) in failures.groupBy { it.substringBefore(':').substringBefore(',') }) {
    list.take(4).forEach { println("FAIL $it") }
    if (list.size > 4) println("… ${list.size - 4} more $kind failures")
  }
  exitProcess(1)
}
