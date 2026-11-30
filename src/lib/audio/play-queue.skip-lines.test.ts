// Sam (Nov 30), on the transport's Previous and Next, following the
// recordings: line 1 with a take, lines 2 and 3 with only text, line 4 with a
// take. A second into line 1, paused, Previous did nothing however often it
// was pressed; Previous never went to the start of the line you were in; and
// Previous and Next started playback even while paused.
//
// Now Previous goes to the start of the line you are in once you are more
// than a second into it, and otherwise to the line before; Next to the next.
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

/** A line with a take of `ms`, or with only text (null). */
function line(id: string, ms: number | null): CellData {
  const takeId = `audio-${id}-1700000000-take.webm`
  return {
    id, fileId: "f1", original: `${id} the words of the line`, translated: `${id} las palabras de la línea`, medium: "text",
    ...(ms
      ? { selectedAudioId: takeId, attachments: { [takeId]: { type: "audio", url: `http://audio.test/${id}.webm`, slot: "recording", durationMs: ms } } }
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
const cells = () => [line("l1", 2200), line("l2", null), line("l3", null), line("l4", 2000)]

/** Where line 4 starts on the timeline (after the stand-in time of lines 2 and 3). */
async function line4Start(): Promise<number> {
  startQueue(ctxFor(cells()), 3)
  await settle()
  const at = getQueueProgress().currentTime
  stopQueue()
  FakeAudio.instances = []
  return at
}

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

async function pausedAt(id: string, intoTake: number): Promise<void> {
  const index = cells().findIndex((c) => c.id === id)
  startQueue(ctxFor(cells()), index)
  await settle()
  el(id)!.tick(intoTake)
  pauseQueue()
  await settle()
  expect(getQueueState()).toMatchObject({ kind: "paused", cellId: id })
}

describe("Previous, following the recordings (Sam, Nov 30)", () => {
  it("a second into the first line, paused: back to its start, still paused", async () => {
    await pausedAt("l1", 1.2)
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "l1" })
    expect(getQueueProgress().currentTime).toBeCloseTo(0, 5)
    expect(sounding()).toHaveLength(0)
  })

  it("more than a second into a line, playing: back to its start, playing on", async () => {
    const start4 = await line4Start()
    startQueue(ctxFor(cells()), 3)
    await settle()
    el("l4")!.tick(1.5)
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l4" })
    expect(getQueueProgress().currentTime).toBeCloseTo(start4, 5)
  })

  it("just after a line's start: the line before with something to play, exactly at its start", async () => {
    await pausedAt("l4", 0.5)
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "l1" })
    expect(getQueueProgress().currentTime).toBeCloseTo(0, 5)
  })

  it("with lines with nothing to play not skipped, the line before is line 3", async () => {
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
