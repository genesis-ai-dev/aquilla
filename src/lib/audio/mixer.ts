// The app's one playback mixer (AQU-2327, slice 8; the audio-levels plan's
// phase 1b reuses it to even out takes). Built on the ONE long-lived output
// context (output-context.ts says why there is only one):
//
//     element ─▶ take gain (its volume, its fades) ─▶ [its volume line] ─▶ track gain ─▶ main volume ─▶ peak guard (limiter, its make-up undone, ceiling) ─▶ hard limit ─▶ out
//
// AQU-2668: a take whose volume is a LINE (volume-line.ts) gets a second gain
// node after its fades, made the first time it needs one, which carries the
// line (correction included) as automation on this one shared context:
// exponentialRampToValueAtTime between the line's points sampled every ~10 ms
// (`sampledLine`: straight in the Station's scale, bends included), the same
// curve every export renders per sample. The fade node then
// carries the fades alone. Re-scheduled from where the element is on play,
// seek, pause (a hold: the level there, nothing ahead) and rate changes.
// WEAK HARDWARE (Sam's standing rule): where the line can't be scheduled
// (no exponential ramp, a ramp that throws) or the device is constrained
// (low-memory mode), the take plays flat at its line's average.
//
// Why a graph at all: an <audio> element's `volume` can only turn a take DOWN
// (it stops at 1), iPhone and iPad ignore it entirely, and a fade has to land
// on the sample, not on the next timer tick. A take's volume and fades are
// data on the clip (cell.audio.gain); this is where playback honours them, so
// the timeline sounds like the Station and like the exports.
//
// WHICH ELEMENTS. Only elements whose sound is same-origin can feed a graph:
// a cross-origin stream without CORS plays SILENCE once routed. Takes play
// from blob URLs (the bytes cache), so they are routed; a stream URL is left
// on its own `volume` (it can still be turned down) until stream elements are
// proven with `crossOrigin` in every browser (the worker already answers `*`).
// Where there is no AudioContext at all (the unit suite), nothing is routed
// and every element keeps `volume`, exactly as before.

import { getOutputContext, peekOutputContext } from "./output-context"
import { evenOutCorrection, lineOf, takeGainDb, type TakeGainFields } from "./take-gain"
import { lineDbAt, offsetLine, sampledLine, SILENCE_FLOOR_DB, type GainPoint } from "./volume-line"
import { CEILING_HEADROOM, ceilingCurve } from "./peak-guard"
import { isLowMemoryActive } from "@/lib/perf/low-memory"

/** A take's level on its own clock: its volume, its fades, its kept part. */
export interface ClipLevel {
  gainDb: number
  fadeInSec: number
  fadeOutSec: number
  /** The kept part on the clip's own clock (its trim). */
  startSec: number
  /** Null = the clip's natural end (unknown until it is measured). */
  endSec: number | null
  /** AQU-2668: its volume line on the clip's clock (ms), correction included.
   *  Absent = flat at `gainDb`; present, `gainDb` is its average (the
   *  fallback where the line can't be scheduled). */
  line?: readonly GainPoint[]
}

export const FLAT_LEVEL: ClipLevel = { gainDb: 0, fadeInSec: 0, fadeOutSec: 0, startSec: 0, endSec: null }

/**
 * AQU-2501 (stage 2 review, finding 12): a sound stopped or started in the
 * middle of its waveform — a hold, a Pause, a join where a take is not at its
 * own start — steps from one level to another in a single sample, which is
 * heard as a click. Ramping over this long instead (a few milliseconds, far
 * under anything heard as a fade) removes the click. It never moves a start:
 * a start fades in from its own sample, and a stop fades out to its own
 * sample (or, one asked for now, over the next few ms).
 */
export const EDGE_FADE_SEC = 0.005

/** A take's stored level (CodexCellAttachment fields), or null when it has none.
 *  AQU-2664: its volume is the take's gain (take-gain.ts) — its own volume plus
 *  its evening-out correction — the same number every export applies. */
export function clipLevelOf(att: (TakeGainFields & {
  fadeInMs?: number | null
  fadeOutMs?: number | null
  trimStartMs?: number | null
  trimEndMs?: number | null
  durationMs?: number | null
}) | null | undefined): ClipLevel | null {
  if (!att) return null
  const gainDb = takeGainDb(att)
  const fadeInSec = (att.fadeInMs ?? 0) / 1000
  const fadeOutSec = (att.fadeOutMs ?? 0) / 1000
  const own = lineOf(att)
  if (!gainDb && !fadeInSec && !fadeOutSec && !own) return null
  const end = att.trimEndMs ?? att.durationMs ?? null
  const level: ClipLevel = { gainDb, fadeInSec, fadeOutSec, startSec: (att.trimStartMs ?? 0) / 1000, endSec: end != null ? end / 1000 : null }
  if (own) {
    const c = evenOutCorrection(att).correctionDb
    // The correction raises the line's level and keeps its drawn shape.
    level.line = c ? offsetLine(own, c) : own
  }
  return level
}

/**
 * AQU-2494 (review, Nov 9): a clip made of several takes' kept parts back to
 * back — a cut take joined into one copy for playback following the
 * recordings. One level per part, in order, each on the COPY's clock (where
 * that part starts and ends in it). A single take is still one ClipLevel.
 */
export type ClipLevels = ClipLevel | readonly ClipLevel[]

const isParts = (l: ClipLevels): l is readonly ClipLevel[] => Array.isArray(l)

/**
 * The levels of a joined copy from its pieces: each piece's window on the
 * recording's clock, the silence left before it, and its take's stored level.
 * Null when every piece plays as recorded.
 */
export function joinedLevelsOf(
  pieces: readonly { start: number; end: number; gapBeforeSec?: number; overlapBeforeSec?: number; att: Parameters<typeof clipLevelOf>[0] }[],
): readonly ClipLevel[] | null {
  let at = 0
  let any = false
  const out = pieces.map((p) => {
    // As the joined copy places it (tail-cut `spanPlaces`): after the silence
    // left before it, or pulled back over the piece before (AQU-2432).
    const gap = p.gapBeforeSec != null && p.gapBeforeSec > 0 ? p.gapBeforeSec : 0
    const overlap = p.overlapBeforeSec != null && p.overlapBeforeSec > 0 ? p.overlapBeforeSec : 0
    at = Math.max(0, at + gap - overlap)
    const own = clipLevelOf(p.att)
    if (own) any = true
    const level: ClipLevel = { ...(own ?? FLAT_LEVEL), startSec: at, endSec: at + (p.end - p.start) }
    // AQU-2668: its line moves from the recording's clock onto the copy's.
    if (own?.line) level.line = own.line.map((pt) => ({ ...pt, atMs: pt.atMs + (at - p.start) * 1000 }))
    at = level.endSec as number
    return level
  })
  return any ? out : null
}

/** The level at a moment of the clip: volume (AQU-2668: its line), then the
 *  fades inside the kept part. For a joined copy, the level of the part that
 *  moment falls in. */
export function levelAt(t: number, levels: ClipLevels): number {
  const l = isParts(levels) ? (levels.find((s) => s.endSec != null && t < s.endSec) ?? levels[levels.length - 1]) : levels
  if (!l) return 1
  let g = Math.pow(10, (l.line ? lineDbAt(l.line, t * 1000) : l.gainDb || 0) / 20)
  if (l.fadeInSec > 0 && t < l.startSec + l.fadeInSec) g *= Math.max(0, Math.min(1, (t - l.startSec) / l.fadeInSec))
  if (l.fadeOutSec > 0 && l.endSec != null && t > l.endSec - l.fadeOutSec) g *= Math.max(0, Math.min(1, (l.endSec - t) / l.fadeOutSec))
  return g
}

interface Graph {
  ctx: AudioContext
  master: GainNode
  /** Null where the context has no compressor: the main volume then goes
   *  straight out, unguarded, rather than the whole graph failing. */
  guard: DynamicsCompressorNode | null
  /** After the limiter, a ceiling (peak-guard.ts `guardPeak`), so what the
   *  limiter lets through on a fast or very hot peak never passes full scale.
   *  Null where the context has no WaveShaper. */
  ceiling: WaveShaperNode | null
  tracks: Map<string, GainNode>
}

interface Route {
  source: MediaElementAudioSourceNode
  clip: GainNode
  /** AQU-2668: the take's volume-line node, after `clip`; made when first needed. */
  line: GainNode | null
  /** Review S5: making the line node failed once; the take plays flat. */
  lineFailed?: boolean
  /** Where the take's nodes go (its track). */
  out: AudioNode
  level: ClipLevels | null
}

/**
 * The peak guard's attack: fast, so a raised take or two overlapping never clip.
 * AQU-2471 (browser pass 2, Nov 9): the fastest the engine takes (1 ms). At
 * 3 ms, against the engine's 6 ms look-ahead, a peak rising from a released
 * guard was not pulled down in time: ten voices at 0.2 each (1.67 summed)
 * left 0.6–1.5% of their samples on the hard limit, about every 100 ms.
 */
const GUARD_ATTACK_SEC = 0.001
/** The guard's curve (also what its automatic make-up gain is worked from). */
const GUARD_THRESHOLD_DB = -1
const GUARD_RATIO = 20
/**
 * AQU-2471 (browser pass 2, Nov 9): a compressor node applies an automatic
 * MAKE-UP GAIN to everything it passes (the Web Audio spec: the 0.6 power of
 * one over its gain on a full-scale sound): +0.57 dB with this threshold and
 * ratio. It lifted a sum the guard held at −0.73 dB to −0.16 dB, leaving a
 * peak nothing to spare under full scale, and played every sound under the
 * threshold 0.57 dB above its own level (and above a player straight to the
 * output, and an export). This gain, right after the guard, undoes it.
 */
const GUARD_MAKEUP_UNDONE = Math.pow(10, (0.6 * GUARD_THRESHOLD_DB * (1 - 1 / GUARD_RATIO)) / 20)
/**
 * AQU-2471 (browser pass, Nov 9): how long a newly made peak guard is given to
 * settle. See `settleGuard`. Measured against the real engine (an offline
 * render): 80 ms is enough; this leaves it room.
 */
const GUARD_SETTLE_SEC = 0.15
/** The guard's attack while it settles: the slowest the node allows. */
const GUARD_SETTLING_ATTACK_SEC = 1

/**
 * AQU-2471 (review, Nov 9): the mixer's LAST stage, after the peak guard and
 * always on: a plain hard limit at full scale. Nothing ever leaves the mixer
 * above it.
 *
 * The guard alone did not promise that. While it settles (`settleGuard`) its
 * attack is slow, so a sound over full scale in that window went out as it
 * came — 2.13 for a sound at twice full scale, in the offline render of this
 * mixer — and settled it still lets 1.03 to 1.07 through. The guard stays the
 * thing that holds a loud passage down smoothly; this only catches what gets
 * past it, so it is silent in ordinary playback (the same render: the first
 * clip still starts at full level, and nothing over full scale goes out).
 *
 * The slow-attack window is still needed with it: the same render with the
 * guard fed silence from the moment it is made but no slow attack faded a clip
 * that started with the mixer (0.29 of its level in its first 10 ms, 0.58 for
 * one 20 ms later). So both stay.
 *
 * A WaveShaperNode does exactly this with a two-point curve: inside ±1 the
 * curve is the straight line from −1 to 1 (the sound as it is), and the spec
 * holds anything past either end at that end. No oversampling: it adds no
 * delay. A context without one plays unlimited, as before.
 */
function hardLimit(ctx: AudioContext): WaveShaperNode | null {
  if (typeof ctx.createWaveShaper !== "function") return null
  try {
    const limit = ctx.createWaveShaper()
    limit.curve = new Float32Array([-1, 1])
    limit.oversample = "none"
    return limit
  } catch {
    return null
  }
}

/**
 * AQU-2471 (browser pass, Nov 9): the first clip after a quiet stretch faded in
 * — its first 10 ms at 32% of its level, a tenth of a second to reach full.
 *
 * The cause is the peak guard. A compressor's level detector starts CLOSED (at
 * zero) and opens over about a tenth of a second of running; and a browser does
 * not run a compressor at all while nothing is feeding it, once the context is
 * more than a second or two old. The guard is made when the first sound needs
 * the mixer, so on a context that had already run a while (Play pressed 1.5 s
 * or more before the first clip from memory) it had never run when that clip's
 * first sample arrived, and opened ON the clip. A player through the mixer hid
 * it: it feeds the guard from the moment it is routed, long before it sounds.
 *
 * So a guard is run from the moment it is made, on digital silence, and while
 * its detector opens its attack is held slow: the detector's climb from zero
 * then pulls nothing down, and a sound that starts with the guard — the worst
 * case — is at full level from its first sample (within 0.06 dB, with no step).
 * After GUARD_SETTLE_SEC the attack is fast again and it guards as before.
 * Both are timed on the context's clock, so a context that is asleep when the
 * guard is made settles it when it wakes.
 */
function settleGuard(ctx: AudioContext, guard: DynamicsCompressorNode): void {
  const now = ctx.currentTime
  if (typeof guard.attack.setValueAtTime === "function") {
    guard.attack.setValueAtTime(GUARD_SETTLING_ATTACK_SEC, now)
    guard.attack.setValueAtTime(GUARD_ATTACK_SEC, now + GUARD_SETTLE_SEC)
  }
  if (typeof ctx.createBuffer !== "function" || typeof ctx.createBufferSource !== "function") return
  try {
    const rate = ctx.sampleRate || 48000
    const silence = ctx.createBufferSource()
    // A new buffer is all zeros. Twice the settle time: it must not run out first.
    silence.buffer = ctx.createBuffer(1, Math.ceil(rate * GUARD_SETTLE_SEC * 2), rate)
    silence.connect(guard)
    silence.start(now)
  } catch {
    // It plays, as it did: only the very first sound may come in soft.
  }
}

let graph: Graph | null = null
let masterVolume = 1
const trackDb = new Map<string, number>()
const routes = new WeakMap<HTMLMediaElement, Route>()
/** AQU-2471 (review, Nov 9): players sent straight to the output only because
 *  the context was asleep when they were wired, and where they would go. */
const routeLater = new WeakMap<HTMLMediaElement, { trackKey: string; level: ClipLevels | null }>()

function ensureGraph(): Graph | null {
  const ctx = getOutputContext()
  if (!ctx || typeof ctx.createGain !== "function") return null
  if (graph && graph.ctx === ctx) return graph
  // The peak guard: a hard-kneed, fast limiter just under full scale, so a
  // raised take (or two overlapping) never clips the output. A context
  // without a compressor still plays, unguarded: a missing guard must never
  // take every chip's Play down with it.
  let guard: DynamicsCompressorNode | null = null
  if (typeof ctx.createDynamicsCompressor === "function") {
    guard = ctx.createDynamicsCompressor()
    guard.threshold.value = GUARD_THRESHOLD_DB
    guard.knee.value = 0
    guard.ratio.value = GUARD_RATIO
    guard.attack.value = GUARD_ATTACK_SEC
    guard.release.value = 0.1
  }
  // Sam, Nov 30: a take's volume line reaches +24 dB, past what the limiter
  // alone holds (a 20:1 ratio lets a peak 25 dB over through ~1 dB hot). A
  // ceiling, guardPeak (peak-guard.ts), follows it: unchanged under −1 dBFS, a
  // smooth knee above that never reaches full scale. It never touches the
  // person's line; it only keeps the sum from clipping.
  let ceiling: WaveShaperNode | null = null
  let ceilingIn: GainNode | null = null
  if (guard && typeof ctx.createWaveShaper === "function") {
    ceilingIn = ctx.createGain()
    ceilingIn.gain.value = 1 / CEILING_HEADROOM
    ceiling = ctx.createWaveShaper()
    ceiling.curve = ceilingCurve()
  }
  const master = ctx.createGain()
  master.gain.value = masterVolume
  // AQU-2471 (review, Nov 9): …and after it, always, the hard limit.
  const limit = hardLimit(ctx)
  const out: AudioNode = limit ?? ctx.destination
  if (limit) limit.connect(ctx.destination)
  if (guard) {
    master.connect(guard)
    // AQU-2471 (browser pass 2, Nov 9): its make-up gain undone on the way out.
    const makeup = ctx.createGain()
    makeup.gain.value = GUARD_MAKEUP_UNDONE
    guard.connect(makeup)
    // AQU-2668 (Sam, Nov 30): then the ceiling, where there is one — the knee
    // bends what the limiter lets past before the hard limit could clip it.
    if (ceiling && ceilingIn) {
      makeup.connect(ceilingIn)
      ceilingIn.connect(ceiling)
      ceiling.connect(out)
    } else makeup.connect(out)
    settleGuard(ctx, guard)
  } else {
    master.connect(out)
  }
  graph = { ctx, master, guard, ceiling, tracks: new Map() }
  return graph
}

function trackNode(g: Graph, key: string): GainNode {
  let n = g.tracks.get(key)
  if (!n) {
    n = g.ctx.createGain()
    n.gain.value = Math.pow(10, (trackDb.get(key) ?? 0) / 20)
    n.connect(g.master)
    g.tracks.set(key, n)
  }
  return n
}

/** Can this element's sound feed a graph without going silent? */
function sameOriginSound(el: HTMLMediaElement): boolean {
  return sameOriginSrc(el.currentSrc || el.src || "")
}

function sameOriginSrc(src: string): boolean {
  if (src.startsWith("blob:") || src.startsWith("data:")) return true
  try {
    return typeof location !== "undefined" && new URL(src, location.href).origin === location.origin
  } catch {
    return false
  }
}

/** Is this element going through the mixer (its `volume` then stays at 1)? */
export function isMixed(el: HTMLMediaElement | null | undefined): boolean {
  return Boolean(el && routes.has(el))
}

/** How long after a step's moment its new level is set, so the ramp into the
 *  step and the step are two events, never one replacing the other. */
const STEP_SEC = 1 / 48_000

/** Can this param take the line, on this device? (The weak-hardware rule.) */
function canScheduleLine(p: AudioParam): boolean {
  return typeof p.exponentialRampToValueAtTime === "function" && !isLowMemoryActive()
}

/** The take's line node, put in after its fade node the first time it is
 *  needed. Review S5: a swap that fails part-way puts the fade node straight
 *  back on its track, so the take plays (flat at its average), never silent,
 *  and isn't tried again. */
function lineNodeOf(r: Route, ctx: AudioContext): GainNode | null {
  if (r.line) return r.line
  if (r.lineFailed) return null
  let n: GainNode | null = null
  try {
    n = ctx.createGain()
    r.clip.disconnect()
    r.clip.connect(n)
    n.connect(r.out)
    r.line = n
    return n
  } catch {
    r.lineFailed = true
    try { n?.disconnect() } catch { /* never wired */ }
    try {
      r.clip.disconnect()
      r.clip.connect(r.out)
    } catch {
      // Nothing more can be done for this element: it keeps what it has.
    }
    return null
  }
}

/** Where a clip is on its own clock at context time `now`: at `pos`, moving
 *  at `rate` unless `paused`. A routed element's `now` is this instant; a
 *  clip played from memory (AQU-2471) may be scheduled for a moment to come. */
export interface ClipClock {
  now: number
  pos: number
  rate: number
  paused: boolean
  muted: boolean
}

/**
 * AQU-2668: the line on `p` (the take's line node) from where the clip is —
 * its level here, then a ramp to each point ahead (none while paused: a
 * hold). False when it could not be scheduled; the caller then plays the take
 * flat at its average.
 *
 * SILENCE (Sam, Nov 19). An exponential ramp can't reach 0, so a point that is
 * silence (db null) is reached by a ramp to SILENCE_FLOOR_DB and set to 0 at
 * the point; leaving silence starts again from the floor at the last silent
 * point and ramps up from there. Straight in dB to the floor, then silent:
 * the curve `lineDbAt` reads and every export renders.
 */
function scheduleLine(p: AudioParam, at: ClipClock, shaped: readonly GainPoint[]): boolean {
  // Sam, Nov 30: a bent segment plays its curve, sampled into short
  // straight-in-dB ramps (every ~10 ms) — what `lineDbAt` reads to within
  // a hair, and what every export renders per sample.
  const line = sampledLine(shaped)
  const { now, pos } = at
  if (!canScheduleLine(p)) {
    // Review S2: let go of what the node holds (low-memory mode switched on
    // mid-play), or the line would stack on the average the fade node takes.
    try {
      p.cancelScheduledValues(now)
      p.setValueAtTime(1, now)
    } catch {
      // A node that can't be set at all: nothing was scheduled on it either.
    }
    return false
  }
  const rate = at.rate || 1
  const amp = (db: number) => Math.pow(10, db / 20)
  try {
    p.cancelScheduledValues(now)
    const here = lineDbAt(line, pos * 1000)
    p.setValueAtTime(here === -Infinity ? 0 : amp(here), now)
    if (at.paused) return true
    const floor = amp(SILENCE_FLOOR_DB)
    let silent = here === -Infinity
    let lastAt = now
    let prevSec: number | null = null
    for (const pt of line) {
      const sec = pt.atMs / 1000
      if (sec <= pos) continue
      const t = now + (sec - pos) / rate
      // Review (Nov 30): two points at one moment — where a joined copy's part
      // ends and the next begins (`partsLine`) — are a STEP. A second ramp to
      // the same time would replace the first, gliding the whole part toward
      // the next one's level; the step is set just after the first ramp lands.
      if (prevSec != null && sec === prevSec) {
        if (pt.db == null) {
          p.setValueAtTime(0, t)
          silent = true
        } else {
          p.setValueAtTime(amp(pt.db), t + STEP_SEC)
          silent = false
        }
        lastAt = t
        continue
      }
      prevSec = sec
      if (pt.db == null) {
        if (!silent) {
          p.exponentialRampToValueAtTime(floor, t)
          p.setValueAtTime(0, t)
          silent = true
        }
      } else {
        if (silent) p.setValueAtTime(floor, lastAt)
        p.exponentialRampToValueAtTime(amp(pt.db), t)
        silent = false
      }
      lastAt = t
    }
    return true
  } catch {
    try {
      p.cancelScheduledValues(now)
      p.setValueAtTime(1, now)
    } catch {
      // A node that can't even be set leaves the fade node to carry the level.
    }
    return false
  }
}

/**
 * AQU-2668: the line the line node plays for a level — a single take's own,
 * or, for a joined copy (AQU-2494), each part's line (or its flat volume)
 * inside that part, back to back on the copy's clock, stepping where a part
 * begins. Null when no part has a line.
 */
export function partsLine(levels: ClipLevels): readonly GainPoint[] | null {
  if (!isParts(levels)) return levels.line ?? null
  if (!levels.some((s) => s.line)) return null
  const out: GainPoint[] = []
  for (const s of levels) {
    const a = s.startSec * 1000
    const b = s.endSec != null ? s.endSec * 1000 : null
    const at = (ms: number): GainPoint => {
      const db = s.line ? lineDbAt(s.line, ms) : s.gainDb || 0
      return { atMs: ms, db: db === -Infinity ? null : db }
    }
    out.push(at(a))
    // Bends sampled here (each part's own), so a part's edge never cuts one.
    if (s.line) for (const pt of sampledLine(s.line)) if (pt.atMs > a && (b == null || pt.atMs < b)) out.push({ atMs: pt.atMs, db: pt.db })
    if (b != null) out.push(at(b))
  }
  return out
}

/**
 * A take gain's schedule from one moment of its clip (`at`). Shared by a
 * routed element and, AQU-2471, a clip played from memory.
 *
 * AQU-2668: a take with a volume LINE needs `lineParam`, its second gain
 * node after this one: the line rides there, and `p` carries the fades alone.
 * Without a line param, or where the line can't be scheduled, the take plays
 * flat at its line's average (the level's gainDb) — never silent, never
 * failing. A joined copy's parts ride one line on the copy's clock
 * (`partsLine`). A line param on a take with no line is held at 1.
 */
export function scheduleClipLevel(p: AudioParam, at: ClipClock, level: ClipLevels | null, lineParam: AudioParam | null = null): void {
  const { now, pos } = at
  p.cancelScheduledValues(now)
  if (at.muted) {
    p.setValueAtTime(0, now)
    return
  }
  let l = level
  const line = l ? partsLine(l) : null
  if (l && line) {
    const lined = lineParam ? scheduleLine(lineParam, at, line) : false
    const strip = (s: ClipLevel): ClipLevel => (lined ? { ...s, gainDb: 0, line: undefined } : { ...s, line: undefined })
    l = isParts(l) ? l.map(strip) : strip(l)
  } else if (lineParam) {
    lineParam.cancelScheduledValues(now)
    lineParam.setValueAtTime(1, now)
  }
  if (!l) {
    p.setValueAtTime(1, now)
    return
  }
  const rate = at.rate || 1
  p.setValueAtTime(levelAt(pos, l), now)
  if (at.paused) return
  // AQU-2494 (review, Nov 9): part by part for a joined copy. A later part
  // starts at its own level — a step where it begins, never a ramp across
  // from the part before it.
  const parts = isParts(l) ? l : [l]
  for (const s of parts) {
    if (s.endSec != null && s.endSec <= pos) continue
    if (parts.length > 1 && s.startSec > pos) p.setValueAtTime(levelAt(s.startSec, s), now + (s.startSec - pos) / rate)
    const keys = [s.startSec, s.startSec + s.fadeInSec, ...(s.endSec != null ? [s.endSec - s.fadeOutSec, s.endSec] : [])]
      .filter((k) => k > pos)
      .sort((a, b) => a - b)
    for (const k of keys) p.linearRampToValueAtTime(levelAt(k, s), now + (k - pos) / rate)
  }
}

/** The schedule for an element's take gain from where it is now. AQU-2668:
 *  its line node is put in the first time its level has a line. */
function schedule(el: HTMLMediaElement, r: Route, ctx: AudioContext): void {
  const n = !el.muted && r.level && partsLine(r.level) ? lineNodeOf(r, ctx) : r.line
  scheduleClipLevel(
    r.clip.gain,
    { now: ctx.currentTime, pos: el.currentTime, rate: el.playbackRate || 1, paused: el.paused, muted: el.muted },
    r.level,
    n?.gain ?? null,
  )
}

/**
 * Send an element through the mixer, on `trackKey`'s gain, with a take's
 * level (null = as recorded). False when it can't be (no AudioContext, or
 * its sound is cross-origin): the caller keeps the element's own `volume`.
 * An element can feed only one source node ever, so this is once per element;
 * calling it again just changes the level.
 *
 * AQU-2471 (browser pass, Nov 9): `unlessAsleep` — also false when the mixer's
 * context is not running ("suspended": Safari outside a tap; "interrupted": an
 * iPad after a phone call). An element wired into a context that is asleep
 * says it is playing and never moves: silence, for as long as the context
 * sleeps. Left alone it plays straight to the output and is heard; the context
 * is asked to wake, and the next element is sent through it once it has.
 * (Review, Nov 9: a context that is only WAKING is waited for first, a moment
 * — `mixerWakeWait` — so this is for one that will not wake.)
 */
export function mixElement(
  el: HTMLMediaElement,
  trackKey: string,
  level: ClipLevels | null,
  opts?: { unlessAsleep?: boolean },
): boolean {
  const routed = routeElement(el, trackKey, level, opts)
  if (routed) forgetUnrouted(el)
  else noteUnrouted(el, trackKey)
  return routed
}

function routeElement(
  el: HTMLMediaElement,
  trackKey: string,
  level: ClipLevels | null,
  opts?: { unlessAsleep?: boolean },
): boolean {
  const existing = routes.get(el)
  if (existing) {
    existing.level = level
    if (graph) schedule(el, existing, graph.ctx)
    return true
  }
  if (!sameOriginSound(el)) return false
  const g = ensureGraph()
  if (!g || typeof g.ctx.createMediaElementSource !== "function") return false
  if (opts?.unlessAsleep && g.ctx.state !== "running") {
    if (typeof g.ctx.resume === "function") void g.ctx.resume().catch(() => { /* needs a tap: it plays direct meanwhile */ })
    // AQU-2471 (review, Nov 9): direct only because the context is asleep — it
    // goes into the mixer at its next pause once the context runs (`mixIfAwake`).
    routeLater.set(el, { trackKey, level })
    return false
  }
  let source: MediaElementAudioSourceNode
  try {
    source = g.ctx.createMediaElementSource(el)
  } catch {
    return false
  }
  const clip = g.ctx.createGain()
  const out = trackNode(g, trackKey)
  source.connect(clip)
  clip.connect(out)
  const r: Route = { source, clip, line: null, out, level }
  routes.set(el, r)
  el.volume = 1
  applyMuted(el) // AQU-2471 (review, Nov 9): through the mixer, its track's mute only
  const resched = () => {
    if (g.ctx.state === "suspended") void g.ctx.resume().catch(() => {})
    schedule(el, r, g.ctx)
  }
  for (const ev of ["play", "playing", "pause", "seeked", "ratechange", "volumechange"]) el.addEventListener(ev, resched)
  resched()
  return true
}

// ── AQU-2471 (review, Nov 9): a context that is waking, or one that will not ──
// On Safari the first Play of every page finds the context asleep, and it wakes
// within about a tenth of a second of being asked (70–160 ms in the evidence
// pass). A player wired in that moment used to be sent straight to the output
// for its whole length — no take volume, stepped fades, no peak guard, and on
// an iPhone or iPad no main volume either — for a context that was about to
// run. So a player that is about to be wired while the context is not running
// waits for it, but never longer than MIXER_WAKE_WAIT_MS from when it was first
// asked; it goes straight to the output only if the context is still not
// running then (an iPad after a phone call, Safari outside a tap). Its sound
// starts that much later; nothing is silent. Once a wake has failed, players
// go straight to the output at once, until the next Play asks again.

/** How long a player waits for a context that is waking (about a quarter of a second). */
export const MIXER_WAKE_WAIT_MS = 250

let waking: { ctx: AudioContext; done: Promise<void> } | null = null
/** A context that was asked to wake and was still not running when the wait ran out. */
let wouldNotWake: AudioContext | null = null

function askToWake(ctx: AudioContext): Promise<void> {
  if (waking?.ctx === ctx) return waking.done
  let timer: ReturnType<typeof setTimeout> | null = null
  let end: () => void = () => {}
  const done = new Promise<void>((resolve) => { end = resolve })
  const w = { ctx, done }
  waking = w
  const over = (): void => {
    if (timer != null) clearTimeout(timer)
    timer = null
    ctx.removeEventListener?.("statechange", check)
    if (waking === w) {
      waking = null
      wouldNotWake = ctx.state === "running" ? null : ctx
    }
    // Always: a player waiting on it must never be left waiting.
    end()
  }
  const check = (): void => {
    if (ctx.state === "running") over()
  }
  timer = setTimeout(over, MIXER_WAKE_WAIT_MS)
  ctx.addEventListener?.("statechange", check)
  try {
    if (typeof ctx.resume === "function") void ctx.resume().then(check, () => { /* needs a tap: the wait runs out */ })
  } catch {
    // An engine whose resume throws: the wait runs out, and it plays direct.
  }
  return done
}

/**
 * Play was pressed. A context that is not running is asked to wake NOW —
 * inside the tap, which is when Safari lets it — and the players made in the
 * next moment wait for it (`mixerWakeWait`). One that would not wake last time
 * is asked again. Never opens a context that is not open yet.
 */
export function wakeMixer(): void {
  const ctx = peekOutputContext()
  if (!ctx) return
  if (wouldNotWake === ctx) wouldNotWake = null
  if (ctx.state !== "running") void askToWake(ctx)
}

/**
 * Before a player for `src` is wired: null when it can be wired now (the
 * context is running, the mixer cannot take this sound anyway, or the context
 * will not wake), otherwise a promise that settles as soon as the context is
 * running, or when the wait is over. Either way the player is then wired as
 * the context is: through the mixer, or straight to the output.
 */
export function mixerWakeWait(src: string): Promise<void> | null {
  if (!sameOriginSrc(src)) return null
  const g = ensureGraph()
  if (!g || typeof g.ctx.createMediaElementSource !== "function") return null
  const { ctx } = g
  if (ctx.state === "running") {
    if (wouldNotWake === ctx) wouldNotWake = null
    return null
  }
  if (waking?.ctx === ctx) return waking.done
  if (wouldNotWake === ctx) return null
  return askToWake(ctx)
}

// ── AQU-2471 (browser pass, Nov 9): an element that is NOT through the mixer ──
// A player that plays straight to the output (the mixer's context is asleep,
// or its sound is a stream the mixer cannot take) has only its own `volume`
// to stand in for the mixer. That carries the main volume and the take's own
// level as far as `volume` goes: it turns a take down and shapes its fades in
// small steps, it cannot raise one above as recorded (it stops at 1), and
// iPhone and iPad ignore it. Never used for an element in the mixer.

interface Unmixed {
  level: ClipLevels
  main: number
  /** Steps the volume along a fade, while it is inside one. */
  timer: ReturnType<typeof setInterval> | null
  /** Wakes it just before the next fade. */
  wake: ReturnType<typeof setTimeout> | null
}
const unmixed = new WeakMap<HTMLMediaElement, Unmixed>()
/**
 * How often an unmixed element's volume is stepped while it is inside a fade:
 * every 10 ms inside a fade, and not at all outside one. A 100 ms fade moves
 * in tenths and a 20 ms one in halves, the finest a player's own volume can
 * follow without a click (through the mixer a fade is exact to the sample).
 */
const UNMIXED_FADE_STEP_MS = 10
const UNMIXED_FADE_STEP_SEC = UNMIXED_FADE_STEP_MS / 1000

const partsOf = (l: ClipLevels): readonly ClipLevel[] => (isParts(l) ? l : [l])

function unmixedVolumeNow(el: HTMLMediaElement, u: Unmixed): number {
  // Never above 1: a player can turn its take down, not raise it.
  return Math.max(0, Math.min(1, u.main * Math.min(1, levelAt(el.currentTime, u.level)) * unroutedTrackLevel(el)))
}

// ── AQU-2798 (bot walk, Dec 1): a track's volume on a player outside the mixer ──
// A track's fader turns its gain node in the mixer, and a player outside the
// mixer (a stream: an imported film's Source audio from the sync server, a
// take not on this device) never passes through one, so the fader did
// nothing to it: the film row's slider at −∞ left the film's sound at full.
// Such a player remembers the track it would have gone to, and its own
// `volume` carries that track's level too, as far as a volume goes: down,
// never above as recorded. At −∞ it is also muted, because iPhone and iPad
// ignore a player's volume; the mixer un-mutes only a player it muted.

/** The track each player outside the mixer would have gone to. */
const unroutedTrack = new WeakMap<HTMLMediaElement, string>()
/** The players outside the mixer, to turn when their track's fader moves. */
const unroutedLive = new Set<WeakRef<HTMLMediaElement>>()
const unroutedRef = new WeakMap<HTMLMediaElement, WeakRef<HTMLMediaElement>>()
/** Players the mixer muted because their track is at −∞. */
const mutedForTrack = new WeakSet<HTMLMediaElement>()

function noteUnrouted(el: HTMLMediaElement, trackKey: string): void {
  unroutedTrack.set(el, trackKey)
  if (typeof WeakRef === "function" && !unroutedRef.has(el)) {
    const ref = new WeakRef(el)
    unroutedRef.set(el, ref)
    unroutedLive.add(ref)
  }
  applyTrackSilence(el)
}

function forgetUnrouted(el: HTMLMediaElement): void {
  unroutedTrack.delete(el)
  const ref = unroutedRef.get(el)
  if (ref) unroutedLive.delete(ref)
  unroutedRef.delete(el)
  if (mutedForTrack.has(el)) {
    mutedForTrack.delete(el)
    applyMuted(el)
  }
}

function trackSilent(trackKey: string): boolean {
  return (trackDb.get(trackKey) ?? 0) === -Infinity
}

/** The track's level for a player outside the mixer, 0–1 (a player can't go above 1). */
function unroutedTrackLevel(el: HTMLMediaElement): number {
  const key = unroutedTrack.get(el)
  if (key == null) return 1
  const db = trackDb.get(key) ?? 0
  if (db === -Infinity) return 0
  const v = Math.pow(10, db / 20)
  return Number.isFinite(v) ? Math.min(1, v) : 1
}

/** Mute a player outside the mixer while its track is at −∞; un-mute only one this muted. */
function applyTrackSilence(el: HTMLMediaElement): void {
  if (routes.has(el)) return
  const key = unroutedTrack.get(el)
  const silent = key != null && trackSilent(key)
  if (silent) {
    if (!el.muted) mutedForTrack.add(el)
    el.muted = true
  } else if (mutedForTrack.has(el)) {
    mutedForTrack.delete(el)
    el.muted = false
    applyMuted(el)
  }
}

/** A player outside the mixer at the level it should be at now. */
function reapplyUnrouted(el: HTMLMediaElement): void {
  if (routes.has(el)) return
  const u = unmixed.get(el)
  el.volume = u ? unmixedVolumeNow(el, u) : Math.max(0, Math.min(1, (directMain.get(el) ?? masterVolume) * unroutedTrackLevel(el)))
  applyMuted(el)
  applyTrackSilence(el)
}

/** Inside a fade at clip second `pos` — or one step short of one, so the
 *  first step lands on the fade's start. A later piece of a joined copy
 *  starts at its own level: the moment it begins is stepped over like a fade. */
function inFade(pos: number, levels: ClipLevels): boolean {
  const parts = partsOf(levels)
  return parts.some((l) =>
    (l.fadeInSec > 0 && pos >= l.startSec - UNMIXED_FADE_STEP_SEC && pos < l.startSec + l.fadeInSec) ||
    (l.fadeOutSec > 0 && l.endSec != null && pos >= l.endSec - l.fadeOutSec - UNMIXED_FADE_STEP_SEC && pos < l.endSec) ||
    (parts.length > 1 && pos >= l.startSec - UNMIXED_FADE_STEP_SEC && pos < l.startSec + UNMIXED_FADE_STEP_SEC))
}

/** Where the next fade (or the next piece) begins after clip second `pos`; null when none is ahead. */
function nextFadeSec(pos: number, levels: ClipLevels): number | null {
  const parts = partsOf(levels)
  let next: number | null = null
  for (const l of parts) {
    const ahead = [
      l.fadeInSec > 0 || parts.length > 1 ? l.startSec : null,
      l.fadeOutSec > 0 && l.endSec != null ? l.endSec - l.fadeOutSec : null,
    ]
    for (const k of ahead) if (k != null && k > pos && (next == null || k < next)) next = k
  }
  return next
}

function stopStepping(u: Unmixed): void {
  if (u.timer != null) clearInterval(u.timer)
  if (u.wake != null) clearTimeout(u.wake)
  u.timer = null
  u.wake = null
}

/**
 * Give an element that plays straight to the output the main volume and its
 * take's level (null = as recorded), kept up as it plays. A take with fades is
 * stepped along them while it plays; the stepping stops by itself when the
 * element pauses, ends or is let go.
 *
 * AQU-2471 (review, Nov 9): the level for where it is is set NOW, before it
 * starts, so its first sample is at the fade's own starting level; it is then
 * stepped every UNMIXED_FADE_STEP_MS inside a fade and left alone between them.
 */
export function playUnmixed(el: HTMLMediaElement, level: ClipLevels | null, mainVolume: number): void {
  if (routes.has(el)) return
  const main = Math.max(0, Math.min(1, mainVolume))
  directMain.set(el, main)
  applyMuted(el)
  if (!level) {
    const had = unmixed.get(el)
    if (had) stopStepping(had)
    unmixed.delete(el)
    el.volume = Math.max(0, Math.min(1, main * unroutedTrackLevel(el)))
    applyTrackSilence(el)
    return
  }
  const had = unmixed.get(el)
  if (had) {
    had.level = level
    had.main = main
    el.volume = unmixedVolumeNow(el, had)
    return
  }
  const u: Unmixed = { level, main, timer: null, wake: null }
  unmixed.set(el, u)
  const apply = (): void => {
    // (Review, Nov 9): moved into the mixer since (`mixIfAwake`): its take
    // gain carries the level now, and the player stays at 1.
    if (unmixed.get(el) !== u) {
      stopStepping(u)
      return
    }
    el.volume = unmixedVolumeNow(el, u)
    if (u.wake != null) clearTimeout(u.wake)
    u.wake = null
    if (el.paused || el.ended) {
      stopStepping(u)
      return
    }
    const pos = el.currentTime
    if (inFade(pos, u.level)) {
      u.timer ??= setInterval(() => {
        if (el.paused || el.ended || unmixed.get(el) !== u) {
          stopStepping(u)
          return
        }
        el.volume = unmixedVolumeNow(el, u)
        // Out of the fade: stop stepping, and wake for the next one.
        if (!inFade(el.currentTime, u.level)) {
          stopStepping(u)
          apply()
        }
      }, UNMIXED_FADE_STEP_MS)
      return
    }
    stopStepping(u)
    const next = nextFadeSec(pos, u.level)
    if (next == null) return
    const inMs = ((next - pos) / (el.playbackRate || 1)) * 1000 - UNMIXED_FADE_STEP_MS
    u.wake = setTimeout(apply, Math.max(1, inMs))
  }
  if (typeof el.addEventListener === "function") {
    for (const ev of ["play", "playing", "seeked", "timeupdate", "ratechange"]) el.addEventListener(ev, apply)
  }
  apply()
}

/**
 * AQU-2471 (review, Nov 9): a player that went straight to the output only
 * because the context was asleep when it was wired — a master can be a whole
 * recording, so it must not stay outside the mixer for good — is moved into
 * the mixer HERE: at a pause (the person's, or the one the transport makes
 * between lines), once the context is running. Paused, the move can neither
 * click nor jump in level; while it plays it is never moved. Its take's level
 * goes onto its take gain and the player goes back to 1. True when it moved.
 */
export function mixIfAwake(el: HTMLMediaElement): boolean {
  const later = routeLater.get(el)
  if (!later || !el.paused) return false
  if (!graph || graph.ctx.state !== "running") return false
  routeLater.delete(el)
  const u = unmixed.get(el)
  if (u) stopStepping(u)
  unmixed.delete(el)
  const moved = mixElement(el, later.trackKey, later.level)
  applyMuted(el)
  // (Review, Nov 27): the context runs: a later sleep is given its moment to
  // wake again, never taken as one that would not (`mixerWakeWait`).
  if (wouldNotWake === graph.ctx) wouldNotWake = null
  return moved
}

/**
 * A queue player takes a main volume of `mainVolume`: 1 through the mixer (the
 * mixer's main volume is its volume), and otherwise the main volume, with its
 * take's level when it carries one (`playUnmixed`) — and (review, Nov 9) muted
 * while that is 0 (`setPlayerMuted`).
 */
export function setPlayerVolume(el: HTMLMediaElement, mainVolume: number): void {
  if (routes.has(el)) {
    el.volume = 1
    applyMuted(el)
    return
  }
  const main = Math.max(0, Math.min(1, mainVolume))
  directMain.set(el, main)
  const u = unmixed.get(el)
  if (u) u.main = main
  el.volume = u ? unmixedVolumeNow(el, u) : Math.max(0, Math.min(1, main * unroutedTrackLevel(el)))
  applyMuted(el)
  applyTrackSilence(el)
}

// ── AQU-2471 (review, Nov 9): mute, for a player straight to the output ─────
// The playback bar's speaker button is the main volume at 0. Through the mixer
// that is the mixer's own volume and silences every device. A player straight
// to the output had only its `volume`, and iPhone and iPad ignore a player's
// volume: there it played on at full level. They do honour `muted`. So such a
// player is MUTED whenever the level it should be at is zero — the main volume
// at 0, or its track muted — on every platform, and un-muted when it is not.
// A turned-down level that is not zero (the main volume at a half, a take
// turned down) cannot be honoured by a direct player on iOS: there it plays at
// full level until it goes through the mixer.

/** Each registered player's own track mute (mute, solo), as its owner last set
 *  it (AQU-2494: players outside the queue register too). */
const trackMuted = new WeakMap<HTMLMediaElement, boolean>()
/** The main volume a player straight to the output was last given. */
const directMain = new WeakMap<HTMLMediaElement, number>()

function applyMuted(el: HTMLMediaElement): void {
  const track = trackMuted.get(el)
  // Not a registered player: its mute is its owner's.
  if (track == null) return
  el.muted = track || (!routes.has(el) && ((directMain.get(el) ?? masterVolume) <= 0 || mutedForTrack.has(el)))
}

/** Mute or un-mute a queue player for its track (mute, solo). A player
 *  straight to the output stays muted while the main volume is 0 as well. */
export function setPlayerMuted(el: HTMLMediaElement, muted: boolean): void {
  trackMuted.set(el, muted)
  applyMuted(el)
}

/** The main volume, 0–1: the transport's volume control. */
export function setMixerVolume(v: number): void {
  masterVolume = Math.max(0, Math.min(1, v))
  if (graph) graph.master.gain.setValueAtTime(masterVolume, graph.ctx.currentTime)
  for (const l of [...volumeListeners]) l(masterVolume)
}

/** AQU-2494 (review, Nov 9): the main volume as the playback bar last set it,
 *  for a player outside the queue that goes straight to the output. */
export function mixerVolume(): number {
  return masterVolume
}

const volumeListeners = new Set<(v: number) => void>()

/** AQU-2494 (review, Nov 9): the main volume changed — a player outside the
 *  queue that goes straight to the output follows it (the queue sets its own
 *  players in setQueueVolume). Returns the unsubscribe. */
export function onMixerVolume(listener: (v: number) => void): () => void {
  volumeListeners.add(listener)
  return () => { volumeListeners.delete(listener) }
}

/** A track's own volume in dB (the audio-levels plan's track fader). */
export function setTrackGainDb(trackKey: string, db: number): void {
  trackDb.set(trackKey, db)
  const n = graph?.tracks.get(trackKey)
  if (n && graph) n.gain.setValueAtTime(Math.pow(10, db / 20), graph.ctx.currentTime)
  for (const ref of [...unroutedLive]) {
    const el = ref.deref()
    if (!el) { unroutedLive.delete(ref); continue }
    if (unroutedTrack.get(el) === trackKey) reapplyUnrouted(el)
  }
}

/** A track's volume as the mixer holds it, dB (0 when never set). */
export function trackGainDbOf(trackKey: string): number {
  return trackDb.get(trackKey) ?? 0
}

/** Where a one-off player (the chip's play button) connects: the main volume
 *  and the peak guard, so it is as loud as the timeline would be. */
export function mixerInput(trackKey?: string): AudioNode | null {
  const g = ensureGraph()
  if (!g) return null
  return trackKey ? trackNode(g, trackKey) : g.master
}

export function __resetMixerForTests(): void {
  graph = null
  masterVolume = 1
  trackDb.clear()
  unroutedLive.clear()
  waking = null
  wouldNotWake = null
}
