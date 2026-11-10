// AQU-2501 (Sam, Nov 9): following the recordings, each line's own take starts
// where the programme (the timeline's layout) says it starts, and the error
// never adds up from line to line.
//
// The browser pass of Nov 9 measured take 2 about 148 ms late and take 3 about
// 257 ms late in Chromium: each line was clocked by its own player, and each
// hand-over added the time to notice the line's end plus the next player's own
// start. Here the fake players model exactly that: a player takes PLAYER_START_SEC
// to make a sound after `play()`, and its position runs on the audio clock from
// then. Time moves in small steps, the audio clock with the timers.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  getDubDebugSnapshot,
  getQueueProgress,
  getQueueState,
  pauseQueue,
  resumeQueue,
  seekQueueToTime,
  setQueueAudibility,
  setQueueLayerTrackSlots,
  setQueueRate,
  setQueueTargetSlots,
  setQueueTimingMode,
  skipBack,
  skipForward,
  startQueue,
  stopQueue,
  updateQueueCells,
  type PlayContext,
} from "./play-queue"
import { __resetMemoryClipsForTests } from "./memory-clips"
import { __resetMixerForTests } from "./mixer"
import { getOutputContext, resetOutputContextForTests } from "./output-context"
import { audioCacheGet } from "./bytes-cache"
import { setSkipSilentLinesPref } from "@/lib/store/skip-silent-lines-pref"
import { playedProgramme } from "@/lib/timeline/programme"
import type { CellData } from "@/hooks/useCells"

vi.mock("./upload", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchCellAudio: vi.fn(async (args: { audioId: string }) => new TextEncoder().encode(args.audioId)),
  getCellAudioStreamUrl: vi.fn(async (args: { audioId: string; ext: string }) => `http://stream.test/${args.audioId}.${args.ext}`),
}))
vi.mock("./bytes-cache", () => ({
  audioCacheGet: vi.fn(async () => null),
  audioCachePut: vi.fn(async () => {}),
}))

/** How long a fake player takes to make a sound after `play()`. */
const PLAYER_START_SEC = 0.09
/** Each step of time the tests move: the timers and the audio clock together. */
const STEP_MS = 1

/** Each line's take length, by line id. */
const lengths = new Map<string, number>()
/** A decoded buffer's length differs from its line's measured one, by line id. */
const decodedLengths = new Map<string, number>()
/** The line a clip's bytes, url or src belong to. */
const lineOf = (s: string): string => /(?:audio\.test\/|audio-)([a-z0-9]+)[.-]/.exec(s)?.[1] ?? ""

// ── A stand-in for the platform's audio graph, on a clock the tests move ────

class StubParam {
  value = 1
  setValueAtTime(value: number) { this.value = value }
  linearRampToValueAtTime() {}
  cancelScheduledValues() {}
}
class StubGain {
  gain = new StubParam()
  connect() {}
  disconnect() {}
}
class StubSource {
  static all: StubSource[] = []
  buffer: { duration: number; line: string } | null = null
  onended: (() => void) | null = null
  started: { when: number; offset: number; duration: number } | null = null
  stoppedAt: number | null = null
  endedFired = false
  constructor() { StubSource.all.push(this) }
  start(when: number, offset: number, duration: number) { this.started = { when, offset, duration } }
  stop() { if (this.stoppedAt == null) this.stoppedAt = ctx.currentTime }
  connect() {}
  disconnect() {}
  /** The audio thread: it ends at its scheduled end. */
  pump(now: number): void {
    if (!this.started || this.stoppedAt != null || this.endedFired) return
    if (now >= Math.max(this.started.when, 0) + this.started.duration) {
      this.endedFired = true
      this.onended?.()
    }
  }
}
class StubCtx {
  state = "running"
  currentTime = 100
  destination = {}
  resume(): Promise<void> { return Promise.resolve() }
  createGain() { return new StubGain() }
  createBufferSource() { return new StubSource() }
  decodeAudioData(b: ArrayBuffer): Promise<AudioBuffer> {
    const line = lineOf(new TextDecoder().decode(b))
    const duration = decodedLengths.get(line) ?? lengths.get(line) ?? 2
    return Promise.resolve({ duration, length: duration * 48000, numberOfChannels: 1, sampleRate: 48000, line } as unknown as AudioBuffer)
  }
}
let ctx: StubCtx

class FakeAudio {
  static instances: FakeAudio[] = []
  /** Every start, in order: which line, where on its clip, and when it was heard. */
  static starts: { line: string; pos: number; calledAt: number; heardAt: number; el: FakeAudio; endAt?: number }[] = []
  private pos = 0
  /** The audio-clock time its position starts moving from; null while paused. */
  private movingAt: number | null = null
  get currentTime(): number {
    if (this.movingAt == null) return this.pos
    return Math.min(this.duration, this.pos + Math.max(0, ctx.currentTime - this.movingAt) * this.playbackRate)
  }
  set currentTime(v: number) {
    this.pos = v
    if (this.movingAt != null) this.movingAt = Math.max(this.movingAt, ctx.currentTime)
  }
  duration: number
  paused = true
  ended = false
  muted = false
  volume = 1
  playbackRate = 1
  readyState = 4
  error = null
  preload = ""
  src: string
  private lastTick = 0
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
    this.duration = lengths.get(lineOf(src)) ?? 600
    FakeAudio.instances.push(this)
    queueMicrotask(() => this.onloadedmetadata?.())
  }
  get line(): string { return lineOf(this.src) }
  async play(): Promise<void> {
    if (!this.paused || this.src === "") return
    this.paused = false
    this.ended = false
    this.movingAt = ctx.currentTime + PLAYER_START_SEC / this.playbackRate
    this.lastStart = { line: this.line, pos: this.pos, calledAt: ctx.currentTime, heardAt: this.movingAt, el: this }
    FakeAudio.starts.push(this.lastStart)
    this.onplay?.()
  }
  private lastStart: (typeof FakeAudio.starts)[number] | null = null
  pause(): void {
    if (this.paused) return
    if (this.lastStart) this.lastStart.endAt = ctx.currentTime
    this.pos = this.currentTime
    this.movingAt = null
    this.paused = true
    this.onpause?.()
  }
  /** It stops moving for `sec` while it says it plays (buffering). */
  stall(sec: number): void {
    if (this.movingAt == null) return
    this.pos = this.currentTime
    this.movingAt = ctx.currentTime + sec
  }
  /** The media thread: its end, and a timeupdate about four times a second. */
  pump(): void {
    if (this.paused || this.src === "") return
    if (this.currentTime >= this.duration) {
      if (this.lastStart) this.lastStart.endAt = this.movingAt! + (this.duration - this.pos) / this.playbackRate
      this.pos = this.duration
      this.movingAt = null
      this.paused = true
      this.ended = true
      this.onended?.()
      return
    }
    if (ctx.currentTime - this.lastTick >= 0.25) {
      this.lastTick = ctx.currentTime
      this.ontimeupdate?.()
    }
  }
  addEventListener(type: string, fn: () => void): void {
    if (type === "canplay" || type === "seeked") queueMicrotask(fn)
  }
  removeEventListener(): void {}
}

/** Move time on by `sec`: the audio clock, the players and the timers together. */
async function run(sec: number): Promise<void> {
  const steps = Math.round((sec * 1000) / STEP_MS)
  for (let i = 0; i < steps; i++) {
    ctx.currentTime += STEP_MS / 1000
    for (const a of [...FakeAudio.instances]) a.pump()
    for (const s of [...StubSource.all]) s.pump(ctx.currentTime)
    await vi.advanceTimersByTimeAsync(STEP_MS)
  }
}

const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0) }

// ── Lines of a book that follows its recordings ─────────────────────────────

const TRACK = "trk-1"

/**
 * A line with a main take of `takeSec`. `player`: a take on a player only (its
 * url is not one of the app's clips, so it can never play from memory);
 * otherwise one of the app's own clips, which plays from memory once decoded.
 * `leadMs`: a pause left before the take. `layerAtMs`: a short take on Track 1
 * that far into the line.
 */
function bookLine(
  id: string,
  takeSec: number,
  opts: { player?: boolean; leadMs?: number; pullBackMs?: number; layerAtMs?: number; layerSec?: number } = {},
): CellData {
  lengths.set(id, takeSec)
  const mainId = opts.player ? `audio-${id}-1700000000-main.webm` : `audio-${id}-1700000000-main.wav`
  const url = opts.player ? `http://audio.test/${id}.webm` : `frontier-audio://${mainId}`
  const offsetMs = opts.leadMs ?? (opts.pullBackMs != null ? -opts.pullBackMs : undefined)
  const attachments: Record<string, unknown> = {
    [mainId]: {
      type: "audio", url, slot: "recording", durationMs: takeSec * 1000,
      ...(offsetMs != null ? { recordingsOffsetMs: offsetMs } : {}),
    },
  }
  const layerId = `audio-${id}x-1700000000-layer.wav`
  if (opts.layerAtMs != null) {
    lengths.set(`${id}x`, opts.layerSec ?? 1)
    attachments[layerId] = {
      type: "audio", url: `frontier-audio://${layerId}`, slot: TRACK,
      durationMs: (opts.layerSec ?? 1) * 1000, recordingsOffsetMs: opts.layerAtMs,
    }
  }
  return {
    id, fileId: "f1", original: `${id} words`, translated: "", medium: "text",
    selectedAudioId: mainId,
    ...(opts.layerAtMs != null ? { selectedBySlot: { [TRACK]: layerId } } : {}),
    attachments,
  } as unknown as CellData
}

/** An unrecorded line, with words; `roomMs`: the room it was given (0: closed). */
function unrecorded(id: string, roomMs?: number): CellData {
  return {
    id, fileId: "f1", original: "Naomi said to her daughters-in-law, go back each of you", translated: "", medium: "text", attachments: {},
    ...(roomMs != null ? { recordingsRoomMs: roomMs } : {}),
  } as unknown as CellData
}

/** Where the timeline lays line `id`'s own take: its line's start and the pause before it. */
function placeOf(cells: CellData[], id: string): number {
  const slot = playedProgramme(cells, { layerSlots: [TRACK], layerTrackSlots: [TRACK] })!.programme.byCellId.get(id)!
  return slot.startSec + (slot.targetLeadSec ?? 0)
}

const ctxFor = (cells: CellData[]): PlayContext => ({
  cells,
  projectId: "p1",
  session: { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"],
})

/** When each line's own take was first heard from its start, on the audio clock. */
function heardAt(line: string): number | null {
  const p = FakeAudio.starts.find((s) => s.line === line && s.pos < 0.05)
  const m = StubSource.all.find((s) => s.buffer?.line === line && s.started && s.started.offset < 0.05)
  const times = [p?.heardAt, m ? Math.max(m.started!.when, 0) : undefined].filter((t): t is number => t != null)
  return times.length > 0 ? Math.min(...times) : null
}
/** The buffer sources made for a line's clips (its own take, or `${line}x` for its layer). */
const sourcesOf = (line: string) => StubSource.all.filter((s) => s.buffer?.line === line && s.started)
const pool = () => getDubDebugSnapshot().pool

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] })
  FakeAudio.instances = []
  FakeAudio.starts = []
  StubSource.all = []
  lengths.clear()
  decodedLengths.clear()
  vi.stubGlobal("Audio", FakeAudio)
  vi.stubGlobal("AudioContext", function AC(this: unknown) {
    ctx = new StubCtx()
    return ctx
  } as unknown as typeof AudioContext)
  // The app's one output context exists (the mixer made it), and runs.
  getOutputContext()
  setQueueAudibility({ source: true, target: true })
  setQueueTargetSlots(["recording", TRACK])
  setQueueLayerTrackSlots([TRACK])
  setQueueTimingMode("audioFirst")
})

afterEach(() => {
  stopQueue()
  setQueueTimingMode("dubbing")
  setQueueRate(1)
  setQueueTargetSlots(["recording"])
  setQueueLayerTrackSlots([])
  setSkipSilentLinesPref(true)
  vi.mocked(audioCacheGet).mockImplementation(async () => null)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  __resetMemoryClipsForTests()
  __resetMixerForTests()
  resetOutputContextForTests()
})

describe("each line's own take starts where the programme says, and the error never adds up (AQU-2501)", () => {
  // AQU-2501 (review, Nov 9), finding 2, option (a): a take never overlaps the
  // next unless someone dragged it to, so the clock follows a late player and
  // each line ends with its take. On players only, then, each take is late by
  // its own player's start and nothing else: 90 ms each here, never the 60 ms
  // beat and the hand-over on top of it that used to add up.
  it("five lines on players that each take 90 ms to start: each take starts as the one before ends, adding its own player's start and nothing more", async () => {
    const cells = ["p1", "p2", "p3", "p4", "p5"].map((id) => bookLine(id, 2, { player: true }))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(11)
    const first = heardAt("p1")!
    // Each take's start against where the timeline draws it, take 1 the reference.
    const errorsMs = cells.map((c, i) => Math.round((heardAt(c.id)! - first - i * 2) * 1000))
    expect(errorsMs).toEqual([0, 88, 176, 264, 352])
    // Each is told to play as the one before ends (the clock's 3 ms end step
    // early), and is heard its 90 ms later: never over it.
    const spans = playerSpans(cells.map((c) => c.id))
    expect(spans.map((x) => x.line)).toEqual(["p1", "p2", "p3", "p4", "p5"])
    for (let i = 1; i < spans.length; i++) {
      expect(spans[i].from - spans[i - 1].to).toBeGreaterThan(PLAYER_START_SEC - 0.005)
      expect(spans[i].from - spans[i - 1].to).toBeLessThanOrEqual(PLAYER_START_SEC + 1e-6)
    }
    for (const x of spans) expect(x.to - x.from).toBeCloseTo(2, 2)
  })

  it("…and one line on a player followed by four from memory: the player's start is passed on once, the four after it are exact", async () => {
    const cells = [bookLine("p1", 2, { player: true }), ...["m2", "m3", "m4", "m5"].map((id) => bookLine(id, 2))]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(10.6)
    const pressed = FakeAudio.starts[0].calledAt
    // Against Play: every take is the first player's 90 ms late, none later.
    const fromPlayMs = cells.map((c, i) => Math.round((heardAt(c.id)! - pressed - i * 2) * 1000))
    expect(fromPlayMs).toEqual([90, 90, 90, 90, 90])
    // Against take 1: exact.
    const errorsMs = cells.map((c, i) => Math.round((heardAt(c.id)! - heardAt("p1")! - i * 2) * 1000))
    expect(errorsMs).toEqual([0, 0, 0, 0, 0])
  })

  it("lines from memory: each take after the first starts on the very audio-clock sample the programme gives it", async () => {
    const cells = ["m1", "m2", "m3", "m4", "m5"].map((id) => bookLine(id, 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(10.6)
    // Line 1 was not in memory yet when Play was pressed: a player, which the
    // clock waited for (finding 2). The rest are buffers, each on the sample
    // the programme gives it from there.
    const programmeZero = FakeAudio.starts.find((s) => s.line === "m1")!.heardAt
    for (const [i, id] of ["m2", "m3", "m4", "m5"].entries()) {
      const src = sourcesOf(id)
      expect(src).toHaveLength(1)
      expect(src[0].started!.offset).toBe(0)
      expect(Math.abs(src[0].started!.when - (programmeZero + (i + 1) * 2))).toBeLessThan(0.006)
    }
    // …and against each other, exactly: nothing is added at a hand-over.
    const whens = ["m2", "m3", "m4", "m5"].map((id) => sourcesOf(id)[0].started!.when)
    for (let i = 1; i < whens.length; i++) expect(whens[i] - whens[i - 1]).toBeCloseTo(2, 9)
  })
})

/** The audio-clock time line `id`'s own take (from memory) is set to start, and where in it. */
const memStart = (id: string) => {
  const s = sourcesOf(id).find((x) => x.stoppedAt == null) ?? sourcesOf(id)[0]
  return s ? { when: s.started!.when, offset: s.started!.offset } : null
}
/** Programme 0 on the audio clock. Line 1's take is on a player (it was not
 *  in memory yet when Play was pressed), and (review, Nov 9, finding 2) the
 *  clock waits for that player to sound: programme 0 is when it did. */
const zeroAt = () => FakeAudio.starts[0].heardAt

describe("the playhead, the line playing and the transport follow the same clock (AQU-2501)", () => {
  // AQU-2501 (review, Nov 9), finding 2: the clock waited for line 1's late
  // player, so the line change comes as its take ends, and the playhead with it.
  it("the line shown as playing and the playhead change as the take on a late player ends, never before", async () => {
    startQueue(ctxFor(["p1", "p2", "p3"].map((id) => bookLine(id, 2, { player: true }))), 0)
    await settle()
    await run(2.02)
    // Line 1's player started 90 ms late and has 70 ms still to play: it is
    // still the line playing, and the playhead is where its sound is.
    expect(FakeAudio.starts[0].el.paused).toBe(false)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "p1" })
    expect(getQueueProgress().currentTime).toBeGreaterThan(1.7)
    expect(getQueueProgress().currentTime).toBeLessThan(2)
    // Its take ends, whole; then line 2.
    await run(0.1)
    expect(FakeAudio.starts[0].el.paused).toBe(true)
    expect(FakeAudio.starts[0].el.currentTime).toBeCloseTo(2, 2)
    expect(pool().filter((e) => e.cellId === "p1")).toEqual([])
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "p2" })
    expect(getQueueProgress().currentTime).toBeGreaterThanOrEqual(2)
    expect(getQueueProgress().currentTime).toBeLessThan(2.03)
  })

  it("the playhead moves with a take from memory, which has no player to tick it", async () => {
    startQueue(ctxFor(["m1", "m2", "m3"].map((id) => bookLine(id, 2))), 0)
    await settle()
    await run(3)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "m2" })
    expect(pool().find((e) => e.cellId === "m2")?.memory).toBe(true)
    expect(getQueueProgress().currentTime).toBeGreaterThan(2.7)
    expect(getQueueProgress().currentTime).toBeLessThanOrEqual(3)
  })

  it("the end of the run follows the sound: the last take plays to its end, then the run is over", async () => {
    startQueue(ctxFor(["p1", "p2"].map((id) => bookLine(id, 2, { player: true }))), 0)
    await settle()
    await run(4.12)
    // Line 2's player started as line 1's take ended and is 90 ms late: past
    // programme 4.0 it still has its last moment.
    const last = FakeAudio.starts.find((s) => s.line === "p2")!.el
    expect(last.paused).toBe(false)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "p2" })
    await run(0.1)
    expect(last.ended).toBe(true)
    expect(getQueueState().kind).toBe("idle")
  })
})

describe("Next, Previous, seeking, pause and resume re-anchor the clock (AQU-2501)", () => {
  const five = () => ["m1", "m2", "m3", "m4", "m5"].map((id) => bookLine(id, 2))

  it("Next: the next line's take starts at once from its start, and the one handed over for its old moment never sounds", async () => {
    startQueue(ctxFor(five()), 0)
    await settle()
    await run(2.5) // on line 2; line 3's take is already handed to the mixer for 4.0
    const handedOver = StubSource.all.find((s) => s.buffer?.line === "m3")
    expect(handedOver?.started).toBeTruthy()
    skipForward()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "m3" })
    expect(handedOver!.stoppedAt).not.toBeNull()
    const now = ctx.currentTime
    const m3 = sourcesOf("m3").filter((s) => s.stoppedAt == null)
    expect(m3).toHaveLength(1)
    expect(m3[0].started!.offset).toBe(0)
    expect(m3[0].started!.when - now).toBeLessThan(0.01)
    // …and the lines after it keep time from there.
    const anchor = m3[0].started!.when
    await run(2.1)
    expect(memStart("m4")!.when - anchor).toBeCloseTo(2, 6)
  })

  it("Previous: back to the line before, from its start, on the new clock", async () => {
    startQueue(ctxFor(five()), 0)
    await settle()
    await run(4.5) // on line 3
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "m2" })
    const m2 = sourcesOf("m2").filter((s) => s.stoppedAt == null && !s.endedFired)
    expect(m2).toHaveLength(1)
    expect(m2[0].started!.offset).toBe(0)
    const anchor = m2[0].started!.when
    await run(2.1)
    expect(memStart("m3")!.when - anchor).toBeCloseTo(2, 6)
  })

  it("a seek into the middle of a line starts its take there, and the next line's take on time from the seek", async () => {
    startQueue(ctxFor(five()), 0)
    await settle()
    await run(1)
    seekQueueToTime(5) // a second into line 3
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "m3" })
    const m3 = sourcesOf("m3").filter((s) => s.stoppedAt == null)
    expect(m3).toHaveLength(1)
    expect(m3[0].started!.offset).toBeCloseTo(1, 6)
    const seekedAt = m3[0].started!.when
    await run(1.1)
    expect(memStart("m4")).toEqual({ when: expect.closeTo(seekedAt + 1, 6), offset: 0 })
  })

  it("pause and resume: the take carries on from its place, the next one is let go at the pause and comes in on time after the resume", async () => {
    startQueue(ctxFor(five()), 0)
    await settle()
    await run(3) // a second into line 2; line 3's take is handed over for 4.0
    const early = StubSource.all.find((s) => s.buffer?.line === "m3")!
    pauseQueue()
    await settle()
    expect(early.stoppedAt).not.toBeNull()
    const pausedAt = getQueueProgress().currentTime
    // (Programme 0 is line 1's player's late start: finding 2.)
    expect(pausedAt).toBeCloseTo(3 - PLAYER_START_SEC, 2)
    await run(5) // the audio clock runs on while paused
    expect(sourcesOf("m3").filter((s) => s.stoppedAt == null)).toEqual([])
    await resumeQueue()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "m2" })
    const resumed = sourcesOf("m2").filter((s) => s.stoppedAt == null && !s.endedFired)
    expect(resumed).toHaveLength(1)
    expect(resumed[0].started!.offset).toBeCloseTo(pausedAt - 2, 6)
    await run(1.1)
    // Line 3 comes in exactly where the rest of line 2 ends.
    expect(memStart("m3")!.when - resumed[0].started!.when).toBeCloseTo(2 - resumed[0].started!.offset, 6)
  })
})

describe("everything else plays as before, now on time (AQU-2501)", () => {
  it("a pause left before a take: the take comes in at the end of the pause, on its sample", async () => {
    startQueue(ctxFor([bookLine("m1", 2), bookLine("m2", 2, { leadMs: 500 }), bookLine("m3", 2)]), 0)
    await settle()
    await run(7)
    const zero = zeroAt()
    expect(memStart("m2")).toEqual({ when: expect.closeTo(zero + 2.5, 6), offset: 0 })
    expect(memStart("m3")).toEqual({ when: expect.closeTo(zero + 4.5, 6), offset: 0 })
  })

  it("a take pulled back over the one before: it comes in on its sample while the earlier one rings on to its own end", async () => {
    startQueue(ctxFor([bookLine("m1", 2), bookLine("m2", 2, { pullBackMs: 500 }), bookLine("m3", 2)]), 0)
    await settle()
    await run(1.6)
    const zero = zeroAt()
    // Line 2 starts at 1.5 s, half a second over the end of line 1's take…
    expect(memStart("m2")).toEqual({ when: expect.closeTo(zero + 1.5, 6), offset: 0 })
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "m2" })
    // …which plays on, uncut, on the player it started on.
    const m1 = FakeAudio.starts.find((s) => s.line === "m1")!.el
    expect(m1.paused).toBe(false)
    await run(0.5)
    expect(m1.currentTime).toBeCloseTo(2, 2)
    expect(memStart("m3")).toEqual({ when: expect.closeTo(zero + 3.5, 6), offset: 0 })
  })

  it("an unrecorded line is stepped over (the setting on): the take after it follows the take before at once", async () => {
    setSkipSilentLinesPref(true)
    startQueue(ctxFor([bookLine("m1", 2), unrecorded("u"), bookLine("m3", 2), bookLine("m4", 2)]), 0)
    await settle()
    await run(6.2)
    const zero = zeroAt()
    expect(memStart("m3")).toEqual({ when: expect.closeTo(zero + 2, 6), offset: 0 })
    expect(memStart("m4")).toEqual({ when: expect.closeTo(zero + 4, 6), offset: 0 })
  })

  it("…and played through in silence (the setting off): the take after it comes in when its stand-in is over", async () => {
    setSkipSilentLinesPref(false)
    const cells = [bookLine("m1", 2), unrecorded("u"), bookLine("m3", 2), bookLine("m4", 2)]
    const m3At = placeOf(cells, "m3")
    expect(m3At).toBeGreaterThan(2.5) // the stand-in has a length to play through
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(2.2)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "u" })
    await run(m3At + 2.3 - 2.2)
    const zero = zeroAt()
    expect(memStart("m3")).toEqual({ when: expect.closeTo(zero + m3At, 6), offset: 0 })
    expect(memStart("m4")).toEqual({ when: expect.closeTo(zero + m3At + 2, 6), offset: 0 })
  })

  it("an unrecorded line whose room was closed to nothing: the take after it follows the take before at once", async () => {
    setSkipSilentLinesPref(false)
    const cells = [bookLine("m1", 2), unrecorded("u", 0), bookLine("m3", 2), bookLine("m4", 2)]
    expect(placeOf(cells, "m3")).toBeCloseTo(2, 6)
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(4.2)
    const zero = zeroAt()
    expect(memStart("m3")).toEqual({ when: expect.closeTo(zero + 2, 6), offset: 0 })
    expect(memStart("m4")).toEqual({ when: expect.closeTo(zero + 4, 6), offset: 0 })
  })

  it("a take on an added track and its line's own take start together, on the same sample", async () => {
    startQueue(ctxFor([bookLine("m1", 2), bookLine("m2", 2, { layerAtMs: 0, layerSec: 1 }), bookLine("m3", 2)]), 0)
    await settle()
    await run(2.5)
    const own = memStart("m2")!
    const layer = memStart("m2x")!
    expect(own).toEqual({ when: expect.closeTo(zeroAt() + 2, 6), offset: 0 })
    expect(layer).toEqual({ when: expect.closeTo(own.when, 6), offset: 0 })
  })

  it("…and one placed into its line starts that far after the line's own take, to the sample", async () => {
    startQueue(ctxFor([bookLine("m1", 2), bookLine("m2", 2, { layerAtMs: 300, layerSec: 1 }), bookLine("m3", 2)]), 0)
    await settle()
    await run(2.5)
    const own = memStart("m2")!
    const layer = memStart("m2x")!
    expect(layer.when - own.when).toBeCloseTo(0.3, 6)
  })

  it("a take from memory keeps its take volume and its mute", async () => {
    const cells = [bookLine("m1", 2), bookLine("m2", 2), bookLine("m3", 2)]
    ;(cells[1].attachments as Record<string, { gainDb?: number }>)["audio-m2-1700000000-main.wav"].gainDb = -6
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(2.5)
    const entry = pool().find((e) => e.cellId === "m2")!
    expect(entry.memory).toBe(true)
    setQueueAudibility({ source: true, target: false })
    expect(pool().find((e) => e.cellId === "m2")!.muted).toBe(true)
    setQueueAudibility({ source: true, target: true })
    expect(pool().find((e) => e.cellId === "m2")!.muted).toBe(false)
  })
})

describe("takes that must stay on a player keep time too, and the clock survives what goes wrong (AQU-2501)", () => {
  const errorsMs = (ids: string[], lineSec: number) => {
    const first = heardAt(ids[0])!
    return ids.map((id, i) => Math.round((heardAt(id)! - first - i * lineSec) * 1000)).map((e) => (Math.abs(e) <= 5 ? 0 : e))
  }

  // AQU-2501 (review, Nov 9), finding 2: on players only each take adds its
  // own player's start (90 ms here), as above, and nothing else.
  it("with the audio context asleep: the page's clock keeps the programme, and each take adds only its own player's start", async () => {
    ctx.state = "suspended" // Safari outside a tap: it never wakes here
    const ids = ["p1", "p2", "p3", "p4"]
    startQueue(ctxFor(ids.map((id) => bookLine(id, 2, { player: true }))), 0)
    await settle()
    await run(8.6)
    expect(errorsMs(ids, 2)).toEqual([0, 89, 178, 267])
    expect(worstOverlapMs(playerSpans(ids))).toBeLessThanOrEqual(20)
  })

  it("at 1.5×, on players only: each line lasts its take at that speed, and each adds only its own player's start", async () => {
    setQueueRate(1.5)
    const ids = ["m1", "m2", "m3", "m4"]
    startQueue(ctxFor(ids.map((id) => bookLine(id, 3))), 0)
    await settle()
    await run(8.4)
    expect(StubSource.all).toEqual([])
    // A player at 1.5× starts in 60 ms.
    expect(errorsMs(ids, 2)).toEqual([0, 59, 117, 175])
    expect(worstOverlapMs(playerSpans(ids))).toBeLessThanOrEqual(20)
  })

  it("a take cut short (its player fails halfway): its line ends there, the next take follows at once, and the rest keep time from it", async () => {
    const ids = ["p1", "p2", "p3", "p4"]
    startQueue(ctxFor(ids.map((id) => bookLine(id, 2, { player: true }))), 0)
    await settle()
    await run(3)
    const p2 = FakeAudio.starts.find((s) => s.line === "p2")!.el
    p2.pause()
    p2.onerror?.()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "p3" })
    const cutAt = ctx.currentTime
    await run(4.2)
    expect(heardAt("p3")! - cutAt).toBeCloseTo(PLAYER_START_SEC, 2)
    // Line 4 as line 3's take ends, its own player's start later (finding 2).
    expect(heardAt("p4")! - heardAt("p3")! - 2).toBeGreaterThan(PLAYER_START_SEC - 0.005)
    expect(heardAt("p4")! - heardAt("p3")! - 2).toBeLessThanOrEqual(PLAYER_START_SEC + 1e-6)
  })

  it("a take whose recording is shorter than its measured length: its line ends with its sound, and the next comes in right after", async () => {
    decodedLengths.set("m2", 1.8) // measured 2 s, really 1.8 s
    startQueue(ctxFor(["m1", "m2", "m3", "m4"].map((id) => bookLine(id, 2))), 0)
    await settle()
    await run(7)
    const m2 = memStart("m2")!
    const m3 = memStart("m3")!
    expect(m3.when - (m2.when + 1.8)).toBeGreaterThanOrEqual(0)
    expect(m3.when - (m2.when + 1.8)).toBeLessThan(0.01)
    expect(memStart("m4")!.when - m3.when).toBeCloseTo(2, 6)
  })

  it("a trim while the line plays re-flows live: the next take comes in at the new end, on its sample", async () => {
    const cells = ["m1", "m2", "m3"].map((id) => bookLine(id, 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(2.5) // line 2 playing from memory; line 3's take handed over for 4.0
    const trimmed = cells.map((c) => c.id !== "m2" ? c : {
      ...c,
      attachments: { "audio-m2-1700000000-main.wav": { ...(c.attachments as Record<string, object>)["audio-m2-1700000000-main.wav"], trimEndMs: 1500 } },
    } as unknown as CellData)
    updateQueueCells(trimmed)
    await settle()
    await run(1.2)
    const zero = zeroAt()
    // Line 2 now ends at 3.5 s: its take stops there and line 3 comes in then.
    const m2 = sourcesOf("m2")
    expect(m2.every((s) => (s.stoppedAt ?? s.started!.when + s.started!.duration) <= zero + 3.5 + 0.004)).toBe(true)
    expect(memStart("m3")).toEqual({ when: expect.closeTo(zero + 3.5, 3), offset: 0 })
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "m3" })
  })

  it("a take deleted while it plays goes at once, and the next line follows from there", async () => {
    const cells = ["m1", "m2", "m3"].map((id) => bookLine(id, 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(2.5)
    updateQueueCells([cells[0], { ...cells[1], selectedAudioId: undefined, attachments: {} } as unknown as CellData, cells[2]])
    await settle()
    expect(sourcesOf("m2").every((s) => s.stoppedAt != null)).toBe(true)
    await run(0.5)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "m3" })
    expect(sourcesOf("m3").filter((s) => s.stoppedAt == null)).toHaveLength(1)
  })

  it("a player that stalls mid-take: the programme waits for it, and the next take handed over for the old moment never sounds early", async () => {
    startQueue(ctxFor(["m1", "m2", "m3"].map((id) => bookLine(id, 2))), 0)
    await settle()
    await run(1) // line 1 on its player (not in memory at Play); line 2 handed over for 2.0
    const early = StubSource.all.find((x) => x.buffer?.line === "m1" ? false : x.buffer?.line === "m2")!
    expect(early.started).toBeTruthy()
    const m1 = FakeAudio.starts.find((x) => x.line === "m1")!.el
    m1.stall(0.5)
    await run(1.8)
    // Let go before its moment, never heard there…
    expect(early.stoppedAt).not.toBeNull()
    expect(early.stoppedAt!).toBeLessThan(early.started!.when)
    // …and line 2 comes in where line 1's take really ends, half a second on.
    const m1End = FakeAudio.starts.find((x) => x.line === "m1")!.heardAt + 2 + 0.5
    const m2 = sourcesOf("m2").find((x) => x.stoppedAt == null)!
    expect(Math.abs(m2.started!.when - m1End)).toBeLessThan(0.02)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "m2" })
  })

  it("the page stalls for half a second (or a tab in the background slows its timers): the takes already handed over still start on their samples", async () => {
    startQueue(ctxFor(["m1", "m2", "m3", "m4"].map((id) => bookLine(id, 2))), 0)
    await settle()
    await run(2.5) // line 2 from memory; line 3 handed over for 4.0
    // The main thread is blocked: the audio clock runs on, no timer fires.
    ctx.currentTime += 1.8
    for (const s of [...StubSource.all]) s.pump(ctx.currentTime)
    await run(2)
    const zero = zeroAt()
    expect(memStart("m3")).toEqual({ when: expect.closeTo(zero + 4, 6), offset: 0 })
    // The queue caught up with the sound, and the line after keeps time.
    expect(memStart("m4")).toEqual({ when: expect.closeTo(zero + 6, 6), offset: 0 })
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "m4" })
  })
})

describe("Play on a line whose take is on the device (AQU-2501)", () => {
  it("waits a moment for its decode, then starts it from memory on the same sample as the take on another track beside it", async () => {
    vi.mocked(audioCacheGet).mockImplementation(async (audioId: string) => new TextEncoder().encode(audioId))
    startQueue(ctxFor([bookLine("m1", 2, { layerAtMs: 0, layerSec: 1 }), bookLine("m2", 2)]), 0)
    await settle()
    await run(0.05)
    expect(FakeAudio.starts.filter((x) => x.line === "m1")).toEqual([])
    const own = memStart("m1")!
    const layer = memStart("m1x")!
    expect(own.offset).toBe(0)
    expect(layer).toEqual({ when: expect.closeTo(own.when, 6), offset: 0 })
    await run(2.1)
    expect(memStart("m2")).toEqual({ when: expect.closeTo(own.when + 2, 6), offset: 0 })
  })

  it("…and never waits for one that is not on the device: a player streams it at once", async () => {
    startQueue(ctxFor([bookLine("m1", 2), bookLine("m2", 2)]), 0)
    await settle()
    expect(FakeAudio.starts.filter((x) => x.line === "m1").map((x) => x.calledAt)).toEqual([100])
  })
})

// ── The review of Nov 9 (on-time-findings.md), each finding pinned ─────────

/** The buffer sources made for a line's clips that were heard (not let go before their start). */
const heardSourcesOf = (line: string) => sourcesOf(line).filter((s) => s.stoppedAt == null || s.stoppedAt > s.started!.when)

/** Line `id` with its main take's attachment changed. */
function withTake(cells: CellData[], id: string, patch: Record<string, unknown>): CellData[] {
  return cells.map((c) => {
    if (c.id !== id) return c
    const key = `audio-${id}-1700000000-main.wav`
    const atts = c.attachments as unknown as Record<string, Record<string, unknown>>
    return { ...c, attachments: { ...atts, [key]: { ...atts[key], ...patch } } } as unknown as CellData
  })
}

describe("review finding 1: an edit that ends the playing line early never cuts the start of the next take (AQU-2501)", () => {
  it("line 2's take trimmed to end before the playhead: line 3's take plays from its own start", async () => {
    const cells = ["m1", "m2", "m3"].map((id) => bookLine(id, 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(3.2) // line 2 from memory, 1.2 s in
    expect(pool().find((e) => e.cellId === "m2")?.memory).toBe(true)
    const cutAt = ctx.currentTime
    updateQueueCells(withTake(cells, "m2", { trimEndMs: 500 }))
    await settle()
    // Line 2's take stops at once, past its new end…
    expect(sourcesOf("m2").every((s) => s.stoppedAt != null && s.stoppedAt <= cutAt + 0.001)).toBe(true)
    await run(0.3)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "m3" })
    const m3 = heardSourcesOf("m3")
    expect(m3).toHaveLength(1)
    expect(m3[0].started!.offset).toBe(0)
  })

  it("a shorter take picked for line 2 while it plays: line 3's take plays from its own start", async () => {
    const cells = ["m1", "m2", "m3"].map((id) => bookLine(id, 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(3.2)
    lengths.set("m2", 0.5)
    const shorter = withTake(cells, "m2", { durationMs: 500 }).map((c) => {
      if (c.id !== "m2") return c
      const atts = c.attachments as unknown as Record<string, Record<string, unknown>>
      const short = "audio-m2-1700000001-short.wav"
      return {
        ...c, selectedAudioId: short,
        attachments: { ...atts, [short]: { type: "audio", url: `frontier-audio://${short}`, slot: "recording", durationMs: 500 } },
      } as unknown as CellData
    })
    updateQueueCells(shorter)
    await settle()
    await run(0.3)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "m3" })
    const m3 = heardSourcesOf("m3")
    expect(m3).toHaveLength(1)
    expect(m3[0].started!.offset).toBe(0)
  })
})

/** Where on the audio clock each heard buffer of these lines' own takes sounded. */
function heardSpans(ids: string[]): { line: string; from: number; to: number; offset: number }[] {
  return ids.flatMap((id) => heardSourcesOf(id).map((s) => ({
    line: id,
    from: Math.max(s.started!.when, 0),
    to: Math.min(s.stoppedAt ?? Infinity, Math.max(s.started!.when, 0) + s.started!.duration),
    offset: s.started!.offset,
  })))
}
/** The longest two of them sound together, in ms. */
function worstOverlapMs(spans: { from: number; to: number }[]): number {
  let worst = 0
  for (let i = 0; i < spans.length; i++) {
    for (let j = i + 1; j < spans.length; j++) {
      worst = Math.max(worst, Math.min(spans[i].to, spans[j].to) - Math.max(spans[i].from, spans[j].from))
    }
  }
  return Math.round(worst * 1000)
}

describe("review finding 7: after the page freezes, the run carries on from where the clock is (AQU-2501)", () => {
  it("a 6 s freeze: no take is played whole, late, over the next; the lines that went by are not played, and the one due is joined where it is", async () => {
    const ids = ["m1", "m2", "m3", "m4", "m5", "m6"]
    startQueue(ctxFor(ids.map((id) => bookLine(id, 2))), 0)
    await settle()
    await run(2.5) // line 2 from memory; line 3 handed to the mixer for 4.0
    const zero = zeroAt()
    // The main thread is blocked for 6 s: the audio clock runs on, no timer fires.
    ctx.currentTime += 6
    const wokeSec = ctx.currentTime - zero // where the programme is when the page wakes
    for (const s of [...StubSource.all]) s.pump(ctx.currentTime)
    await run(1)
    const spans = heardSpans(ids)
    expect(worstOverlapMs(spans)).toBeLessThanOrEqual(5)
    // Line 3 had been handed over: it played on its sample, from its start.
    expect(spans.filter((s) => s.line === "m3")).toEqual([{ line: "m3", from: expect.closeTo(zero + 4, 6), to: expect.closeTo(zero + 6, 6), offset: 0 }])
    // Line 4 (6–8 s) went by while the page was frozen: it is not played.
    expect(spans.filter((s) => s.line === "m4")).toEqual([])
    // Line 5 (8–10 s) is the line at the clock (8.4 s): joined that far in.
    expect(wokeSec).toBeGreaterThan(8)
    const m5 = spans.filter((s) => s.line === "m5")
    expect(m5).toHaveLength(1)
    expect(m5[0].offset).toBeGreaterThan(wokeSec - 8 - 0.001)
    expect(m5[0].offset).toBeLessThan(wokeSec - 8 + 0.03)
    expect(m5[0].from - m5[0].offset).toBeCloseTo(zero + 8, 2)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "m5" })
    // …and the line after it is on its sample.
    await run(1.6)
    expect(memStart("m6")).toEqual({ when: expect.closeTo(zero + 10, 6), offset: 0 })
  })
})

describe("review finding 8: a take on an added track keeps with its line's take when the line before ends short (AQU-2501)", () => {
  it("line 2's recording is 50 ms shorter than measured: line 3's take and the effect at its start still start on the same sample", async () => {
    decodedLengths.set("m2", 1.95)
    startQueue(ctxFor([bookLine("m1", 2), bookLine("m2", 2), bookLine("m3", 2, { layerAtMs: 0, layerSec: 1 })]), 0)
    await settle()
    await run(4.5)
    const own = memStart("m3")!
    const layer = memStart("m3x")!
    expect(own.offset).toBe(0)
    // Line 3 came in right after line 2's sound ended, 50 ms early…
    const shortEnd = memStart("m2")!.when + 1.95
    expect(own.when - shortEnd).toBeGreaterThanOrEqual(0)
    expect(own.when - shortEnd).toBeLessThan(0.012)
    // …and its effect with it, not at the old moment.
    expect(layer).toEqual({ when: expect.closeTo(own.when, 6), offset: 0 })
    expect(heardSourcesOf("m3x")).toHaveLength(1)
  })
})

/** Where on the audio clock each player of these lines sounded (from when it
 *  really made a sound to when it stopped). */
function playerSpans(ids: string[]): { line: string; from: number; to: number }[] {
  return FakeAudio.starts
    .filter((x) => ids.includes(x.line))
    .map((x) => ({ line: x.line, from: x.heardAt, to: x.endAt ?? Infinity }))
    .filter((x) => x.to > x.from)
}

describe("review finding 2: a take on a player that starts late is never overlapped by the next take (option a: the clock follows it) (AQU-2501)", () => {
  it("line 1 on a player 90 ms late, line 2 from memory: line 2 starts as line 1's take ends, not over it", async () => {
    startQueue(ctxFor([bookLine("p1", 2, { player: true }), bookLine("m2", 2), bookLine("m3", 2)]), 0)
    await settle()
    await run(4.4)
    const spans = [...playerSpans(["p1"]), ...heardSpans(["m2", "m3"])]
    expect(worstOverlapMs(spans)).toBeLessThanOrEqual(20)
    // Line 1's take is heard whole, and line 2 comes in right at its end.
    const p1 = playerSpans(["p1"])[0]
    expect(p1.to - p1.from).toBeCloseTo(2, 2)
    expect(Math.abs(memStart("m2")!.when - p1.to)).toBeLessThanOrEqual(0.02)
    // …and line 3 is exact against it: nothing more is added.
    expect(memStart("m3")!.when - memStart("m2")!.when).toBeCloseTo(2, 6)
  })

  it("with the audio context asleep at Play and awake 100 ms later (Safari's first Play): the same", async () => {
    ctx.state = "suspended"
    startQueue(ctxFor([bookLine("p1", 2, { player: true }), bookLine("m2", 2), bookLine("m3", 2)]), 0)
    await settle()
    await run(0.1)
    ctx.state = "running"
    await run(4.3)
    const spans = [...playerSpans(["p1"]), ...heardSpans(["m2", "m3"])]
    expect(worstOverlapMs(spans)).toBeLessThanOrEqual(20)
    expect(Math.abs(memStart("m2")!.when - playerSpans(["p1"])[0].to)).toBeLessThanOrEqual(0.02)
  })

  it("a take on a player that stutters for 0.2 s mid-take: the clock waits with it, and the next take does not start over its end", async () => {
    startQueue(ctxFor([bookLine("m1", 2), bookLine("p2", 2, { player: true }), bookLine("m3", 2), bookLine("m4", 2)]), 0)
    await settle()
    await run(3) // line 2 on its player, a second in
    FakeAudio.starts.find((x) => x.line === "p2")!.el.stall(0.2)
    await run(2.5)
    const p2 = playerSpans(["p2"])[0]
    expect(p2.to - p2.from).toBeCloseTo(2.2, 2) // heard whole, 0.2 s of it a stutter
    expect(memStart("m3")!.when - p2.to).toBeGreaterThanOrEqual(-0.02)
    expect(memStart("m3")!.when - p2.to).toBeLessThanOrEqual(0.02)
  })
})

describe("review finding 4: a change to the lines while a take plays on a player puts no lateness into the lines after it (AQU-2501)", () => {
  it("the lines sent again mid-take, and again just as a player is told to play (the playback bar does both): the takes come in exactly as without", async () => {
    const cells = ["p1", "p2", "p3", "p4", "p5"].map((id) => bookLine(id, 2, { player: true }))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(3)
    updateQueueCells(cells.map((c) => ({ ...c })))
    await settle()
    // Just as line 3's player is told to play (playing → loading → playing).
    while (!FakeAudio.starts.some((x) => x.line === "p3")) await run(0.001)
    updateQueueCells(cells.map((c) => ({ ...c })))
    await settle()
    await run(6 - (ctx.currentTime - FakeAudio.starts[0].calledAt))
    updateQueueCells(cells.map((c) => ({ ...c })))
    await settle()
    await run(5)
    const first = heardAt("p1")!
    const errorsMs = cells.map((c, i) => Math.round((heardAt(c.id)! - first - i * 2) * 1000))
    // The same as with no change at all (finding 2's measure).
    expect(errorsMs).toEqual([0, 88, 176, 264, 352])
  })

  it("the lines sent again just as a line's take is told to play: the take on its track waits for it all the same, and starts with it", async () => {
    const cells = [bookLine("m1", 2), bookLine("p2", 2, { player: true, layerAtMs: 0, layerSec: 1 }), bookLine("m3", 2)]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (!FakeAudio.starts.some((x) => x.line === "p2")) await run(0.001)
    updateQueueCells(cells.map((c) => ({ ...c })))
    await settle()
    await run(0.5)
    const p2 = FakeAudio.starts.find((x) => x.line === "p2")!
    const layer = memStart("p2x")!
    // Joined at most a few ms in (the moment it takes to see the player move,
    // and to hand a clip to the mixer), on the take's own clock.
    expect(layer.offset).toBeLessThan(0.012)
    expect(Math.abs(layer.when - layer.offset - p2.heardAt)).toBeLessThanOrEqual(0.002)
  })

  it("a text edit on another line while a take plays from memory after a player: the next take keeps its sample", async () => {
    const cells = [bookLine("p1", 2, { player: true }), bookLine("m2", 2), bookLine("m3", 2)]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(2.5)
    updateQueueCells(cells.map((c) => (c.id === "m3" ? { ...c, original: "m3 other words" } : c)) as CellData[])
    await settle()
    await run(2)
    expect(memStart("m3")).toEqual({ when: expect.closeTo(memStart("m2")!.when + 2, 6), offset: 0 })
  })
})

// ── A file with an imported recording under the lines ───────────────────────

const CLIP_URL = "http://audio.test/clip.mp3"
const SOURCE_ID = "audio-f1-1690000000-shared.mp3"
/** A line cut from the imported recording at [start, end), with a take of
 *  `takeSec` from memory (one of the app's clips) or, without one, only its
 *  original. */
function recLine(id: string, start: number, end: number, takeSec?: number): CellData {
  const mainId = `audio-${id}-1700000000-main.wav`
  const attachments: Record<string, unknown> = { [SOURCE_ID]: { type: "audio", url: CLIP_URL } }
  if (takeSec != null) {
    lengths.set(id, takeSec)
    attachments[mainId] = { type: "audio", url: `frontier-audio://${mainId}`, slot: "recording", durationMs: takeSec * 1000 }
  }
  return {
    id, fileId: "f1", original: `${id} words`, translated: "", medium: "media", startTime: start, endTime: end,
    ...(takeSec != null ? { selectedAudioId: mainId } : {}),
    attachments,
  } as unknown as CellData
}
/** When the original was heard from each of these clip seconds (its line's window start). */
const originalHeardAt = (clipSec: number) =>
  FakeAudio.starts.find((x) => x.line === "clip" && Math.abs(x.pos - clipSec) < 0.002)?.heardAt ?? null

describe("review finding 3: lines only the original plays never add their lateness up (AQU-2501)", () => {
  it("with gaps between its lines in the recording: each original comes in its player's start late, never more, and the take after them where the timeline draws it", async () => {
    // Line 1 with a take; lines 2-4 not recorded yet; line 5 with a take.
    // Each window is 2 s, 0.5 s apart in the recording: the original is cued
    // again at every line. Laid end to end (an unrecorded line at its text's
    // stand-in length).
    const cells = [
      recLine("r1", 0, 2, 2), recLine("r2", 2.5, 4.5), recLine("r3", 5, 7), recLine("r4", 7.5, 9.5), recLine("r5", 10, 12, 2),
    ]
    const at = cells.map((c) => placeOf(cells, c.id))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(at[4] + 2.5)
    const zero = zeroAt()
    const lateMs = [2.5, 5, 7.5].map((clip, i) => Math.round((originalHeardAt(clip)! - zero - at[i + 1]) * 1000))
    // Each its own player's 90 ms, and not 89, 185, 305 as they added up.
    for (const ms of lateMs) {
      expect(ms).toBeGreaterThanOrEqual(85)
      expect(ms).toBeLessThanOrEqual(95)
    }
    // Line 5's take: no later than its own original's player makes it.
    const r5 = memStart("r5") ?? { when: heardAt("r5")!, offset: 0 }
    expect(r5.when - (zero + at[4])).toBeLessThanOrEqual(PLAYER_START_SEC + 0.01)
  })

  it("with lines that touch in the recording: one player runs on through them, and nothing is added at all", async () => {
    const cells = [recLine("r1", 0, 2, 2), recLine("r2", 2, 4), recLine("r3", 4, 6), recLine("r4", 6, 8, 2), recLine("r5", 8, 10, 2)]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(10.5)
    const zero = zeroAt()
    // One start of the original, at Play: it ran on through every line.
    expect(FakeAudio.starts.filter((x) => x.line === "clip").map((x) => x.pos)).toEqual([0])
    expect(memStart("r4")).toEqual({ when: expect.closeTo(zero + 6, 3), offset: 0 })
    expect(memStart("r5")).toEqual({ when: expect.closeTo(zero + 8, 3), offset: 0 })
  })
})

describe("review finding 3 (cont.): an original a little behind the clock runs straight on into a line that touches it (AQU-2501)", () => {
  it("after a line cued again, the line touching it is never seeked: one player runs on, and nothing is cut or added", async () => {
    // Line 2 is cued again (a gap before it), so its original comes in its
    // player's start late; line 3's window touches line 2's. (An unrecorded
    // line is as long as its text's stand-in: the windows are cut to it.)
    const probe = [recLine("r1", 0, 2, 2), recLine("r2", 2.5, 4.5), recLine("r3", 4.5, 6.5), recLine("r4", 7, 9, 2)]
    const len = (i: number) => placeOf(probe, probe[i + 1].id) - placeOf(probe, probe[i].id)
    const r3At = 2.5 + len(1)
    const r4At = r3At + len(2) + 0.5
    const cells = [recLine("r1", 0, 2, 2), recLine("r2", 2.5, r3At), recLine("r3", r3At, r4At - 0.5), recLine("r4", r4At, r4At + 2, 2)]
    const at = cells.map((c) => placeOf(cells, c.id))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(at[3] + 1)
    const zero = zeroAt()
    // Started at Play, after the first gap and after the next — never where
    // line 3 touches line 2.
    expect(FakeAudio.starts.filter((x) => x.line === "clip").map((x) => +x.pos.toFixed(3))).toEqual([0, 2.5, +r4At.toFixed(3)])
    // Line 3 does not add its lateness: line 4's original is its own start late, no more.
    const late = originalHeardAt(r4At)! - zero - at[3]
    expect(late).toBeGreaterThan(PLAYER_START_SEC - 0.005)
    expect(late).toBeLessThan(PLAYER_START_SEC + 0.01)
  })
})

describe("review finding 6: under an original, each line's take starts with its original (AQU-2501)", () => {
  /** How far each line's take starts from its original, in ms (the take from
   *  memory or on its player; the original from its window's start). */
  const skewMs = (cells: CellData[], windows: number[]) =>
    cells.map((c, i) => {
      const take = memStart(c.id)
      const takeAt = take ? take.when - take.offset : heardAt(c.id)
      const orig = originalHeardAt(windows[i])
      return takeAt == null || orig == null ? null : Math.round((takeAt - orig) * 1000)
    })

  it("lines cued again at every line (gaps in the recording): the original and its take within the tolerance of each other on every line", async () => {
    const windows = [0, 2.5, 5, 7.5, 10]
    const cells = windows.map((w, i) => recLine(`r${i + 1}`, w, w + 2, 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(11)
    const skew = skewMs(cells, windows)
    expect(skew.every((ms) => ms != null && Math.abs(ms) <= 20)).toBe(true)
    // The take handed to the mixer ahead never sounds alone, ahead of its original.
    for (const c of cells.slice(1)) {
      const early = heardSourcesOf(c.id).filter((x) => x.started!.offset === 0 && x.stoppedAt != null && x.stoppedAt > x.started!.when && x.stoppedAt - x.started!.when < 1)
      expect(early).toEqual([])
    }
  })

  it("a pause left before a line's take, its original cued again at the line: the take comes in that long after its original, not after the clock", async () => {
    const cells = [recLine("r1", 0, 2, 2), recLine("r2", 2.5, 5, 2), recLine("r3", 5.5, 7.5, 2)]
    ;(cells[1].attachments as unknown as Record<string, Record<string, unknown>>)["audio-r2-1700000000-main.wav"].recordingsOffsetMs = 500
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(5.5)
    const take = memStart("r2")!
    expect(take.offset).toBeLessThan(0.012)
    expect(Math.abs(take.when - take.offset - (originalHeardAt(2.5)! + 0.5))).toBeLessThanOrEqual(0.02)
  })

  it("lines that touch in the recording: the original runs on, and every take is on its sample with it", async () => {
    const windows = [0, 2, 4, 6]
    const cells = windows.map((w, i) => recLine(`r${i + 1}`, w, w + 2, 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(8.5)
    expect(FakeAudio.starts.filter((x) => x.line === "clip").map((x) => x.pos)).toEqual([0])
    const zero = originalHeardAt(0)!
    for (const [i, c] of cells.slice(1).entries()) {
      expect(memStart(c.id)).toEqual({ when: expect.closeTo(zero + (i + 1) * 2, 3), offset: 0 })
    }
  })
})

describe("review finding 10: a take not on the device is downloaded once (AQU-2501)", () => {
  it("the next line's take is fetched once, for memory: its made-ready player takes the same bytes, and the line playing on a stream is not fetched again", async () => {
    const { fetchCellAudio, getCellAudioStreamUrl } = await import("./upload")
    vi.mocked(fetchCellAudio).mockClear()
    vi.mocked(getCellAudioStreamUrl).mockClear()
    startQueue(ctxFor(["m1", "m2", "m3"].map((id) => bookLine(id, 2))), 0)
    await settle()
    await run(1)
    const fetched = (line: string) => vi.mocked(fetchCellAudio).mock.calls.filter(([a]) => lineOf((a as { audioId: string }).audioId + ".") === line).length
    const streamed = (line: string) => vi.mocked(getCellAudioStreamUrl).mock.calls.filter(([a]) => lineOf((a as { audioId: string }).audioId + ".") === line).length
    // Line 1 plays on a stream (nothing was on the device at Play): that is its one download.
    expect([fetched("m1"), streamed("m1")]).toEqual([0, 1])
    // Line 2's take: one whole-file download, for memory, and no stream for its made-ready player.
    expect([fetched("m2"), streamed("m2")]).toEqual([1, 0])
    await run(2)
    expect(memStart("m2")).toEqual({ when: expect.closeTo(zeroAt() + 2, 6), offset: 0 })
    expect([fetched("m2"), streamed("m2")]).toEqual([1, 0])
  })
})
