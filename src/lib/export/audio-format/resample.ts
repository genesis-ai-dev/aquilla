// AQU-2489 (Sam, Nov 9): changing a stream's sample rate, a chunk at a time.
//
// The app decodes everything at 48 kHz; a 44.1 kHz file has to be made from
// that. Drawing straight lines between samples (linear interpolation) is the
// cheap way and it is audibly wrong: it dulls the top end and folds everything
// above the new limit back down as false tones. This is the proper way, a
// polyphase windowed-sinc filter:
//
//   - 48 kHz to 44.1 kHz is the exact ratio 147/160. Each output sample sits
//     at one of 147 possible positions between two input samples.
//   - For each of those positions there is a ready row of weights (a sinc,
//     the ideal low-pass, shaped by a Kaiser window so it can be finite). An
//     output sample is that row multiplied across the input samples around it.
//   - The low-pass is what removes everything the new rate cannot carry
//     before it can fold back.
//
// It keeps the hundred or so input samples it still needs between calls, so the
// output does not depend on where the chunks fall: the same audio in one
// piece or in ten thousand gives the same samples, bit for bit, with nothing
// to hear at the joins. The filter is centred, so nothing is delayed, and the
// output is exactly as long as the input in time.

/**
 * Input samples under each output sample, at ratios near 1 (160 going up from
 * 44.1 kHz, 176 coming down from 48).
 *
 * AQU-2489 (review, Nov 9): what the filter does, as measured (the tests in
 * resample.test.ts hold each figure):
 *   - flat to 20 kHz: tones up to 20 kHz keep their level within 0.001 dB
 *     and match the ideal tone to better than 100 dB;
 *   - from the lower rate's limit (22.05 kHz) up, at least 100 dB down:
 *     coming down, the worst of 95 tones measured from 22,051 Hz to 24 kHz
 *     left a false tone 103.7 dB under the tone; going up, the mirror images
 *     of tones between 20.2 and 22.04 kHz are at least 100 dB down too;
 *   - between 20.2 and 22.05 kHz the response falls away: that band is the
 *     filter's slope, given up so that nothing above the limit folds back.
 *
 * Until this review the filter was 96 long with its turning point AT the
 * limit, so half its slope lay above it: the claim here said "100 dB down
 * above the limit", and tones from 22.05 to about 23.4 kHz came back as false
 * tones only 10 to 37 dB down. Making the claim true took the slope ending at
 * the limit instead of straddling it, and two thirds more length to keep the
 * top end flat to 20 kHz. Measured cost on the development Mac: 355 ms of
 * work for a minute of one channel, where it was 245 ms.
 */
const TAPS = 160

/** The attenuation the window is designed for, in dB. 104, so that the
 *  100 dB claimed above holds with room to spare; either is past the floor of
 *  a 16-bit file (96 dB), so the resampler is never the weak link. */
const STOPBAND_DB = 104

function gcd(a: number, b: number): number {
  while (b !== 0) [a, b] = [b, a % b]
  return a
}

/** Modified Bessel function I0, by its series. The Kaiser window is made of it. */
function besselI0(x: number): number {
  let sum = 1
  let term = 1
  const half = x / 2
  for (let k = 1; k < 64; k += 1) {
    term *= (half / k) * (half / k)
    sum += term
    if (term < sum * 1e-17) break
  }
  return sum
}

interface PhaseTable {
  /** Output positions between two input samples (147 for 48 → 44.1 kHz). */
  phases: number
  /** Input samples each output sample is made from. */
  taps: number
  /** Input samples stepped per output sample, times `phases` (160). */
  step: number
  /** `phases` rows of `taps` weights. */
  weights: Float64Array
}

const tables = new Map<string, PhaseTable>()

function phaseTable(fromRate: number, toRate: number): PhaseTable {
  const key = `${fromRate}:${toRate}`
  const cached = tables.get(key)
  if (cached) return cached

  const g = gcd(fromRate, toRate)
  const phases = toRate / g
  const step = fromRate / g
  // Going down a long way (not a case the exports have) the filter must
  // reach across more input to stay as sharp; near 1 this is TAPS.
  const taps = 2 * Math.ceil((TAPS / 2) * Math.max(1, fromRate / toRate))
  // The lower of the two rates' limits, in cycles per step of the fine grid
  // the phases sit on: nothing above it may come through.
  const limit = 0.5 / Math.max(phases, step)
  // AQU-2489 (review, Nov 9): a filter this long needs this much room to get
  // from "through" to "gone" (Kaiser's rule for the window). The turning
  // point sits half that width BELOW the limit, so the slope ends at the
  // limit. It used to sit on the limit, which left half the slope above it.
  const slope = (STOPBAND_DB - 7.95) / (14.36 * taps * phases)
  const cutoff = limit - slope / 2
  const beta = 0.1102 * (STOPBAND_DB - 8.7)
  const i0Beta = besselI0(beta)
  const halfSpan = (taps / 2) * phases

  const weights = new Float64Array(phases * taps)
  for (let p = 0; p < phases; p += 1) {
    let sum = 0
    for (let k = 0; k < taps; k += 1) {
      // How far this input sample is from the output sample, on the fine grid.
      const t = p + (taps / 2 - 1 - k) * phases
      const x = 2 * cutoff * t
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)
      const r = t / halfSpan
      const window = Math.abs(r) >= 1 ? 0 : besselI0(beta * Math.sqrt(1 - r * r)) / i0Beta
      const w = sinc * window
      weights[p * taps + k] = w
      sum += w
    }
    // Each row is scaled to add up to exactly 1, so a steady level comes out
    // at the same level whichever row it lands on (no faint ripple at the
    // rate the rows cycle).
    for (let k = 0; k < taps; k += 1) weights[p * taps + k] = weights[p * taps + k]! / sum
  }

  const table: PhaseTable = { phases, taps, step, weights }
  tables.set(key, table)
  return table
}

/** Frames out for `frames` in: every output instant that falls inside the
 *  input. 48,000 in is exactly 44,100 out. */
export function resampledLength(frames: number, fromRate: number, toRate: number): number {
  const g = gcd(fromRate, toRate)
  return Math.ceil((frames * (toRate / g)) / (fromRate / g))
}

export interface StreamResampler {
  /** Feed the next samples; returns the output that is now settled. The
   *  returned array is the caller's. */
  process(input: Float32Array): Float32Array
  /** No more input: returns the last of the output. */
  flush(): Float32Array
}

/** A resampler for ONE channel. Two channels take two of these, fed the same
 *  chunk lengths, and they stay in step sample for sample. */
export function createResampler(fromRate: number, toRate: number): StreamResampler {
  if (fromRate === toRate) {
    return { process: (input) => input.slice(), flush: () => new Float32Array(0) }
  }
  const { phases, taps, step, weights } = phaseTable(fromRate, toRate)
  const lead = taps / 2 - 1

  // Input not yet finished with. `held[0]` is input sample number `heldFrom`.
  // It starts with the silence that came "before" the first sample, so the
  // very first output sample is centred on the first input sample.
  let held = new Float32Array(Math.max(4096, taps * 4))
  let heldFrom = -lead
  let heldCount = lead
  // The next output sample sits `phase` fine steps after input sample `base`.
  let base = 0
  let phase = 0
  let received = 0
  let produced = 0
  let flushed = false

  const append = (input: Float32Array | null, zeros: number): void => {
    const add = input ? input.length : zeros
    if (heldCount + add > held.length) {
      const grown = new Float32Array(Math.max(held.length * 2, heldCount + add))
      grown.set(held.subarray(0, heldCount))
      held = grown
    }
    if (input) held.set(input, heldCount)
    else held.fill(0, heldCount, heldCount + add)
    heldCount += add
  }

  /** Make every output sample whose input is all here, up to `limit` in total. */
  const drain = (limit: number): Float32Array => {
    const lastHeld = heldFrom + heldCount - 1
    // An output sample at `base` reads input up to base + taps/2.
    const room = Math.max(0, Math.ceil(((lastHeld - taps / 2 - base + 1) * phases - phase) / step))
    const out = new Float32Array(Math.max(0, Math.min(room, limit - produced)))
    for (let n = 0; n < out.length; n += 1) {
      let at = base - lead - heldFrom
      let w = phase * taps
      let acc = 0
      for (let k = 0; k < taps; k += 1) acc += weights[w++]! * held[at++]!
      out[n] = acc
      phase += step
      while (phase >= phases) {
        phase -= phases
        base += 1
      }
    }
    produced += out.length
    // Let go of the input no later output sample will read.
    const drop = Math.min(heldCount, Math.max(0, base - lead - heldFrom))
    if (drop > 0) {
      held.copyWithin(0, drop, heldCount)
      heldFrom += drop
      heldCount -= drop
    }
    return out
  }

  return {
    process(input) {
      if (flushed) throw new Error("audio-format resampler: process after flush")
      if (input.length === 0) return new Float32Array(0)
      append(input, 0)
      received += input.length
      return drain(Number.POSITIVE_INFINITY)
    },
    flush() {
      if (flushed) return new Float32Array(0)
      flushed = true
      // Silence "after" the last sample, so the tail is centred like the head.
      append(null, taps / 2 + 1)
      return drain(resampledLength(received, fromRate, toRate))
    },
  }
}
