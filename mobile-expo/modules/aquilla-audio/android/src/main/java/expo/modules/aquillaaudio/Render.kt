package expo.modules.aquillaaudio

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * One mono 16-bit WAV made from parts of other recordings, one after another: each part is a file (or an http(s)
 * URL) from `fromSec` to `toSec` (toSec <= 0 = its end). Used for transcription (16 kHz windows, what the server's
 * speech recognition takes) and for recording over the middle of a take (the take's start, the new recording, the
 * take's end). Decoded a buffer at a time and written straight out, so a long take never sits in memory whole.
 */
internal object Render {
  data class Part(val source: String, val fromSec: Double, val toSec: Double)

  /** Returns the seconds written. */
  fun wav(parts: List<Part>, outRate: Int, outPath: String): Double {
    val out = File(outPath)
    out.parentFile?.mkdirs()
    var frames = 0L
    // A recording on the server is downloaded once (with timeouts), however many parts read it, and decoded from
    // that copy: MediaExtractor's own http reading has no timeout and reopens the stream per call
    val copies = HashMap<String, File>()
    try {
      BufferedOutputStream(FileOutputStream(out), 1 shl 16).use { stream ->
        stream.write(ByteArray(44)) // the header, filled in at the end
        for (p in parts) {
          val local = if (isRemote(p.source)) copies.getOrPut(p.source) { download(p.source) }.path else p.source
          frames += decodePart(p.copy(source = local), outRate, stream)
        }
      }
    } finally {
      for (f in copies.values) runCatching { f.delete() }
    }
    writeHeader(out, outRate, frames)
    return frames.toDouble() / outRate
  }

  private fun isRemote(s: String): Boolean {
    val l = s.lowercase()
    return l.startsWith("http://") || l.startsWith("https://")
  }

  /** The file at `url` in the app's cache (java.io.tmpdir), or an error: 20 s to connect, 60 s with no data. */
  private fun download(url: String): File {
    val file = File.createTempFile("render-", ".audio")
    var conn: java.net.HttpURLConnection? = null
    try {
      conn = (java.net.URL(url).openConnection() as java.net.HttpURLConnection).apply {
        connectTimeout = 20_000
        readTimeout = 60_000
      }
      val status = conn.responseCode
      if (status !in 200..299) throw java.io.IOException("The server answered $status")
      conn.inputStream.use { input -> FileOutputStream(file).use { o -> input.copyTo(o, 64 * 1024) } }
      return file
    } catch (e: Throwable) {
      file.delete()
      throw e
    } finally {
      conn?.disconnect()
    }
  }

  private fun decodePart(p: Part, outRate: Int, stream: BufferedOutputStream): Long {
    val extractor = MediaExtractor()
    try {
      extractor.setDataSource(p.source)
      val track = (0 until extractor.trackCount).firstOrNull { extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true }
        ?: throw IllegalArgumentException("No audio in this file")
      extractor.selectTrack(track)
      val format = extractor.getTrackFormat(track)
      val fromUs = (p.fromSec * 1_000_000).toLong().coerceAtLeast(0)
      val toUs = if (p.toSec > 0) (p.toSec * 1_000_000).toLong() else Long.MAX_VALUE
      if (fromUs > 0) extractor.seekTo(fromUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
      var rate = format.intOr(MediaFormat.KEY_SAMPLE_RATE, 48000)
      var channels = format.intOr(MediaFormat.KEY_CHANNEL_COUNT, 1)
      var isFloat = false
      fun takeFormat(f: MediaFormat) {
        rate = f.intOr(MediaFormat.KEY_SAMPLE_RATE, rate)
        channels = f.intOr(MediaFormat.KEY_CHANNEL_COUNT, channels).coerceAtLeast(1)
        isFloat = f.intOr(MediaFormat.KEY_PCM_ENCODING, AudioFormat.ENCODING_PCM_16BIT) == AudioFormat.ENCODING_PCM_FLOAT
      }
      val codec = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!)
      // Linear resampling: where the next output sample falls on the input clock, carried across buffers
      var nextOut = 0.0
      var prev = 0f
      var inIndexTotal = 0L
      var written = 0L
      val bytes = ByteBuffer.allocate(8192).order(ByteOrder.LITTLE_ENDIAN)
      fun emit(sample: Float) {
        val v = (sample.coerceIn(-1f, 1f) * 32767f).toInt().toShort()
        if (bytes.remaining() < 2) {
          stream.write(bytes.array(), 0, bytes.position())
          bytes.clear()
        }
        bytes.putShort(v)
        written++
      }
      try {
        codec.configure(format, null, null, 0)
        codec.start()
        takeFormat(codec.outputFormat)
        val info = MediaCodec.BufferInfo()
        var inputDone = false
        var outputDone = false
        var started = false
        while (!outputDone) {
          if (!inputDone) {
            val inIndex = codec.dequeueInputBuffer(10_000)
            if (inIndex >= 0) {
              val buffer = codec.getInputBuffer(inIndex)!!
              val size = extractor.readSampleData(buffer, 0)
              if (size < 0 || extractor.sampleTime > toUs) {
                codec.queueInputBuffer(inIndex, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                inputDone = true
              } else {
                codec.queueInputBuffer(inIndex, 0, size, extractor.sampleTime, 0)
                extractor.advance()
              }
            }
          }
          val outIndex = codec.dequeueOutputBuffer(info, 10_000)
          if (outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
            takeFormat(codec.outputFormat)
          } else if (outIndex >= 0) {
            val buffer = codec.getOutputBuffer(outIndex)
            if (buffer != null && info.size > 0) {
              buffer.position(info.offset)
              buffer.limit(info.offset + info.size)
              val data = buffer.slice().order(ByteOrder.LITTLE_ENDIAN)
              val frameCount = if (isFloat) info.size / 4 / channels else info.size / 2 / channels
              val step = rate.toDouble() / outRate
              for (i in 0 until frameCount) {
                val atUs = info.presentationTimeUs + i * 1_000_000L / rate
                if (atUs < fromUs || atUs > toUs) continue
                var sum = 0f
                for (c in 0 until channels) {
                  val idx = i * channels + c
                  sum += if (isFloat) data.getFloat(idx * 4) else data.getShort(idx * 2) / 32768f
                }
                val s = sum / channels
                if (!started) {
                  started = true
                  prev = s
                  inIndexTotal = 0
                  nextOut = 0.0
                }
                // input sample number inIndexTotal sits at s; emit every output sample that falls in (prev, s]
                while (nextOut <= inIndexTotal) {
                  val frac = (nextOut - (inIndexTotal - 1)).toFloat().coerceIn(0f, 1f)
                  emit(prev + (s - prev) * frac)
                  nextOut += step
                }
                prev = s
                inIndexTotal++
              }
            }
            codec.releaseOutputBuffer(outIndex, false)
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
          }
        }
      } finally {
        runCatching { codec.stop() }
        codec.release()
      }
      if (bytes.position() > 0) stream.write(bytes.array(), 0, bytes.position())
      return written
    } finally {
      extractor.release()
    }
  }

  private fun writeHeader(file: File, rate: Int, frames: Long) {
    val dataBytes = frames * 2
    val h = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
    h.put("RIFF".toByteArray()); h.putInt((36 + dataBytes).toInt()); h.put("WAVE".toByteArray())
    h.put("fmt ".toByteArray()); h.putInt(16); h.putShort(1); h.putShort(1); h.putInt(rate); h.putInt(rate * 2); h.putShort(2); h.putShort(16)
    h.put("data".toByteArray()); h.putInt(dataBytes.toInt())
    RandomAccessFile(file, "rw").use { it.seek(0); it.write(h.array()) }
  }

  private fun MediaFormat.intOr(key: String, fallback: Int): Int = if (containsKey(key)) runCatching { getInteger(key) }.getOrDefault(fallback) else fallback
}
