// AQU-2668 (Sam, Nov 19): a take's volume is a LINE, like Pro Tools' clip-gain
// line or REAPER's take envelope. This file is the line itself — pure, so the
// mixer, every export, the Station, a cut, a join and the undo steps all read
// one model.
//
// THE MODEL.
// - A list of points: `atMs` on the take's RECORDING clock (the same clock as
//   its trim, so a trim never moves the line off the sound under it) and `db`.
// - Straight segments between points, straight in dB (what a dB-scaled line
//   draws; Web Audio's exponentialRampToValueAtTime is exactly this, so
//   playback and export agree to the sample). Curves come later.
// - Outside its first and last point the line holds their level.
// - No points = no line: the take plays at its stored flat volume (`gain_db`),
//   exactly as before. Nothing is lost.
//
// WITH POINTS, `gain_db` is what a copy of the app that predates the line
// plays (it ignores the points), and what weak hardware falls back to: the
// writer stores the line's average there (lineAverageDb).
//
// THE LIMITS: points range from −24 to +6 dB, so a line can duck a breath;
// the flat volume (gain_db, the Station's control) stays −12…+6. The
// sync worker imports this file for its own check (events/volume-line.ts), so
// the two can never disagree. Keep it pure: no imports.

export interface GainPoint {
  /** On the take's recording clock, whole ms. */
  atMs: number
  db: number
}

/** The quietest a point may be, dB. */
export const LINE_MIN_DB = -24
/** The loudest a point may be, dB. */
export const LINE_MAX_DB = 6
/** The most points a take's line may hold. */
export const LINE_MAX_POINTS = 500
/** A join's ramp at each seam, ms (Sam: "so there's no click"). */
export const SEAM_RAMP_MS = 10

const isLine = (p: readonly GainPoint[] | null | undefined): p is readonly GainPoint[] => Array.isArray(p) && p.length > 0

/** The line's level at `ms`, dB; `flatDb` when there is no line. */
export function lineDbAt(points: readonly GainPoint[] | null | undefined, ms: number, flatDb = 0): number {
  if (!isLine(points)) return flatDb
  if (ms <= points[0].atMs) return points[0].db
  const last = points[points.length - 1]
  if (ms >= last.atMs) return last.db
  // Binary search for the segment holding `ms`.
  let lo = 0
  let hi = points.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (points[mid].atMs <= ms) lo = mid
    else hi = mid
  }
  const a = points[lo]
  const b = points[hi]
  return a.db + ((b.db - a.db) * (ms - a.atMs)) / (b.atMs - a.atMs)
}

/** The line's time-weighted average over [fromMs, toMs], dB; `flatDb` with no line. */
export function lineAverageDb(points: readonly GainPoint[] | null | undefined, fromMs: number, toMs: number, flatDb = 0): number {
  if (!isLine(points)) return flatDb
  if (!(toMs > fromMs)) return lineDbAt(points, fromMs)
  // The breakpoints inside the window, plus its edges; each stretch between
  // them is straight, so its average is the mean of its ends.
  const ts = [fromMs, ...points.map((p) => p.atMs).filter((t) => t > fromMs && t < toMs), toMs]
  let sum = 0
  for (let i = 1; i < ts.length; i++) sum += ((lineDbAt(points, ts[i - 1]) + lineDbAt(points, ts[i])) / 2) * (ts[i] - ts[i - 1])
  return sum / (toMs - fromMs)
}

export type LineProblem = "malformed" | "unsorted" | "outside" | "range" | "too-many"

/**
 * What is wrong with a line, or null when it may be stored: points with whole
 * ms in strictly increasing order, on the recording (0 to its length when it
 * is known), each within the volume's limits, at most LINE_MAX_POINTS. The
 * server runs this same function (sync-worker events/volume-line.ts).
 */
export function lineProblem(points: unknown, take?: { durationMs?: number | null }): LineProblem | null {
  if (points == null) return null
  if (!Array.isArray(points)) return "malformed"
  if (points.length > LINE_MAX_POINTS) return "too-many"
  let prev = -Infinity
  for (const p of points as unknown[]) {
    if (!p || typeof p !== "object") return "malformed"
    const { atMs, db } = p as Record<string, unknown>
    if (typeof atMs !== "number" || !Number.isInteger(atMs) || typeof db !== "number" || !Number.isFinite(db)) return "malformed"
    if (atMs < 0 || (take?.durationMs != null && atMs > take.durationMs)) return "outside"
    if (db < LINE_MIN_DB || db > LINE_MAX_DB) return "range"
    if (atMs <= prev) return "unsorted"
    prev = atMs
  }
  return null
}

const round2 = (x: number) => Math.round(x * 100) / 100
const clampDb = (db: number) => Math.max(LINE_MIN_DB, Math.min(LINE_MAX_DB, db))

/** A line as it may be stored: whole ms, sorted, held in the limits, one
 *  point per ms (the later wins); empty = null (no line). */
export function normalizeLine(points: readonly GainPoint[] | null | undefined): GainPoint[] | null {
  if (!isLine(points)) return null
  const byMs = new Map<number, number>()
  for (const p of points) {
    if (!Number.isFinite(p.atMs) || !Number.isFinite(p.db)) continue
    byMs.set(Math.max(0, Math.round(p.atMs)), round2(clampDb(p.db)))
  }
  const out = [...byMs].sort((a, b) => a[0] - b[0]).map(([atMs, db]) => ({ atMs, db }))
  return out.length > 0 ? out.slice(0, LINE_MAX_POINTS) : null
}

/** The whole line moved up or down by `deltaDb`, held in the limits. */
export function shiftLine(points: readonly GainPoint[] | null | undefined, deltaDb: number): GainPoint[] | null {
  return normalizeLine(points?.map((p) => ({ atMs: p.atMs, db: p.db + deltaDb })))
}

export function sameLine(a: readonly GainPoint[] | null | undefined, b: readonly GainPoint[] | null | undefined): boolean {
  const x = isLine(a) ? a : []
  const y = isLine(b) ? b : []
  return x.length === y.length && x.every((p, i) => p.atMs === y[i].atMs && p.db === y[i].db)
}

/**
 * A cut at `atMs` (Sam, Nov 19): the line splits there, and each piece gets a
 * point at the new edge holding the level the line had at the cut, so each
 * piece keeps exactly the shape it had. No line, nothing to split.
 */
export function splitLineAt(points: readonly GainPoint[] | null | undefined, atMs: number): { first: GainPoint[] | null; second: GainPoint[] | null } {
  if (!isLine(points)) return { first: null, second: null }
  const at = Math.round(atMs)
  const edge = { atMs: at, db: round2(lineDbAt(points, at)) }
  const on = points.find((p) => p.atMs === at)
  const cutPoint = on ? { ...on } : edge
  return {
    first: [...points.filter((p) => p.atMs < at).map((p) => ({ ...p })), cutPoint],
    second: [{ ...cutPoint }, ...points.filter((p) => p.atMs > at).map((p) => ({ ...p }))],
  }
}

/** One piece going into a join: the stretch [fromMs, toMs] of its own line
 *  (flat at `flatDb` when it has none) lands at `atMs` on the joined clock. */
export interface StitchPart {
  points: readonly GainPoint[] | null | undefined
  flatDb: number
  fromMs: number
  toMs: number
  atMs: number
}

/**
 * A join (Sam, Nov 19): the pieces' lines, one after another on the joined
 * take's clock, with a SEAM_RAMP_MS ramp centred on each seam where the levels
 * on either side differ, so the step never clicks. Where they meet at one
 * level (a cut's two pieces, never changed since) nothing is added, so a join
 * of a cut gives back the line the cut split. When the whole result is one
 * level, it is a flat volume and no line (`points: null`).
 * This replaces question 49's "the first piece's volume wins".
 */
export function stitchLines(parts: readonly StitchPart[]): { points: GainPoint[] | null; flatDb: number } {
  const live = parts.filter((p) => p.toMs > p.fromMs)
  if (live.length === 0) return { points: null, flatDb: 0 }
  const at = (part: StitchPart, joinedMs: number) => lineDbAt(part.points, part.fromMs + (joinedMs - part.atMs), part.flatDb)
  const out: GainPoint[] = []
  const push = (atMs: number, db: number) => {
    const t = Math.round(atMs)
    const prev = out[out.length - 1]
    if (prev && t <= prev.atMs) {
      if (t === prev.atMs) prev.db = round2(db)
      return
    }
    out.push({ atMs: t, db: round2(db) })
  }
  for (let i = 0; i < live.length; i++) {
    const part = live[i]
    const start = part.atMs
    const end = part.atMs + (part.toMs - part.fromMs)
    const prev = live[i - 1]
    const next = live[i + 1]
    // Room for half a ramp on each side of each seam, within both pieces.
    const half = (a: StitchPart, b: StitchPart) => Math.max(1, Math.min(SEAM_RAMP_MS / 2, Math.floor((a.toMs - a.fromMs) / 2), Math.floor((b.toMs - b.fromMs) / 2)))
    const stepAt = (a: StitchPart, b: StitchPart, seam: number) => Math.abs(at(a, seam) - at(b, seam)) > 0.005
    let lo = start
    let hi = end
    if (prev && stepAt(prev, part, start)) {
      lo = start + half(prev, part)
      push(lo, at(part, lo))
    } else push(start, at(part, start))
    if (next && stepAt(part, next, end)) hi = end - half(part, next)
    for (const p of part.points ?? []) {
      const t = part.atMs + (p.atMs - part.fromMs)
      if (t > lo && t < hi) push(t, p.db)
    }
    push(hi, at(part, hi))
  }
  // Drop points that sit on the straight line between their neighbours.
  const lean: GainPoint[] = []
  for (let i = 0; i < out.length; i++) {
    const a = lean[lean.length - 1]
    const p = out[i]
    const b = out[i + 1]
    if (a && b && Math.abs(a.db + ((b.db - a.db) * (p.atMs - a.atMs)) / (b.atMs - a.atMs) - p.db) < 0.005) continue
    lean.push(p)
  }
  // And the ends: a line holds its first and last level anyway.
  while (lean.length > 1 && lean[0].db === lean[1].db) lean.shift()
  while (lean.length > 1 && lean[lean.length - 1].db === lean[lean.length - 2].db) lean.pop()
  if (lean.every((p) => p.db === lean[0].db)) return { points: null, flatDb: lean[0].db }
  return { points: lean, flatDb: round2(lineAverageDb(lean, live[0].atMs, live[live.length - 1].atMs + (live[live.length - 1].toMs - live[live.length - 1].fromMs))) }
}

/**
 * A take's level as it is written (`cell.audio.gain`). When it names a line:
 * the line normalized (empty = null, no line) and, with points, the flat
 * volume set to the line's average over the take's kept part — what a copy of
 * the app that predates the line plays (0 dB is stored as none). A level that
 * names no line (`gainPoints` absent) is returned as it is.
 */
export function settledLevel<T extends { gainDb: number | null; gainPoints?: readonly GainPoint[] | null }>(
  level: T,
  kept: { trimStartMs?: number | null; trimEndMs?: number | null; durationMs?: number | null },
): T & { gainPoints?: GainPoint[] | null } {
  if (level.gainPoints === undefined) return level as T & { gainPoints?: GainPoint[] | null }
  const points = normalizeLine(level.gainPoints)
  if (!points) return { ...level, gainPoints: null }
  const from = Math.max(0, kept.trimStartMs ?? 0)
  const end = kept.trimEndMs ?? kept.durationMs ?? null
  const to = end != null && end > from ? end : Math.max(from, points[points.length - 1].atMs)
  const avg = Math.round(lineAverageDb(points, from, to) * 10) / 10
  return { ...level, gainDb: avg === 0 ? null : avg, gainPoints: points }
}
