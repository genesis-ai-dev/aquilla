package com.margelo.nitro.app.audionative

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.SystemClock
import java.io.File
import java.io.RandomAccessFile
import kotlin.math.abs
import kotlin.math.max

/** One recording in progress. Both kinds stream to the file as they go; nothing is held in memory. */
internal interface Recorder {
  val file: File
  /** Loudest level since the last call, 0–1. */
  fun takeLevel(): Double
  /** Every 20 ms level since the last call (LevelWindows.LEVELS_PER_SEC a second): the live waveform's shape. */
  fun takeLevels(): DoubleArray
  fun elapsedSec(): Double
  /** Finishes the file. */
  fun stop()
  fun cancel()
}

/**
 * AAC through MediaRecorder, about 0.5 MB a minute at 64 kbps mono, written as ADTS frames (an .aac file): each frame
 * stands on its own, so a recording cut off by the app being killed still plays up to its last frame (an .m4a needs
 * its index written at the end and would be lost). Works with any path; the caller picks the name.
 */
internal class CompressedRecorder(override val file: File) : Recorder {
  private val recorder: MediaRecorder = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(com.margelo.nitro.renderer.AndroidHost.context) else @Suppress("DEPRECATION") MediaRecorder()
  private var startedAt = 0L
  private val windows = LevelWindows(LevelWindows.LEVELS_PER_SEC)
  @Volatile private var metering = false
  private var meter: Thread? = null

  fun start() {
    try {
      recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
      recorder.setOutputFormat(MediaRecorder.OutputFormat.AAC_ADTS)
      recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
      recorder.setAudioChannels(1)
      recorder.setAudioSamplingRate(44100)
      recorder.setAudioEncodingBitRate(64000)
      recorder.setOutputFile(file.absolutePath)
      recorder.prepare()
      recorder.start()
    } catch (e: Throwable) {
      // Finding 12: a recorder that didn't start still holds the microphone and a native encoder until released
      runCatching { recorder.reset() }
      recorder.release()
      file.delete()
      throw e
    }
    startedAt = SystemClock.elapsedRealtime()
    // MediaRecorder only says "the loudest since you last asked", so it is asked every 20 ms, on time, here rather
    // than from the screen's slower and less regular tick
    metering = true
    meter = Thread({
      var next = SystemClock.elapsedRealtime()
      while (metering) {
        next += 1000L / LevelWindows.LEVELS_PER_SEC
        val wait = next - SystemClock.elapsedRealtime()
        if (wait > 0) runCatching { Thread.sleep(wait) }
        if (!metering) break
        windows.push(runCatching { recorder.maxAmplitude / 32767.0 }.getOrDefault(0.0))
      }
    }, "aquilla-meter").apply { start() }
  }

  private fun stopMeter() {
    metering = false
    meter?.join(200)
    meter = null
  }

  override fun takeLevel(): Double = windows.drain().maxOrNull() ?: 0.0

  override fun takeLevels(): DoubleArray = windows.drain()

  override fun elapsedSec(): Double = if (startedAt == 0L) 0.0 else (SystemClock.elapsedRealtime() - startedAt) / 1000.0

  override fun stop() {
    stopMeter()
    try {
      recorder.stop()
    } finally {
      recorder.release()
    }
  }

  override fun cancel() {
    stopMeter()
    runCatching { recorder.stop() }
    recorder.release()
    file.delete()
  }
}

/**
 * 16-bit 48 kHz mono WAV (the full-quality setting; matches the export spec). A background thread reads the
 * microphone in 40 ms buffers and appends them to the file. The header's sizes are rewritten about once a second,
 * so a recording cut off by the app being killed is still a whole, playable WAV (missing at most its last second).
 */
internal class WavRecorder(override val file: File) : Recorder {
  private val rate = 48000
  private val bufferBytes = max(AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), rate / 25 * 2)
  @SuppressLint("MissingPermission")
  private val record = AudioRecord(MediaRecorder.AudioSource.MIC, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufferBytes * 2)
  @Volatile private var running = false
  @Volatile private var level = 0
  private val windows = LevelWindows(rate)
  @Volatile private var bytesWritten = 0L
  private var thread: Thread? = null
  @Volatile private var failure: Throwable? = null

  fun start() {
    if (record.state != AudioRecord.STATE_INITIALIZED) {
      record.release()
      throw IllegalStateException("The microphone couldn't start")
    }
    // Finding 12: anything failing before the thread owns them closes the file and frees the microphone
    var out: RandomAccessFile? = null
    try {
      out = RandomAccessFile(file, "rw")
      out.setLength(0)
      writeHeader(out, 0)
      record.startRecording()
      if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) throw IllegalStateException("The microphone couldn't start")
    } catch (e: Throwable) {
      runCatching { out?.close() }
      runCatching { record.stop() }
      record.release()
      file.delete()
      throw e
    }
    val raf = out!!
    running = true
    thread = Thread({
      val buffer = ShortArray(bufferBytes / 2)
      val bytes = ByteArray(buffer.size * 2)
      var headerAt = 0L
      try {
        while (running) {
          val n = record.read(buffer, 0, buffer.size)
          if (n < 0) {
            if (running) throw IllegalStateException("The microphone stopped ($n)")
            break
          }
          if (n == 0) continue
          var peak = 0
          for (i in 0 until n) {
            val s = buffer[i].toInt()
            peak = max(peak, abs(s))
            bytes[i * 2] = (s and 0xff).toByte()
            bytes[i * 2 + 1] = ((s shr 8) and 0xff).toByte()
          }
          if (peak > level) level = peak
          windows.add(buffer, n)
          raf.write(bytes, 0, n * 2)
          bytesWritten += n * 2
          // About once a second: the header says how much is there, so the file is whole if the app is killed
          if (bytesWritten - headerAt >= rate * 2L) {
            writeHeader(raf, bytesWritten)
            raf.seek(HEADER + bytesWritten)
            headerAt = bytesWritten
          }
        }
        writeHeader(raf, bytesWritten)
      } catch (e: Throwable) {
        failure = e
        runCatching { writeHeader(raf, bytesWritten) }
      } finally {
        runCatching { raf.close() }
      }
    }, "aquilla-wav").apply { start() }
  }

  override fun takeLevel(): Double {
    val l = level
    level = 0
    return (l / 32767.0).coerceIn(0.0, 1.0)
  }

  override fun takeLevels(): DoubleArray = windows.drain()

  override fun elapsedSec(): Double = bytesWritten / 2.0 / rate

  override fun stop() {
    running = false
    runCatching { record.stop() }
    thread?.join(2000)
    record.release()
    failure?.let { throw it }
  }

  override fun cancel() {
    runCatching { stop() }
    file.delete()
  }

  private fun writeHeader(out: RandomAccessFile, dataBytes: Long) = writeWavHeader(out, rate, dataBytes)

  companion object {
    const val HEADER = 44L

    /** Sets a WAV's header sizes to what the file holds (a recording cut off between two header writes). */
    fun repairHeader(file: File) {
      if (!file.exists() || file.length() < HEADER) return
      RandomAccessFile(file, "rw").use { out ->
        val head = ByteArray(28)
        out.readFully(head)
        if (String(head, 0, 4) != "RIFF" || String(head, 8, 4) != "WAVE") return
        val rate = (head[24].toLong() and 0xff) or ((head[25].toLong() and 0xff) shl 8) or ((head[26].toLong() and 0xff) shl 16) or ((head[27].toLong() and 0xff) shl 24)
        val data = (out.length() - HEADER) and 1L.inv()
        writeWavHeader(out, rate.toInt(), data)
      }
    }

    fun writeWavHeader(out: RandomAccessFile, rate: Int, dataBytes: Long) {
      fun le32(v: Long) = byteArrayOf((v and 0xff).toByte(), ((v shr 8) and 0xff).toByte(), ((v shr 16) and 0xff).toByte(), ((v shr 24) and 0xff).toByte())
      fun le16(v: Int) = byteArrayOf((v and 0xff).toByte(), ((v shr 8) and 0xff).toByte())
      out.seek(0)
      out.write("RIFF".toByteArray())
      out.write(le32(36 + dataBytes))
      out.write("WAVEfmt ".toByteArray())
      out.write(le32(16))
      out.write(le16(1)) // PCM
      out.write(le16(1)) // mono
      out.write(le32(rate.toLong()))
      out.write(le32(rate * 2L)) // byte rate
      out.write(le16(2)) // block align
      out.write(le16(16))
      out.write("data".toByteArray())
      out.write(le32(dataBytes))
    }
  }
}
