// Question 57: during Play selected, a click on the ruler, a scrub or a click
// on the timeline at a moment outside the chosen lines ends the selected-lines
// run and plays from there as ordinary Play — exactly what pressing Play at
// that moment does. A click inside a chosen line seeks within the run, as
// before. Lines 2, 5 and 10 of a file cut from one imported recording are
// chosen; line n is [5(n-1), 5n), so 15-20 s is line 4 and 20-25 s is line 5.
//
// It also fixes what a review found on dev: following the source, a click at
// 15 s (line 4) marked line 5 as playing while line 4's recording played on
// until 25 s.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  __currentPlayerForTests,
  getQueueState,
  pauseQueue,
  resumeQueue,
  seekQueueToTime,
  setQueueTimingMode,
  startQueue,
  stopQueue,
  type PlayContext,
} from "./play-queue"
import type { CellData } from "@/hooks/useCells"

const CLIP = "http://audio.test/imported.mp3" // direct URL → no token/network path
const SOURCE_ID = "audio-f1-1690000000-shared.mp3"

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
  everPlayed = false
  async play(): Promise<void> {
    this.paused = false
    this.everPlayed = true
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
/** What the timeline's Play hands the queue: the whole file. */
const playAll = (cells: CellData[]): PlayContext => ({ cells, projectId: "p1", session })

// (Merged with AQU-2501: following the recordings the original has a second
// player, made ready ahead at the next line's part; the master is the one
// sounding, else the one last played, else the last made.)
const master = (): FakeAudio => {
  const all = [...FakeAudio.instances].reverse().filter((a) => a.src === CLIP)
  return all.find((a) => !a.paused) ?? all.find((a) => a.everPlayed) ?? all[0]!
}
const at = (): { kind: string; cellId: string | null; sec: number } => {
  const st = getQueueState()
  return { kind: st.kind, cellId: "cellId" in st ? (st.cellId ?? null) : null, sec: master().currentTime }
}

/** The player the queue itself has the line on (not the one made ready
 *  ahead for the next line). (Merged with AQU-2501.) */
const active = (): FakeAudio | null => __currentPlayerForTests() as unknown as FakeAudio | null
/** Paused: the line marked, and where the queue's OWN player of the
 *  recording is paused (null when it is not that player, or not paused). */
const pausedAt = (): { kind: string; cellId: string | null; sec: number | null } => {
  const st = getQueueState()
  const cellId = "cellId" in st ? (st.cellId ?? null) : null
  const a = active()
  return { kind: st.kind, cellId, sec: a && a.src === CLIP && a.paused ? a.currentTime : null }
}

beforeEach(() => {
  FakeAudio.instances = []
  vi.stubGlobal("Audio", FakeAudio)
})
afterEach(() => {
  stopQueue()
  setQueueTimingMode("dubbing")
  vi.unstubAllGlobals()
})

/** Lines 2, 5 and 10 chosen and playing, from line 2's start. */
async function playSelected(): Promise<CellData[]> {
  const file = tiled()
  startQueue(selected(pick(file, ["s2", "s5", "s10"])), 0, true)
  await settle()
  return file
}

for (const mode of ["dubbing", "audioFirst"] as const) {
  const timing = mode === "dubbing" ? "following the source" : "following the recordings"
  describe(`Play selected, ${timing}: a seek outside the chosen lines plays from there as ordinary Play (question 57)`, () => {
    beforeEach(() => setQueueTimingMode(mode))

    it("playing: a seek inside line 4 plays line 4 from there, then 5, 6 and on — no longer only the chosen lines", async () => {
      const file = await playSelected()
      expect(at().cellId).toBe("s2")

      seekQueueToTime(17, { ordinary: playAll(file) })
      await settle()
      expect(at(), "line 4 is the line playing and the line marked").toEqual({ kind: "playing", cellId: "s4", sec: 17 })

      master().tick(20.01) // line 4's part is over
      await settle()
      expect(at().cellId).toBe("s5")
      expect(master().currentTime, "line 5 carries straight on from line 4").toBeCloseTo(20, 0)

      master().tick(25.01) // line 5's part is over
      await settle()
      expect(at().cellId, "ordinary Play goes on to line 6, not to line 10").toBe("s6")
      expect(master().currentTime).toBeCloseTo(25, 0)
    })

    it("playing: a seek inside line 5 stays in the selected run — after line 5 comes line 10", async () => {
      const file = await playSelected()
      seekQueueToTime(22, { ordinary: playAll(file) })
      await settle()
      expect(at()).toEqual({ kind: "playing", cellId: "s5", sec: 22 })

      master().tick(25.01)
      await settle()
      expect(at(), "still the selected run: on to line 10's start").toEqual({ kind: "playing", cellId: "s10", sec: 45 })
    })

    it("paused: a seek inside line 4 stays paused there; the next Play plays ordinarily", async () => {
      const file = await playSelected()
      pauseQueue()
      await settle()
      expect(at().kind).toBe("paused")

      seekQueueToTime(17, { ordinary: playAll(file) })
      await settle()
      expect(pausedAt(), "paused at the new moment, on line 4").toEqual({ kind: "paused", cellId: "s4", sec: 17 })
      const pausedPlayer = active()

      await resumeQueue()
      await settle()
      expect(at(), "resumed on line 4, from 17 s").toEqual({ kind: "playing", cellId: "s4", sec: 17 })
      expect(active(), "the player it paused is the one that resumed").toBe(pausedPlayer)
      expect(master()).toBe(pausedPlayer)

      master().tick(20.01)
      await settle()
      expect(at().cellId).toBe("s5")
      master().tick(25.01)
      await settle()
      expect(at().cellId, "ordinary Play: line 6 after line 5").toBe("s6")
    })

    it("paused: a seek inside line 5 stays paused in the selected run", async () => {
      const file = await playSelected()
      pauseQueue()
      await settle()
      seekQueueToTime(22, { ordinary: playAll(file) })
      await settle()
      expect(pausedAt()).toEqual({ kind: "paused", cellId: "s5", sec: 22 })

      await resumeQueue()
      await settle()
      expect(at(), "resumed on line 5, from 22 s").toEqual({ kind: "playing", cellId: "s5", sec: 22 })
      master().tick(25.01)
      await settle()
      expect(at(), "still the selected run").toEqual({ kind: "playing", cellId: "s10", sec: 45 })
    })
  })

  describe(`Play all, ${timing}: a seek is unchanged`, () => {
    beforeEach(() => setQueueTimingMode(mode))

    it("a seek inside line 4 plays line 4 from there, then line 5", async () => {
      const file = tiled()
      startQueue(playAll(file), 0, true)
      await settle()
      seekQueueToTime(17, { ordinary: playAll(file) })
      await settle()
      expect(at()).toEqual({ kind: "playing", cellId: "s4", sec: 17 })
      master().tick(20.01)
      await settle()
      expect(at().cellId).toBe("s5")
    })
  })
}

describe("Play selected, following the source: a seek that comes without the timeline's lines (review note 1)", () => {
  it("a moment before a chosen line's start goes to that line's start — line 5 is never marked while line 4 plays", async () => {
    await playSelected()
    seekQueueToTime(17) // inside line 4, no `ordinary`: the run cannot hand over to ordinary Play
    await settle()
    expect(at()).toEqual({ kind: "playing", cellId: "s5", sec: 20 })
  })

  it("a moment inside a chosen line still seeks there", async () => {
    await playSelected()
    seekQueueToTime(22)
    await settle()
    expect(at()).toEqual({ kind: "playing", cellId: "s5", sec: 22 })
  })
})

describe("Play selected, following the recordings: a click past the file's last line (review note 2)", () => {
  beforeEach(() => setQueueTimingMode("audioFirst"))

  it("the file's last line is not chosen: ordinary Play there, on line 10", async () => {
    const file = tiled()
    startQueue(selected(pick(file, ["s2", "s5", "s8"])), 0, true)
    await settle()
    seekQueueToTime(55, { ordinary: playAll(file) }) // past the file's end (50 s)
    await settle()
    expect(at().cellId, "ordinary Play's last line, not line 8's last moment").toBe("s10")
    expect(master().currentTime).toBeCloseTo(50, 1)
  })

  it("the file's last line is chosen: the run lands on its last moment", async () => {
    const file = await playSelected()
    seekQueueToTime(55, { ordinary: playAll(file) })
    await settle()
    expect(at().cellId).toBe("s10")
    expect(master().currentTime).toBeCloseTo(50, 1)
  })
})
