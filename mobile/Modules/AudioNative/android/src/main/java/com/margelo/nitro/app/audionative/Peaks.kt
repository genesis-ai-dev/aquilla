package com.margelo.nitro.app.audionative

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.max

/**
 * Waveform peaks for a whole file, decoded a few kilobytes at a time (q236: a long recording is never decoded
 * whole into memory). Each decoded buffer is folded into its bucket by its timestamp and then dropped, so memory
 * stays the same for a 10-second take and a 2-hour reading.
 */
internal object Peaks {
  fun read(path: String, count: Int): DoubleArray {
    val out = DoubleArray(count)
    val extractor = MediaExtractor()
    try {
      extractor.setDataSource(path)
      val track = (0 until extractor.trackCount).firstOrNull { extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true }
        ?: throw IllegalArgumentException("No audio in this file")
      extractor.selectTrack(track)
      val format = extractor.getTrackFormat(track)
      val mime = format.getString(MediaFormat.KEY_MIME)!!
      val durationUs = if (format.containsKey(MediaFormat.KEY_DURATION)) format.getLong(MediaFormat.KEY_DURATION) else durationMs(path) * 1000
      if (durationUs <= 0) throw IllegalArgumentException("Unknown length")
      val codec = MediaCodec.createDecoderByType(mime)
      try {
        codec.configure(format, null, null, 0)
        codec.start()
        val info = MediaCodec.BufferInfo()
        var inputDone = false
        var outputDone = false
        var isFloat = false
        while (!outputDone) {
          if (!inputDone) {
            val inIndex = codec.dequeueInputBuffer(10_000)
            if (inIndex >= 0) {
              val buffer = codec.getInputBuffer(inIndex)!!
              val size = extractor.readSampleData(buffer, 0)
              if (size < 0) {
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
            val f = codec.outputFormat
            isFloat = f.containsKey(MediaFormat.KEY_PCM_ENCODING) && f.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT
          } else if (outIndex >= 0) {
            val buffer = codec.getOutputBuffer(outIndex)
            if (buffer != null && info.size > 0) {
              buffer.position(info.offset)
              buffer.limit(info.offset + info.size)
              buffer.order(ByteOrder.LITTLE_ENDIAN)
              var peak = 0.0
              if (isFloat) {
                val floats = buffer.asFloatBuffer()
                while (floats.hasRemaining()) peak = max(peak, abs(floats.get().toDouble()))
              } else {
                val shorts = buffer.asShortBuffer()
                while (shorts.hasRemaining()) peak = max(peak, abs(shorts.get().toDouble()) / 32768.0)
              }
              val bucket = ((info.presentationTimeUs.toDouble() / durationUs) * count).toInt().coerceIn(0, count - 1)
              out[bucket] = max(out[bucket], peak.coerceAtMost(1.0))
            }
            codec.releaseOutputBuffer(outIndex, false)
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
          }
        }
      } finally {
        runCatching { codec.stop() }
        codec.release()
      }
    } finally {
      extractor.release()
    }
    // A bucket no buffer landed in (a very short file split into many buckets) takes its neighbour's level
    for (i in 1 until count) if (out[i] == 0.0) out[i] = out[i - 1] * 0.9
    return out
  }

  fun durationMs(path: String): Long {
    val retriever = MediaMetadataRetriever()
    return try {
      retriever.setDataSource(path)
      retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
    } finally {
      retriever.release()
    }
  }
}
