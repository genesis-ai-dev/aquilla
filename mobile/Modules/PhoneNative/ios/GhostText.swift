internal import Foundation
internal import UIKit

/// Grey words drawn straight after a UITextView's typed text, on the same line and wrapping like the text (q188).
/// A read-only, transparent twin text view sits inside the field's content: it holds the typed text in a clear
/// colour followed by the grey words, with the field's font, insets, alignment and writing direction, so the grey
/// words start where the typed text ends (right-to-left text included) and scroll with it. They are never part of
/// the field's value and never take the cursor. A tap on them calls `onAccept`.
///
/// Between a keystroke and the app's next suggestion the grey words keep showing only while the typed text still
/// runs along them. Lines past the field's height are reached by scrolling the field (extra bottom content inset);
/// the field itself doesn't grow for them, because NitroUI measures the field from its own text.
final class GhostText: NSObject, UIGestureRecognizerDelegate {
  private weak var field: UITextView?
  private let twin = UITextView()
  private var base = ""
  private var ghost = ""
  private var color = UIColor.gray
  private var onAccept: (() -> Void)?
  private lazy var tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
  private var observers: [NSObjectProtocol] = []

  private static let key = UnsafeRawPointer(UnsafeMutableRawPointer.allocate(byteCount: 1, alignment: 1))

  static func of(_ field: UITextView) -> GhostText {
    if let existing = objc_getAssociatedObject(field, key) as? GhostText { return existing }
    let made = GhostText(field)
    objc_setAssociatedObject(field, key, made, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    return made
  }

  private init(_ field: UITextView) {
    self.field = field
    super.init()
    twin.isEditable = false
    twin.isSelectable = false
    twin.isScrollEnabled = false
    twin.isUserInteractionEnabled = false
    twin.backgroundColor = .clear
    twin.isAccessibilityElement = false
    field.addSubview(twin)
    tap.delegate = self
    tap.cancelsTouchesInView = true
    field.addGestureRecognizer(tap)
    observers.append(
      NotificationCenter.default.addObserver(forName: UITextView.textDidChangeNotification, object: field, queue: .main) {
        [weak self] _ in self?.refresh()
      })
  }

  deinit {
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
  }

  func update(ghost: String, color: UIColor, onAccept: @escaping () -> Void) {
    base = field?.text ?? ""
    self.ghost = ghost
    self.color = color
    self.onAccept = onAccept
    refresh()
  }

  private func remaining() -> (typed: String, rest: String) {
    let typed = field?.text ?? ""
    guard ghost.isEmpty == false else { return (typed, "") }
    let whole = base + ghost
    guard whole.hasPrefix(typed), typed.count <= whole.count else { return (typed, "") }
    return (typed, String(whole.dropFirst(typed.count)))
  }

  /// Lays the twin over the field's text again: after a change of text, suggestion, size or style.
  func refresh() {
    guard let field else { return }
    let (typed, rest) = remaining()
    twin.isHidden = rest.isEmpty
    guard rest.isEmpty == false else {
      field.contentInset.bottom = 0
      return
    }
    let font = field.font ?? .systemFont(ofSize: 17)
    var attributes = field.typingAttributes
    attributes[.font] = font
    attributes[.foregroundColor] = UIColor.clear
    let text = NSMutableAttributedString(string: typed, attributes: attributes)
    attributes[.foregroundColor] = color
    text.append(NSAttributedString(string: rest, attributes: attributes))
    twin.textContainerInset = field.textContainerInset
    twin.textContainer.lineFragmentPadding = field.textContainer.lineFragmentPadding
    twin.textAlignment = field.textAlignment
    twin.semanticContentAttribute = field.semanticContentAttribute
    twin.attributedText = text
    let width = field.bounds.width
    let height = twin.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
    twin.frame = CGRect(x: 0, y: 0, width: width, height: height)
    field.bringSubviewToFront(twin)
    // The field scrolls to show the grey lines below its own text
    field.contentInset.bottom = max(0, height - field.contentSize.height)
  }

  private func isOnGhost(_ point: CGPoint) -> Bool {
    let (typed, rest) = remaining()
    guard rest.isEmpty == false else { return false }
    let inTwin = CGPoint(x: point.x - twin.textContainerInset.left, y: point.y - twin.textContainerInset.top)
    let manager = twin.layoutManager
    let glyph = manager.glyphIndex(for: inTwin, in: twin.textContainer)
    let rect = manager.boundingRect(forGlyphRange: NSRange(location: glyph, length: 1), in: twin.textContainer)
    guard rect.insetBy(dx: -4, dy: -4).contains(inTwin) else { return false }
    let character = manager.characterIndexForGlyph(at: glyph)
    return character >= (typed as NSString).length
  }

  @objc private func tapped() {
    onAccept?()
  }

  func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    guard gestureRecognizer === tap, let field else { return true }
    return isOnGhost(tap.location(in: field))
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    return false
  }
}
