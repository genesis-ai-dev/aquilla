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
// clock is this one, so a test that ticks a line's player to a second of its
// take moves this clock with it (`advanceQueueAudioClock`). It has no buffer sources and no decoder, and it cannot
// take a player into the mixer, so nothing plays from memory and every player
// plays straight to the output, as before (the memory suites have their own
// context: play-queue.memory-clips.test.ts and the rest).

import { afterEach, beforeEach, vi } from "vitest"
import { SCHEDULE_AHEAD_SEC } from "../clip-preview-window"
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
    if (to > now) queueAudioClock.now += to - now
  }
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

/** Call at the top of a suite: every test in it runs with an audio context. */
export function withQueueAudioContext(): void {
  beforeEach(() => {
    queueAudioClock.now = 100
    queueAudioClock.state = "running"
    perfAt = performance.now()
    resetOutputContextForTests()
    __resetMixerForTests()
    vi.stubGlobal("AudioContext", QueueAudioContextStub)
  })
  afterEach(() => {
    resetOutputContextForTests()
    __resetMixerForTests()
  })
}
