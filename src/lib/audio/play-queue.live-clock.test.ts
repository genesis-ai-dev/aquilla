// Sam (Nov 30): over a take, the main Play's head jumped and stalled at the
// same spots on every replay. The queue published its clock only on the
// player's `timeupdate`, about four times a second, and the head guessed in
// between. `queueLiveClockSec` reads the clock off the player itself, on the
// same clock the ticks publish, so the head can follow it every frame.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  getQueueProgress,
  getQueueState,
  pauseQueue,
  queueLiveClockSec,
  queueLivePlace,
  setQueueLayerTrackSlots,
  setQueueTargetSlots,
  setQueueTimingMode,
  startQueue,
  stopQueue,
  type PlayContext,
} from "./play-queue"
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

/** A line, with a 2 s take or with none (text only). */
function line(id: string, take: boolean): CellData {
  const takeId = `audio-${id}-1700000000-take.webm`
  return {
    id, fileId: "f1", original: `${id} words`, translated: "", medium: "text",
    ...(take
      ? {
          selectedAudioId: takeId,
          attachments: { [takeId]: { type: "audio", url: `http://audio.test/${id}.webm`, slot: "recording", durationMs: 2000 } },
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

beforeEach(() => {
  FakeAudio.instances = []
  vi.stubGlobal("Audio", FakeAudio)
  setQueueTargetSlots(["recording"])
  setQueueLayerTrackSlots([])
  setQueueTimingMode("audioFirst")
})

afterEach(() => {
  stopQueue()
  setQueueTimingMode("dubbing")
  vi.unstubAllGlobals()
})

describe("the queue's clock, read live (Sam, Nov 30)", () => {
  it("is null while nothing plays", () => {
    expect(queueLiveClockSec()).toBeNull()
  })

  it("following the recordings, reads the take where it is between its ticks", async () => {
    // One take on line 1; the lines after it have none.
    startQueue(ctxFor([line("l1", true), line("l2", false), line("l3", false)]), 0)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l1" })
    const take = el("l1")!
    take.tick(0.25)
    expect(getQueueProgress().programmeClock).toBe(true)
    expect(getQueueProgress().currentTime).toBeCloseTo(0.25, 5)
    // The player moves on; no tick yet. The published clock still says 0.25.
    take.currentTime = 0.73
    expect(getQueueProgress().currentTime).toBeCloseTo(0.25, 5)
    expect(queueLiveClockSec()).toBeCloseTo(0.73, 5)
    // …and it is the same clock the next tick publishes.
    take.tick(0.73)
    expect(queueLiveClockSec()).toBeCloseTo(getQueueProgress().currentTime, 5)
  })

  it("is null once paused: the head parks on the published clock", async () => {
    startQueue(ctxFor([line("l1", true), line("l2", false)]), 0)
    await settle()
    el("l1")!.tick(0.5)
    pauseQueue()
    await settle()
    expect(queueLiveClockSec()).toBeNull()
  })

  it("Play selected, following the recordings: the run's own clock is read live too, as a place in its line", async () => {
    // Lines 1 and 3 chosen (a snapshot run: its own programme, from 0).
    startQueue({ ...ctxFor([line("l1", true), line("l3", true)]), snapshot: true }, 0)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l1" })
    const take = el("l1")!
    take.tick(0.25)
    take.currentTime = 0.73 // between its ticks
    const place = queueLivePlace()
    expect(place?.sec).toBeCloseTo(0.73, 5)
    expect(place?.runLine?.cellId).toBe("l1")
    expect(place?.runLine?.sec).toBeCloseTo(0.73, 5)
    // The same clock the run publishes, and the same line.
    take.tick(0.73)
    expect(place?.sec).toBeCloseTo(getQueueProgress().currentTime, 5)
    expect(getQueueProgress().runLine?.cellId).toBe("l1")
  })
})
