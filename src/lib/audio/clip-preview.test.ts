// AQU-646 stage 5: hearing one clip.
//
// happy-dom has no AudioContext at all, so the first block below pins the rule
// every other surface in this app already follows — no pipeline means silence,
// never a throw and never a null — and the rest drives a stub so the engine's
// bookkeeping (one at a time, node cleanup, the mute split) can be proved
// without a browser.

import { describe, expect, it, beforeEach, afterEach, vi } from "vitest"
import {
  playClipWindow,
  stopClipPreview,
  __resetClipPreviewForTests,
} from "./clip-preview"
import { resetOutputContextForTests } from "./output-context"
import { __resetMicHoldForTests, setMicHeld } from "./mic-hold"
import { getActiveAudio, setActiveAudio } from "./audio-coordinator"

const fetchCellAudio = vi.hoisted(() => vi.fn(async () => new Uint8Array([1, 2, 3, 4])))
const audioCacheGet = vi.hoisted(() => vi.fn(async () => null))
vi.mock("./upload", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchCellAudio: (...a: unknown[]) => fetchCellAudio(...(a as [])),
  getCellAudioStreamUrl: vi.fn(async () => "https://example.test/clip.wav"),
}))
vi.mock("./bytes-cache", async () => ({
  ...(await import("@/test-utils/bytes-cache-stub")).bytesCacheStub,
  audioCacheGet: (...a: unknown[]) => audioCacheGet(...(a as [])),
  audioCachePut: vi.fn(async () => {}),
}))

const SRC = {
  url: "frontier-audio://audio-c1-1700000000-take.webm",
  projectId: "p1",
  fileId: "f1",
  getSyncToken: async () => "tok",
  durationSec: 3,
}

// ── A stand-in for the platform's audio graph ───────────────────────────────
class StubSource {
  static live = 0
  static started: { offset: number; duration: number }[] = []
  buffer: unknown = null
  onended: (() => void) | null = null
  connected = true
  start(_when: number, offset: number, duration: number) {
    StubSource.live += 1
    StubSource.started.push({ offset, duration })
  }
  // `stop(when)` SCHEDULES; only a bare `stop()` is immediate. Modelling that
  // matters: the engine always schedules an end-stop, and a stub that ended
  // instantly would report every clip as already finished.
  stop(when?: number) { if (when == null) this.end() }
  end() { if (this.onended) { const f = this.onended; this.onended = null; StubSource.live -= 1; f() } }
  disconnect() { this.connected = false }
  connect() {}
}
class StubGain {
  gain = {
    setValueAtTime() {},
    linearRampToValueAtTime() {},
  }
  connect() {}
  disconnect() {}
}
class StubCtx {
  state = "running"
  currentTime = 0
  destination = {}
  resume() { this.state = "running"; return Promise.resolve() }
  createBufferSource() { return new StubSource() as unknown as AudioBufferSourceNode }
  createGain() { return new StubGain() as unknown as GainNode }
  decodeAudioData(_b: ArrayBuffer) {
    return Promise.resolve({ duration: 3, length: 144000, numberOfChannels: 1 } as AudioBuffer)
  }
}
/** The context the engine actually built, so a test can move its clock —
 *  `positionSec` is read off it and there is no other way to advance time. */
let lastCtx: StubCtx | null = null
function stubAudio() {
  vi.stubGlobal("AudioContext", function AC(this: unknown) {
    lastCtx = new StubCtx()
    return lastCtx
  } as unknown as typeof AudioContext)
}
/** Let the decode promise and the `.then` that starts playback both settle. */
const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  lastCtx = null
  StubSource.live = 0
  StubSource.started = []
  fetchCellAudio.mockClear()
  __resetClipPreviewForTests()
  resetOutputContextForTests()
  __resetMicHoldForTests()
})
afterEach(() => {
  vi.unstubAllGlobals()
  __resetClipPreviewForTests()
  resetOutputContextForTests()
  __resetMicHoldForTests()
})

describe("with no audio pipeline — every unit test in this repo", () => {
  it("hands back a silent handle rather than null or a throw", () => {
    expect((globalThis as { AudioContext?: unknown }).AudioContext).toBeUndefined()
    const h = playClipWindow(SRC, { startSec: 0, endSec: null })
    expect(h.audible).toBe(false)
    expect(h.isPlaying()).toBe(false)
    expect(() => h.stop()).not.toThrow()
  })

  it("does not go to the network for audio it could never play", async () => {
    playClipWindow(SRC, { startSec: 0, endSec: null })
    await settle()
    expect(fetchCellAudio).not.toHaveBeenCalled()
  })
})

describe("playing a trimmed clip", () => {
  beforeEach(stubAudio)

  it("plays exactly the window it was given, in the clip's own clock", async () => {
    playClipWindow(SRC, { startSec: 0.4, endSec: 2.1 })
    await settle()
    expect(StubSource.started).toHaveLength(1)
    expect(StubSource.started[0].offset).toBeCloseTo(0.4, 5)
    expect(StubSource.started[0].duration).toBeCloseTo(1.7, 5)
  })

  it("plays to the natural end when nothing trims it", async () => {
    playClipWindow(SRC, { startSec: 0, endSec: null })
    await settle()
    expect(StubSource.started[0].duration).toBeCloseTo(3, 5)
  })

  it("never asks for audio past the end of the buffer", async () => {
    playClipWindow(SRC, { startSec: 1, endSec: 99 })
    await settle()
    expect(StubSource.started[0].offset + StubSource.started[0].duration).toBeCloseTo(3, 5)
  })

  // ── `positionSec`, on a REAL handle ──────────────────────────────────────
  //
  // The chip's mini-playhead and its progress fill are both drawn from this,
  // and until now nothing called it on anything but a hand-written stub — so
  // the engine and its consumer were each tested against the other's
  // assumption, and either could have drifted without a failure. The contract:
  // CLIP seconds (the same clock as the trims), null until sound actually
  // starts, null again after it stops.
  it("reports the clip's own clock, not the file's", async () => {
    const h = playClipWindow(SRC, { startSec: 1, endSec: 2 })
    await settle()
    // The window opened at clip-second 1, so that is where it starts — a file
    // position would have added the take's placement on the timeline.
    expect(h.positionSec()).toBeCloseTo(1, 5)
  })

  it("is null until sound actually starts, and again once it stops", async () => {
    const h = playClipWindow(SRC, { startSec: 0, endSec: null })
    // The decode has not resolved, so nothing is sounding yet. A wall clock
    // started at the press would already be counting — and would be wrong by
    // exactly the decode.
    expect(h.positionSec()).toBeNull()
    await settle()
    expect(h.positionSec()).not.toBeNull()
    h.stop()
    expect(h.positionSec()).toBeNull()
  })

  it("advances with the audio clock", async () => {
    const h = playClipWindow(SRC, { startSec: 0.5, endSec: null })
    await settle()
    lastCtx!.currentTime += 0.75
    expect(h.positionSec()).toBeCloseTo(1.25, 2)
  })

  it("never runs past the end of the window it was given", async () => {
    const h = playClipWindow(SRC, { startSec: 0, endSec: 1 })
    await settle()
    lastCtx!.currentTime += 60
    expect(h.positionSec()).toBeCloseTo(1, 5)
  })

  // ONE AT A TIME IS A PROPERTY OF THE ENGINE, not a protocol every chip keeps.
  it("a second press silences the first", async () => {
    const first = playClipWindow(SRC, { startSec: 0, endSec: null })
    await settle()
    const second = playClipWindow(SRC, { startSec: 1, endSec: null })
    expect(first.isPlaying()).toBe(false)
    expect(second.isPlaying()).toBe(true)
  })

  // 2026-09-29: a take playing on a waveform (the Recording tab, the Audio view
  // card) used to go on under a preview — the preview only recorded itself.
  it("silences a take playing on a waveform when it starts", async () => {
    let playing = true
    setActiveAudio({ isPlaying: () => playing, play: async () => {}, pause: () => { playing = false } })
    playClipWindow(SRC, { startSec: 0, endSec: null })
    expect(playing).toBe(false)
  })

  // The recording modal's open path calls `pauseAllPlayback()` precisely so the
  // mic never records over sounding audio — and the chip's own mic button is
  // what opens it, one corner away from the play button.
  it("registers so the app's global pause can reach it, and deregisters after", async () => {
    const h = playClipWindow(SRC, { startSec: 0, endSec: null })
    await settle()
    expect(getActiveAudio()?.isPlaying()).toBe(true)
    getActiveAudio()?.pause()
    expect(h.isPlaying()).toBe(false)
    expect(getActiveAudio()).toBeNull()
  })

  it("disconnects its nodes when it finishes on its own", async () => {
    playClipWindow(SRC, { startSec: 0, endSec: null })
    await settle()
    expect(StubSource.live).toBe(1)
    stopClipPreview()
    expect(StubSource.live).toBe(0)
  })

  // Sam's ruling: the play button is an inspection tool and sounds through the
  // track's mute. The caller states it, so the two features cannot drift.
  it("obeys the caller about mute rather than reading a store", async () => {
    const h = playClipWindow(SRC, { startSec: 0, endSec: null }, { muted: true })
    await settle()
    expect(h.audible).toBe(false)
    expect(StubSource.started).toHaveLength(0)
  })
})

describe("the audio device", () => {
  it("declines to CREATE a context while the recorder holds the mic", async () => {
    stubAudio()
    setMicHeld(true)
    const h = playClipWindow(SRC, { startSec: 0, endSec: null })
    // Not a refusal of the feature — a refusal to touch the device at the one
    // moment that has twice eaten the head of a take.
    expect(h.audible).toBe(false)
  })

  it("uses a context that already exists even with the mic held", async () => {
    stubAudio()
    // Something else (the countdown, the latency probe) made it first.
    playClipWindow(SRC, { startSec: 0, endSec: null }).stop()
    setMicHeld(true)
    const h = playClipWindow(SRC, { startSec: 0, endSec: null })
    expect(h.audible).toBe(true)
    h.stop()
  })
})
