import AVFoundation
import UIKit

/**
 * The film (FilmBox.kt): one AVPlayer drawing into an AVPlayerLayer (letterboxed, never cropped; the box clips to its
 * rounded corners), with the still on top until the first frame shows. It opens nothing until `loaded`, and it never
 * runs its own clock: follow() says where to be, and it re-seeks only when it drifts more than 0.25 s while playing
 * (0.04 s while paused); one seek at a time, the latest wins. HLS (.m3u8) plays natively.
 */
final class FilmBox: UIView {
  /** Once the film can play, with its length; -1 when it can't be opened. */
  var onReady: ((Double) -> Void)?

  var source = "" {
    didSet { if source != oldValue { reopen() } }
  }
  var poster = "" {
    didSet { if poster != oldValue { showPoster() } }
  }
  var loaded = false {
    didSet { if loaded != oldValue { reopen() } }
  }
  var muted = false {
    didSet { player?.isMuted = muted }
  }

  private let still = UIImageView()
  private let playerLayer = AVPlayerLayer()
  private var player: AVPlayer?
  private var item: AVPlayerItem?
  private var statusWatch: NSKeyValueObservation?
  private var frameWatch: NSKeyValueObservation?
  private var prepared = false
  private var seeking = false
  private var pendingSeek: Double?
  private var wantSec = 0.0
  private var wantPlaying = false
  private var wantAt = CACurrentMediaTime()
  private var rate = 1.0

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .black
    clipsToBounds = true
    playerLayer.videoGravity = .resizeAspect
    layer.addSublayer(playerLayer)
    still.contentMode = .scaleAspectFit
    addSubview(still)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not used")
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    playerLayer.frame = bounds
    CATransaction.commit()
    still.frame = bounds
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { release() } else if player == nil { reopen() }
  }

  private func showPoster() {
    guard !poster.isEmpty else {
      still.image = nil
      return
    }
    let wanted = poster
    let path = poster.hasPrefix("file://") ? (URL(string: poster)?.path ?? poster) : poster
    // a still never needs more pixels than the screen is wide
    let maxPx = max(1, (window?.screen ?? UIScreen.main).nativeBounds.width)
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      var image = UIImage(contentsOfFile: path)
      if let img = image, img.size.width * img.scale > maxPx {
        let scale = maxPx / (img.size.width * img.scale)
        image = img.preparingThumbnail(of: CGSize(width: img.size.width * img.scale * scale, height: img.size.height * img.scale * scale)) ?? img
      }
      DispatchQueue.main.async {
        guard let self, self.poster == wanted else { return }
        self.still.image = image
      }
    }
  }

  /** The time the film should show now: the last synced time, moved on by the clock while playing. */
  private func target() -> Double {
    wantPlaying ? wantSec + (CACurrentMediaTime() - wantAt) * rate : wantSec
  }

  func follow(sec: Double, playing: Bool, rate: Double) {
    wantSec = sec
    wantPlaying = playing
    wantAt = CACurrentMediaTime()
    self.rate = rate > 0 ? rate : 1
    guard let p = player, prepared, let it = item else { return }
    let at = p.currentTime().seconds
    let dur = it.duration.isNumeric ? it.duration.seconds : 0
    let inside = dur <= 0 || sec < dur - 0.05
    if playing && inside {
      if abs(at - sec) > 0.25 { seek(sec) }
      if p.rate != Float(self.rate) { p.rate = Float(self.rate) }
    } else {
      // past its end the film waits on its last picture
      if p.rate != 0 { p.pause() }
      if abs(at - sec) > 0.04 { seek(dur > 0 ? min(sec, dur) : sec) }
    }
  }

  private func seek(_ sec: Double) {
    guard let p = player else { return }
    if seeking {
      pendingSeek = sec
      return
    }
    seeking = true
    p.seek(to: CMTime(seconds: max(0, sec), preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self, weak p] _ in
      DispatchQueue.main.async {
        guard let self, let p, p === self.player else { return }
        self.seeking = false
        if let next = self.pendingSeek {
          self.pendingSeek = nil
          self.seek(next)
        } else if self.wantPlaying && abs(p.currentTime().seconds - self.target()) > 0.25 {
          self.seek(self.target())
        }
      }
    }
  }

  private func reopen() {
    release()
    still.isHidden = false
    guard loaded, !source.isEmpty, window != nil else { return }
    let url = Peaks.isRemote(source) ? URL(string: source) : Peaks.fileURL(source)
    guard let url else {
      onReady?(-1)
      return
    }
    AudioSession.forPlayback()
    let it = AVPlayerItem(url: url)
    it.audioTimePitchAlgorithm = .timeDomain
    let p = AVPlayer(playerItem: it)
    p.isMuted = muted
    p.actionAtItemEnd = .pause
    item = it
    player = p
    playerLayer.player = p
    statusWatch = it.observe(\.status, options: [.new]) { [weak self] it, _ in
      DispatchQueue.main.async { self?.statusChanged(it) }
    }
    frameWatch = playerLayer.observe(\.isReadyForDisplay, options: [.new]) { [weak self] layer, _ in
      DispatchQueue.main.async {
        if layer.isReadyForDisplay { self?.still.isHidden = true }
      }
    }
  }

  private func statusChanged(_ it: AVPlayerItem) {
    guard it === item, let p = player else { return }
    switch it.status {
    case .readyToPlay:
      if prepared { return }
      prepared = true
      onReady?(it.duration.isNumeric ? it.duration.seconds : 0)
      seek(target())
      if wantPlaying { p.rate = Float(rate) }
    case .failed:
      release()
      onReady?(-1)
    default:
      break
    }
  }

  private func release() {
    statusWatch?.invalidate()
    statusWatch = nil
    frameWatch?.invalidate()
    frameWatch = nil
    player?.pause()
    playerLayer.player = nil
    player = nil
    item = nil
    prepared = false
    seeking = false
    pendingSeek = nil
  }
}
