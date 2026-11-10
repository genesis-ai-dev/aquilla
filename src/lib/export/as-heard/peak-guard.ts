// AQU-2488 (review, Nov 9): PLAY'S PEAK GUARD, OFFLINE.
//
// Play sends everything it mixes through one limiter just under full scale
// (lib/audio/mixer.ts, `ensureGraph`): a Web Audio DynamicsCompressorNode at
// threshold -1 dBFS, ratio 20, hard knee, 3 ms attack, 100 ms release. So a
// raised take, two voices over each other, or speech over a music bed never
// clips in Play. The exports used to add the same material and clamp it at
// full scale, which flattens every loud syllable.
//
// This is the same guard for a file that is written rather than played, with
// the same settings, made the way an offline limiter can be: it looks ahead.
//
//   - Above -1 dBFS each sample's level is held to Play's curve: 1 dB more out
//     for every 20 dB more in (ratio 20, hard knee).
//   - It looks 6 ms ahead (Play's compressor delays its audio by the same
//     6 ms to see peaks coming), and the gain comes down over those 6 ms, so
//     by the time a loud sample is written its gain is already low enough.
//   - It lets go with Play's 100 ms release.
//   - A hard ceiling at full scale comes after it, as a last safety only: with
//     the look-ahead it is reached only by material over +19 dBFS.
//
// Below the threshold it changes NOTHING: a file whose material never passes
// -1 dBFS comes out sample for sample as it went in, which is what keeps
// today's WAVs byte-identical where no limiter acts.
//
// What still differs from Play (Web Audio's compressor is not specified to
// the sample, and has a make-up gain): see `PLAY_DIFFERENCE` below.

/** The settings Play's guard uses (lib/audio/mixer.ts). */
export const PEAK_GUARD = {
  thresholdDb: -1,
  ratio: 20,
  /** Play's attack is 3 ms; Chromium's compressor also delays its audio by
   *  6 ms ("pre-delay") to see a peak coming. Here the 6 ms is the look-ahead
   *  and the gain's ramp down. */
  lookAheadSec: 0.006,
  releaseSec: 0.1,
} as const

/**
 * What still differs from Play, for the report and for anyone comparing an
 * export with what they heard:
 *   - Make-up gain. Web Audio's compressor raises EVERYTHING it passes by
 *     (1 / its gain at 0 dBFS)^0.6: at these settings +0.57 dB. The export
 *     does not, so below the threshold it keeps the recorded level (and the
 *     bytes) exactly, and Play is 0.57 dB louder there. Above it, a steady
 *     +3 dBFS sum comes out at -0.80 dBFS here and about -0.23 dBFS in Play.
 *   - Ceiling. Play's output still clips where its own make-up takes a steady
 *     level over full scale (input over about +7.6 dBFS), and on a sudden
 *     onset its 3 ms attack can let the first milliseconds through; here the
 *     look-ahead holds everything up to +19 dBFS under full scale.
 *   - Release. Chromium's release is program-dependent; this one is a fixed
 *     100 ms.
 *   - Detection. Chromium measures in blocks of 32 samples; this per sample.
 */
export const PLAY_DIFFERENCE = "make-up +0.57 dB, ceiling, release shape, detection"

/** What the guard makes of a steady level (full scale = 1): Play's curve,
 *  before Web Audio's make-up gain. Unchanged at or below the threshold. */
export function guardedLevel(level: number): number {
  const threshold = 10 ** (PEAK_GUARD.thresholdDb / 20)
  const a = Math.abs(level)
  if (a <= threshold) return level
  return Math.sign(level) * threshold * (a / threshold) ** (1 / PEAK_GUARD.ratio)
}

export interface PeakGuardOptions {
  /**
   * AQU-2488 (second review, Nov 9): stay out of the way until the material
   * would pass this level (full scale is 1). Until then every sample is handed
   * back exactly as it came, whatever its level; from the first sample over
   * it to the end of the file the guard works as it always does (from 6 ms
   * before that sample, which is how far it looks ahead). Absent: it works
   * from the first sample, as Play's guard does.
   */
  armAbove?: number
}

/**
 * A streaming peak guard. Feed it a file's samples in pieces of any size; it
 * hands back as many as it can (it holds the last 6 ms to look ahead), and
 * `flush()` the rest at the end. In total it hands back exactly as many
 * samples as it was given, in the same places.
 */
export class PeakGuard {
  private readonly window: number
  private readonly delay: number
  private readonly threshold: number
  private readonly slope: number
  private readonly release: number
  /** The last `window` inputs, by index modulo `window`. */
  private readonly hist: Float32Array
  /** Gains below 1 still in the look-ahead, rising: indices and gains. */
  private readonly dqIndex: Float64Array
  private readonly dqGain: Float64Array
  private dqHead = 0
  private dqLength = 0
  /** The held gain after its release. */
  private held = 1
  /** The last `window` held gains, averaged for the ramp. */
  private readonly ramp: Float64Array
  private rampSum: number
  private rampNotUnity = 0
  /** Index of the next input. */
  private next = 0
  /** Outputs still to drop: those of the silence the guard was primed with. */
  private skip = 0
  /** Outputs handed back so far: the file's samples, from 0. */
  private produced = 0
  /** Does it look at levels yet (`PeakGuardOptions.armAbove`)? */
  private armed: boolean
  private readonly armAbove: number
  /** The most it ever took off, as a gain (1 = never acted). */
  lowestGain = 1
  /** The first sample of the file it turned down, if it turned any down. */
  firstLowered: number | null = null

  constructor(sampleRate = 48_000, opts: PeakGuardOptions = {}) {
    this.window = Math.max(1, Math.round(PEAK_GUARD.lookAheadSec * sampleRate))
    this.delay = this.window - 1
    this.threshold = 10 ** (PEAK_GUARD.thresholdDb / 20)
    this.slope = 1 - 1 / PEAK_GUARD.ratio
    this.release = 1 - Math.exp(-1 / (PEAK_GUARD.releaseSec * sampleRate))
    this.hist = new Float32Array(this.window)
    this.dqIndex = new Float64Array(this.window + 1)
    this.dqGain = new Float64Array(this.window + 1)
    this.ramp = new Float64Array(this.window).fill(1)
    this.rampSum = this.window
    this.armed = opts.armAbove == null
    this.armAbove = opts.armAbove ?? Infinity
    // AQU-2488 (second review, Nov 9): AS IF SILENCE CAME BEFORE THE FILE.
    // The gain at a sample is the average of the gains asked for over the 6 ms
    // before it; at the start of a file there were none, so a file loud from
    // its first sample (a raised Clip, a chapter file that starts inside an
    // overlap) was only partly turned down for its first 6 ms and the hard
    // ceiling clipped the rest. The guard is primed with 6 ms of silence whose
    // output is never handed back: the ramp then comes down over that silence,
    // and the first real sample meets a gain already low enough. Nothing moves
    // in time, nothing is added before the file and nothing is lost after it.
    const none = new Float32Array(1)
    for (let i = 0; i < this.delay; i++) this.step(0, none, 0)
    this.skip = this.delay
  }

  /** Did it ever change a sample? */
  get acted(): boolean {
    return this.lowestGain < 1
  }

  /** Sample `k` asks for its gain on Play's curve, if it is over the threshold. */
  private admit(k: number, value: number): void {
    const level = value < 0 ? -value : value
    // (Written so that a NaN, from a bad decode, asks for nothing.)
    if (!(level > this.threshold)) return
    // Play's curve: 1 dB out for every `ratio` dB in, above the threshold.
    const gain = Math.pow(level / this.threshold, -this.slope)
    const size = this.window + 1
    while (this.dqLength > 0 && this.dqGain[(this.dqHead + this.dqLength - 1) % size] >= gain) this.dqLength--
    const slot = (this.dqHead + this.dqLength) % size
    this.dqIndex[slot] = k
    this.dqGain[slot] = gain
    this.dqLength++
  }

  /** Start looking at levels: the samples still in the look-ahead, which went
   *  in unlooked-at, are looked at now, so the gain comes down ahead of the
   *  loud one as it always does. */
  private arm(): void {
    this.armed = true
    for (let k = Math.max(0, this.next - this.delay); k < this.next; k++) this.admit(k, this.hist[k % this.window])
  }

  /** One input; writes the output it makes (if any) into `out` at `at`. */
  private step(value: number, out: Float32Array, at: number): boolean {
    const w = this.window
    const k = this.next++
    this.hist[k % w] = value
    if (!this.armed && (value > this.armAbove || value < -this.armAbove)) this.arm()
    if (this.armed) this.admit(k, value)
    const m = k - this.delay
    if (m < 0) return false
    // The lowest gain any sample in the next `window` asks for.
    const size = w + 1
    while (this.dqLength > 0 && this.dqIndex[this.dqHead] < m) {
      this.dqHead = (this.dqHead + 1) % size
      this.dqLength--
    }
    const wanted = this.dqLength > 0 ? this.dqGain[this.dqHead] : 1
    // Down at once (the ramp below smooths it); up at Play's release.
    let held = wanted <= this.held ? wanted : this.held + (wanted - this.held) * this.release
    if (held > 1 - 1e-9) held = 1
    this.held = held
    const slot = m % w
    const old = this.ramp[slot]
    if (old !== 1) this.rampNotUnity--
    if (held !== 1) this.rampNotUnity++
    this.rampSum += held - old
    this.ramp[slot] = held
    // Exactly 1 when nothing in the ramp is lowered, so untouched material is
    // handed back bit for bit.
    const gain = this.rampNotUnity === 0 ? 1 : this.rampSum / w
    // The silence it was primed with is not part of the file.
    if (this.skip > 0) {
      this.skip--
      return false
    }
    if (gain < this.lowestGain) this.lowestGain = gain
    if (gain < 1 && this.firstLowered == null) this.firstLowered = this.produced
    this.produced++
    const y = this.hist[slot] * gain
    // The last safety: full scale.
    out[at] = y > 1 ? 1 : y < -1 ? -1 : y
    return true
  }

  /** Guard a piece of the file. The result is valid until the next call. */
  process(input: Float32Array): Float32Array {
    const out = new Float32Array(input.length)
    let n = 0
    if (this.idle() && this.quiet(input)) {
      // Nothing lowered and nothing loud coming: the piece passes through as
      // it is, only delayed by the look-ahead (a stem's long silences; a
      // guard not yet armed, until something would pass full scale).
      const w = this.window
      for (let i = 0; i < input.length; i++) {
        const k = this.next++
        this.hist[k % w] = input[i]
        const m = k - this.delay
        if (m < 0) continue
        if (this.skip > 0) this.skip--
        else {
          out[n++] = this.hist[m % w]
          this.produced++
        }
      }
    } else {
      for (let i = 0; i < input.length; i++) if (this.step(input[i], out, n)) n++
    }
    return n === out.length ? out : out.subarray(0, n)
  }

  private idle(): boolean {
    return this.dqLength === 0 && this.held === 1 && this.rampNotUnity === 0
  }

  /** Nothing in `input` the guard would look at: nothing over the threshold,
   *  or (not yet armed) nothing over the level that arms it. */
  private quiet(input: Float32Array): boolean {
    const t = this.armed ? this.threshold : this.armAbove
    for (let i = 0; i < input.length; i++) {
      const v = input[i]
      if (v > t || v < -t) return false
    }
    return true
  }

  /** The last 6 ms, at the end of the file. */
  flush(): Float32Array {
    const out = new Float32Array(this.delay)
    let n = 0
    for (let i = 0; i < this.delay; i++) if (this.step(0, out, n)) n++
    return out.subarray(0, n)
  }
}
