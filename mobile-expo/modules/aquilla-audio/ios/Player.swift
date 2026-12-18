import AVFoundation

/**
 * One AVPlayer (Player.kt). A path plays from the file; an http(s) URL streams (AVPlayer buffers only around what is
 * playing). A 20 ms check on the main queue stops at `toSec`, jumps over a deleted part and sets the volume for the
 * Station's gain and fades: nothing is decoded or rewritten, the edits are applied as it plays.
 *
 * Gain: below 0 dB the player's volume turns it down. AVPlayer's volume can't go above 1, so a boost above 0 dB plays
 * at 0 dB (Android boosts it with a LoudnessEnhancer). Rate keeps the pitch (the time-domain stretcher, for speech).
 *
 * Calls come from the JS thread while the check and the notifications run on the main queue, so every touch of the
 * player's state holds `lock` (Android's synchronized).
 */
final class Player {
  var onEnded: ((Bool) -> Void)?

  private let lock = NSRecursiveLock()
  private var player: AVPlayer?
  private var item: AVPlayerItem?
  private var statusWatch: NSKeyValueObservation?
  private var timeWatch: Any?
  private var observers: [NSObjectProtocol] = []
  private var started: ((Error?) -> Void)?
  private var fromSec = 0.0
  private var toSec = 0.0
  private var skipFrom = 0.0
  private var skipTo = 0.0
  private var gainDb = 0.0
  private var fadeIn = 0.0
  private var fadeOut = 0.0
  private var rate = 1.0
  private var skipping = false

  func play(_ source: String, fromSec: Double, toSec: Double, rate: Double, started: @escaping (Error?) -> Void) {
    lock.lock()
    defer { lock.unlock() }
    releaseLocked()
    guard let url = Peaks.isRemote(source) ? URL(string: source) : Peaks.fileURL(source) else {
      started(AquillaAudioError.message("Couldn't play that"))
      return
    }
    AudioSession.forPlayback()
    self.fromSec = fromSec
    self.toSec = toSec
    self.rate = rate > 0 ? rate : 1
    skipFrom = 0
    skipTo = 0
    gainDb = 0
    fadeIn = 0
    fadeOut = 0
    self.started = started
    let item = AVPlayerItem(url: url)
    item.audioTimePitchAlgorithm = .timeDomain
    let p = AVPlayer(playerItem: item)
    p.automaticallyWaitsToMinimizeStalling = Peaks.isRemote(source)
    self.item = item
    player = p
    statusWatch = item.observe(\.status, options: [.new]) { [weak self] it, _ in
      DispatchQueue.main.async { self?.statusChanged(it) }
    }
    let center = NotificationCenter.default
    observers.append(center.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
      self?.ended(item, failed: false)
    })
    observers.append(center.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: item, queue: .main) { [weak self] _ in
      self?.ended(item, failed: true)
    })
  }

  private func statusChanged(_ it: AVPlayerItem) {
    lock.lock()
    defer { lock.unlock() }
    guard it === item, let p = player else { return }
    switch it.status {
    case .readyToPlay:
      guard let done = started else { return }
      started = nil
      let begin = {
        self.lock.lock()
        defer { self.lock.unlock() }
        guard it === self.item else { return }
        p.playImmediately(atRate: Float(self.rate))
        self.startWatch()
        done(nil)
      }
      if fromSec > 0 {
        p.seek(to: CMTime(seconds: fromSec, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) { _ in
          DispatchQueue.main.async(execute: begin)
        }
      } else {
        begin()
      }
    case .failed:
      let error = it.error ?? AquillaAudioError.message("Couldn't play that")
      if let done = started {
        started = nil
        releaseLocked()
        done(error)
      } else {
        ended(it, failed: true)
      }
    default:
      break
    }
  }

  private func ended(_ it: AVPlayerItem, failed: Bool) {
    lock.lock()
    let mine = it === item
    if mine { stopWatch() }
    let cb = onEnded
    lock.unlock()
    if mine { cb?(failed) }
  }

  private func startWatch() {
    stopWatch()
    guard let p = player else { return }
    timeWatch = p.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 50), queue: .main) { [weak self] t in
      self?.tick(t.seconds)
    }
  }

  private func stopWatch() {
    if let w = timeWatch { player?.removeTimeObserver(w) }
    timeWatch = nil
  }

  private func tick(_ at: Double) {
    lock.lock()
    guard let p = player else {
      lock.unlock()
      return
    }
    let playing = p.rate != 0
    if playing && toSec > 0 && at >= toSec {
      p.pause()
      stopWatch()
      let cb = onEnded
      lock.unlock()
      cb?(false)
      return
    }
    if playing && !skipping && skipTo > skipFrom && at >= skipFrom && at < skipTo {
      skipping = true
      p.seek(to: CMTime(seconds: skipTo, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
        self?.lock.lock()
        self?.skipping = false
        self?.lock.unlock()
      }
    }
    applyVolume(p, at: at)
    lock.unlock()
  }

  private func applyVolume(_ p: AVPlayer, at: Double) {
    var v = gainDb < 0 ? pow(10, gainDb / 20) : 1
    if fadeIn > 0 && at - fromSec < fadeIn { v *= max(0, at - fromSec) / fadeIn }
    var end = toSec
    if end <= 0, let d = item?.duration, d.isNumeric { end = d.seconds }
    if fadeOut > 0 && end > 0 && end - at < fadeOut { v *= max(0, end - at) / fadeOut }
    p.volume = Float(min(1, max(0, v)))
  }

  func setEdits(skipFromSec: Double, skipToSec: Double, gainDb: Double, fadeInSec: Double, fadeOutSec: Double) {
    lock.lock()
    defer { lock.unlock() }
    skipFrom = skipFromSec
    skipTo = skipToSec
    self.gainDb = min(12, max(-30, gainDb))
    fadeIn = fadeInSec
    fadeOut = fadeOutSec
    if let p = player { applyVolume(p, at: p.currentTime().seconds) }
  }

  func pause() {
    lock.lock()
    defer { lock.unlock() }
    player?.pause()
  }

  func resume() {
    lock.lock()
    defer { lock.unlock() }
    guard let p = player, started == nil else { return }
    let at = p.currentTime().seconds
    if toSec > 0 && at >= toSec - 0.03 { return }
    AudioSession.forPlayback()
    p.playImmediately(atRate: Float(rate))
    startWatch()
  }

  func seek(_ sec: Double) {
    lock.lock()
    defer { lock.unlock() }
    player?.seek(to: CMTime(seconds: max(0, sec), preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
  }

  func setRate(_ value: Double) {
    lock.lock()
    defer { lock.unlock() }
    rate = value > 0 ? value : 1
    if let p = player, p.rate != 0 { p.rate = Float(rate) }
  }

  /** [position, duration, playing (1/0), buffering (1/0)]. */
  func state() -> [Double] {
    lock.lock()
    defer { lock.unlock() }
    guard let p = player, let it = item else { return [0, 0, 0, 0] }
    let at = p.currentTime()
    let d = it.duration
    let buffering = started != nil || p.timeControlStatus == .waitingToPlayAtSpecifiedRate
    return [
      at.isNumeric ? max(0, at.seconds) : 0,
      d.isNumeric ? max(0, d.seconds) : 0,
      p.rate != 0 ? 1 : 0,
      buffering ? 1 : 0,
    ]
  }

  func release() {
    lock.lock()
    defer { lock.unlock() }
    releaseLocked()
  }

  private func releaseLocked() {
    stopWatch()
    statusWatch?.invalidate()
    statusWatch = nil
    for o in observers { NotificationCenter.default.removeObserver(o) }
    observers.removeAll()
    player?.pause()
    player?.replaceCurrentItem(with: nil)
    player = nil
    item = nil
    skipping = false
    // a play still waiting to start was replaced or stopped: it settles (as done, not failed, so the screen doesn't
    // show the replaced play's error over the new one; Android leaves it pending)
    if let done = started {
      started = nil
      done(nil)
    }
  }
}
