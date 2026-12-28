// Question 151 (Sam, Nov 29): "for play selected, disregard the user's 'skip
// lines' preference and always play through silences." Following the
// recordings, Play selected plays every chosen line — one nobody has recorded
// in silence for its time — whatever "Skip lines with nothing to play" says.
// Play all keeps following the setting. A silent line lasts as long as the
// timeline draws it: its words at the FILE's reading pace (`paceLines`), not a
// pace learned from the chosen lines alone.
//
// The silence is held by a ticker, not an element, so these tests drive fake
// timers (as play-queue.silent-lines.test.ts does).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  getQueueProgress,
  getQueueState,
  setQueueTimingMode,
  startQueue,
  stopQueue,
  type PlayContext,
} from "./play-queue"
import { resetSkipSilentLinesPrefCacheForTests, setSkipSilentLinesPref } from "@/lib/store/skip-silent-lines-pref"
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
  preload = ""
  error = null
  src: string
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  ontimeupdate: (() => void) | null = null
  onloadedmetadata: (() => void) | null = null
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
  tick(t: number): void {
    this._t = t
    this.ontimeupdate?.()
  }
  addEventListener(type: string, fn: () => void): void {
    if (type === "canplay" || type === "seeked") queueMicrotask(() => fn())
  }
  removeEventListener(): void {}
}

/** A line of a book with no times; recorded = a take of `takeMs`. */
function bookLine(id: string, text: string, takeMs?: number): CellData {
  const takeId = `audio-${id}-1700000000-take.webm`
  return {
    id, fileId: "f1", original: text, translated: "", medium: "text",
    ...(takeMs != null ? { selectedAudioId: takeId } : {}),
    attachments:
      takeMs != null ? { [takeId]: { type: "audio", url: `http://audio.test/${id}.webm`, durationMs: takeMs } } : {},
  } as unknown as CellData
}

const session = { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"]
const playAll = (cells: CellData[]): PlayContext => ({ cells, projectId: "p1", session })
/** What Play selected hands the queue (SelectionBar): the chosen lines, and the file's. */
const selected = (cells: CellData[], file?: CellData[]): PlayContext => ({
  cells, projectId: "p1", session, snapshot: true, ...(file ? { paceLines: file } : {}),
})

const dubEl = (id: string): FakeAudio | undefined =>
  [...FakeAudio.instances].reverse().find((a) => a.src.includes(`/${id}.webm`))
const anythingSounding = (): boolean => FakeAudio.instances.some((a) => !a.paused)
const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const cellNow = (): string | null => {
  const st = getQueueState()
  return "cellId" in st ? (st.cellId ?? null) : null
}

// b1 recorded 2 s → [0, 2); b2 a stand-in (8 characters → the 1.5 s floor) → [2, 3.5); b3 recorded 3 s.
const book = () => [bookLine("b1", "b1 words", 2_000), bookLine("b2", "b2 words"), bookLine("b3", "b3 words", 3_000)]

beforeEach(() => {
  FakeAudio.instances = []
  vi.stubGlobal("Audio", FakeAudio)
  localStorage.removeItem("aq.skip-silent-lines.v1")
  resetSkipSilentLinesPrefCacheForTests()
  vi.useFakeTimers()
  setQueueTimingMode("audioFirst")
})
afterEach(() => {
  stopQueue()
  setQueueTimingMode("dubbing")
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.removeItem("aq.skip-silent-lines.v1")
  resetSkipSilentLinesPrefCacheForTests()
})

describe("Play selected ignores \"Skip lines with nothing to play\" (question 151)", () => {
  it.each([true, false])("Skip %s: a chosen unrecorded line between two recorded ones is played in silence for its time", async (skip) => {
    setSkipSilentLinesPref(skip)
    const lines = book()
    startQueue(selected(lines, lines), 0)
    await wait()
    dubEl("b1")!.tick(2)
    await wait()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
    expect(anythingSounding()).toBe(false)
    await wait(1_000)
    expect(cellNow(), "still on the silent line").toBe("b2")
    await wait(550)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b3" })
    expect(dubEl("b3")!.paused).toBe(false)
  })

  it("Skip on: a run of only unrecorded lines plays them one after another in silence, then stops", async () => {
    setSkipSilentLinesPref(true)
    const file = [...book(), bookLine("b4", "b4 words")]
    startQueue(selected([file[1], file[3]], file), 0)
    await wait()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
    await wait(1_550)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b4" })
    expect(anythingSounding()).toBe(false)
    await wait(1_600)
    expect(getQueueState().kind).toBe("idle")
  })

  it("Play all still follows the setting: Skip on, it steps over the unrecorded line", async () => {
    setSkipSilentLinesPref(true)
    startQueue(playAll(book()), 0)
    await wait()
    dubEl("b1")!.tick(2)
    await wait()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b3" })
  })
})

describe("a silent line under Play selected lasts as long as the timeline draws it (question 151)", () => {
  // Three recorded lines read 40 characters in 2 s each: the file's pace is
  // 20 characters a second. The unrecorded line has 80 characters: 4 s at the
  // file's pace; at the default pace (14 a second), about 5.7 s.
  const words = (n: number) => "w".repeat(n)
  const paced = () => [
    bookLine("r1", words(40), 2_000), bookLine("r2", words(40), 2_000), bookLine("r3", words(40), 2_000),
    bookLine("u4", words(80)),
  ]

  it("Play selected on the unrecorded line alone: 4 s, the length Play all gives it", async () => {
    const file = paced()
    startQueue(playAll(file), 0)
    await wait()
    // Under Play all the line sits after 6 s of takes and lasts 4 s.
    expect(getQueueProgress().duration).toBeCloseTo(10, 3)
    stopQueue()

    startQueue(selected([file[3]], file), 0)
    await wait()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "u4" })
    expect(getQueueProgress().duration, "the file's pace, not the default").toBeCloseTo(4, 3)
    await wait(3_950)
    expect(cellNow()).toBe("u4")
    await wait(100)
    expect(getQueueState().kind).toBe("idle")
  })

  it("without the file's lines, the chosen lines alone set the pace (the default here)", async () => {
    const file = paced()
    startQueue(selected([file[3]]), 0)
    await wait()
    expect(getQueueProgress().duration).toBeCloseTo(80 / 14, 2)
  })
})
