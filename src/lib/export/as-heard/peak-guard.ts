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
   * back exactly as it came, whatever its level. Around a sample over it the
   * guard works as it always does, from 6 ms before (which is how far it
   * looks ahead) to 6 ms after the last sample over it.
   *
   * AQU-2488 (third review, Nov 10): …and then it lets go. Once nothing over
   * this level is within its look-ahead, quieter material no longer holds the
   * gain down: the gain comes back at Play's 100 ms release, and once it is
   * back at exactly 1 the guard stands aside again, handing back every sample
   * as it came, until the next sample over it. So only the stretch around
   * each overload is touched (`stretches`), not the rest of the file from the
   * first overload on. Absent: it works on every sample, as Play's guard does.
   */
  armAbove?: number
}

/** AQU-2488 (third review, Nov 10): a stretch of a file the guard turned
 *  down, in samples of the file: from the first sample it lowered to the
 *  first it handed back untouched again (or the file's end). */
export interface GuardedStretch {
  from: number
  to: number
}

/** The stretches a guard keeps by place; the rest are only counted. */
const STRETCHES_KEPT = 3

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
  /** Stands aside but around a sample over `armAbove`. */
  private readonly lazy: boolean
  /** The last input over `armAbove`. */
  private lastOver = -Infinity
  /** Where the stretch it is turning down now began, if it is in one. */
  private openFrom: number | null = null
  /** The most it ever took off, as a gain (1 = never acted). */
  lowestGain = 1
  /** The first sample of the file it turned down, if it turned any down. */
  firstLowered: number | null = null
  /** AQU-2488 (third review, Nov 10): the first stretches it turned down,
   *  in order (`STRETCHES_KEPT` of them at most)… */
  readonly stretches: GuardedStretch[] = []
  /** …and how many there were in all. */
  stretchCount = 0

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
    this.lazy = opts.armAbove != null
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
    // AQU-2488 (third review, Nov 10): nor does an infinity. It asked for a
    // gain of 0, which ducked the 6 ms before it and the 100 ms after it by
    // up to 9 dB; the format module silences that one sample, alone.
    if (!(level > this.threshold) || level === Infinity) return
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
   *  loud one as it always does. AQU-2488 (third review, Nov 10): from `from`
   *  on, so nothing already looked at is looked at twice. */
  private arm(from = 0): void {
    this.armed = true
    for (let k = Math.max(0, from, this.next - this.delay); k < this.next; k++) this.admit(k, this.hist[k % this.window])
  }

  /** One input; writes the output it makes (if any) into `out` at `at`. */
  private step(value: number, out: Float32Array, at: number): boolean {
    const w = this.window
    const k = this.next++
    this.hist[k % w] = value
    if (this.lazy) {
      // AQU-2488 (third review, Nov 10): around each sample over `armAbove`
      // (a NaN or an infinity is none), and nowhere else.
      if (value > this.armAbove || value < -this.armAbove) {
        if (value - value === 0) {
          // Not yet looked at: what is still in the look-ahead, past what
          // the last overload's own stretch already looked at.
          if (!this.armed || k - this.lastOver > this.delay) this.arm(this.lastOver + this.delay + 1)
          this.lastOver = k
        }
      }
      if (this.armed && k - this.lastOver <= this.delay) this.admit(k, value)
    } else if (this.armed) this.admit(k, value)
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
    if (gain < 1) this.openFrom ??= this.produced
    else if (this.openFrom != null) this.closeStretch()
    this.produced++
    // AQU-2488 (third review, Nov 10): back at exactly 1 with nothing over
    // `armAbove` in the look-ahead: it stands aside again.
    if (this.lazy && this.armed && k - this.lastOver > this.delay && this.idle()) this.armed = false
    const y = this.hist[slot] * gain
    // The last safety: full scale. AQU-2488 (third review, Nov 10): a sample
    // that is not a number (NaN, an infinity) is handed on as one, for the
    // format module to write as silence and count; held to full scale, an
    // infinity would have been a click.
    out[at] = y - y !== 0 ? NaN : y > 1 ? 1 : y < -1 ? -1 : y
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

  /** The stretch it was turning down ends here (`produced`). */
  private closeStretch(): void {
    if (this.openFrom == null) return
    if (this.stretches.length < STRETCHES_KEPT) this.stretches.push({ from: this.openFrom, to: this.produced })
    this.stretchCount++
    this.openFrom = null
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
    // A stretch still being turned down at the end runs to the file's end.
    this.closeStretch()
    return out.subarray(0, n)
  }
}
