// A transport for files that have TIMINGS but no master. (AQU-646 stage 3h)
//
// Sam, 2026-08-25: "the timeline playhead does not move when just vtts are
// imported. This makes sense cuz there isn't real 'media' there, but vtts do
// have time data and I believe that therefore pressing play even when there
// isn't a film should cause the playhead to move along and any recorded or
// tts'd takes to play."
//
// He is right, and the reason nothing moved is honest rather than broken: the
// playhead has exactly two writers, and a VTT-only file has neither. The QUEUE
// only publishes a FILE position while an imported source recording is the
// master — on a take its clock restarts at zero per take, and writing that
// would yank the playhead to zero every time one sounded. The VIDEO publishes
// one when a film is linked. With no recording and no film there is no master
// at all.
//
// THIS IS NOT A THIRD PLAYER, and that is the whole reason it is small. The dub
// driver in play-queue says so itself: the overlay pool, the fires, the trims
// and the audibility sweep are already clock-agnostic, and `planTargetOverlay`
// already takes the master's second as a plain parameter — "only the thing that
// TICKS changes". A film drives that engine today by calling `tickExternalDubs`
// once per clock tick. So what was missing is a CLOCK, and this is it.
//
// ANCHORED TO THE WALL CLOCK, NOT COUNTING TICKS. The position is computed from
// `performance.now()` against an anchor rather than accumulated per tick, so a
// throttled or dropped tick self-corrects instead of compounding into drift.
// That is not hypothetical: a background tab throttles timers hard while the
// `<audio>` elements keep playing at full speed, and a counted clock would slide
// further out of step with the sound the longer you looked away.
//
// A MODULE STORE rather than React state, for the reason `video-clock.ts` gives
// beside it: this ticks several times a second and the only consumers are one
// number in the timeline and one in the playback bar. Routing it through the
// workspace would re-render that whole tree on every tick.

import { useEffect, useRef, useSyncExternalStore } from "react"
import { tellHeldIntent, type VideoController } from "./video-controller"
import { claimActiveAudio, clearActiveAudioIf, type ActiveAudioController } from "@/lib/audio/audio-coordinator"
import { noteClockSeek } from "./video-clock"

/**
 * How often the position is republished.
 *
 * Deliberately coarse. The playhead runs its own rAF interpolation between
 * updates — it has to, because a video's `timeupdate` only fires ~4Hz — so this
 * rate does not decide how smooth the head looks. It decides how promptly a dub
 * fires, and 20Hz is well inside the tolerance for that while costing a
 * subscriber notification rather than a render.
 */
const TICK_MS = 50

let anchorSec = 0
let anchorMs = 0
/**
 * THE NUMBER `getSnapshot` HANDS OUT, and it must be a stored value rather than
 * a computed one.
 *
 * `useSyncExternalStore` asks for the snapshot during render and again to check
 * nothing moved underneath it; if the two answers differ React concludes it is
 * in an infinite loop and throws. This used to return `computeSec()` directly,
 * which reads `performance.now()` — a different number every call — so the
 * first render after pressing play threw and the app showed its error page.
 * (It only failed while PLAYING: paused, `computeSec` early-returns the anchor,
 * which is stable, which is why everything looked fine until the press.)
 *
 * `video-clock.ts` beside this never had the problem because an element pushes
 * values in and it stores them. Computing from a clock is the difference, and
 * this is the variable that pays for it.
 */
let publishedSec = 0
let playing = false
let rate = 1
let volume = 1
/** End of the last cue. Playback stops here (Sam: no looping). 0 = unknown. */
let durationSec = 0
/** AQU-2711 x AQU-2253 (review, Nov 25): where Play from the start begins. 0
 *  for a whole file; with Split into milestones on, a subtitle file's audio
 *  cue file starts at the milestone's first heard line, so Play does not run
 *  silence from 0:00 up to it. */
let startSec = 0
/** Null when nothing is driving — the file has a master of its own, or none of
 *  this applies. Mirrors `video-clock`'s "cleared" state exactly. */
let driving = false
let timer: ReturnType<typeof setInterval> | null = null

/**
 * AQU-2251: a stretch the clock jumps — from anywhere in [start, end) straight
 * to `to`, the start of the next line it plays (Infinity: the clock's end).
 * Sorted and apart; worked out by silent-lines' `clockJumps`.
 */
export interface ClockJump {
  start: number
  end: number
  to: number
}

/**
 * AQU-2251 ("Skip lines with nothing to play"): the stretches this clock jumps.
 *
 * WALKED IN `computeSec`, NOT APPLIED AFTER A BEAT. The position is worked out
 * from the wall clock, so the jumps have to be part of that sum: a beat that
 * comes late — a background tab runs timers once a second — still lands where
 * a clock that skipped the silence would be, rather than having played it,
 * and no beat publishes a position inside a stretch it skips. Seeking from an
 * effect after each beat got both wrong, and waited on a render each time.
 */
let jumps: readonly ClockJump[] = []

/**
 * Play selected on this clock (review of the Dec 8 pass; Sam's rule, q273:
 * timed lines keep their times). The chosen lines play as Play all plays
 * them — on the file's clock, their pauses and their lines with no take
 * included — from the first one's start to the last one's end, jumping the
 * stretches between chosen lines that are not chosen (`jumps`, in place of
 * "Skip lines with nothing to play", which Play selected never does: q151).
 * Over at its end, or at a seek, a stop or another run; a pause keeps it.
 */
interface ClockRun {
  to: number
  jumps: readonly ClockJump[]
  onEnd?: () => void
}
let run: ClockRun | null = null

function activeJumps(): readonly ClockJump[] {
  return run ? run.jumps : jumps
}

/** Where the clock stops: the run's end, else the file's (Infinity: unknown). */
function endSec(): number {
  const file = durationSec > 0 ? durationSec : Infinity
  return run ? Math.min(run.to, file) : file
}

function endRun(): void {
  const r = run
  if (!r) return
  run = null
  r.onEnd?.()
}

const listeners = new Set<() => void>()

/**
 * THE CLOCK TAKES THE FLOOR WHEN IT STARTS (2026-09-30). One sound at a time:
 * a take playing on a waveform, or a chip's preview, stops when the timeline
 * starts — the play queue has done this since 09-29, and a subtitle file with
 * neither film nor source audio runs on this clock instead, so pressing play
 * there left the take sounding under the timeline (found in the throttled
 * browser pass). Holding the floor also means the next thing to start stops
 * the clock. Released on pause, stop and at the end, like a chip preview.
 */
const clockAudio: ActiveAudioController = {
  isPlaying: () => getVirtualClockPlaying(),
  play: async () => { virtualClockPlay() },
  pause: () => { virtualClockPause() },
}

/**
 * Republish, then wake the subscribers — in that order, always.
 *
 * Folded into one function on purpose. Every mutator below has to refresh the
 * stored snapshot before it notifies, and "remember to call publish() first" is
 * the kind of rule that survives exactly as long as the person who wrote it.
 * There is no `notify` without a `publish` because there is no `notify`.
 */
function notify(): void {
  publish()
  for (const l of listeners) l()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Where the clock reads right now, from the anchor and the wall clock. */
function computeSec(): number {
  if (!playing) return anchorSec
  const elapsed = (performance.now() - anchorMs) / 1000
  const raw = walk(anchorSec, elapsed * rate)
  return Math.min(raw, endSec())
}

/** Where `by` seconds of playing take the clock from `from`, over every jump on
 *  the way in no time. A jump to the end waits for a known end. */
function walk(from: number, by: number): number {
  const jumps = activeJumps()
  let pos = from
  let left = by
  for (let i = firstJumpEndingAfter(jumps, pos); i < jumps.length; i++) {
    const j = jumps[i]
    if (j.start > pos + left) break
    const to = Number.isFinite(j.to) ? j.to : durationSec > 0 ? durationSec : null
    if (to == null) break
    if (j.start > pos) left -= j.start - pos
    pos = Math.max(pos, to)
  }
  return pos + left
}

/** The first jump that ends after `sec` (the jumps are sorted and apart). */
function firstJumpEndingAfter(jumps: readonly ClockJump[], sec: number): number {
  let lo = 0
  let hi = jumps.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (jumps[mid].end > sec) hi = mid
    else lo = mid + 1
  }
  return lo
}

/** Re-anchor at the CURRENT position. Called on every change that would
 *  otherwise make elapsed-time-since-anchor mean something different: play,
 *  pause, seek, and a rate change mid-flight. */
function reanchor(sec = computeSec()): void {
  anchorSec = Math.max(0, sec)
  anchorMs = performance.now()
}

/** Refresh the stored snapshot from the live maths. Called before every
 *  `notify`, so a subscriber always reads a value that stays put until the next
 *  notification. */
function publish(): void {
  publishedSec = driving ? computeSec() : 0
}

function stopTimer(): void {
  if (timer == null) return
  clearInterval(timer)
  timer = null
}

/**
 * One beat: republish the position, and stop at the end.
 *
 * EXPORTED so tests can drive the clock without timers — which is not merely
 * convenient. The bug this file shipped with lived in exactly this path (the
 * published snapshot), and a test that read the maths directly could never see
 * it. Driving the real tick is what makes the tests cover the thing that broke.
 */
export function tickVirtualClock(): void {
  if (!driving) return
  // Reaching the end STOPS, it does not wrap (Sam: "runs to end of last cue").
  // The position is left at the end rather than reset, the way a media element
  // leaves it, so pressing play again does not silently restart from zero.
  const end = endSec()
  if (playing && Number.isFinite(end) && computeSec() >= end) {
    reanchor(end)
    playing = false
    stopTimer()
    clearActiveAudioIf(clockAudio)
    endRun()
  }
  notify()
}

function startTimer(): void {
  if (timer != null) return
  timer = setInterval(tickVirtualClock, TICK_MS)
}

/** Take the transport. Idempotent; refreshes the duration. `start` is where
 *  Play from the start begins (`startSec`). Called again while driving, it
 *  moves the start in place: a playing clock plays on from where it is, and
 *  a paused one before the new start moves up to it. */
export function startVirtualClock(duration: number, start = 0): void {
  durationSec = Number.isFinite(duration) && duration > 0 ? duration : 0
  startSec = Number.isFinite(start) && start > 0 ? start : 0
  if (driving) {
    if (!playing && anchorSec < startSec) reanchor(startSec)
    notify()
    return
  }
  noteClockSeek()
  driving = true
  playing = false
  reanchor(startSec)
  notify()
}

/** Hand it back — a film arrived, the file changed, the lens closed. */
export function stopVirtualClock(): void {
  if (!driving) return
  noteClockSeek()
  held = false // AQU-2501 (stage 2)
  endRun()
  stopTimer()
  driving = false
  playing = false
  anchorSec = 0
  startSec = 0
  jumps = []
  clearActiveAudioIf(clockAudio)
  notify()
}

export function virtualClockPlay(): void {
  if (!driving || playing) return
  // Pressing play at the very end restarts, which is what a media element does
  // and what the button plainly means there.
  if (durationSec > 0 && anchorSec >= durationSec) anchorSec = startSec
  // Play from before the start (the milestone's first heard line) starts there.
  if (anchorSec < startSec) anchorSec = startSec
  playing = true
  reanchor(anchorSec)
  startTimer()
  claimActiveAudio(clockAudio)
  notify()
}

export function virtualClockPause(): void {
  if (!driving || !playing) return
  reanchor()
  playing = false
  stopTimer()
  clearActiveAudioIf(clockAudio)
  notify()
}

export function virtualClockSeek(sec: number): void {
  noteClockSeek()
  endRun() // a seek is ordinary Play from there (question 57)
  if (!driving) return
  let clamped = Number.isFinite(sec) ? Math.max(0, durationSec > 0 ? Math.min(sec, durationSec) : sec) : 0
  // Playing, it never goes before the start: it would play the silence from
  // 0:00 up to the milestone's first heard line. Paused, Play moves it there.
  if (playing) clamped = Math.max(clamped, startSec)
  reanchor(clamped)
  notify()
}

/**
 * A timeline seek on a file the clock owns (AQU-1118). Every seek moves the
 * head; only "Play from this cue" (`play`) also starts the clock, so that
 * button means "play from here" on a film-less file exactly as it does on a
 * linked video (AQU-1117). A chip click or a table-row click passes no `play`
 * and stays cue-only.
 *
 * Never starts while the recorder is open: the take owns the device, and
 * nothing auto-resumes once it closes. Already playing, it jumps and keeps
 * playing, because `virtualClockPlay` is a no-op on a running clock.
 */
export function virtualClockSeekFromTimeline(
  sec: number,
  opts: { play?: boolean; recorderOpen: boolean },
): void {
  virtualClockSeek(Math.max(0, sec))
  if (opts.play === true && !opts.recorderOpen) virtualClockPlay()
}

/** Rate re-anchors FIRST, so the seconds already elapsed keep their old rate
 *  rather than being retroactively rescaled. */
export function setVirtualClockRate(next: number): void {
  if (!Number.isFinite(next) || next <= 0 || rate === next) return
  reanchor()
  rate = next
  notify()
}

export function setVirtualClockVolume(next: number): void {
  const clamped = Math.max(0, Math.min(1, next))
  if (!Number.isFinite(next) || volume === clamped) return
  volume = clamped
  notify()
}

/** AQU-2251: hand the clock the stretches it jumps (null: none). Re-anchors
 *  first while playing, so the time already played keeps the jumps it had
 *  rather than being walked again over the new ones. */
/**
 * Play selected: play from `from` to `to` on this clock, over `jumps` (see
 * `ClockRun`). `onEnd` is called once the run is over, however it ends.
 * False, and nothing done, when this clock is not driving.
 */
export function virtualClockPlayRun(next: { from: number; to: number; jumps: readonly ClockJump[]; onEnd?: () => void }): boolean {
  if (!driving || !(next.to > next.from)) return false
  endRun()
  noteClockSeek()
  run = { to: next.to, jumps: next.jumps, ...(next.onEnd ? { onEnd: next.onEnd } : {}) }
  reanchor(Math.max(0, next.from))
  if (playing) notify()
  else virtualClockController.play()
  return true
}

export function setVirtualClockJumps(next: readonly ClockJump[] | null): void {
  if (playing) reanchor()
  jumps = next ?? []
  notify()
}

export function getVirtualClockSec(): number | null {
  return driving ? publishedSec : null
}

export function getVirtualClockPlaying(): boolean {
  return driving && playing
}

/**
 * The command surface, in the shape the playback bar already speaks.
 *
 * REGISTERED INTO `video-controller.ts` BY THE WORKSPACE while this owns the
 * file, and that is the design decision worth defending. The bar branches
 * `drivesVideo ? videoController?.x() : queueX()` in six places; a third arm in
 * each is six chances to wire one to the wrong half, which is the exact failure
 * `transport.ts` was written to end. Registering here instead keeps every one
 * of those branches two-way.
 *
 * It also buys a bug that would otherwise have to be found: opening the
 * recorder calls `getVideoController()?.pause()`, so a transport that did not
 * register would keep playing underneath a take.
 */
/**
 * AQU-2711 x AQU-2253 (review, Nov 25): the workspace's hold on the clock.
 * Taken while `owns`, handed back when not. Taken again from the start when
 * the file's length or the milestone on the timeline changes. A change to the
 * start alone (the milestone's first heard line retimed, or an earlier one
 * added) moves it in place, so playback never stops for it.
 */
export function useVirtualClockForFile({ owns, durationSec: duration, startSec: start, milestoneKey }: {
  owns: boolean
  durationSec: number
  startSec: number
  milestoneKey: string | null
}): void {
  const startRef = useRef(start)
  startRef.current = start
  useEffect(() => {
    if (!owns) {
      stopVirtualClock()
      return
    }
    startVirtualClock(duration, startRef.current)
    return () => stopVirtualClock()
  }, [owns, duration, milestoneKey])
  useEffect(() => {
    if (owns) startVirtualClock(duration, start)
  }, [owns, duration, start])
}

export const virtualClockController: VideoController = {
  // AQU-2501 (stage 2 review, finding 6): held for the queue, the person's
  // Play and Pause are the queue's to act on — it carries on, or holds on.
  play: () => {
    if (held) {
      heldWants = true
      tellHeldIntent(true)
      return
    }
    virtualClockPlay()
  },
  pause: () => {
    if (held) {
      heldWants = false
      tellHeldIntent(false)
      return
    }
    virtualClockPause()
  },
  // Held for the queue: what the person means, which is what the bar shows.
  isPaused: () => (held ? !heldWants : !getVirtualClockPlaying()),
  seek: virtualClockSeek,
  setRate: setVirtualClockRate,
  setVolume: setVirtualClockVolume,
  // AQU-2501 (stage 2): the play queue's hold — the clock stops, the person's
  // intent kept; it carries on when the hold is over if it is still to play.
  hold: (on, play = true) => {
    if (on) {
      // Held already but started meanwhile another way ("Play from this cue"):
      // meant to play, and stopped again.
      if (!held) heldWants = getVirtualClockPlaying()
      else if (getVirtualClockPlaying()) heldWants = true
      held = true
      virtualClockPause()
      return
    }
    if (!held) return
    held = false
    if (play && heldWants) virtualClockPlay()
  },
}

/** AQU-2501 (stage 2): stopped for the queue's hold, and whether the person
 *  means it to play meanwhile. */
let held = false
let heldWants = false

export function useVirtualClockSec(): number | null {
  return useSyncExternalStore(subscribe, getVirtualClockSec, () => null)
}

/** Whether the clock is driving at all. It ticks every `TICK_MS`; this does
 *  not, so a reader of it is not re-rendered twenty times a second. */
export function useVirtualClockActive(): boolean {
  return useSyncExternalStore(subscribe, () => driving, () => false)
}

/** For a consumer that acts on each tick without rendering it. */
export const subscribeVirtualClock = subscribe

export function useVirtualClockPlaying(): boolean {
  return useSyncExternalStore(subscribe, getVirtualClockPlaying, () => false)
}

export function useVirtualClockRate(): number {
  return useSyncExternalStore(subscribe, () => rate, () => 1)
}

export function useVirtualClockVolume(): number {
  return useSyncExternalStore(subscribe, () => volume, () => 1)
}

export function useVirtualClockDuration(): number {
  return useSyncExternalStore(subscribe, () => durationSec, () => 0)
}

export function resetVirtualClockForTests(): void {
  stopTimer()
  driving = false
  playing = false
  anchorSec = 0
  anchorMs = 0
  rate = 1
  volume = 1
  durationSec = 0
  startSec = 0
  jumps = []
  run = null
  held = false
  heldWants = false
  clearActiveAudioIf(clockAudio)
  notify()
}

/**
 * DEV seam for the browser passes, beside `__aqQueueState` and
 * `__aqExternalDubs`. Same reasoning as theirs: a pass must read the LIVE
 * module, and a bare-path dynamic import from `page.evaluate` can resolve to a
 * second instance once HMR has stamped the graph.
 */
export function getVirtualClockSnapshot(): {
  driving: boolean
  playing: boolean
  sec: number | null
  durationSec: number
  rate: number
} {
  return { driving, playing, sec: getVirtualClockSec(), durationSec, rate }
}

if (import.meta.env.DEV && typeof window !== "undefined") {
  ;(window as unknown as Record<string, unknown>).__aqVirtualClock = getVirtualClockSnapshot
}
