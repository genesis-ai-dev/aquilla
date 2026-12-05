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
  __resetPlayerCeilingForTests,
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
  startQueueAtTime,
  stopQueue,
  updateQueueCells,
  type PlayContext,
} from "./play-queue"
import { __resetMemoryClipsForTests } from "./memory-clips"
import { HOLD_PATIENCE_MS } from "./hold-rules"
import { __resetMixerForTests } from "./mixer"
import { __resetMicHoldForTests, setMicHeld } from "./mic-hold"
import { getOutputContext, resetOutputContextForTests } from "./output-context"
import { audioCacheGet, audioCacheGetRange } from "./bytes-cache"
import { decodeWavFixture, wavFixtureBytes, type FixtureBuffer } from "./__fixtures__/wav-recording"
import { setSkipSilentLinesPref } from "@/lib/store/skip-silent-lines-pref"
import { playedProgramme } from "@/lib/timeline/programme"
import type { CellData } from "@/hooks/useCells"

/** AQU-2501 (stage 1): WAV recordings whose bytes are made as they are read
 *  (__fixtures__/wav-recording), by audio id, and their length in seconds. */
const fixtureWavs = vi.hoisted(() => new Map<string, number>())
/** (Stage 3 fix review, finding 1): audio ids whose stream address fails (a 500), and every address asked for. */
const streams = vi.hoisted(() => ({ fail: new Set<string>(), asked: [] as string[] }))
/** (Browser-fix review, finding 3): the store failing (a 5xx, an outage) — asked whether it has a clip, it cannot say. */
const store = vi.hoisted(() => ({ down: false }))
/** (Re-check review, finding 1): lines whose next whole download fails, once each. */
const fetchFails = vi.hoisted(() => new Set<string>())
vi.mock("./upload", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchCellAudio: vi.fn(async (args: { audioId: string }) => {
    if (fetchFails.delete(/audio-([a-z0-9]+)-/.exec(args.audioId)?.[1] ?? "")) throw new Error("audio fetch failed (503): try again")
    return new TextEncoder().encode(args.audioId)
  }),
  fetchCellAudioRange: vi.fn(async (args: { audioId: string; start: number; end: number }) => {
    const { wavFixtureBytes } = await import("./__fixtures__/wav-recording")
    const sec = fixtureWavs.get(args.audioId)
    return (sec != null ? wavFixtureBytes(args.audioId, sec, args.start, args.end) : null) ?? new Uint8Array(0)
  }),
  getCellAudioStreamUrl: vi.fn(async (args: { audioId: string; ext: string }) => {
    streams.asked.push(args.audioId)
    if (streams.fail.has(args.audioId)) throw new Error("HTTP 500")
    return `http://stream.test/${args.audioId}.${args.ext}`
  }),
  // A take that fails to load is asked whether it is still in the store.
  probeCellAudioPresent: vi.fn(async () => (store.down ? "unknown" : "present")),
}))
// The device's copy: a range of it, and whether it is there, answer as its
// whole bytes do (AQU-2501, stage 1).
vi.mock("./bytes-cache", () => {
  const audioCacheGet = vi.fn(async (_id: string, _ext?: string): Promise<Uint8Array | null> => null)
  return {
    audioCacheGet,
    audioCacheGetRange: vi.fn(async (id: string, ext: string, a: number, b: number) => (await audioCacheGet(id, ext))?.slice(a, b) ?? null),
    audioCacheHas: vi.fn(async (id: string, ext: string) => (await audioCacheGet(id, ext)) != null),
    audioCachePut: vi.fn(async () => {}),
  }
})

/** What the run told the person (stage 3 review, finding 2: a refused start is said). */
const said = vi.hoisted(() => ({ tap: 0, skipped: [] as { line: string; at: number }[] }))
vi.mock("./hold-notice", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sayTapToHear: vi.fn(() => { said.tap++ }),
  sayLineSkipped: vi.fn((line: string) => { said.skipped.push({ line, at: performance.now() }) }),
}))

/** How long a fake player takes to make a sound after `play()`. */
const PLAYER_START_SEC = 0.09
/** (Review 2, Nov 9): each start is PLAYER_START_SEC ± this, from a seeded
 *  draw, as a browser's starts vary a little; 0: exactly. */
let startJitterSec = 0
let jitterSeed = 1
/** A seek on the original takes this long to land (0: at once). */
let seekDelaySec = 0
/** (Review 2, Nov 9, finding 7): a browser fires `play` a task after play()
 *  is called, never inside it; true: at once, as the fakes used to. */
let playEventAtOnce = false
function startDelay(): number {
  if (!startJitterSec) return PLAYER_START_SEC
  jitterSeed = (jitterSeed * 1103515245 + 12345) & 0x7fffffff
  return PLAYER_START_SEC + ((jitterSeed / 0x7fffffff) * 2 - 1) * startJitterSec
}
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
  /** AQU-2501 (stage 1): what was scheduled on it, on the audio clock. */
  events: { kind: "set" | "ramp"; value: number; time: number }[] = []
  setValueAtTime(value: number, time: number) { this.value = value; this.events.push({ kind: "set", value, time }) }
  linearRampToValueAtTime(value: number, time: number) { this.events.push({ kind: "ramp", value, time }) }
  cancelScheduledValues() {}
}
class StubGain {
  static all: StubGain[] = []
  gain = new StubParam()
  constructor() { StubGain.all.push(this) }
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
    // AQU-2501 (stage 1): a fixture WAV (or a window of one), really read.
    const wav = decodeWavFixture(b)
    if (wav) return Promise.resolve(Object.assign(wav, { line: lineOf(wav.id + ".") }) as unknown as AudioBuffer)
    const line = lineOf(new TextDecoder().decode(b))
    const duration = decodedLengths.get(line) ?? lengths.get(line) ?? 2
    return Promise.resolve({ duration, length: duration * 48000, numberOfChannels: 1, sampleRate: 48000, line } as unknown as AudioBuffer)
  }
}
let ctx: StubCtx

class FakeAudio {
  /** (Review 2, Nov 9): lines whose players the browser will not start (no tap). */
  static refuse = new Set<string>()
  /** …and lines whose players say they play but never move (a stream that stalls). */
  static stuck = new Set<string>()
  /** (Stage 3 review, finding 1): how long a new player takes to load before
   *  it can play — `canplay` then, and not before (0: at once). */
  static loadSec = 0
  /** (Stage 3 review, finding 2): Safari's rule — a player is refused unless it
   *  was first played inside a tap (`inTap`); once played, it may play again. */
  static tapRule = false
  static inTap = false
  /** (Stage 3 fix review, finding 1): lines whose players fail to load (an error, not `canplay`). */
  static failLoad = new Set<string>()
  private unlocked = false
  static instances: FakeAudio[] = []
  /** Every seek, in order. */
  static seeks: { line: string; to: number }[] = []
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
    FakeAudio.seeks.push({ line: this.line, to: v })
    this.pos = v
    // (Review 2, Nov 9): a seek on the original that takes a while (a stream).
    if (seekDelaySec > 0 && this.line === "clip") this.seekingUntil = ctx.currentTime + seekDelaySec
    if (this.movingAt != null) this.movingAt = Math.max(this.movingAt, ctx.currentTime, this.seekingUntil)
  }
  private seekingUntil = -Infinity
  /** (Fourth browser run, 15-f): the original's seek still landing — a cue
   *  waits for it (its `seeked`, and a `canplay` while it lands). */
  get seeking(): boolean { return this.line === "clip" && ctx.currentTime < this.seekingUntil }
  private seekedFns: (() => void)[] = []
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
  /** The line it was made for (its src is emptied when it is let go). */
  readonly madeFor: string
  constructor(src: string) {
    this.src = src
    this.madeFor = lineOf(src)
    this.duration = lengths.get(lineOf(src)) ?? 600
    FakeAudio.instances.push(this)
    if (FakeAudio.loadSec > 0) {
      this.readyState = 0
      setTimeout(() => this.loaded(), FakeAudio.loadSec * 1000)
    } else queueMicrotask(() => this.onloadedmetadata?.())
  }
  private canplayFns: (() => void)[] = []
  /** Loaded: it can play, and one told to play while it loaded starts now. */
  private loaded(): void {
    if (this.src === "") return
    if (FakeAudio.failLoad.has(this.line)) {
      this.error = { code: 2 } as never
      this.onerror?.()
      return
    }
    this.readyState = 4
    this.onloadedmetadata?.()
    this.oncanplay?.()
    for (const f of this.canplayFns.splice(0)) f()
    if (!this.paused && this.movingAt === Infinity && !FakeAudio.stuck.has(this.line)) {
      this.movingAt = ctx.currentTime + startDelay() / this.playbackRate
      if (this.lastStart) this.lastStart.heardAt = this.movingAt
    }
  }
  get line(): string { return lineOf(this.src) }
  async play(): Promise<void> {
    if (!this.paused || this.src === "") return
    if (FakeAudio.refuse.has(this.line)) throw new DOMException("play() needs a tap", "NotAllowedError")
    if (FakeAudio.tapRule && !this.unlocked && !FakeAudio.inTap) throw new DOMException("play() needs a tap", "NotAllowedError")
    this.unlocked = true
    this.paused = false
    this.ended = false
    this.movingAt = FakeAudio.stuck.has(this.line) || this.readyState < 3 ? Infinity : Math.max(ctx.currentTime + startDelay() / this.playbackRate, this.seekingUntil)
    this.lastStart = { line: this.line, pos: this.pos, calledAt: ctx.currentTime, heardAt: this.movingAt, el: this }
    FakeAudio.starts.push(this.lastStart)
    if (playEventAtOnce) this.onplay?.()
    else setTimeout(() => { if (!this.paused) this.onplay?.() }, 0)
  }
  private lastStart: (typeof FakeAudio.starts)[number] | null = null
  pause(): void {
    if (this.paused) return
    // Paused before it was heard, it made no sound: no start at all (a player
    // played and paused at once inside a tap, a start let go at once).
    if (this.lastStart && ctx.currentTime < this.lastStart.heardAt) FakeAudio.starts.splice(FakeAudio.starts.indexOf(this.lastStart), 1)
    else if (this.lastStart) this.lastStart.endAt = ctx.currentTime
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
    if (this.seekedFns.length > 0 && !this.seeking) for (const f of this.seekedFns.splice(0)) f()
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
    if ((type === "canplay" || type === "seeked") && this.seeking) this.seekedFns.push(fn)
    else if (type === "canplay" && this.readyState < 3) this.canplayFns.push(fn)
    else if (type === "canplay" || type === "seeked") queueMicrotask(fn)
  }
  removeEventListener(_type: string, fn: () => void): void {
    this.canplayFns = this.canplayFns.filter((f) => f !== fn)
  }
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
 * `uncuttable` (AQU-2501, stage 1): one of the app's clips memory cannot hold
 * at 1× — `takeSec` of a three-hour webm, a format it cannot cut, too long to
 * decode whole — so it streams on a player from the app's own store.
 * `leadMs`: a pause left before the take. `layerAtMs`: a short take on Track 1
 * that far into the line.
 */
function bookLine(
  id: string,
  takeSec: number,
  opts: { player?: boolean; uncuttable?: boolean; leadMs?: number; pullBackMs?: number; layerAtMs?: number; layerSec?: number } = {},
): CellData {
  lengths.set(id, takeSec)
  const mainId = opts.player || opts.uncuttable ? `audio-${id}-1700000000-main.webm` : `audio-${id}-1700000000-main.wav`
  const url = opts.player ? `http://audio.test/${id}.webm` : `frontier-audio://${mainId}`
  const offsetMs = opts.leadMs ?? (opts.pullBackMs != null ? -opts.pullBackMs : undefined)
  const attachments: Record<string, unknown> = {
    [mainId]: {
      type: "audio", url, slot: "recording", durationMs: takeSec * 1000,
      ...(opts.uncuttable ? { durationMs: 3 * 3600 * 1000, trimEndMs: takeSec * 1000 } : {}),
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
  startJitterSec = 0
  jitterSeed = 1
  seekDelaySec = 0
  playEventAtOnce = false
  FakeAudio.refuse.clear()
  FakeAudio.stuck.clear()
  FakeAudio.loadSec = 0
  FakeAudio.tapRule = false
  FakeAudio.inTap = false
  FakeAudio.failLoad.clear()
  streams.fail.clear()
  streams.asked = []
  store.down = false
  fetchFails.clear()
  said.tap = 0
  said.skipped = []
  FakeAudio.instances = []
  FakeAudio.seeks = []
  FakeAudio.starts = []
  StubSource.all = []
  StubGain.all = []
  lengths.clear()
  decodedLengths.clear()
  fixtureWavs.clear()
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
  __resetMicHoldForTests()
})

describe("each line's own take starts where the programme says, and the error never adds up (AQU-2501)", () => {
  // AQU-2501 (stage 3): the one rule for a take memory cannot hold — on a
  // player, it starts when its player starts (its start delay after its line's
  // moment, as on dev) and plays out to its own end. Nothing waits for it to
  // move, nothing is started early, and the clock never follows it, so a
  // player's lateness is never passed on. (Stage 3 review, finding 1): its
  // player is loaded during the line before (the prepare-ahead rule), so its
  // line opens at once, and nothing at all adds up.
  it("five lines on players that each take 90 ms to start: each is heard its start delay after its line's moment, every line alike, never over the one before, and nothing adds up", async () => {
    const cells = ["p1", "p2", "p3", "p4", "p5"].map((id) => bookLine(id, 2, { player: true }))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(11)
    // Each take against the one before: its line's length, to the ms. (Line
    // 1's player is started as the clock is anchored, its few ms of lead ahead,
    // so line 2 comes those few ms more after it.)
    for (let i = 1; i < cells.length; i++) {
      const gap = heardAt(cells[i].id)! - heardAt(cells[i - 1].id)! - 2
      expect(gap).toBeGreaterThanOrEqual(i === 1 ? 0 : -0.001)
      expect(gap).toBeLessThanOrEqual(i === 1 ? 0.006 : 0.001)
    }
    // Each heard whole, and never over the one before.
    const spans = playerSpans(cells.map((c) => c.id))
    expect(spans.map((x) => x.line)).toEqual(["p1", "p2", "p3", "p4", "p5"])
    expect(worstOverlapMs(spans)).toBe(0)
    for (const x of spans) expect(x.to - x.from).toBeCloseTo(2, 2)
  })

  it("…and one line on a player followed by four from memory: the player is heard its start delay late, the four after it exact against Play — its lateness is never passed on", async () => {
    const cells = [bookLine("p1", 2, { player: true }), ...["m2", "m3", "m4", "m5"].map((id) => bookLine(id, 2))]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(10.6)
    const pressed = FakeAudio.starts[0].calledAt
    const fromPlayMs = cells.map((c, i) => Math.round((heardAt(c.id)! - pressed - i * 2) * 1000))
    expect(fromPlayMs[0]).toBe(90)
    // The takes from memory on the clock, from Play: its own lead, no more.
    for (const ms of fromPlayMs.slice(1)) expect(ms).toBeLessThanOrEqual(6)
    for (let i = 2; i < cells.length; i++) expect(memStart(cells[i].id)!.when - memStart(cells[i - 1].id)!.when).toBeCloseTo(2, 9)
    // The player's last moment plays out, uncut, under line 2's first.
    const p1 = playerSpans(["p1"])[0]
    expect(p1.to - p1.from).toBeCloseTo(2, 2)
  })

  it("lines from memory: each take after the first starts on the very audio-clock sample the programme gives it", async () => {
    const cells = ["m1", "m2", "m3", "m4", "m5"].map((id) => bookLine(id, 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(10.6)
    // (AQU-2501, stage 2): Play waited for line 1's take to be decoded, so it
    // too is a buffer, and programme 0 is its first sample; the rest are
    // buffers, each on the sample the programme gives it from there.
    expect(FakeAudio.starts).toEqual([])
    const programmeZero = sourcesOf("m1")[0].started!.when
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
/** …and ten lines over an original with gaps, takes from memory. */
const JITTERED_TEN_UNDER_ORIGINAL_MS = { takes: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }

/** Programme 0 on the audio clock: when line 1's take was heard. (AQU-2501,
 *  stage 2: Play waits for a take memory can hold to be decoded, and it
 *  starts on the clock from there; a take on a player — memory cannot hold
 *  it — is waited for by the clock, so programme 0 is when it sounded.) */
const zeroAt = (): number => {
  const fromMemory = StubSource.all.filter((s) => s.started).map((s) => Math.max(s.started!.when, 0))
  const onPlayer = FakeAudio.starts.filter((s) => s.line !== "clip").map((s) => s.heardAt)
  return Math.min(...fromMemory, ...onPlayer)
}

describe("the playhead, the line playing and the transport follow the same clock (AQU-2501)", () => {
  // AQU-2501 (stage 3): the line changes, and the playhead with it, on the
  // clock; a take on a late player plays out its last moment under the next.
  it("the line shown as playing and the playhead change on the clock; a take on a late player plays its last moment out, uncut, under the next line", async () => {
    startQueue(ctxFor(["p1", "p2", "p3"].map((id) => bookLine(id, 2, { player: true }))), 0)
    await settle()
    await run(2.03)
    // Line 1's player started 90 ms late and still has its last moment to play.
    expect(FakeAudio.starts[0].el.paused).toBe(false)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "p2" })
    expect(getQueueProgress().currentTime).toBeGreaterThanOrEqual(2)
    expect(getQueueProgress().currentTime).toBeLessThan(2.03)
    // Its take ends, whole, under line 2.
    await run(0.1)
    expect(FakeAudio.starts[0].el.paused).toBe(true)
    expect(FakeAudio.starts[0].el.currentTime).toBeCloseTo(2, 2)
    expect(pool().filter((e) => e.cellId === "p1")).toEqual([])
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "p2" })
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
    await run(4.05)
    // Line 2's player started at its moment on the clock and is 90 ms late:
    // past programme 4.0 it still has its last moment.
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
    const pausedAtClock = ctx.currentTime
    pauseQueue()
    await settle()
    expect(early.stoppedAt).not.toBeNull()
    const pausedAt = getQueueProgress().currentTime
    // (Programme 0 is line 1's first sample, from memory: stage 2.)
    expect(pausedAt).toBeCloseTo(pausedAtClock - zeroAt(), 6)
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
    // …which plays on, uncut, to its own end. (Stage 2: from memory too.)
    const m1 = sourcesOf("m1")[0]
    expect(m1.stoppedAt).toBeNull()
    await run(0.5)
    expect(m1.endedFired).toBe(true)
    expect(m1.started!.when + m1.started!.duration).toBeCloseTo(zero + 2, 6)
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

  // (Stage 3 review, finding 8): lateness that adds up at each hand-over
  // across lines stepped over was caught by the one test above only.
  it("five takes, each after an unrecorded line stepped over: each follows the one before at once, the last as exact as the first — nothing adds up", async () => {
    setSkipSilentLinesPref(true)
    const ids = ["m1", "m2", "m3", "m4", "m5"]
    const cells = ids.flatMap((id, i) => (i === 0 ? [bookLine(id, 2)] : [unrecorded(`u${i}`), bookLine(id, 2)]))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(10.3)
    const zero = zeroAt()
    for (const [i, id] of ids.entries()) expect(memStart(id)).toEqual({ when: expect.closeTo(zero + 2 * i, 6), offset: 0 })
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

  // (Stage 3 fix review, finding 6): a re-flow keeps a take handed over ahead
  // when its moment did not move, so a volume change made meanwhile was not
  // heard until the next time through.
  it("a volume change to the next line's take, already handed to the mixer ahead, is heard this time through — on the same sound, its moment kept", async () => {
    const cells = [bookLine("m1", 2), bookLine("m2", 2), bookLine("m3", 2)]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(2.5) // line 2 playing; line 3 handed over for its moment
    const m3 = sourcesOf("m3")
    expect(m3).toHaveLength(1)
    const marks = StubGain.all.map((g) => g.gain.events.length)
    const quieter = cells.map((c) => c.id !== "m3" ? c : {
      ...c,
      attachments: { "audio-m3-1700000000-main.wav": { ...(c.attachments as Record<string, object>)["audio-m3-1700000000-main.wav"], gainDb: -12 } },
    } as unknown as CellData)
    updateQueueCells(quieter)
    await settle()
    const level = Math.pow(10, -12 / 20)
    const set = StubGain.all.some((g, i) => g.gain.events.slice(marks[i] ?? 0).some((e) => e.kind === "set" && Math.abs(e.value - level) < 1e-6))
    expect(set).toBe(true)
    await run(2)
    expect(sourcesOf("m3")).toEqual(m3) // the same sound, on its sample
    expect(memStart("m3")!.when - memStart("m2")!.when).toBeCloseTo(2, 6)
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
  // AQU-2501 (stage 3): at another speed every take is on a player (a buffer
  // cannot change speed and keep its pitch): each starts when its player
  // starts, the same start delay on every line. (Stage 3 review, finding 1):
  // and the prepare-ahead rule loads each line's player during the line
  // before, so nothing holds at a line change and nothing adds up.
  it("at 1.5×, on players only: each line lasts its take at that speed, each take its start delay late, the same on every line, to the ms", async () => {
    setQueueRate(1.5)
    const ids = ["m1", "m2", "m3", "m4"]
    startQueue(ctxFor(ids.map((id) => bookLine(id, 3))), 0)
    await settle()
    await run(8.4)
    expect(StubSource.all).toEqual([])
    // Each against the one before: its line at that speed, to the ms (line 2
    // after line 1 those few ms of the clock's lead more, as above).
    for (let i = 1; i < ids.length; i++) {
      const gap = heardAt(ids[i])! - heardAt(ids[i - 1])! - 2
      expect(gap).toBeGreaterThanOrEqual(i === 1 ? 0 : -0.001)
      expect(gap).toBeLessThanOrEqual(i === 1 ? 0.006 : 0.001)
    }
    expect(worstOverlapMs(playerSpans(ids))).toBe(0)
  })

  // (Stage 3 fix review, finding 9): it used to carry on from where its player
  // was paused — its start delay behind the clock — and start late again:
  // two start delays behind, its end over the next take's start.
  it("at 1.5×, Pause and Play mid-line: the take on its player carries on from where the clock is — one start delay late, as on every line — and never over the next take", async () => {
    setQueueRate(1.5)
    const ids = ["m1", "m2", "m3", "m4"]
    const cells = ids.map((id) => bookLine(id, 3))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(3) // line 2, halfway
    pauseQueue()
    await settle()
    const pausedAt = getQueueProgress().currentTime
    await run(1)
    await resumeQueue()
    await settle()
    await run(6)
    const m2 = FakeAudio.starts.filter((x) => x.line === "m2")
    expect(m2).toHaveLength(2)
    expect(Math.abs(m2[1].pos - (pausedAt - placeOf(cells, "m2")))).toBeLessThanOrEqual(0.002)
    expect(worstOverlapMs(playerSpans(["m2", "m3"]))).toBeLessThanOrEqual(1)
    expect(heardAt("m4")! - heardAt("m3")!).toBeCloseTo(2, 2)
  })

  // (Browser re-check, Nov 12, E2): at another speed the first sound came
  // 194-317 ms after Play: line 1's player was made and loaded only then.
  // Paused at a cue — the playhead come to rest, or the speed chosen there —
  // its player is made ready, so Play only has to start it.
  for (const how of ["cued at 1.5×", "cued at 1×, then 1.5× chosen"] as const) it(`at another speed, ${how}: Play starts line 1's take its start delay after the press — its player was loaded while paused`, async () => {
    FakeAudio.loadSec = 0.15
    if (how === "cued at 1.5×") setQueueRate(1.5)
    startQueueAtTime(ctxFor(["m1", "m2"].map((id) => bookLine(id, 3))), 0, { play: false })
    await settle()
    if (how !== "cued at 1.5×") setQueueRate(1.5)
    await run(0.5) // resting there
    expect(FakeAudio.starts).toEqual([])
    const pressed = ctx.currentTime
    await resumeQueue()
    await settle()
    await run(1)
    expect(heardAt("m1")! - pressed).toBeCloseTo(PLAYER_START_SEC / 1.5, 2)
  })

  // (Re-check review, finding 3): on a page with no audio context yet memory
  // cannot say it holds the take (a cue's own decode ahead usually opens one
  // first; nothing does while the microphone is held), and only the speed
  // keeps a player from being made at the cue (the browser pass's item 2).
  for (const context of ["an audio context open", "no audio context until Play"] as const) it(`…and cued at 1× with ${context}: no player is made for it (from memory at Play)`, async () => {
    FakeAudio.loadSec = 0.15
    if (context === "no audio context until Play") {
      resetOutputContextForTests()
      __resetMixerForTests()
      setMicHeld(true)
    }
    startQueueAtTime(ctxFor(["m1", "m2"].map((id) => bookLine(id, 3))), 0, { play: false })
    await settle()
    await run(0.5)
    expect(FakeAudio.instances.filter((a) => a.madeFor === "m1")).toEqual([])
    setMicHeld(false)
    await resumeQueue()
    await settle()
    await run(1)
    expect(heardSourcesOf("m1")).toHaveLength(1)
    expect(FakeAudio.starts.filter((x) => x.line === "m1")).toEqual([])
  })

  // (Browser-fix review, note 5): a speed change is a change: back at 1×, the
  // take on a player from the other speed goes back to memory at its place —
  // also when the change comes just as its line opened and its player was
  // told to play (in WebKit that take was never heard).
  for (const afterMs of [5, 600]) it(`at 1.5×, the speed back to 1× ${afterMs} ms into line 2: its take carries on from memory where the clock is, its player stopped, and line 3 from memory on its sample after it`, async () => {
    FakeAudio.loadSec = 0.04
    setQueueRate(1.5)
    const cells = ["m1", "m2", "m3"].map((id) => bookLine(id, 3))
    startQueue(ctxFor(cells), 0)
    await settle()
    while (!FakeAudio.starts.some((x) => x.line === "m2")) await run(0.001)
    await run(afterMs / 1000)
    const changedAt = ctx.currentTime
    const placeAtChange = getQueueProgress().currentTime - placeOf(cells, "m2")
    setQueueRate(1)
    await settle()
    await run(6)
    // Line 2's take: one sound from memory, from where the clock was.
    const m2 = heardSourcesOf("m2")
    expect(m2).toHaveLength(1)
    expect(m2[0].started!.offset).toBeCloseTo(placeAtChange, 1)
    expect(m2[0].started!.when - changedAt).toBeLessThan(0.05)
    // Its player: not heard after the change (told to play 5 ms before it, never heard at all).
    for (const p of FakeAudio.starts.filter((x) => x.line === "m2")) expect(p.endAt).toBeLessThanOrEqual(changedAt + 0.002)
    // Line 3: from memory, as line 2's take ends on the clock.
    const m3 = heardSourcesOf("m3")
    expect(m3).toHaveLength(1)
    expect(m3[0].started!.when).toBeCloseTo(m2[0].started!.when + (3 - m2[0].started!.offset), 2)
    expect(getQueueState().kind).toBe("idle")
  })

  // (Stage 3 review, finding 1): a real player takes a while to load (40 ms in
  // Chromium from a blob, longer on Safari or an iPad). Opened cold as its line
  // opened, each line held for it — the music and the original stopped at every
  // line change, and the waits added up line after line.
  for (const loadMs of [40, 150]) {
    it(`at 1.5×, on players that take ${loadMs} ms to load: each line's player is loaded during the line before, so no line after the first holds, the music under them never stops, and nothing adds up`, async () => {
      FakeAudio.loadSec = loadMs / 1000
      setQueueRate(1.5)
      const ids = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"]
      const cells = ids.map((id, i) => bookLine(id, 1.5, i === 0 ? { layerAtMs: 0, layerSec: 14 } : {}))
      const pressed = ctx.currentTime
      startQueue(ctxFor(cells), 0)
      await settle()
      const kinds = new Set<string>()
      for (let t = 0; t < 9; t += 0.05) {
        await run(0.05)
        if (ctx.currentTime - pressed > 1.2) kinds.add(getQueueState().kind)
      }
      // Each take against where the timeline lays it at 1.5×, from Play: the
      // first player's load (line 1 has no line before it), then its start
      // delay — the same on every line after it. (Line 1's player is started as
      // the clock is anchored, its few ms of lead ahead: so it is those ms less.)
      const late = ids.map((id) => heardAt(id)! - (pressed + placeOf(cells, id) / 1.5))
      expect(late[0]).toBeLessThanOrEqual(loadMs / 1000 + PLAYER_START_SEC / 1.5 + 0.008)
      expect(late[1] - late[0]).toBeGreaterThanOrEqual(0)
      expect(late[1] - late[0]).toBeLessThanOrEqual(0.007)
      for (let i = 2; i < ids.length; i++) expect(Math.abs(late[i] - late[1])).toBeLessThanOrEqual(0.001)
      // Nothing held after line 1: the music under the lines played on, once.
      expect([...kinds]).toEqual(["playing"])
      const bed = FakeAudio.starts.filter((x) => x.line === "s1x")
      expect(bed).toHaveLength(1)
      expect(bed[0].endAt).toBeUndefined()
    })
  }

  // (Stage 3 fix review, finding 1): the made-ready player of a take whose load
  // fails used to be made again on every 60 ms beat — 17 players and 17
  // stream addresses a second, for as long as the line before it played.
  for (const failing of ["its player", "its stream address"] as const) {
    it(`at 1.5×, the next line's take whose ${failing} fails is made ready once during the line before, asked for again only as its own line opens, then left out`, async () => {
      FakeAudio.loadSec = 0.04
      if (failing === "its player") FakeAudio.failLoad.add("s3")
      else streams.fail.add("audio-s3-1700000000-main")
      setQueueRate(1.5)
      const ids = ["s1", "s2", "s3", "s4", "s5"]
      startQueue(ctxFor(ids.map((id) => bookLine(id, 3))), 0)
      await settle()
      await run(20) // line 3 holds the patience for it
      expect(streams.asked.filter((a) => a === "audio-s3-1700000000-main")).toHaveLength(2)
      expect(FakeAudio.instances.filter((a) => a.madeFor === "s3")).toHaveLength(failing === "its player" ? 2 : 0)
      expect(heardAt("s4")).not.toBeNull()
      expect(heardAt("s5")).not.toBeNull()
      expect(getQueueState().kind).toBe("idle")
    })
  }

  // (Browser pass, Nov 12, failure 7): with the server failing for every take
  // at 1.5×, all eight lines were named within 2 s and the run ended.
  it("at 1.5×, every take's player failing: each line holds for its take the patience there, then is named — one line at a time, never ahead of its own line", async () => {
    setQueueRate(1.5)
    FakeAudio.loadSec = 0.04
    const ids = ["f1", "f2", "f3", "f4"]
    for (const id of ids) FakeAudio.failLoad.add(id)
    store.down = true // the server failing: asked whether it has them, it cannot say
    const t0 = performance.now()
    startQueue(ctxFor(ids.map((id) => bookLine(id, 3))), 0)
    await settle()
    await run(3)
    expect(said.skipped).toEqual([])
    expect(getQueueState()).toMatchObject({ kind: "loading", cellId: "f1" })
    await run(HOLD_PATIENCE_MS / 1000 * 2 + 1)
    expect(said.skipped.map((x) => x.line)).toEqual(["line 1", "line 2"])
    expect(said.skipped[1].at - said.skipped[0].at).toBeGreaterThanOrEqual(HOLD_PATIENCE_MS - 50)
    expect(said.skipped[0].at - t0).toBeGreaterThanOrEqual(HOLD_PATIENCE_MS - 50)
    // Asked for twice each at most: made ready ahead, then as its line opened.
    for (const id of ["f2", "f3"]) expect(streams.asked.filter((a) => a === `audio-${id}-1700000000-main`).length).toBeLessThanOrEqual(2)
  })

  // (Browser-fix review, finding 3): a take only a player can play whose
  // player fails though the store has its clip — a format the browser refuses,
  // a broken file — is known never to come: passed at once, and said, as the
  // hold rules say. (As a player first loads, a server failing and a format
  // refused are the same error, so the store is asked.) With the store failing
  // too, it is a failed read: its line holds the patience.
  for (const down of [false, true]) it(down
    ? "…and with the store failing as well: its line holds for it the patience, then it is named and the run carries on"
    : "at 1×, a take on a player that fails though the store has it (a format the browser refuses): passed at once and named, and the next line's take comes in at once from memory", async () => {
    FakeAudio.loadSec = 0.04
    store.down = down
    FakeAudio.failLoad.add("u2")
    const t0 = performance.now()
    startQueue(ctxFor([bookLine("m1", 2), bookLine("u2", 2, { uncuttable: true }), bookLine("m3", 2)]), 0)
    await settle()
    await run(HOLD_PATIENCE_MS / 1000 + 6)
    const named = said.skipped.filter((x) => x.line === "line 2")
    expect(named).toHaveLength(1)
    const m3 = heardSourcesOf("m3")
    expect(m3).toHaveLength(1)
    const m3At = m3[0].started!.when - zeroAt()
    if (!down) {
      expect(named[0].at - t0).toBeLessThan(2000 + 300)
      expect(m3At).toBeLessThan(2 + 0.3)
    } else {
      expect(named[0].at - t0).toBeGreaterThanOrEqual(2000 + HOLD_PATIENCE_MS - 50)
      expect(m3At).toBeGreaterThanOrEqual(2 + HOLD_PATIENCE_MS / 1000 - 0.05)
    }
    expect(getQueueState().kind).toBe("idle")
  })

  // (Browser pass, Nov 12, failure 4): in Chromium at 2× a line change noticed
  // 74 ms late (0.148 s of the take's clip) had its made-ready player sought,
  // the run held for the seek, and every later line was 110 ms later.
  it("at 2×, a line change noticed 70 ms late: its take's player is adopted as it is — never sought, nothing holds — and the lines after it keep their moments", async () => {
    FakeAudio.loadSec = 0.04
    setQueueRate(2)
    const ids = ["s1", "s2", "s3", "s4", "s5", "s6"]
    const cells = ids.map((id) => bookLine(id, 3))
    const pressed = ctx.currentTime
    startQueue(ctxFor(cells), 0)
    await settle()
    while (heardAt("s2") == null) await run(0.001)
    while (!(ctx.currentTime >= heardAt("s2")! - PLAYER_START_SEC / 2 + 1.5 - 0.01)) await run(0.001)
    // The page busy: the audio clock and the players run on, no timer fires;
    // line 3's start is noticed 70 ms late.
    ctx.currentTime += 0.08
    for (const a of [...FakeAudio.instances]) a.pump()
    for (const x of [...StubSource.all]) x.pump(ctx.currentTime)
    await run(6)
    expect(FakeAudio.seeks.filter((x) => x.line === "s3" && x.to > 0.001)).toEqual([])
    const late = ids.map((id) => heardAt(id)! - (pressed + placeOf(cells, id) / 2))
    for (const i of [3, 4, 5]) expect(Math.abs(late[i] - late[1])).toBeLessThanOrEqual(0.001)
  })

  // (Re-check review, finding 3): over an original with gaps the original's
  // other player starts where its take is. At 2× a take's made-ready player
  // noticed within the adopt slop is adopted as it is, from its start, so the
  // original is too (not at the clock, 60 ms of heard time ahead of it). Past
  // the slop the take would have to be sought — its line would wait — so the
  // line opens at its start (finding 1), the take from its start and the
  // original with it.
  for (const lateMs of [60, 130]) it(`at 2×, over an original with gaps, line 3's change noticed ${lateMs} ms late: its original starts where its take is, the two together`, async () => {
    FakeAudio.loadSec = 0.04
    setQueueRate(2)
    const windows = [0, 4, 8, 12, 16]
    const cells = windows.map((w, i) => recLine(`g${i + 1}`, w, w + 3, 3))
    startQueue(ctxFor(cells), 0)
    await settle()
    while (heardAt("g2") == null) await run(0.001)
    while (!(ctx.currentTime >= heardAt("g2")! - PLAYER_START_SEC / 2 + 1.5 - 0.01)) await run(0.001)
    ctx.currentTime += lateMs / 1000 + 0.01 // the page busy: line 3's change noticed late
    for (const a of [...FakeAudio.instances]) a.pump()
    for (const x of [...StubSource.all]) x.pump(ctx.currentTime)
    await run(4)
    const take = FakeAudio.starts.find((x) => x.line === "g3")!
    const orig = FakeAudio.starts.find((x) => x.line === "clip" && x.pos >= 8 - 0.002 && x.pos < 11)!
    // The take from its start…
    expect(take.pos).toBeLessThan(0.002)
    // …and the original at the take's place, both heard together.
    expect(orig.pos - 8).toBeCloseTo(take.pos, 2)
    expect(Math.abs(orig.heardAt - take.heardAt)).toBeLessThanOrEqual(0.003)
  })

  // (Stage 3 review, finding 10): with no audio clock at all (no Web Audio, or
  // the microphone held before one was opened) every take is on a player and
  // the takes clock their lines, as before AQU-2501 — so each line still waits
  // its player's start delay, as on dev. Its player is loaded during the line
  // before all the same (the prepare-ahead rule), so it waits for nothing else.
  it("with no audio clock: the lines play in order, each take its player's start delay after the one before ended — never its load as well — and the run ends", async () => {
    resetOutputContextForTests()
    __resetMixerForTests()
    vi.stubGlobal("AudioContext", undefined)
    vi.stubGlobal("webkitAudioContext", undefined)
    FakeAudio.loadSec = 0.04
    const ids = ["n1", "n2", "n3", "n4", "n5", "n6"]
    startQueue(ctxFor(ids.map((id) => bookLine(id, 2))), 0)
    await settle()
    await run(6 * 2 + 2)
    expect(StubSource.all).toEqual([])
    const starts = ids.map((id) => FakeAudio.starts.find((x) => x.line === id && x.pos < 0.05)!)
    expect(starts.every(Boolean)).toBe(true)
    for (let i = 1; i < ids.length; i++) {
      const gap = starts[i].heardAt - starts[i - 1].endAt!
      expect(gap).toBeGreaterThanOrEqual(PLAYER_START_SEC - 0.001)
      expect(gap).toBeLessThanOrEqual(PLAYER_START_SEC + 0.002)
    }
    expect(getQueueState().kind).toBe("idle")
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
    // Line 4 as line 3's line ends on the clock: its start delay late, as line 3.
    expect(Math.abs(heardAt("p4")! - heardAt("p3")! - 2)).toBeLessThanOrEqual(0.005)
  })

  // (Stage 3): every line ends on the clock, as the timeline draws it.
  it("a take whose recording is shorter than its measured length: the rest of its line passes on the clock, and the next comes in at its place", async () => {
    decodedLengths.set("m2", 1.8) // measured 2 s, really 1.8 s
    startQueue(ctxFor(["m1", "m2", "m3", "m4"].map((id) => bookLine(id, 2))), 0)
    await settle()
    await run(7)
    const m2 = memStart("m2")!
    const m3 = memStart("m3")!
    expect(m3.when - m2.when).toBeCloseTo(2, 6)
    expect(m3.offset).toBe(0)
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

  // (Stage 3 fix review, finding 5): a trim that put the line's end a few ms
  // after the playhead — too close to give the take from memory its new end —
  // left that take playing its old end, 54 ms over the next take's start.
  for (const aheadMs of [2, 6, 9, 20]) {
    it(`a trim that ends the playing line ${aheadMs} ms after the playhead: its take stops at its new end, and the next take comes in on its first sample`, async () => {
      const cells = ["m1", "m2", "m3"].map((id) => bookLine(id, 2))
      startQueue(ctxFor(cells), 0)
      await settle()
      await run(3.0) // line 2, 1.0 s in, from memory
      const zero = zeroAt()
      const playhead = ctx.currentTime - zero
      const endInto = playhead - 2 + aheadMs / 1000
      const trimmed = cells.map((c) => c.id !== "m2" ? c : {
        ...c,
        attachments: { "audio-m2-1700000000-main.wav": { ...(c.attachments as Record<string, object>)["audio-m2-1700000000-main.wav"], trimEndMs: Math.round(endInto * 1000) } },
      } as unknown as CellData)
      updateQueueCells(trimmed)
      await settle()
      await run(1)
      const newEnd = zero + 2 + Math.round(endInto * 1000) / 1000
      // (Within the few ms the clock may be put back by, for the next take to
      // be handed over on its first sample.)
      for (const x of heardSourcesOf("m2")) {
        const stopsAt = x.stoppedAt ?? x.started!.when + x.started!.duration
        expect(stopsAt).toBeLessThanOrEqual(newEnd + 0.010)
      }
      expect(memStart("m3")!.offset).toBe(0)
      expect(memStart("m3")!.when).toBeGreaterThanOrEqual(newEnd - 0.004)
      expect(memStart("m3")!.when).toBeLessThanOrEqual(newEnd + 0.012)
    })
  }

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

// AQU-2471 (browser passes 6b and 6c): a take memory cannot hold plays on a
// player, made ready while the line before plays (the prepare-ahead rule), in
// the one seat kept for it under the ceiling (second browser pass, Nov 27).
describe("the player ceiling, for takes memory cannot hold (AQU-2471; AQU-2501, stage 3)", () => {
  const TRACKS = Array.from({ length: 15 }, (_, i) => `trk-${i + 1}`)
  beforeEach(() => {
    // An iPad, which reports itself as a Mac: 16 players.
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15" })
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 })
    __resetPlayerCeilingForTests()
    setQueueTargetSlots(["recording", ...TRACKS])
    setQueueLayerTrackSlots(TRACKS)
  })
  afterEach(() => {
    for (const key of ["userAgent", "maxTouchPoints"]) delete (navigator as unknown as Record<string, unknown>)[key]
    __resetPlayerCeilingForTests()
  })
  /** b1 (3 s, on a player) under fifteen 12 s layers on players, due 0.1 s
   *  apart from 0.1 s; b2 (2 s) pulled 1 s back over b1's end; b3. */
  const scene = (): CellData[] => {
    const b1 = bookLine("b1", 3, { player: true })
    const att = b1.attachments as Record<string, unknown>
    const sel: Record<string, string> = {}
    TRACKS.forEach((track, i) => {
      const id = `l${i + 1}`
      lengths.set(id, 12)
      const layerId = `audio-${id}-1700000500-layer.webm`
      sel[track] = layerId
      att[layerId] = { type: "audio", url: `http://audio.test/${id}.webm`, slot: track, durationMs: 12000, recordingsOffsetMs: (i + 1) * 100 }
    })
    ;(b1 as unknown as { selectedBySlot: Record<string, string> }).selectedBySlot = sel
    return [b1, bookLine("b2", 2, { player: true, pullBackMs: 1000 }), bookLine("b3", 2, { player: true })]
  }
  const sounding = () => FakeAudio.instances.filter((a) => !a.paused && a.src !== "")

  it("a line's own take on a player at the ceiling has its seat kept (second browser pass): b2's player is made ready while b1 plays, no layer is pushed out or held at the change, b1's take rings on under it, and the layer that had no seat waits — the next line's take keeps the seat b1 frees", async () => {
    startQueue(ctxFor(scene()), 0)
    await settle()
    await run(1.95)
    // b1's take and fourteen layers: the sixteenth seat is b2's, made ready.
    expect(sounding()).toHaveLength(15)
    const states: string[] = []
    for (let i = 0; i < 150; i++) {
      await run(0.001)
      states.push(getQueueState().kind)
    }
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
    const startsOf = (line: string) => FakeAudio.starts.filter((s) => s.line === line)
    // b1's take rings on; no layer gave up its seat, and none was held.
    expect(FakeAudio.instances.find((a) => a.line === "b1")!.paused).toBe(false)
    expect(sounding()).toHaveLength(16)
    for (let i = 1; i <= 14; i++) expect(startsOf(`l${i}`)).toHaveLength(1)
    expect(states).not.toContain("loading")
    // b1's take ends just after 3 s: the seat it frees is kept for b3's take
    // (made ready), not given to the layer that had none.
    await run(1.1)
    expect(FakeAudio.instances.filter((a) => a.line === "b3" && a.src !== "")).toHaveLength(1)
    expect(startsOf("l15")).toEqual([])
    expect(sounding().length).toBeLessThanOrEqual(16)
  })
})

// AQU-2471 (second browser pass, Nov 9; fixed Nov 27): with every player seat
// taken, the next line's take on a player could not be made ready, so its line
// opened it cold — and everything held together while it loaded, about a
// fifth of a second. One seat is kept for it: a layer that comes due takes
// every other free seat, and a made-ready layer player gives way to it.
describe("one seat kept for the next line's take on a player, at the ceiling (second browser pass)", () => {
  const TRACKS = Array.from({ length: 15 }, (_, i) => `trk-${i + 1}`)
  beforeEach(() => {
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15" })
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 })
    __resetPlayerCeilingForTests()
    setQueueTargetSlots(["recording", ...TRACKS])
    setQueueLayerTrackSlots(TRACKS)
  })
  afterEach(() => {
    for (const key of ["userAgent", "maxTouchPoints"]) delete (navigator as unknown as Record<string, unknown>)[key]
    __resetPlayerCeilingForTests()
    FakeAudio.loadSec = 0
  })
  /** b1 (3 s, on a player) under fifteen 12 s layers on players, due 0.1 s apart; b2 and b3 after it. */
  const scene = (): CellData[] => {
    const b1 = bookLine("b1", 3, { player: true })
    const att = b1.attachments as Record<string, unknown>
    const sel: Record<string, string> = {}
    TRACKS.forEach((track, i) => {
      const id = `l${i + 1}`
      lengths.set(id, 12)
      const layerId = `audio-${id}-1700000500-layer.webm`
      sel[track] = layerId
      att[layerId] = { type: "audio", url: `http://audio.test/${id}.webm`, slot: track, durationMs: 12000, recordingsOffsetMs: (i + 1) * 100 }
    })
    ;(b1 as unknown as { selectedBySlot: Record<string, string> }).selectedBySlot = sel
    return [b1, bookLine("b2", 2, { player: true }), bookLine("b3", 2, { player: true })]
  }
  const sounding = () => FakeAudio.instances.filter((a) => !a.paused && a.src !== "")

  // The pass's own scene (6c): two earlier takes still ring when line 3 opens
  // (b1's 6 s take; b2's pulled back over it), fourteen layers fill the other
  // seats. The seat kept for b3 is taken by b2's ringing take, so a moment
  // before b3 is due the oldest layer gives up its seat for it — as it would at
  // b3's start (the line's own voice before an old layer) — and b3 is ready.
  it("two earlier takes still ringing when line 3 opens (the pass's 6c): the oldest layer gives up its seat a moment ahead, so line 3 opens on time with nothing held", async () => {
    FakeAudio.loadSec = 0.2
    const cells = scene()
    lengths.set("b1", 6)
    ;(cells[0].attachments as Record<string, { durationMs: number }>)["audio-b1-1700000000-main.webm"].durationMs = 6000
    cells[1] = bookLine("b2", 2, { player: true, pullBackMs: 3000 })
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(4)
    const states: string[] = []
    for (let i = 0; i < 150; i++) {
      await run(0.01)
      states.push(getQueueState().kind)
      expect(sounding().length).toBeLessThanOrEqual(16)
    }
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b3" })
    expect(states).not.toContain("loading")
    // Only the layer that gave up its seat stopped; none was held and started again.
    for (let i = 2; i <= 13; i++) expect(FakeAudio.starts.filter((x) => x.line === `l${i}`)).toHaveLength(1)
    // b1 and b2 still ring under b3, and b3 came in on its moment (5 s after b1).
    expect(FakeAudio.instances.find((a) => a.line === "b1")!.paused).toBe(false)
    expect(heardAt("b3")! - heardAt("b1")!).toBeLessThan(5 + 0.1)
  })

  // Review (Nov 27), finding 3: a sound that ends by itself before the line is
  // due is not cut early for its seat; the seat it frees is the one taken.
  it("…but a layer that ends by itself well before the line is due is heard to its end, and nothing else is cut", async () => {
    FakeAudio.loadSec = 0.2
    const cells = scene()
    lengths.set("b1", 6)
    ;(cells[0].attachments as Record<string, { durationMs: number }>)["audio-b1-1700000000-main.webm"].durationMs = 6000
    lengths.set("l1", 4.3) // from 0.1 s to 4.4 s: b3 is due at 5 s
    ;(cells[0].attachments as Record<string, { durationMs: number }>)["audio-l1-1700000500-layer.webm"].durationMs = 4300
    cells[1] = bookLine("b2", 2, { player: true, pullBackMs: 3000 })
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(5.5)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b3" })
    const l1 = FakeAudio.starts.filter((x) => x.line === "l1")
    expect(l1).toHaveLength(1)
    expect(l1[0].endAt).toBeGreaterThan(l1[0].heardAt + 4.2)
    for (let i = 2; i <= 14; i++) expect(FakeAudio.starts.filter((x) => x.line === `l${i}`)).toHaveLength(1)
    expect(heardAt("b3")! - heardAt("b1")!).toBeLessThan(5 + 0.1)
  })

  it("a player takes a fifth of a second to load: the next line's take is ready on its seat, so the line changes with nothing held and nothing late", async () => {
    FakeAudio.loadSec = 0.2
    const cells = scene()
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(2.5)
    // b1's take and fourteen layers sound; the sixteenth seat is b2's, made ready.
    expect(sounding()).toHaveLength(15)
    expect(FakeAudio.instances.filter((a) => a.line === "b2" && a.src !== "")).toHaveLength(1)
    const states: string[] = []
    for (let i = 0; i < 100; i++) {
      await run(0.01)
      states.push(getQueueState().kind)
      expect(sounding().length + (FakeAudio.instances.some((a) => a.line === "b3" && a.src !== "" && a.paused) ? 1 : 0)).toBeLessThanOrEqual(16)
    }
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
    expect(states).not.toContain("loading")
    // No layer was held and started again at the change.
    for (let i = 1; i <= 14; i++) expect(FakeAudio.starts.filter((x) => x.line === `l${i}`)).toHaveLength(1)
    // b2's take on its moment, not a load later.
    expect(heardAt("b2")! - heardAt("b1")!).toBeLessThan(3 + 0.1)
  })
})

// Review (Nov 27), finding 2: a line with a pause before its take. Its take's
// player, made ready during the line before, was let go as the line opened
// (the next line's was made ready instead), so the take opened cold at the
// end of the pause and everything held while it loaded.
describe("a line with a pause before its take, its take on a player (review finding 2)", () => {
  afterEach(() => { FakeAudio.loadSec = 0 })
  it("keeps the player made ready for it through the pause, and its take comes in on time, nothing held", async () => {
    FakeAudio.loadSec = 0.2
    startQueue(ctxFor([bookLine("p1", 2, { player: true }), bookLine("p2", 2, { player: true, leadMs: 500 }), bookLine("p3", 2, { player: true })]), 0)
    await settle()
    const states: string[] = []
    for (let i = 0; i < 300; i++) {
      await run(0.01)
      states.push(getQueueState().kind)
    }
    expect(states).not.toContain("loading")
    expect(FakeAudio.instances.filter((a) => a.madeFor === "p2")).toHaveLength(1)
    expect(heardAt("p2")! - heardAt("p1")!).toBeLessThan(2.5 + 0.05)
  })
})

describe("Play on a line whose take is on the device (AQU-2501)", () => {
  // (Browser pass, Nov 12): the page cues the run paused as it opens, before
  // there is any audio context; that cue gave line 1's take a player, and Play
  // started it — late (WebKit 0.18–0.49 s) and over line 2's take, or cutting
  // out moments in (Chromium); with a new music bed, a 35 ms hold 0.4 s in.
  for (const bed of [false, true]) {
    it(`a line cued paused before there is any audio context (the page just opened)${bed ? ", a new music bed under it" : ""}, then Play: line 1's take from memory on its sample, never on a player, nothing held once it plays`, async () => {
      vi.mocked(audioCacheGet).mockImplementation(async (audioId: string) => (audioId.endsWith("x-1700000000-layer") ? null : new TextEncoder().encode(audioId)))
      resetOutputContextForTests()
      const cells = [bookLine("m1", 2, bed ? { layerAtMs: 0, layerSec: 6 } : {}), bookLine("m2", 2), bookLine("m3", 2)]
      startQueueAtTime(ctxFor(cells), 0, { play: false })
      await settle()
      expect(FakeAudio.instances).toEqual([])
      await resumeQueue()
      await settle()
      await run(4.5)
      expect(FakeAudio.starts.filter((x) => x.line === "m1")).toEqual([])
      expect(sourcesOf("m1")).toHaveLength(1) // one sound, never held and started again
      expect(memStart("m1")!.offset).toBe(0)
      expect(memStart("m2")!.when - memStart("m1")!.when).toBeCloseTo(2, 6)
      if (bed) expect(memStart("m1x")!.when).toBeCloseTo(memStart("m1")!.when, 6)
    })
  }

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

  it("…and waits the same way for one that is not on the device: no player streams it, and it starts from memory once downloaded (stage 2)", async () => {
    startQueue(ctxFor([bookLine("m1", 2), bookLine("m2", 2)]), 0)
    await settle()
    await run(0.05)
    expect(FakeAudio.starts).toEqual([])
    expect(memStart("m1")).toEqual({ when: expect.any(Number), offset: 0 })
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
  // (Review 2, Nov 9, finding 3): judged against the line the clock is in.
  // (Stage 3, the freeze rule): every take within the decode horizon was
  // handed to the mixer ahead, so it played on its own sample through the
  // freeze; nothing is played late, and the run carries on where the clock is.
  it("a 6 s freeze: no take is played late over the next — the takes handed over ahead played on their samples through it — and the run carries on where the clock is", async () => {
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
    // Lines 3, 4 and 5 had been handed over: each played on its sample, whole,
    // from its start, the page frozen or not.
    for (const [i, id] of ["m3", "m4", "m5"].entries()) {
      expect(spans.filter((s) => s.line === id)).toEqual([{ line: id, from: expect.closeTo(zero + 4 + 2 * i, 6), to: expect.closeTo(zero + 6 + 2 * i, 6), offset: 0 }])
    }
    // The page woke 0.4 s into line 5: the run is there, on the clock.
    expect(wokeSec).toBeGreaterThan(8)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "m5" })
    // …and the line after it on its sample.
    await run(2.6)
    expect(memStart("m6")).toEqual({ when: expect.closeTo(zero + 10, 6), offset: 0 })
  })

  // (Re-check review, finding 1): a line whose take must wait — here a take
  // on a player, made as its line opens — HOLDS, and a line that holds opens
  // at its start: nothing sounded while it held, so its take is not started
  // 4 s in (it used to be: the freeze's 4 s of speech were lost). The lines
  // after follow it on the clock.
  it("a freeze that leaves the clock well into a line whose take must wait: that line holds and opens at its start, its take from its first word, and the next follows on its sample", async () => {
    startQueue(ctxFor([bookLine("m1", 2), bookLine("p2", 6, { player: true }), bookLine("m3", 2)]), 0)
    await settle()
    await run(1)
    ctx.currentTime += 5 // the clock wakes 4 s into line 2 (2-8 s)
    for (const a of [...FakeAudio.instances]) a.pump()
    for (const s of [...StubSource.all]) s.pump(ctx.currentTime)
    await run(0.5)
    const p2 = FakeAudio.starts.filter((x) => x.line === "p2")
    expect(p2).toHaveLength(1)
    expect(p2[0].pos).toBeLessThan(0.01)
    await run(8)
    // Line 3 on the clock, 6 s after line 2 began again: the player's start
    // delay is not passed on.
    const m3 = memStart("m3")!.when - (p2[0].calledAt + 6)
    expect(m3).toBeGreaterThanOrEqual(-0.012)
    expect(m3).toBeLessThanOrEqual(0.012)
    expect(heardSourcesOf("m3")).toHaveLength(1)
  })
})

// (Found on the hidden-lines branch, review of the merge 8c34bd788): a change
// to the lines ABOVE the one playing moves that line, and the clock keeps its
// place in it. Two gaps: the line's own take, handed to the mixer for its
// first sample a moment ago and still to start, was let go with the clips the
// re-anchor drops, and nothing handed it over again; and paused, with no clock
// running, the playhead stayed at its old second, so Play opened the line now
// there - the one after it. Driven here by a line removed above (a collaborator).
describe("a line removed above the one playing (AQU-2501)", () => {
  const four = () => ["m1", "m2", "m3", "m4"].map((id) => bookLine(id, 2))
  /** The audio clock and the clips run on; nothing on the page runs — no
   *  timer, and no clip's "ended" handled (the page busy). */
  const busy = (sec: number) => { ctx.currentTime += sec }

  // (Fourth browser run, Nov 13, 14-d): the queue turns to a line 41-50 ms
  // after its take has started (the take was handed to the mixer ahead), so
  // a change made then reached it while it still had the line before as the
  // line playing, past that line's end. The clock was put back to just short
  // of that end, as if the edit had ended the line, and the next take, timed
  // on the clock as it was, no longer fitted its line when the queue turned
  // to it: it was stopped and joined again 5 ms later - a hole in it.
  it("reaching the queue 20 ms after the next line's take started, before the queue turned to it: that take is one unbroken sound from its first sample", async () => {
    const cells = ["m1", "m2", "m3", "m4", "m5"].map((id) => bookLine(id, 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    while (!(ctx.currentTime >= zeroAt() + 6 - 0.015)) await run(0.001)
    busy(0.035) // to 20 ms past line 4's first sample
    expect(getQueueState()).toMatchObject({ cellId: "m3" }) // not turned to line 4 yet
    updateQueueCells(cells.filter((c) => c.id !== "m1"))
    await run(5)
    expect(heardSourcesOf("m4").map((x) => x.started!.offset)).toEqual([expect.closeTo(0, 3)])
    expect(memStart("m4")!.when).toBeCloseTo(zeroAt() + 6, 6)
    expect(memStart("m5")!.when).toBeCloseTo(zeroAt() + 8, 6)
  })

  // (14-d, WebKit): a change reaching the queue a moment before the next
  // line's first sample let its take, handed over for that sample, go with
  // every clip still to start, and it was handed over again from "now": late.
  it("reaching the queue 2 ms before the next line's first sample: its take starts on that sample", async () => {
    const cells = ["m1", "m2", "m3", "m4", "m5"].map((id) => bookLine(id, 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    while (!(ctx.currentTime >= zeroAt() + 6 - 0.0025)) await run(0.0005)
    updateQueueCells(cells.filter((c) => c.id !== "m1"))
    await run(5)
    expect(heardSourcesOf("m4")).toHaveLength(1)
    expect(memStart("m4")).toEqual({ when: expect.closeTo(zeroAt() + 6, 6), offset: 0 })
  })

  it("just after the line opened, its take still to start: the take is heard, from its first sample, and the next line follows it", async () => {
    const cells = four()
    startQueue(ctxFor(cells), 2)
    await settle()
    const m3 = sourcesOf("m3")
    expect(m3).toHaveLength(1)
    expect(m3[0].started!.when).toBeGreaterThan(ctx.currentTime) // handed over, still to start
    updateQueueCells(cells.filter((c) => c.id !== "m1"))
    await settle()
    await run(4.5)
    expect(heardSourcesOf("m3").map((x) => x.started!.offset)).toEqual([expect.closeTo(0, 3)])
    expect(heardSourcesOf("m4")).toHaveLength(1)
    expect(memStart("m4")!.when - heardSourcesOf("m3")[0].started!.when).toBeCloseTo(2, 2)
  })

  it("while paused in that line: Play carries on in it, where it was paused, not in the line after it", async () => {
    const cells = four()
    startQueue(ctxFor(cells), 2)
    await settle()
    await run(0.5)
    pauseQueue()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "m3" })
    updateQueueCells(cells.filter((c) => c.id !== "m1"))
    await settle()
    await resumeQueue()
    await settle()
    await run(0.1)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "m3" })
    expect(heardSourcesOf("m3").at(-1)!.started!.offset).toBeCloseTo(0.5, 1)
  })
})

// (Fourth browser run, Nov 13, 15-f): over an original with gaps, the line
// playing gone (here removed by a collaborator; on the hidden-lines branch
// also hidden) opened the next line as a jump: its original's playing player
// was sought there and the take waited for the seek - 55-93 ms of silence.
// Its other player had been sought to that line's window already: the next
// line opens as at a line change, the take at once and never waiting for its
// original, which comes in its start delay behind.
// (Review of 705fc7ab6, Nov 13): …and wherever that other player was not
// sought there — lines that touch in the recording (it is never sought: one
// player runs on), or a line removed just after it opened (the other player
// still playing out the line before) — the take still waited for the
// original's seek: 65 ms here, up to 0.3 s in WebKit. At a move-on the take
// never waits for its original, whichever player plays it.
describe("the line playing removed, over an original (AQU-2501)", () => {
  const gaps = () => [recLine("r1", 0, 2, 2), recLine("r2", 2.6, 4.6, 2), recLine("r3", 5.2, 7.2, 2), recLine("r4", 7.8, 9.8, 2)]
  const touching = () => [recLine("r1", 0, 2, 2), recLine("r2", 2, 4, 2), recLine("r3", 4, 6, 2), recLine("r4", 6, 8, 2)]
  for (const [name, lines, intoSec, r3Window] of [
    ["the next line's take comes in at once, and its original its start delay behind it", gaps, 0.8, 5.2],
    ["…removed 50 ms after it opened, the original's other player still playing out the line before: the same", gaps, 0.05, 5.2],
    ["…over lines that touch in the recording, where the other player is never sought: the same", touching, 0.8, 4],
  ] as const) {
    it(name, async () => {
      seekDelaySec = 0.06
      const cells = lines()
      startQueue(ctxFor(cells), 0)
      await settle()
      while (!(ctx.currentTime >= zeroAt() + 2 + intoSec)) await run(0.001)
      expect(getQueueState()).toMatchObject({ cellId: "r2" })
      const removedAt = ctx.currentTime
      updateQueueCells(cells.filter((c) => c.id !== "r2"))
      await run(3)
      expect(getQueueState()).toMatchObject({ cellId: expect.stringMatching(/^r[34]$/) })
      const take = memStart("r3")!
      expect(take.offset).toBe(0)
      expect(take.when - removedAt).toBeLessThanOrEqual(0.012)
      expect(heardSourcesOf("r3")).toHaveLength(1)
      const clip = FakeAudio.starts.find((x) => x.line === "clip" && Math.abs(x.pos - r3Window) < 0.01)!
      expect(clip).toBeDefined()
      expect(clip.heardAt - take.when).toBeGreaterThanOrEqual(-0.002)
      expect(clip.heardAt - take.when).toBeLessThanOrEqual(PLAYER_START_SEC + 0.005)
      // …and the line after it on its sample from there.
      expect(memStart("r4")!.when - take.when).toBeCloseTo(2, 6)
    })
  }
})

// (Review of 705fc7ab6, Nov 13): a jump kept the original's other player but
// forgot where it had been sought, so it was sought again - to the very window
// it was at, after a seek inside a line - and a seek near that line's end left
// it still seeking at the line change (0.3 s in WebKit): the original came in
// that late. Nothing in a jump moves it; where it is sought is kept.
describe("a seek inside a line over an original with gaps (AQU-2501)", () => {
  it("50 ms before the line's end: the next line's original still comes in its start delay behind its take - its other player, already sought there, is not sought again", async () => {
    seekDelaySec = 0.3
    const cells = [recLine("r1", 0, 2, 2), recLine("r2", 2.6, 4.6, 2), recLine("r3", 5.2, 7.2, 2), recLine("r4", 7.8, 9.8, 2)]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(3)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r2" })
    seekQueueToTime(placeOf(cells, "r2") + 1.95)
    await settle()
    await run(1.5)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r3" })
    expectOriginalTrails(originalHeardAt(5.2), memStart("r3")!.when)
  })
})

// (Review of 061b17427, Nov 13): a take on another track was kept, or let go,
// by its second on the programme, not by its sample on the audio clock. A
// change to the lines above moves every line's second, so one still on its
// sample was cut and started again a few ms later (a hole in a music bed, an
// effect late or cut and joined again); and one the change moved off its
// sample (the playing line's own take dragged, or trimmed to end before the
// playhead) kept its second, so it played at its old moment - or twice. A
// take on another track keeps its sample as a line's own take does, and only
// while that sample is its place.
describe("a take on another track keeps its sample across a change to the lines, and only while that is its place (AQU-2501)", () => {
  /** The audio clock and the clips run on; nothing on the page runs. */
  const busy = (sec: number) => { ctx.currentTime += sec }

  it("a music bed laid on line 2, sounding under line 3, when line 1 is removed: one unbroken sound", async () => {
    const cells = [bookLine("m1", 2), bookLine("m2", 2, { layerAtMs: 0, layerSec: 6 }), bookLine("m3", 2), bookLine("m4", 2), bookLine("m5", 2)]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (!(ctx.currentTime >= zeroAt() + 5)) await run(0.001)
    const z = zeroAt()
    updateQueueCells(cells.filter((c) => c.id !== "m1"))
    await run(3)
    expect(sourcesOf("m2x").map((s) => ({ when: s.started!.when, offset: s.started!.offset }))).toEqual([{ when: expect.closeTo(z + 2, 6), offset: 0 }])
    expect(heardSourcesOf("m3")).toHaveLength(1)
  })

  it("an effect sounding in the line playing when line 1 is removed: one unbroken sound", async () => {
    const cells = [bookLine("m1", 2), bookLine("m2", 2), bookLine("m3", 2, { layerAtMs: 1000, layerSec: 0.8 }), bookLine("m4", 2)]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (!(ctx.currentTime >= zeroAt() + 5.2)) await run(0.001)
    const z = zeroAt()
    updateQueueCells(cells.filter((c) => c.id !== "m1"))
    await run(2)
    expect(sourcesOf("m3x").map((s) => ({ when: s.started!.when, offset: s.started!.offset }))).toEqual([{ when: expect.closeTo(z + 5, 6), offset: 0 }])
  })

  const fiveWithEffect = () => ["m1", "m2", "m3", "m4", "m5"].map((id) => bookLine(id, 2, id === "m4" ? { layerAtMs: 0, layerSec: 1 } : {}))
  const edits: Record<string, (c: CellData[]) => CellData[]> = {
    "line 1 removed": (c) => c.filter((x) => x.id !== "m1"),
    "a line added above": (c) => [bookLine("m0", 2), ...c],
    "line 1's take trimmed": (c) => withTake(c, "m1", { trimEndMs: 1500 }),
  }
  for (const [what, edit] of Object.entries(edits)) {
    for (const [ms, pageBusy] of [[-2, false], [2, false], [45, false], [10, true]] as const) {
      it(`an effect at line 4's first sample, ${what} ${Math.abs(ms)} ms ${ms < 0 ? "before" : "after"} it${pageBusy ? " (the page busy)" : ""}: on that sample, once, with line 4's take`, async () => {
        const cells = fiveWithEffect()
        startQueue(ctxFor(cells), 0)
        await settle()
        if (pageBusy) {
          while (!(ctx.currentTime >= zeroAt() + 6 - 0.015)) await run(0.001)
          busy(0.015 + ms / 1000)
        } else {
          while (!(ctx.currentTime >= zeroAt() + 6 + ms / 1000 - 0.0005)) await run(0.001)
        }
        const z = zeroAt()
        updateQueueCells(edit(cells))
        await run(3)
        const at = (line: string) => heardSourcesOf(line).map((s) => ({ when: s.started!.when, offset: s.started!.offset }))
        expect(at("m4")).toEqual([{ when: expect.closeTo(z + 6, 3), offset: expect.closeTo(0, 3) }])
        expect(at("m4x")).toEqual([{ when: expect.closeTo(z + 6, 3), offset: expect.closeTo(0, 3) }])
        expect(at("m5")).toEqual([{ when: expect.closeTo(z + 8, 3), offset: 0 }])
      })
    }
  }

  it("the playing line's take dragged 0.2 s later, 50 ms before its effect is due: the effect comes in where the line now puts it, joined that far in - not at its old moment", async () => {
    const cells = [bookLine("m1", 2), bookLine("m2", 2), bookLine("m3", 2, { layerAtMs: 1000, layerSec: 0.5 }), bookLine("m4", 2)]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (!(ctx.currentTime >= zeroAt() + 4.95)) await run(0.001)
    const z = zeroAt()
    expect(sourcesOf("m3x").map((s) => s.started!.when)).toEqual([expect.closeTo(z + 5, 6)]) // handed over ahead
    updateQueueCells(withTake(cells, "m3", { recordingsOffsetMs: 200 }))
    await run(2)
    // Line 3's take sounds on, so the line now began 0.2 s before it did, and
    // its effect, 1 s into the line, belongs at z + 4.8 - already gone by.
    expect(heardSourcesOf("m3")).toHaveLength(1)
    const fx = heardSourcesOf("m3x").map((s) => s.started!)
    expect(fx).toHaveLength(1)
    expect(fx[0].when - fx[0].offset).toBeCloseTo(z + 4.8, 3)
  })

  it("the playing line's take trimmed to end before the playhead while its effect at 1.9 s is handed over: the effect is heard once, at its place after the new end", async () => {
    const cells = [bookLine("m1", 2), bookLine("m2", 2), bookLine("m3", 2, { layerAtMs: 1900, layerSec: 0.5 }), bookLine("m4", 2)]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (!(ctx.currentTime >= zeroAt() + 5.85)) await run(0.001)
    const z = zeroAt()
    expect(sourcesOf("m3x").map((s) => s.started!.when)).toEqual([expect.closeTo(z + 5.9, 6)]) // handed over ahead
    updateQueueCells(withTake(cells, "m3", { trimEndMs: 1500 }))
    await run(2)
    // Line 3 now ends at once; line 4 comes in on its first sample, and the
    // effect - 1.9 s into line 3, now 1.5 s long - 0.4 s after it.
    expect(memStart("m4")!.offset).toBe(0)
    const fx = heardSourcesOf("m3x").map((s) => s.started!)
    expect(fx).toHaveLength(1)
    expect(fx[0].when - fx[0].offset - memStart("m4")!.when).toBeCloseTo(0.4, 3)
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
    // (Stage 3): line 3 came in at its place on the clock — 50 ms after line
    // 2's sound ended, as the timeline draws it…
    expect(own.when - memStart("m2")!.when).toBeCloseTo(2, 6)
    // …and its effect with it, on the same sample.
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

describe("review finding 4: a change to the lines while a take plays on a player puts no lateness into the lines after it (AQU-2501)", () => {
  it("the lines sent again mid-take, and again just as a player is told to play (the playback bar does both): the takes come in exactly as without", async () => {
    const heard = async (resend: boolean): Promise<number[]> => {
      const cells = ["p1", "p2", "p3", "p4", "p5"].map((id) => bookLine(id, 2, { player: true }))
      FakeAudio.starts = []
      startQueue(ctxFor(cells), 0)
      await settle()
      await run(3)
      if (resend) updateQueueCells(cells.map((c) => ({ ...c })))
      await settle()
      // Just as line 3's player is told to play.
      while (!FakeAudio.starts.some((x) => x.line === "p3")) await run(0.001)
      if (resend) updateQueueCells(cells.map((c) => ({ ...c })))
      await settle()
      await run(6 - (ctx.currentTime - FakeAudio.starts[0].calledAt))
      if (resend) updateQueueCells(cells.map((c) => ({ ...c })))
      await settle()
      await run(5)
      const first = heardAt("p1")!
      const out = cells.map((c, i) => Math.round((heardAt(c.id)! - first - i * 2) * 1000))
      stopQueue()
      return out
    }
    expect(await heard(true)).toEqual(await heard(false))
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
/**
 * AQU-2501: the owner's accepted limit for the original under a line — on a
 * player, it may come in up to a tenth of a second after its take where it has
 * to jump, and it never adds up from line to line. (Stage 3): it is started at
 * its line's moment and sounds its own start delay later — never early, never
 * waited for, never followed — so it is exactly one start delay late (this
 * fake's 90 ms, within the tenth), never more. The takes are on their samples.
 */
const ORIGINAL_MAY_TRAIL_MS = 100
function expectOriginalsWithin(lateMs: (number | null)[]): void {
  // One start delay of this fake's players, at most (with its spread, if any).
  const bound = startJitterSec ? (PLAYER_START_SEC + startJitterSec) * 1000 + 5 : ORIGINAL_MAY_TRAIL_MS
  for (const ms of lateMs) {
    expect(ms).not.toBeNull()
    expect(ms!).toBeGreaterThanOrEqual(-2) // never early
    expect(ms!).toBeLessThanOrEqual(bound)
  }
}
/** The original against its take, at a line where it has to jump (stage 3). */
function expectOriginalTrails(originalAt: number | null, takeAt: number): void {
  expect(originalAt).not.toBeNull()
  expect(originalAt! - takeAt).toBeGreaterThanOrEqual(-0.002)
  expect(originalAt! - takeAt).toBeLessThanOrEqual(ORIGINAL_MAY_TRAIL_MS / 1000)
}

/** When the original was heard from each of these clip seconds (its line's window start). */
const originalHeardAt = (clipSec: number) =>
  FakeAudio.starts.find((x) => x.line === "clip" && Math.abs(x.pos - clipSec) < 0.002)?.heardAt ?? null

// (Stage 3 fix review 2, finding 1): where the windows touch, the original's
// player runs straight on into the next line — while it is within
// PLAYER_LATE_SEC (0.3 s) of the clock. One that fell behind without saying so
// (a quiet stall, no `waiting`) used to stay behind for the rest of the run.
describe("the original running on through windows that touch is kept within 0.3 s of the clock (AQU-2501, stage 3 fix review 2)", () => {
  const touching = (n: number) => Array.from({ length: n }, (_, i) => recLine(`r${i + 1}`, i * 2, i * 2 + 2, 2))
  /** How far the playing original is behind the playhead (both on the recording's clock here). */
  const behind = (): number => {
    const el = FakeAudio.instances.find((a) => a.line === "clip" && !a.paused)!
    return ctx.currentTime - zeroAt() - el.currentTime
  }

  for (const rate of [1, 1.5]) {
    it(`in step at ${rate}×: one run of one player through every line, never sought`, async () => {
      setQueueRate(rate)
      const cells = touching(5)
      startQueue(ctxFor(cells), 0)
      await settle()
      await run(10 / rate + 0.3)
      expect(FakeAudio.starts.filter((x) => x.line === "clip" && (x.endAt ?? Infinity) > x.heardAt)).toHaveLength(1)
      expect(FakeAudio.seeks.filter((x) => x.line === "clip" && x.to > 0.001)).toEqual([])
    })
  }

  it("one that falls 0.5 s behind without saying so is cued where the clock is at the next line, and is in step from there", async () => {
    const cells = touching(5)
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(3) // line 2, 1 s in
    FakeAudio.instances.find((a) => a.line === "clip" && !a.paused)!.stall(0.5)
    await run(0.5)
    expect(behind()).toBeGreaterThan(0.5)
    while ((getQueueState() as { cellId?: string }).cellId !== "r3") await run(0.01)
    await run(0.5)
    expect(behind()).toBeLessThanOrEqual(PLAYER_START_SEC + 0.01)
    await run(4)
    expect(behind()).toBeLessThanOrEqual(PLAYER_START_SEC + 0.01)
  })
})

describe("the original's two players take turns: the one going out plays its own window out to its end (AQU-2501, stage 3; review, finding 8)", () => {
  it("at every line change where the original jumps, the player of the line before plays its window to its end — it started its start delay late — and stops there, never cut at the swap nor running on into the gap", async () => {
    const windows = [0, 2.5, 5, 7.5, 10]
    const cells = windows.map((w, i) => recLine(`r${i + 1}`, w, w + 2, 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(placeOf(cells, "r5") + 2.5)
    for (const w of windows.slice(0, -1)) {
      const r = FakeAudio.starts.find((x) => x.line === "clip" && Math.abs(x.pos - w) < 0.002)!
      const endPos = r.pos + (r.endAt! - r.heardAt) * (r.el.playbackRate || 1)
      expect(Math.abs(endPos - (w + 2))).toBeLessThanOrEqual(0.003)
    }
  })
})

describe("the original's two players are first played inside the Play tap, and kept for the whole run (AQU-2501, stage 3 review, finding 2)", () => {
  // Eight lines over an original with gaps: the original jumps at every line,
  // so its two players take turns, each playing every other line.
  const windows = Array.from({ length: 8 }, (_, i) => i * 2.5)
  const scene = () => windows.map((w, i) => recLine(`r${i + 1}`, w, w + 2, 2))
  const clipPlayers = () => FakeAudio.instances.filter((a) => a.madeFor === "clip")
  /** `fn` inside a tap: its own task, and what it sets going at once. */
  async function tap(fn: () => unknown): Promise<void> {
    FakeAudio.inTap = true
    await fn()
    await settle()
    FakeAudio.inTap = false
  }
  beforeEach(() => { FakeAudio.tapRule = true })

  it("Play: both are made, and first played, inside the tap — so under Safari's rule every line's original is heard, none refused and nothing said", async () => {
    const cells = scene()
    await tap(() => startQueue(ctxFor(cells), 0))
    await run(placeOf(cells, "r8") + 2.5)
    for (const w of windows) expect(originalHeardAt(w)).not.toBeNull()
    expect(clipPlayers()).toHaveLength(2)
    expect(said.tap).toBe(0)
    expect(getQueueState().kind).toBe("idle")
  })

  it("…and a jump keeps them: after Next and a seek back (even outside a tap), the same two players play every line's original from there", async () => {
    const cells = scene()
    await tap(() => startQueue(ctxFor(cells), 0))
    await run(3)
    const players = clipPlayers()
    skipForward() // to line 3
    await settle()
    await run(1)
    seekQueueToTime(placeOf(cells, "r2") + 0.5)
    await settle()
    const from = FakeAudio.starts.length
    await run(placeOf(cells, "r8") - placeOf(cells, "r2") + 2)
    expect(clipPlayers()).toEqual(players)
    const after = FakeAudio.starts.slice(from).filter((x) => x.line === "clip")
    for (const w of windows.slice(2)) expect(after.some((x) => Math.abs(x.pos - w) < 0.002)).toBe(true)
    expect(said.tap).toBe(0)
  })

  // (Stage 3 fix review, finding 3): under the strictest reading of Safari's
  // rule — a tap counts only for its own task, nothing it sets going — every
  // Play used to re-enter the line and play the original from its `seeked`,
  // outside the tap: refused again, 58 presses in 30 s and nothing heard.
  it("a tap that counts only for its own task: one Play after the first refusal gets the original going — both its players are first played in that tap — and every line is heard", async () => {
    const cells = scene()
    const tapNow = (fn: () => unknown) => { FakeAudio.inTap = true; void fn(); FakeAudio.inTap = false }
    tapNow(() => startQueue(ctxFor(cells), 0))
    await settle()
    await run(0.5)
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "r1" })
    expect(said.tap).toBe(1)
    tapNow(() => resumeQueue())
    await run(placeOf(cells, "r8") + 2.5)
    for (const w of windows) expect(originalHeardAt(w)).not.toBeNull()
    expect(said.tap).toBe(1)
    expect(getQueueState().kind).toBe("idle")
  })

  it("a start the browser refuses (Play pressed outside a tap) is not swallowed: the run pauses there and says Play carries on — and Play, a tap, plays every line's original from there", async () => {
    const cells = scene()
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(0.5)
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "r1" })
    expect(said.tap).toBe(1)
    await tap(() => resumeQueue())
    await run(placeOf(cells, "r8") + 2.5)
    for (const w of windows.slice(1)) expect(originalHeardAt(w)).not.toBeNull()
    expect(said.tap).toBe(1)
    expect(getQueueState().kind).toBe("idle")
  })
})

describe("review finding 3: lines only the original plays never add their lateness up (AQU-2501)", () => {
  it("with gaps between its lines in the recording: each original comes in on its line's moment, and the take after them where the timeline draws it", async () => {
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
    // Not 89, 185, 305 ms as they once added up: each original one start delay
    // after its moment (stage 3), within the accepted tenth, never adding up.
    expectOriginalsWithin(lateMs)
    // Line 5's take: where the timeline draws it.
    const r5 = memStart("r5") ?? { when: heardAt("r5")!, offset: 0 }
    expect(Math.abs(r5.when - (zero + at[4]))).toBeLessThanOrEqual(0.005)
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
    // Nothing added: line 4's original within the accepted tenth of a second
    // of its moment — its one start delay (stage 3).
    const late = originalHeardAt(r4At)! - zero - at[3]
    expectOriginalsWithin([Math.round(late * 1000)])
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
    // The take never ahead of its original by more than the accepted tenth of
    // a second, and never after it by more than the tolerance (stage 2).
    const skew = skewMs(cells, windows)
    expectOriginalsWithin(skew.map((ms) => (ms == null ? null : -ms)))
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
    // Half a second into its line, on the clock; its original within the
    // accepted tenth of a second of the line's start (stage 2).
    expect(take.when - take.offset - zeroAt() - placeOf(cells, "r2")).toBeCloseTo(0, 3)
    expectOriginalsWithin([Math.round((originalHeardAt(2.5)! - zeroAt() - (placeOf(cells, "r2") - 0.5)) * 1000)])
  })

  it("lines that touch in the recording: the original runs on, and every take is on its sample with it", async () => {
    const windows = [0, 2, 4, 6]
    const cells = windows.map((w, i) => recLine(`r${i + 1}`, w, w + 2, 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(8.5)
    expect(FakeAudio.starts.filter((x) => x.line === "clip").map((x) => x.pos)).toEqual([0])
    const zero = zeroAt()
    for (const [i, c] of cells.slice(1).entries()) {
      expect(memStart(c.id)).toEqual({ when: expect.closeTo(zero + (i + 1) * 2, 3), offset: 0 })
    }
    expectOriginalsWithin([Math.round((originalHeardAt(0)! - zero) * 1000)])
  })
})

describe("review finding 10: a take not on the device is downloaded once (AQU-2501)", () => {
  it("every take is fetched once, for memory, and none is streamed: line 1's too, which Play waits for (stage 2)", async () => {
    const { fetchCellAudio, getCellAudioStreamUrl } = await import("./upload")
    vi.mocked(fetchCellAudio).mockClear()
    vi.mocked(getCellAudioStreamUrl).mockClear()
    startQueue(ctxFor(["m1", "m2", "m3"].map((id) => bookLine(id, 2))), 0)
    await settle()
    await run(1)
    const fetched = (line: string) => vi.mocked(fetchCellAudio).mock.calls.filter(([a]) => lineOf((a as { audioId: string }).audioId + ".") === line).length
    const streamed = (line: string) => vi.mocked(getCellAudioStreamUrl).mock.calls.filter(([a]) => lineOf((a as { audioId: string }).audioId + ".") === line).length
    // Line 1: downloaded once, for memory, which Play waited for — no stream.
    expect([fetched("m1"), streamed("m1")]).toEqual([1, 0])
    // Line 2's take: one whole-file download, for memory, and no player.
    expect([fetched("m2"), streamed("m2")]).toEqual([1, 0])
    await run(2)
    expect(memStart("m2")).toEqual({ when: expect.closeTo(zeroAt() + 2, 6), offset: 0 })
    expect([fetched("m2"), streamed("m2")]).toEqual([1, 0])
  })
})

// ── Review 2 (on-time-fixes-findings.md, Nov 9): nothing waits for a player ──

describe("review 2, findings 1, 4 and 5: nothing waits for a player — the takes on their samples, each original one start delay after its moment (AQU-2501; stage 3)", () => {
  /** Each line's take against where the timeline draws it, in ms (programme 0
   *  is when line 1 was first heard). */
  const takeLateMs = (cells: CellData[]) => {
    const z = zeroAt()
    return cells.map((c) => {
      const m = memStart(c.id)
      const t = m ? m.when - m.offset : heardAt(c.id)
      return t == null ? null : Math.round((t - z - placeOf(cells, c.id)) * 1000)
    })
  }
  /** Each line's original against where its line starts, in ms. */
  const originalLateMs = (cells: CellData[], windows: number[]) => {
    const z = zeroAt()
    return cells.map((c, i) => {
      const h = originalHeardAt(windows[i])
      return h == null ? null : Math.round((h - z - placeOf(cells, c.id)) * 1000)
    })
  }

  // Finding 1: under an imported recording the take no longer waits for its
  // original (which put the original's start delay into the clock at every
  // line: 0, 88, 177, … 800 ms by line 10). The original's other player is
  // sought to the next line's piece ahead, and started at its moment (stage 3).
  it("ten lines from memory under an original with gaps in the recording: every take where the timeline draws it, every original with it", async () => {
    const windows = Array.from({ length: 10 }, (_, i) => i * 2.5)
    const cells = windows.map((w, i) => recLine(`r${i + 1}`, w, w + 2, 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(placeOf(cells, "r10") + 3)
    expect(takeLateMs(cells).every((ms) => ms != null && Math.abs(ms) <= 2)).toBe(true)
    expectOriginalsWithin(originalLateMs(cells, windows))
  })

  it("…the same with the original muted: nothing waits for an original nobody hears", async () => {
    setQueueAudibility({ source: false, target: true })
    const windows = Array.from({ length: 10 }, (_, i) => i * 2.5)
    const cells = windows.map((w, i) => recLine(`r${i + 1}`, w, w + 2, 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(placeOf(cells, "r10") + 3)
    expect(takeLateMs(cells).every((ms) => ms != null && Math.abs(ms) <= 2)).toBe(true)
  })

  for (const takeSec of [2.5, 1.5]) {
    it(`eight lines whose pieces touch in the recording, each take ${takeSec} s against a 2 s piece: every take where the timeline draws it`, async () => {
      const cells = Array.from({ length: 8 }, (_, i) => recLine(`r${i + 1}`, i * 2, i * 2 + 2, takeSec))
      startQueue(ctxFor(cells), 0)
      await settle()
      await run(placeOf(cells, "r8") + takeSec + 1)
      expect(takeLateMs(cells).every((ms) => ms != null && Math.abs(ms) <= 2)).toBe(true)
      // The original from its own piece's start on every line.
      expectOriginalsWithin(originalLateMs(cells, cells.map((_, i) => i * 2)))
    })
  }

  it("…and with starts that vary, 90 ms ± 15 ms: ten lines over an original with gaps stay where the timeline draws them", async () => {
    startJitterSec = 0.015
    const windows = Array.from({ length: 10 }, (_, i) => i * 2.5)
    const cells = windows.map((w, i) => recLine(`r${i + 1}`, w, w + 2, 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(placeOf(cells, "r10") + 3)
    expect(takeLateMs(cells)).toEqual(JITTERED_TEN_UNDER_ORIGINAL_MS.takes)
    expectOriginalsWithin(originalLateMs(cells, windows))
  })

  it("…and one take on a player followed by takes from memory, its start varying: the takes from memory are exact on the clock, the player's lateness never passed on", async () => {
    startJitterSec = 0.015
    const cells = [bookLine("p1", 2, { player: true }), ...["m2", "m3", "m4", "m5"].map((id) => bookLine(id, 2))]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(10.6)
    const whens = ["m2", "m3", "m4", "m5"].map((id) => memStart(id)!.when)
    for (let i = 1; i < whens.length; i++) expect(whens[i] - whens[i - 1]).toBeCloseTo(2, 9)
    // Line 2 on its place, from Play: the player's start delay is not in it.
    expect(whens[0] - FakeAudio.starts[0].calledAt - 2).toBeLessThanOrEqual(0.006)
  })

  // Finding 5: a line only the original plays loses nothing at either end:
  // its player sounds its start delay after its moment (stage 3), plays out
  // its own window to its end, and one later still (a slow seek) is waited for.
  for (const seekSec of [0, 0.15]) {
    it(`lines only the original plays, with gaps (seeks taking ${seekSec * 1000} ms): each original is heard for its whole line, and the take after them is on its place`, async () => {
      seekDelaySec = seekSec
      const windows = [0, 2.5, 5, 7.5, 10, 12.5]
      const cells = windows.map((w, i) => recLine(`r${i + 1}`, w, w + 2, i === 0 || i === 5 ? 2 : undefined))
      startQueue(ctxFor(cells), 0)
      await settle()
      await run(placeOf(cells, "r6") + 3)
      for (const [i, w] of windows.slice(1, 5).entries()) {
        const start = FakeAudio.starts.find((x) => x.line === "clip" && Math.abs(x.pos - w) < 0.002)!
        const lineSec = placeOf(cells, cells[i + 2].id) - placeOf(cells, cells[i + 1].id)
        // (Stage 2: the clock ends the line; an original that came in late —
        // within the accepted tenth of a second — loses as much at its end.)
        expect((start.endAt ?? Infinity) - start.heardAt).toBeGreaterThanOrEqual(lineSec - ORIGINAL_MAY_TRAIL_MS / 1000)
      }
      expect(Math.abs(takeLateMs(cells)[5]!)).toBeLessThanOrEqual(5)
    })
  }

  it("an original that stalls for 2 s on a line only it plays: the playhead waits with it, never running ahead and snapping back", async () => {
    const cells = [recLine("r1", 0, 2, 2), recLine("r2", 2.5, 4.5), recLine("r3", 5, 7, 2)]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(3)
    FakeAudio.instances.find((a) => a.line === "clip" && !a.paused)!.stall(2)
    let worstBack = 0
    let last = getQueueProgress().currentTime
    for (let i = 0; i < 200; i++) {
      await run(0.02)
      const now = getQueueProgress().currentTime
      worstBack = Math.max(worstBack, last - now)
      last = now
    }
    expect(worstBack).toBeLessThanOrEqual(0.07)
  })
})

describe("review 2, finding 2: a player that will not start, is paused by the system, or never moves never leaves the run saying \"playing\" with its playhead still (AQU-2501)", () => {
  /** The transport every half second for `sec`: what it says, and where. */
  async function watch(sec: number): Promise<{ kind: string; cell: string; at: number }[]> {
    const out: { kind: string; cell: string; at: number }[] = []
    for (let t = 0; t < sec - 1e-9; t += 0.5) {
      await run(0.5)
      const st = getQueueState() as { kind: string; cellId?: string }
      out.push({ kind: st.kind, cell: st.cellId ?? "", at: +getQueueProgress().currentTime.toFixed(2) })
    }
    return out
  }

  // Before AQU-2501 (2a4648358) the run sat "playing" at that line for ever;
  // stage 3 crossed the line in silence, and the original's refused player was
  // not even noticed. (Stage 3 review, finding 2): one rule for a start the
  // browser refuses, as for an audio clock that will not wake: the run pauses
  // there and says Play carries on — and Play is a tap, which lets it start.
  it("line 2's take on a player the browser refuses to start: the run pauses there and says so, once, and Play starts it there and carries on to the end", async () => {
    FakeAudio.refuse.add("p2")
    const cells = [bookLine("m1", 2), bookLine("p2", 2, { player: true }), bookLine("m3", 2), bookLine("m4", 2)]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(2.5)
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "p2" })
    expect(said.tap).toBe(1)
    expect(FakeAudio.starts.filter((x) => x.line === "p2")).toEqual([])
    expect(sourcesOf("m3").filter((x) => x.stoppedAt == null)).toEqual([]) // nothing runs on
    // Play: a tap.
    FakeAudio.refuse.delete("p2")
    await resumeQueue()
    await settle()
    await run(0.2)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "p2" })
    expect(FakeAudio.starts.filter((x) => x.line === "p2").map((x) => x.pos)).toEqual([0])
    await run(6)
    expect(memStart("m3")!.offset).toBe(0)
    expect(memStart("m4")!.when - memStart("m3")!.when).toBeCloseTo(2, 6)
    expect(getQueueState().kind).toBe("idle")
    expect(said.tap).toBe(1)
  })

  // As the original's own player already did: headphones unplugged (Chrome on
  // Android), a headset or keyboard pause key, an iOS interruption. The OS
  // asked for quiet: the takes in memory must not play on out of a speaker.
  it("a take on a player paused by the system mid-take: the whole run pauses and says so, and Play carries on from there", async () => {
    const cells = [bookLine("m1", 2), bookLine("p2", 2, { player: true }), bookLine("m3", 2)]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(3.1)
    const p2 = FakeAudio.starts.find((x) => x.line === "p2")!.el
    p2.pause()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "p2" })
    const pausedAt = getQueueProgress().currentTime
    await run(2)
    expect(sourcesOf("m3").filter((x) => x.stoppedAt == null)).toEqual([]) // nothing timed on a clock that ran on
    await resumeQueue()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "p2" })
    const resumedAt = ctx.currentTime
    await run(1.5)
    // Line 3 as the rest of line 2 ends, on the clock that started again with it.
    const m3 = memStart("m3")!
    expect(m3.offset).toBe(0)
    expect(m3.when - resumedAt).toBeGreaterThan(4 - pausedAt - 0.01)
    expect(m3.when - resumedAt).toBeLessThan(4 - pausedAt + PLAYER_START_SEC + 0.02)
  })

  it("the original paused by the system: the run pauses with its clock, and Play carries on from there", async () => {
    const cells = [recLine("r1", 0, 2, 2), recLine("r2", 2, 4, 2), recLine("r3", 4, 6, 2)]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(3.1)
    const src = FakeAudio.instances.find((a) => a.line === "clip" && !a.paused)!
    src.pause()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "r2" })
    const pausedAt = getQueueProgress().currentTime
    await run(2)
    await resumeQueue()
    await settle()
    const resumedAt = ctx.currentTime
    await run(1.5)
    // Line 2's take carries on from where it was paused…
    const r2 = sourcesOf("r2").filter((x) => x.started!.when >= resumedAt - 0.001)
    expect(r2).toHaveLength(1)
    expect(r2[0].started!.offset).toBeCloseTo(pausedAt - 2, 2)
    // …and line 3's take comes in as the rest of line 2 ends — not at once,
    // as if the two seconds paused had been played.
    const r3 = memStart("r3")!
    expect(r3.offset).toBe(0)
    expect(r3.when - resumedAt).toBeGreaterThan(4 - pausedAt - 0.01)
  })

  // A player that says it plays and never moves (a stream stalled offline).
  // (Stage 3): nothing waits for a player to move — it was ready, and it
  // starts when it starts — so its line passes on the clock, and the run goes on.
  it("a take on a player that never starts moving: nothing waits for it — its line passes on the clock, the next take comes in on its place, and the run ends", async () => {
    FakeAudio.stuck.add("p2")
    const cells = [bookLine("m1", 2), bookLine("p2", 2, { player: true }), bookLine("m3", 2)]
    startQueue(ctxFor(cells), 0)
    await settle()
    const seen = await watch(8)
    expect(seen.some((x) => x.kind === "loading")).toBe(false)
    const m3 = memStart("m3")!.when - (zeroAt() + 4)
    expect(m3).toBeGreaterThanOrEqual(0)
    expect(m3).toBeLessThanOrEqual(0.012)
    expect(getQueueState().kind).toBe("idle")
  })

  it("…and an original that never moves on a line only it plays: the clock carries the line, and the run goes on (stage 2: nothing follows the original)", async () => {
    const cells = [recLine("r1", 0, 2, 2), recLine("r2", 2.5, 4.5), recLine("r3", 5, 7, 2)]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(1)
    FakeAudio.stuck.add("clip")
    const seen = await watch(12)
    expect(seen.some((x) => x.kind === "playing" && x.cell === "r2")).toBe(true)
    expect(seen.some((x) => x.kind === "playing" && x.cell === "r3")).toBe(true)
    expect(getQueueState().kind).toBe("idle")
  })
})

describe("review 2, finding 3: an ordinary hiccup never cuts a take's start or drops a short line; only a long freeze is a frozen page (AQU-2501)", () => {
  /** The page's main thread is blocked for `sec`: the audio clock and the
   *  players run on, no timer fires, the events queued meanwhile run after. */
  const block = (sec: number) => {
    ctx.currentTime += sec
    for (const a of [...FakeAudio.instances]) a.pump()
    for (const x of [...StubSource.all]) x.pump(ctx.currentTime)
  }
  /** Run on to 20 ms before line 1's end (programme 0 is line 1's first sound). */
  const toLineOneEnd = async () => {
    while (!(ctx.currentTime >= zeroAt() + 1.98)) await run(0.001)
  }
  /** Every start of a line's take from (all but) its first sample, by line. */
  const heardFromStart = (id: string) => [
    ...FakeAudio.starts.filter((x) => x.line === id && x.pos < 0.01 && (x.endAt ?? Infinity) > x.heardAt),
    ...heardSourcesOf(id).filter((x) => x.started!.offset < 0.01),
  ]

  // (Stage 3): a take on a player cannot be handed over ahead. (Re-check
  // review, finding 1): opened late by a long task it must wait for its
  // player, so its line holds — and a line that holds opens at its start: the
  // take is not started 0.4 s in. Line 3 follows it on its sample.
  it("a 0.4 s long task at line 1's end, line 2's take on a player: line 2 holds and plays once from its start, and line 3 from its start after it", async () => {
    startQueue(ctxFor([bookLine("m1", 2), bookLine("p2", 2, { player: true }), bookLine("m3", 2)]), 0)
    await settle()
    await toLineOneEnd()
    block(0.4)
    await run(5)
    const p2 = FakeAudio.starts.filter((x) => x.line === "p2")
    expect(p2).toHaveLength(1)
    expect(p2[0].pos).toBeLessThan(0.01)
    expect(heardFromStart("m3")).toHaveLength(1)
    expect(memStart("m3")!.when - (p2[0].calledAt + 2)).toBeLessThanOrEqual(0.012)
    expect(getQueueState().kind).toBe("idle")
  })

  // (Stage 3): a player cannot be started ahead of its moment, so a line on
  // one whose whole time goes by in the long task is not played — late, over
  // the next — by the one freeze rule. (From memory it is: the next test.)
  it("…line 2 a 0.25 s \"Yes\" on a player, its whole time gone by in the long task: it is not played late over line 3, and line 3 is heard once", async () => {
    startQueue(ctxFor([bookLine("m1", 2), bookLine("p2", 0.25, { player: true }), bookLine("m3", 2)]), 0)
    await settle()
    await toLineOneEnd()
    block(0.4)
    await run(4)
    expect(FakeAudio.starts.filter((x) => x.line === "p2")).toEqual([])
    expect(heardFromStart("m3")).toHaveLength(1)
    expect(heardSourcesOf("m3").every((x) => x.started!.offset < 0.01)).toBe(true)
  })

  it("…line 2 a 0.25 s \"Yes\" from memory: heard whole, and line 3 from its start", async () => {
    startQueue(ctxFor([bookLine("m1", 2), bookLine("m2", 0.25), bookLine("m3", 2)]), 0)
    await settle()
    await toLineOneEnd()
    block(0.4)
    await run(4)
    expect(heardFromStart("m2")).toHaveLength(1)
    expect(heardFromStart("m3")).toHaveLength(1)
    expect(worstOverlapMs(heardSpans(["m2", "m3"]))).toBeLessThanOrEqual(20)
  })

  // (Stage 3 review, finding 3): the original's other player, sought to line
  // 2's window, is not taken for a line opened this late — it played the whole
  // line the long task behind its take, and was cut short at its end. By the
  // freeze rule as written, line 2's original is cued where the clock is, and
  // the line holds for it a moment like any line, its take with it.
  // (Browser pass, Nov 12, failure 1): real timers often notice a line change
  // more than 12 ms late; then the playing player was sought to the clock and
  // everything held for the seek — the take just starting cut out, and every
  // line after came later. Within the adopt slop the other player is taken.
  // (Browser-fix review, finding 1): …started where the clock is, not at its
  // window's start, so it trails its take by its start delay only.
  for (const lateMs of [40, 110, 240]) it(`over an original with gaps, every line change noticed ${lateMs} ms late: nothing holds — every take one sound, on its sample — and the other player plays each line's original from where the clock is, its start delay behind its take`, async () => {
    const windows = [0, 2.5, 5, 7.5, 10, 12.5]
    const cells = windows.map((w, i) => recLine(`r${i + 1}`, w, w + 2, 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    for (let i = 1; i < windows.length; i++) {
      while (!(ctx.currentTime >= zeroAt() + 2 * i - 0.01)) await run(0.001)
      block(lateMs / 1000 + 0.01) // the page busy: the line change is noticed late
    }
    await run(3)
    const z = zeroAt()
    for (const [i, w] of windows.entries()) {
      const id = `r${i + 1}`
      // The take: one sound, on its sample — never paused for its original.
      expect(heardSourcesOf(id)).toHaveLength(1)
      expect(memStart(id)).toEqual({ when: expect.closeTo(z + 2 * i, 6), offset: 0 })
      // Its original: one start in its window, from where the clock was at
      // the line change; behind its take by its start delay, not the lateness too.
      const clip = FakeAudio.starts.filter((x) => x.line === "clip" && x.pos > w - 0.002 && x.pos < w + 2)
      expect(clip).toHaveLength(1)
      if (i > 0) expect(clip[0].pos - w).toBeCloseTo(lateMs / 1000, 2)
      const behindSec = (clip[0].heardAt - (z + 2 * i)) - (clip[0].pos - w)
      expect(behindSec).toBeGreaterThanOrEqual(-0.002)
      expect(behindSec).toBeLessThanOrEqual(PLAYER_START_SEC + 0.005)
    }
    expect(getQueueState().kind).toBe("idle")
  })

  // (Re-check review, finding 1): a line noticed late whose take is NOT ready
  // (its read failed ahead, so its line opening asks again) holds a moment.
  // It opens at its start: nothing sounded while it held, so its take is not
  // started 38 ms in. One rule, with an original under the lines or none.
  for (const withOriginal of [true, false]) it(`a line noticed 40 ms late whose take is not ready, ${withOriginal ? "over an original with gaps" : "with no original"}: it holds, then its take plays from its first sample`, async () => {
    const cells = withOriginal
      ? [0, 2.5, 5, 7.5].map((w, i) => recLine(`h${i + 1}`, w, w + 2, 2))
      : ["h1", "h2", "h3", "h4"].map((id) => bookLine(id, 2))
    fetchFails.add("h3")
    startQueue(ctxFor(cells), 0)
    await settle()
    while (!(ctx.currentTime >= zeroAt() + 4 - 0.01)) await run(0.001)
    block(0.05) // line 3's change noticed 40 ms late
    await run(5)
    const h3 = heardSourcesOf("h3")
    expect(h3).toHaveLength(1)
    expect(h3[0].started!.offset).toBeLessThan(0.002)
    expect(getQueueState().kind).toBe("idle")
  })

  // (Re-check review, finding 3): the freeze rule covers the other player as a
  // line with no original: a line change noticed later than its piece of the
  // original lasts (a take longer than its window) opens where the clock is,
  // past that piece — so the other player, sought there, does not start, and
  // nothing of the gap after it is heard.
  it("a line change noticed later than its piece of the original lasts: its take on its sample, and the other player never starts", async () => {
    startQueue(ctxFor([recLine("r1", 0, 2, 2), recLine("r2", 2.5, 2.7, 2), recLine("r3", 5, 7, 2)]), 0)
    await settle()
    await toLineOneEnd()
    block(0.3) // line 2's change noticed about 0.28 s late; its piece is 0.2 s
    await run(5)
    expect(heardSourcesOf("r2")).toHaveLength(1)
    expect(memStart("r2")).toEqual({ when: expect.closeTo(zeroAt() + 2, 6), offset: 0 })
    expect(FakeAudio.starts.filter((x) => x.line === "clip" && x.pos > 2.5 - 0.002 && x.pos < 5 - 0.002)).toEqual([])
    // Not even asked: its player is never sought past the start of its piece.
    expect(FakeAudio.seeks.filter((x) => x.line === "clip" && x.to > 2.5 + 0.01 && x.to < 5 - 0.002)).toEqual([])
    expect(memStart("r3")).toEqual({ when: expect.closeTo(zeroAt() + 4, 6), offset: 0 })
  })

  // (Stage 3 fix review, finding 4; browser pass, Nov 12): 400 and 600 ms (at
  // 600 the player of line 1 had played through the gap into line 2's window
  // and ran on). (Browser re-check, Nov 12, A): past 0.12 s the playing player
  // used to be cued where the clock is and waited for, cutting the take (236
  // ms late in Chromium on a fresh page: a 112 ms cut, every line after 117
  // ms late). Now the other player is taken at any lateness, from the clock.
  for (const taskSec of [0.4, 0.6]) it(`…under an original with gaps, a ${taskSec * 1000} ms task: line 2's take one sound from its start on its sample — nothing holds — and its original from where the clock is, its start delay behind its take`, async () => {
    startQueue(ctxFor([recLine("r1", 0, 2, 2), recLine("r2", 2.5, 4.5, 2), recLine("r3", 5, 7, 2)]), 0)
    await settle()
    await toLineOneEnd()
    block(taskSec)
    await run(5)
    // The take, handed to the mixer ahead, came in on its sample — once.
    expect(heardSourcesOf("r2")).toHaveLength(1)
    expect(sourcesOf("r2")[0].started).toMatchObject({ when: expect.closeTo(zeroAt() + 2, 6), offset: 0 })
    // Its original: not from its window's start, the long task late…
    const clip = FakeAudio.starts.filter((x) => x.line === "clip" && x.pos > 2.5 - 0.002 && x.pos < 4.5)
    expect(clip).toHaveLength(1)
    expect(clip[0].pos - 2.5).toBeGreaterThan(taskSec - 0.05)
    expect(clip[0].pos - 2.5).toBeLessThan(taskSec + 0.05)
    // …but from where the clock was, so no more behind its take than any
    // original: its player's start delay.
    const behindSec = (clip[0].heardAt - (zeroAt() + 2)) - (clip[0].pos - 2.5)
    expect(behindSec).toBeGreaterThanOrEqual(-0.002)
    expect(behindSec).toBeLessThanOrEqual(PLAYER_START_SEC + 0.005)
    // Line 3 on its sample: nothing was added.
    expect(memStart("r3")).toEqual({ when: expect.closeTo(zeroAt() + 4, 6), offset: 0 })
    // Line 1's original stopped where line 2's was cued: never over line 2.
    const r1 = FakeAudio.starts.find((x) => x.line === "clip" && x.pos < 0.002)!
    expect(r1.endAt).toBeLessThanOrEqual(clip[0].calledAt)
    expect(getQueueState().kind).toBe("idle")
  })

  it("a 1.5 s stall (a slow phone): still not a frozen page — the line due is played from its start, and the line after it on its sample from there", async () => {
    startQueue(ctxFor(["m1", "m2", "m3", "m4"].map((id) => bookLine(id, 2))), 0)
    await settle()
    await run(2.5) // line 2 from memory; line 3 handed over for 4.0
    block(1.8) // past line 3's start: it plays on its sample, handed over
    await run(0.01)
    block(0) // nothing
    await run(4)
    const zero = zeroAt()
    expect(memStart("m3")).toEqual({ when: expect.closeTo(zero + 4, 6), offset: 0 })
    expect(memStart("m4")).toEqual({ when: expect.closeTo(zero + 6, 6), offset: 0 })
  })
})

describe("review 2, finding 11: a tab in the background, its timers held to once a second (AQU-2501)", () => {
  /** The audio clock and the players run on; the page's timers fire once a second, in a burst. */
  async function runThrottled(sec: number): Promise<void> {
    const steps = Math.round(sec * 1000)
    for (let i = 0; i < steps; i++) {
      ctx.currentTime += 0.001
      for (const a of [...FakeAudio.instances]) a.pump()
      for (const x of [...StubSource.all]) x.pump(ctx.currentTime)
      await Promise.resolve()
      await Promise.resolve()
      if ((i + 1) % 1000 === 0) await vi.advanceTimersByTimeAsync(1000)
    }
  }

  // It used to take a take under an imported recording up to a second late:
  // the take waited for its original, and only a timer let it go.
  it("lines from memory under an original with gaps: every take and every original on its moment, and the run plays to its end", async () => {
    const windows = [0, 2.5, 5, 7.5, 10, 12.5, 15]
    const cells = windows.map((w, i) => recLine(`r${i + 1}`, w, w + 2, 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(1)
    await runThrottled(16)
    const z = zeroAt()
    const late: number[] = []
    for (const [i, c] of cells.entries()) {
      const m = memStart(c.id)!
      expect(Math.abs(m.when - m.offset - z - placeOf(cells, c.id))).toBeLessThanOrEqual(0.002)
      late.push(Math.round((originalHeardAt(windows[i])! - z - placeOf(cells, c.id)) * 1000))
    }
    expectOriginalsWithin(late)
    expect(getQueueState().kind).toBe("idle")
  })

  // Started at the first event after its moment (a player's own time updates,
  // four a second, are not held back): a moment late at worst, never over the
  // take before, never skipped, and the freeze rule (2 s) is never tripped.
  it("lines on players: none skipped, none over the one before, none more than a quarter second late, and the run plays to its end", async () => {
    const ids = ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"]
    startQueue(ctxFor(ids.map((id) => bookLine(id, 2, { player: true }))), 0)
    await settle()
    await run(1)
    await runThrottled(18)
    const spans = playerSpans(ids)
    expect(spans.map((x) => x.line)).toEqual(ids)
    expect(FakeAudio.starts.every((x) => x.pos < 0.01)).toBe(true)
    expect(worstOverlapMs(spans)).toBeLessThanOrEqual(20)
    for (let i = 1; i < spans.length; i++) expect(spans[i].from - spans[i - 1].to).toBeLessThanOrEqual(0.25)
    expect(getQueueState().kind).toBe("idle")
  })
})

// AQU-2501 (Sam, Nov 10), stage 1: a take not on the device is fetched whole
// for memory shortly before its line, and played from there; no player is made
// ready for it, and none races it for its bytes (review 2's finding 6 had one
// do that, a line ahead). Where its download is still on its way at its
// moment it streams on a player at its line, as a take with no player made
// ready always did, and is still downloaded once — until stage 2 holds for it.
describe("a take not on the device: downloaded once, for memory, and no player races it (AQU-2501, stage 1)", () => {
  /** Each whole-file download takes `ms`: which line, and whether it finished or was dropped. */
  async function slowDownloads(ms: number) {
    const { fetchCellAudio, getCellAudioStreamUrl } = await import("./upload")
    const downloads: { line: string; done: boolean; dropped: boolean }[] = []
    vi.mocked(fetchCellAudio).mockImplementation(async (args: { audioId: string; signal?: AbortSignal }) => {
      const d = { line: lineOf(args.audioId + "."), done: false, dropped: false }
      downloads.push(d)
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, ms)
        args.signal?.addEventListener("abort", () => {
          clearTimeout(t)
          d.dropped = true
          reject(new DOMException("dropped", "AbortError"))
        })
      })
      d.done = true
      return new TextEncoder().encode(args.audioId)
    })
    vi.mocked(getCellAudioStreamUrl).mockClear()
    const streamed = (line: string) => vi.mocked(getCellAudioStreamUrl).mock.calls.filter(([a]) => lineOf((a as { audioId: string }).audioId + ".") === line).length
    const restore = () => vi.mocked(fetchCellAudio).mockImplementation(async (args: { audioId: string }) => new TextEncoder().encode(args.audioId))
    return { downloads, streamed, restore }
  }

  it("its download lands before its moment: it plays from memory, on the very audio-clock sample its line gives it, and no player is made for it", async () => {
    const { downloads, streamed, restore } = await slowDownloads(1000) // a second for the whole file
    try {
      startQueue(ctxFor(["m1", "m2", "m3"].map((id) => bookLine(id, 2))), 0)
      await settle()
      await run(5)
      expect(FakeAudio.instances.filter((a) => a.src.includes("audio-m2-"))).toHaveLength(0)
      expect(streamed("m2")).toBe(0)
      expect(downloads.filter((d) => d.line === "m2")).toEqual([{ line: "m2", done: true, dropped: false }])
      // Line 1 streamed on a player at Play (not on the device, nothing in
      // memory yet) and the clock started with its sound: line 2's take is
      // exactly two seconds of audio clock after it.
      const src = sourcesOf("m2")
      expect(src).toHaveLength(1)
      expect(src[0].started!.offset).toBe(0)
      expect(Math.abs(src[0].started!.when - (zeroAt() + 2))).toBeLessThan(1e-6)
    } finally {
      restore()
    }
  })

  it("its download outlasts its moment: Play holds for it instead — no player, no stream — and it is downloaded once and starts from memory on its sample (stage 2)", async () => {
    const { downloads, streamed, restore } = await slowDownloads(3000) // a phone hotspot: 3 s for the whole file
    try {
      startQueue(ctxFor(["m1", "m2", "m3"].map((id) => bookLine(id, 2))), 0)
      await settle()
      await run(1.5)
      // Holding for line 1's take: no player, and "loading" by the one rule.
      expect(FakeAudio.instances).toHaveLength(0)
      expect(getQueueState()).toMatchObject({ kind: "loading", cellId: "m1" })
      await run(5)
      expect(streamed("m2")).toBe(0)
      expect(downloads.filter((d) => d.line === "m2")).toEqual([{ line: "m2", done: true, dropped: false }])
      expect(FakeAudio.instances).toHaveLength(0)
      expect(memStart("m2")).toEqual({ when: expect.closeTo(zeroAt() + 2, 6), offset: 0 })
    } finally {
      restore()
    }
  })
})

describe("review 2, finding 10: a line change that waits for its take names the line about to play; stage 2: everything holds, and carries on together (AQU-2501)", () => {
  /** Line 2's take (70 s of one memory cannot hold: on a player) streams from
   *  a URL that takes 2.5 s to come, so its line opens cold; line 1 has a 3 s
   *  take on Track 1 from 1 s, sounding across the line change. */
  async function coldLineTwo(): Promise<() => void> {
    const { getCellAudioStreamUrl } = await import("./upload")
    vi.mocked(getCellAudioStreamUrl).mockImplementation(async (args: { audioId: string; ext: string }) => {
      if (lineOf(args.audioId + ".") === "p2") await new Promise((r) => setTimeout(r, 2500))
      return `http://stream.test/${args.audioId}.${args.ext}`
    })
    startQueue(ctxFor([bookLine("m1", 2, { layerAtMs: 1000, layerSec: 3 }), bookLine("p2", 70, { uncuttable: true }), bookLine("m3", 2)]), 0)
    await settle()
    return () => vi.mocked(getCellAudioStreamUrl).mockImplementation(async (args: { audioId: string; ext: string }) => `http://stream.test/${args.audioId}.${args.ext}`)
  }

  it("during its short wait the transport already names line 2, not line 1", async () => {
    const restore = await coldLineTwo()
    try {
      while (getQueueProgress().currentTime < 1.99) await run(0.001)
      await run(0.1) // line 2 has opened, its take still to come
      expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "p2" })
    } finally {
      restore()
    }
  })

  it("past the one quarter second it says \"loading\"; the take on another track already sounding is held on line 2's very moment, and carries on from that place with line 2's take", async () => {
    const restore = await coldLineTwo()
    try {
      await run(3) // a second into the hold
      expect(getQueueState()).toMatchObject({ kind: "loading", cellId: "p2" })
      const [first] = sourcesOf("m1x")
      expect(first.stoppedAt).not.toBeNull()
      await run(2)
      // The take came: line 2 plays, and the take on Track 1 carries on from
      // where it was held — one second into it, line 2's moment — on the
      // clock as line 2 opens; (stage 3) line 2's take on a player sounds
      // when its player starts, its start delay after.
      expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "p2" })
      const again = sourcesOf("m1x").filter((x) => x !== first)
      expect(again).toHaveLength(1)
      expect(again[0].started!.offset).toBeCloseTo(1, 6)
      const p2 = FakeAudio.starts.find((x) => x.line === "p2")!
      expect(Math.abs(again[0].started!.when - p2.calledAt)).toBeLessThan(0.01)
      expect(p2.heardAt - again[0].started!.when).toBeCloseTo(PLAYER_START_SEC, 1)
    } finally {
      restore()
    }
  })
})

describe("review 2, finding 7: entering a line under an original, its take in memory, hears the take on its clock whichever way the play event comes (AQU-2501)", () => {
  const four = () => [recLine("r1", 0, 2, 2), recLine("r2", 2.5, 4.5, 2), recLine("r3", 5, 7, 2), recLine("r4", 7.5, 9.5, 2)]
  /** The take's buffers heard since `t0`: where they started on the clock, and where in the take. */
  const heardSince = (id: string, t0: number) => heardSpans([id]).filter((x) => x.to > t0)
  /** When the original was heard from clip second `clip`, after `t0`. */
  const originalSince = (clip: number, t0: number) =>
    FakeAudio.starts.find((x) => x.line === "clip" && x.calledAt >= t0 - 1e-9 && Math.abs(x.pos - clip) < 0.002)?.heardAt ?? null

  for (const atOnce of [false, true]) {
    describe(atOnce ? "the play event at once (the fakes' old order)" : "the play event a task later (a browser's order)", () => {
      beforeEach(() => { playEventAtOnce = atOnce })

      it("a seek into the middle of line 3 while line 2 plays: line 3's take from there, its original within the tenth after it", async () => {
        const cells = four()
        startQueue(ctxFor(cells), 0)
        await settle()
        await run(3)
        const t0 = ctx.currentTime
        seekQueueToTime(placeOf(cells, "r3") + 0.5)
        await settle()
        await run(1)
        const r3 = heardSince("r3", t0)
        expect(r3).toHaveLength(1)
        expect(r3[0].offset).toBeCloseTo(0.5, 2)
        expectOriginalTrails(originalSince(5.5, t0), r3[0].from)
      })

      it("Next from line 2: line 3's take from its start, its original within the tenth after it", async () => {
        const cells = four()
        startQueue(ctxFor(cells), 0)
        await settle()
        await run(3)
        const t0 = ctx.currentTime
        skipForward()
        await settle()
        await run(1)
        const r3 = heardSince("r3", t0)
        expect(r3).toHaveLength(1)
        expect(r3[0].offset).toBeLessThan(0.01)
        expectOriginalTrails(originalSince(5, t0), r3[0].from)
      })

      it("Previous from line 3: line 2's take from its start, its original within the tenth after it", async () => {
        const cells = four()
        startQueue(ctxFor(cells), 0)
        await settle()
        // (Merged with Previous as Spotify does it, Sam Nov 30): pressed within
        // half a second of line 3's take start — further in, Previous starts
        // line 3's take again instead.
        await run(4.3)
        // Line 3 is the line playing: Previous goes back from it to line 2,
        // not just to line 2's own start again.
        expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r3" })
        expect(heardSince("r3", 0).length, "line 3's take has started").toBeGreaterThan(0)
        const t0 = ctx.currentTime
        skipBack()
        await settle()
        await run(1)
        const r2 = heardSince("r2", t0)
        expect(r2).toHaveLength(1)
        expect(r2[0].offset).toBeLessThan(0.01)
        expectOriginalTrails(originalSince(2.5, t0), r2[0].from)
      })

      it("pause and resume mid line 2: its take carries on from its place, its original within the tenth after it", async () => {
        const cells = four()
        startQueue(ctxFor(cells), 0)
        await settle()
        await run(3)
        pauseQueue()
        await settle()
        const pausedAt = getQueueProgress().currentTime
        await run(0.5)
        const t0 = ctx.currentTime
        void resumeQueue()
        await settle()
        await run(1)
        const r2 = heardSince("r2", t0)
        expect(r2).toHaveLength(1)
        expect(r2[0].offset).toBeCloseTo(pausedAt - 2, 2)
        const orig = FakeAudio.starts.find((x) => x.line === "clip" && x.calledAt >= t0 - 1e-9)!
        expectOriginalTrails(orig.heardAt, r2[0].from)
      })
    })
  }
})

// ── AQU-2501 (Sam, Nov 10), stage 1: every take from memory at 1× ───────────
// A cut take, a take that is a few seconds of a long recording (a range
// upload), and a take not on the device all play from memory now, scheduled on
// the audio clock. Each part must start on the very audio-clock sample the
// timeline lays it at, from the very frame of the recording it plays. The
// recordings are fixture WAVs whose samples ARE their frame numbers, read by a
// stub decoder that decodes their PCM, so a part that starts a sample late, or
// on the wrong frame, fails here — whatever the code computed.
describe("stage 1 (Nov 10): every take plays from memory at 1×, each part on its sample (AQU-2501)", () => {
  const RATE = 48000
  /** Recording `recId`, `sec` long, on the device (or not). */
  function recording(recId: string, sec: number, onDevice: boolean): void {
    fixtureWavs.set(recId, sec)
    if (!onDevice) return
    vi.mocked(audioCacheGet).mockImplementation(async (id: string) => (fixtureWavs.has(id) ? wavFixtureBytes(id, fixtureWavs.get(id)!, 0, Infinity) : null))
    // A range of it, without making the rest.
    vi.mocked(audioCacheGetRange).mockImplementation(async (id: string, _ext: string, a: number, b: number) => (fixtureWavs.has(id) ? wavFixtureBytes(id, fixtureWavs.get(id)!, a, b) : null))
  }
  beforeEach(async () => {
    const { fetchCellAudio, fetchCellAudioRange } = await import("./upload")
    vi.mocked(fetchCellAudio).mockReset().mockImplementation(async (args: { audioId: string }) =>
      fixtureWavs.has(args.audioId) ? wavFixtureBytes(args.audioId, fixtureWavs.get(args.audioId)!, 0, Infinity)! : new TextEncoder().encode(args.audioId))
    vi.mocked(fetchCellAudioRange).mockClear()
  })
  afterEach(() => {
    vi.mocked(audioCacheGetRange).mockImplementation(async (id: string, ext: string, a: number, b: number) => (await audioCacheGet(id, ext))?.slice(a, b) ?? null)
  })

  /**
   * A line whose take is CUT from recording `id` (a fixture of `recSec`):
   * pieces [from, to) of it, each placed `offsetMs` from where the take played
   * straight through would put it (none: touching the piece before).
   * `source`: the line is a section [start, end) of an imported original.
   */
  function cutLine(id: string, recSec: number, pieces: { from: number; to: number; offsetMs?: number }[], opts: { onDevice?: boolean; source?: [number, number] } = {}): CellData {
    const recId = `audio-${id}-1700000000-rec`
    recording(recId, recSec, opts.onDevice ?? true)
    const url = `frontier-audio://${recId}.wav`
    const ids = pieces.map((_, i) => (i === 0 ? `${recId}.wav` : `audio-${id}-17000000${10 + i}-piece.wav`))
    const attachments: Record<string, unknown> = {}
    pieces.forEach((p, i) => {
      attachments[ids[i]] = {
        type: "audio", url, slot: "recording", durationMs: recSec * 1000, trimStartMs: p.from * 1000, trimEndMs: p.to * 1000,
        ...(i > 0 ? { pieceOf: ids[0] } : {}),
        ...(p.offsetMs != null ? { recordingsOffsetMs: p.offsetMs } : {}),
      }
    })
    if (opts.source) attachments[SOURCE_ID] = { type: "audio", url: CLIP_URL }
    return {
      id, fileId: "f1", original: `${id} words`, translated: "", selectedAudioId: ids[0], attachments,
      ...(opts.source ? { medium: "media", startTime: opts.source[0], endTime: opts.source[1] } : { medium: "text" }),
    } as unknown as CellData
  }

  /** A line whose take is [from, to) of recording `recId` (`recSec` long) — a range upload's. */
  function rangeLine(id: string, recId: string, recSec: number, from: number, to: number): CellData {
    const mainId = `audio-${id}-1700000000-main.wav`
    return {
      id, fileId: "f1", original: `${id} words`, translated: "", medium: "text", selectedAudioId: mainId,
      attachments: { [mainId]: { type: "audio", url: `frontier-audio://${recId}.wav`, slot: "recording", durationMs: recSec * 1000, trimStartMs: from * 1000, trimEndMs: to * 1000 } },
    } as unknown as CellData
  }

  const slotOf = (cells: CellData[], id: string) => playedProgramme(cells, { layerSlots: [TRACK], layerTrackSlots: [TRACK] })!.programme.byCellId.get(id)!
  /** The recording frame a part starts on, read out of its buffer. */
  const frameOf = (src: StubSource) => (src.buffer as unknown as FixtureBuffer).frameAt(Math.round(src.started!.offset * RATE))
  const startsOf = (line: string) => sourcesOf(line).filter((x) => !x.stoppedAt || x.stoppedAt > x.started!.when).sort((a, b) => a.started!.when - b.started!.when)

  it("a run of cut takes on the device: every piece starts where the timeline lays it, from its own frame of the recording; a gap is silence, a piece over the one before mixes with it", async () => {
    // Each recording 6 s, cut into three: the second 0.5 s after the first, the
    // third dragged 0.8 s back over the end of the second.
    const pieces = [{ from: 0.2, to: 1.5 }, { from: 2.0, to: 3.0, offsetMs: 500 }, { from: 3.5, to: 4.5, offsetMs: -300 }]
    const cells = ["c1", "c2", "c3"].map((id) => cutLine(id, 6, pieces))
    const pressedAt = ctx.currentTime
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(10)
    const zero = startsOf("c1")[0].started!.when
    // Play: the first piece on the audio clock the schedule-ahead after the press.
    expect(zero - pressedAt).toBeLessThanOrEqual(0.006)
    for (const c of cells) {
      const slot = slotOf(cells, c.id)
      const want = slot.targetPieces!.map((p) => ({ when: zero + slot.startSec + p.atSec, frame: Math.round(p.start * RATE), len: p.end - p.start }))
      const got = startsOf(c.id).map((x) => ({ when: x.started!.when, frame: frameOf(x), len: x.started!.duration }))
      expect(got).toHaveLength(3)
      got.forEach((g, i) => {
        expect(Math.abs(g.when - want[i].when)).toBeLessThan(1e-6)
        expect(g.frame).toBe(want[i].frame)
        expect(g.len).toBeCloseTo(want[i].len, 9)
      })
      // The gap, and the overlap, are the layout's: 0.5 s of silence, then 0.8 s mixed.
      expect(slot.targetPieces!.map((p) => p.atSec - slot.targetPieces![0].atSec)).toEqual([0, expect.closeTo(1.8, 9), expect.closeTo(2.0, 9)])
    }
    expect(FakeAudio.instances.filter((a) => /audio-c\d/.test(a.src))).toHaveLength(0)
  })

  it("a run of takes that are each a few seconds of one 120 s WAV (a range upload): each on its sample from its own frame, a take across a window's edge joined on the recording's next frame, and the recording never read whole", async () => {
    const REC = "audio-book-1700000000-rec"
    recording(REC, 120, true)
    const spans: [number, number][] = [[1, 4], [6, 10], [12, 15], [15, 18]]
    const cells = spans.map(([a, b], i) => rangeLine(`v${i + 1}`, REC, 120, a, b))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(15)
    const all = startsOf("book")
    const zero = all[0].started!.when
    for (const [i, c] of cells.entries()) {
      const [from, to] = spans[i]
      const at = zero + slotOf(cells, c.id).startSec
      // Its parts: one per 8 s window it plays in, back to back.
      const edges = [from, ...[8, 16].filter((e) => e > from && e < to), to]
      for (let k = 0; k + 1 < edges.length; k++) {
        const part = all.find((x) => Math.abs(x.started!.when - (at + edges[k] - from)) < 1e-6)
        expect(part, `${c.id} from ${edges[k]} s`).toBeDefined()
        expect(frameOf(part!)).toBe(Math.round(edges[k] * RATE))
        expect(part!.started!.duration).toBeCloseTo(edges[k + 1] - edges[k], 9)
      }
    }
    const { fetchCellAudio } = await import("./upload")
    expect(vi.mocked(fetchCellAudio).mock.calls.filter(([a]) => (a as { audioId: string }).audioId === REC)).toHaveLength(0)
    expect(FakeAudio.instances.filter((a) => a.src.includes("audio-book-"))).toHaveLength(0)
  })

  it("…the same takes not on the device: Play waits for line 1's first window (stage 2), and every take is fetched a window at a time shortly before its line and starts on its sample, from its own frame", async () => {
    const REC = "audio-book-1700000000-rec"
    recording(REC, 120, false)
    const spans: [number, number][] = [[1, 4], [6, 10], [12, 15], [15, 18]]
    const cells = spans.map(([a, b], i) => rangeLine(`v${i + 1}`, REC, 120, a, b))
    lengths.set("book", 120)
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(15)
    // Line 1 from memory too: no player at all.
    expect(FakeAudio.starts).toEqual([])
    const zero = zeroAt()
    for (const [i, c] of cells.entries()) {
      const [from] = spans[i]
      const first = startsOf("book").find((x) => Math.abs(x.started!.when - (zero + slotOf(cells, c.id).startSec)) < 1e-6)
      expect(first, c.id).toBeDefined()
      expect(frameOf(first!)).toBe(Math.round(from * RATE))
    }
    // Only ranges, each a window and its edges: never the whole file.
    const { fetchCellAudio, fetchCellAudioRange } = await import("./upload")
    expect(vi.mocked(fetchCellAudio).mock.calls.filter(([a]) => (a as { audioId: string }).audioId === REC)).toHaveLength(0)
    const sizes = vi.mocked(fetchCellAudioRange).mock.calls.map(([a]) => (a as { start: number; end: number }).end - (a as { start: number }).start)
    expect(Math.max(...sizes)).toBeLessThanOrEqual(Math.ceil((8 + 0.2) * RATE) * 4 + 64 * 1024)
  })

  it("cut takes over an imported original: every piece on its sample, from its own frame, while the original plays its sections on its player", async () => {
    const pieces = [{ from: 0.2, to: 1.5 }, { from: 2.0, to: 3.0, offsetMs: 500 }]
    // Each line a 3 s section of the original, a second apart in it.
    const cells = [cutLine("o1", 4, pieces, { source: [0, 3] }), cutLine("o2", 4, pieces, { source: [4, 7] }), cutLine("o3", 4, pieces, { source: [8, 11] })]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(10)
    const zero = startsOf("o1")[0].started!.when
    for (const c of cells) {
      const slot = slotOf(cells, c.id)
      const got = startsOf(c.id)
      expect(got).toHaveLength(2)
      slot.targetPieces!.forEach((p, i) => {
        expect(Math.abs(got[i].started!.when - (zero + slot.startSec + p.atSec))).toBeLessThan(1e-6)
        expect(frameOf(got[i])).toBe(Math.round(p.start * RATE))
      })
    }
    // The original is heard, on its player, at each section.
    expect(FakeAudio.starts.filter((x) => x.line === "clip").length).toBeGreaterThanOrEqual(1)
  })

  it("a long take that was streamed before now plays from memory with its volume and its fades, on the audio clock", async () => {
    const REC = "audio-ch-1700000000-rec"
    recording(REC, 120, false)
    const cell = rangeLine("f1", REC, 120, 10, 14)
    const att = Object.values(cell.attachments!)[0] as unknown as Record<string, number>
    Object.assign(att, { gainDb: -6, fadeInMs: 500, fadeOutMs: 1000 })
    const cells = [bookLine("m1", 2), cell]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(7)
    const src = startsOf("ch")[0]
    expect(src).toBeDefined()
    const at = src.started!.when
    expect(frameOf(src)).toBe(10 * RATE)
    // Its take's gain: silent at its start, up to −6 dB at 0.5 s, held to a
    // second before its end, down to nothing at its end — all on the clock.
    const g = Math.pow(10, -6 / 20)
    const gain = StubGain.all.find((x) => x.gain.events.some((e) => e.kind === "set" && Math.abs(e.time - at) < 1e-6 && e.value === 0))
    expect(gain).toBeDefined()
    const ramps = gain!.gain.events.filter((e) => e.kind === "ramp" && e.time >= at - 1e-6)
    expect(ramps.map((e) => [Number((e.time - at).toFixed(6)), Number(e.value.toFixed(6))])).toEqual([
      [0.5, Number(g.toFixed(6))],
      [3, Number(g.toFixed(6))],
      [4, 0],
    ])
  })
})
