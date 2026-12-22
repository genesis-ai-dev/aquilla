import AVFoundation

/**
 * The microphone permission and the app's audio session. iOS has no "ask again": after a "no" only Settings can
 * change it, so a refusal is 'blocked' (Android's 'denied' means "the dialog may still show").
 *
 * The session is .playback while only playing and .playAndRecord (speaker, not the earpiece) while recording. With
 * UIBackgroundModes "audio" in Info.plist, a recording or playback started on screen keeps running with the screen
 * off or the app behind another one (iOS's equivalent of Android's RecordingService).
 */
enum AudioSession {
  static let granted = "granted"
  static let notAsked = "notAsked"
  static let denied = "denied"
  static let blocked = "blocked"
  static let unavailable = "unavailable"

  /** Set while a recorder owns the session, so playback doesn't switch it to .playback underneath it. */
  private static let lock = NSLock()
  nonisolated(unsafe) private static var recording = false

  static func micAccess() -> String {
    let answer: String
    if #available(iOS 17.0, *) {
      switch AVAudioApplication.shared.recordPermission {
      case .granted: answer = granted
      case .denied: answer = blocked
      case .undetermined: answer = notAsked
      @unknown default: answer = notAsked
      }
    } else {
      switch AVAudioSession.sharedInstance().recordPermission {
      case .granted: answer = granted
      case .denied: answer = blocked
      case .undetermined: answer = notAsked
      @unknown default: answer = notAsked
      }
    }
    if answer != granted && !AVAudioSession.sharedInstance().isInputAvailable { return unavailable }
    return answer
  }

  /** Shows the system dialog when it still may; `done` gets the answer (on any thread). */
  static func requestMicAccess(_ done: @escaping (String) -> Void) {
    let now = micAccess()
    if now != notAsked {
      done(now)
      return
    }
    if #available(iOS 17.0, *) {
      AVAudioApplication.requestRecordPermission { _ in done(micAccess()) }
    } else {
      AVAudioSession.sharedInstance().requestRecordPermission { _ in done(micAccess()) }
    }
  }

  static func forRecording() throws {
    lock.lock()
    recording = true
    lock.unlock()
    let s = AVAudioSession.sharedInstance()
    try s.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothA2DP])
    try? s.setPreferredSampleRate(48000)
    try? s.setPreferredInputNumberOfChannels(1)
    try s.setActive(true)
  }

  static func recordingEnded() {
    lock.lock()
    recording = false
    lock.unlock()
  }

  static func forPlayback() {
    lock.lock()
    let busy = recording
    lock.unlock()
    let s = AVAudioSession.sharedInstance()
    if !busy && s.category != .playback {
      try? s.setCategory(.playback, mode: .spokenAudio, options: [])
    }
    try? s.setActive(true)
  }
}
