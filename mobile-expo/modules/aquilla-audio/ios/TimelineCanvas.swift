import UIKit

/**
 * The phone timeline on iOS: TimelineCanvas.kt ported to UIKit + Core Graphics, the same model JSON, look and gestures.
 * Weak phones: only what is on screen is drawn (a clip's full waveform is one filled shape built per visible column
 * from its peaks), and playback moves the picture on a CADisplayLink, not through JavaScript.
 *
 * Units are points throughout (Android's `d` density factor is 1 here). The playhead stays still in the middle and the
 * tracks slide; one finger scrubs (with a flick), two pinch to zoom; a picked clip has a grip on each edge, and a held
 * clip moves. Sliding the finger up while dragging a grip gives finer steps.
 */
final class TimelineCanvas: UIView {
  struct Events {
    var touch: () -> Void = {}
    var scrub: (Double, Bool) -> Void = { _, _ in }
    var tap: (String, String) -> Void = { _, _ in }
    var edit: (String, String, Double, Bool) -> Void = { _, _, _, _ in }
    var zoom: (Double) -> Void = { _ in }
  }

  var events = Events()

  private final class Row {
    let id: String, kind: String, name: String, fixed: CGFloat
    var top: CGFloat = 0, body: CGFloat = 0, bottom: CGFloat = 0
    var nameRect = CGRect.zero
    init(id: String, kind: String, name: String, fixed: CGFloat) {
      self.id = id; self.kind = kind; self.name = name; self.fixed = fixed
    }
  }

  private final class Clip {
    let id: String, row: String
    var at: Double, len: Double, from: Double
    let fileDur: Double, peaks: [Float], perSec: Double, label: String, style: String, long: Bool, lineId: String
    /** 0 none, 1 some approvals, 2 approved (the laptop's ✓ / ✓✓). */
    let ticks: Int
    init(id: String, row: String, at: Double, len: Double, from: Double, fileDur: Double, peaks: [Float], perSec: Double,
         label: String, style: String, long: Bool, lineId: String, ticks: Int) {
      self.id = id; self.row = row; self.at = at; self.len = len; self.from = from; self.fileDur = fileDur
      self.peaks = peaks; self.perSec = perSec; self.label = label; self.style = style; self.long = long
      self.lineId = lineId; self.ticks = ticks
    }
  }

  private struct LineBox { let id: String, at: Double, len: Double, label: String, text: String, speaker: String }

  private static let maxPps = 400.0

  private var rows: [Row] = []
  private var clips: [Clip] = []
  private var lines: [LineBox] = []
  private var dur = 1.0
  private var snap = true
  private var thumbs: CGImage?
  private var thumbsPath = ""
  private var thumbEvery = 2.0
  private var thumbCount = 0

  // colours
  private var cPlum = c("#984780"), cPaper = UIColor.white, cInk = c("#16203A"), cQuiet = c("#5B6B86")
  private var cSlate = c("#3D4B63"), cAmber = c("#B7791F"), cRed = c("#C8443A")
  private var kPanel = UIColor.white, kRule = c("#E3E6EA"), kSub = c("#6B7280"), kText = c("#1D2430")
  private var kChipEdge = c("#DFE3E8"), kChipSub = c("#8A929C"), kSelected = c("#1D9BE6")
  private var kTake = c("#23C179"), kTakeBody = c("#C2ECD6"), kTakeEdge = c("#61CF98"), kTakeStrip = c("#5CC98F"), kTakeWave = c("#169A5C")
  private var kAiBody = c("#E4D8FF"), kAiEdge = c("#B79BFF"), kAiStrip = c("#9F7AFF"), kAiWave = c("#6E3FE0")
  private var kSrcBody = c("#CFE7F7"), kSrcEdge = c("#7DB8E3"), kSrcWave = c("#0E9BD6")
  private var kLinesDot = c("#8EC3EA"), kFilmDot = c("#43464E"), kEmpty = c("#B8BFC8"), kHead = c("#1C2433")

  private static func c(_ s: String) -> UIColor { WaveCanvas.parse(s) ?? .gray }

  // the clock
  private var t = 0.0
  private var playing = false
  private var rate = 1.0
  private var syncedAt = CACurrentMediaTime()
  private var syncedT = 0.0
  private var pps = 90.0 // points per second

  // picking and editing
  private var selected = ""
  private var drag = 0 // 0 none, 1 scroll, 2 start grip, 3 end grip, 4 move, 5 pending hold
  private var downX: CGFloat = 0, downY: CGFloat = 0, lastX: CGFloat = 0, lastY: CGFloat = 0
  private var downT = 0.0
  private var editDelta = 0.0
  private var editBase = [0.0, 0.0, 0.0] // at, len, from at the start of the drag
  private var editValue = 0.0
  private var lastTick = Double.nan
  private var lastReport = 0.0
  private var pinching = false
  private let slop: CGFloat = 8
  private var samples: [(CGFloat, CFTimeInterval)] = []
  private var flingV = 0.0 // seconds of clock per second
  private var flinging = false
  private var holdWork: DispatchWorkItem?
  private var link: CADisplayLink?
  private var finger: UITouch?
  private let tick = UISelectionFeedbackGenerator()
  private let thud = UIImpactFeedbackGenerator(style: .medium)

  // fonts: the system's unless the model names bundled ones
  private var plain = UIFont.systemFont(ofSize: 13)
  private var bold = UIFont.systemFont(ofSize: 13, weight: .semibold)
  private var fontNames = ""
  private var plainName = "", boldName = ""
  private var muted = Set<String>()
  // a recording being made on the timeline: it grows from liveAt to the playhead
  private var liveRow = ""
  private var liveAt = 0.0
  private var livePeaks: [Float] = []
  private var livePerSec = 10.0

  private let rulerH: CGFloat = 24
  private let stripH: CGFloat = 22
  private let radius: CGFloat = 7
  private let gripW: CGFloat = 22
  private var waveTop: [CGFloat] = []

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    backgroundColor = .clear
    contentMode = .redraw
    isMultipleTouchEnabled = true
    let pinch = UIPinchGestureRecognizer(target: self, action: #selector(onPinch(_:)))
    pinch.cancelsTouchesInView = false
    addGestureRecognizer(pinch)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not used")
  }

  // ---------------------------------------------------------------- model

  func setModel(_ json: String) {
    guard let data = json.data(using: .utf8),
          let m = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
    func dbl(_ o: [String: Any], _ k: String, _ def: Double) -> Double { (o[k] as? NSNumber)?.doubleValue ?? def }
    func str(_ o: [String: Any], _ k: String, _ def: String = "") -> String { o[k] as? String ?? def }
    func floats(_ v: Any?) -> [Float] { (v as? [Any])?.map { ($0 as? NSNumber)?.floatValue ?? 0 } ?? [] }
    dur = max(1, dbl(m, "dur", 1))
    snap = (m["snap"] as? Bool) ?? true
    if let cs = m["colors"] as? [String: Any] {
      func col(_ k: String, _ old: UIColor) -> UIColor { WaveCanvas.parse(cs[k] as? String) ?? old }
      cPlum = col("plum", cPlum); cPaper = col("paper", cPaper); cInk = col("ink", cInk); cQuiet = col("quiet", cQuiet)
      cSlate = col("slate", cSlate); cAmber = col("amber", cAmber); cRed = col("red", cRed)
      kPanel = col("kPanel", kPanel); kRule = col("kRule", kRule); kSub = col("kSub", kSub); kText = col("kText", kText)
      kChipEdge = col("kChipEdge", kChipEdge); kChipSub = col("kChipSub", kChipSub); kSelected = col("kSelected", kSelected)
      kTake = col("kTake", kTake); kTakeBody = col("kTakeBody", kTakeBody); kTakeEdge = col("kTakeEdge", kTakeEdge)
      kTakeStrip = col("kTakeStrip", kTakeStrip); kTakeWave = col("kTakeWave", kTakeWave)
      kAiBody = col("kAiBody", kAiBody); kAiEdge = col("kAiEdge", kAiEdge); kAiStrip = col("kAiStrip", kAiStrip); kAiWave = col("kAiWave", kAiWave)
      kSrcBody = col("kSrcBody", kSrcBody); kSrcEdge = col("kSrcEdge", kSrcEdge); kSrcWave = col("kSrcWave", kSrcWave)
      kLinesDot = col("kLinesDot", kLinesDot); kFilmDot = col("kFilmDot", kFilmDot); kEmpty = col("kEmpty", kEmpty); kHead = col("kHead", kHead)
    }
    if let f = m["fonts"] as? [String: Any] {
      let names = "\(str(f, "plain"))|\(str(f, "bold"))|\(str(f, "serif"))"
      if names != fontNames {
        fontNames = names
        plainName = str(f, "plain")
        boldName = str(f, "bold")
      }
    }
    muted = Set((m["muted"] as? [Any])?.compactMap { $0 as? String } ?? [])
    if let lv = m["live"] as? [String: Any] {
      liveRow = str(lv, "row", "dub")
      liveAt = dbl(lv, "at", 0)
      livePerSec = dbl(lv, "perSec", 10)
      livePeaks = floats(lv["peaks"])
    } else {
      liveRow = ""
    }
    rows = ((m["rows"] as? [[String: Any]]) ?? []).map {
      Row(id: str($0, "id"), kind: str($0, "kind"), name: str($0, "name"), fixed: CGFloat(dbl($0, "h", 50)))
    }
    clips = ((m["clips"] as? [[String: Any]]) ?? []).map { o in
      let len = dbl(o, "len", 0)
      return Clip(
        id: str(o, "id"), row: str(o, "row"), at: dbl(o, "at", 0), len: len, from: dbl(o, "from", 0),
        fileDur: dbl(o, "fileDur", len), peaks: floats(o["peaks"]), perSec: dbl(o, "perSec", 10), label: str(o, "label"),
        style: str(o, "style", "recorded"), long: (o["long"] as? Bool) ?? false, lineId: str(o, "lineId"),
        ticks: (o["ticks"] as? NSNumber)?.intValue ?? 0
      )
    }
    lines = ((m["lines"] as? [[String: Any]]) ?? []).map {
      LineBox(id: str($0, "id"), at: dbl($0, "at", 0), len: dbl($0, "len", 0), label: str($0, "label"), text: str($0, "text"), speaker: str($0, "speaker"))
    }
    let film = m["film"] as? [String: Any]
    let tp = film.map { str($0, "thumbs") } ?? ""
    thumbEvery = film.map { dbl($0, "every", 2) } ?? 2
    thumbCount = (film?["count"] as? NSNumber)?.intValue ?? 0
    if tp != thumbsPath {
      thumbsPath = tp
      let path = tp.hasPrefix("file://") ? (URL(string: tp)?.path ?? tp) : tp
      thumbs = tp.isEmpty ? nil : UIImage(contentsOfFile: path)?.cgImage
    }
    if drag == 0 { layoutRows() }
    setNeedsDisplay()
  }

  private func font(_ name: String, _ size: CGFloat, _ weight: UIFont.Weight) -> UIFont {
    if !name.isEmpty, let f = UIFont(name: name, size: size) { return f }
    return UIFont.systemFont(ofSize: size, weight: weight)
  }

  private func plainFont(_ size: CGFloat) -> UIFont { font(plainName, size, .regular) }
  private func boldFont(_ size: CGFloat) -> UIFont { font(boldName, size, .semibold) }

  func select(_ id: String) {
    selected = id
    setNeedsDisplay()
  }

  func setZoom(_ value: Double) {
    pps = min(Self.maxPps, max(minPps(), value))
    setNeedsDisplay()
  }

  func sync(sec: Double, playing: Bool, rate: Double) {
    // a finger on the tracks wins over the clock
    if drag == 1 || flinging { return }
    t = min(dur, max(0, sec))
    syncedT = t
    syncedAt = CACurrentMediaTime()
    self.rate = rate
    self.playing = playing
    updateLink()
    setNeedsDisplay()
  }

  private func updateLink() {
    let want = (playing || flinging) && window != nil
    if want, link == nil {
      let l = CADisplayLink(target: self, selector: #selector(frameStep))
      l.add(to: .main, forMode: .common)
      link = l
    } else if !want, let l = link {
      l.invalidate()
      link = nil
    }
  }

  @objc private func frameStep() {
    if flinging {
      let dt = 1.0 / 60
      flingV *= 0.95
      t = min(dur, max(0, t + flingV * dt))
      setNeedsDisplay()
      report(false)
      if abs(flingV) < 0.05 || t <= 0 || t >= dur {
        flinging = false
        report(true)
        updateLink()
      }
      return
    }
    if !playing { updateLink(); return }
    t = min(dur, syncedT + (CACurrentMediaTime() - syncedAt) * rate)
    setNeedsDisplay()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      playing = false
      flinging = false
      holdWork?.cancel()
    }
    updateLink()
  }

  private func minPps() -> Double { bounds.width == 0 ? 3 : max(3, (Double(bounds.width) - 48) / dur) }

  override func layoutSubviews() {
    super.layoutSubviews()
    layoutRows()
    setNeedsDisplay()
  }

  /** Each lane: its name above, then its body at the model's height; a short phone squeezes every lane down to 55 %. */
  private func layoutRows() {
    let strips = CGFloat(rows.count) * (stripH + 4)
    let fixedSum = rows.reduce(CGFloat(0)) { $0 + $1.fixed }
    let room = bounds.height - rulerH - strips - 6
    let squeeze: CGFloat = bounds.height > 0 && room < fixedSum ? max(0.55, room / fixedSum) : 1
    var y = rulerH
    for row in rows {
      row.top = y
      row.body = y + stripH
      row.bottom = row.body + row.fixed * squeeze
      y = row.bottom + 4
    }
  }

  // ---------------------------------------------------------------- drawing

  private func xOf(_ sec: Double) -> CGFloat { bounds.width / 2 + CGFloat((sec - t) * pps) }
  private func secOf(_ x: CGFloat) -> Double { t + Double(x - bounds.width / 2) / pps }

  private func clipView(_ c: Clip) -> (Double, Double, Double) {
    if c.id == selected, (2...4).contains(drag) {
      let at = editBase[0], len = editBase[1], from = editBase[2]
      switch drag {
      case 2: return (at + (editValue - from), len - (editValue - from), editValue)
      case 3: return (at, editValue - from, from)
      default: return (editValue, len, from)
      }
    }
    return (c.at, c.len, c.from)
  }

  override func draw(_ rect: CGRect) {
    guard let ctx = UIGraphicsGetCurrentContext() else { return }
    let w = bounds.width
    let h = bounds.height
    if w <= 0 || h <= 0 { return }
    // the one panel, rounded, holding the ruler and the lanes
    ctx.addPath(UIBezierPath(roundedRect: bounds, cornerRadius: 14).cgPath)
    ctx.clip()
    ctx.setFillColor(kPanel.cgColor)
    ctx.fill(bounds)
    let left = secOf(0)
    let right = secOf(w)
    drawRuler(ctx, left, right)
    for row in rows {
      drawName(ctx, row)
      switch row.kind {
      case "lines": drawLines(ctx, row, left, right)
      case "film": drawFilm(ctx, row)
      default: drawClips(ctx, row, left, right)
      }
    }
    // the still playhead: a dark line with a round head at the ruler's foot
    let x = w / 2
    ctx.setFillColor((liveRow.isEmpty ? kHead : cRed).cgColor)
    ctx.fill(CGRect(x: x - 1, y: rulerH - 2, width: 2, height: h - rulerH + 2))
    ctx.fillEllipse(in: CGRect(x: x - 6, y: rulerH - 6, width: 12, height: 12))
    if (2...4).contains(drag) { drawMagnifier(ctx) }
  }

  /** Draws `s` with its baseline at `y` (Android's drawText), left, centred or right of `x`. */
  @discardableResult
  private func text(_ s: String, _ x: CGFloat, _ y: CGFloat, _ font: UIFont, _ color: UIColor, align: Int = 0) -> CGFloat {
    let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color]
    let size = (s as NSString).size(withAttributes: attrs)
    let ox = align == 0 ? x : (align == 1 ? x - size.width / 2 : x - size.width)
    (s as NSString).draw(at: CGPoint(x: ox, y: y - font.ascender), withAttributes: attrs)
    return size.width
  }

  private func width(_ s: String, _ font: UIFont) -> CGFloat {
    (s as NSString).size(withAttributes: [.font: font]).width
  }

  /** One line of text cut with "…" to fit `room`. */
  private func fitted(_ s: String, _ x: CGFloat, _ y: CGFloat, _ room: CGFloat, _ font: UIFont, _ color: UIColor) {
    if room <= 0 || s.isEmpty { return }
    let p = NSMutableParagraphStyle()
    p.lineBreakMode = .byTruncatingTail
    let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color, .paragraphStyle: p]
    (s as NSString).draw(in: CGRect(x: x, y: y - font.ascender, width: room, height: font.lineHeight + 1), withAttributes: attrs)
  }

  private func clock(_ s: Double, tenths: Bool) -> String {
    let m = Int(s / 60)
    let sec = s - Double(m) * 60
    return tenths ? String(format: "%d:%04.1f", m, sec) : String(format: "%d:%02d", m, Int(sec.rounded()))
  }

  /** The laptop's ruler: a tick down from near the top at each step, the time just right of it in small mono. */
  private func drawRuler(_ ctx: CGContext, _ left: Double, _ right: Double) {
    let steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300]
    let step = steps.first { $0 * pps >= 80 } ?? 600
    let mono = UIFont.monospacedDigitSystemFont(ofSize: 11, weight: .regular)
    ctx.setFillColor(kRule.cgColor)
    ctx.fill(CGRect(x: 0, y: rulerH - 1, width: bounds.width, height: 1))
    var s = (max(0, left - step) / step).rounded(.down) * step
    while s <= min(dur, right + step) {
      let x = xOf(s)
      ctx.setFillColor(kRule.cgColor)
      ctx.fill(CGRect(x: x, y: 5, width: 1, height: rulerH - 5))
      text(clock(s, tenths: step < 1), x + 4, 16, mono, kSub)
      s += step
    }
  }

  /** A lane's small name above it, after a dot in its colour. */
  private func drawName(_ ctx: CGContext, _ row: Row) {
    let f = boldFont(12.5)
    let isMuted = muted.contains(row.id)
    let x: CGFloat = 12
    let base = row.body - 6
    let dot: UIColor = row.kind == "lines" ? kLinesDot : row.kind == "film" ? kFilmDot : (row.id == "src" ? kSrcWave : kTake)
    ctx.setFillColor(dot.cgColor)
    ctx.fillEllipse(in: CGRect(x: x, y: base - 8, width: 7, height: 7))
    let words = isMuted ? "\(row.name) · muted" : row.name
    let tw = text(words, x + 12, base, f, isMuted ? kChipSub : kSub)
    row.nameRect = CGRect(x: 0, y: row.top, width: x + 12 + tw + 14, height: row.body - row.top)
  }

  private func roundRect(_ ctx: CGContext, _ r: CGRect, _ rad: CGFloat, fill: UIColor? = nil, stroke: UIColor? = nil, width lw: CGFloat = 1, dash: [CGFloat]? = nil) {
    let p = UIBezierPath(roundedRect: r, cornerRadius: min(rad, r.width / 2, r.height / 2)).cgPath
    if let fill {
      ctx.addPath(p)
      ctx.setFillColor(fill.cgColor)
      ctx.fillPath()
    }
    if let stroke {
      ctx.saveGState()
      ctx.addPath(p)
      ctx.setStrokeColor(stroke.cgColor)
      ctx.setLineWidth(lw)
      if let dash { ctx.setLineDash(phase: 0, lengths: dash) }
      ctx.strokePath()
      ctx.restoreGState()
    }
  }

  /** Line chips: white with a thin grey edge, edge to edge; the words, the speaker small under them. */
  private func drawLines(_ ctx: CGContext, _ row: Row, _ left: Double, _ right: Double) {
    let cur = lines.firstIndex { t >= $0.at && t < $0.at + $0.len }
    for (i, l) in lines.enumerated() {
      if l.at + l.len < left || l.at > right { continue }
      let x0 = xOf(l.at), x1 = xOf(l.at + l.len)
      var r = CGRect(x: x0 + 0.5, y: row.body + 1, width: x1 - x0 - 1, height: row.bottom - row.body - 2)
      if r.width <= 0 { continue }
      let on = i == cur
      roundRect(ctx, r, radius, fill: kPanel)
      if on { r = r.insetBy(dx: 1, dy: 1) }
      roundRect(ctx, r, radius, stroke: on ? kSelected : kChipEdge, width: on ? 2 : 1)
      // the words start at the screen's left when the line began off screen
      let tx = max(r.minX, 0) + 9
      let room = r.maxX - tx - 8
      if room < 10 { continue }
      let h = r.height
      let hasSpeaker = !l.speaker.isEmpty && h > 34
      let y = hasSpeaker ? r.minY + h / 2 - 1 : r.midY + 4.5
      fitted(l.text, tx, y, room, plainFont(13), kText)
      if hasSpeaker { fitted(l.speaker, tx, y + 15, room, plainFont(11), kChipSub) }
    }
  }

  private func drawFilm(_ ctx: CGContext, _ row: Row) {
    let h = row.bottom - row.body
    if h <= 0 { return }
    let tileW = h * 16 / 9
    // tiles sit on the clock, each showing the picture at its own left edge
    let tileSec = Double(tileW) / pps
    var s = (max(0, secOf(0)) / tileSec).rounded(.down) * tileSec
    while s < dur && xOf(s) < bounds.width {
      let x = xOf(s)
      let dst = CGRect(x: x, y: row.body, width: tileW - 1, height: h)
      if let img = thumbs, thumbCount > 0 {
        let i = min(thumbCount - 1, Int(s / thumbEvery))
        let tw = img.width / thumbCount
        if let tile = img.cropping(to: CGRect(x: i * tw, y: 0, width: tw, height: img.height)) {
          UIImage(cgImage: tile).draw(in: dst)
        }
      } else {
        ctx.setFillColor(cSlate.cgColor)
        ctx.fill(dst)
      }
      s += tileSec
    }
  }

  /**
   * Take clips: the track's green (violet for an AI voice, blue for the source recording) with a strip across the top
   * holding "Take 1" and its ✓ / ✓✓, and the full waveform under it. A line with no take is a dashed "Record" slot.
   */
  private func drawClips(_ ctx: CGContext, _ row: Row, _ left: Double, _ right: Double) {
    let w = bounds.width
    for c in clips where c.row == row.id {
      let (at, len, from) = clipView(c)
      if at + len < left || at > right { continue }
      let x0 = xOf(at), x1 = xOf(at + len)
      let r = CGRect(x: x0 + 0.5, y: row.body + 1, width: max(1, x1 - x0 - 1), height: row.bottom - row.body - 2)
      if c.style == "empty" {
        roundRect(ctx, r, radius, stroke: kEmpty, width: 1.2, dash: [6, 5])
        let lx = max(r.minX, 0) + 10
        fitted(c.label, lx, r.midY + 4.5, r.maxX - lx - 6, boldFont(13), kSub)
        continue
      }
      let body: UIColor, edge: UIColor, strip: UIColor, ink: UIColor
      switch c.style {
      case "ai": (body, edge, strip, ink) = (kAiBody, kAiEdge, kAiStrip, kAiWave)
      case "source": (body, edge, strip, ink) = (kSrcBody, kSrcEdge, kSrcEdge, kSrcWave)
      default: (body, edge, strip, ink) = (kTakeBody, kTakeEdge, kTakeStrip, kTakeWave)
      }
      roundRect(ctx, r, radius, fill: body)
      let hasStrip = c.style != "source"
      let stripB = r.minY + 17
      if hasStrip {
        ctx.saveGState()
        ctx.clip(to: CGRect(x: r.minX, y: r.minY, width: r.width, height: stripB - r.minY))
        roundRect(ctx, r, radius, fill: strip)
        ctx.restoreGState()
      }
      if c.style == "free" {
        roundRect(ctx, r, radius, stroke: kTakeWave, width: 1.5, dash: [6, 5])
      } else {
        roundRect(ctx, r, radius, stroke: edge, width: 1)
      }
      if c.long { roundRect(ctx, r, radius, stroke: cAmber, width: 2.5) }
      drawWave(ctx, c.peaks, c.perSec, from, at, len, hasStrip ? stripB + 3 : r.minY + 4, r.maxY - 4, ink)
      if hasStrip {
        // "Take 1" at its left (or at the screen's left when it began off screen), ✓ / ✓✓ at its right
        let ticks = c.ticks == 2 ? "✓✓" : c.ticks == 1 ? "✓" : ""
        let f = boldFont(11.5)
        let tw = ticks.isEmpty ? 0 : width(ticks, f)
        let words = c.long ? (c.label.isEmpty ? "runs long" : "\(c.label) · runs long") : c.label
        let lx = max(r.minX, 0) + 6
        fitted(words, lx, stripB - 4.5, min(r.maxX, w) - lx - tw - 12, f, .white)
        if !ticks.isEmpty && r.width > tw + 16 { text(ticks, min(r.maxX, w) - tw - 6, stripB - 4.5, f, .white) }
      }
      if c.id == selected { drawPicked(ctx, r) }
    }
    if liveRow == row.id { drawLive(ctx, row) }
  }

  /** A filled shape mirrored about `mid` through `n + 1` columns `step` apart from `x0` (never past `x1`). */
  private func fillWave(_ ctx: CGContext, _ x0: CGFloat, _ x1: CGFloat, _ step: CGFloat, _ n: Int, _ mid: CGFloat, _ color: UIColor) {
    let path = CGMutablePath()
    path.move(to: CGPoint(x: x0, y: mid - waveTop[0]))
    if n >= 1 { for k in 1...n { path.addLine(to: CGPoint(x: min(x1, x0 + CGFloat(k) * step), y: mid - waveTop[k])) } }
    for k in stride(from: n, through: 0, by: -1) { path.addLine(to: CGPoint(x: min(x1, x0 + CGFloat(k) * step), y: mid + waveTop[k])) }
    path.closeSubpath()
    ctx.addPath(path)
    ctx.setFillColor(color.cgColor)
    ctx.fillPath()
  }

  /** A clip's FULL waveform (never bars) over the visible columns, from its peaks (`perSec` a second, from `from`). */
  private func drawWave(_ ctx: CGContext, _ p: [Float], _ perSec: Double, _ from: Double, _ at: Double, _ len: Double, _ top: CGFloat, _ bottom: CGFloat, _ color: UIColor) {
    if p.isEmpty || bottom <= top { return }
    let mid = (top + bottom) / 2
    let half = (bottom - top) / 2 * 0.94
    let start = xOf(at) + 1
    let x1 = min(xOf(at + len) - 1, bounds.width)
    let step: CGFloat = 1.5
    // columns stay fixed to the clip, not the screen, so a clip entering from the left doesn't shimmer as it moves
    let x0 = start >= 0 ? start : start + (-start / step).rounded(.up) * step
    if x1 <= x0 { return }
    let n = Int((x1 - x0) / step) + 1
    if waveTop.count < n + 1 { waveTop = [CGFloat](repeating: 0, count: n + 1) }
    for k in 0...n {
      let x = min(x1, x0 + CGFloat(k) * step)
      let s0 = secOf(x) - at + from
      let s1 = secOf(x + step) - at + from
      let i0 = max(0, Int(s0 * perSec))
      let i1 = min(p.count, max(i0 + 1, Int(s1 * perSec)))
      var m: Float = 0
      if i0 < i1 { for i in i0..<i1 where p[i] > m { m = p[i] } }
      waveTop[k] = max(0.6, CGFloat(min(1, m)) * half)
    }
    fillWave(ctx, x0, x1, step, n, mid, color)
  }

  /** The recording being made: a plum wash from where it started to the playhead, its levels, and its length. */
  private func drawLive(_ ctx: CGContext, _ row: Row) {
    let len = max(0.05, t - liveAt)
    let x0 = xOf(liveAt), x1 = xOf(liveAt + len)
    let r = CGRect(x: x0 + 1, y: row.body + 2, width: max(x0 + 8, x1) - x0 - 1, height: row.bottom - row.body - 4)
    roundRect(ctx, r, 14, fill: cPaper)
    roundRect(ctx, r, 14, fill: cPlum.withAlphaComponent(0.16))
    roundRect(ctx, r, 14, stroke: cPlum, width: 2)
    drawWave(ctx, livePeaks, livePerSec, 0, liveAt, len, r.minY + 24, r.maxY - 8, cPlum)
    let lx = max(r.minX, 0) + 14
    ctx.setFillColor(cRed.cgColor)
    ctx.fillEllipse(in: CGRect(x: lx - 4, y: r.minY + 10, width: 8, height: 8))
    text(String(format: "%.1f s", len), lx + 9, r.minY + 19, boldFont(14), cPlum)
  }

  /** The picked clip: a blue frame and a big grip on each edge. */
  private func drawPicked(_ ctx: CGContext, _ r: CGRect) {
    roundRect(ctx, r, radius, stroke: kSelected, width: 2)
    roundRect(ctx, CGRect(x: r.minX - gripW + 4, y: r.minY, width: gripW, height: r.height), 8, fill: kSelected)
    roundRect(ctx, CGRect(x: r.maxX - 4, y: r.minY, width: gripW, height: r.height), 8, fill: kSelected)
    ctx.setFillColor(UIColor.white.cgColor)
    for gx in [r.minX - gripW / 2 + 4, r.maxX + gripW / 2 - 4] {
      let cy = r.midY
      ctx.fill(CGRect(x: gx - 3, y: cy - 12, width: 1.5, height: 24))
      ctx.fill(CGRect(x: gx + 1.5, y: cy - 12, width: 1.5, height: 24))
    }
  }

  /** While a grip moves: the waveform around the edge, much larger, with where it lands on the file's clock. */
  private func drawMagnifier(_ ctx: CGContext) {
    guard let c = clips.first(where: { $0.id == selected }) else { return }
    let (vAt, vLen, vFrom) = clipView(c)
    let edgeClock = drag == 3 ? vAt + vLen : vAt
    let edgeFile = drag == 3 ? vFrom + vLen : vFrom
    let bw: CGFloat = min(300, bounds.width - 16)
    let bh: CGFloat = 196
    let cx = min(max(lastX, bw / 2 + 8), bounds.width - bw / 2 - 8)
    let row = rows.first { $0.id == c.row }
    let top = min(max(4, (row?.body ?? downY) - bh + 34 - 60), bounds.height - bh - 4)
    let r = CGRect(x: cx - bw / 2, y: top, width: bw, height: bh)
    roundRect(ctx, r.offsetBy(dx: 0, dy: 3), 22, fill: UIColor.black.withAlphaComponent(0.2))
    roundRect(ctx, r, 22, fill: cPaper)
    // 1.2 s of the file around the edge: the kept side in green, the part cut away in grey
    let span = 1.2
    let wl = r.minX + 18, wr = r.maxX - 18
    let mid = r.minY + 52
    let half: CGFloat = 38
    let fromSec = edgeFile - span / 2
    let lh = CGRect(x: wl, y: r.minY, width: (wr - wl) / 2, height: r.height)
    let rh = CGRect(x: (wl + wr) / 2, y: r.minY, width: (wr - wl) / 2, height: r.height)
    ctx.saveGState()
    if drag == 3 { ctx.clip(to: lh) } else if drag == 2 { ctx.clip(to: rh) }
    drawMagWave(ctx, c, fromSec, span, wl, wr, mid, half, kTakeWave)
    ctx.restoreGState()
    if drag == 2 || drag == 3 {
      ctx.saveGState()
      ctx.clip(to: drag == 3 ? rh : lh)
      drawMagWave(ctx, c, fromSec, span, wl, wr, mid, half, kEmpty)
      ctx.restoreGState()
    }
    let ex = (wl + wr) / 2
    ctx.setFillColor(cInk.cgColor)
    ctx.fill(CGRect(x: ex - 1.25, y: mid - half - 6, width: 2.5, height: half * 2 + 12))
    let word = drag == 3 ? "Ends at" : "Starts at"
    text("\(word) \(clock(edgeClock, tenths: true))", r.midX, r.minY + 128, boldFont(20), cInk, align: 1)
    let fine = fineFactor(lastY) < 1
    text(fine ? "Finer steps: \(stepFor(fineFactor(lastY))) s" : "Slide up for finer steps", r.midX, r.minY + 156, plainFont(15), cQuiet, align: 1)
  }

  private func drawMagWave(_ ctx: CGContext, _ c: Clip, _ fromSec: Double, _ lenSec: Double, _ wl: CGFloat, _ wr: CGFloat, _ mid: CGFloat, _ half: CGFloat, _ color: UIColor) {
    let p = c.peaks
    if p.isEmpty { return }
    let step: CGFloat = 1.5
    let n = Int((wr - wl) / step) + 1
    if waveTop.count < n + 1 { waveTop = [CGFloat](repeating: 0, count: n + 1) }
    for k in 0...n {
      let s0 = fromSec + Double(CGFloat(k) * step / (wr - wl)) * lenSec
      let s1 = fromSec + Double(CGFloat(k + 1) * step / (wr - wl)) * lenSec
      var m: Float = 0
      if s1 > 0 && s0 < c.fileDur {
        let i0 = max(0, Int(s0 * c.perSec))
        let i1 = min(p.count, max(i0 + 1, Int(s1 * c.perSec)))
        if i0 < i1 { for i in i0..<i1 where p[i] > m { m = p[i] } }
      }
      waveTop[k] = max(0.6, CGFloat(min(1, m)) * half)
    }
    fillWave(ctx, wl, wr, step, n, mid, color)
  }

  // ---------------------------------------------------------------- touch

  @objc private func onPinch(_ g: UIPinchGestureRecognizer) {
    switch g.state {
    case .began:
      if (2...4).contains(drag) { g.isEnabled = false; g.isEnabled = true; return }
      holdWork?.cancel()
      pinching = true
      drag = 0
    case .changed:
      pps = min(Self.maxPps, max(minPps(), pps * Double(g.scale)))
      g.scale = 1
      setNeedsDisplay()
    case .ended, .cancelled, .failed:
      if pinching { events.zoom(pps) }
    default: break
    }
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
    if finger != nil {
      // a second finger: a pinch, never a scrub or a hold
      holdWork?.cancel()
      if drag == 5 || drag == 1 { drag = 0 }
      return
    }
    guard let touch = touches.first else { return }
    finger = touch
    let p = touch.location(in: self)
    if flinging {
      flinging = false
      updateLink()
      events.scrub(t, true)
    }
    playing = false
    updateLink()
    events.touch()
    downX = p.x; downY = p.y; lastX = p.x; lastY = p.y
    downT = t
    pinching = false
    samples = [(p.x, touch.timestamp)]
    drag = 0
    guard let c = clips.first(where: { $0.id == selected }), let row = rows.first(where: { $0.id == c.row }),
          p.y >= row.body - 10, p.y <= row.bottom + 10 else { return }
    let x0 = xOf(c.at), x1 = xOf(c.at + c.len)
    let start = abs(p.x - (x0 - gripW / 2)) < gripW
    let end = abs(p.x - (x1 + gripW / 2)) < gripW
    if start || end {
      // the nearer grip wins when a short clip puts both under the finger
      drag = start && end ? (abs(p.x - x0) < abs(p.x - x1) ? 2 : 3) : (start ? 2 : 3)
      editBase = [c.at, c.len, c.from]
      editValue = drag == 2 ? c.from : c.from + c.len
      editDelta = 0
      lastTick = editValue
      tick.selectionChanged()
      setNeedsDisplay()
    } else if p.x > x0 && p.x < x1 {
      drag = 5
      let work = DispatchWorkItem { [weak self] in
        guard let self, self.drag == 5, let c = self.clips.first(where: { $0.id == self.selected }) else { return }
        self.drag = 4
        self.editBase = [c.at, c.len, c.from]
        self.editValue = c.at
        self.editDelta = 0
        self.thud.impactOccurred()
        self.setNeedsDisplay()
      }
      holdWork = work
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.42, execute: work)
    }
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
    guard let touch = finger, touches.contains(touch) else { return }
    let p = touch.location(in: self)
    samples.append((p.x, touch.timestamp))
    if samples.count > 6 { samples.removeFirst() }
    if pinching || (event?.allTouches?.filter { $0.phase != .ended && $0.phase != .cancelled }.count ?? 1) > 1 { return }
    let dx = p.x - lastX
    if (2...4).contains(drag) {
      editDelta += Double(dx) / pps * fineFactor(p.y)
      lastY = p.y
      applyEdit()
    } else if drag == 0 || drag == 5 {
      if abs(p.x - downX) > slop || abs(p.y - downY) > slop {
        holdWork?.cancel()
        drag = 1
      }
    }
    if drag == 1 {
      t = min(dur, max(0, downT - Double(p.x - downX) / pps))
      setNeedsDisplay()
      report(false)
    }
    lastX = p.x
    lastY = p.y
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
    finish(touches, cancelled: false)
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
    finish(touches, cancelled: true)
  }

  private func finish(_ touches: Set<UITouch>, cancelled: Bool) {
    guard let touch = finger, touches.contains(touch) else { return }
    finger = nil
    holdWork?.cancel()
    let p = touch.location(in: self)
    let was = drag
    drag = 0
    if pinching {
      pinching = false
      return
    }
    switch was {
    case 1:
      // points a second over the last few samples
      var vx = 0.0
      if let a = samples.first, let b = samples.last, b.1 - a.1 > 0.005 { vx = Double(b.0 - a.0) / (b.1 - a.1) }
      if !cancelled && abs(vx) > 300 {
        flingV = -vx / pps
        flinging = true
        updateLink()
      } else {
        report(true)
      }
    case 2, 3, 4:
      if let c = clips.first(where: { $0.id == selected }), !cancelled {
        let kind = was == 2 ? "start" : was == 3 ? "end" : "move"
        // keep the new place drawn until the screen sends the changed model
        switch was {
        case 2:
          c.at = editBase[0] + (editValue - editBase[2]); c.len = editBase[1] - (editValue - editBase[2]); c.from = editValue
        case 3: c.len = editValue - editBase[2]
        default: c.at = editValue
        }
        events.edit(c.id, kind, editValue, true)
      }
      setNeedsDisplay()
    default:
      if !cancelled { tap(p.x, p.y) }
    }
    samples = []
  }

  /** Slide the finger up while dragging for finer steps: a quarter, then a tenth, of the movement. */
  private func fineFactor(_ y: CGFloat) -> Double {
    let up = downY - y
    return up > 150 ? 0.1 : up > 60 ? 0.25 : 1
  }

  private func stepFor(_ f: Double) -> String { f <= 0.1 ? "0.01" : f <= 0.25 ? "0.05" : "0.1" }

  private func applyEdit() {
    guard let c = clips.first(where: { $0.id == selected }) else { return }
    let at = editBase[0], len = editBase[1], from = editBase[2]
    let f = fineFactor(lastY)
    let step = Double(stepFor(f)) ?? 0.1
    let minLen = 0.3
    func clampV(_ v: Double) -> Double {
      switch drag {
      case 2: return min(max(v, 0), from + len - minLen)
      case 3: return min(max(v, from + minLen), c.fileDur)
      default: return max(0, v)
      }
    }
    var v: Double
    switch drag {
    case 2: v = clampV(from + editDelta)
    case 3: v = clampV(from + len + editDelta)
    default: v = clampV(at + editDelta)
    }
    v = (v / step).rounded() * step
    // snapping (never while the steps are fine): line edges, the playhead, other clips' edges
    if snap && f >= 1 {
      let clockEdge = drag == 4 ? v : at + (v - from)
      let moveEnd = drag == 4 ? v + len : Double.nan
      var best = Double.nan
      var bestGap = 0.1
      func near(_ target: Double, _ edge: Double) {
        let g = abs(target - edge)
        if g < bestGap { bestGap = g; best = target - edge }
      }
      var edges: [Double] = []
      for l in lines { edges.append(l.at); edges.append(l.at + l.len) }
      edges.append(t)
      for o in clips where o.id != c.id && o.row == c.row { edges.append(o.at); edges.append(o.at + o.len) }
      for e in edges {
        near(e, clockEdge)
        if !moveEnd.isNaN { near(e, moveEnd) }
      }
      if !best.isNaN { v += best }
      v = clampV(v)
    }
    editValue = v
    if lastTick.isNaN || abs(v - lastTick) >= step - 1e-6 {
      lastTick = v
      tick.selectionChanged()
    }
    let now = CACurrentMediaTime()
    if now - lastReport > 0.06 {
      lastReport = now
      events.edit(c.id, drag == 2 ? "start" : drag == 3 ? "end" : "move", v, false)
    }
    setNeedsDisplay()
  }

  private func report(_ done: Bool) {
    let now = CACurrentMediaTime()
    if done || now - lastReport > 0.04 {
      lastReport = now
      events.scrub(t, done)
    }
  }

  private func tap(_ x: CGFloat, _ y: CGFloat) {
    for row in rows {
      if row.nameRect.contains(CGPoint(x: x, y: y)) { events.tap("name", row.id); return }
      if y < row.body || y > row.bottom { continue }
      let s = secOf(x)
      if row.kind == "lines" {
        let l = lines.first { s >= $0.at && s < $0.at + $0.len }
        events.tap(l != nil ? "line" : "none", l?.id ?? "")
        return
      }
      // the topmost (last drawn) clip under the finger wins
      guard let c = clips.last(where: { $0.row == row.id && s >= $0.at - 0.05 && s <= $0.at + $0.len + 0.05 }) else {
        events.tap("none", row.id)
        return
      }
      switch c.style {
      case "empty": events.tap("empty", c.lineId)
      case "source": events.tap("source", c.lineId)
      default: events.tap("clip", c.id)
      }
      return
    }
    events.tap("none", "")
  }
}
