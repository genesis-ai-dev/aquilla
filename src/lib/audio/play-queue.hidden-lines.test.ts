// Sam's decision (hidden lines on the timeline): a hidden line's takes never
// sound — under the built-in clock or a film, in Free timing, in Play all from
// the bottom bar — while an imported recording under it plays on.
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
vi.mock("./bytes-cache", () => ({
  audioCacheGet: async () => null,
  audioCachePut: async () => undefined,
}))

import {
  getQueueProgress,
  getQueueState,
  hasAnyPlayableAudio,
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
  type PlayContext,
} from "./play-queue"
import type { CellData } from "@/hooks/useCells"
import { resetSkipSilentLinesPrefCacheForTests, setSkipSilentLinesPref } from "@/lib/store/skip-silent-lines-pref"
import { heardQueueSources, OnQueueClock, withQueueAudioContext } from "./__fixtures__/queue-audio-context"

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

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
}
const ctxFor = (cells: CellData[]): PlayContext => ({
  cells, projectId: "p1", session: { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"],
})
const players = (name: string) => FakeAudio.instances.filter((a) => a.src.includes(name))
/** Did line `id`'s take sound (from memory)? */
const heard = (id: string) => heardQueueSources(id).length > 0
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

describe("under the built-in clock or a film", () => {
  it("never plays a hidden line's take, nor makes it ready", async () => {
    const cells = [hidden(line("a", 2, 6)), line("b", 7, 11)]
    expect(planUpcomingDubs(cells, 1, { masterIsExternal: true }).map((n) => n.cellId)).toEqual(["b"])
    startExternalDubs(ctxFor(cells))
    setExternalDubsPlaying(true)
    tickExternalDubs(1)
    await settle() // the takes due next are decoded meanwhile
    tickExternalDubs(2.05)
    await settle()
    expect(heard("a")).toBe(false)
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

// AQU-2251 (Sam, Oct 29): following the source, on a file with a film or a
// source recording, a hidden line is passed through, not jumped — skipping it
// would cut real time out of the show. The recording plays on across it, the
// playhead runs over it, and only its own take stays silent. "Skip lines with
// nothing to play" changes none of this.
describe.each([
  ["on", true],
  ["off", false],
])("following the source, a hidden section of an imported recording is passed through (the setting %s)", (_label, on) => {
  // s1 [0,5), s2 [5,10) hidden, s3 [10,15): one recording under all three.
  const sections = () => [line("s1", 0, 5, { source: true }), hidden(line("s2", 5, 10, { source: true })), line("s3", 10, 15, { source: true })]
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

  it("Play all runs the recording across it: the playhead is on it, the take is silent, the next line follows", async () => {
    startQueue(ctxFor(sections()), 0)
    await settle()
    const clip = master()
    clip.tick(5.01)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s2" })
    // The same recording, not moved: nothing jumped.
    expect(master()).toBe(clip)
    expect(clip.currentTime).toBe(5.01)
    expect(clip.paused).toBe(false)
    expect(heard("s2")).toBe(false)
    clip.tick(7.5)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s2" })
    expect(clip.currentTime).toBe(7.5)
    clip.tick(10.01)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s3" })
    expect(heard("s3")).toBe(true)
  })

  it("next line lands on it, and previous line lands on it", async () => {
    startQueue(ctxFor(sections()), 0)
    await settle()
    skipForward()
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "s2" })
    expect(master().currentTime).toBe(5)
    expect(heard("s2")).toBe(false)
    skipForward()
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "s3" })
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "s2" })
    expect(master().currentTime).toBe(5)
  })

  it("a seek into it stays there", async () => {
    startQueue(ctxFor(sections()), 0)
    await settle()
    seekQueueToTime(7)
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "s2" })
    expect(master().currentTime).toBe(7)
    expect(getQueueProgress().currentTime).toBe(7)
    expect(heard("s2")).toBe(false)
  })
})

describe("in Free timing", () => {
  it("plays a hidden verse's original but not its take", async () => {
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor([hidden(line("v1", 0, 6, { source: true })), line("v2", 6, 16, { source: true })]), 0)
    await settle()
    expect(FakeAudio.instances.find((a) => a.src === CLIP)?.paused).toBe(false)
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
    expect(hasAnyPlayableAudio([hidden(line("a", 0, 0))])).toBe(false)
  })
})
