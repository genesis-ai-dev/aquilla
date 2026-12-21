// AQU-2488 (review, Nov 9): PLAY, RUN FOR REAL, for the proof. Test support
// only — nothing in the app imports this.
//
// list.proof.test.ts holds the list every export is written from against what
// Play plays. Stepping the planner (`planTargetOverlay`) is a proof only for
// the film and the built-in clock. A file whose imported recording is its
// master plays through the queue (`playAt`, `adoptCell`, `fireDueQueueDubs`),
// and a file following its recordings plays through the programme transport
// (`progPlaySlot`, `progLayersSync`, the holds, `progNextPlayable`, skipping
// lines with nothing to play). Neither can be re-derived from the layout
// without copying the very decisions the proof is meant to check.
//
// So this runs the REAL transport (lib/audio/play-queue) against players that
// behave like a browser's: each one's position runs on the (fake) clock while
// it plays, it reports `timeupdate` every 250 ms as Chrome does, it ends at its
// own end, and a seek, a pause or a new `src` stop it where it is. Everything
// a player sounds is written down — which recording, from which point in it,
// at which moment, to where — and that is what the list must say.
//
// What the test file must do (vi.mock is hoisted there, so it cannot live
// here): mock `@/lib/audio/upload` (`getCellAudioStreamUrl` → `simStreamUrl`,
// `fetchCellAudio` → `simBytes`), `@/lib/audio/bytes-cache` (nothing cached),
// `@/lib/audio/mixer` (`mixElement` → `simMixElement`) and `@/lib/audio/tail-cut`
// (`joinedClip` → `simJoinedClip`), stub `Audio` with `SimAudio`, and use fake
// timers. `simInstall` does the rest.

import type { CellData } from "@/hooks/useCells"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import type { ClipLevel } from "@/lib/audio/mixer"
import type { JoinSpan } from "@/lib/audio/tail-cut"

/** Chrome reports a playing element's position about four times a second. */
const TIMEUPDATE_MS = 250
/** What a player says, to whoever listens, when its clip has loaded. */
const LOAD_EVENTS = ["loadedmetadata", "canplay"] as const

interface Span {
  el: SimAudio
  /** The player's source while it sounded. */
  src: string
  wallFromSec: number
  clipFromSec: number
  wallToSec: number
  clipToSec: number
}

const nowSec = () => (performance.now() - sim.originMs) / 1000

/** A browser's <audio>, as far as the transport can tell. */
export class SimAudio {
  private _src = ""
  private _t = 0
  private base = { clipSec: 0, wallSec: 0 }
  private endTimer: ReturnType<typeof setTimeout> | null = null
  private tickTimer: ReturnType<typeof setInterval> | null = null
  private open: Span | null = null
  private listeners = new Map<string, Set<() => void>>()
  duration = Number.NaN
  paused = true
  ended = false
  muted = false
  volume = 1
  playbackRate = 1
  readyState = 0
  error = null
  preload = ""
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  ontimeupdate: (() => void) | null = null
  onloadedmetadata: (() => void) | null = null
  ondurationchange: (() => void) | null = null
  oncanplay: (() => void) | null = null
  onplay: (() => void) | null = null
  onplaying: (() => void) | null = null
  onpause: (() => void) | null = null

  constructor(src?: string) {
    sim.players.push(this)
    if (src) this.src = src
  }

  get src(): string {
    return this._src
  }

  set src(v: string) {
    // A new source (or none) stops whatever this player was sounding.
    this.stopSounding()
    this.paused = true
    this.ended = false
    this._t = 0
    this._src = v
    this.duration = v ? sim.durationOf(v) : Number.NaN
    // As a browser: a player just given its source has nothing yet; what it
    // needs lands a moment later, and its events with it. (AQU-2501, met at
    // the merge with AQU-2488: the queue tells a NEW player, which it seeks to
    // its take's start once its metadata lands, from one made ready ahead,
    // already there, by exactly this. Ready at once, a new player for a layer
    // trimmed 0.1 s at its head was taken for the second and played from 0.)
    this.readyState = 0
    if (v) queueMicrotask(() => {
      if (this._src !== v) return
      this.readyState = 4
      this.onloadedmetadata?.()
      this.ondurationchange?.()
      this.oncanplay?.()
      for (const type of LOAD_EVENTS) for (const fn of [...(this.listeners.get(type) ?? [])]) fn()
    })
  }

  get currentTime(): number {
    if (this.paused) return this._t
    return Math.min(this.duration, this.base.clipSec + (nowSec() - this.base.wallSec) * this.playbackRate)
  }

  set currentTime(v: number) {
    const t = Math.max(0, Math.min(Number.isFinite(this.duration) ? this.duration : v, v))
    if (this.paused) {
      this._t = t
    } else {
      // A seek while playing: what it sounded ends here, and it sounds on
      // from the new place.
      this.closeSpan()
      this._t = t
      this.startSounding()
    }
    for (const fn of [...(this.listeners.get("seeked") ?? [])]) queueMicrotask(fn)
  }

  play(): Promise<void> {
    if (!this._src) return Promise.reject(new DOMException("no source", "NotSupportedError"))
    if (!this.paused) return Promise.resolve()
    this.paused = false
    this.ended = false
    this.startSounding()
    this.onplay?.()
    this.onplaying?.()
    return Promise.resolve()
  }

  pause(): void {
    if (this.paused) return
    this._t = this.currentTime
    this.stopSounding()
    this.paused = true
    this.onpause?.()
  }

  addEventListener(type: string, fn: () => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(fn)
    // Every clip here is ready a moment after it is asked for: one that
    // already is says so again to whoever asks; one still loading says so to
    // everybody when it lands (the `src` setter).
    if (this._src && this.readyState >= 1 && (type === "canplay" || type === "loadedmetadata")) queueMicrotask(fn)
  }

  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn)
  }

  private startSounding(): void {
    this.base = { clipSec: this._t, wallSec: nowSec() }
    this.open = { el: this, src: this._src, wallFromSec: this.base.wallSec, clipFromSec: this._t, wallToSec: Number.NaN, clipToSec: Number.NaN }
    if (this.endTimer != null) clearTimeout(this.endTimer)
    const leftSec = Number.isFinite(this.duration) ? Math.max(0, (this.duration - this._t) / this.playbackRate) : Infinity
    if (Number.isFinite(leftSec)) this.endTimer = setTimeout(() => this.reachEnd(), leftSec * 1000)
    this.tickTimer ??= setInterval(() => { if (!this.paused) this.ontimeupdate?.() }, TIMEUPDATE_MS)
  }

  private closeSpan(): void {
    const span = this.open
    if (!span) return
    this.open = null
    span.wallToSec = nowSec()
    span.clipToSec = this.currentTime
    if (span.wallToSec - span.wallFromSec > 1e-6) sim.spans.push(span)
  }

  private stopSounding(): void {
    if (!this.paused) {
      this._t = this.currentTime
      this.closeSpan()
    }
    if (this.endTimer != null) clearTimeout(this.endTimer)
    if (this.tickTimer != null) clearInterval(this.tickTimer)
    this.endTimer = null
    this.tickTimer = null
  }

  /** Its own end: as a browser does — paused, at the end, then the events. */
  private reachEnd(): void {
    this.endTimer = null
    if (this.paused) return
    this._t = this.duration
    this.closeSpan()
    this.stopSounding()
    this.paused = true
    this.ended = true
    this.ontimeupdate?.()
    this.onpause?.()
    this.onended?.()
  }
}

// ── The recordings: who each player is ────────────────────────────────────

/** Where a player's recording came from: the take's own recording and line. */
interface Who {
  /** The take's url as the line stores it. */
  url: string
  cellId: string
}

const sim = {
  originMs: 0,
  players: [] as SimAudio[],
  spans: [] as Span[],
  /** Which line and recording each per-line url names. */
  who: new Map<string, Who>(),
  /** The recording each take url names is this long, in seconds. */
  lengthOf: new Map<string, number>(),
  /** A joined copy of a cut take's pieces, by its object url. */
  joined: new Map<string, { who: Who; spans: readonly (JoinSpan & { audioId?: string })[] }>(),
  joinedBlobs: new WeakMap<Blob, { who: Who; spans: readonly (JoinSpan & { audioId?: string })[] }>(),
  /** The volume and fades each player was handed, and its track. */
  mix: new Map<SimAudio, { track: string; level: ClipLevel | null }>(),
  sourceSec: 600,
  durationOf(src: string): number {
    const joined = sim.joined.get(src)
    if (joined) return joinedPlaces(joined.spans).total
    const name = src.replace(/^http:\/\/audio\.test\//, "")
    const who = sim.who.get(name)
    if (who) return sim.lengthOf.get(`${who.cellId}\u0000${who.url}`) ?? 600
    return sim.sourceSec
  },
}

/** A take url made this line's own, so the player that sounds it names its line. */
function perLineUrl(url: string, cellId: string): string {
  const scheme = "frontier-audio://"
  const object = url.startsWith(scheme) ? url.slice(scheme.length) : url
  return `${scheme}${object}~${cellId}.wav`
}

/**
 * The lines as Play is handed them: every take's recording given a url of its
 * line's own (and a WAV's extension, which the transport plays without a
 * conversion), so the player sounding it can say whose it is. Play never
 * compares take urls across lines on these paths (that is finding 1: it does
 * not), so this changes nothing it does. The source recording keeps its url:
 * the queue plays every section from the one player because they share it.
 */
export function simCells(cells: readonly CellData[], lengths: Record<string, number> = {}): CellData[] {
  return cells.map((cell) => {
    const attachments: Record<string, CodexCellAttachment> = {}
    for (const [id, att] of Object.entries(cell.attachments ?? {})) {
      if (att.role === "source" || !att.url) {
        attachments[id] = att
        continue
      }
      const url = perLineUrl(att.url, cell.id)
      const name = url.slice("frontier-audio://".length)
      sim.who.set(name, { url: att.url, cellId: cell.id })
      const sec = lengths[att.url] ?? (att.durationMs != null ? att.durationMs / 1000 : undefined)
      if (sec != null) sim.lengthOf.set(`${cell.id}\u0000${att.url}`, sec)
      attachments[id] = { ...att, url }
    }
    return { ...cell, attachments }
  })
}

/** `getCellAudioStreamUrl`: every clip streams from a url that names it. */
export async function simStreamUrl(args: { audioId: string; ext: string }): Promise<string> {
  return `http://audio.test/${args.audioId}.${args.ext}`
}

/** `fetchCellAudio`: bytes that say which clip they are (only the joined
 *  copy of a cut take reads them; nothing here decodes audio). */
export async function simBytes(args: { audioId: string; ext: string }): Promise<Uint8Array> {
  return new TextEncoder().encode(`${args.audioId}.${args.ext}`)
}

/** `mixElement`: the take's volume and fades, as the transport hands them. */
export function simMixElement(el: HTMLMediaElement, track: string, level: ClipLevel | null): boolean {
  sim.mix.set(el as unknown as SimAudio, { track, level })
  return false
}

/** `joinedClip`: a cut take's pieces joined into one copy — remembered, so
 *  the player of it can be read back piece by piece. */
export async function simJoinedClip(bytes: Uint8Array, _ext: string, spans: readonly JoinSpan[]): Promise<Blob | null> {
  const name = new TextDecoder().decode(bytes)
  const who = sim.who.get(name)
  const blob = new Blob([bytes as BlobPart], { type: "audio/wav" })
  if (who) sim.joinedBlobs.set(blob, { who, spans })
  return blob
}

/** Where each piece sits in a joined copy — tail-cut's `spanPlaces`, in
 *  seconds (a gap is silence; an overlap is mixed). */
function joinedPlaces(spans: readonly JoinSpan[]): { at: number[]; total: number } {
  const at: number[] = []
  let prevEnd = 0
  let total = 0
  for (const s of spans) {
    const gap = s.gapBeforeSec != null && s.gapBeforeSec > 0 ? s.gapBeforeSec : 0
    const overlap = s.overlapBeforeSec != null && s.overlapBeforeSec > 0 ? s.overlapBeforeSec : 0
    const start = Math.max(0, prevEnd + gap - overlap)
    at.push(start)
    prevEnd = start + (s.end - s.start)
    total = Math.max(total, prevEnd)
  }
  return { at, total }
}

let blobSeq = 0
let realObjectUrls: { create: typeof URL.createObjectURL; revoke: typeof URL.revokeObjectURL } | null = null

/** Start a run: forget the last one, and name the joined copies' urls. */
export function simInstall(opts: { sourceSec?: number } = {}): void {
  realObjectUrls ??= { create: URL.createObjectURL, revoke: URL.revokeObjectURL }
  sim.originMs = performance.now()
  sim.players = []
  sim.spans = []
  sim.who.clear()
  sim.lengthOf.clear()
  sim.joined.clear()
  sim.mix.clear()
  sim.sourceSec = opts.sourceSec ?? 600
  URL.createObjectURL = ((blob: Blob) => {
    const url = `blob:sim/${++blobSeq}`
    const joined = sim.joinedBlobs.get(blob)
    if (joined) sim.joined.set(url, joined)
    return url
  }) as typeof URL.createObjectURL
  URL.revokeObjectURL = () => {}
}

/** Put the browser's object urls back. */
export function simUninstall(): void {
  if (!realObjectUrls) return
  URL.createObjectURL = realObjectUrls.create
  URL.revokeObjectURL = realObjectUrls.revoke
  realObjectUrls = null
}

/** The clock starts now: 0:00 of the run. */
export function simStartClock(): void {
  sim.originMs = performance.now()
}

export function simNowSec(): number {
  return nowSec()
}

// ── What Play sounded ───────────────────────────────────────────────────────

/** One recording sounding, from one point in it, for a while. */
export interface Sound {
  /** The take's url as its line stores it; the source recording's own url
   *  for the original. */
  url: string
  /** The line whose take it is; null for the original. */
  cellId: string | null
  /** The track it was played on (`recording` for the main one, `source` for
   *  the original). */
  track: string
  fromSec: number
  toSec: number
  /** Where in the recording it starts and stops. */
  clipFromSec: number
  clipToSec: number
  /** The volume and fades it was played with; undefined for a piece of a
   *  joined copy (one level for the whole copy). */
  level?: ClipLevel | null
}

/** Everything every player sounded, joined where one carried straight on. */
export function simSounds(): Sound[] {
  const byPlayer = new Map<SimAudio, Span[]>()
  for (const span of sim.spans) byPlayer.set(span.el, [...(byPlayer.get(span.el) ?? []), span])
  const out: Sound[] = []
  for (const [el, spans] of byPlayer) {
    spans.sort((a, b) => a.wallFromSec - b.wallFromSec)
    const runs: Span[] = []
    for (const s of spans) {
      const last = runs[runs.length - 1]
      if (last && last.src === s.src && Math.abs(last.wallToSec - s.wallFromSec) < 1e-6 && Math.abs(last.clipToSec - s.clipFromSec) < 1e-6) {
        last.wallToSec = s.wallToSec
        last.clipToSec = s.clipToSec
      } else runs.push({ ...s })
    }
    const mix = sim.mix.get(el)
    const track = mix?.track ?? "?"
    for (const run of runs) {
      const joined = sim.joined.get(run.src)
      if (joined) {
        // A cut take's joined copy: each piece, where the copy holds it.
        const { at } = joinedPlaces(joined.spans)
        joined.spans.forEach((piece, i) => {
          const from = Math.max(run.clipFromSec, at[i])
          const to = Math.min(run.clipToSec, at[i] + (piece.end - piece.start))
          if (to - from <= 1e-6) return
          out.push({
            url: joined.who.url, cellId: joined.who.cellId, track,
            fromSec: run.wallFromSec + (from - run.clipFromSec), toSec: run.wallFromSec + (to - run.clipFromSec),
            clipFromSec: piece.start + (from - at[i]), clipToSec: piece.start + (to - at[i]),
          })
        })
        continue
      }
      const name = run.src.replace(/^http:\/\/audio\.test\//, "")
      const who = sim.who.get(name)
      out.push({
        url: who?.url ?? `frontier-audio://${name}`, cellId: who?.cellId ?? null, track,
        fromSec: run.wallFromSec, toSec: run.wallToSec, clipFromSec: run.clipFromSec, clipToSec: run.clipToSec,
        level: mix?.level ?? null,
      })
    }
  }
  return out.sort((a, b) => a.fromSec - b.fromSec || (a.cellId ?? "").localeCompare(b.cellId ?? ""))
}
