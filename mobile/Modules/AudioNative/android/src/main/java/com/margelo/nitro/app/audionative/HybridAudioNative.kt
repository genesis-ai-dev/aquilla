package com.margelo.nitro.app.audionative

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import androidx.core.content.ContextCompat
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import java.io.File
import java.util.concurrent.Executors

// The phone's audio (Modules/AudioNative). Calls arrive on the main Looper; file work (peaks, copying a picked file,
// finishing a recording) runs on one background thread of this module's own.
class HybridAudioNative : HybridAudioNativeSpec() {
  private val io = Executors.newSingleThreadExecutor { Thread(it, "aquilla-audio-io") }
  /** Uploads get their own thread, so a slow network never holds up peaks or finishing a recording. */
  private val upload = Executors.newSingleThreadExecutor { Thread(it, "aquilla-audio-upload") }
  private val main = Handler(Looper.getMainLooper())
  private var recorder: Recorder? = null
  private val player = Player()

  // ---- Microphone

  private val prefs get() = AndroidHost.context.getSharedPreferences("aquilla.audio", Context.MODE_PRIVATE)

  override fun micAccess(): MicAccess {
    val context = AndroidHost.context
    if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_MICROPHONE)) return MicAccess.UNAVAILABLE
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) return MicAccess.GRANTED
    if (!prefs.getBoolean("asked", false)) return MicAccess.NOTASKED
    // After a "no", Android still shows its dialog while it would explain why; once it won't, only Settings can
    val activity = runCatching { AndroidHost.activity }.getOrNull() ?: return MicAccess.DENIED
    return if (activity.shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO)) MicAccess.DENIED else MicAccess.BLOCKED
  }

  override fun requestMicAccess(): Promise<MicAccess> {
    val now = micAccess()
    if (now == MicAccess.GRANTED || now == MicAccess.UNAVAILABLE || now == MicAccess.BLOCKED) return Promise.resolved(now)
    val promise = Promise<MicAccess>()
    HostFragment.run(AndroidHost.activity) { fragment ->
      fragment.job = HostFragment.Job.Microphone
      fragment.onMicrophone = { _ ->
        prefs.edit().putBoolean("asked", true).apply()
        promise.resolve(micAccess())
      }
    }
    return promise
  }

  // ---- Recording

  override fun startRecording(path: String, format: RecordFormat): Promise<Unit> {
    if (recorder != null) return Promise.rejected(IllegalStateException("Already recording"))
    if (micAccess() != MicAccess.GRANTED) return Promise.rejected(SecurityException("The microphone isn't allowed"))
    return try {
      val file = File(path).apply { parentFile?.mkdirs() }
      recorder = when (format) {
        RecordFormat.WAV -> WavRecorder(file).apply { start() }
        RecordFormat.COMPRESSED -> CompressedRecorder(file).apply { start() }
      }
      Promise.resolved(Unit)
    } catch (e: Throwable) {
      recorder = null
      Promise.rejected(e)
    }
  }

  override fun recordingLevel(): Double = recorder?.takeLevel() ?: 0.0

  override fun recordingElapsed(): Double = recorder?.elapsedSec() ?: 0.0

  override fun stopRecording(): Promise<RecordingResult> {
    val r = recorder ?: return Promise.rejected(IllegalStateException("Not recording"))
    recorder = null
    val elapsed = r.elapsedSec()
    return Promise.parallel(io) {
      r.stop()
      val measured = runCatching { Peaks.durationMs(r.file.absolutePath) / 1000.0 }.getOrDefault(0.0)
      RecordingResult(r.file.absolutePath, if (measured > 0) measured else elapsed, r.file.length().toDouble())
    }
  }

  override fun cancelRecording() {
    val r = recorder ?: return
    recorder = null
    io.execute { r.cancel() }
  }

  // ---- Playback

  override fun play(source: String, fromSec: Double, toSec: Double, rate: Double): Promise<Unit> {
    val promise = Promise<Unit>()
    player.play(source, fromSec, toSec, rate) { error -> if (error == null) promise.resolve(Unit) else promise.reject(error) }
    return promise
  }

  override fun pause() = player.pause()

  override fun resume() = player.resume()

  override fun seek(positionSec: Double) = player.seek(positionSec)

  override fun setRate(rate: Double) = player.setRate(rate)

  override fun setEdits(skipFromSec: Double, skipToSec: Double, gainDb: Double, fadeInSec: Double, fadeOutSec: Double) =
    player.setEdits(skipFromSec, skipToSec, gainDb, fadeInSec, fadeOutSec)

  override fun stop() = player.release()

  override fun playbackState(): PlaybackState {
    val s = player.state()
    return PlaybackState(s[0], s[1], s[2] > 0, s[3] > 0)
  }

  override fun setOnPlaybackEnded(callback: Callback<(failed: Boolean) -> Unit>?) {
    player.onEnded = callback?.let { cb -> { failed: Boolean -> cb.callAndForget(failed) } }
  }

  // ---- Files

  override fun recordingsDir(): String = File(AndroidHost.context.filesDir, "takes").apply { mkdirs() }.absolutePath

  override fun peaks(path: String, count: Double): Promise<DoubleArray> = Promise.parallel(io) { Peaks.read(path, count.toInt().coerceIn(1, 4000)) }

  override fun duration(path: String): Promise<Double> = Promise.parallel(io) { Peaks.durationMs(path) / 1000.0 }

  override fun fileSize(path: String): Double = File(path).length().toDouble()

  override fun deleteFile(path: String): Boolean = File(path).delete()

  override fun freeSpace(): Double = File(recordingsDir()).usableSpace.toDouble()

  override fun pickAudioFile(): Promise<String> {
    val promise = Promise<String>()
    HostFragment.run(AndroidHost.activity) { fragment ->
      fragment.job = HostFragment.Job.AudioFile
      fragment.onFile = { uri ->
        if (uri == null) {
          promise.resolve("")
        } else {
          io.execute {
            try {
              val resolver = AndroidHost.context.contentResolver
              val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null } ?: "upload"
              val safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_")
              val target = File(recordingsDir(), "upload-${System.currentTimeMillis()}-$safe")
              resolver.openInputStream(uri).use { input ->
                requireNotNull(input) { "That file couldn't be opened" }
                target.outputStream().use { output -> input.copyTo(output, 64 * 1024) }
              }
              promise.resolve(target.absolutePath)
            } catch (e: Throwable) {
              promise.reject(e)
            }
          }
        }
      }
    }
    return promise
  }

  override fun pickAudioFiles(): Promise<Array<PickedAudio>> {
    val promise = Promise<Array<PickedAudio>>()
    HostFragment.run(AndroidHost.activity) { fragment ->
      fragment.job = HostFragment.Job.AudioFiles
      fragment.onFiles = { uris ->
        io.execute {
          try {
            val resolver = AndroidHost.context.contentResolver
            val out = uris.mapIndexed { i, uri ->
              val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null } ?: "recording-${i + 1}"
              val safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_")
              val target = File(recordingsDir(), "import-${System.currentTimeMillis()}-$i-$safe")
              resolver.openInputStream(uri).use { input ->
                requireNotNull(input) { "That file couldn't be opened" }
                target.outputStream().use { output -> input.copyTo(output, 64 * 1024) }
              }
              PickedAudio(name, target.absolutePath)
            }
            promise.resolve(out.toTypedArray())
          } catch (e: Throwable) {
            promise.reject(e)
          }
        }
      }
    }
    return promise
  }

  // ---- Sending

  override fun uploadFile(url: String, path: String, contentType: String, authorization: String): Promise<UploadResult> =
    Promise.parallel(upload) {
      val file = File(path)
      if (!file.exists()) return@parallel UploadResult(0.0, "The recording's file is missing on this phone")
      var conn: java.net.HttpURLConnection? = null
      try {
        conn = (java.net.URL(url).openConnection() as java.net.HttpURLConnection).apply {
          requestMethod = "PUT"
          doOutput = true
          connectTimeout = 20_000
          readTimeout = 120_000
          setFixedLengthStreamingMode(file.length())
          setRequestProperty("Content-Type", contentType)
          if (authorization.isNotEmpty()) setRequestProperty("Authorization", authorization)
        }
        file.inputStream().use { input -> conn.outputStream.use { out -> input.copyTo(out, 64 * 1024) } }
        val status = conn.responseCode
        val stream = if (status in 200..299) conn.inputStream else conn.errorStream
        val body = stream?.bufferedReader()?.use { it.readText() }?.take(2000) ?: ""
        UploadResult(status.toDouble(), body)
      } catch (e: Throwable) {
        UploadResult(0.0, e.message ?: "No connection")
      } finally {
        conn?.disconnect()
      }
    }

  companion object : HybridAudioNativeSpec.Companion {
    override fun constructor() = HybridAudioNative()
  }
}
