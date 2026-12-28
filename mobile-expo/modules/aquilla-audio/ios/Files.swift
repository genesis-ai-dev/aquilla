import Foundation

/** The takes folder and file helpers (AquillaAudioModule.kt's file functions). */
enum Files {
  /** Application Support/takes, made if missing. */
  static func recordingsDir() -> String {
    let fm = FileManager.default
    let base = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    let dir = base.appendingPathComponent("takes", isDirectory: true)
    try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir.path
  }

  static func fileSize(_ path: String) -> Double {
    let attrs = try? FileManager.default.attributesOfItem(atPath: path)
    return (attrs?[.size] as? NSNumber)?.doubleValue ?? 0
  }

  /** A file, or an empty folder (as Android's File.delete); false when it isn't there or the folder has files. */
  static func deleteFile(_ path: String) -> Bool {
    let fm = FileManager.default
    var isDir: ObjCBool = false
    guard fm.fileExists(atPath: path, isDirectory: &isDir) else { return false }
    if isDir.boolValue, let inside = try? fm.contentsOfDirectory(atPath: path), !inside.isEmpty { return false }
    return (try? fm.removeItem(atPath: path)) != nil
  }

  static func listFiles(_ dir: String) -> [String] {
    let url = URL(fileURLWithPath: dir, isDirectory: true)
    guard let items = try? FileManager.default.contentsOfDirectory(at: url, includingPropertiesForKeys: [.isRegularFileKey]) else { return [] }
    return items.filter { (try? $0.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true }.map { $0.path }
  }

  static func freeSpace() -> Double {
    let url = URL(fileURLWithPath: recordingsDir(), isDirectory: true)
    if let v = try? url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]),
       let bytes = v.volumeAvailableCapacityForImportantUsage {
      return Double(bytes)
    }
    let attrs = try? FileManager.default.attributesOfFileSystem(forPath: url.path)
    return (attrs?[.systemFreeSize] as? NSNumber)?.doubleValue ?? 0
  }

  /** A name safe on disk (Android's Regex("[^A-Za-z0-9._-]") -> "_"). */
  static func safeName(_ name: String) -> String {
    String(name.unicodeScalars.map { c -> Character in
      let ok = (c >= "A" && c <= "Z") || (c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c == "." || c == "_" || c == "-"
      return ok ? Character(c) : "_"
    })
  }

  static func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }
}

/**
 * A recording the app didn't live to finish (killed, or the phone died). The note is written to UserDefaults before
 * the recording is reported started and removed when it is stopped or thrown away (the same keys and JSON as
 * Android's SharedPreferences "aquilla.audio").
 */
final class RecordingNotes {
  private static let note = "recording"
  private static let orphanKey = "orphan"
  private let prefs = UserDefaults(suiteName: "aquilla.audio") ?? .standard

  func noteRecording(path: String, wav: Bool) {
    // a note still here from a process that died is an orphan: keep it apart, so a new recording doesn't overwrite it
    if let old = prefs.string(forKey: RecordingNotes.note), prefs.string(forKey: RecordingNotes.orphanKey) == nil {
      prefs.set(old, forKey: RecordingNotes.orphanKey)
    }
    let json: [String: Any] = ["path": path, "format": wav ? "wav" : "compressed", "startedAt": Files.nowMs()]
    if let data = try? JSONSerialization.data(withJSONObject: json), let s = String(data: data, encoding: .utf8) {
      prefs.set(s, forKey: RecordingNotes.note)
    }
    prefs.synchronize()
  }

  func forgetRecording(path: String) {
    guard let saved = prefs.string(forKey: RecordingNotes.note) else { return }
    let notedPath = parse(saved)?["path"] as? String
    if notedPath == nil || notedPath == path {
      prefs.removeObject(forKey: RecordingNotes.note)
      prefs.synchronize()
    }
  }

  /** `busy` = a recording is going or still finishing its file (its note isn't an orphan yet). */
  func orphanRecording(busy: Bool) -> String {
    var saved = prefs.string(forKey: RecordingNotes.orphanKey)
    if saved == nil && !busy { saved = prefs.string(forKey: RecordingNotes.note) }
    guard let saved else { return "" }
    guard var note = parse(saved), var path = note["path"] as? String else {
      clearOrphanRecording(busy: busy)
      return ""
    }
    // the app's folder can move when the app is updated: look for the take at the same place in the new one
    if !FileManager.default.fileExists(atPath: path), let moved = relocated(path) {
      path = moved
      note["path"] = moved
    }
    let size = Files.fileSize(path)
    if size <= 0 {
      clearOrphanRecording(busy: busy)
      return ""
    }
    if (note["format"] as? String) == "wav" { MicRecorder.repairHeader(path: path) }
    note["sizeBytes"] = Files.fileSize(path)
    guard let data = try? JSONSerialization.data(withJSONObject: note), let s = String(data: data, encoding: .utf8) else { return "" }
    return s
  }

  func clearOrphanRecording(busy: Bool) {
    if prefs.object(forKey: RecordingNotes.orphanKey) != nil {
      prefs.removeObject(forKey: RecordingNotes.orphanKey)
    } else if !busy {
      prefs.removeObject(forKey: RecordingNotes.note)
    }
    prefs.synchronize()
  }

  private func parse(_ s: String) -> [String: Any]? {
    guard let data = s.data(using: .utf8) else { return nil }
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
  }

  private func relocated(_ path: String) -> String? {
    let marker = "/Library/Application Support/"
    guard let r = path.range(of: marker) else { return nil }
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].path
    let candidate = base + "/" + path[r.upperBound...]
    return FileManager.default.fileExists(atPath: candidate) ? candidate : nil
  }
}
