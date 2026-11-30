// Sam (Nov 30), on the transport's Previous and Next, following the
// recordings: line 1 with a take, lines 2 and 3 with only text, line 4 with a
// take. A second into line 1, paused, Previous did nothing however often it
// was pressed; Previous never went to the start of the line you were in; and
// Previous and Next started playback even while paused.
//
// Now, as Spotify does it (Sam, Nov 30): Previous goes to the start of the
// take that is sounding — where its audio begins, after any pause left before
// it — once you are more than a second past that start; within that second,
// or pressed again within a second of the last press, to the line before, at
// the start of ITS take, so presses in a row chain back. Next to the next.
// "Skip lines with nothing to play" (on by default, AQU-2251) decides whether
// lines 2 and 3 are lines they stop at, for both alike. Playing plays on from
// there; paused stays paused there.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  getQueueProgress,
  getQueueState,
  pauseQueue,
  setQueueLayerTrackSlots,
  setQueueTargetSlots,
  setQueueTimingMode,
  skipBack,
  skipForward,
  startQueue,
  stopQueue,
  type PlayContext,
} from "./play-queue"
import { setSkipSilentLinesPref } from "@/lib/store/skip-silent-lines-pref"
import type { CellData } from "@/hooks/useCells"

class FakeAudio {
  static instances: FakeAudio[] = []
  private _t = 0
  get currentTime(): number {
    return this._t
  }
  set currentTime(v: number) {
    this._t = v
  }
  duration = 600
  paused = true
  ended = false
  muted = false
  volume = 1
  playbackRate = 1
  readyState = 4
  error = null
  preload = ""
  src: string
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  ontimeupdate: (() => void) | null = null
  onloadedmetadata: (() => void) | null = null
  oncanplay: (() => void) | null = null
  onplay: (() => void) | null = null
  onplaying: (() => void) | null = null
  onpause: (() => void) | null = null
  constructor(src: string) {
    this.src = src
    FakeAudio.instances.push(this)
    queueMicrotask(() => this.onloadedmetadata?.())
  }
  async play(): Promise<void> {
    this.paused = false
    this.onplay?.()
  }
  pause(): void {
    if (this.paused) return
    this.paused = true
    this.onpause?.()
  }
  /** A timeupdate tick at clip second `t` — playback, not a seek. */
  tick(t: number): void {
    this._t = t
    this.ontimeupdate?.()
  }
  private listeners = new Map<string, Set<() => void>>()
  addEventListener(type: string, fn: () => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(fn)
    if (type === "canplay" || type === "seeked") queueMicrotask(fn)
  }
  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn)
  }
}

const settle = async (): Promise<void> => {
  for (let r = 0; r < 3; r++) {
    for (let i = 0; i < 8; i++) await Promise.resolve()
    await new Promise((res) => setTimeout(res, 0))
  }
}

/** A line with a take of `ms` (after a pause of `pauseMs` left before it), or with only text (null). */
function line(id: string, ms: number | null, pauseMs = 0): CellData {
  const takeId = `audio-${id}-1700000000-take.webm`
  return {
    id, fileId: "f1", original: `${id} the words of the line`, translated: `${id} las palabras de la línea`, medium: "text",
    ...(ms
      ? {
          selectedAudioId: takeId,
          attachments: {
            [takeId]: { type: "audio", url: `http://audio.test/${id}.webm`, slot: "recording", durationMs: ms, ...(pauseMs ? { recordingsOffsetMs: pauseMs } : {}) },
          },
        }
      : {}),
  } as unknown as CellData
}

const ctxFor = (cells: CellData[]): PlayContext => ({
  cells,
  projectId: "p1",
  session: { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"],
})
const el = (id: string): FakeAudio | undefined =>
  [...FakeAudio.instances].reverse().find((a) => a.src === `http://audio.test/${id}.webm`)
const sounding = (): FakeAudio[] => FakeAudio.instances.filter((a) => !a.paused)
// Line 4's take comes in 0.8 s into its line: a pause someone left before it.
const cells = () => [line("l1", 2200), line("l2", null), line("l3", null), line("l4", 2000, 800)]

/** Where line 4 starts on the timeline (after the stand-in time of lines 2 and 3). */
async function line4Start(): Promise<number> {
  startQueue(ctxFor(cells()), 3)
  await settle()
  const at = getQueueProgress().currentTime
  stopQueue()
  FakeAudio.instances = []
  return at
}
/** Where line 4's take starts sounding: after its pause. */
const PAUSE4 = 0.8

beforeEach(() => {
  FakeAudio.instances = []
  vi.stubGlobal("Audio", FakeAudio)
  setQueueTargetSlots(["recording"])
  setQueueLayerTrackSlots([])
  setQueueTimingMode("audioFirst")
  setSkipSilentLinesPref(true)
})

afterEach(() => {
  stopQueue()
  setQueueTimingMode("dubbing")
  setSkipSilentLinesPref(true)
  vi.unstubAllGlobals()
})

/** Play line `id` and wait out a pause before its take, so the take sounds. */
async function playing(id: string): Promise<void> {
  const index = cells().findIndex((c) => c.id === id)
  startQueue(ctxFor(cells()), index)
  await settle()
  if (id === "l4") {
    await new Promise((r) => setTimeout(r, PAUSE4 * 1000 + 50))
    await settle()
  }
  expect(el(id)?.paused).toBe(false)
}

async function pausedAt(id: string, intoTake: number): Promise<void> {
  await playing(id)
  el(id)!.tick(intoTake)
  pauseQueue()
  await settle()
  expect(getQueueState()).toMatchObject({ kind: "paused", cellId: id })
}

describe("Previous, following the recordings (Sam, Nov 30)", () => {
  it("a second into the first line's take, paused: back to its start, still paused", async () => {
    await pausedAt("l1", 1.2)
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "l1" })
    expect(getQueueProgress().currentTime).toBeCloseTo(0, 5)
    expect(sounding()).toHaveLength(0)
  })

  it("goes to the start of the TAKE, after the pause left before it, not to the line's start", async () => {
    const start4 = await line4Start()
    await pausedAt("l4", 1.5)
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "l4" })
    expect(getQueueProgress().currentTime).toBeCloseTo(start4 + PAUSE4, 5)
  })

  it("presses in a row chain back line by line, each landing on a take's start", async () => {
    const start4 = await line4Start()
    await pausedAt("l4", 1.5)
    skipBack()
    await settle()
    expect(getQueueProgress().currentTime).toBeCloseTo(start4 + PAUSE4, 5)
    skipBack()
    await settle()
    // Lines 2 and 3 have nothing to play and are skipped (the default).
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "l1" })
    expect(getQueueProgress().currentTime).toBeCloseTo(0, 5)
    // Nothing before line 1: it stays at its take's start.
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "l1" })
    expect(getQueueProgress().currentTime).toBeCloseTo(0, 5)
  })

  it("within half a second of a take's start: the line before, at its take's start", async () => {
    await pausedAt("l4", 0.3)
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "l1" })
    expect(getQueueProgress().currentTime).toBeCloseTo(0, 5)
  })

  // Sam (Nov 30): the sliver was too wide at 1 s; it is half a second.
  it("0.8 s into a take (past the half-second sliver): back to that take's start, not the line before", async () => {
    const start4 = await line4Start()
    await pausedAt("l4", 0.8)
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "l4" })
    expect(getQueueProgress().currentTime).toBeCloseTo(start4 + PAUSE4, 5)
  })

  describe("playing, a second press soon after the first goes a line back, though the take has moved on", () => {
    let now = 10_000
    beforeEach(() => {
      now = 10_000
      vi.spyOn(performance, "now").mockImplementation(() => now)
    })
    afterEach(() => vi.restoreAllMocks())

    it("pressed again within a second: the line before", async () => {
      const start4 = await line4Start()
      await playing("l4")
      el("l4")!.tick(1.5)
      skipBack()
      await settle()
      expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l4" })
      expect(getQueueProgress().currentTime).toBeCloseTo(start4 + PAUSE4, 5)
      // It plays on: 1.2 s past the take's start by the time of the next press,
      // which comes 0.6 s after the first.
      el("l4")!.tick(1.2)
      now += 600
      skipBack()
      await settle()
      expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l1" })
    })

    it("pressed again later: the start of the take again", async () => {
      const start4 = await line4Start()
      await playing("l4")
      el("l4")!.tick(1.5)
      skipBack()
      await settle()
      el("l4")!.tick(1.2)
      now += 1500
      skipBack()
      await settle()
      expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l4" })
      expect(getQueueProgress().currentTime).toBeCloseTo(start4 + PAUSE4, 5)
    })
  })

  it("with lines with nothing to play not skipped, the line before is line 3, at its start", async () => {
    setSkipSilentLinesPref(false)
    await pausedAt("l4", 0.5)
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "l3" })
  })
})

describe("Next, following the recordings (Sam, Nov 30)", () => {
  it("paused: to the next line with something to play, still paused, at its start", async () => {
    const start4 = await line4Start()
    await pausedAt("l1", 1.2)
    skipForward()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "l4" })
    expect(getQueueProgress().currentTime).toBeCloseTo(start4, 5)
    expect(sounding()).toHaveLength(0)
  })

  it("playing: plays on from the next line", async () => {
    startQueue(ctxFor(cells()), 0)
    await settle()
    el("l1")!.tick(0.5)
    skipForward()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l4" })
  })

  it("with lines with nothing to play not skipped, the next line is line 2", async () => {
    setSkipSilentLinesPref(false)
    await pausedAt("l1", 1.2)
    skipForward()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "l2" })
  })
})

// Line by line (following the source), the same rule on the line's own clock:
// a take of its own plays from the start of its kept part.
describe("Previous, line by line (Sam, Nov 30)", () => {
  const trimmed = (id: string, ms: number, trimStartMs: number): CellData => {
    const c = line(id, ms)
    const att = Object.values(c.attachments ?? {})[0] as unknown as Record<string, unknown>
    att.trimStartMs = trimStartMs
    return c
  }
  const takes = () => [trimmed("d1", 2200, 300), trimmed("d2", 2000, 400)]

  beforeEach(() => setQueueTimingMode("dubbing"))

  it("goes to the start of the take's kept part, then, pressed again, to the line before at its take's start", async () => {
    startQueue(ctxFor(takes()), 1)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "d2" })
    el("d2")!.tick(1.8)
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "d2" })
    expect(el("d2")!.currentTime).toBeCloseTo(0.4, 5)
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "d1" })
    expect(el("d1")!.currentTime).toBeCloseTo(0.3, 5)
  })

  it("paused, it stays paused", async () => {
    startQueue(ctxFor(takes()), 1)
    await settle()
    el("d2")!.tick(1.8)
    pauseQueue()
    await settle()
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "d2" })
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "d1" })
    expect(sounding()).toHaveLength(0)
  })
})
