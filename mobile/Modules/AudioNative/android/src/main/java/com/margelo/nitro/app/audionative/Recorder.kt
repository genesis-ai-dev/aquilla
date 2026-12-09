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
  fun elapsedSec(): Double
  /** Finishes the file. */
  fun stop()
  fun cancel()
}

/** AAC in an .m4a through MediaRecorder: about 0.5 MB a minute at 64 kbps mono. */
internal class CompressedRecorder(override val file: File) : Recorder {
  private val recorder: MediaRecorder = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(com.margelo.nitro.renderer.AndroidHost.context) else @Suppress("DEPRECATION") MediaRecorder()
  private var startedAt = 0L

  fun start() {
    recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
    recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
    recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
    recorder.setAudioChannels(1)
    recorder.setAudioSamplingRate(44100)
    recorder.setAudioEncodingBitRate(64000)
    recorder.setOutputFile(file.absolutePath)
    recorder.prepare()
    recorder.start()
    startedAt = SystemClock.elapsedRealtime()
  }

  override fun takeLevel(): Double = runCatching { recorder.maxAmplitude / 32767.0 }.getOrDefault(0.0).coerceIn(0.0, 1.0)

  override fun elapsedSec(): Double = if (startedAt == 0L) 0.0 else (SystemClock.elapsedRealtime() - startedAt) / 1000.0

  override fun stop() {
    try {
      recorder.stop()
    } finally {
      recorder.release()
    }
  }

  override fun cancel() {
    runCatching { recorder.stop() }
    recorder.release()
    file.delete()
  }
}

/**
 * 16-bit 48 kHz mono WAV (the full-quality setting; matches the export spec). A background thread reads the
 * microphone in 40 ms buffers and appends them to the file; the header's sizes are written on stop.
 */
internal class WavRecorder(override val file: File) : Recorder {
  private val rate = 48000
  private val bufferBytes = max(AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), rate / 25 * 2)
  @SuppressLint("MissingPermission")
  private val record = AudioRecord(MediaRecorder.AudioSource.MIC, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufferBytes * 2)
  @Volatile private var running = false
  @Volatile private var level = 0
  @Volatile private var bytesWritten = 0L
  private var thread: Thread? = null
  private var failure: Throwable? = null

  fun start() {
    if (record.state != AudioRecord.STATE_INITIALIZED) {
      record.release()
      throw IllegalStateException("The microphone couldn't start")
    }
    val out = RandomAccessFile(file, "rw")
    out.setLength(0)
    out.write(ByteArray(44))
    record.startRecording()
    running = true
    thread = Thread({
      val buffer = ShortArray(bufferBytes / 2)
      val bytes = ByteArray(buffer.size * 2)
      try {
        while (running) {
          val n = record.read(buffer, 0, buffer.size)
          if (n <= 0) continue
          var peak = 0
          for (i in 0 until n) {
            val s = buffer[i].toInt()
            peak = max(peak, abs(s))
            bytes[i * 2] = (s and 0xff).toByte()
            bytes[i * 2 + 1] = ((s shr 8) and 0xff).toByte()
          }
          if (peak > level) level = peak
          out.write(bytes, 0, n * 2)
          bytesWritten += n * 2
        }
        writeHeader(out, bytesWritten)
      } catch (e: Throwable) {
        failure = e
      } finally {
        out.close()
      }
    }, "aquilla-wav").apply { start() }
  }

  override fun takeLevel(): Double {
    val l = level
    level = 0
    return (l / 32767.0).coerceIn(0.0, 1.0)
  }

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

  private fun writeHeader(out: RandomAccessFile, dataBytes: Long) {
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
