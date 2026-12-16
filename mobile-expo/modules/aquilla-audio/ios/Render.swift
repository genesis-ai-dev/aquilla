import AVFoundation

/**
 * One mono 16-bit WAV made from parts of other recordings, one after another (Render.kt): each part is a file (or an
 * http(s) URL, downloaded first) from `fromSec` to `toSec` (toSec <= 0 = its end). AVAssetReader resamples and mixes
 * down to mono itself; buffers are written straight out. Call from a background queue; it blocks.
 */
enum Render {
  struct Part {
    let source: String
    let fromSec: Double
    let toSec: Double
  }

  /** Returns the seconds written. */
  static func wav(_ parts: [Part], rate: Int, outPath: String) throws -> Double {
    let outURL = Peaks.fileURL(outPath)
    try? FileManager.default.createDirectory(at: outURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    FileManager.default.createFile(atPath: outURL.path, contents: Data(count: 44))
    guard let handle = try? FileHandle(forWritingTo: outURL) else { throw AquillaAudioError.message("Can't write the file") }
    defer { try? handle.close() }
    handle.seekToEndOfFile()
    var bytes: Int64 = 0
    // A recording on the server is downloaded once, however many parts read it
    var copies: [String: URL] = [:]
    defer { for url in copies.values { try? FileManager.default.removeItem(at: url) } }
    for p in parts {
      if Peaks.isRemote(p.source) {
        let local = try copies[p.source] ?? Peaks.download(p.source)
        copies[p.source] = local
        bytes += try write(local, p, rate: rate, to: handle)
      } else {
        bytes += try write(Peaks.fileURL(p.source), p, rate: rate, to: handle)
      }
    }
    handle.seek(toFileOffset: 0)
    handle.write(header(rate: rate, dataBytes: bytes))
    return Double(bytes / 2) / Double(rate)
  }

  private static func write(_ url: URL, _ p: Part, rate: Int, to handle: FileHandle) throws -> Int64 {
    let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
    let tracks: [AVAssetTrack] = try awaitBlocking { try await asset.loadTracks(withMediaType: .audio) }
    guard let track = tracks.first else { throw AquillaAudioError.message("No audio in this file") }
    let reader = try AVAssetReader(asset: asset)
    let from = CMTime(seconds: max(0, p.fromSec), preferredTimescale: 48000)
    reader.timeRange = p.toSec > 0 ? CMTimeRange(start: from, end: CMTime(seconds: p.toSec, preferredTimescale: 48000)) : CMTimeRange(start: from, duration: .positiveInfinity)
    let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
      AVFormatIDKey: kAudioFormatLinearPCM,
      AVSampleRateKey: rate,
      AVNumberOfChannelsKey: 1,
      AVLinearPCMBitDepthKey: 16,
      AVLinearPCMIsFloatKey: false,
      AVLinearPCMIsBigEndianKey: false,
      AVLinearPCMIsNonInterleaved: false,
    ])
    output.alwaysCopiesSampleData = false
    guard reader.canAdd(output) else { throw AquillaAudioError.message("This file can't be decoded") }
    reader.add(output)
    guard reader.startReading() else { throw reader.error ?? AquillaAudioError.message("This file can't be decoded") }
    var written: Int64 = 0
    while let sample = output.copyNextSampleBuffer() {
      guard let block = CMSampleBufferGetDataBuffer(sample) else { continue }
      let length = CMBlockBufferGetDataLength(block)
      if length <= 0 { continue }
      var data = Data(count: length)
      let st: OSStatus = data.withUnsafeMutableBytes { raw in
        CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: raw.baseAddress!)
      }
      if st != noErr { continue }
      handle.write(data)
      written += Int64(length)
    }
    if reader.status == .failed { throw reader.error ?? AquillaAudioError.message("This file can't be decoded") }
    return written
  }

  private static func header(rate: Int, dataBytes: Int64) -> Data {
    var d = Data()
    func u32(_ v: UInt32) { var x = v.littleEndian; d.append(Data(bytes: &x, count: 4)) }
    func u16(_ v: UInt16) { var x = v.littleEndian; d.append(Data(bytes: &x, count: 2)) }
    d.append("RIFF".data(using: .ascii)!); u32(UInt32(36 + dataBytes)); d.append("WAVE".data(using: .ascii)!)
    d.append("fmt ".data(using: .ascii)!); u32(16); u16(1); u16(1); u32(UInt32(rate)); u32(UInt32(rate * 2)); u16(2); u16(16)
    d.append("data".data(using: .ascii)!); u32(UInt32(dataBytes))
    return d
  }
}
