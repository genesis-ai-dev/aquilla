// AQU-2488 (review, Nov 9): PLAY'S PEAK GUARD, OFFLINE.
//
// Play sends everything it mixes through one limiter just under full scale
// (lib/audio/mixer.ts, `ensureGraph`): a Web Audio DynamicsCompressorNode at
// threshold -1 dBFS, ratio 20, hard knee, 1 ms attack, 100 ms release. So a
// raised take, two voices over each other, or speech over a music bed never
// clips in Play. The exports used to add the same material and clamp it at
// full scale, which flattens every loud syllable.
//
// This is the same guard for a file that is written rather than played, with
// the same settings, made the way an offline limiter can be: it looks ahead.
// AQU-2488 (Sam, Nov 10): a Mix goes through it whole. A file of one voice is
// its recordings, turned down whole if it would pass full scale (./encode),
// except (Sam, Dec 5, question 245) that each take in it with a volume line
// goes through it on its own (`guardWhole`).
//
//   - Above -1 dBFS each sample's level is held to Play's curve: 1 dB more out
//     for every 20 dB more in (ratio 20, hard knee).
//   - It looks 6 ms ahead (Play's compressor delays its audio by the same
//     6 ms to see peaks coming), and the gain comes down over those 6 ms, so
//     by the time a loud sample is written its gain is already low enough.
//   - It lets go with Play's 100 ms release.
//   - A ceiling comes after it, as a last safety only: with the look-ahead it
//     is reached only by material over about +15 dBFS. AQU-2668: a volume line
//     raises a take +24 dB, so such material is real now; the ceiling is a
//     smooth knee (`ceiling`), unchanged up to CEILING_KNEE and never passing
//     full scale, where it was a hard clip at full scale. Below the knee the
//     bytes are as they were.
//
// Below the threshold it changes NOTHING: a file whose material never passes
// -1 dBFS comes out sample for sample as it went in, which is what keeps
// today's WAVs byte-identical where no limiter acts.
//
// What still differs from Play (Web Audio's compressor is not specified to
// the sample): see `PLAY_DIFFERENCE` below.

/** The settings Play's guard uses (lib/audio/mixer.ts). */
export const PEAK_GUARD = {
  thresholdDb: -1,
  ratio: 20,
  /** Play's attack is 1 ms; Chromium's compressor also delays its audio by
   *  6 ms ("pre-delay") to see a peak coming. Here the 6 ms is the look-ahead
   *  and the gain's ramp down. */
  lookAheadSec: 0.006,
  releaseSec: 0.1,
} as const

/**
 * What still differs from Play, for the report and for anyone comparing an
 * export with what they heard:
 *   - Not the make-up gain, any more. Web Audio's compressor raises
 *     EVERYTHING it passes by (1 / its gain at 0 dBFS)^0.6: at these settings
 *     +0.57 dB. Play undoes it right after its limiter (AQU-2471, met at the
 *     merge with AQU-2488: lib/audio/mixer.ts `GUARD_MAKEUP_UNDONE`), so
 *     below the threshold Play and the export both keep the recorded level,
 *     and a steady +3 dBFS sum comes out at about -0.80 dBFS in both.
 *   - Ceiling. Play's limiter is followed by a knee from -1 dBFS (AQU-2668,
 *     lib/audio/peak-guard.ts `guardPeak`, a WaveShaper), which bends what
 *     its 1 ms attack lets past it (the first milliseconds of a sudden
 *     onset, a steady input over about +19 dBFS), and then by a plain hard
 *     limit at full scale (AQU-2471), which the knee never reaches; here the
 *     look-ahead holds everything up to about +15 dBFS under CEILING_KNEE,
 *     and the knee above it (`ceiling`) anything louder. Neither clips.
 *   - Release. Chromium's release is program-dependent; this one is a fixed
 *     100 ms.
 *   - Detection. Chromium measures in blocks of 32 samples; this per sample.
 */
export const PLAY_DIFFERENCE = "ceiling, release shape, detection"

/** Where the guard's last safety starts to bend (-0.18 dBFS): above what the
 *  guard hands on from anything under about +15 dBFS, so every such file
 *  keeps its bytes. */
export const CEILING_KNEE = 0.98

/**
 * AQU-2668 (Sam, Nov 30): the guard's last safety. A volume line raises a
 * take +24 dB, past what the look-ahead alone holds under full scale (about
 * +19 dBFS), so this is a smooth knee rather than the hard clip it was:
 * unchanged up to CEILING_KNEE, then bending toward full scale and never
 * passing it — the shape of Play's ceiling (lib/audio/peak-guard.ts
 * `guardPeak`), started higher so nothing the guard already held moves.
 */
export function ceiling(y: number): number {
  const a = y < 0 ? -y : y
  if (a <= CEILING_KNEE) return y
  const r = 1 - CEILING_KNEE
  const held = CEILING_KNEE + r * Math.tanh((a - CEILING_KNEE) / r)
  return y < 0 ? -held : held
}

/** What the guard makes of a steady level (full scale = 1): Play's curve,
 *  before Web Audio's make-up gain. Unchanged at or below the threshold. */
export function guardedLevel(level: number): number {
  const threshold = 10 ** (PEAK_GUARD.thresholdDb / 20)
  const a = Math.abs(level)
  if (a <= threshold) return level
  return Math.sign(level) * threshold * (a / threshold) ** (1 / PEAK_GUARD.ratio)
}

/**
 * A streaming peak guard. Feed it a file's samples in pieces of any size; it
 * hands back as many as it can (it holds the last 6 ms to look ahead), and
 * `flush()` the rest at the end. In total it hands back exactly as many
 * samples as it was given, in the same places.
 *
 * AQU-2488 (Sam, Nov 10): a Mix goes through it, always, as Play's mix
 * does (and, Dec 5, a take with a volume line in a file of one voice, on its
 * own: `guardWhole`). Its samples are numbers (past +24 dBFS only where a volume line
 * raises them; `ceiling` holds them under full scale): a damaged one is silenced
 * in its own take, before anything is summed (./render, `withoutDamage`).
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

  constructor(sampleRate = 48_000) {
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
    // AQU-2488 (second review, Nov 9): AS IF SILENCE CAME BEFORE THE FILE.
    // The gain at a sample is the average of the gains asked for over the 6 ms
    // before it; at the start of a file there were none, so a file loud from
    // its first sample (a chapter file that starts inside an overlap) was only
    // partly turned down for its first 6 ms and the hard ceiling clipped the
    // rest. The guard is primed with 6 ms of silence whose output is never
    // handed back: the ramp then comes down over that silence, and the first
    // real sample meets a gain already low enough. Nothing moves in time,
    // nothing is added before the file and nothing is lost after it.
    const none = new Float32Array(1)
    for (let i = 0; i < this.delay; i++) this.step(0, none, 0)
    this.skip = this.delay
  }

  /** One input; writes the output it makes (if any) into `out` at `at`. */
  private step(value: number, out: Float32Array, at: number): boolean {
    const w = this.window
    const k = this.next++
    this.hist[k % w] = value
    const level = value < 0 ? -value : value
    if (level > this.threshold) {
      // Play's curve: 1 dB out for every `ratio` dB in, above the threshold.
      const gain = Math.pow(level / this.threshold, -this.slope)
      const size = w + 1
      while (this.dqLength > 0 && this.dqGain[(this.dqHead + this.dqLength - 1) % size] >= gain) this.dqLength--
      const slot = (this.dqHead + this.dqLength) % size
      this.dqIndex[slot] = k
      this.dqGain[slot] = gain
      this.dqLength++
    }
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
    const y = this.hist[slot] * gain
    // The last safety: under full scale (AQU-2668: a knee, never a clip).
    out[at] = ceiling(y)
    return true
  }

  /** Guard a piece of the file. The result is valid until the next call. */
  process(input: Float32Array): Float32Array {
    const out = new Float32Array(input.length)
    let n = 0
    if (this.idle() && this.quiet(input)) {
      // Nothing lowered and nothing loud coming: the piece passes through as
      // it is, only delayed by the look-ahead (a long silence).
      const w = this.window
      for (let i = 0; i < input.length; i++) {
        const k = this.next++
        this.hist[k % w] = input[i]
        const m = k - this.delay
        if (m < 0) continue
        if (this.skip > 0) this.skip--
        else out[n++] = this.hist[m % w]
      }
    } else {
      for (let i = 0; i < input.length; i++) if (this.step(input[i], out, n)) n++
    }
    return n === out.length ? out : out.subarray(0, n)
  }

  private idle(): boolean {
    return this.dqLength === 0 && this.held === 1 && this.rampNotUnity === 0
  }

  /** Nothing in `input` over the threshold. */
  private quiet(input: Float32Array): boolean {
    const t = this.threshold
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

/** Where the guard starts to act (−1 dBFS): a piece whose every sample is at
 *  or under it comes out of the guard exactly as it went in. */
export const GUARD_THRESHOLD = 10 ** (PEAK_GUARD.thresholdDb / 20)

/**
 * Sam, Dec 5 (question 245): A WHOLE TAKE THROUGH PLAY'S GUARD, on its own:
 * the same guard a Mix goes through (a fresh one, primed with silence, so it
 * starts as Play's does when the take comes in alone), the same number of
 * samples back in the same places. Used for a take with a volume line in a
 * file of one voice (./render, `ClipStore`): its loud moments are squashed as
 * Play squashes them, and the rest of the file keeps its level.
 */
export function guardWhole(block: Float32Array, sampleRate = 48_000): Float32Array {
  const guard = new PeakGuard(sampleRate)
  // Fed a piece at a time, so no second copy of the take is held.
  const PIECE = 1 << 16
  const out = new Float32Array(block.length)
  let n = 0
  for (let at = 0; at < block.length; at += PIECE) {
    const piece = guard.process(block.subarray(at, Math.min(block.length, at + PIECE)))
    out.set(piece, n)
    n += piece.length
  }
  out.set(guard.flush(), n)
  return out
}
