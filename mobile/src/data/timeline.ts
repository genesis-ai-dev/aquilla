// Area 6: the media clock. Lays a chapter's lines out on one clock (q228: a timeline, much better than before) and
// plays the recordings, and the film, in step. Ported from the web prototype's engine (phone-app 83b044d/358adde).
//
// Timing (the bottom bar's clock button): "original" = each line lasts what the film or the original says;
// "recordings" = each line lasts at least as long as its recording. Switching moves and deletes nothing.

import type { Take } from './audio'

export type TimingMode = 'original' | 'recordings'

/** What layout needs from a line. */
export type TLine = { id: string; label: string; text: string; source: string }

/** What layout needs from the audio store. */
export type TAudio = {
  window(lineId: string): [number, number] | undefined
  playing(lineId: string): Take | undefined
  pieces(take: Take): Take[]
}

export type Placed = { take: Take; at: number; len: number }

export type Stretch = {
  line: TLine
  index: number
  start: number
  len: number
  /** The line's own length (its window in the film, or a guess from its words). */
  origLen: number
  /** The take that plays, and the other parts of a cut take, where they sit on the clock. */
  clips: Placed[]
  /** A recording runs past the line's end. */
  long: boolean
}

export type Layout = { st: Stretch[]; dur: number; timed: boolean }

const GAP = 0.4
export const kept = (t: Take) => t.trim[1] - t.trim[0]
/** A line with no recording or window lasts about as long as its words take to say. */
export const guessLength = (text: string) => Math.max(1.5, Math.min(8, text.length / 15))

export function layout(lines: TLine[], audio: TAudio, mode: TimingMode, filmDur = 0): Layout {
  const timed = lines.some((l) => !!audio.window(l.id))
  const st: Stretch[] = []
  let cur = timed ? 0 : GAP
  lines.forEach((line, index) => {
    const take = audio.playing(line.id)
    const takes = take ? [take, ...audio.pieces(take)] : []
    let partsEnd = 0
    for (const t of takes) partsEnd = Math.max(partsEnd, (t.offset ?? 0) + kept(t))
    const w = audio.window(line.id)
    const origLen = w ? w[1] - w[0] : guessLength(line.text || line.source)
    let start: number
    if (timed && w) {
      if (mode === 'original') start = w[0]
      else {
        // keep the film's gaps between lines, after the lines before have stretched
        const prev = st[st.length - 1]
        const pw = prev ? audio.window(prev.line.id) : undefined
        start = prev ? prev.start + prev.len + Math.max(0, pw ? w[0] - pw[1] : GAP) : w[0]
      }
    } else start = cur
    // an untimed line with a recording lasts as long as its recording; with none, as long as its words take to say
    const len = !w ? (partsEnd > 0 ? partsEnd : origLen) : mode === 'recordings' ? Math.max(origLen, partsEnd) : origLen
    const clips = takes.map((t) => ({ take: t, at: start + (t.offset ?? 0), len: kept(t) }))
    st.push({ line, index, start, len, origLen, clips, long: partsEnd > len + 0.05 })
    cur = start + len + GAP
  })
  const last = st[st.length - 1]
  let end = last ? last.start + last.len : 0
  for (const s of st) for (const c of s.clips) end = Math.max(end, c.at + c.len)
  if (filmDur && mode === 'original') end = Math.max(end, filmDur)
  return { st, dur: end + 0.6, timed }
}

export function stretchAt(L: Layout, t: number): Stretch | undefined {
  return L.st.find((s) => t >= s.start && t < s.start + s.len)
}

/** The recording under the clock, if any. */
export function clipAt(L: Layout, t: number): Placed | undefined {
  for (const s of L.st) for (const c of s.clips) if (t >= c.at && t < c.at + c.len) return c
  return undefined
}

/**
 * Where the film is at clock time t. Following the original it is the clock itself; following the recordings it
 * runs through each line's window and waits on its last picture while a longer recording finishes.
 */
export function filmAt(L: Layout, t: number, mode: TimingMode, window: (lineId: string) => [number, number] | undefined): number {
  if (mode === 'original' || !L.timed) return t
  let prevEnd = 0
  let prevStart = 0
  for (const s of L.st) {
    const w = window(s.line.id)
    if (!w) continue
    if (t < s.start) return prevEnd + (t - prevStart) // a gap between lines: the film runs on
    if (t < s.start + s.len) return w[0] + Math.min(t - s.start, s.origLen)
    prevEnd = w[1]
    prevStart = s.start + s.len
  }
  return prevEnd + (t - prevStart)
}

export function fmtClock(s: number): string {
  const m = Math.floor(s / 60)
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`
}

/** The style of a recording on the timeline: solid plum approved, outlined not yet, violet AI. */
export type ClipStyle = 'approved' | 'recorded' | 'ai' | 'free' | 'empty' | 'source'

export type ModelClip = { id: string; row: string; at: number; len: number; from: number; fileDur: number; peaks: number[]; perSec: number; label: string; style: ClipStyle; long: boolean; lineId: string }
export type TimelineModel = {
  dur: number
  snap: boolean
  colors: Record<string, string>
  rows: { id: string; kind: 'lines' | 'audio' | 'film'; name: string; h: number; grow?: number }[]
  lines: { id: string; at: number; len: number; label: string; text: string }[]
  clips: ModelClip[]
  film?: { thumbs: string; every: number; count: number }
}

/** The timeline's tracks, top to bottom: Lines, the recordings, the original, the film's pictures (at most four). */
export function buildModel(
  L: Layout,
  opts: {
    targetName: string
    sourceName?: string
    approved: (t: Take) => boolean
    peaksFor: (t: Take) => { peaks: number[]; perSec: number }
    film?: { thumbs?: string; thumbEvery: number; thumbCount: number }
    hidden: string[]
    snap: boolean
    colors: Record<string, string>
  },
): TimelineModel {
  const rows: TimelineModel['rows'] = []
  if (!opts.hidden.includes('lines')) rows.push({ id: 'lines', kind: 'lines', name: 'Lines', h: 48 })
  if (!opts.hidden.includes('dub')) rows.push({ id: 'dub', kind: 'audio', name: opts.targetName, h: 84, grow: 2 })
  if (opts.film && !opts.hidden.includes('film')) rows.push({ id: 'film', kind: 'film', name: 'Film pictures', h: 56 })
  const clips: ModelClip[] = []
  for (const s of L.st) {
    if (s.clips.length === 0) {
      clips.push({ id: `empty-${s.line.id}`, row: 'dub', at: s.start, len: s.len, from: 0, fileDur: s.len, peaks: [], perSec: 1, label: `Record ${s.line.label}`, style: 'empty', long: false, lineId: s.line.id })
      continue
    }
    s.clips.forEach((c, k) => {
      const ok = opts.approved(c.take)
      const { peaks, perSec } = opts.peaksFor(c.take)
      clips.push({
        id: c.take.id,
        row: 'dub',
        at: c.at,
        len: c.len,
        from: c.take.trim[0],
        fileDur: c.take.durationSec,
        peaks,
        perSec,
        label: k === 0 ? `${s.line.label}${ok ? ' ✓' : ''}` : ok ? '✓' : '',
        style: c.take.by === 'ai' ? 'ai' : ok ? 'approved' : 'recorded',
        long: s.long && k === s.clips.length - 1,
        lineId: s.line.id,
      })
    })
  }
  return {
    dur: L.dur,
    snap: opts.snap,
    colors: opts.colors,
    rows,
    lines: L.st.map((s) => ({ id: s.line.id, at: s.start, len: s.len, label: s.line.label, text: s.line.text || s.line.source })),
    clips,
    film: opts.film?.thumbs ? { thumbs: opts.film.thumbs, every: opts.film.thumbEvery, count: opts.film.thumbCount } : undefined,
  }
}

// ---------------------------------------------------------------- the clock

/** What the clock plays recordings through (the app's one player); injected so tests need no phone. */
export type ClockVoice = {
  play(take: Take, fromSec: number, toSec: number, rate: number): void
  stop(): void
}

type Sub = (t: number, playing: boolean) => void

/**
 * One clock for the media screen. It ticks ten times a second while playing (the native timeline and film move
 * themselves between ticks, so JavaScript never runs per frame), starts the recording under the playhead in the
 * one player, and stops at the end.
 */
export class MediaClock {
  t = 0
  playing = false
  rate = 1
  private current: string | undefined
  private timer: ReturnType<typeof setInterval> | undefined
  private startedAt = 0
  private startedT = 0
  private subs = new Set<Sub>()

  constructor(
    public L: Layout,
    private readonly voice: ClockVoice,
    private readonly now: () => number = () => Date.now(),
  ) {}

  subscribe(f: Sub) {
    this.subs.add(f)
    return () => {
      this.subs.delete(f)
    }
  }

  private emit() {
    for (const f of this.subs) f(this.t, this.playing)
  }

  /** Starts, moves or stops the recording that should be heard at the clock's time. */
  private voiceFor(force = false) {
    const c = this.playing ? clipAt(this.L, this.t) : undefined
    const key = c ? `${c.take.id}|${c.take.trim[0]}|${c.take.trim[1]}|${c.at}` : undefined
    if (key === this.current && !force) return
    this.current = key
    if (c) this.voice.play(c.take, c.take.trim[0] + (this.t - c.at), c.take.trim[1], this.rate)
    else this.voice.stop()
  }

  tick = () => {
    this.t = Math.min(this.L.dur, this.startedT + ((this.now() - this.startedAt) / 1000) * this.rate)
    if (this.t >= this.L.dur) {
      this.pause()
      return
    }
    this.voiceFor()
    this.emit()
  }

  play() {
    if (this.playing) return
    if (this.t >= this.L.dur - 0.2) this.t = 0
    this.playing = true
    this.startedAt = this.now()
    this.startedT = this.t
    this.current = undefined
    this.voiceFor()
    this.emit()
    this.timer = setInterval(this.tick, 100)
  }

  pause() {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    const was = this.playing
    this.playing = false
    if (was || this.current) this.voice.stop()
    this.current = undefined
    this.emit()
  }

  toggle() {
    if (this.playing) this.pause()
    else this.play()
  }

  seek(t: number) {
    this.t = Math.max(0, Math.min(this.L.dur, t))
    if (this.playing) {
      this.startedAt = this.now()
      this.startedT = this.t
      this.voiceFor(true)
    }
    this.emit()
  }

  setRate(rate: number) {
    if (this.playing) {
      this.startedT = this.t
      this.startedAt = this.now()
    }
    this.rate = rate
    if (this.playing) this.voiceFor(true)
    this.emit()
  }

  relayout(L: Layout) {
    this.L = L
    if (this.t > L.dur) this.t = L.dur
    if (this.playing) this.voiceFor()
  }

  destroy() {
    this.pause()
    this.subs.clear()
  }
}
