// AQU-2668 (Sam, Nov 19): a take's volume is a LINE, like Pro Tools' clip-gain
// line or REAPER's take envelope. This file is the line itself — pure, so the
// mixer, every export, the Station, a cut, a join and the undo steps all read
// one model.
//
// THE MODEL.
// - A list of points: `atMs` on the take's RECORDING clock (the same clock as
//   its trim, so a trim never moves the line off the sound under it) and `db`.
// - Straight segments between points, STRAIGHT ON SCREEN (Sam, Nov 30: "why
//   is this line curved when I've not used the curve tool?"): a segment is
//   interpolated in the line scale's POSITION (line-scale.ts, the taper the
//   Station's lane draws), the way Logic's automation is straight in its
//   fader's scale, and sounds the way it looks. Until Nov 30 segments were
//   straight in dB, which that scale drew as a sweeping curve below 0 dB.
//   SAVED LINES KEEP THEIR POINTS: only the shape between them changed.
//   Every reader goes through `segmentDb`: the drawing, every export (per
//   sample, `lineDbAt`), and playback (`sampledLine`, short ramps).
// - CURVES (Sam, Nov 30: "Logic's built it. Just build that"): a segment may
//   bend, stored on its FIRST point as `curve` (−1…1) and `shape` (absent: one
//   bow, fast-then-slow or slow-then-fast; "s": an S). Never extra points.
//   `segmentFrac` is the one curve: `lineDbAt` reads it (so every export
//   renders it per sample), the Station draws it, and the mixer plays it
//   sampled into short straight-in-dB ramps (`sampledLine`). A cut or a
//   join splits a bent segment into two that keep its shape (`insertPoint`).
// - Outside its first and last point the line holds their level.
// - No points = no line: the take plays at its stored flat volume (`gain_db`),
//   exactly as before. Nothing is lost.
//
// WITH POINTS, `gain_db` is what a copy of the app that predates the line
// plays (it ignores the points), and what weak hardware falls back to: the
// writer stores the line's average there (storedFlatDb).
//
// THE LIMITS (Sam, Nov 19; Nov 30: "plus 24 is a reasonable ask … this is
// volume automation"): a point goes from +24 dB down to −∞, SILENCE. Louder
// than full scale is held at the end of every path (the mixer's limiter and
// ceiling; an export's mix through the as-heard peak guard; in a file of one
// voice, a take with a line through the same guard on its own, Sam, Dec 5,
// question 245, and anything else there turned down whole), never by the line.
// - Silence is stored as `db: null`, the one form everywhere (JSON has no
//   −Infinity): the payload, the column, the history steps and in memory.
//   `lineDbAt` reads it as −Infinity (a gain of exactly 0).
// - Toward or away from a silent point the line is straight in dB to
//   SILENCE_FLOOR_DB (−80 dB, board 75's floor) and exactly silent at the
//   point; between two silent points it is silent throughout. That is the
//   curve an exponential ramp can play (it can't reach 0: the mixer ramps to
//   the floor and sets 0 at the point), and every export renders the same.
// - The flat volume (gain_db) stays −12…+6 (older copies read it); the
//   Station's control sets a level outside that as a line of one point. With a
//   line it holds the line's average GAIN (amplitude, so silence lowers it
//   without sinking it), held in those limits: `storedFlatDb`.
// The sync worker imports this file for its own check (events/volume-line.ts),
// so the two can never disagree. Keep it pure: its one import is the pure
// line-scale.ts.

import { lineDbOpen, linePosOpen } from "./line-scale"

export interface GainPoint {
  /** On the take's recording clock, ms, to the microsecond (Sam, Nov 19:
   *  sample-level zoom places a point on one sample, at any rate). */
  atMs: number
  /** dB, at most LINE_MAX_DB; null = silence (−∞). */
  db: number | null
  /** The bend of the segment from this point to the next, −1…1; absent or 0:
   *  straight. A bow: positive starts slow and ends fast, negative starts
   *  fast and ends slow. An S: positive is slow, fast, slow; negative fast,
   *  slow, fast. Meaningless (and dropped) on the last point. */
  curve?: number
  /** The bend's kind: "s" for an S-curve; absent for one bow. */
  shape?: "s"
}

/** How far a bend of 1 goes: the bow's exponent (e^(K·u)). */
const CURVE_K = 6

const bowFrac = (u: number, a: number) => (Math.abs(a) < 1e-9 ? u : Math.expm1(a * u) / Math.expm1(a))

/** How far along its levels a segment is at `u` (0…1 of its time): `u` when
 *  straight, else its bow or S (smooth, 0 at 0 and 1 at 1). */
export function segmentFrac(u: number, curve: number | undefined, shape: "s" | undefined): number {
  if (!curve) return u
  const a = Math.max(-1, Math.min(1, curve)) * CURVE_K
  if (shape !== "s") return bowFrac(u, a)
  return u < 0.5 ? 0.5 * bowFrac(2 * u, a) : 0.5 + 0.5 * bowFrac(2 * u - 1, -a)
}

/** Is this segment (from `p`) bent? */
export const isBent = (p: GainPoint | undefined): boolean => !!p?.curve

/** The loudest a point may be, dB. There is no lowest: null is silence.
 *  Only ever widen it: a rebuild re-checks old events (Nov 30: +6 → +24). */
export const LINE_MAX_DB = 24
/** The most points a take's line may hold. */
export const LINE_MAX_POINTS = 500
/** The latest a point may sit, ms (24 h): a ceiling so no time overflows the
 *  server's arithmetic. Only ever widen it: a rebuild re-checks old events. */
export const LINE_MAX_MS = 86_400_000
/** A time as a point keeps it: ms to the microsecond (0.001 ms). */
export const roundTimeMs = (ms: number): number => Math.round(ms * 1000) / 1000
/** A join's ramp at each seam, ms (Sam: "so there's no click"). */
export const SEAM_RAMP_MS = 10
/** Where a ramp into or out of silence bottoms out, dB (a gain of 1e-4) —
 *  board 75's floor: the drawing, playback and every export read this one
 *  constant, so they match. */
export const SILENCE_FLOOR_DB = -80
/** The flat volume's limits (gain_db, the Station's volume control). */
export const FLAT_MIN_DB = -12
export const FLAT_MAX_DB = 6

const isLine = (p: readonly GainPoint[] | null | undefined): p is readonly GainPoint[] => Array.isArray(p) && p.length > 0

/** A point's level, dB: −Infinity for silence. */
export const pointDb = (p: GainPoint): number => (p.db == null ? -Infinity : p.db)
/** A level as a point stores it: null for silence (−Infinity). */
export const storedPointDb = (db: number): number | null => (db === -Infinity ? null : db)
/** A point's level raised or lowered by `deltaDb` (the correction); silence stays silence. */
export const plusDb = (p: GainPoint, deltaDb: number): GainPoint => ({ ...p, db: p.db == null ? null : p.db + deltaDb })

/** Between two points, at `ms`: straight in the line scale's position (or
 *  along `a`'s bend in it); a silent end is the scale's bottom, so the level
 *  falls all the way to silence there. */
function segmentDb(a: GainPoint, b: GainPoint, ms: number): number {
  if (a.db == null && b.db == null) return -Infinity
  if (a.db === b.db) return a.db as number
  const pa = linePosOpen(pointDb(a))
  const pb = linePosOpen(pointDb(b))
  return lineDbOpen(pa + (pb - pa) * segmentFrac((ms - a.atMs) / (b.atMs - a.atMs), a.curve, a.shape))
}

/** The line's level at `ms`, dB (−Infinity: silent); `flatDb` when there is no line. */
export function lineDbAt(points: readonly GainPoint[] | null | undefined, ms: number, flatDb = 0): number {
  if (!isLine(points)) return flatDb
  if (ms <= points[0].atMs) return pointDb(points[0])
  const last = points[points.length - 1]
  if (ms >= last.atMs) return pointDb(last)
  // Binary search for the segment holding `ms`.
  let lo = 0
  let hi = points.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (points[mid].atMs <= ms) lo = mid
    else hi = mid
  }
  if (points[lo].atMs === ms) return pointDb(points[lo])
  return segmentDb(points[lo], points[hi], ms)
}

const gainOf = (db: number) => (db === -Infinity ? 0 : Math.pow(10, db / 20))

/** The gain summed over [t0, t1] of one straight-in-dB stretch (exact). */
function stretchArea(d0: number, d1: number, len: number): number {
  if (!(len > 0)) return 0
  const a0 = gainOf(d0)
  const a1 = gainOf(d1)
  if (Math.abs(d1 - d0) < 1e-9) return a0 * len
  return (len * (a1 - a0)) / Math.log(a1 / a0)
}

/**
 * The line's time-weighted average GAIN over [fromMs, toMs], in dB (Sam,
 * Nov 19: silence counts, so the average is of the amplitude, not of the dB);
 * −Infinity when it is silent throughout; `flatDb` with no line.
 */
export function lineAverageDb(points: readonly GainPoint[] | null | undefined, fromMs: number, toMs: number, flatDb = 0): number {
  if (!isLine(points)) return flatDb
  if (!(toMs > fromMs)) return lineDbAt(points, fromMs)
  const ts = [fromMs, ...points.map((p) => p.atMs).filter((t) => t > fromMs && t < toMs), toMs]
  let sum = 0
  for (let i = 1; i < ts.length; i++) {
    const t0 = ts[i - 1]
    const t1 = ts[i]
    const mid = (t0 + t1) / 2
    // Each stretch is a hold or one segment; its ends read through the floor.
    const at = (t: number) => {
      const d = lineDbAt(points, t)
      if (d !== -Infinity) return d
      return lineDbAt(points, mid) === -Infinity ? -Infinity : SILENCE_FLOOR_DB
    }
    const d0 = at(t0)
    const d1 = at(t1)
    if (d0 === -Infinity && d1 === -Infinity) continue
    if (d0 !== d1) {
      // A sloping stretch (straight in the scale, or bent): Simpson's rule
      // over its gain (smooth, so 64 steps is plenty).
      const N = 64
      const h = (t1 - t0) / N
      let acc = 0
      for (let k = 0; k <= N; k++) {
        const g = gainOf(lineDbAt(points, t0 + k * h))
        acc += g * (k === 0 || k === N ? 1 : k % 2 ? 4 : 2)
      }
      sum += (acc * h) / 3
      continue
    }
    sum += stretchArea(d0, d1, t1 - t0)
  }
  const avg = sum / (toMs - fromMs)
  return avg > 0 ? 20 * Math.log10(avg) : -Infinity
}

/**
 * The flat volume a take with this line stores (gain_db): its average gain
 * over [fromMs, toMs], to a tenth of a dB, held in FLAT_MIN_DB…FLAT_MAX_DB —
 * what a copy of the app that predates the line plays. A silent line stores
 * the quietest it can (−12).
 */
export function storedFlatDb(points: readonly GainPoint[], fromMs: number, toMs: number): number {
  const avg = lineAverageDb(points, fromMs, toMs)
  if (!Number.isFinite(avg)) return FLAT_MIN_DB
  const r = Math.round(Math.max(FLAT_MIN_DB, Math.min(FLAT_MAX_DB, avg)) * 10) / 10
  return Object.is(r, -0) ? 0 : r
}

export type LineProblem = "malformed" | "unsorted" | "outside" | "range" | "too-many"

/**
 * What is wrong with a line, or null when it may be stored: points with
 * times to the microsecond in strictly increasing order, on the recording (0
 * to its length when it is known, and never past LINE_MAX_MS), each a finite dB no louder than LINE_MAX_DB or null (silence),
 * a bend (when it has one) of −1…1 and a shape of "s" or none,
 * at most LINE_MAX_POINTS. The server runs this same function (sync-worker
 * events/volume-line.ts).
 */
export function lineProblem(points: unknown, take?: { durationMs?: number | null }): LineProblem | null {
  if (points == null) return null
  if (!Array.isArray(points)) return "malformed"
  if (points.length > LINE_MAX_POINTS) return "too-many"
  let prev = -Infinity
  for (const p of points as unknown[]) {
    if (!p || typeof p !== "object") return "malformed"
    const { atMs, db, curve, shape } = p as Record<string, unknown>
    if (typeof atMs !== "number" || !Number.isFinite(atMs)) return "malformed"
    if (db !== null && (typeof db !== "number" || !Number.isFinite(db))) return "malformed"
    if (curve !== undefined && (typeof curve !== "number" || !Number.isFinite(curve) || Math.abs(curve) > 1)) return "malformed"
    if (shape !== undefined && shape !== "s") return "malformed"
    if (atMs < 0 || atMs > LINE_MAX_MS || (take?.durationMs != null && atMs > take.durationMs)) return "outside"
    if (Math.abs(atMs * 1000 - Math.round(atMs * 1000)) > 1e-3) return "malformed"
    if (db !== null && db > LINE_MAX_DB) return "range"
    if (atMs <= prev) return "unsorted"
    prev = atMs
  }
  return null
}

const round2 = (x: number) => Math.round(x * 100) / 100
/** A level as a point stores it, held at the top and rounded; −∞ is silence. */
const toStored = (db: number): number | null => (db === -Infinity ? null : round2(Math.min(LINE_MAX_DB, db)))

/** A line as it may be stored: times to the microsecond, sorted, held at the
 *  top, silence as null, one point per time (the later wins); empty = null. */
export function normalizeLine(points: readonly GainPoint[] | null | undefined): GainPoint[] | null {
  if (!isLine(points)) return null
  const byMs = new Map<number, GainPoint>()
  for (const p of points) {
    if (!Number.isFinite(p.atMs)) continue
    const db = p.db == null ? -Infinity : p.db
    if (Number.isNaN(db) || db === Infinity) continue
    const atMs = Math.max(0, roundTimeMs(p.atMs))
    byMs.set(atMs, withBend({ atMs, db: toStored(db) }, p.curve, p.shape))
  }
  const out = [...byMs.values()].sort((a, b) => a.atMs - b.atMs)
  if (out.length === 0) return null
  // The last point starts no segment.
  const last = out[out.length - 1]
  delete last.curve
  delete last.shape
  return thinLine(out)
}

/** A point with a bend as it is stored: −1…1 to 0.001, none when 0 (and a
 *  shape only with a bend). */
export function withBend(p: GainPoint, curve: number | undefined, shape: "s" | undefined): GainPoint {
  const out: GainPoint = { atMs: p.atMs, db: p.db }
  const c = typeof curve === "number" && Number.isFinite(curve) ? Math.round(Math.max(-1, Math.min(1, curve)) * 1000) / 1000 : 0
  if (c) {
    out.curve = c
    if (shape === "s") out.shape = "s"
  }
  return out
}

/**
 * The line with a point at `atMs` (when it has none there), at the level the
 * line has there, splitting the segment it falls in. A bent segment's two
 * pieces keep its shape: a bow's pieces are exactly the same curve; an S's
 * piece that holds its middle stays an S of the same bend (the nearest), the
 * other piece is exactly the bow it is. Before the first point or after the
 * last, the new point holds that level, straight.
 */
export function insertPoint(points: readonly GainPoint[], atMs: number): GainPoint[] {
  const at = roundTimeMs(atMs)
  const out = points.map((p) => ({ ...p }))
  const j = out.findIndex((p) => p.atMs >= at)
  if (j >= 0 && out[j].atMs === at) return out
  const db = toStored(lineDbAt(points, at))
  if (j <= 0) {
    out.splice(j === -1 ? out.length : 0, 0, { atMs: at, db })
    return out
  }
  const a = out[j - 1]
  const b = out[j]
  const mid: GainPoint = { atMs: at, db }
  if (isBent(a)) {
    const t = (at - a.atMs) / (b.atMs - a.atMs)
    const c = a.curve as number
    if (a.shape !== "s") {
      Object.assign(out[j - 1], withBend(a, c * t, undefined))
      Object.assign(mid, withBend(mid, c * (1 - t), undefined))
    } else if (t <= 0.5) {
      // The first half of an S is a bow of 2·t of its bend (a·2t in the exponent).
      const first = withBend(a, c * 2 * t, undefined)
      delete out[j - 1].curve
      delete out[j - 1].shape
      Object.assign(out[j - 1], first)
      Object.assign(mid, t === 0.5 ? withBend(mid, -c, undefined) : withBend(mid, c, "s"))
    } else {
      Object.assign(mid, withBend(mid, -c * 2 * (1 - t), undefined))
    }
  }
  out.splice(j, 0, mid)
  return out
}

/** The stretch [fromMs, toMs] of a line: its points inside, with a point at
 *  each end at the line's level there (bends split by `insertPoint`). */
export function sliceLine(points: readonly GainPoint[], fromMs: number, toMs: number): GainPoint[] {
  const cut = insertPoint(insertPoint(points, fromMs), toMs)
  const a = roundTimeMs(fromMs)
  const b = roundTimeMs(toMs)
  const out = cut.filter((p) => p.atMs >= a && p.atMs <= b)
  const last = out[out.length - 1]
  if (last) {
    delete last.curve
    delete last.shape
  }
  return out
}

/** The line for a player that ramps straight in dB (Web Audio's exponential
 *  ramps): each sloping segment (straight in the scale, or bent) sampled into
 *  short straight-in-dB pieces, about every `stepMs` (8 to 96 per segment),
 *  so playback follows the line as drawn. Toward silence a piece stops at
 *  SILENCE_FLOOR_DB (the player sets 0 at the silent point). A line of level
 *  stretches only comes back as it is. */
export function sampledLine(points: readonly GainPoint[], stepMs = 10): readonly GainPoint[] {
  // A step (two points at one moment, where a joined copy's parts meet) is not sampled.
  const slopes = (i: number) => i < points.length - 1 && points[i].db !== points[i + 1].db && points[i + 1].atMs > points[i].atMs
  if (!points.some((_, i) => slopes(i))) return points
  const out: GainPoint[] = []
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    out.push({ atMs: a.atMs, db: a.db })
    const b = points[i + 1]
    if (!b || !slopes(i)) continue
    const n = Math.max(8, Math.min(96, Math.ceil((b.atMs - a.atMs) / stepMs)))
    for (let k = 1; k < n; k++) {
      const t = a.atMs + ((b.atMs - a.atMs) * k) / n
      out.push({ atMs: t, db: Math.max(SILENCE_FLOOR_DB, segmentDb(a, b, t)) })
    }
  }
  return out
}

/** The line with `deltaDb` added to its LEVEL (the evening-out correction, a
 *  track's volume), keeping its shape: sampled first (`sampledLine`), so the
 *  shape is the one drawn from the person's own points, then raised. */
export function offsetLine(points: readonly GainPoint[], deltaDb: number): GainPoint[] {
  return sampledLine(points).map((p) => plusDb({ atMs: p.atMs, db: p.db }, deltaDb))
}

/** How far the line would move at `p` if it were dropped (dB; silence weighs heavily). */
function dropCost(prev: GainPoint, p: GainPoint, next: GainPoint): number {
  // A bend on either side is the person's shape: dropped last.
  if (isBent(prev) || isBent(p)) return 500
  const without = segmentDb(prev, next, p.atMs)
  if (p.db == null) return without === -Infinity ? 0 : 1000
  if (without === -Infinity) return 1000
  return Math.abs(without - p.db)
}

/**
 * Review S3: a line held to `max` points by dropping, one at a time, the
 * point whose loss moves the line least (in dB, a silent run read through the
 * floor) — never its ends, never a cut at the tail, and every time kept to
 * the microsecond. A line within the limit comes back as it is.
 */
export function thinLine(points: GainPoint[], max = LINE_MAX_POINTS): GainPoint[] {
  if (points.length <= max) return points
  const pts = points.slice()
  const cost = pts.map((p, i) => (i === 0 || i === pts.length - 1 ? Infinity : dropCost(pts[i - 1], p, pts[i + 1])))
  while (pts.length > max) {
    let best = 1
    for (let i = 2; i < pts.length - 1; i++) if (cost[i] < cost[best]) best = i
    pts.splice(best, 1)
    cost.splice(best, 1)
    for (const i of [best - 1, best]) {
      if (i > 0 && i < pts.length - 1) cost[i] = dropCost(pts[i - 1], pts[i], pts[i + 1])
    }
  }
  return pts
}

/** The whole line moved up or down by `deltaDb`, held at the top; silence stays silence. */
export function shiftLine(points: readonly GainPoint[] | null | undefined, deltaDb: number): GainPoint[] | null {
  return normalizeLine(points?.map((p) => plusDb(p, deltaDb)))
}

export function sameLine(a: readonly GainPoint[] | null | undefined, b: readonly GainPoint[] | null | undefined): boolean {
  const x = isLine(a) ? a : []
  const y = isLine(b) ? b : []
  return x.length === y.length && x.every((p, i) => p.atMs === y[i].atMs && p.db === y[i].db && (p.curve ?? 0) === (y[i].curve ?? 0) && p.shape === y[i].shape)
}

/**
 * A cut at `atMs` (Sam, Nov 19): the line splits there, and each piece gets a
 * point at the new edge holding the level the line had at the cut (silence
 * stays silence), so each piece keeps exactly the shape it had. No line,
 * nothing to split.
 */
export function splitLineAt(points: readonly GainPoint[] | null | undefined, atMs: number): { first: GainPoint[] | null; second: GainPoint[] | null } {
  if (!isLine(points)) return { first: null, second: null }
  const at = roundTimeMs(atMs)
  // A bent segment the cut falls in is split into two that keep its shape.
  const all = insertPoint(points, at)
  const k = all.findIndex((p) => p.atMs === at)
  const end = { atMs: at, db: all[k].db }
  return {
    first: [...all.slice(0, k), end],
    second: all.slice(k).map((p) => ({ ...p })),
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
 * on either side differ, so the step never clicks (into or out of silence it
 * ramps through the floor). Where they meet at one level (a cut's two pieces,
 * never changed since) nothing is added, so a join of a cut gives back the
 * line the cut split. When the whole result is one audible level, it is a flat
 * volume and no line (`points: null`); otherwise `flatDb` is the flat volume
 * it stores for older copies (`storedFlatDb`).
 * This replaces question 49's "the first piece's volume wins".
 */
export function stitchLines(parts: readonly StitchPart[]): { points: GainPoint[] | null; flatDb: number } {
  const live = parts.filter((p) => p.toMs > p.fromMs)
  if (live.length === 0) return { points: null, flatDb: 0 }
  const at = (part: StitchPart, joinedMs: number) => lineDbAt(part.points, part.fromMs + (joinedMs - part.atMs), part.flatDb)
  const out: GainPoint[] = []
  const push = (atMs: number, db: number, bend?: GainPoint) => {
    const t = roundTimeMs(atMs)
    const pt = withBend({ atMs: t, db: toStored(db) }, bend?.curve, bend?.shape)
    const prev = out[out.length - 1]
    if (prev && t <= prev.atMs) {
      if (t === prev.atMs) out[out.length - 1] = pt
      return
    }
    out.push(pt)
  }
  for (let i = 0; i < live.length; i++) {
    const part = live[i]
    const start = part.atMs
    const end = part.atMs + (part.toMs - part.fromMs)
    const prev = live[i - 1]
    const next = live[i + 1]
    // Room for half a ramp on each side of each seam, within both pieces.
    const half = (a: StitchPart, b: StitchPart) => Math.max(1, Math.min(SEAM_RAMP_MS / 2, Math.floor((a.toMs - a.fromMs) / 2), Math.floor((b.toMs - b.fromMs) / 2)))
    const stepAt = (a: StitchPart, b: StitchPart, seam: number) => {
      const x = at(a, seam)
      const y = at(b, seam)
      return x !== y && !(Math.abs(x - y) <= 0.005)
    }
    let lo = start
    let hi = end
    if (prev && stepAt(prev, part, start)) {
      lo = start + half(prev, part)
      push(lo, at(part, lo))
    } else push(start, at(part, start))
    if (next && stepAt(part, next, end)) hi = end - half(part, next)
    if (isLine(part.points)) {
      // Its own stretch, bends split where it is cut (the ends were pushed
      // or are pushed below at the level there).
      const own = sliceLine(part.points, part.fromMs + (lo - part.atMs), part.fromMs + (hi - part.atMs))
      for (const p of own) {
        const t = part.atMs + (p.atMs - part.fromMs)
        if (t >= lo && t < hi) push(t, pointDb(p), p)
      }
    }
    push(hi, at(part, hi))
  }
  // Drop points that sit on the straight line between their neighbours (or
  // inside a silent run).
  const lean: GainPoint[] = []
  for (let i = 0; i < out.length; i++) {
    const a = lean[lean.length - 1]
    const p = out[i]
    const b = out[i + 1]
    if (a && b && !isBent(a) && !isBent(p)) {
      if (a.db == null && p.db == null && b.db == null) continue
      if (a.db != null && p.db != null && b.db != null && Math.abs(segmentDb(a, b, p.atMs) - p.db) < 0.005) continue
    }
    lean.push(p)
  }
  // And the ends: a line holds its first and last level anyway.
  while (lean.length > 1 && lean[0].db === lean[1].db) lean.shift()
  while (lean.length > 1 && lean[lean.length - 1].db === lean[lean.length - 2].db) lean.pop()
  const tail = lean[lean.length - 1]
  delete tail.curve
  delete tail.shape
  if (lean[0].db != null && lean.every((p) => p.db === lean[0].db)) return { points: null, flatDb: lean[0].db }
  const lastPart = live[live.length - 1]
  // Review S3: a join of long lines is thinned to the limit, never refused.
  const held = thinLine(lean)
  return { points: held, flatDb: storedFlatDb(held, live[0].atMs, lastPart.atMs + (lastPart.toMs - lastPart.fromMs)) }
}

/**
 * Review S4: a line held inside a recording of `durationMs` (when known):
 * the points past its end become one point at the end, at the level the line
 * has there, so the server never refuses it for a hair of rounding.
 */
function heldToLength(points: readonly GainPoint[] | null | undefined, durationMs: number | null | undefined): readonly GainPoint[] | null | undefined {
  if (!isLine(points) || durationMs == null || !(durationMs >= 0)) return points
  if (points[points.length - 1].atMs <= durationMs) return points
  return insertPoint(points, durationMs).filter((p) => p.atMs <= roundTimeMs(durationMs))
}

/**
 * A take's level as it is written (`cell.audio.gain`). When it names a line:
 * the line normalized (empty = null, no line) and, with points, the flat
 * volume set to `storedFlatDb` over the take's kept part — what a copy of the
 * app that predates the line plays (0 dB is stored as none). A level that
 * names no line (`gainPoints` absent) is returned as it is.
 */
export function settledLevel<T extends { gainDb: number | null; gainPoints?: readonly GainPoint[] | null }>(
  level: T,
  kept: { trimStartMs?: number | null; trimEndMs?: number | null; durationMs?: number | null },
): T & { gainPoints?: GainPoint[] | null } {
  if (level.gainPoints === undefined) return level as T & { gainPoints?: GainPoint[] | null }
  const points = normalizeLine(heldToLength(level.gainPoints, kept.durationMs))
  if (!points) return { ...level, gainPoints: null }
  const from = Math.max(0, kept.trimStartMs ?? 0)
  const end = kept.trimEndMs ?? kept.durationMs ?? null
  const to = end != null && end > from ? end : Math.max(from, points[points.length - 1].atMs)
  const flat = storedFlatDb(points, from, to)
  return { ...level, gainDb: flat === 0 ? null : flat, gainPoints: points }
}

/**
 * Review M1: a flat-volume edit (the Station's volume drag, − and +, or the
 * level its Save carries) on a take with a line moves the WHOLE LINE by the
 * change (`shiftLine`), so it is heard; written alone it would only change the
 * stored average, which nothing new plays. A level that names a line already,
 * no change to the flat volume, or a take with no line: the level as it is.
 * Callers settle the result (`settledLevel`).
 */
export function withFlatEdit<T extends { gainDb: number | null; gainPoints?: readonly GainPoint[] | null }>(
  stored: { gainDb?: number | null; gainPoints?: readonly GainPoint[] | null },
  level: T,
): T & { gainPoints?: readonly GainPoint[] | null } {
  if (level.gainPoints !== undefined || !isLine(stored.gainPoints)) return level
  const delta = (level.gainDb ?? 0) - (stored.gainDb ?? 0)
  if (delta === 0) return level
  return { ...level, gainPoints: shiftLine(stored.gainPoints, delta) }
}
