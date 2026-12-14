internal import Foundation
internal import NitroModules

// iOS comes later (Android first, Dec 7). This stub compiles so the iOS project keeps building: it reports no
// microphone, and every recording or playback call fails with a plain reason, which the app shows as "can't record
// on this phone yet" instead of crashing. Port Recorder/Player/Peaks from the Kotlin side with AVAudioRecorder,
// AVPlayer and AVAssetReader (read in chunks; never decode a whole file into memory, q236).
final class HybridAudioNative: HybridAudioNativeSpec {
  private static let notYet = RuntimeError("Audio isn't built for iOS yet")

  func micAccess() throws -> MicAccess { .unavailable }
  func requestMicAccess() throws -> any Promise<MicAccess> { .resolved(with: .unavailable) }
  func startRecording(path: String, format: RecordFormat) throws -> any Promise<Void> { .rejected(with: Self.notYet) }
  func recordingLevel() throws -> Double { 0 }
  func recordingLevels() throws -> [Double] { [] }
  func recordingElapsed() throws -> Double { 0 }
  func stopRecording() throws -> any Promise<RecordingResult> { .rejected(with: Self.notYet) }
  func cancelRecording() throws {}
  func orphanRecording() throws -> String { "" }
  func clearOrphanRecording() throws {}
  func play(source: String, fromSec: Double, toSec: Double, rate: Double) throws -> any Promise<Void> { .rejected(with: Self.notYet) }
  func pause() throws {}
  func resume() throws {}
  func seek(positionSec: Double) throws {}
  func setRate(rate: Double) throws {}
  func setEdits(skipFromSec: Double, skipToSec: Double, gainDb: Double, fadeInSec: Double, fadeOutSec: Double) throws {}
  func stop() throws {}
  func playbackState() throws -> PlaybackState {
    PlaybackState(positionSec: 0, durationSec: 0, isPlaying: false, isBuffering: false)
  }
  func setOnPlaybackEnded(callback: (any Callback<(Bool), Void>)?) throws {}
  func recordingsDir() throws -> String {
    let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("takes")
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir.path
  }
  func peaks(path: String, count: Double) throws -> any Promise<[Double]> { .rejected(with: Self.notYet) }
  func duration(path: String) throws -> any Promise<Double> { .rejected(with: Self.notYet) }
  func fileSize(path: String) throws -> Double {
    let size = (try? FileManager.default.attributesOfItem(atPath: path)[.size] as? NSNumber)?.doubleValue
    return size ?? 0
  }
  func deleteFile(path: String) throws -> Bool { (try? FileManager.default.removeItem(atPath: path)) != nil }
  func freeSpace() throws -> Double {
    let attributes = try? FileManager.default.attributesOfFileSystem(forPath: NSHomeDirectory())
    return (attributes?[.systemFreeSize] as? NSNumber)?.doubleValue ?? 0
  }
  func pickAudioFile() throws -> any Promise<String> { .rejected(with: Self.notYet) }
  func pickAudioFiles() throws -> any Promise<[PickedAudio]> { .rejected(with: Self.notYet) }
  func uploadFile(url: String, path: String, contentType: String, authorization: String) throws -> any Promise<UploadResult> { .rejected(with: Self.notYet) }
  func uploadFilePart(url: String, method: String, path: String, offset: Double, length: Double, contentType: String, authorization: String, headersJson: String) throws -> any Promise<UploadResult> { .rejected(with: Self.notYet) }
}
