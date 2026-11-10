// AQU-2501 (review, Nov 9), finding 9: the queue's suites run WITH an audio
// context, as the app has one wherever it plays — only a browser with no Web
// Audio at all has none. Under happy-dom there is none, so a suite without this
// never ran the programme's own clock (play-queue.ts, "the programme's own
// clock") and tested a path no real browser takes any more.
//
// The stand-in is the least a context needs to be for that: running, with a
// clock, and gain nodes for the mixer. Its clock stands still unless a test
// moves it (`queueAudioClock.now`): the suites' fake players move only when a
// test ticks them, and the programme's clock follows a line's own take, or an
// original, that reads ahead of it, so each suite keeps its own time model. A
// player told to play holds the clock until it moves (finding 2), so a test
// that wants the layers or the next take after a line has opened ticks that
// line's player first. It has no buffer sources and no decoder, and it cannot
// take a player into the mixer, so nothing plays from memory and every player
// plays straight to the output, as before (the memory suites have their own
// context: play-queue.memory-clips.test.ts and the rest).

import { afterEach, beforeEach, vi } from "vitest"
import { __resetMixerForTests } from "../mixer"
import { resetOutputContextForTests } from "../output-context"

/** The stand-in context's clock and state, for a test that moves them. */
export const queueAudioClock: { now: number; state: AudioContextState } = { now: 100, state: "running" }

function param() {
  return { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} }
}

class QueueAudioContextStub {
  readonly destination = {}
  readonly sampleRate = 48000
  get currentTime(): number {
    return queueAudioClock.now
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
    resetOutputContextForTests()
    __resetMixerForTests()
    vi.stubGlobal("AudioContext", QueueAudioContextStub)
  })
  afterEach(() => {
    resetOutputContextForTests()
    __resetMixerForTests()
  })
}
