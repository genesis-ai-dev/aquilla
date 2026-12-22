// AQU-1758 (Sam, Oct 29): picking a chapter in the picker while Play all is
// playing jumps to that chapter and keeps playing, from its first line, in
// both timings. Picking one while playback is paused still ends that playback,
// and picking the chapter that is playing changes nothing.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { applyChapterPick, carryPlayAllOn, planChapterPick, rowEndsPlayback, type OpenBook } from "./chapter-pick"
import { scopeCells, type TimelineChapter } from "./sequence-timeline"
import {
  getQueueProgress,
  getQueueState,
  linesPlaybackStopsAt,
  onQueueRanOut,
  playsSilentLines,
  queuePlaybackAsk,
  setProgrammeFilm,
  setQueueTimingMode,
  startQueue,
  stopQueue,
  type PlayContext,
} from "@/lib/audio/play-queue"
import {
  getSkipSilentLinesPref,
  resetSkipSilentLinesPrefCacheForTests,
  setSkipSilentLinesPref,
} from "@/lib/store/skip-silent-lines-pref"
import type { CellData } from "@/hooks/useCells"

class FakeAudio {
  static instances: FakeAudio[] = []
  currentTime = 0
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
  addEventListener(type: string, fn: () => void): void {
    if (type === "canplay" || type === "seeked") queueMicrotask(() => fn())
  }
  removeEventListener(): void {}
  /** A timeupdate tick — playback progress, not a seek. */
  tick(t: number): void {
    this.currentTime = t
    this.ontimeupdate?.()
  }
}

/** A verse of a book, recorded: a take of 2 s. */
function verse(id: string): CellData {
  const takeId = `audio-${id}-1700000000-take.webm`
  return {
    id, fileId: "f1", original: `${id} words`, translated: "", medium: "text",
    selectedAudioId: takeId,
    attachments: { [takeId]: { type: "audio", url: `http://audio.test/${id}.webm`, durationMs: 2000 } },
  } as unknown as CellData
}

const RUTH = [verse("r1v1"), verse("r1v2"), verse("r2v1"), verse("r2v2")]
const CHAPTERS: TimelineChapter[] = [
  { key: "RUT 1", cellIds: ["r1v1", "r1v2"] },
  { key: "RUT 2", cellIds: ["r2v1", "r2v2"] },
]
const session = { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"]
const take = (id: string) => [...FakeAudio.instances].reverse().find((a) => a.src.includes(`/${id}.webm`))
const settle = () => vi.advanceTimersByTimeAsync(0)

/** What the queue's own answer turns on, following the recordings with no
 *  film and "Skip lines with nothing to play" on (the defaults). */
const ASK = { freeTiming: true, film: null, skipSilent: true } as const

describe("planChapterPick", () => {
  const plan = (pickedKey: string, playingKey: string | null, queueKind: ReturnType<typeof getQueueState>["kind"]) =>
    planChapterPick({ chapters: CHAPTERS, lines: RUTH, pickedKey, playingKey, queueKind, ask: ASK })

  it("while playing another chapter: play the picked one", () => {
    expect(plan("RUT 2", "RUT 1", "playing")).toEqual({ kind: "play", chapter: CHAPTERS[1] })
    expect(plan("RUT 2", "RUT 1", "loading")).toEqual({ kind: "play", chapter: CHAPTERS[1] })
  })

  it("while paused on another chapter: stop, as before", () => {
    expect(plan("RUT 2", "RUT 1", "paused")).toEqual({ kind: "stop" })
  })

  it("the chapter that is playing, or nothing playing on this file: only show it", () => {
    expect(plan("RUT 1", "RUT 1", "playing")).toEqual({ kind: "show" })
    expect(plan("RUT 2", null, "idle")).toEqual({ kind: "show" })
  })

  it("a picked chapter with nothing to play: stop", () => {
    const silent = [...RUTH.slice(0, 2), { ...verse("r2v1"), selectedAudioId: undefined, attachments: {} } as unknown as CellData]
    expect(
      planChapterPick({ chapters: CHAPTERS, lines: silent, pickedKey: "RUT 2", playingKey: "RUT 1", queueKind: "playing", ask: ASK }),
    ).toEqual({ kind: "stop" })
  })

  // The check of the q44 fixes (Nov 12), aquilla-media's pick: a pick asks
  // what pressing Play on the chapter asks, the queue's own answer for its
  // lines (`linesPlaybackStopsAt`), with the same Skip setting.
  it("with Skip off, a picked chapter nobody has recorded is played through, in silence, as Play would", () => {
    const silent = [...RUTH.slice(0, 2), { ...verse("r2v1"), selectedAudioId: undefined, attachments: {} } as unknown as CellData]
    expect(
      planChapterPick({ chapters: CHAPTERS, lines: silent, pickedKey: "RUT 2", playingKey: "RUT 1", queueKind: "playing", ask: { ...ASK, skipSilent: false } }),
    ).toEqual({ kind: "play", chapter: CHAPTERS[1] })
  })

  it("a picked chapter whose lines all lie past its film's end has nothing to play: stop", () => {
    const unrecorded = (id: string) => ({ ...verse(id), selectedAudioId: undefined, attachments: {} }) as unknown as CellData
    const book = [...RUTH.slice(0, 2), unrecorded("r2v1"), unrecorded("r2v2")]
    // The film behind every chapter is 0.01 s long: each chapter runs from 0:00.
    const film = { endSec: 0.01, runsOn: false, cellIds: new Set(book.map((c) => c.id)) }
    expect(
      planChapterPick({ chapters: CHAPTERS, lines: book, pickedKey: "RUT 2", playingKey: "RUT 1", queueKind: "playing", ask: { ...ASK, film } }),
    ).toEqual({ kind: "stop" })
    expect(
      planChapterPick({ chapters: CHAPTERS, lines: book, pickedKey: "RUT 2", playingKey: "RUT 1", queueKind: "playing", ask: { ...ASK, film: { ...film, endSec: 60 } } }),
    ).toEqual({ kind: "play", chapter: CHAPTERS[1] })
  })
})

describe.each([
  ["following the source", "dubbing"],
  ["following the recordings", "audioFirst"],
] as const)("picking Ruth 2 during Play all of Ruth 1, %s", (_label, mode) => {
  beforeEach(() => {
    FakeAudio.instances = []
    vi.stubGlobal("Audio", FakeAudio)
    vi.useFakeTimers()
    setQueueTimingMode(mode)
  })
  afterEach(() => {
    stopQueue()
    setQueueTimingMode("dubbing")
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("jumps to Ruth 2's first line and keeps playing", async () => {
    startQueue({ cells: RUTH.slice(0, 2), projectId: "p1", session }, 0)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r1v1" })

    const plan = planChapterPick({ chapters: CHAPTERS, lines: RUTH, pickedKey: "RUT 2", playingKey: "RUT 1", queueKind: getQueueState().kind, ask: queuePlaybackAsk() })
    applyChapterPick(plan, { lines: RUTH, projectId: "p1", session })
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r2v1", cellIndex: 2 })
    expect(take("r2v1")?.paused).toBe(false)
    // Nothing of Ruth 1 sounds any more.
    expect(FakeAudio.instances.filter((a) => a.src.includes("/r1v") && !a.paused)).toHaveLength(0)
  })
})

// AQU-1758: scrolling the table onto another chapter is not a pick. Play all
// paused at Ruth 1:2 and the table scrolled on to read Ruth 2 still resumes at
// Ruth 1:2; only a pick, or a row of another chapter clicked, ends it.
describe("a row of another chapter, while playback is paused (AQU-1758)", () => {
  beforeEach(() => {
    FakeAudio.instances = []
    vi.stubGlobal("Audio", FakeAudio)
    vi.useFakeTimers()
  })
  afterEach(() => {
    stopQueue()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("ends a paused playback only for a row of another chapter", () => {
    expect(rowEndsPlayback({ rowKey: "RUT 2", playingKey: "RUT 1", queueKind: "paused" })).toBe(true)
    expect(rowEndsPlayback({ rowKey: "RUT 1", playingKey: "RUT 1", queueKind: "paused" })).toBe(false)
    expect(rowEndsPlayback({ rowKey: "RUT 2", playingKey: "RUT 1", queueKind: "playing" })).toBe(false)
    expect(rowEndsPlayback({ rowKey: "RUT 2", playingKey: null, queueKind: "idle" })).toBe(false)
  })

  it("is the queue's real state that decides: paused at Ruth 1:2, a row of Ruth 2 ends it", async () => {
    startQueue({ cells: RUTH.slice(0, 2), projectId: "p1", session }, 1)
    await settle()
    take("r1v2")?.pause()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "r1v2" })
    expect(rowEndsPlayback({ rowKey: "RUT 2", playingKey: "RUT 1", queueKind: getQueueState().kind })).toBe(true)
  })
})

// Dev's whole-book timeline (Keean, merged Nov 14): Play all, a chapter pick
// and Space on the timeline hand the queue the whole book, so a run that
// already holds the later chapters plays them itself. Carrying on into the
// next chapter when it ran out would start that chapter again after the book
// had finished (dev-port review, SHOULD 2).
describe("Play all carrying on into the next chapter (carryPlayAllOn)", () => {
  const book: OpenBook = { fileId: "f1", chapters: CHAPTERS, cells: RUTH }
  beforeEach(() => {
    FakeAudio.instances = []
    vi.stubGlobal("Audio", FakeAudio)
    vi.useFakeTimers()
  })
  afterEach(() => {
    stopQueue()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("a run of the whole book, both chapters, carries on into nothing and starts nothing", async () => {
    expect(carryPlayAllOn(book, { cells: RUTH, projectId: "p1", session }, { playing: true })).toBeNull()
    await settle()
    expect(getQueueState().kind).toBe("idle")
    expect(FakeAudio.instances).toEqual([])
  })

  it("a run of one chapter carries on into the next, from its first line", async () => {
    expect(carryPlayAllOn(book, { cells: RUTH.slice(0, 2), projectId: "p1", session }, { playing: true })).toEqual(CHAPTERS[1])
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r2v1" })
  })

  // Sam, Dec 7: split into milestones, Play goes on into the next milestone
  // too when "Play through" is on (the workspace asks the switch first).
  it("split into milestones, a run of one milestone carries on into the next", async () => {
    expect(carryPlayAllOn({ ...book, oneMilestone: true }, { cells: RUTH.slice(0, 2), projectId: "p1", session }, { playing: true })).toEqual(CHAPTERS[1])
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r2v1" })
  })
})

// Question 59 (Sam): with "Skip lines with nothing to play" OFF, Play all goes
// on into a chapter nobody has recorded yet and plays its lines in silence for
// their time, as it plays a silent line inside a chapter. ON, such a chapter is
// stepped over, as before. Play, the chapter picker and Play all's run into the
// next chapter ask the one question — does this chapter have anything to play
// — of the one helper, with the setting handed in.
describe("Play all into a chapter nobody has recorded (question 59)", () => {
  /** A verse nobody has recorded: a stand-in of 1.5 s on the timeline. */
  const unrecorded = (id: string) => ({ ...verse(id), selectedAudioId: undefined, attachments: {} }) as unknown as CellData
  const BOOK_CHAPTERS: TimelineChapter[] = [
    { key: "RUT 1", cellIds: ["r1v1", "r1v2"] },
    { key: "RUT 2", cellIds: ["r2v1", "r2v2"] },
    { key: "RUT 3", cellIds: ["r3v1"] },
  ]
  // Ruth 2 has no recording; Ruth 1 and 3 do.
  const BOOK = [verse("r1v1"), verse("r1v2"), unrecorded("r2v1"), unrecorded("r2v2"), verse("r3v1")]
  // Ruth 2 and 3 have no recording.
  const BOOK_UNRECORDED_TAIL = [...BOOK.slice(0, 4), unrecorded("r3v1")]
  const chapter = (key: string) => BOOK_CHAPTERS.find((c) => c.key === key)!
  const sounding = () => FakeAudio.instances.filter((a) => !a.paused)
  let book: CellData[] = BOOK
  let offRanOut: () => void = () => {}

  beforeEach(() => {
    FakeAudio.instances = []
    vi.stubGlobal("Audio", FakeAudio)
    localStorage.removeItem("aq.skip-silent-lines.v1")
    resetSkipSilentLinesPrefCacheForTests()
    vi.useFakeTimers()
    setQueueTimingMode("audioFirst")
    book = BOOK
    // The workspace's own hand-on, reading the setting when the run ends.
    offRanOut = onQueueRanOut((ctx, ran) => { carryPlayAllOn({ fileId: "f1", chapters: BOOK_CHAPTERS, cells: book }, ctx, ran, getSkipSilentLinesPref()) })
  })
  afterEach(() => {
    offRanOut()
    stopQueue()
    setQueueTimingMode("dubbing")
    vi.useRealTimers()
    vi.unstubAllGlobals()
    localStorage.removeItem("aq.skip-silent-lines.v1")
    resetSkipSilentLinesPrefCacheForTests()
  })

  /** Play all of Ruth 1, played to its end. */
  async function playRuthOne(): Promise<void> {
    startQueue({ cells: scopeCells(book, chapter("RUT 1")), projectId: "p1", session }, 0)
    await settle()
    take("r1v1")!.tick(2)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r1v2" })
    take("r1v2")!.tick(2)
    await settle()
  }

  it("Skip off: goes on into the unrecorded chapter, plays its lines' time in silence, then rolls on again", async () => {
    setSkipSilentLinesPref(false)
    await playRuthOne()

    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r2v1" })
    expect(sounding()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1_550)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r2v2" })
    expect(sounding()).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(1_550)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r3v1" })
    expect(take("r3v1")?.paused).toBe(false)
  })

  it("Skip on: the unrecorded chapter is stepped over, as before", async () => {
    setSkipSilentLinesPref(true)
    await playRuthOne()

    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r3v1" })
    expect(take("r3v1")?.paused).toBe(false)
  })

  it("Skip off: a book whose remaining chapters are all unrecorded plays to its end in silence, then stops", async () => {
    setSkipSilentLinesPref(false)
    book = BOOK_UNRECORDED_TAIL
    await playRuthOne()

    for (const id of ["r2v1", "r2v2", "r3v1"]) {
      expect(getQueueState()).toMatchObject({ kind: "playing", cellId: id })
      expect(sounding()).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(1_550)
    }
    await settle()
    expect(getQueueState().kind).toBe("idle")
  })

  it("Skip on: the same book ends after Ruth 1", async () => {
    setSkipSilentLinesPref(true)
    book = BOOK_UNRECORDED_TAIL
    await playRuthOne()
    expect(getQueueState().kind).toBe("idle")
  })

  it.each([
    ["off", false],
    ["on", true],
  ] as const)("Play, the chapter picker and Play all agree about Ruth 2 with Skip %s", (_label, skipSilent) => {
    const ruthTwo = scopeCells(BOOK, chapter("RUT 2"))
    // Play (the bar's button): enabled exactly when the chapter has something to play.
    expect(linesPlaybackStopsAt(ruthTwo, { ...ASK, skipSilent }).size > 0).toBe(!skipSilent)
    // The chapter picker, during Play all of Ruth 1: goes there or stops.
    expect(
      planChapterPick({ chapters: BOOK_CHAPTERS, lines: BOOK, pickedKey: "RUT 2", playingKey: "RUT 1", queueKind: "playing", ask: { ...ASK, skipSilent } }).kind,
    ).toBe(skipSilent ? "stop" : "play")
    // Play all, at the end of Ruth 1: on into Ruth 2, or over it to Ruth 3.
    const ranOut: PlayContext = { cells: scopeCells(BOOK, chapter("RUT 1")), projectId: "p1", session }
    expect(carryPlayAllOn({ fileId: "f1", chapters: BOOK_CHAPTERS, cells: BOOK }, ranOut, { playing: true }, skipSilent)?.key).toBe(skipSilent ? "RUT 3" : "RUT 2")
  })

  // Where question 59 meets Play selected (AQU-2123/2579): a selection that
  // runs from Ruth 1 into the unrecorded Ruth 2 plays its unrecorded lines in
  // silence — with Skip on too (question 151, Sam, Nov 29: Play selected
  // always plays through silences) — and stops after the last chosen line:
  // Play all's carry-on never picks a run of selected lines up into Ruth 3.
  it.each([
    ["off", false, ["r1v2", "r2v1", "r2v2"]],
    ["on", true, ["r1v2", "r2v1", "r2v2"]],
  ] as const)("Play selected across into the unrecorded chapter, Skip %s: plays the chosen lines, then stops", async (_label, skipSilent, heard) => {
    setSkipSilentLinesPref(skipSilent)
    const chosen = BOOK.filter((c) => ["r1v2", "r2v1", "r2v2"].includes(c.id))
    startQueue({ cells: chosen, projectId: "p1", session, snapshot: true }, 0, true)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r1v2" })
    take("r1v2")!.tick(2)
    await settle()
    for (const id of heard.slice(1)) {
      expect(getQueueState()).toMatchObject({ kind: "playing", cellId: id })
      expect(sounding()).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(1_550)
    }
    await settle()
    expect(getQueueState().kind).toBe("idle")
    expect(take("r3v1")).toBeUndefined()
  })

  // The visible change: Play all runs the whole book, and a pick of a chapter
  // nobody has recorded, with Skip off, goes there and plays it in silence.
  it("Skip off: picking the unrecorded chapter during Play all of the whole book goes there, in silence", async () => {
    setSkipSilentLinesPref(false)
    startQueue({ cells: BOOK, projectId: "p1", session }, 0)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r1v1" })

    const plan = planChapterPick({
      chapters: BOOK_CHAPTERS, lines: BOOK, pickedKey: "RUT 2", playingKey: "RUT 1", queueKind: getQueueState().kind, ask: queuePlaybackAsk(),
    })
    expect(plan).toEqual({ kind: "play", chapter: chapter("RUT 2") })
    applyChapterPick(plan, { lines: BOOK, projectId: "p1", session })
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r2v1" })
    expect(sounding()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r2v1" })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r2v2" })
    expect(sounding()).toHaveLength(0)
    // Then on to Ruth 3's recording.
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r3v1" })
    expect(take("r3v1")?.paused).toBe(false)
  })

  // Following the source the queue never plays a silent line through, so a
  // chapter nobody has recorded has nothing to play whichever way Skip is.
  describe("following the source, with Skip off", () => {
    beforeEach(() => {
      setQueueTimingMode("dubbing")
    })

    it("the queue plays silent lines only following the recordings, with Skip off", () => {
      expect(playsSilentLines(false, "audioFirst")).toBe(true)
      expect(playsSilentLines(true, "audioFirst")).toBe(false)
      expect(playsSilentLines(false, "dubbing")).toBe(false)
      expect(playsSilentLines(true, "dubbing")).toBe(false)
    })

    it("Play, the chapter picker and Play all agree that Ruth 2 has nothing to play", () => {
      const ruthTwo = scopeCells(BOOK, chapter("RUT 2"))
      expect(linesPlaybackStopsAt(ruthTwo, { ...ASK, freeTiming: false, skipSilent: false }).size).toBe(0)
      expect(
        planChapterPick({ chapters: BOOK_CHAPTERS, lines: BOOK, pickedKey: "RUT 2", playingKey: "RUT 1", queueKind: "playing", ask: { ...ASK, freeTiming: false, skipSilent: false } }),
      ).toEqual({ kind: "stop" })
      const ranOut: PlayContext = { cells: scopeCells(BOOK, chapter("RUT 1")), projectId: "p1", session }
      expect(carryPlayAllOn({ fileId: "f1", chapters: BOOK_CHAPTERS, cells: BOOK }, ranOut, { playing: true }, false)?.key).toBe("RUT 3")
    })
  })
})

// AQU-2253 (review 2, Nov 9), finding 4: on a book with a linked film, a chapter
// nobody has recorded plays with the film when someone asks for it (the
// strip's Play, Space). Picking it in the chapter picker while Play all plays
// is asking for it too, so it plays, the same answer; only Play all's own move
// into the next chapter asks for something of the chapter's own.
describe("picking a chapter nobody has recorded, on a book with a linked film", () => {
  const unrecorded = (id: string) => ({ ...verse(id), selectedAudioId: undefined, attachments: {} }) as unknown as CellData
  /** Ruth 1 recorded, Ruth 2 not. */
  const book = [verse("r1v1"), verse("r1v2"), unrecorded("r2v1"), unrecorded("r2v2")]
  /** The workspace's word on a book: the film named with every chapter's lines. */
  const bookFilm = () => setProgrammeFilm({ endSec: 600, runsOn: false, cellIds: new Set(book.map((c) => c.id)) })
  const pickRuth2 = () =>
    planChapterPick({ chapters: CHAPTERS, lines: book, pickedKey: "RUT 2", playingKey: "RUT 1", queueKind: "playing", ask: queuePlaybackAsk() })

  beforeEach(() => {
    FakeAudio.instances = []
    vi.stubGlobal("Audio", FakeAudio)
    vi.useFakeTimers()
    setQueueTimingMode("audioFirst")
  })
  afterEach(() => {
    stopQueue()
    setProgrammeFilm(null)
    setQueueTimingMode("dubbing")
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("with the film behind its lines: play it", () => {
    bookFilm()
    expect(pickRuth2()).toEqual({ kind: "play", chapter: CHAPTERS[1] })
  })

  it("with no film: stop, as before", () => {
    expect(pickRuth2()).toEqual({ kind: "stop" })
  })

  it("during Play all of Ruth 1, the pick plays Ruth 2 with the film", async () => {
    bookFilm()
    startQueue({ cells: book.slice(0, 2), projectId: "p1", session }, 0)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r1v1" })
    applyChapterPick(
      planChapterPick({ chapters: CHAPTERS, lines: book, pickedKey: "RUT 2", playingKey: "RUT 1", queueKind: getQueueState().kind, ask: queuePlaybackAsk() }),
      { lines: book, projectId: "p1", session },
    )
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r2v1" })
    expect(getQueueProgress().filmClock).toBe(true)
  })
})
