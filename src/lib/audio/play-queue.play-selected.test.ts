// AQU-2579: "Play selected" plays only the chosen lines. Lines 2, 5 and 10 of
// a file cut from one imported recording are selected: after line 2 the
// recording jumps to line 5's part, then to line 10's — it never plays on
// through lines 3-4 and 6-9 with line 5 showing as playing. Play all on a file
// with gaps still plays the gap audio through (no seek), and two neighbouring
// chosen lines still carry straight on.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  getQueueState,
  planAdvance,
  setQueueTimingMode,
  skipBack,
  startQueue,
  stopQueue,
  type PlayContext,
} from "./play-queue"
import type { CellData } from "@/hooks/useCells"

const CLIP = "http://audio.test/imported.mp3" // direct URL → no token/network path
const SOURCE_ID = "audio-f1-1690000000-shared.mp3"

class FakeAudio {
  static instances: FakeAudio[] = []
  /** Every engine write to currentTime (a seek); tick() bypasses it. */
  seekLog: number[] = []
  private _t = 0
  get currentTime(): number {
    return this._t
  }
  set currentTime(v: number) {
    this.seekLog.push(v)
    this._t = v
  }
  duration = 600
  paused = true
  ended = false
  muted = false
  volume = 1
  playbackRate = 1
  readyState = 4
  src: string
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  ontimeupdate: (() => void) | null = null
  onloadedmetadata: (() => void) | null = null
  ondurationchange: (() => void) | null = null
  oncanplay: (() => void) | null = null
  onplay: (() => void) | null = null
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
  /** The element's own playback progress — not a seek. */
  tick(t: number): void {
    this._t = t
    this.ontimeupdate?.()
  }
  addEventListener(type: string, fn: () => void): void {
    if (type === "canplay" || type === "seeked") queueMicrotask(fn)
  }
  removeEventListener(): void {}
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
}

/** A line of the imported recording: its part of the one shared clip. Its
 *  words read in exactly its span, so following the recordings it lasts as
 *  long as its part (AQU-2204 stand-in length). */
function section(id: string, start: number, end: number): CellData {
  return {
    id, fileId: "f1", original: "x".repeat(Math.round((end - start) * 14)), translated: "",
    medium: "media", startTime: start, endTime: end,
    attachments: { [SOURCE_ID]: { type: "audio", url: CLIP } },
  } as unknown as CellData
}
/** Ten lines, 5 s each, tiled end to end: line n is [5(n-1), 5n). */
const tiled = () => Array.from({ length: 10 }, (_, i) => section(`s${i + 1}`, i * 5, i * 5 + 5))
const pick = (all: CellData[], ids: string[]) => all.filter((c) => ids.includes(c.id))

const session = { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"]
/** What Play selected hands the queue (SelectionBar). */
const selected = (cells: CellData[]): PlayContext => ({ cells, projectId: "p1", session, snapshot: true })
/** What Play all hands the queue. */
const playAll = (cells: CellData[]): PlayContext => ({ cells, projectId: "p1", session })

// (Merged with AQU-2501: following the recordings the original has a second
// player, made ready ahead at the next line's part; the one sounding is the
// master, else the last made.)
const master = (): FakeAudio => {
  const all = [...FakeAudio.instances].reverse().filter((a) => a.src === CLIP)
  return all.find((a) => !a.paused) ?? all[0]!
}
const at = (): { cellId: string | null; sec: number } => {
  const st = getQueueState()
  return { cellId: "cellId" in st ? (st.cellId ?? null) : null, sec: master().currentTime }
}

beforeEach(() => {
  FakeAudio.instances = []
  vi.stubGlobal("Audio", FakeAudio)
})
afterEach(() => {
  stopQueue()
  setQueueTimingMode("dubbing")
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Fake timers: let the queue's awaits and zero-delay timers run. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(0)
}

describe("Play selected, following the source (AQU-2579)", () => {
  it("lines 2, 5 and 10: only their parts are heard — the recording jumps to 5's start, then 10's", async () => {
    startQueue(selected(pick(tiled(), ["s2", "s5", "s10"])), 0, true)
    await settle()
    expect(at()).toEqual({ cellId: "s2", sec: 5 })

    master().tick(10.01) // line 2's part is over
    await settle()
    expect(at(), "line 5 plays from its own start, not from 10 s (line 3)").toEqual({ cellId: "s5", sec: 20 })

    master().tick(25.01) // line 5's part is over
    await settle()
    expect(at(), "line 10 plays from its own start, not from 25 s (line 6)").toEqual({ cellId: "s10", sec: 45 })

    master().tick(50.01)
    await settle()
    expect(getQueueState().kind).toBe("idle")
  })

  it("two neighbouring chosen lines carry straight on — no seek", async () => {
    startQueue(selected(pick(tiled(), ["s2", "s3"])), 0, true)
    await settle()
    const seeks = master().seekLog.length
    master().tick(10.01)
    await settle()
    expect(at()).toEqual({ cellId: "s3", sec: 10.01 })
    expect(master().seekLog.length).toBe(seeks)
  })

  it("two neighbouring chosen lines with a small gap (inside the 0.35 s tolerance) carry straight on", async () => {
    const cells = [section("a", 0, 5), section("b", 5.2, 10)]
    startQueue(selected(cells), 0, true)
    await settle()
    const seeks = master().seekLog.length
    master().tick(5.01)
    await settle()
    expect(at()).toEqual({ cellId: "b", sec: 5.01 })
    expect(master().seekLog.length).toBe(seeks)
  })
})

describe("Play selected, following the source: each jump is on time (AQU-2579 review)", () => {
  // A browser's timeupdate comes about every 250 ms. If the jump waited for
  // it, up to a quarter second of the line in between would be heard first.
  it("the move to line 5 happens at line 2's end, before any of line 3 plays; the run stops at line 10's end", async () => {
    vi.useFakeTimers()
    startQueue(selected(pick(tiled(), ["s2", "s5", "s10"])), 0, true)
    await flush()
    expect(at()).toEqual({ cellId: "s2", sec: 5 })

    master().tick(7) // a timeupdate in the middle of line 2
    await vi.advanceTimersByTimeAsync(2_990)
    expect(at().cellId, "still line 2 just before its end").toBe("s2")
    await vi.advanceTimersByTimeAsync(10) // exactly line 2's end, no timeupdate
    expect(at(), "nothing of line 3 (10 s on) played: the jump lands at line 2's end").toEqual({ cellId: "s5", sec: 20 })

    master().tick(22)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(at()).toEqual({ cellId: "s10", sec: 45 })

    master().tick(47)
    await vi.advanceTimersByTimeAsync(3_000) // line 10's end
    expect(getQueueState().kind, "the last chosen line stops exactly at its end").toBe("idle")
  })

  it("a skip back in the last instant of a line re-aims the timer at the new line's end — the run does not jump on", async () => {
    vi.useFakeTimers()
    startQueue(selected(pick(tiled(), ["s2", "s5", "s10"])), 0, true)
    await flush()
    master().tick(7) // a timeupdate in the middle of line 2
    await vi.advanceTimersByTimeAsync(3_000) // line 2's end: on to line 5
    expect(at()).toEqual({ cellId: "s5", sec: 20 })
    master().tick(24.95) // line 5's last instant; the timer is aimed at 25 s
    // (Merged with Previous as Spotify does it, Sam Nov 30): the first press
    // starts line 5 again, the second, at once, goes back to line 2 — on the
    // same recording, before any timeupdate.
    skipBack()
    skipBack()
    await flush()
    expect(at()).toEqual({ cellId: "s2", sec: 5 })
    await vi.advanceTimersByTimeAsync(100) // past where line 5's timer was aimed
    expect(at(), "line 2 still playing, not treated as over").toEqual({ cellId: "s2", sec: 5 })
    master().tick(7)
    await vi.advanceTimersByTimeAsync(3_000) // line 2's own end
    expect(at()).toEqual({ cellId: "s5", sec: 20 })
  })
})

describe("Play all, following the source — unchanged", () => {
  it("sets no edge timer: the recording plays straight through each boundary and the next line is adopted on the timeupdate", async () => {
    vi.useFakeTimers()
    startQueue(playAll(tiled()), 0, true)
    await flush()
    const seeks = master().seekLog.length
    master().tick(3)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(at().cellId, "no timer moves Play all on").toBe("s1")
    master().tick(5.2)
    await flush()
    expect(at()).toEqual({ cellId: "s2", sec: 5.2 })
    expect(master().seekLog.length).toBe(seeks)
  })

  it("on a file with gaps the gap audio plays through: the next line is adopted with no seek", async () => {
    // A pre-tiling import: 1 s of recording between each line and the next.
    const gappy = Array.from({ length: 4 }, (_, i) => section(`g${i + 1}`, i * 5, i * 5 + 4))
    startQueue(playAll(gappy), 0, true)
    await settle()
    const seeks = master().seekLog.length
    master().tick(4.01)
    await settle()
    expect(at()).toEqual({ cellId: "g2", sec: 4.01 })
    master().tick(9.01)
    await settle()
    expect(at()).toEqual({ cellId: "g3", sec: 9.01 })
    expect(master().seekLog.length).toBe(seeks)
  })
})

describe("Play selected, following the recordings — unchanged", () => {
  it("lines 2, 5 and 10: the recording moves to 5's start, then 10's", async () => {
    setQueueTimingMode("audioFirst")
    startQueue(selected(pick(tiled(), ["s2", "s5", "s10"])), 0, true)
    await settle()
    expect(at()).toEqual({ cellId: "s2", sec: 5 })

    master().tick(10.01)
    await settle()
    expect(at()).toEqual({ cellId: "s5", sec: 20 })

    master().tick(25.01)
    await settle()
    expect(at()).toEqual({ cellId: "s10", sec: 45 })
  })
})

describe("planAdvance — a selected-lines run plays only its lines", () => {
  const lines = [section("p2", 5, 10), section("p5", 20, 25)]
  it("the next chosen line further on: seek to its start", () => {
    expect(planAdvance(lines, 0, CLIP, 10.01, undefined, true)).toEqual({ kind: "seamless", index: 1, seekTo: 20 })
  })
  it("Play all over the same gap: plays straight on (gap audio heard)", () => {
    expect(planAdvance(lines, 0, CLIP, 10.01)).toEqual({ kind: "seamless", index: 1 })
  })
  it("a neighbour within the 0.35 s tolerance: straight on, either way", () => {
    const near = [section("a", 0, 5), section("b", 5.2, 10)]
    expect(planAdvance(near, 0, CLIP, 5.01, undefined, true)).toEqual({ kind: "seamless", index: 1 })
    expect(planAdvance(near, 0, CLIP, 5.01)).toEqual({ kind: "seamless", index: 1 })
  })
})
