package com.margelo.nitro.app.audionative

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import java.nio.ByteOrder

/**
 * Waveform peaks for a whole file, decoded a few kilobytes at a time (q236: a long recording is never decoded
 * whole into memory). Each decoded buffer is folded sample by sample into the levels its samples' times fall in
 * (PeakFold) and then dropped, so memory stays the same for a 10-second take and a 2-hour reading.
 */
internal object Peaks {
  fun read(path: String, count: Int): DoubleArray {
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
      val fold = PeakFold(count, durationUs)
      // what the decoder hands back: its own rate, channel count and sample type (a mono AAC can come out as stereo)
      var rate = format.intOr(MediaFormat.KEY_SAMPLE_RATE, 48000)
      var channels = format.intOr(MediaFormat.KEY_CHANNEL_COUNT, 1)
      var isFloat = format.intOr(MediaFormat.KEY_PCM_ENCODING, AudioFormat.ENCODING_PCM_16BIT) == AudioFormat.ENCODING_PCM_FLOAT
      var formatRead = false
      fun takeFormat(f: MediaFormat) {
        rate = f.intOr(MediaFormat.KEY_SAMPLE_RATE, rate)
        channels = f.intOr(MediaFormat.KEY_CHANNEL_COUNT, channels)
        isFloat = f.intOr(MediaFormat.KEY_PCM_ENCODING, AudioFormat.ENCODING_PCM_16BIT) == AudioFormat.ENCODING_PCM_FLOAT
        formatRead = true
      }
      val codec = MediaCodec.createDecoderByType(mime)
      try {
        codec.configure(format, null, null, 0)
        codec.start()
        val info = MediaCodec.BufferInfo()
        var inputDone = false
        var outputDone = false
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
            takeFormat(codec.outputFormat)
          } else if (outIndex >= 0) {
            if (!formatRead) runCatching { takeFormat(codec.getOutputFormat(outIndex)) }
            val buffer = codec.getOutputBuffer(outIndex)
            if (buffer != null && info.size > 0) {
              buffer.position(info.offset)
              buffer.limit(info.offset + info.size)
              buffer.order(ByteOrder.LITTLE_ENDIAN)
              if (isFloat) fold.addFloat(buffer.slice().order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer(), info.presentationTimeUs, rate, channels)
              else fold.addPcm16(buffer.slice().order(ByteOrder.LITTLE_ENDIAN).asShortBuffer(), info.presentationTimeUs, rate, channels)
            }
            codec.releaseOutputBuffer(outIndex, false)
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
          }
        }
      } finally {
        runCatching { codec.stop() }
        codec.release()
      }
      return fold.finish()
    } finally {
      extractor.release()
    }
  }

  private fun MediaFormat.intOr(key: String, fallback: Int): Int = if (containsKey(key)) runCatching { getInteger(key) }.getOrDefault(fallback) else fallback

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
