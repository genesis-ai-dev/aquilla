// Hidden lines and playback. AQU-2503 (Sam, Nov 9): a hidden line is gone from
// the media side, as a removed one is — the workspace hands the queue and the
// film's driver no hidden line, and a line hidden mid-play leaves at once.
// The queue's own checks stay as a safety net: a hidden row a lead plays from
// the Text table never sounds its take, while a recording under it plays on.
//
// AQU-2501 (stage 3): on the memory path, where the app's own takes play — the
// stand-in context decodes them and plays them as buffers on its clock. The
// recording under the lines stays on its player, and so does a take that is
// itself the master (a line with no recording, following the source).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./upload", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  probeCellAudioPresent: async () => "unknown",
  getCellAudioStreamUrl: async () => null,
  // A take's bytes name it (the stand-in decodes them back to its line).
  fetchCellAudio: async (args: { audioId: string }) => new TextEncoder().encode(args.audioId),
}))
vi.mock("./bytes-cache", async () => ({
  ...(await import("@/test-utils/bytes-cache-stub")).bytesCacheStub,
  audioCacheGet: async () => null,
  audioCachePut: async () => undefined,
}))

import {
  getQueueProgress,
  getQueueState,
  linesPlaybackStopsAt,
  queuePlaybackAsk,
  seekQueueToTime,
  skipBack,
  skipForward,
  planUpcomingDubs,
  setExternalDubsPlaying,
  setQueueAudibility,
  setQueueTimingMode,
  startExternalDubs,
  startQueue,
  stopExternalDubs,
  stopQueue,
  tickExternalDubs,
  updateExternalDubCells,
  updateQueueCells,
  setQueueLinesGone,
  type PlayContext,
} from "./play-queue"
import type { CellData } from "@/hooks/useCells"
import { withoutHiddenLines } from "@/lib/timeline/media-lines"
import { resetSkipSilentLinesPrefCacheForTests, setSkipSilentLinesPref } from "@/lib/store/skip-silent-lines-pref"
import { heardQueueSources, OnQueueClock, queueAudioNow, queueSources, withQueueAudioContext } from "./__fixtures__/queue-audio-context"

// AQU-2501 (review, Nov 9), finding 9: with an audio context, as in the app;
// (stage 3) one that decodes and plays the app's own takes from memory.
withQueueAudioContext({
  decode: (bytes) => ({ duration: 2, line: /audio-([a-z0-9]+)-/.exec(new TextDecoder().decode(bytes))?.[1] ?? "" }),
})

class FakeAudio {
  /** AQU-2501 (stage 3): it plays on the stand-in's audio clock (the fixture). */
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
  play(): Promise<void> {
    this.paused = false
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
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
}
const ctxFor = (cells: CellData[]): PlayContext => ({
  cells, projectId: "p1", session: { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"],
})
const players = (name: string) => FakeAudio.instances.filter((a) => a.src.includes(name))
/** Did line `id`'s take sound (from memory)? */
const heard = (id: string) => heardQueueSources(id).length > 0
/** AQU-2501 (merged into AQU-2503): line `id`'s take sounding now — from
 *  memory, as the app's own clips play, or on a player. */
const soundingNow = (id: string): unknown[] => {
  const now = queueAudioNow()
  return [
    ...queueSources.filter((s) => s.buffer?.line === id && s.started != null && s.started.when <= now + 0.02 &&
      (s.stopsAt == null || s.stopsAt > now) && now < s.started.when + s.started.duration),
    ...players(`take-${id}`).filter((a) => !a.paused && a.src !== ""),
  ]
}
const hidden = (cell: CellData): CellData => ({ ...cell, hidden: true }) as CellData

const CLIP = "http://audio.test/clip.mp3"
const SOURCE_ID = "audio-f1-1690000000-shared.mp3"

/** A line with a 2s take, one of the app's own clips (memory); `source` gives
 *  it a section of an imported recording; `player`: a take that is not one of
 *  the app's clips, which stays on a player. */
function line(id: string, start: number, end: number, opts: { source?: boolean; medium?: string; player?: boolean } = {}): CellData {
  const takeId = `audio-${id}-1700000000-take.wav`
  return {
    id, fileId: "f1", original: "", translated: "", medium: opts.medium ?? (opts.source ? "media" : "text"),
    startTime: start, endTime: end,
    selectedAudioId: takeId,
    attachments: {
      [takeId]: { type: "audio", url: opts.player ? `http://audio.test/take-${id}.wav` : `frontier-audio://${takeId}`, durationMs: 2000 },
      ...(opts.source ? { [SOURCE_ID]: { type: "audio", url: CLIP } } : {}),
    },
  } as unknown as CellData
}

beforeEach(() => {
  // The workspace's last answer about which lines are gone outlives a run
  // (hidden lines' design: it publishes on every change): reset per test.
  setQueueLinesGone(() => false)
  FakeAudio.instances = []
  vi.stubGlobal("Audio", FakeAudio)
  setQueueAudibility({ source: true, target: true })
})
afterEach(() => {
  stopExternalDubs()
  stopQueue()
  setQueueTimingMode("dubbing")
  vi.unstubAllGlobals()
})

// Question 273 (Sam, Dec 8): "if the cell that is hidden is part of a list of
// source cells with timestamps, then it goes away, but all the other cells
// timestamps are the same, so itll play through there with silence ... it has
// nothing to do with whether or not a film is linked." Following the source,
// the built-in clock and a linked film drive the takes through the same
// driver, so a hidden timed line is silence there either way and the next
// line plays at its own time; with an imported recording under the lines the
// recording plays through it (below).
describe("timed lines under the built-in clock or a linked film (one driver): a hidden line's stretch is silence", () => {
  it("never plays a hidden line's take, nor makes it ready, and the next line keeps its time", async () => {
    const cells = [hidden(line("a", 2, 6)), line("b", 7, 11)]
    expect(planUpcomingDubs(cells, 1, { masterIsExternal: true }).map((n) => n.cellId)).toEqual(["b"])
    startExternalDubs(ctxFor(cells))
    setExternalDubsPlaying(true)
    tickExternalDubs(1)
    await settle() // the takes due next are decoded meanwhile
    tickExternalDubs(2.05)
    await settle()
    expect(heard("a")).toBe(false)
    tickExternalDubs(4)
    await settle()
    expect(heard("b")).toBe(false) // nothing closed up: b waits for 7 s
    tickExternalDubs(7.02)
    await settle()
    expect(heard("b")).toBe(true)
    expect(FakeAudio.instances).toEqual([]) // no take on a player
  })
})

describe("under an imported recording (Original's timing)", () => {
  it("plays the recording under a hidden line, but not the line's take", async () => {
    startQueue(ctxFor([hidden(line("s1", 0, 5, { source: true })), line("s2", 5, 10, { source: true })]), 0)
    await settle()
    const master = FakeAudio.instances.find((a) => a.src === CLIP)
    expect(master?.paused).toBe(false)
    expect(heard("s1")).toBe(false)
    master!.tick(5.01)
    await settle()
    expect(heard("s2")).toBe(true)
  })
})

// AQU-2503 (Sam, Nov 9): following the source, on a file with a film or a
// source recording, a hidden line is gone, as a removed one is — the workspace
// hands the queue the file's lines without it (lib/timeline/media-lines). Its
// time is a gap: the recording plays on through it with no seek, the gap
// reports the next line as playing, Next and Previous step past it, and a
// seek into it lands on the next line. "Skip lines with nothing to play"
// changes none of this.
describe.each([
  ["on", true],
  ["off", false],
])("following the source, a hidden section of an imported recording is a gap the recording plays through (the setting %s)", (_label, on) => {
  // s1 [0,5), s2 [5,10) hidden, s3 [10,15): one recording under all three.
  const sections = () => withoutHiddenLines([line("s1", 0, 5, { source: true }), hidden(line("s2", 5, 10, { source: true })), line("s3", 10, 15, { source: true })])
  const master = () => FakeAudio.instances.find((a) => a.src === CLIP)!

  beforeEach(() => {
    localStorage.removeItem("aq.skip-silent-lines.v1")
    resetSkipSilentLinesPrefCacheForTests()
    setSkipSilentLinesPref(on)
  })
  afterEach(() => {
    localStorage.removeItem("aq.skip-silent-lines.v1")
    resetSkipSilentLinesPrefCacheForTests()
  })

  it("is handed without the hidden line", () => {
    expect(sections().map((c) => c.id)).toEqual(["s1", "s3"])
  })

  it("Play all runs the recording across the gap: the next line is the one playing, the hidden take never sounds", async () => {
    startQueue(ctxFor(sections()), 0)
    await settle()
    const clip = master()
    clip.tick(5.01)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s3" })
    // The same recording, not moved: nothing jumped.
    expect(master()).toBe(clip)
    expect(clip.currentTime).toBe(5.01)
    expect(clip.paused).toBe(false)
    expect(heard("s2")).toBe(false)
    clip.tick(7.5)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s3" })
    expect(clip.currentTime).toBe(7.5)
    clip.tick(10.01)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s3" })
    expect(heard("s3")).toBe(true)
  })

  it("next line steps past it, and previous line steps back past it", async () => {
    startQueue(ctxFor(sections()), 0)
    await settle()
    skipForward()
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "s3" })
    expect(master().currentTime).toBe(10)
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "s1" })
    expect(master().currentTime).toBe(0)
  })

  it("a seek into its time lands on the next line, where the recording is", async () => {
    startQueue(ctxFor(sections()), 0)
    await settle()
    seekQueueToTime(7)
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "s3" })
    expect(master().currentTime).toBe(7)
    expect(getQueueProgress().currentTime).toBe(7)
    expect(heard("s2")).toBe(false)
  })
})

describe("in Free timing", () => {
  // AQU-2503 (Sam, Nov 9): a hidden verse is gone, original and all — Play
  // starts on the next verse, at its own section of the recording.
  it("plays nothing of a hidden verse, not even its original", async () => {
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor([hidden(line("v1", 0, 6, { source: true })), line("v2", 6, 16, { source: true })]), 0)
    await settle()
    expect(FakeAudio.instances.find((a) => a.src === CLIP)?.paused).toBe(false)
    // The run starts on v2, at 0: v1 has no time of its own to play.
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
    expect(getQueueProgress().currentTime).toBe(0)
    expect(heard("v1")).toBe(false)
  })

  it("steps over a hidden verse that has nothing else to play", async () => {
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor([hidden(line("v1", 0, 6, { medium: "media" })), line("v2", 6, 16, { medium: "media" })]), 0)
    await settle()
    expect(heard("v1")).toBe(false)
    expect(heard("v2")).toBe(true)
  })
})

describe("Play all from the bottom bar", () => {
  // (Following the source on a file with no recording, a line's take is itself
  // the master: on a player, as before.)
  it("skips a hidden line", async () => {
    const a = hidden({ ...line("a", 0, 0, { player: true }), startTime: undefined, endTime: undefined } as unknown as CellData)
    const b = { ...line("b", 0, 0, { player: true }), startTime: undefined, endTime: undefined } as unknown as CellData
    startQueue(ctxFor([a, b]), 0)
    await settle()
    expect(players("take-a")).toHaveLength(0)
    expect(players("take-b")[0]?.paused).toBe(false)
  })

  it("has nothing to play when only hidden lines are voiced", () => {
    expect(linesPlaybackStopsAt([hidden(line("a", 0, 0))], queuePlaybackAsk()).size).toBe(0)
    // Skip off, following the recordings, plays an unrecorded line through in
    // silence, never a hidden one.
    expect(linesPlaybackStopsAt([hidden(line("a", 0, 0))], { ...queuePlaybackAsk(), freeTiming: true, skipSilent: false }).size).toBe(0)
  })
})

// AQU-2503 (Sam, Nov 9): a hidden line is gone from the media side, so the
// workspace hands the queue and the film's driver no hidden line — and when
// someone else hides a line while it plays, it leaves the list mid-play.
describe.each(["barFirst", "hiddenFirst"] as const)("someone else hides a line while it plays (AQU-2503, %s)", (which) => {
  beforeEach(() => { order = which })
  /** Where the take players of `name` stand: none sounding once it stopped. */
  const sounding = (name: string) => soundingNow(name.replace(/^take-/, ""))
  /** What the app does when a line is hidden: the bar hands the queue the
   *  new list, and the workspace publishes which lines are hidden — in either
   *  order (a child's effect runs before its parent's). */
  let order: "barFirst" | "hiddenFirst" = "barFirst"
  const hideWhilePlaying = (lines: CellData[], hiddenId: string) => {
    if (order === "barFirst") { updateQueueCells(lines); setQueueLinesGone(goneLines([hiddenId])) }
    else { setQueueLinesGone(goneLines([hiddenId])); updateQueueCells(lines) }
  }
  afterEach(() => setQueueLinesGone(() => false))

  it("following the source with a recording: the queue re-anchors on the line the recording is in by time, and the recording plays on", async () => {
    const s1 = line("s1", 0, 5, { source: true }), s2 = line("s2", 5, 10, { source: true }), s3 = line("s3", 10, 15, { source: true })
    startQueue(ctxFor([s1, s2, s3]), 0)
    await settle()
    const clip = FakeAudio.instances.find((a) => a.src === CLIP)!
    clip.tick(5.01)
    await settle()
    clip.tick(6)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s2" })
    // s2 is hidden by someone else: its time is a gap now, which reports the
    // next line as playing (as after a Remove) while the recording plays on.
    hideWhilePlaying([s1, s3], "s2")
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s3" })
    expect(FakeAudio.instances.find((a) => a.src === CLIP)).toBe(clip)
    expect(clip.paused).toBe(false)
    expect(clip.currentTime).toBe(6)
    clip.tick(10.01)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s3" })
    expect(sounding("take-s3")).toHaveLength(1)
  })

  it("following the source with a recording: a take already sounding stops when its line is hidden", async () => {
    const s1 = line("s1", 0, 5, { source: true }), s2 = line("s2", 5, 10, { source: true }), s3 = line("s3", 10, 15, { source: true })
    startQueue(ctxFor([s1, s2, s3]), 0)
    await settle()
    const clip = FakeAudio.instances.find((a) => a.src === CLIP)!
    clip.tick(5.01)
    await settle()
    expect(sounding("take-s2")).toHaveLength(1)
    hideWhilePlaying([s1, s3], "s2")
    await settle()
    expect(sounding("take-s2")).toHaveLength(0)
    expect(clip.paused).toBe(false)
  })

  it("under a film: a take already sounding stops when its line is hidden, and the film plays on", async () => {
    const a = line("a", 2, 6), b = line("b", 7, 11)
    startExternalDubs(ctxFor([a, b]))
    setExternalDubsPlaying(true)
    tickExternalDubs(1)
    tickExternalDubs(2.05)
    await settle()
    expect(sounding("take-a")).toHaveLength(1)
    updateExternalDubCells([b])
    setQueueLinesGone(goneLines(["a"]))
    tickExternalDubs(2.3)
    await settle()
    expect(sounding("take-a")).toHaveLength(0)
    tickExternalDubs(7.02)
    await settle()
    expect(sounding("take-b")).toHaveLength(1)
  })

  it("following the recordings: playback moves on to the next line, and the hidden line's take stops", async () => {
    setQueueTimingMode("audioFirst")
    const v1 = line("v1", 0, 4, { medium: "media" }), v2 = line("v2", 4, 8, { medium: "media" }), v3 = line("v3", 8, 12, { medium: "media" })
    startQueue(ctxFor([v1, v2, v3]), 1)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
    expect(sounding("take-v2")).toHaveLength(1)
    hideWhilePlaying([v1, v3], "v2")
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "v3" })
    expect(sounding("take-v2")).toHaveLength(0)
  })
})

// Review (Nov 10), finding 2: on a file with NOTHING hidden, playback is what
// it was before AQU-2503. A cue file's re-read (dragging a heard line,
// importing characters) hands the film's driver an empty list while it reads;
// a collaborator's edit hands it the same lines changed; a file switch hands
// it another file's lines. None of these may cut a voice that is sounding.
// (These use only what the queue had before AQU-2503, so they run unchanged
// against it.)
describe("a file with nothing hidden plays as it did before (review, finding 2)", () => {
  const sounding = (name: string) => soundingNow(name.replace(/^take-/, ""))
  const filmPlaying = async (cells: CellData[]) => {
    startExternalDubs(ctxFor(cells))
    setExternalDubsPlaying(true)
    tickExternalDubs(1)
    tickExternalDubs(2.05)
    await settle()
  }

  it("under a film, a cue file's re-read does not cut the voice that is sounding", async () => {
    const a = line("a", 2, 6), b = line("b", 7, 11)
    await filmPlaying([a, b])
    const voice = sounding("take-a")
    expect(voice).toHaveLength(1)
    updateExternalDubCells([])
    tickExternalDubs(2.3)
    updateExternalDubCells([a, b])
    tickExternalDubs(2.6)
    await settle()
    expect(sounding("take-a")).toEqual(voice)
    expect(heardQueueSources("a")).toHaveLength(1) // never made again
  })

  it("under a film, a collaborator's edit to the lines does not cut it either", async () => {
    const a = line("a", 2, 6), b = line("b", 7, 11)
    await filmPlaying([a, b])
    const voice = sounding("take-a")
    updateExternalDubCells([a, { ...b, startTime: 7.5 } as CellData])
    tickExternalDubs(2.3)
    await settle()
    expect(sounding("take-a")).toEqual(voice)
  })

  it("under a film, a file switch does not cut it either", async () => {
    const a = line("a", 2, 6), b = line("b", 7, 11)
    await filmPlaying([a, b])
    const voice = sounding("take-a")
    updateExternalDubCells([{ ...line("x", 0, 3), fileId: "f2" } as CellData])
    await settle()
    expect(sounding("take-a")).toEqual(voice)
  })

  it("under a recording, the queue keeps its line and its take across a collaborator's edit", async () => {
    const s1 = line("s1", 0, 5, { source: true }), s2 = line("s2", 5, 10, { source: true })
    startQueue(ctxFor([s1, s2]), 0)
    await settle()
    const clip = FakeAudio.instances.find((a) => a.src === CLIP)!
    clip.tick(5.01)
    await settle()
    const voice = sounding("take-s2")
    expect(voice).toHaveLength(1)
    updateQueueCells([s1, { ...s2, translated: "edited" } as CellData])
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s2" })
    expect(sounding("take-s2")).toEqual(voice)
  })
})
