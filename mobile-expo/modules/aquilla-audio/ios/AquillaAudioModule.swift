import ExpoModulesCore
import UIKit

// The phone's audio on iOS: the same calls as android/.../AquillaAudioModule.kt, so index.ts works unchanged. Only
// the glue is here (the Expo Modules DSL); the recorder, the player, the peaks reader, uploads, the picker and the
// views are plain AVFoundation/UIKit files beside it. File work (peaks, durations) runs on one background queue;
// finishing a recording has its own, so Stop never waits behind a long file's peaks; uploads have a third.
public final class AquillaAudioModule: Module {
  private let io = DispatchQueue(label: "aquilla-audio-io", qos: .userInitiated)
  private let finishing = DispatchQueue(label: "aquilla-audio-stop", qos: .userInitiated)
  private let upload = DispatchQueue(label: "aquilla-audio-upload", qos: .utility)
  private let state = NSLock()
  private var recorder: MicRecorder?
  /** Stops still finishing their file: their take isn't an orphan yet, whatever the saved note says. */
  private var pendingStops = 0
  private let player = Player()
  private let notes = RecordingNotes()

  private var busy: Bool {
    state.lock()
    defer { state.unlock() }
    return recorder != nil || pendingStops > 0
  }

  private func fail(_ code: String, _ error: Error) -> Exception {
    Exception(name: code, description: error.localizedDescription, code: code)
  }

  public func definition() -> ModuleDefinition {
    Name("AquillaAudio")
    Events("onPlaybackEnded")

    OnCreate { [weak self] in
      self?.player.onEnded = { [weak self] failed in
        self?.sendEvent("onPlaybackEnded", ["failed": failed])
      }
    }

    OnDestroy {
      self.player.onEnded = nil
      self.player.release()
    }

    // ---- Microphone

    Function("micAccess") { () -> String in
      AudioSession.micAccess()
    }

    AsyncFunction("requestMicAccess") { (promise: Promise) in
      AudioSession.requestMicAccess { answer in promise.resolve(answer) }
    }

    // ---- Recording

    AsyncFunction("startRecording") { (path: String, format: String) in
      self.state.lock()
      defer { self.state.unlock() }
      if self.recorder != nil { throw Exception(name: "ERR_RECORDING", description: "Already recording", code: "ERR_RECORDING") }
      if AudioSession.micAccess() != AudioSession.granted {
        throw Exception(name: "ERR_MIC", description: "The microphone isn't allowed", code: "ERR_MIC")
      }
      let wav = format == "wav"
      let r = MicRecorder(url: URL(fileURLWithPath: path), wav: wav)
      do {
        try r.start()
      } catch {
        throw self.fail("ERR_RECORDING", error)
      }
      self.recorder = r
      self.notes.noteRecording(path: r.url.path, wav: wav)
    }

    Function("recordingLevel") { () -> Double in
      self.currentRecorder()?.takeLevel() ?? 0
    }

    Function("recordingLevels") { () -> [Double] in
      self.currentRecorder()?.takeLevels() ?? []
    }

    Function("recordingElapsed") { () -> Double in
      self.currentRecorder()?.elapsedSec() ?? 0
    }

    AsyncFunction("stopRecording") { (promise: Promise) in
      self.state.lock()
      guard let r = self.recorder else {
        self.state.unlock()
        promise.reject("ERR_NOT_RECORDING", "Not recording")
        return
      }
      self.recorder = nil
      self.pendingStops += 1
      self.state.unlock()
      let elapsed = r.elapsedSec()
      self.finishing.async {
        defer {
          self.state.lock()
          self.pendingStops -= 1
          self.state.unlock()
        }
        do {
          try r.stop()
          // a stop that failed leaves the note, so the file comes back as an orphan rather than being lost
          self.notes.forgetRecording(path: r.url.path)
          let measured = Peaks.durationSec(r.url.path)
          promise.resolve([
            "path": r.url.path,
            "durationSec": measured > 0 ? measured : elapsed,
            "sizeBytes": Files.fileSize(r.url.path),
          ] as [String: Any])
        } catch {
          promise.reject(self.fail("ERR_AQUILLA_AUDIO", error))
        }
      }
    }

    Function("cancelRecording") {
      self.state.lock()
      let r = self.recorder
      self.recorder = nil
      self.state.unlock()
      if let r {
        self.notes.forgetRecording(path: r.url.path)
        self.finishing.async { r.cancel() }
      }
    }

    Function("orphanRecording") { () -> String in
      self.notes.orphanRecording(busy: self.busy)
    }

    Function("clearOrphanRecording") {
      self.notes.clearOrphanRecording(busy: self.busy)
    }

    // ---- Playback

    AsyncFunction("play") { (source: String, fromSec: Double, toSec: Double, rate: Double, promise: Promise) in
      self.player.play(source, fromSec: fromSec, toSec: toSec, rate: rate) { error in
        if let error {
          promise.reject("ERR_PLAY", error.localizedDescription)
        } else {
          promise.resolve()
        }
      }
    }

    Function("pause") { self.player.pause() }
    Function("resume") { self.player.resume() }
    Function("seek") { (positionSec: Double) in self.player.seek(positionSec) }
    Function("setRate") { (rate: Double) in self.player.setRate(rate) }
    Function("setEdits") { (skipFromSec: Double, skipToSec: Double, gainDb: Double, fadeInSec: Double, fadeOutSec: Double) in
      self.player.setEdits(skipFromSec: skipFromSec, skipToSec: skipToSec, gainDb: gainDb, fadeInSec: fadeInSec, fadeOutSec: fadeOutSec)
    }
    Function("stop") { self.player.release() }
    Function("playbackState") { () -> [String: Any] in
      let s = self.player.state()
      return ["positionSec": s[0], "durationSec": s[1], "isPlaying": s[2] > 0, "isBuffering": s[3] > 0]
    }

    // ---- Files

    Function("recordingsDir") { () -> String in
      Files.recordingsDir()
    }

    AsyncFunction("peaks") { (path: String, count: Double, promise: Promise) in
      self.io.async {
        do {
          promise.resolve(try Peaks.read(path, count: min(4000, max(1, Int(count)))))
        } catch {
          promise.reject(self.fail("ERR_AQUILLA_AUDIO", error))
        }
      }
    }

    AsyncFunction("renderWav") { (partsJson: String, rate: Double, outPath: String, promise: Promise) in
      self.io.async {
        do {
          let raw = (try JSONSerialization.jsonObject(with: Data(partsJson.utf8))) as? [[String: Any]] ?? []
          let parts = raw.map { Render.Part(source: $0["source"] as? String ?? "", fromSec: ($0["fromSec"] as? NSNumber)?.doubleValue ?? 0, toSec: ($0["toSec"] as? NSNumber)?.doubleValue ?? 0) }
          promise.resolve(try Render.wav(parts, rate: min(48000, max(8000, Int(rate))), outPath: outPath))
        } catch {
          promise.reject(self.fail("ERR_AQUILLA_AUDIO", error))
        }
      }
    }

    AsyncFunction("duration") { (path: String, promise: Promise) in
      self.io.async { promise.resolve(Peaks.durationSec(path)) }
    }

    Function("fileSize") { (path: String) -> Double in Files.fileSize(path) }
    Function("deleteFile") { (path: String) -> Bool in Files.deleteFile(path) }
    Function("listFiles") { (dir: String) -> [String] in Files.listFiles(dir) }
    Function("freeSpace") { () -> Double in Files.freeSpace() }

    AsyncFunction("pickAudioFile") { (promise: Promise) in
      guard let presenter = self.appContext?.utilities?.currentViewController() else {
        promise.resolve("")
        return
      }
      AudioPicker.pick(from: presenter, multiple: false) { result in
        switch result {
        case .success(let picked): promise.resolve(picked.first?.path ?? "")
        case .failure(let error): promise.reject(self.fail("ERR_AQUILLA_AUDIO", error))
        }
      }
    }.runOnQueue(.main)

    AsyncFunction("pickAudioFiles") { (promise: Promise) in
      guard let presenter = self.appContext?.utilities?.currentViewController() else {
        promise.resolve([[String: String]]())
        return
      }
      AudioPicker.pick(from: presenter, multiple: true) { result in
        switch result {
        case .success(let picked): promise.resolve(picked.map { ["name": $0.name, "path": $0.path] })
        case .failure(let error): promise.reject(self.fail("ERR_AQUILLA_AUDIO", error))
        }
      }
    }.runOnQueue(.main)

    // ---- Sending (one upload at a time, on the upload queue)

    AsyncFunction("uploadFile") { (url: String, path: String, contentType: String, authorization: String, promise: Promise) in
      self.upload.async {
        promise.resolve(Uploads.uploadFile(url: url, path: path, contentType: contentType, authorization: authorization))
      }
    }

    AsyncFunction("uploadFilePart") {
      (url: String, method: String, path: String, offset: Double, length: Double, contentType: String, authorization: String, headersJson: String, promise: Promise) in
      self.upload.async {
        promise.resolve(Uploads.uploadFilePart(
          url: url, method: method, path: path, offset: offset, length: length,
          contentType: contentType, authorization: authorization, headersJson: headersJson
        ))
      }
    }

    // ---- The waveform, the timeline and the film (MediaNative)

    View(AquillaWaveformView.self) {
      ViewName("AquillaWaveformView")
      Prop("peaks") { (v: AquillaWaveformView, x: [Double]?) in v.wave.peaks = (x ?? []).map { Float($0) } }
      Prop("extent") { (v: AquillaWaveformView, x: Double?) in v.wave.extent = CGFloat(x ?? 1) }
      Prop("color") { (v: AquillaWaveformView, x: String?) in
        if let c = WaveCanvas.parse(x) { v.wave.color = c }
      }
      Prop("progress") { (v: AquillaWaveformView, x: Double?) in v.wave.progress = CGFloat(x ?? -1) }
      Prop("dimFrom") { (v: AquillaWaveformView, x: Double?) in v.wave.dimFrom = CGFloat(x ?? 0) }
      Prop("dimTo") { (v: AquillaWaveformView, x: Double?) in v.wave.dimTo = CGFloat(x ?? 1) }
      Prop("head") { (v: AquillaWaveformView, x: Double?) in v.wave.head = CGFloat(x ?? -1) }
      Prop("headColor") { (v: AquillaWaveformView, x: String?) in
        if let c = WaveCanvas.parse(x) { v.wave.headColor = c }
      }
    }

    View(AquillaTimelineView.self) {
      ViewName("AquillaTimelineView")
      Events("onTouch", "onScrub", "onTap", "onEdit", "onZoom")
      Prop("model") { (v: AquillaTimelineView, x: String?) in v.setModel(x ?? "") }
      Prop("clock") { (v: AquillaTimelineView, x: AquillaClock?) in
        if let x { v.canvas.sync(sec: x.position, playing: x.playing, rate: x.rate) }
      }
      Prop("zoom") { (v: AquillaTimelineView, x: Double?) in
        if let x, x > 0 { v.canvas.setZoom(x) }
      }
      Prop("selectedId") { (v: AquillaTimelineView, x: String?) in v.canvas.select(x ?? "") }
    }

    View(AquillaFilmView.self) {
      ViewName("AquillaFilmView")
      Events("onReady")
      Prop("source") { (v: AquillaFilmView, x: String?) in v.box.source = x ?? "" }
      Prop("poster") { (v: AquillaFilmView, x: String?) in v.box.poster = x ?? "" }
      Prop("loaded") { (v: AquillaFilmView, x: Bool?) in v.box.loaded = x ?? false }
      Prop("muted") { (v: AquillaFilmView, x: Bool?) in v.box.muted = x ?? false }
      Prop("clock") { (v: AquillaFilmView, x: AquillaClock?) in
        if let x { v.box.follow(sec: x.position, playing: x.playing, rate: x.rate) }
      }
    }
  }

  private func currentRecorder() -> MicRecorder? {
    state.lock()
    defer { state.unlock() }
    return recorder
  }
}

/** The app's one clock, as the timeline and the film follow it (index.ts Clock). */
struct AquillaClock: Record {
  @Field var position: Double = 0
  @Field var playing: Bool = false
  @Field var rate: Double = 1
}

/** An ExpoView holding one UIKit view that fills it (React Native sizes the box). */
public class AquillaWaveformView: ExpoView {
  let wave = WaveCanvas(frame: .zero)

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    addSubview(wave)
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    wave.frame = bounds
  }
}

/** The phone timeline (TimelineCanvas.swift), filling the box React Native gives it. */
public class AquillaTimelineView: ExpoView {
  let canvas = TimelineCanvas(frame: .zero)
  private var model = ""
  let onTouch = EventDispatcher()
  let onScrub = EventDispatcher()
  let onTap = EventDispatcher()
  let onEdit = EventDispatcher()
  let onZoom = EventDispatcher()

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    addSubview(canvas)
    canvas.events = TimelineCanvas.Events(
      touch: { [weak self] in self?.onTouch([:]) },
      scrub: { [weak self] t, done in self?.onScrub(["position": t, "done": done]) },
      tap: { [weak self] kind, id in self?.onTap(["kind": kind, "id": id]) },
      edit: { [weak self] id, kind, value, done in self?.onEdit(["id": id, "kind": kind, "value": value, "done": done]) },
      zoom: { [weak self] pps in self?.onZoom(["pointsPerSecond": pps]) }
    )
  }

  /** Set only when the content changes (the same JSON again does nothing). */
  func setModel(_ json: String) {
    if json == model || json.isEmpty { return }
    model = json
    canvas.setModel(json)
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    canvas.frame = bounds
  }
}

public class AquillaFilmView: ExpoView {
  let box = FilmBox(frame: .zero)
  let onReady = EventDispatcher()

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    addSubview(box)
    box.onReady = { [weak self] d in self?.onReady(["durationSec": d]) }
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    box.frame = bounds
  }
}
