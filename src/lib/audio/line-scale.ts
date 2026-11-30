// AQU-2668 (Sam, Nov 30): the volume LINE's own scale. "The zero should be in
// the center. It should go down to negative infinity. On the positive side,
// plus 24 … This isn't a mixing fader. This is volume automation."
//
// THE SCALE. Position 0…1, bottom to top; 0 dB is the middle (0.5).
// - Upper half: straight in dB, 0 to +24 (each 6 dB a quarter of the half).
// - Lower half: Logic's fader taper, rescaled so 0 dB is the half's top: most
//   of the half covers 0 to −20 dB, where people work, then it compresses to
//   −60, then falls away toward −∞ at the very bottom.
// The track fader keeps its own scale (fader-scale.ts: +6 at the top).
// Pure, no imports.

/** The loudest a point (or the flat volume) may be set, dB. */
export const LINE_SCALE_MAX_DB = 24

/** Lower half, dB → position within the half (1 = 0 dB), linear between these. */
const LOWER: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [-6, 0.8], [-12, 0.62], [-20, 0.44], [-30, 0.27], [-40, 0.16], [-60, 0.05],
]
const LOWEST = LOWER[LOWER.length - 1]

/** dB → position 0…1 (bottom to top): −∞ the bottom, 0 dB the middle, +24 and above the top. */
export function linePos(db: number): number {
  if (Number.isNaN(db) || db === -Infinity) return 0
  if (db >= LINE_SCALE_MAX_DB) return 1
  if (db >= 0) return 0.5 + (db / LINE_SCALE_MAX_DB) * 0.5
  for (let i = 1; i < LOWER.length; i++) {
    const [b, pb] = LOWER[i]
    if (db >= b) {
      const [a, pa] = LOWER[i - 1]
      return 0.5 * (pb + ((db - b) / (a - b)) * (pa - pb))
    }
  }
  // Below −60: toward the bottom as the gain itself falls away.
  return 0.5 * LOWEST[1] * Math.pow(10, (db - LOWEST[0]) / 20)
}

/** Position 0…1 → dB; the bottom is −∞ (silence), the top +24. */
export function lineDb(pos: number): number {
  if (!(pos > 0)) return -Infinity
  if (pos >= 1) return LINE_SCALE_MAX_DB
  if (pos >= 0.5) return ((pos - 0.5) / 0.5) * LINE_SCALE_MAX_DB
  const h = pos / 0.5
  for (let i = 1; i < LOWER.length; i++) {
    const [b, pb] = LOWER[i]
    if (h >= pb) {
      const [a, pa] = LOWER[i - 1]
      return b + ((h - pb) / (pa - pb)) * (a - b)
    }
  }
  return LOWEST[0] + 20 * Math.log10(h / LOWEST[1])
}

/** The ticks at the lane's edge, top to bottom. */
export const LINE_SCALE_TICKS: readonly number[] = [24, 18, 12, 6, 0, -6, -12, -20, -40, -Infinity]

/**
 * The scale's position for a level, NOT held at the top: above +24 it keeps
 * going at the same rate (a corrected level can pass +24). What a segment is
 * interpolated in (volume-line.ts): straight here is straight on screen.
 * −∞ is 0.
 */
export function linePosOpen(db: number): number {
  if (Number.isNaN(db) || db === -Infinity) return 0
  if (db >= 0) return 0.5 + (db / LINE_SCALE_MAX_DB) * 0.5
  return linePos(db)
}

/** The inverse of `linePosOpen`: position → dB, past 1 above +24; 0 or less is −∞. */
export function lineDbOpen(pos: number): number {
  if (!(pos > 0)) return -Infinity
  if (pos >= 0.5) return ((pos - 0.5) / 0.5) * LINE_SCALE_MAX_DB
  return lineDb(pos)
}
