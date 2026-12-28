import UIKit

/**
 * A recording's full waveform (WaveCanvas.kt): one filled shape mirrored about the middle, the played / trimmed-out
 * parts the same shape in a fainter colour, and an optional head line. Redrawn only when a property changes; drawing
 * walks the view's pixel columns once, so a 30-minute reading costs the same as a 3-second take.
 */
final class WaveCanvas: UIView {
  var peaks: [Float] = [] { didSet { setNeedsDisplay() } }
  var extent: CGFloat = 1 { didSet { setNeedsDisplay() } }
  var color: UIColor = WaveCanvas.parse("#169A5C") ?? .systemGreen { didSet { setNeedsDisplay() } }
  var progress: CGFloat = -1 { didSet { setNeedsDisplay() } }
  var dimFrom: CGFloat = 0 { didSet { setNeedsDisplay() } }
  var dimTo: CGFloat = 1 { didSet { setNeedsDisplay() } }
  var head: CGFloat = -1 { didSet { setNeedsDisplay() } }
  var headColor: UIColor = WaveCanvas.parse("#E53935") ?? .systemRed { didSet { setNeedsDisplay() } }

  private var top: [Float] = []

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    backgroundColor = .clear
    contentMode = .redraw
    isUserInteractionEnabled = false
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not used")
  }

  override func draw(_ rect: CGRect) {
    guard let ctx = UIGraphicsGetCurrentContext() else { return }
    let w = bounds.width
    let h = bounds.height
    if w <= 0 || h <= 0 { return }
    let scale = max(1, window?.screen.scale ?? traitCollection.displayScale)
    let mid = h / 2
    let half = h / 2 * 0.94
    // one column per pixel of the covered width
    let cols = max(1, Int(w * scale * min(1, max(0, extent))))
    if top.count < cols + 1 { top = [Float](repeating: 0, count: cols + 1) }
    WaveCanvas.columns(peaks, cols: cols, out: &top)
    let path = CGMutablePath()
    // never thinner than a hairline, so silence still reads as a line through the middle
    func y(_ x: Int) -> CGFloat { max(0.6, CGFloat(min(1, top[x])) * half) }
    path.move(to: CGPoint(x: 0, y: mid - y(0)))
    for x in 1...cols { path.addLine(to: CGPoint(x: CGFloat(x) / scale, y: mid - y(x))) }
    for x in stride(from: cols, through: 0, by: -1) { path.addLine(to: CGPoint(x: CGFloat(x) / scale, y: mid + y(x))) }
    path.closeSubpath()

    var alpha: CGFloat = 1
    color.getRed(nil, green: nil, blue: nil, alpha: &alpha)
    let faded = color.withAlphaComponent(alpha * 0.32)
    let a = progress >= 0 ? min(1, max(0, progress)) * w : w
    let lo = min(1, max(0, dimFrom)) * w
    let hi = min(1, max(0, dimTo)) * w
    func band(_ x0: CGFloat, _ x1: CGFloat, _ c: UIColor) {
      if x1 <= x0 { return }
      ctx.saveGState()
      ctx.clip(to: CGRect(x: x0, y: 0, width: x1 - x0, height: h))
      ctx.addPath(path)
      ctx.setFillColor(c.cgColor)
      ctx.fillPath()
      ctx.restoreGState()
    }
    band(0, min(lo, w), faded)
    band(lo, min(a, hi), color)
    band(max(lo, a), hi, faded)
    band(hi, w, faded)
    if head >= 0 {
      let hx = min(1, max(0, head)) * w
      ctx.setFillColor(headColor.cgColor)
      ctx.fill(CGRect(x: hx - 1, y: 0, width: 2, height: h))
    }
  }

  /** WaveColumns.kt: the height (0–1) of each of `cols + 1` columns for `peaks` spread across them. */
  static func columns(_ peaks: [Float], cols: Int, out: inout [Float]) {
    let n = peaks.count
    if n == 0 || cols <= 0 {
      for x in 0...max(0, cols) where x < out.count { out[x] = 0 }
      return
    }
    if n >= cols {
      for x in 0...cols {
        let i0 = min(max(Int(Float(x) / Float(cols) * Float(n)), 0), n - 1)
        let i1 = min(max(Int(Float(x + 1) / Float(cols) * Float(n)), i0 + 1), n)
        var m: Float = 0
        for i in i0..<i1 where peaks[i] > m { m = peaks[i] }
        out[x] = m
      }
    } else {
      for x in 0...cols {
        let pos = min(max((Float(x) + 0.5) / Float(cols) * Float(n) - 0.5, 0), Float(n - 1))
        let j = min(max(Int(pos.rounded(.down)), 0), n - 1)
        let k = min(j + 1, n - 1)
        let f = pos - Float(j)
        out[x] = peaks[j] + (peaks[k] - peaks[j]) * f
      }
    }
  }

  /** '#RRGGBB' or '#AARRGGBB' (Android's Color.parseColor); nil when it isn't one. */
  static func parse(_ s: String?) -> UIColor? {
    guard let s, s.hasPrefix("#") else { return nil }
    let hex = String(s.dropFirst())
    guard hex.count == 6 || hex.count == 8, let v = UInt32(hex, radix: 16) else { return nil }
    let a: UInt32 = hex.count == 8 ? (v >> 24) & 0xff : 0xff
    let r = (v >> 16) & 0xff
    let g = (v >> 8) & 0xff
    let b = v & 0xff
    return UIColor(red: CGFloat(r) / 255, green: CGFloat(g) / 255, blue: CGFloat(b) / 255, alpha: CGFloat(a) / 255)
  }
}
