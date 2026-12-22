internal import CoreGraphics
internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

/// A recording's full waveform (Sam, Dec 12: never bars): one filled shape mirrored about the middle, redrawn only
/// when a property changes. The same drawing as Android's HybridWaveformView.kt.
final class HybridWaveformView: HybridWaveformViewSpec {
  typealias AllowedChildrenType = any View

  let view = WaveLayerView(frame: .zero)
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  var peaks: [Double] = [] { didSet { view.peaks = peaks; view.setNeedsDisplay() } }
  var extent: Double = 1 { didSet { view.extent = extent; view.setNeedsDisplay() } }
  var color: String = "#169A5C" { didSet { view.color = WaveLayerView.parse(color) ?? view.color; view.setNeedsDisplay() } }
  var progress: Double = -1 { didSet { view.progress = progress; view.setNeedsDisplay() } }
  var dimFrom: Double = 0 { didSet { view.dimFrom = dimFrom; view.setNeedsDisplay() } }
  var dimTo: Double = 1 { didSet { view.dimTo = dimTo; view.setNeedsDisplay() } }
  var head: Double = -1 { didSet { view.head = head; view.setNeedsDisplay() } }
  var headColor: String = "#E53935" { didSet { view.headColor = WaveLayerView.parse(headColor) ?? view.headColor; view.setNeedsDisplay() } }
}

final class WaveLayerView: UIView {
  var peaks: [Double] = []
  var extent: Double = 1
  var color: UIColor = UIColor(red: 0.086, green: 0.604, blue: 0.361, alpha: 1)
  var progress: Double = -1
  var dimFrom: Double = 0
  var dimTo: Double = 1
  var head: Double = -1
  var headColor: UIColor = .red

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    backgroundColor = .clear
    contentMode = .redraw
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  static func parse(_ s: String) -> UIColor? {
    var hex = s.trimmingCharacters(in: .whitespaces)
    if hex.hasPrefix("#") { hex.removeFirst() }
    guard let v = UInt64(hex, radix: 16) else { return nil }
    if hex.count == 6 {
      return UIColor(red: CGFloat((v >> 16) & 255) / 255, green: CGFloat((v >> 8) & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1)
    }
    if hex.count == 8 {
      return UIColor(red: CGFloat((v >> 16) & 255) / 255, green: CGFloat((v >> 8) & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: CGFloat((v >> 24) & 255) / 255)
    }
    return nil
  }

  override func draw(_ rect: CGRect) {
    guard let ctx = UIGraphicsGetCurrentContext() else { return }
    let w = bounds.width, h = bounds.height
    guard w > 0, h > 0 else { return }
    let mid = h / 2, half = h / 2 * 0.94
    let cols = max(1, Int(w * CGFloat(min(1, max(0, extent)))))
    var top = [CGFloat](repeating: 0, count: cols + 1)
    // as WaveColumns.kt: the loudest level per column, or straight lines between level centres when there are fewer
    // levels than columns (nearest-level drew stair steps)
    let n = peaks.count
    for x in 0...cols {
      var m = 0.0
      if n >= cols {
        let i0 = min(n - 1, max(0, Int(Double(x) / Double(cols) * Double(n))))
        let i1 = min(n, max(i0 + 1, Int(Double(x + 1) / Double(cols) * Double(n))))
        for i in i0..<i1 where peaks[i] > m { m = peaks[i] }
      } else if n > 0 {
        let pos = min(Double(n - 1), max(0, (Double(x) + 0.5) / Double(cols) * Double(n) - 0.5))
        let j = Int(pos.rounded(.down)), k = min(n - 1, j + 1)
        m = peaks[j] + (peaks[k] - peaks[j]) * (pos - Double(j))
      }
      top[x] = max(0.6, CGFloat(min(1, m)) * half)
    }
    let path = UIBezierPath()
    path.move(to: CGPoint(x: 0, y: mid - top[0]))
    for x in 1...cols { path.addLine(to: CGPoint(x: CGFloat(x), y: mid - top[x])) }
    for x in stride(from: cols, through: 0, by: -1) { path.addLine(to: CGPoint(x: CGFloat(x), y: mid + top[x])) }
    path.close()
    let faded = color.withAlphaComponent(color.cgColor.alpha * 0.32)
    let a = progress >= 0 ? CGFloat(min(1, max(0, progress))) * w : w
    let lo = CGFloat(min(1, max(0, dimFrom))) * w
    let hi = CGFloat(min(1, max(0, dimTo))) * w
    func band(_ x0: CGFloat, _ x1: CGFloat, _ c: UIColor) {
      guard x1 > x0 else { return }
      ctx.saveGState()
      ctx.clip(to: CGRect(x: x0, y: 0, width: x1 - x0, height: h))
      c.setFill()
      path.fill()
      ctx.restoreGState()
    }
    band(0, min(lo, w), faded)
    band(lo, min(a, hi), color)
    band(max(lo, a), hi, faded)
    band(hi, w, faded)
    if head >= 0 {
      headColor.setFill()
      let hx = CGFloat(min(1, max(0, head))) * w
      UIRectFill(CGRect(x: hx - 1, y: 0, width: 2, height: h))
    }
  }
}
