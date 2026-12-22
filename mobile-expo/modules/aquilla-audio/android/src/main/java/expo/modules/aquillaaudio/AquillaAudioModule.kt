package expo.modules.aquillaaudio

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.OpenableColumns
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

// The phone's audio, ported from the NitroUI app's Modules/AudioNative (HybridAudioNative.kt): the microphone, one
// player, waveform peaks and streamed uploads. Only the glue changed (Expo Modules instead of Nitro); the recorders,
// the player, the peaks reader and the recording service are the same files. File work (peaks, copying a picked
// file) runs on one background thread; finishing a recording has its own, so Stop never waits behind a long file's
// peaks; uploads have a third.
class AquillaAudioModule : Module() {
  private val io = Executors.newSingleThreadExecutor { Thread(it, "aquilla-audio-io") }
  private val finishing = Executors.newSingleThreadExecutor { Thread(it, "aquilla-audio-stop") }
  private val upload = Executors.newSingleThreadExecutor { Thread(it, "aquilla-audio-upload") }
  @Volatile private var recorder: Recorder? = null
  /** Stops still finishing their file: their take isn't an orphan yet, whatever the saved note says. */
  private val pendingStops = java.util.concurrent.atomic.AtomicInteger(0)
  private val player = Player()

  private val context: Context get() = AudioHost.context
  private val prefs get() = context.getSharedPreferences("aquilla.audio", Context.MODE_PRIVATE)
  private val activity: FragmentActivity? get() = appContext.currentActivity as? FragmentActivity

  private fun parallel(on: ExecutorService, promise: Promise, work: () -> Any?) {
    on.execute {
      try {
        promise.resolve(work())
      } catch (e: Throwable) {
        promise.reject("ERR_AQUILLA_AUDIO", e.message ?: e.toString(), e)
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("AquillaAudio")
    Events("onPlaybackEnded")

    OnCreate {
      AudioHost.context = requireNotNull(appContext.reactContext).applicationContext
      player.onEnded = { failed -> sendEvent("onPlaybackEnded", mapOf("failed" to failed)) }
    }

    OnDestroy {
      player.onEnded = null
      player.release()
    }

    // ---- Microphone

    Function("micAccess") { micAccess() }

    AsyncFunction("requestMicAccess") { promise: Promise ->
      val now = micAccess()
      val a = activity
      if (now == GRANTED || now == UNAVAILABLE || now == BLOCKED || a == null) {
        promise.resolve(now)
        return@AsyncFunction
      }
      HostFragment.run(a) { fragment ->
        fragment.job = HostFragment.Job.Microphone
        fragment.onMicrophone = { _ ->
          prefs.edit().putBoolean("asked", true).apply()
          promise.resolve(micAccess())
        }
      }
    }.runOnQueue(Queues.MAIN)

    // ---- Recording

    AsyncFunction("startRecording") { path: String, format: String ->
      if (recorder != null) throw IllegalStateException("Already recording")
      if (micAccess() != GRANTED) throw SecurityException("The microphone isn't allowed")
      val wav = format == "wav"
      try {
        val file = File(path).apply { parentFile?.mkdirs() }
        recorder = if (wav) WavRecorder(file).apply { start() } else CompressedRecorder(file).apply { start() }
        noteRecording(file, wav)
        // keeps the microphone on with the screen off; started now, while the app is on screen
        RecordingService.start(context)
      } catch (e: Throwable) {
        recorder = null
        throw e
      }
      Unit
    }

    Function("recordingLevel") { recorder?.takeLevel() ?: 0.0 }

    Function("recordingLevels") { (recorder?.takeLevels() ?: DoubleArray(0)).toList() }

    Function("recordingElapsed") { recorder?.elapsedSec() ?: 0.0 }

    AsyncFunction("stopRecording") { promise: Promise ->
      val r = recorder
      if (r == null) {
        promise.reject("ERR_NOT_RECORDING", "Not recording", null)
        return@AsyncFunction
      }
      pendingStops.incrementAndGet()
      recorder = null
      RecordingService.stop(context)
      val elapsed = r.elapsedSec()
      parallel(finishing, promise) {
        try {
          r.stop()
          // a stop that failed leaves the note, so the file comes back as an orphan rather than being lost
          forgetRecording(r.file)
          val measured = runCatching { Peaks.durationMs(r.file.absolutePath) / 1000.0 }.getOrDefault(0.0)
          mapOf("path" to r.file.absolutePath, "durationSec" to (if (measured > 0) measured else elapsed), "sizeBytes" to r.file.length().toDouble())
        } finally {
          pendingStops.decrementAndGet()
        }
      }
    }

    Function("cancelRecording") {
      val r = recorder
      if (r != null) {
        recorder = null
        RecordingService.stop(context)
        forgetRecording(r.file)
        finishing.execute { r.cancel() }
      }
    }

    Function("orphanRecording") { orphanRecording() }

    Function("clearOrphanRecording") { clearOrphanRecording() }

    // ---- Playback

    AsyncFunction("play") { source: String, fromSec: Double, toSec: Double, rate: Double, promise: Promise ->
      player.play(source, fromSec, toSec, rate) { error ->
        if (error == null) promise.resolve(null) else promise.reject("ERR_PLAY", error.message ?: "Couldn't play that", error)
      }
    }

    Function("pause") { player.pause() }
    Function("resume") { player.resume() }
    Function("seek") { positionSec: Double -> player.seek(positionSec) }
    Function("setRate") { rate: Double -> player.setRate(rate) }
    Function("setEdits") { skipFromSec: Double, skipToSec: Double, gainDb: Double, fadeInSec: Double, fadeOutSec: Double ->
      player.setEdits(skipFromSec, skipToSec, gainDb, fadeInSec, fadeOutSec)
    }
    Function("stop") { player.release() }
    Function("playbackState") {
      val s = player.state()
      mapOf("positionSec" to s[0], "durationSec" to s[1], "isPlaying" to (s[2] > 0), "isBuffering" to (s[3] > 0))
    }

    // ---- Files

    Function("recordingsDir") { recordingsDir() }

    AsyncFunction("peaks") { path: String, count: Double, promise: Promise ->
      parallel(io, promise) { Peaks.read(path, count.toInt().coerceIn(1, 4000)).toList() }
    }

    AsyncFunction("renderWav") { partsJson: String, rate: Double, outPath: String, promise: Promise ->
      parallel(io, promise) {
        val arr = org.json.JSONArray(partsJson)
        val parts = (0 until arr.length()).map {
          val o = arr.getJSONObject(it)
          Render.Part(o.getString("source"), o.optDouble("fromSec", 0.0), o.optDouble("toSec", 0.0))
        }
        Render.wav(parts, rate.toInt().coerceIn(8000, 48000), outPath)
      }
    }

    AsyncFunction("duration") { path: String, promise: Promise ->
      parallel(io, promise) { Peaks.durationMs(path) / 1000.0 }
    }

    Function("fileSize") { path: String -> File(path).length().toDouble() }
    Function("deleteFile") { path: String -> File(path).delete() }
    Function("listFiles") { dir: String -> File(dir).listFiles()?.filter { it.isFile }?.map { it.absolutePath } ?: emptyList() }
    Function("freeSpace") { File(recordingsDir()).usableSpace.toDouble() }

    AsyncFunction("pickAudioFile") { promise: Promise ->
      val a = activity
      if (a == null) {
        promise.resolve("")
        return@AsyncFunction
      }
      HostFragment.run(a) { fragment ->
        fragment.job = HostFragment.Job.AudioFile
        fragment.onFile = { uri ->
          if (uri == null) {
            promise.resolve("")
          } else {
            parallel(io, promise) {
              val resolver = context.contentResolver
              val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null } ?: "upload"
              val safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_")
              val target = File(recordingsDir(), "upload-${System.currentTimeMillis()}-$safe")
              resolver.openInputStream(uri).use { input ->
                requireNotNull(input) { "That file couldn't be opened" }
                target.outputStream().use { output -> input.copyTo(output, 64 * 1024) }
              }
              target.absolutePath
            }
          }
        }
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("pickAudioFiles") { promise: Promise ->
      val a = activity
      if (a == null) {
        promise.resolve(emptyList<Any>())
        return@AsyncFunction
      }
      HostFragment.run(a) { fragment ->
        fragment.job = HostFragment.Job.AudioFiles
        fragment.onFiles = { uris ->
          parallel(io, promise) {
            val resolver = context.contentResolver
            uris.mapIndexed { i, uri ->
              val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null } ?: "recording-${i + 1}"
              val safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_")
              val target = File(recordingsDir(), "import-${System.currentTimeMillis()}-$i-$safe")
              resolver.openInputStream(uri).use { input ->
                requireNotNull(input) { "That file couldn't be opened" }
                target.outputStream().use { output -> input.copyTo(output, 64 * 1024) }
              }
              mapOf("name" to name, "path" to target.absolutePath)
            }
          }
        }
      }
    }.runOnQueue(Queues.MAIN)

    // ---- Sending

    AsyncFunction("uploadFile") { url: String, path: String, contentType: String, authorization: String, promise: Promise ->
      parallel(upload, promise) { uploadFile(url, path, contentType, authorization) }
    }

    // Eight arguments is the most an Expo function takes with a promise left out: the part is sent on the upload
    // thread (one upload at a time, as before) while this call waits for it
    AsyncFunction("uploadFilePart") { url: String, method: String, path: String, offset: Double, length: Double, contentType: String, authorization: String, headersJson: String ->
      upload.submit<Map<String, Any>> { uploadFilePart(url, method, path, offset, length, contentType, authorization, headersJson) }.get()
    }

    // ---- The waveform, the timeline and the film (MediaNative)

    View(WaveformView::class) {
      Name("AquillaWaveformView")
      Prop("peaks") { v: WaveformView, x: DoubleArray? -> v.wave.peaks = FloatArray(x?.size ?: 0) { x!![it].toFloat() }; v.wave.invalidate() }
      Prop("extent") { v: WaveformView, x: Double? -> v.wave.extent = (x ?: 1.0).toFloat(); v.wave.invalidate() }
      Prop("color") { v: WaveformView, x: String? -> v.wave.color = parseColor(x, v.wave.color); v.wave.invalidate() }
      Prop("progress") { v: WaveformView, x: Double? -> v.wave.progress = (x ?: -1.0).toFloat(); v.wave.invalidate() }
      Prop("dimFrom") { v: WaveformView, x: Double? -> v.wave.dimFrom = (x ?: 0.0).toFloat(); v.wave.invalidate() }
      Prop("dimTo") { v: WaveformView, x: Double? -> v.wave.dimTo = (x ?: 1.0).toFloat(); v.wave.invalidate() }
      Prop("head") { v: WaveformView, x: Double? -> v.wave.head = (x ?: -1.0).toFloat(); v.wave.invalidate() }
      Prop("headColor") { v: WaveformView, x: String? -> v.wave.headColor = parseColor(x, v.wave.headColor); v.wave.invalidate() }
    }

    View(TimelineView::class) {
      Name("AquillaTimelineView")
      Events("onTouch", "onScrub", "onTap", "onEdit", "onZoom")
      Prop("model") { v: TimelineView, x: String? -> v.setModel(x ?: "") }
      Prop("clock") { v: TimelineView, x: Clock? -> if (x != null) v.canvas.sync(x.position, x.playing, x.rate) }
      Prop("zoom") { v: TimelineView, x: Double? -> if (x != null && x > 0) v.canvas.setZoom(x) }
      Prop("selectedId") { v: TimelineView, x: String? -> v.canvas.select(x ?: "") }
    }

    View(FilmView::class) {
      Name("AquillaFilmView")
      Events("onReady")
      Prop("source") { v: FilmView, x: String? -> v.box.source = x ?: "" }
      Prop("poster") { v: FilmView, x: String? -> v.box.poster = x ?: "" }
      Prop("loaded") { v: FilmView, x: Boolean? -> v.box.loaded = x ?: false }
      Prop("muted") { v: FilmView, x: Boolean? -> v.box.muted = x ?: false }
      Prop("clock") { v: FilmView, x: Clock? -> if (x != null) v.box.follow(x.position, x.playing, x.rate) }
    }
  }

  // ---- Microphone

  private fun micAccess(): String {
    if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_MICROPHONE)) return UNAVAILABLE
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) return GRANTED
    if (!prefs.getBoolean("asked", false)) return NOT_ASKED
    // after a "no", Android still shows its dialog while it would explain why; once it won't, only Settings can
    val a = activity ?: return DENIED
    return if (a.shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO)) DENIED else BLOCKED
  }

  // ---- A recording the app didn't live to finish (killed, or the phone died). The note is written before the
  // recording is reported started (commit, not apply) and removed when it is stopped or thrown away.

  private fun noteRecording(file: File, wav: Boolean) {
    val edit = prefs.edit()
    // a note still here from a process that died is an orphan: keep it apart, so a new recording doesn't overwrite it
    prefs.getString(NOTE, null)?.let { old -> if (prefs.getString(ORPHAN, null) == null) edit.putString(ORPHAN, old) }
    val note = org.json.JSONObject()
      .put("path", file.absolutePath)
      .put("format", if (wav) "wav" else "compressed")
      .put("startedAt", System.currentTimeMillis())
    edit.putString(NOTE, note.toString()).commit()
  }

  private fun forgetRecording(file: File) {
    val note = prefs.getString(NOTE, null) ?: return
    val path = runCatching { org.json.JSONObject(note).getString("path") }.getOrNull()
    if (path == null || path == file.absolutePath) prefs.edit().remove(NOTE).commit()
  }

  private fun orphanRecording(): String {
    val saved = prefs.getString(ORPHAN, null)
      ?: prefs.getString(NOTE, null)?.takeIf { recorder == null && pendingStops.get() == 0 }
      ?: return ""
    return try {
      val note = org.json.JSONObject(saved)
      val file = File(note.getString("path"))
      if (!file.exists() || file.length() == 0L) {
        clearOrphanRecording()
        return ""
      }
      if (note.optString("format") == "wav") runCatching { WavRecorder.repairHeader(file) }
      note.put("sizeBytes", file.length()).toString()
    } catch (e: Throwable) {
      clearOrphanRecording()
      ""
    }
  }

  private fun clearOrphanRecording() {
    val edit = prefs.edit()
    if (prefs.contains(ORPHAN)) edit.remove(ORPHAN)
    else if (recorder == null && pendingStops.get() == 0) edit.remove(NOTE)
    edit.commit()
  }

  private fun recordingsDir(): String = File(context.filesDir, "takes").apply { mkdirs() }.absolutePath

  // ---- Sending

  private fun result(status: Int, body: String) = mapOf("status" to status.toDouble(), "body" to body)

  private fun uploadFile(url: String, path: String, contentType: String, authorization: String): Map<String, Any> {
    val file = File(path)
    // -1, not 0: a missing file is a refusal on the phone, not "no connection"
    if (!file.exists()) return result(-1, MISSING)
    var conn: java.net.HttpURLConnection? = null
    return try {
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
      result(status, stream?.bufferedReader()?.use { it.readText() }?.take(2000) ?: "")
    } catch (e: Throwable) {
      result(0, e.message ?: "No connection")
    } finally {
      conn?.disconnect()
    }
  }

  /** Bytes [offset, offset + length) of a file as one request's body (one part of a multipart upload), streamed. */
  private fun uploadFilePart(url: String, method: String, path: String, offset: Double, length: Double, contentType: String, authorization: String, headersJson: String): Map<String, Any> {
    val file = File(path)
    val from = offset.toLong()
    val count = length.toLong()
    if (!file.exists()) return result(-1, MISSING)
    if (from < 0 || count < 0 || from + count > file.length()) return result(-1, "The recording's file on this phone is shorter than the part asked for")
    var conn: java.net.HttpURLConnection? = null
    return try {
      conn = (java.net.URL(url).openConnection() as java.net.HttpURLConnection).apply {
        requestMethod = method.uppercase()
        doOutput = true
        connectTimeout = 20_000
        readTimeout = 120_000
        setFixedLengthStreamingMode(count)
        if (contentType.isNotEmpty()) setRequestProperty("Content-Type", contentType)
        if (authorization.isNotEmpty()) setRequestProperty("Authorization", authorization)
        if (headersJson.isNotBlank()) {
          val extra = org.json.JSONObject(headersJson)
          for (name in extra.keys()) setRequestProperty(name, extra.get(name).toString())
        }
      }
      java.io.RandomAccessFile(file, "r").use { input ->
        input.seek(from)
        conn.outputStream.use { out ->
          val buffer = ByteArray(64 * 1024)
          var left = count
          while (left > 0) {
            val n = input.read(buffer, 0, minOf(buffer.size.toLong(), left).toInt())
            if (n < 0) throw java.io.EOFException("The recording's file ended early")
            out.write(buffer, 0, n)
            left -= n
          }
        }
      }
      val status = conn.responseCode
      val stream = if (status in 200..299) conn.inputStream else conn.errorStream
      result(status, stream?.bufferedReader()?.use { it.readText() }?.take(2000) ?: "")
    } catch (e: org.json.JSONException) {
      result(-1, "The extra headers weren't a JSON object")
    } catch (e: Throwable) {
      result(0, e.message ?: "No connection")
    } finally {
      conn?.disconnect()
    }
  }

  companion object {
    private const val NOTE = "recording"
    private const val ORPHAN = "orphan"
    private const val MISSING = "The recording's file is missing on this phone"
    const val GRANTED = "granted"
    const val NOT_ASKED = "notAsked"
    const val DENIED = "denied"
    const val BLOCKED = "blocked"
    const val UNAVAILABLE = "unavailable"

    fun parseColor(s: String?, old: Int): Int = if (s == null) old else runCatching { android.graphics.Color.parseColor(s) }.getOrDefault(old)
  }
}
