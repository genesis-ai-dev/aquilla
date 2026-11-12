// AQU-2501 (review, Nov 9), finding 9: the queue's suites run WITH an audio
// context, as the app has one wherever it plays — only a browser with no Web
// Audio at all has none. Under happy-dom there is none, so a suite without this
// never ran the programme's own clock (play-queue.ts, "the programme's own
// clock") and tested a path no real browser takes any more.
//
// The stand-in is the least a context needs to be for that: running, with a
// clock, and gain nodes for the mixer. (Review 2, Nov 9, finding 7): its clock
// RUNS, with the timers the suite uses — exactly with fake timers that fake
// `performance`, in real time with real ones — plus whatever a test adds by
// hand (`queueAudioClock.now`). Standing still, it hid everything the clock
// does by itself: a line ended on the clock, the hold's patience, the next
// take handed over ahead. The suites' fake players move only when a test ticks
// them, and (AQU-2501, stage 3) nothing follows a player: the programme's
// clock is this one, and a suite's fake player plays on it (`OnQueueClock`),
// so ticking a line's player to a second of its take moves this clock there.
// By default it has no buffer sources and no decoder, and it cannot take a
// player into the mixer, so nothing plays from memory and every player plays
// straight to the output — the path that still carries what memory cannot
// hold (the original, a clip that is not the app's, the master following the
// source). With `decode` it plays the app's own takes from memory, as the app
// does (stage 3; the memory suites also have contexts of their own).

import { afterEach, beforeEach, vi } from "vitest"
import { SCHEDULE_AHEAD_SEC } from "../clip-preview-window"
import { __resetMemoryClipsForTests } from "../memory-clips"
import { __resetMixerForTests } from "../mixer"
import { resetOutputContextForTests } from "../output-context"

/** The stand-in context's clock and state, for a test that moves them. */
export const queueAudioClock: { now: number; state: AudioContextState } = { now: 100, state: "running" }

/**
 * AQU-2501 (stage 3): move the audio clock on by `sec`, as playing does. The
 * programme's clock is the audio clock, and nothing follows a player: a test
 * that ticks a line's player to a second of its take moves this clock with it.
 */
export function advanceQueueAudioClock(sec: number): void {
  queueAudioClock.now += sec
  pumpQueueSources()
}

/** The stand-in's audio clock now, as the queue reads it. */
export function queueAudioNow(): number {
  return queueAudioClock.now + (performance.now() - perfAt) / 1000
}

/**
 * AQU-2501 (stage 3): a suite's fake player, on the stand-in's audio clock.
 * The programme's clock is the audio clock and follows no player, so a test
 * that ticks a player to a second of its clip — "it has played to here" —
 * means the audio clock has reached that point of it. Told to play, it sounds
 * from the moment the queue anchors its clock to, SCHEDULE_AHEAD_SEC on; each
 * tick while it plays moves the clock on (never back) to where it then is.
 */
export class OnQueueClock {
  private at = 0
  private pos = 0
  /** It was told to play, from clip second `pos`. */
  played(pos: number): void {
    this.at = queueAudioNow() + SCHEDULE_AHEAD_SEC
    this.pos = pos
  }
  /** It is at clip second `t`. */
  ticked(t: number, playing: boolean): void {
    if (!playing) return
    const to = this.at + (t - this.pos)
    const now = queueAudioNow()
    if (to > now) advanceQueueAudioClock(to - now)
  }
}

// ── AQU-2501 (stage 3): the memory path, for a suite that asks for it ──────
// `withQueueAudioContext({ decode })`: the stand-in also decodes a clip's bytes
// and plays buffers, so the app's own clips play from memory, on this clock,
// as nearly every take does in the app. (A suite about what stays on players —
// the original, a clip that is not the app's, the master following the source
// — leaves it out.) The suite mocks the bytes (`./upload`, `./bytes-cache`).

/** What a clip's bytes decode to: its length, and the line it is for. */
export type QueueDecode = (bytes: Uint8Array) => { duration: number; line: string }

/** A buffer source the stand-in made: where it was told to start, and to stop. */
export class QueueSource {
  buffer: { duration: number; line: string } | null = null
  onended: (() => void) | null = null
  started: { when: number; offset: number; duration: number } | null = null
  stopsAt: number | null = null
  private endedFired = false
  constructor() { queueSources.push(this) }
  start(when: number, offset: number, duration: number): void { this.started = { when, offset, duration } }
  stop(when?: number): void { if (this.stopsAt == null) this.stopsAt = Math.max(when ?? 0, queueAudioNow()) }
  connect(): void {}
  disconnect(): void {}
  /** Did it sound at all (not let go before its start)? */
  get sounded(): boolean { return this.started != null && (this.stopsAt == null || this.stopsAt > this.started.when) }
  /** The audio thread: it ends at its own end. */
  pump(now: number): void {
    if (!this.started || this.endedFired) return
    const end = this.started.when + this.started.duration
    if (this.stopsAt != null && this.stopsAt < end) return
    if (now >= end) { this.endedFired = true; this.onended?.() }
  }
}
/** Every buffer source made in this test, in order. */
export const queueSources: QueueSource[] = []
/** The sources of `line`'s clips that sounded. */
export const heardQueueSources = (line: string): QueueSource[] => queueSources.filter((s) => s.buffer?.line === line && s.sounded)

function pumpQueueSources(): void {
  const now = queueAudioNow()
  for (const s of [...queueSources]) s.pump(now)
}

function param() {
  return { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} }
}

let perfAt = 0
class QueueAudioContextStub {
  readonly destination = {}
  readonly sampleRate = 48000
  get currentTime(): number {
    return queueAudioClock.now + (performance.now() - perfAt) / 1000
  }
  get state(): AudioContextState {
    return queueAudioClock.state
  }
  resume(): Promise<void> {
    return Promise.resolve()
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  createGain() {
    return { gain: param(), connect() {}, disconnect() {} }
  }
}

/** Call at the top of a suite: every test in it runs with an audio context.
 *  `decode` (AQU-2501, stage 3): it plays the app's clips from memory too. */
export function withQueueAudioContext(opts: { decode?: QueueDecode } = {}): void {
  const decode = opts.decode
  class MemoryStub extends QueueAudioContextStub {
    createBufferSource() { return new QueueSource() }
    decodeAudioData(b: ArrayBuffer): Promise<AudioBuffer> {
      const { duration, line } = decode!(new Uint8Array(b))
      return Promise.resolve({ duration, length: duration * 48000, numberOfChannels: 1, sampleRate: 48000, line } as unknown as AudioBuffer)
    }
  }
  beforeEach(() => {
    queueAudioClock.now = 100
    queueAudioClock.state = "running"
    perfAt = performance.now()
    queueSources.length = 0
    if (decode) __resetMemoryClipsForTests()
    resetOutputContextForTests()
    __resetMixerForTests()
    vi.stubGlobal("AudioContext", decode ? MemoryStub : QueueAudioContextStub)
  })
  afterEach(() => {
    resetOutputContextForTests()
    __resetMixerForTests()
  })
}
