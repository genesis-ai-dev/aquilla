// The app's one playback mixer (AQU-2327, slice 8; the audio-levels plan's
// phase 1b reuses it to even out takes). Built on the ONE long-lived output
// context (output-context.ts says why there is only one):
//
//     element ─▶ take gain (its volume, its fades) ─▶ [its volume line] ─▶ track gain ─▶ main volume ─▶ peak guard ─▶ out
//
// AQU-2668: a take whose volume is a LINE (volume-line.ts) gets a second gain
// node after its fades, made the first time it needs one, which carries the
// line (correction included) as automation on this one shared context:
// exponentialRampToValueAtTime between points, which is exactly a straight
// line in dB — the same curve every export renders. The fade node then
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

import { getOutputContext } from "./output-context"
import { evenOutCorrection, lineOf, takeGainDb, type TakeGainFields } from "./take-gain"
import { lineDbAt, plusDb, SILENCE_FLOOR_DB, type GainPoint } from "./volume-line"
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
    level.line = own.map((p) => plusDb(p, c))
  }
  return level
}

/** The level at a moment of the clip: volume (AQU-2668: its line), then the
 *  fades inside the kept part. */
export function levelAt(t: number, l: ClipLevel): number {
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
  level: ClipLevel | null
}

let graph: Graph | null = null
let masterVolume = 1
const trackDb = new Map<string, number>()
const routes = new WeakMap<HTMLMediaElement, Route>()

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
    guard.threshold.value = -1
    guard.knee.value = 0
    guard.ratio.value = 20
    guard.attack.value = 0.003
    guard.release.value = 0.1
  }
  const master = ctx.createGain()
  master.gain.value = masterVolume
  if (guard) {
    master.connect(guard)
    guard.connect(ctx.destination)
  } else {
    master.connect(ctx.destination)
  }
  graph = { ctx, master, guard, tracks: new Map() }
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
  const src = el.currentSrc || el.src || ""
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

/**
 * AQU-2668: the line from where the element is now — its level here, then a
 * ramp to each point ahead (none while paused: a hold). False when it could
 * not be scheduled; the caller then plays the take flat at its average.
 *
 * SILENCE (Sam, Nov 19). An exponential ramp can't reach 0, so a point that is
 * silence (db null) is reached by a ramp to SILENCE_FLOOR_DB and set to 0 at
 * the point; leaving silence starts again from the floor at the last silent
 * point and ramps up from there. Straight in dB to the floor, then silent:
 * the curve `lineDbAt` reads and every export renders.
 */
function scheduleLine(el: HTMLMediaElement, r: Route, ctx: AudioContext, line: readonly GainPoint[]): boolean {
  const n = lineNodeOf(r, ctx)
  if (!n) return false
  if (!canScheduleLine(n.gain)) {
    // Review S2: let go of what the node holds (low-memory mode switched on
    // mid-play), or the line would stack on the average the fade node takes.
    try {
      n.gain.cancelScheduledValues(ctx.currentTime)
      n.gain.setValueAtTime(1, ctx.currentTime)
    } catch {
      // A node that can't be set at all: nothing was scheduled on it either.
    }
    return false
  }
  const p = n.gain
  const now = ctx.currentTime
  const pos = el.currentTime
  const rate = el.playbackRate || 1
  const amp = (db: number) => Math.pow(10, db / 20)
  try {
    p.cancelScheduledValues(now)
    const here = lineDbAt(line, pos * 1000)
    p.setValueAtTime(here === -Infinity ? 0 : amp(here), now)
    if (el.paused) return true
    const floor = amp(SILENCE_FLOOR_DB)
    let silent = here === -Infinity
    let lastAt = now
    for (const pt of line) {
      const sec = pt.atMs / 1000
      if (sec <= pos) continue
      const at = now + (sec - pos) / rate
      if (pt.db == null) {
        if (!silent) {
          p.exponentialRampToValueAtTime(floor, at)
          p.setValueAtTime(0, at)
          silent = true
        }
      } else {
        if (silent) p.setValueAtTime(floor, lastAt)
        p.exponentialRampToValueAtTime(amp(pt.db), at)
        silent = false
      }
      lastAt = at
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

/** The schedule for an element's take gain from where it is now. */
function schedule(el: HTMLMediaElement, r: Route, ctx: AudioContext): void {
  const p = r.clip.gain
  const now = ctx.currentTime
  p.cancelScheduledValues(now)
  if (el.muted) {
    p.setValueAtTime(0, now)
    return
  }
  let l = r.level
  // AQU-2668: a line rides its own node, and the fade node carries the fades
  // alone; where the line can't be scheduled, the take plays flat at its
  // average (the level's gainDb) — never silent, never failing.
  if (l?.line) {
    const lined = scheduleLine(el, r, ctx, l.line)
    l = lined ? { ...l, gainDb: 0, line: undefined } : { ...l, line: undefined }
  } else if (r.line) {
    r.line.gain.cancelScheduledValues(now)
    r.line.gain.setValueAtTime(1, now)
  }
  if (!l) {
    p.setValueAtTime(1, now)
    return
  }
  const pos = el.currentTime
  const rate = el.playbackRate || 1
  p.setValueAtTime(levelAt(pos, l), now)
  if (el.paused) return
  const keys = [l.startSec, l.startSec + l.fadeInSec, ...(l.endSec != null ? [l.endSec - l.fadeOutSec, l.endSec] : [])]
    .filter((k) => k > pos)
    .sort((a, b) => a - b)
  for (const k of keys) p.linearRampToValueAtTime(levelAt(k, l), now + (k - pos) / rate)
}

/**
 * Send an element through the mixer, on `trackKey`'s gain, with a take's
 * level (null = as recorded). False when it can't be (no AudioContext, or
 * its sound is cross-origin): the caller keeps the element's own `volume`.
 * An element can feed only one source node ever, so this is once per element;
 * calling it again just changes the level.
 */
export function mixElement(el: HTMLMediaElement, trackKey: string, level: ClipLevel | null): boolean {
  const existing = routes.get(el)
  if (existing) {
    existing.level = level
    if (graph) schedule(el, existing, graph.ctx)
    return true
  }
  if (!sameOriginSound(el)) return false
  const g = ensureGraph()
  if (!g || typeof g.ctx.createMediaElementSource !== "function") return false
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
  const resched = () => {
    if (g.ctx.state === "suspended") void g.ctx.resume().catch(() => {})
    schedule(el, r, g.ctx)
  }
  for (const ev of ["play", "playing", "pause", "seeked", "ratechange", "volumechange"]) el.addEventListener(ev, resched)
  resched()
  return true
}

/** The main volume, 0–1: the transport's volume control. */
export function setMixerVolume(v: number): void {
  masterVolume = Math.max(0, Math.min(1, v))
  if (graph) graph.master.gain.setValueAtTime(masterVolume, graph.ctx.currentTime)
}

/** A track's own volume in dB (the audio-levels plan's track fader). */
export function setTrackGainDb(trackKey: string, db: number): void {
  trackDb.set(trackKey, db)
  const n = graph?.tracks.get(trackKey)
  if (n && graph) n.gain.setValueAtTime(Math.pow(10, db / 20), graph.ctx.currentTime)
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
}
