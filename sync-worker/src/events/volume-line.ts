// AQU-2668 (Sam, Nov 19): the server's side of a take's volume line. The
// model, the limits and the check live in the app's src/lib/audio/volume-line.ts.
//
// A line is a list of points `{ atMs, db }`: ms to the microsecond (never
// rounded to whole ms; Sam, Nov 19) on the take's recording, at most 24 h,
// strictly increasing, each at most +24 dB (Sam, Nov 30) or null for silence
// (−∞; Sam, Nov 19), at most LINE_MAX_POINTS. The flat volume stays −12…+6. null or [] = no line (flat at gain_db).
// Whether the points fit inside the recording is checked against the row
// (its duration), in SQL, by the statement that writes them.

import { lineProblem } from '../../../src/lib/audio/volume-line'

// The ONE check, shared with the app (a pure module, like event-lane), so the
// limits can never drift apart.
export { LINE_MAX_DB, LINE_MAX_POINTS, SILENCE_FLOOR_DB, lineProblem, type LineProblem } from '../../../src/lib/audio/volume-line'

export interface GainPointPayload {
  atMs: number
  /** null = silence (−∞): JSON has no −Infinity (Sam, Nov 19). */
  db: number | null
  /** The bend of the segment from this point, −1…1 (Sam, Nov 30); absent: straight. */
  curve?: number
  /** "s": the bend is an S; absent: one bow. */
  shape?: 's'
}

/**
 * A payload's line as it is stored: its JSON text, or null for no line
 * (null or empty). Throws on a line the check refuses — the projection's
 * "malformed payload" refusal, like every other kind's.
 */
export function storedLine(points: unknown, what: string): string | null {
  const problem = lineProblem(points)
  if (problem) throw new Error(`${what} has a malformed payload (volume line: ${problem})`)
  if (!Array.isArray(points) || points.length === 0) return null
  // A bent segment keeps its bend and shape on its first point (Sam, Nov 30).
  return JSON.stringify(
    (points as GainPointPayload[]).map((p) => ({ atMs: p.atMs, db: p.db, ...(p.curve ? { curve: p.curve, ...(p.shape === 's' ? { shape: p.shape } : {}) } : {}) })),
  )
}

/** The last point's ms of a stored line (for the inside-the-recording check), or null. */
export function lineEndMs(json: string | null): number | null {
  if (json == null) return null
  const pts = JSON.parse(json) as GainPointPayload[]
  return pts.length > 0 ? pts[pts.length - 1].atMs : null
}

/** A stored line read back (the read route): the points, or undefined when none or unreadable. */
export function parseStoredLine(json: unknown): GainPointPayload[] | undefined {
  if (json == null || json === '') return undefined
  try {
    const v = typeof json === 'string' ? JSON.parse(json) : json
    return Array.isArray(v) && v.length > 0 && lineProblem(v) == null ? (v as GainPointPayload[]) : undefined
  } catch {
    return undefined
  }
}
