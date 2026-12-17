internal import CoreText
internal import Foundation
internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

// The app's small native helpers (q268, q270). Every call arrives on the main thread.
final class HybridPhoneNative: HybridPhoneNativeSpec {

  // q268: NitroUI 0.3.0's TextInput draws 17pt system text with no font or colour props. Its UIKit view is public
  // through the renderer's View contract (a UITextView when multiline, a UITextField otherwise). The bundled font is
  // read from the asset catalog as NitroUI's release builds store it; when it isn't there (a dev-server build), the
  // field keeps the system font at the right size and still gets the colours.
  // Sign-in fields and the PIN fallback: NitroUI 0.3.0's TextInput has no secure or keyboard props
  func setInputKind(input: (any HybridTextInputSpec), kind: String) throws -> Bool {
    guard let field = input.view as? UITextField else { return false }
    if kind == "password" || kind == "password-shown" {
      // Show/hide keeps the keyboard and the caret where they are
      let caret = field.selectedTextRange
      field.isSecureTextEntry = kind == "password"
      field.keyboardType = .default
      field.selectedTextRange = caret
      return true
    }
    field.isSecureTextEntry = false
    switch kind {
    case "email": field.keyboardType = .emailAddress; field.autocapitalizationType = .none
    case "number": field.keyboardType = .numberPad
    default: field.keyboardType = .default
    }
    return true
  }

  func setViewLabel(view: (any HybridViewSpec), label: String) throws -> Bool {
    guard let owner = view as? any NitroUIRenderer.View else { return false }
    let target: UIView = owner.view
    target.isAccessibilityElement = true
    target.accessibilityLabel = label
    target.accessibilityTraits = .button
    return true
  }

  func styleTextInput(input: (any HybridTextInputSpec), style: TextInputStyle) throws -> Bool {
    let view: UIView = input.view
    let size = CGFloat(style.fontSize)
    let font = style.font.flatMap { Self.bundledFont(named: $0, size: size) } ?? .systemFont(ofSize: size)
    let color = UIColor(rgba: UInt32(truncatingIfNeeded: Int64(style.color)))
    let placeholderColor = UIColor(rgba: UInt32(truncatingIfNeeded: Int64(style.placeholderColor)))
    if let textView = view as? UITextView {
      textView.font = font
      textView.textColor = color
      for case let label as UILabel in textView.subviews {
        label.font = font
        label.textColor = placeholderColor
      }
    } else if let field = view as? UITextField {
      field.font = font
      field.textColor = color
      if let placeholder = field.placeholder {
        field.attributedPlaceholder = NSAttributedString(string: placeholder, attributes: [.foregroundColor: placeholderColor])
      }
    } else {
      return false
    }
    if let accent = style.accentColor {
      view.tintColor = UIColor(rgba: UInt32(truncatingIfNeeded: Int64(accent)))
    }
    view.invalidateIntrinsicContentSize()
    view.setNeedsLayout()
    return true
  }

  // q188: the grey suggested words continue the typed line inside the field (GhostText overlays them, so they are
  // never part of the value). A one-line field (UITextField) keeps the app's separate line.
  func setGhostText(input: (any HybridTextInputSpec), ghost: String, color: Double, onAccept: any Callback<(), Void>) throws -> Bool {
    guard let textView = input.view as? UITextView else { return false }
    let tint = UIColor(rgba: UInt32(truncatingIfNeeded: Int64(color)))
    GhostText.of(textView).update(ghost: ghost, color: tint) { onAccept.callAndForget(()) }
    return true
  }

  func setSelection(input: (any HybridTextInputSpec), start: Double, end: Double) throws -> Bool {
    func clamp(_ value: Double, _ length: Int) -> Int { max(0, min(Int(value), length)) }
    if let textView = input.view as? UITextView {
      let length = (textView.text as NSString).length
      let from = clamp(start, length)
      textView.selectedRange = NSRange(location: from, length: max(0, clamp(end, length) - from))
      return true
    }
    if let field = input.view as? UITextField,
       let from = field.position(from: field.beginningOfDocument, offset: clamp(start, (field.text as NSString?)?.length ?? 0)),
       let to = field.position(from: field.beginningOfDocument, offset: clamp(end, (field.text as NSString?)?.length ?? 0)) {
      field.selectedTextRange = field.textRange(from: from, to: to)
      return true
    }
    return false
  }

  func copyText(text: String) throws {
    UIPasteboard.general.string = text
  }

  func shareText(text: String, title: String?) throws {
    present(items: [text], subject: title)
  }

  func shareFile(fileName: String, contents: String, mimeType: String, title: String?) throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("shared", isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let url = directory.appendingPathComponent((fileName as NSString).lastPathComponent)
    try contents.write(to: url, atomically: true, encoding: .utf8)
    present(items: [url], subject: title)
  }

  /// Area 9's file picker. A stub on iOS for now (Android first): the JS side catches this and says import isn't
  /// on this phone yet. The iOS version would present a UIDocumentPickerViewController.
  func pickFiles(mimeTypes: [String], multiple: Bool, maxTextBytes: Double) throws -> any Promise<[PickedFile]> {
    throw RuntimeError("Picking files isn't on iPhone yet.")
  }

  // Data saver follows Android's Data Saver; iPhone has no per-app equivalent here yet, so it counts as mobile data
  func phoneDataState() throws -> PhoneDataState { PhoneDataState(metered: true, restrictBackground: "disabled") }
  func watchPhoneData(onChange: any Callback<(PhoneDataState), Void>) throws {}
  func openDataSettings() throws -> Bool { false }

  // Self-update is Android test builds only (TestFlight would do this job on iPhone)
  func appVersion() throws -> AppVersion {
    let info = Bundle.main.infoDictionary
    return AppVersion(code: Double(info?["CFBundleVersion"] as? String ?? "") ?? 0, name: info?["CFBundleShortVersionString"] as? String ?? "")
  }
  func watchForeground(onForeground: any Callback<(), Void>) throws {}
  // iPhone: not wired yet (the Live socket stays open in the background there until iOS suspends the app)
  func watchAppState(onChange: any Callback<(Bool), Void>) throws {}
  func canSelfUpdate() throws -> Bool { false }
  func downloadUpdate(url: String, fileName: String) throws -> any Promise<String> { throw RuntimeError("Updates come from TestFlight on iPhone.") }
  func updateProgress() throws -> Double { -1 }
  func installUpdate(path: String) throws -> String { "unavailable" }

  // No storage sealing on iPhone yet: the app stores in the clear there, as before
  func canSeal() throws -> Bool { false }
  func sealText(text: String) throws -> String { throw RuntimeError("Sealing isn't on iPhone yet.") }
  func openText(sealed: String) throws -> String { throw RuntimeError("Sealing isn't on iPhone yet.") }

  private func present(items: [Any], subject: String?) {
    let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
    if let subject { sheet.setValue(subject, forKey: "subject") }
    guard let top = Self.topViewController() else { return }
    // iPad shows the sheet as a popover, which needs an anchor
    sheet.popoverPresentationController?.sourceView = top.view
    sheet.popoverPresentationController?.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.maxY, width: 0, height: 0)
    top.present(sheet, animated: true)
  }

  private static func topViewController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let window = scenes.flatMap { $0.windows }.first { $0.isKeyWindow } ?? scenes.first?.windows.first
    var top = window?.rootViewController
    while let presented = top?.presentedViewController { top = presented }
    return top
  }

  private static var fonts: [String: CTFontDescriptor] = [:]

  private static func bundledFont(named name: String, size: CGFloat) -> UIFont? {
    if let descriptor = fonts[name] { return CTFontCreateWithFontDescriptor(descriptor, size, nil) as UIFont }
    guard let asset = NSDataAsset(name: name),
      let descriptor = CTFontManagerCreateFontDescriptorFromData(asset.data as CFData)
    else { return nil }
    fonts[name] = descriptor
    return CTFontCreateWithFontDescriptor(descriptor, size, nil) as UIFont
  }
}
