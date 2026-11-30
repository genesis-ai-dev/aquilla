// The Station's edit engine (AQU-2327). Ported from the working build on the
// Media Redesign canvas (board 40b, `station-build/station.logic.js`), where
// Sam tried it with real sound.
//
// A recording being edited is its ORIGINAL audio plus an ordered list of
// operations over it. Nothing here touches samples: the operations become a
// list of segments (which stretch of which source plays when), and the
// waveform, playback, the History rows and the saved version all read that
// same list. Deleting a part closes the gap; inserting audio pushes what
// follows later. Times are seconds on the recording's own clock.
//
// The clip's own settings — its trim (Start/End), fades and volume — are not
// operations: they never change the recording (40b's History footnote), so
// they live beside the list, and `shiftTime` keeps a trim on the same sound
// when an operation moves it.

import { lineDbAt, stitchLines, type GainPoint } from "@/lib/audio/volume-line"

/** A deleted part, in the edited recording's seconds when it was made. */
export interface DeleteOp {
  kind: "del"
  a: number
  b: number
}

/** Audio inserted at `at`, from another source (a take, a file, a recording). */
export interface InsertOp {
  kind: "ins"
  at: number
  /** The source's key; whoever renders or draws resolves it to samples. */
  src: string
  /** Its length in seconds. */
  len: number
  /** What it is, for the History row and the mark's tooltip. */
  label: string
}

export type EditOp = DeleteOp | InsertOp

/** One stretch of one source, in that source's own seconds. */
export interface Segment {
  src: string
  a: number
  b: number
  /** Set on inserted audio: its label. */
  ins?: string
}

/** A segment with where it sits in the edited recording. */
export interface PlacedSegment extends Segment {
  t0: number
  t1: number
}

const EPS = 1e-4

/** The recording as it stands after `ops`: its segments, in order. */
export function segmentsOf(baseSrc: string, baseDur: number, ops: readonly EditOp[]): Segment[] {
  let segs: Segment[] = [{ src: baseSrc, a: 0, b: Math.max(0, baseDur) }]
  for (const op of ops) {
    const out: Segment[] = []
    let t = 0
    if (op.kind === "del") {
      for (const g of segs) {
        const ga = t
        const gb = t + (g.b - g.a)
        if (gb <= op.a || ga >= op.b) out.push(g)
        else {
          if (op.a > ga) out.push({ ...g, b: g.a + (op.a - ga) })
          if (op.b < gb) out.push({ ...g, a: g.a + (op.b - ga) })
        }
        t = gb
      }
    } else {
      let done = false
      for (const g of segs) {
        const ga = t
        const gb = t + (g.b - g.a)
        if (!done && op.at >= ga && op.at <= gb) {
          if (op.at > ga) out.push({ ...g, b: g.a + (op.at - ga) })
          out.push({ src: op.src, a: 0, b: op.len, ins: op.label })
          if (op.at < gb) out.push({ ...g, a: g.a + (op.at - ga) })
          done = true
        } else out.push(g)
        t = gb
      }
      if (!done) out.push({ src: op.src, a: 0, b: op.len, ins: op.label })
    }
    segs = out
  }
  return segs.filter((g) => g.b - g.a > EPS)
}

export function lengthOf(segs: readonly Segment[]): number {
  let t = 0
  for (const g of segs) t += g.b - g.a
  return t
}

/** Where each segment sits in the edited recording. */
export function placeSegments(segs: readonly Segment[]): PlacedSegment[] {
  let t = 0
  return segs.map((g) => {
    const r = { ...g, t0: t, t1: t + (g.b - g.a) }
    t = r.t1
    return r
  })
}

/**
 * Where a moment of the recording ends up after one operation, so a trim (or
 * another placement's window) keeps the same sound. A moment inside a deleted
 * part lands where the part was. A moment after an insert point moves later
 * by the inserted length; one exactly at the point stays, so audio inserted at
 * Start is kept (40b's rule).
 */
export function shiftTime(t: number, op: EditOp): number {
  if (op.kind === "del") {
    const len = op.b - op.a
    return t <= op.a ? t : t >= op.b ? t - len : op.a
  }
  return op.at < t ? t + op.len : t
}

/** A window of the recording before `ops`, mapped through all of them. */
export function mapWindow(w: { start: number; end: number }, ops: readonly EditOp[]): { start: number; end: number } {
  let { start, end } = w
  for (const op of ops) {
    start = shiftTime(start, op)
    end = shiftTime(end, op)
  }
  return { start, end: Math.max(start, end) }
}

/** The joins a delete left inside one source, in the edited recording's seconds. */
export function joinsOf(placed: readonly PlacedSegment[]): number[] {
  const out: number[] = []
  for (let i = 1; i < placed.length; i++) {
    const p = placed[i - 1]
    const g = placed[i]
    if (!g.ins && !p.ins && p.src === g.src && Math.abs(p.b - g.a) > 1e-3) out.push(g.t0)
  }
  return out
}

/** The clip's own settings: they shape what plays, never the recording. */
export interface ClipMix {
  /** The kept part (Start and End), seconds. */
  trimA: number
  trimB: number
  /** Fade lengths, seconds; 0 = none. */
  fadeIn: number
  fadeOut: number
  /** The take's own volume in dB (the volume line); 0 = as evened (or as recorded). */
  gainDb: number
  /** AQU-2664: the evening-out correction, dB, applied before the volume line. */
  correctionDb?: number
  /** AQU-2668: the take's volume LINE on the edited recording's clock (ms),
   *  its own volume (no correction): `lineThroughEdits` of the take's line.
   *  Absent = flat at `gainDb`. */
  line?: readonly GainPoint[] | null
}

/** AQU-2664: the clip's stages added up, dB (correction, then its own volume).
 *  AQU-2668: with a line, the flat part only; `clipLineDbAt` reads the line. */
export const clipDb = (clip: ClipMix): number => (clip.correctionDb ?? 0) + (clip.gainDb || 0)

/** AQU-2668: the clip's level at `t` (s) before its fades: the correction,
 *  then its line (or its flat volume). */
export const clipLineDbAt = (clip: ClipMix, t: number): number =>
  clip.line?.length ? (clip.correctionDb ?? 0) + lineDbAt(clip.line, t * 1000) : clipDb(clip)

/** Does the clip play exactly as recorded (no fades, no volume, no line)? */
export const clipFlat = (clip: ClipMix): boolean => clip.fadeIn <= 0 && clip.fadeOut <= 0 && !clipDb(clip) && !clip.line?.length

export function dbToGain(db: number): number {
  return Math.pow(10, (db || 0) / 20)
}

/** The clip's level at time `t`: its volume, then the fades inside the kept part. */
export function gainAt(t: number, clip: ClipMix): number {
  let g = dbToGain(clipLineDbAt(clip, t))
  if (clip.fadeIn > 0 && t < clip.trimA + clip.fadeIn) g *= Math.max(0, (t - clip.trimA) / clip.fadeIn)
  if (clip.fadeOut > 0 && t > clip.trimB - clip.fadeOut) g *= Math.max(0, (clip.trimB - t) / clip.fadeOut)
  return g
}

/** The shortest kept part a trim may leave (40b). */
export const MIN_KEPT_SEC = 0.05

/** Start and End held inside the recording and apart by MIN_KEPT_SEC. A
 *  negative End means "the recording's end". */
export function clampTrim(trimA: number, trimB: number, length: number): { trimA: number; trimB: number } {
  const L = Math.max(MIN_KEPT_SEC, length)
  const a = Math.max(0, Math.min(trimA, L - MIN_KEPT_SEC))
  const b = trimB < 0 ? L : Math.max(a + MIN_KEPT_SEC, Math.min(trimB, L))
  return { trimA: a, trimB: b }
}

export const round2 = (x: number): number => Math.round(x * 100) / 100
export const round3 = (x: number): number => Math.round(x * 1000) / 1000

/**
 * AQU-2668: a take's volume line (on its recording's clock; `flatDb` when it
 * has none) carried through the Station's edits onto the edited recording's
 * clock — what the Station plays and draws, and what a saved version stores.
 * Each stretch of the recording keeps its own part of the line; a join a
 * delete left is a seam (a 10 ms ramp where the levels differ, `stitchLines`,
 * Join into one recording's rule); inserted audio holds the level where it
 * went in. A take with no line stays flat: `points` null.
 */
export function lineThroughEdits(
  points: readonly GainPoint[] | null | undefined,
  flatDb: number,
  placed: readonly PlacedSegment[],
  baseSrc: string,
): { points: GainPoint[] | null; flatDb: number } {
  if (!points?.length) return { points: null, flatDb }
  const levelNear = (i: number): number => {
    for (let k = i - 1; k >= 0; k--) if (placed[k].src === baseSrc) return lineDbAt(points, placed[k].b * 1000)
    for (let k = i + 1; k < placed.length; k++) if (placed[k].src === baseSrc) return lineDbAt(points, placed[k].a * 1000)
    return flatDb
  }
  const r = stitchLines(placed.map((g, i) =>
    g.src === baseSrc
      ? { points, flatDb, fromMs: g.a * 1000, toMs: g.b * 1000, atMs: g.t0 * 1000 }
      : { points: null, flatDb: levelNear(i), fromMs: 0, toMs: (g.b - g.a) * 1000, atMs: g.t0 * 1000 },
  ))
  // A line that comes out at one level stays a line (of one point): its level
  // may be one the flat volume can't hold (+24, −30), and the take's flat
  // volume is the line's average for older copies, not this level.
  return r.points ? r : { points: [{ atMs: 0, db: r.flatDb }], flatDb: r.flatDb }
}
