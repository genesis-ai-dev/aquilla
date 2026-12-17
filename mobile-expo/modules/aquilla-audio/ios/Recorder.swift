import AVFoundation
import AudioToolbox

enum AquillaAudioError: LocalizedError {
  case message(String)
  var errorDescription: String? {
    switch self {
    case .message(let m): return m
    }
  }
}

/**
 * One recording in progress (Android Recorder.kt's WavRecorder and CompressedRecorder as one class). An AVAudioEngine
 * tap hands over the microphone's sound; it is converted to 48 kHz mono 16-bit, measured (the live levels) and
 * appended to the file as it comes, so nothing is held in memory.
 *
 * - wav: 16-bit 48 kHz mono WAV written by hand; the header's sizes are rewritten about once a second, so a recording
 *   cut off by the app being killed is still a whole WAV (missing at most its last second), as on Android.
 * - compressed: AAC at 64 kbps in ADTS frames (an .aac file) through ExtAudioFile; each frame stands on its own, so a
 *   killed app's take still plays up to its last frame (an .m4a would need its index written at the end).
 *
 * A route change (headphones in or out) or a phone call stops the engine; it is started again with the new input.
 */
final class MicRecorder {
  let url: URL
  let wav: Bool
  private static let rate: Double = 48000
  private let engine = AVAudioEngine()
  private let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: MicRecorder.rate, channels: 1, interleaved: true)!
  private var converter: AVAudioConverter?
  private let windows = LevelWindows(sampleRate: Int(MicRecorder.rate))
  /** Guards the file: the tap's thread writes, stop/cancel close. */
  private let lock = NSLock()
  private var wavFile: FileHandle?
  private var aacFile: ExtAudioFileRef?
  private var framesWritten: Int64 = 0
  private var headerAtFrames: Int64 = 0
  private var closed = false
  private var failure: Error?
  private var observers: [NSObjectProtocol] = []

  init(url: URL, wav: Bool) {
    self.url = url
    self.wav = wav
  }

  func start() throws {
    try AudioSession.forRecording()
    do {
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try? FileManager.default.removeItem(at: url)
      if wav {
        guard FileManager.default.createFile(atPath: url.path, contents: nil) else {
          throw AquillaAudioError.message("Couldn't create the recording's file")
        }
        let h = try FileHandle(forWritingTo: url)
        try h.write(contentsOf: MicRecorder.wavHeader(rate: Int(MicRecorder.rate), dataBytes: 0))
        wavFile = h
      } else {
        aacFile = try MicRecorder.openAac(url: url, client: target)
      }
      try installTap()
      engine.prepare()
      try engine.start()
    } catch {
      engine.inputNode.removeTap(onBus: 0)
      engine.stop()
      closeFile()
      try? FileManager.default.removeItem(at: url)
      AudioSession.recordingEnded()
      throw error
    }
    let center = NotificationCenter.default
    observers.append(center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
      self?.restart()
    })
    observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
      guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
            AVAudioSession.InterruptionType(rawValue: raw) == .ended else { return }
      self?.restart()
    })
    observers.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
      try? AudioSession.forRecording()
      self?.restart()
    })
  }

  private func installTap() throws {
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    if format.sampleRate <= 0 || format.channelCount == 0 {
      throw AquillaAudioError.message("The microphone couldn't start")
    }
    guard let c = AVAudioConverter(from: format, to: target) else {
      throw AquillaAudioError.message("The microphone's sound couldn't be converted")
    }
    // more than one channel in: mix them rather than keep only the first
    if format.channelCount > 1 { c.downmix = true }
    lock.lock()
    converter = c
    lock.unlock()
    // about 40 ms a buffer, as on Android
    let size = AVAudioFrameCount(max(1024, format.sampleRate / 25))
    input.installTap(onBus: 0, bufferSize: size, format: format) { [weak self] buffer, _ in
      self?.take(buffer)
    }
  }

  /** The engine stopped by itself (a new route or a call): start it again on whatever input there is now. */
  private func restart() {
    lock.lock()
    let done = closed
    lock.unlock()
    if done { return }
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    do {
      try installTap()
      engine.prepare()
      try engine.start()
    } catch {
      lock.lock()
      if failure == nil { failure = error }
      lock.unlock()
    }
  }

  private func take(_ buffer: AVAudioPCMBuffer) {
    lock.lock()
    defer { lock.unlock() }
    if closed { return }
    guard let converter else { return }
    let ratio = target.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio + 64)
    guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return }
    var given = false
    var error: NSError?
    let status = converter.convert(to: out, error: &error) { _, outStatus in
      if given {
        outStatus.pointee = .noDataNow
        return nil
      }
      given = true
      outStatus.pointee = .haveData
      return buffer
    }
    if status == .error || out.frameLength == 0 { return }
    guard let samples = out.int16ChannelData?[0] else { return }
    let n = Int(out.frameLength)
    windows.add(samples, n)
    do {
      if let h = wavFile {
        try h.write(contentsOf: Data(bytes: samples, count: n * 2))
        framesWritten += Int64(n)
        // about once a second: the header says how much is there, so the file is whole if the app is killed
        if framesWritten - headerAtFrames >= Int64(MicRecorder.rate) {
          try h.seek(toOffset: 0)
          try h.write(contentsOf: MicRecorder.wavHeader(rate: Int(MicRecorder.rate), dataBytes: framesWritten * 2))
          try h.seekToEnd()
          headerAtFrames = framesWritten
        }
      } else if let f = aacFile {
        let st = ExtAudioFileWrite(f, out.frameLength, out.audioBufferList)
        if st != noErr { throw AquillaAudioError.message("The recording couldn't be written (\(st))") }
        framesWritten += Int64(n)
      }
    } catch {
      if failure == nil { failure = error }
    }
  }

  func takeLevel() -> Double { windows.takeLevel() }
  func takeLevels() -> [Double] { windows.drain() }

  func elapsedSec() -> Double {
    lock.lock()
    defer { lock.unlock() }
    return Double(framesWritten) / MicRecorder.rate
  }

  private func stopEngine() {
    for o in observers { NotificationCenter.default.removeObserver(o) }
    observers.removeAll()
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    AudioSession.recordingEnded()
  }

  /** Must be called with the lock held or after the tap is gone. */
  private func closeFile() {
    if let h = wavFile {
      try? h.seek(toOffset: 0)
      try? h.write(contentsOf: MicRecorder.wavHeader(rate: Int(MicRecorder.rate), dataBytes: framesWritten * 2))
      try? h.close()
      wavFile = nil
    }
    if let f = aacFile {
      ExtAudioFileDispose(f)
      aacFile = nil
    }
  }

  /** Finishes the file. Throws when the recording failed on the way (the file holds what was recorded until then). */
  func stop() throws {
    stopEngine()
    lock.lock()
    closed = true
    closeFile()
    let e = failure
    lock.unlock()
    if let e { throw e }
  }

  func cancel() {
    try? stop()
    try? FileManager.default.removeItem(at: url)
  }

  // ---- Files

  private static func openAac(url: URL, client: AVAudioFormat) throws -> ExtAudioFileRef {
    var fmt = AudioStreamBasicDescription()
    fmt.mFormatID = kAudioFormatMPEG4AAC
    fmt.mSampleRate = rate
    fmt.mChannelsPerFrame = 1
    var ref: ExtAudioFileRef?
    var st = ExtAudioFileCreateWithURL(url as CFURL, kAudioFileAAC_ADTSType, &fmt, nil, AudioFileFlags.eraseFile.rawValue, &ref)
    guard st == noErr, let file = ref else {
      throw AquillaAudioError.message("The recording's file couldn't be created (\(st))")
    }
    var clientFormat = client.streamDescription.pointee
    st = ExtAudioFileSetProperty(file, kExtAudioFileProperty_ClientDataFormat, UInt32(MemoryLayout<AudioStreamBasicDescription>.size), &clientFormat)
    if st != noErr {
      ExtAudioFileDispose(file)
      throw AquillaAudioError.message("The recording's format couldn't be set (\(st))")
    }
    // 64 kbps, about 0.5 MB a minute (as on Android); left at the encoder's default if it refuses
    var conv: AudioConverterRef?
    var size = UInt32(MemoryLayout<AudioConverterRef?>.size)
    if ExtAudioFileGetProperty(file, kExtAudioFileProperty_AudioConverter, &size, &conv) == noErr, let conv {
      var bitRate: UInt32 = 64000
      if AudioConverterSetProperty(conv, kAudioConverterEncodeBitRate, UInt32(MemoryLayout<UInt32>.size), &bitRate) == noErr {
        var config: CFArray? = nil
        _ = ExtAudioFileSetProperty(file, kExtAudioFileProperty_ConverterConfig, UInt32(MemoryLayout<CFArray?>.size), &config)
      }
    }
    return file
  }

  static func wavHeader(rate: Int, dataBytes: Int64) -> Data {
    var d = Data(capacity: 44)
    func le32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
    func le16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
    let data = UInt32(truncatingIfNeeded: max(0, dataBytes))
    d.append(contentsOf: Array("RIFF".utf8))
    le32(36 &+ data)
    d.append(contentsOf: Array("WAVEfmt ".utf8))
    le32(16)
    le16(1) // PCM
    le16(1) // mono
    le32(UInt32(rate))
    le32(UInt32(rate * 2)) // byte rate
    le16(2) // block align
    le16(16)
    d.append(contentsOf: Array("data".utf8))
    le32(data)
    return d
  }

  /** Sets a WAV's header sizes to what the file holds (a recording cut off between two header writes). */
  static func repairHeader(path: String) {
    guard let h = FileHandle(forUpdatingAtPath: path) else { return }
    defer { try? h.close() }
    guard let length = try? h.seekToEnd(), length >= 44 else { return }
    try? h.seek(toOffset: 0)
    guard let head = try? h.read(upToCount: 28), head.count == 28,
          String(data: head.subdata(in: 0..<4), encoding: .ascii) == "RIFF",
          String(data: head.subdata(in: 8..<12), encoding: .ascii) == "WAVE" else { return }
    let rate = Int(head[24]) | Int(head[25]) << 8 | Int(head[26]) << 16 | Int(head[27]) << 24
    let data = Int64(length - 44) & ~1
    try? h.seek(toOffset: 0)
    try? h.write(contentsOf: wavHeader(rate: rate > 0 ? rate : 48000, dataBytes: data))
  }
}
