import UIKit
import UniformTypeIdentifiers

/**
 * Lets the person choose one or several audio files (the Files app's picker) and copies each into the recordings
 * folder, as Android's HostFragment + the module's pickAudioFile(s) do. Call on the main thread. `done` gets the picked
 * files as (name as the person saw it, path in the recordings folder); [] when cancelled. Copying runs off the main
 * thread; `done` is called from it.
 */
final class AudioPicker: NSObject, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
  /** The pickers on screen (a picker's delegate is weak, so it is kept here until it answers). */
  nonisolated(unsafe) private static var showing: [AudioPicker] = []

  private let multiple: Bool
  private let prefix: String
  private var done: ((Result<[(name: String, path: String)], Error>) -> Void)?

  private init(multiple: Bool, done: @escaping (Result<[(name: String, path: String)], Error>) -> Void) {
    self.multiple = multiple
    prefix = multiple ? "import" : "upload"
    self.done = done
  }

  static func pick(from presenter: UIViewController, multiple: Bool, done: @escaping (Result<[(name: String, path: String)], Error>) -> Void) {
    let picker = AudioPicker(multiple: multiple, done: done)
    let vc = UIDocumentPickerViewController(forOpeningContentTypes: [.audio], asCopy: true)
    vc.allowsMultipleSelection = multiple
    vc.delegate = picker
    vc.presentationController?.delegate = picker
    showing.append(picker)
    presenter.present(vc, animated: true)
  }

  private func finish(_ result: Result<[(name: String, path: String)], Error>) {
    guard let cb = done else { return }
    done = nil
    AudioPicker.showing.removeAll { $0 === self }
    cb(result)
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    finish(.success([]))
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    finish(.success([]))
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    guard let cb = done else { return }
    done = nil
    AudioPicker.showing.removeAll { $0 === self }
    let prefix = self.prefix
    let multiple = self.multiple
    DispatchQueue.global(qos: .userInitiated).async {
      do {
        let dir = URL(fileURLWithPath: Files.recordingsDir(), isDirectory: true)
        let now = Files.nowMs()
        var picked: [(name: String, path: String)] = []
        for (i, url) in urls.enumerated() {
          let name = url.lastPathComponent.isEmpty ? (multiple ? "recording-\(i + 1)" : "upload") : url.lastPathComponent
          let safe = Files.safeName(name)
          let file = multiple ? "\(prefix)-\(now)-\(i)-\(safe)" : "\(prefix)-\(now)-\(safe)"
          let target = dir.appendingPathComponent(file)
          let scoped = url.startAccessingSecurityScopedResource()
          defer { if scoped { url.stopAccessingSecurityScopedResource() } }
          // asCopy: the picker already made a copy for the app, so it is moved rather than copied again
          do {
            try FileManager.default.moveItem(at: url, to: target)
          } catch {
            try FileManager.default.copyItem(at: url, to: target)
          }
          picked.append((name: name, path: target.path))
        }
        cb(.success(picked))
      } catch {
        cb(.failure(error))
      }
    }
  }
}
