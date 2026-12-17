import Foundation

/**
 * Folds decoded audio into `count` waveform levels, each the loudest sample in its stretch of the file (Android
 * PeakFold.kt, the same arithmetic). Every SAMPLE goes to the level its own time falls in (the buffer's start time
 * plus its place in the buffer); a level no sample fell in takes the one before it.
 */
final class PeakFold {
  private let count: Int
  private let durationUs: Int64
  private var out: [Double]
  private var touched: [Bool]

  init(count: Int, durationUs: Int64) {
    self.count = max(1, count)
    self.durationUs = max(1, durationUs)
    out = [Double](repeating: 0, count: self.count)
    touched = [Bool](repeating: false, count: self.count)
  }

  /** One decoded buffer of float PCM, channels interleaved, `frames` long, starting at `startUs`. */
  func addFloat(_ samples: UnsafePointer<Float>, frames: Int, startUs: Int64, sampleRate: Double, channels: Int) {
    let ch = max(1, channels)
    fold(startUs: startUs, sampleRate: sampleRate, frames: frames) { f in
      var m: Double = 0
      let base = f * ch
      for c in 0..<ch { m = max(m, Double(abs(samples[base + c]))) }
      return m
    }
  }

  private func fold(startUs: Int64, sampleRate: Double, frames: Int, level: (Int) -> Double) {
    if frames <= 0 { return }
    let rate: Int64 = sampleRate > 0 ? Int64(sampleRate.rounded()) : 48000
    let n = Int64(count)
    let total = max(1, (durationUs * rate + 500_000) / 1_000_000)
    let first = (startUs * rate + 500_000) / 1_000_000
    var f = 0
    while f < frames {
      let k = first + Int64(f)
      let i = Int(min(max((k * n) / total, 0), n - 1))
      let next = (Int64(i + 1) * total + n - 1) / n
      let until: Int
      if i == count - 1 {
        until = frames
      } else {
        until = Int(min(max(next - first, Int64(f + 1)), Int64(frames)))
      }
      var m = out[i]
      for j in f..<until { m = max(m, level(j)) }
      out[i] = min(m, 1.0)
      touched[i] = true
      f = until
    }
  }

  func finish() -> [Double] {
    var held = 0.0
    var seen = false
    for i in 0..<count {
      if touched[i] {
        held = out[i]
        seen = true
      } else if seen {
        out[i] = held
      }
    }
    if let first = touched.firstIndex(of: true), first > 0 {
      for i in 0..<first { out[i] = out[first] }
    }
    return out
  }
}

/** The live waveform's levels while recording: the loudest of each 20 ms of microphone input (LevelWindows.kt). */
final class LevelWindows {
  static let levelsPerSec = 50
  private let window: Int
  private var inWindow = 0
  private var peak: Int32 = 0
  private var pending: [Double] = []
  private var loudest: Int32 = 0
  private let lock = NSLock()

  init(sampleRate: Int) {
    window = max(1, sampleRate / LevelWindows.levelsPerSec)
  }

  /** 16-bit mono samples just read from the microphone. */
  func add(_ samples: UnsafePointer<Int16>, _ n: Int) {
    var finished: [Double] = []
    var bufPeak: Int32 = 0
    for i in 0..<n {
      let s = abs(Int32(samples[i]))
      if s > peak { peak = s }
      if s > bufPeak { bufPeak = s }
      inWindow += 1
      if inWindow == window {
        finished.append(min(1, max(0, Double(peak) / 32767.0)))
        inWindow = 0
        peak = 0
      }
    }
    lock.lock()
    pending.append(contentsOf: finished)
    if bufPeak > loudest { loudest = bufPeak }
    lock.unlock()
  }

  /** Every level since the last call. */
  func drain() -> [Double] {
    lock.lock()
    defer { lock.unlock() }
    let a = pending
    pending.removeAll(keepingCapacity: true)
    return a
  }

  /** The loudest sample since the last call, 0–1. */
  func takeLevel() -> Double {
    lock.lock()
    defer { lock.unlock() }
    let l = loudest
    loudest = 0
    return min(1, max(0, Double(l) / 32767.0))
  }
}
