// The playback mixer's ceiling (mixer.ts, a WaveShaper after its limiter), so a
// take raised far past full scale (the volume line reaches +24 dB; Sam, Nov 30)
// never clips in the app. The exports hold their own sums under full scale on
// the as-heard engine (export/as-heard/peak-guard.ts: Play's limiter offline,
// ending in a knee of this shape; in a file of one voice a take with a volume
// line goes through that guard on its own, Sam, Dec 5, question 245, and
// anything else too loud turns the file down whole, export/as-heard/encode.ts),
// so a file never clips either. Pure, no imports.

/** Where the knee starts: −1 dBFS. */
const T = 0.891

/**
 * Unchanged up to −1 dBFS, then a smooth knee that never passes full scale.
 * Raised takes overlap more often than recorded ones clipped.
 */
export function guardPeak(x: number): number {
  const a = Math.abs(x)
  if (a <= T) return x
  const over = (a - T) / (1 - T)
  return Math.sign(x) * (T + (1 - T) * Math.tanh(over))
}

/** How far past full scale the mixer's ceiling reads its input (×4, +12 dBFS):
 *  its WaveShaper takes −1…1, so the signal goes in scaled down by this. */
export const CEILING_HEADROOM = 4

/** The mixer's ceiling as a WaveShaper curve over −HEADROOM…+HEADROOM (input
 *  pre-scaled by 1/HEADROOM): guardPeak, sample for sample. */
export function ceilingCurve(n = 4097): Float32Array<ArrayBuffer> {
  const c = new Float32Array(n)
  for (let i = 0; i < n; i++) c[i] = guardPeak(((i / (n - 1)) * 2 - 1) * CEILING_HEADROOM)
  return c
}
