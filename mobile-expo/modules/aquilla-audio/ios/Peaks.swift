import AVFoundation

/**
 * Waveform peaks for a whole file, decoded a buffer at a time by AVAssetReader (Peaks.kt): each decoded buffer is
 * folded into the levels its samples' times fall in (PeakFold) and dropped, so memory stays the same for a 10-second
 * take and a 2-hour reading. Call from a background queue; it blocks.
 *
 * AVAssetReader can't read an http(s) URL, so a remote file is first downloaded to a temporary file (streamed to disk,
 * deleted afterwards).
 */
enum Peaks {
  static func read(_ source: String, count: Int) throws -> [Double] {
    if isRemote(source) {
      let local = try download(source)
      defer { try? FileManager.default.removeItem(at: local) }
      return try readLocal(local, count: count)
    }
    return try readLocal(fileURL(source), count: count)
  }

  private static func readLocal(_ url: URL, count: Int) throws -> [Double] {
    let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
    let tracks: [AVAssetTrack] = try awaitBlocking { try await asset.loadTracks(withMediaType: .audio) }
    guard let track = tracks.first else { throw AquillaAudioError.message("No audio in this file") }
    let duration: CMTime = try awaitBlocking { try await asset.load(.duration) }
    var durationSec = duration.isNumeric ? duration.seconds : 0
    if durationSec <= 0 { durationSec = wavSeconds(url.path) }
    if durationSec <= 0 { throw AquillaAudioError.message("Unknown length") }
    let fold = PeakFold(count: count, durationUs: Int64(durationSec * 1_000_000))

    let reader = try AVAssetReader(asset: asset)
    let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
      AVFormatIDKey: kAudioFormatLinearPCM,
      AVLinearPCMBitDepthKey: 32,
      AVLinearPCMIsFloatKey: true,
      AVLinearPCMIsBigEndianKey: false,
      AVLinearPCMIsNonInterleaved: false,
    ])
    output.alwaysCopiesSampleData = false
    guard reader.canAdd(output) else { throw AquillaAudioError.message("This file can't be decoded") }
    reader.add(output)
    guard reader.startReading() else {
      throw reader.error ?? AquillaAudioError.message("This file can't be decoded")
    }
    var scratch = [Float]()
    while let sample = output.copyNextSampleBuffer() {
      guard let desc = CMSampleBufferGetFormatDescription(sample),
            let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(desc)?.pointee,
            let block = CMSampleBufferGetDataBuffer(sample) else { continue }
      let channels = max(1, Int(asbd.mChannelsPerFrame))
      let bytes = CMBlockBufferGetDataLength(block)
      let floats = bytes / MemoryLayout<Float>.size
      let frames = floats / channels
      if frames <= 0 { continue }
      if scratch.count < floats { scratch = [Float](repeating: 0, count: floats) }
      let pts = CMSampleBufferGetPresentationTimeStamp(sample)
      let startUs = pts.isNumeric ? Int64(pts.seconds * 1_000_000) : 0
      let st: OSStatus = scratch.withUnsafeMutableBytes { raw in
        CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: frames * channels * MemoryLayout<Float>.size, destination: raw.baseAddress!)
      }
      if st != kCMBlockBufferNoErr { continue }
      scratch.withUnsafeBufferPointer { p in
        fold.addFloat(p.baseAddress!, frames: frames, startUs: startUs, sampleRate: asbd.mSampleRate, channels: channels)
      }
    }
    if reader.status == .failed { throw reader.error ?? AquillaAudioError.message("This file couldn't be decoded") }
    return fold.finish()
  }

  /** Length in seconds (a path or an http(s) URL); 0 when unknown. Blocks. */
  static func durationSec(_ source: String) -> Double {
    let url = isRemote(source) ? URL(string: source) : fileURL(source)
    guard let url else { return 0 }
    let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
    if let d: CMTime = try? awaitBlocking({ try await asset.load(.duration) }), d.isNumeric, d.seconds > 0 { return d.seconds }
    return isRemote(source) ? 0 : wavSeconds(url.path)
  }

  /** A WAV's length from its size (when AVFoundation can't say, e.g. a header still at 0 bytes). */
  static func wavSeconds(_ path: String) -> Double {
    guard let h = FileHandle(forReadingAtPath: path) else { return 0 }
    defer { try? h.close() }
    guard let head = try? h.read(upToCount: 36), head.count == 36,
          String(data: head.subdata(in: 0..<4), encoding: .ascii) == "RIFF" else { return 0 }
    let byteRate = Int(head[28]) | Int(head[29]) << 8 | Int(head[30]) << 16 | Int(head[31]) << 24
    guard byteRate > 0, let size = try? h.seekToEnd(), size > 44 else { return 0 }
    return Double(size - 44) / Double(byteRate)
  }

  static func isRemote(_ s: String) -> Bool {
    let l = s.lowercased()
    return l.hasPrefix("http://") || l.hasPrefix("https://")
  }

  static func fileURL(_ s: String) -> URL {
    if s.hasPrefix("file://"), let u = URL(string: s) { return u }
    return URL(fileURLWithPath: s)
  }

  private static func download(_ source: String) throws -> URL {
    guard let url = URL(string: source) else { throw AquillaAudioError.message("Not a URL") }
    let done = DispatchSemaphore(value: 0)
    var result: Result<URL, Error> = .failure(AquillaAudioError.message("No connection"))
    let task = URLSession.shared.downloadTask(with: url) { file, response, error in
      defer { done.signal() }
      if let error {
        result = .failure(error)
        return
      }
      guard let file else { return }
      if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
        result = .failure(AquillaAudioError.message("The server answered \(http.statusCode)"))
        return
      }
      // the downloaded file is removed when this returns: keep it
      let keep = FileManager.default.temporaryDirectory.appendingPathComponent("peaks-\(UUID().uuidString)-\(url.lastPathComponent)")
      do {
        try FileManager.default.moveItem(at: file, to: keep)
        result = .success(keep)
      } catch {
        result = .failure(error)
      }
    }
    task.resume()
    done.wait()
    return try result.get()
  }
}

/** Runs an async AVFoundation load from synchronous code on a background queue (never call it on the main thread). */
func awaitBlocking<T>(_ work: @escaping () async throws -> T) throws -> T {
  let done = DispatchSemaphore(value: 0)
  let box = ResultBox<T>()
  Task.detached {
    do {
      box.result = .success(try await work())
    } catch {
      box.result = .failure(error)
    }
    done.signal()
  }
  done.wait()
  return try box.result!.get()
}

private final class ResultBox<T>: @unchecked Sendable {
  var result: Result<T, Error>?
}
