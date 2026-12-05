// AQU-2503 (merge with dev, Nov 13): "Play selected" (AQU-2123) and hidden
// lines. Play selected plays only the chosen lines, as a `snapshot` run, and
// stops after the last one. A line hidden or removed while it runs goes as it
// goes from a Play all run: it is never heard, the line playing moves on to
// the next line of the range, and the range still stops at its end — it never
// widens to the whole file, whatever the bottom strip hands the queue.
//
// From the merge review's probes (_scratch-keep/review-1109/hidden-lines-pr,
// merge-review.md): P1, P2, P7 and P8 held on the merge; P3, P4, P6, P9 and
// P10 did not, because everything that tracks gone lines skipped a snapshot.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./upload", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  probeCellAudioPresent: async () => "unknown",
  getCellAudioStreamUrl: async () => null,
  // A take's bytes name it (the stand-in decodes them back to its line); a
  // "lost" take is gone from the store (a 404).
  fetchCellAudio: async (args: { audioId: string }) => {
    if (args.audioId.includes("-lost")) throw Object.assign(new Error("audio not found (404): gone"), { status: 404 })
    return new TextEncoder().encode(args.audioId)
  },
}))
vi.mock("./bytes-cache", () => ({
  audioCacheGet: async () => null,
  audioCachePut: async () => undefined,
}))

import {
  getDubDebugSnapshot,
  getMissingClipCells,
  getQueueState,
  hasPlayableAudio,
  onQueueRanOut,
  resetMissingClipsForTests,
  setQueueAudibility,
  setQueueTimingMode,
  skipForward,
  startQueue,
  stopQueue,
  updateQueueCells,
  setQueueLinesGone,
  type PlayContext,
  type RanOut,
} from "./play-queue"
import type { CellData } from "@/hooks/useCells"
import { carryPlayAllOn } from "@/lib/timeline/chapter-pick"
import { advanceQueueAudioClock, heardQueueSources, OnQueueClock, queueAudioNow, queueSources, withQueueAudioContext } from "./__fixtures__/queue-audio-context"

// The app's own takes play from memory, on the stand-in's audio clock.
withQueueAudioContext({
  decode: (bytes) => ({ duration: 2, line: /audio-([a-z0-9]+)-/.exec(new TextDecoder().decode(bytes))?.[1] ?? "" }),
})

class FakeAudio {
  /** It plays on the stand-in's audio clock (the fixture). */
  readonly onClock = new OnQueueClock()
  static instances: FakeAudio[] = []
  src: string
  paused = true
  ended = false
  muted = false
  volume = 1
  playbackRate = 1
  currentTime = 0
  duration = 600
  readyState = 4
  preload = ""
  error = null
  onended: null | (() => void) = null
  onerror: null | (() => void) = null
  ontimeupdate: null | (() => void) = null
  onloadedmetadata: null | (() => void) = null
  ondurationchange: null | (() => void) = null
  onpause: null | (() => void) = null
  onplay: null | (() => void) = null
  onplaying: null | (() => void) = null
  oncanplay: null | (() => void) = null
  constructor(src = "") {
    this.src = src
    FakeAudio.instances.push(this)
  }
  /** Did it ever play? */
  played = false
  play(): Promise<void> {
    this.paused = false
    this.played = true
    this.onClock.played(this.currentTime)
    this.onplay?.()
    return Promise.resolve()
  }
  pause(): void {
    this.paused = true
    this.onpause?.()
  }
  addEventListener(type: string, fn: () => void): void {
    if (type === "canplay" || type === "seeked") queueMicrotask(fn)
  }
  removeEventListener(): void {}
  tick(t: number): void {
    this.onClock.ticked(t, !this.paused)
    this.currentTime = t
    this.ontimeupdate?.()
  }
}

/** What the workspace publishes: these lines are gone from their file. */
const goneLines = (ids: readonly string[]) => ({ id }: { id: string }) => ids.includes(id)
const settle = async (): Promise<void> => {
  for (let r = 0; r < 4; r++) {
    for (let i = 0; i < 8; i++) await Promise.resolve()
    await new Promise((res) => setTimeout(res, 0))
  }
}
/** Let the audio clock run `sec` seconds. */
async function run(sec: number): Promise<void> {
  for (let left = sec; left > 1e-9; left -= 0.05) {
    advanceQueueAudioClock(Math.min(0.05, left))
    await new Promise((r) => setTimeout(r, 2))
  }
  await new Promise((r) => setTimeout(r, 70))
  await settle()
}
/** Run on until the run ends (at most about ten seconds of real time). */
async function untilIdle(): Promise<void> {
  for (let i = 0; i < 120 && getQueueState().kind !== "idle"; i++) await run(0.25)
}
/** Wait for line `id`'s take to be handed to the mixer. */
async function opened(id: string): Promise<void> {
  for (let i = 0; i < 60 && heardQueueSources(id).length === 0; i++) await settle()
}
/** What Play selected starts: the chosen lines, as a snapshot run. */
const rangeOf = (cells: CellData[]): PlayContext => ({
  cells, projectId: "p1", session: { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"], snapshot: true,
})
/** Did line `id`'s take sound (from memory)? */
const heard = (id: string) => heardQueueSources(id).length > 0
/** Line `id`'s take sounding now. */
const soundingNow = (id: string): unknown[] => {
  const now = queueAudioNow()
  return queueSources.filter((s) => s.buffer?.line === id && s.started != null && s.started.when <= now + 0.02 &&
    (s.stopsAt == null || s.stopsAt > now) && now < s.started.when + s.started.duration)
}
const hidden = (cell: CellData): CellData => ({ ...cell, hidden: true }) as CellData

const CLIP = "http://audio.test/clip.mp3"
const SOURCE_ID = "audio-f1-1690000000-shared.mp3"

/** A line with a 2s take, one of the app's own clips (memory); `source` gives
 *  it a section of an imported recording. */
function line(id: string, start: number, end: number, opts: { source?: boolean } = {}): CellData {
  const takeId = `audio-${id}-1700000000-take.wav`
  return {
    id, fileId: "f1", original: "", translated: "", medium: "media",
    startTime: start, endTime: end,
    selectedAudioId: takeId,
    attachments: {
      [takeId]: { type: "audio", url: `frontier-audio://${takeId}`, durationMs: 2000 },
      ...(opts.source ? { [SOURCE_ID]: { type: "audio", url: CLIP } } : {}),
    },
  } as unknown as CellData
}

/** The imported recording's player. */
const master = () => FakeAudio.instances.find((a) => a.src === CLIP)!

/** Every run that ran out, as the workspace hears it. */
let ranOut: { ctx: PlayContext; ran: RanOut }[] = []
let offRanOut: () => void = () => {}

beforeEach(() => {
  setQueueLinesGone(() => false)
  FakeAudio.instances = []
  vi.stubGlobal("Audio", FakeAudio)
  setQueueAudibility({ source: true, target: true })
  ranOut = []
  offRanOut = onQueueRanOut((ctx, ran) => { ranOut.push({ ctx, ran }) })
})
afterEach(() => {
  offRanOut()
  stopQueue()
  setQueueLinesGone(() => false)
  setQueueTimingMode("dubbing")
  vi.unstubAllGlobals()
})

// Ten lines, 4 s apart in the file; each a 2 s take of its own (memory).
const book = () => Array.from({ length: 10 }, (_, i) => line(`v${i + 1}`, i * 4, i * 4 + 4))
const pick = (all: CellData[], ids: string[]) => all.filter((c) => ids.includes(c.id))
/** The bottom strip keeps the queue's lines fresh: it hands it the whole
 *  file, less the lines the workspace no longer shows. */
const stripHands = (all: CellData[], gone: string[]) => updateQueueCells(all.filter((c) => !gone.includes(c.id)))
/** The book open in the workspace: chapter 1 is v1..v5, chapter 2 v6..v10. */
const openBook = (all: CellData[]) => ({
  fileId: "f1",
  chapters: [{ key: "1", cellIds: ["v1", "v2", "v3", "v4", "v5"] }, { key: "2", cellIds: ["v6", "v7", "v8", "v9", "v10"] }],
  cells: all,
})

describe("Play selected, following the recordings", () => {
  beforeEach(() => setQueueTimingMode("audioFirst"))

  it("lines 2, 5 and 10 play back to back, on time, and the run stops after line 10 (P1)", async () => {
    const all = book()
    startQueue(rangeOf(pick(all, ["v2", "v5", "v10"])), 0, true)
    await opened("v2")
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
    const t2 = heardQueueSources("v2")[0].started!.when
    await run(2.1)
    await opened("v5")
    await run(2.1)
    await opened("v10")
    await run(2.5)
    for (const between of ["v1", "v3", "v4", "v6", "v7", "v8", "v9"]) expect(heard(between), between).toBe(false)
    const t5 = heardQueueSources("v5")[0].started!.when
    const t10 = heardQueueSources("v10")[0].started!.when
    expect(t5 - t2).toBeCloseTo(2, 2)
    expect(t10 - t5).toBeCloseTo(2, 2)
    expect(getQueueState().kind).toBe("idle")
  })

  it("a hidden line inside the selection is not heard, and its time is skipped (P2)", async () => {
    const all = book()
    startQueue(rangeOf([all[1], hidden(all[4]), all[9]]), 0, true)
    await opened("v2")
    const t2 = heardQueueSources("v2")[0].started!.when
    await run(2.1)
    await opened("v10")
    await run(2.5)
    expect(heard("v5")).toBe(false)
    expect(heardQueueSources("v10")[0].started!.when - t2).toBeCloseTo(2, 2)
  })

  it("line 5 hidden while line 2 plays is not heard later in the range (P3)", async () => {
    const all = book()
    startQueue(rangeOf(pick(all, ["v2", "v5", "v10"])), 0, true)
    await opened("v2")
    // What the app does: the strip hands the file's lines without v5, and the
    // workspace publishes v5 gone.
    stripHands(all, ["v5"])
    setQueueLinesGone(goneLines(["v5"]))
    await settle()
    await run(2.1)
    await settle()
    await run(2.1)
    await settle()
    expect(heard("v5"), "hidden v5 heard").toBe(false)
    expect(heard("v10")).toBe(true)
  })

  it("line 2 hidden while it plays: Play moves on to line 5 at once (P4)", async () => {
    const all = book()
    startQueue(rangeOf(pick(all, ["v2", "v5", "v10"])), 0, true)
    await opened("v2")
    await run(0.3)
    stripHands(all, ["v2"])
    setQueueLinesGone(goneLines(["v2"]))
    await settle()
    expect(getQueueState(), "state right after hiding the playing line").toMatchObject({ cellId: "v5" })
    expect(soundingNow("v2")).toHaveLength(0)
  })

  it("a line hidden and shown again before Play reaches it is heard", async () => {
    const all = book()
    startQueue(rangeOf(pick(all, ["v2", "v5", "v10"])), 0, true)
    await opened("v2")
    stripHands(all, ["v5"])
    setQueueLinesGone(goneLines(["v5"]))
    await settle()
    stripHands(all, [])
    setQueueLinesGone(goneLines([]))
    await settle()
    await run(2.1)
    await opened("v5")
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v5" })
    expect(heard("v5")).toBe(true)
  })

  it("never widens: after a hide, and with the whole file handed in, the run is the chosen lines left, then it stops", async () => {
    const all = book()
    startQueue(rangeOf(pick(all, ["v2", "v5", "v10"])), 0, true)
    await opened("v2")
    stripHands(all, ["v5"])
    setQueueLinesGone(goneLines(["v5"]))
    await settle()
    // The strip again, with every line of the file.
    stripHands(all, ["v5"])
    await settle()
    await run(2.1)
    await opened("v10")
    await run(2.5)
    for (const other of ["v1", "v3", "v4", "v5", "v6", "v7", "v8", "v9"]) expect(heard(other), other).toBe(false)
    expect(heard("v10")).toBe(true)
    expect(getQueueState().kind).toBe("idle")
    expect(ranOut).toHaveLength(1)
    expect(ranOut[0].ctx.snapshot).toBe(true)
    expect(ranOut[0].ctx.cells.map((c) => c.id)).toEqual(["v2", "v10"])
    // …and Play all does not carry a range on into the next chapter.
    expect(carryPlayAllOn(openBook(all), ranOut[0].ctx, ranOut[0].ran)).toBeNull()
  })

  it("one line chosen, hidden while it plays: the run stops, nothing sounds, and no chapter starts", async () => {
    const all = book()
    startQueue(rangeOf([all[1]]), 0, true)
    await opened("v2")
    await run(0.3)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
    stripHands(all, ["v2"])
    setQueueLinesGone(goneLines(["v2"]))
    await settle()
    expect(getQueueState().kind).toBe("idle")
    expect(soundingNow("v2")).toHaveLength(0)
    expect(ranOut).toHaveLength(1)
    expect(ranOut[0].ctx.snapshot).toBe(true)
    expect(carryPlayAllOn(openBook(all), ranOut[0].ctx, ranOut[0].ran)).toBeNull()
    await run(3)
    expect(getQueueState().kind).toBe("idle")
    for (const other of ["v1", "v3", "v6"]) expect(heard(other), other).toBe(false)
  })
})

describe("Play selected, following the source (one recording under the lines)", () => {
  const sections = () => Array.from({ length: 10 }, (_, i) => line(`s${i + 1}`, i * 5, i * 5 + 5, { source: true }))

  it("line 5 hidden while line 2 plays: its take is not heard when the recording gets there (P6)", async () => {
    const all = sections()
    startQueue(rangeOf(pick(all, ["s2", "s5", "s10"])), 0, true)
    await settle()
    master().onloadedmetadata?.()
    master().tick(5.01)
    await settle()
    stripHands(all, ["s5"])
    setQueueLinesGone(goneLines(["s5"]))
    await settle()
    master().tick(10.01)
    await settle()
    master().tick(20.01)
    await settle()
    master().tick(21)
    await settle()
    expect(heard("s5"), "hidden s5's take heard").toBe(false)
  })

  it("line 2 hidden while it plays: Play moves on to line 5, within the range (P9)", async () => {
    const all = sections()
    startQueue(rangeOf(pick(all, ["s2", "s5", "s10"])), 0, true)
    await settle()
    master().onloadedmetadata?.()
    master().tick(5.01)
    await settle()
    master().tick(6)
    await settle()
    stripHands(all, ["s2"])
    setQueueLinesGone(goneLines(["s2"]))
    await settle()
    expect(getQueueState(), "state right after hiding the playing line").toMatchObject({ cellId: "s5" })
  })

  // Where the recording stands after line 2 is not asserted here: a range
  // with gaps plays the recording on through them, following the source (the
  // review's P5, already on dev, its own fix).
  it("a hidden line inside the selection is not the line playing, and its take is not heard (P10)", async () => {
    const all = sections()
    setQueueLinesGone(goneLines(["s5"])) // the workspace has already said so
    startQueue(rangeOf([all[1], hidden(all[4]), all[9]]), 0, true)
    await settle()
    master().onloadedmetadata?.()
    stripHands(all, ["s5"]) // the strip, as the run goes to playing
    await settle()
    master().tick(5.01)
    await settle()
    master().tick(10.01)
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "s10" })
    master().tick(20.01)
    await settle()
    master().tick(21)
    await settle()
    expect(heard("s5"), "hidden s5's take heard").toBe(false)
  })

  it("never widens: after a hide, and with the whole file handed in, Next goes to the next chosen line left, then stops", async () => {
    const all = sections()
    startQueue(rangeOf(pick(all, ["s2", "s5", "s10"])), 0, true)
    await settle()
    master().onloadedmetadata?.()
    master().tick(5.01)
    await settle()
    stripHands(all, ["s5"])
    setQueueLinesGone(goneLines(["s5"]))
    await settle()
    stripHands(all, ["s5"])
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "s2" })
    skipForward()
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "s10" })
    skipForward()
    await settle()
    expect(getQueueState().kind).toBe("idle")
  })

  it("one line chosen, hidden while it plays: the run stops, the recording stops, and no chapter starts", async () => {
    const all = sections()
    startQueue(rangeOf([all[1]]), 0, true)
    await settle()
    master().onloadedmetadata?.()
    master().tick(5.01)
    await settle()
    master().tick(6)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s2" })
    stripHands(all, ["s2"])
    setQueueLinesGone(goneLines(["s2"]))
    await settle()
    expect(getQueueState().kind).toBe("idle")
    expect(FakeAudio.instances.filter((a) => !a.paused && a.src !== "")).toHaveLength(0)
    expect(soundingNow("s2")).toHaveLength(0)
    expect(ranOut).toHaveLength(1)
    expect(ranOut[0].ctx.snapshot).toBe(true)
    const openSections = { fileId: "f1", chapters: [{ key: "1", cellIds: ["s1", "s2", "s3"] }, { key: "2", cellIds: ["s4", "s5"] }], cells: all }
    expect(carryPlayAllOn(openSections, ranOut[0].ctx, ranOut[0].ran)).toBeNull()
    await settle()
    expect(getQueueState().kind).toBe("idle")
  })
})

// Play selected follows Play all's rule for the lines it was handed: each
// chosen line is the fresh copy the strip hands in — a take re-recorded,
// deleted or dragged mid-run is heard as it is now — and the run stays its
// own chosen lines.
describe("Play selected takes the chosen lines' fresh copies", () => {
  // A take that arrives mid-run plays on a player, from its bytes: which
  // player is which take is read back from the bytes it was made from.
  const made: { url: string; blob: Blob }[] = []
  beforeEach(() => {
    made.length = 0
    const create = URL.createObjectURL.bind(URL)
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
      const url = create(blob)
      if (blob instanceof Blob) made.push({ url, blob })
      return url
    })
  })
  afterEach(() => vi.restoreAllMocks())
  /** The players of take `audioId`. */
  async function playersOf(audioId: string): Promise<FakeAudio[]> {
    const urls: string[] = []
    for (const m of made) if ((await m.blob.text()).includes(audioId)) urls.push(m.url)
    return FakeAudio.instances.filter((a) => urls.includes(a.src))
  }
  /** Was line `line`'s new take (`retake`) heard, from memory or on a player? */
  const heardNew = async (line: string) => heard(`${line}n`) || (await playersOf(`audio-${line}n-`)).some((a) => a.played)

  /** Line `c` re-recorded: a new take replaces its old one. */
  const retake = (c: CellData): CellData => {
    const id = `audio-${c.id}n-1800000000-new.wav`
    return { ...c, selectedAudioId: id, attachments: { [id]: { type: "audio", url: `frontier-audio://${id}`, durationMs: 2000 } } } as unknown as CellData
  }

  it("following the recordings, line 5 re-recorded while line 2 plays: the new take is heard, not the old", async () => {
    setQueueTimingMode("audioFirst")
    const all = book()
    startQueue(rangeOf(pick(all, ["v2", "v5", "v10"])), 0, true)
    await opened("v2")
    updateQueueCells(all.map((c) => (c.id === "v5" ? retake(c) : c)))
    await settle()
    await run(2.1)
    await run(0.3)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v5" })
    expect(await heardNew("v5"), "the new take").toBe(true)
    expect(heard("v5"), "the old take").toBe(false)
  })

  it("following the recordings, line 5's take deleted while line 2 plays: it is not heard, and the range plays on to line 10", async () => {
    setQueueTimingMode("audioFirst")
    const all = book()
    startQueue(rangeOf(pick(all, ["v2", "v5", "v10"])), 0, true)
    await opened("v2")
    updateQueueCells(all.map((c) => (c.id === "v5" ? ({ ...c, selectedAudioId: undefined, attachments: {} } as unknown as CellData) : c)))
    await settle()
    await run(2.1)
    // (Merged with question 151, Sam Nov 29: Play selected plays a chosen line
    // with nothing to hear in silence, for as long as the timeline draws it,
    // whatever "Skip lines with nothing to play" says.) Line 5, its take
    // gone, is that silence; then line 10, to the run's end.
    // (A held silence runs on the page's own timers, not the stand-in's
    // audio clock: it is waited out in real time.)
    await untilIdle()
    expect(heard("v5"), "the deleted take").toBe(false)
    expect(heard("v10")).toBe(true)
    for (const other of ["v1", "v3", "v4", "v6", "v7", "v8", "v9"]) expect(heard(other), other).toBe(false)
    expect(getQueueState().kind).toBe("idle")
  }, 15_000)

  it("following the source, a chip dragged while its take waits to start moves that start (a take on a player)", async () => {
    // Line 5 (20 s to 25 s) has a take on a player, placed 1 s into the line.
    const takeId = "audio-s5-1700000000-take.wav"
    const all = Array.from({ length: 10 }, (_, i) => line(`s${i + 1}`, i * 5, i * 5 + 5, { source: true }))
    const placed = (offsetMs: number): CellData => ({
      ...all[4],
      attachments: {
        [takeId]: { type: "audio", url: "http://audio.test/take-s5.wav", durationMs: 2000, targetOffsetMs: offsetMs },
        [SOURCE_ID]: { type: "audio", url: CLIP },
      },
    }) as unknown as CellData
    all[4] = placed(1000)
    startQueue(rangeOf([all[4]]), 0, true)
    await settle()
    master().onloadedmetadata?.()
    master().tick(20.2)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s5" })
    expect(getDubDebugSnapshot().pendingDub).toMatchObject({ cellId: "s5" })
    expect(getDubDebugSnapshot().pendingDub!.dueSec).toBeCloseTo(21, 2)
    // The chip is dragged 2 s later; the strip hands the file in.
    updateQueueCells(all.map((c) => (c.id === "s5" ? placed(3000) : c)))
    await settle()
    expect(getDubDebugSnapshot().pendingDub!.dueSec).toBeCloseTo(23, 2)
  })

  it("the fresh copies never widen the range: a line outside it, changed, is still not played", async () => {
    setQueueTimingMode("audioFirst")
    const all = book()
    startQueue(rangeOf(pick(all, ["v2", "v5"])), 0, true)
    await opened("v2")
    updateQueueCells(all.map((c) => (c.id === "v3" || c.id === "v5" ? retake(c) : c)))
    await settle()
    await run(2.1)
    await run(0.3)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v5" })
    expect(await heardNew("v5")).toBe(true)
    expect(heard("v5")).toBe(false)
    // Line 5's time past its new take is held in silence, on the page's own
    // timers (not the stand-in's audio clock): waited out in real time.
    await untilIdle()
    expect(getQueueState().kind).toBe("idle")
    expect(made.length, "only line 5's new take was made into a player").toBe(1)
    expect(heard("v3")).toBe(false)
    expect(ranOut[0].ctx.cells.map((c) => c.id)).toEqual(["v2", "v5"])
  }, 15_000)
})

// The timeline's missing-clip mark on a line is checked against the file's
// lines the strip hands the queue — not the range's — so Play selected leaves
// the mark on a line outside its range.
describe("Play selected and the missing-clip marks", () => {
  afterEach(() => resetMissingClipsForTests())

  it("a line outside the range keeps its missing-clip mark while the range plays", async () => {
    const all = Array.from({ length: 6 }, (_, i) => line(`s${i + 1}`, i * 5, i * 5 + 5, { source: true }))
    const lostId = "audio-s3-1700000000-lost.wav"
    all[2] = { ...all[2], selectedAudioId: lostId, attachments: { [lostId]: { type: "audio", url: `frontier-audio://${lostId}`, durationMs: 2000 }, [SOURCE_ID]: { type: "audio", url: CLIP } } } as unknown as CellData
    // Play all reaches line 3, whose take is gone from the store.
    startQueue({ ...rangeOf(all), snapshot: false }, 2, true)
    await settle()
    FakeAudio.instances.find((a) => a.src === CLIP)!.onloadedmetadata?.()
    for (let t = 10.01; t < 12; t += 0.5) {
      FakeAudio.instances.find((a) => a.src === CLIP)!.tick(t)
      await settle()
    }
    expect(getMissingClipCells().has("s3"), "the mark, from Play all").toBe(true)
    stopQueue()
    // Play selected, lines 5 and 6; the strip hands the whole file.
    startQueue(rangeOf(pick(all, ["s5", "s6"])), 0, true)
    await settle()
    FakeAudio.instances.find((a) => a.src === CLIP)!.onloadedmetadata?.()
    stripHands(all, [])
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "s5" })
    expect(getMissingClipCells().has("s3")).toBe(true)
  })
})

describe("Play selected, following the recordings, over an imported recording", () => {
  beforeEach(() => setQueueTimingMode("audioFirst"))

  it("after line 2, the original is heard from line 5's own section, not lines 3 and 4 (P8)", async () => {
    const all = Array.from({ length: 10 }, (_, i) => line(`r${i + 1}`, i * 5, i * 5 + 5, { source: true }))
    startQueue(rangeOf(all.filter((c) => ["r2", "r5"].includes(c.id))), 0, true)
    for (const a of FakeAudio.instances) a.onloadedmetadata?.()
    await opened("r2")
    const clips = () => FakeAudio.instances.filter((a) => a.src === CLIP)
    await run(2.2)
    await opened("r5")
    await settle()
    for (const a of clips()) a.onloadedmetadata?.()
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "r5" })
    for (const a of clips().filter((c) => !c.paused)) expect(a.currentTime, "original playing inside r5's section").toBeGreaterThanOrEqual(20)
  })
})

describe("the button's count", () => {
  it("does not count a hidden selected line (P7)", () => {
    expect(hasPlayableAudio(hidden(line("x", 0, 4)))).toBe(false)
    expect(hasPlayableAudio(line("y", 0, 4))).toBe(true)
  })
})
