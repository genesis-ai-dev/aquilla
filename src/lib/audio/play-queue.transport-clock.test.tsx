// The timeline's playhead, fed by the real queue on the on-time engine
// through Keean's `TimelineTransportClock` and its playhead store (merge of
// dev, Nov 14). Started from the dev-port review's probe
// (_scratch-keep/review-1109/hidden-lines-pr/dev-port-1114-probes).
//
// The store follows the queue's published second, which a memory run takes
// from the audio clock; and a hold parks the head from its first moment —
// the queue says "playing" for HOLD_SAYS_LOADING_MS before "loading", but
// its progress says `held` throughout, and the clock does not draw a held
// transport as playing (review SHOULD 1).
//
// The harness below is play-queue.on-time.test.ts's, with the listener and
// latency members the transport clock's output-latency hook reads.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"
import { createRef } from "react"
import { TimelineTransportClock } from "@/components/timeline/TimelineTransportClock"
import { createPlayheadStore } from "@/components/timeline/playhead-store"
import {
  __resetPlayerCeilingForTests,
  getQueueProgress,
  getQueueState,
  pauseQueue,
  resumeQueue,
  setQueueAudibility,
  setQueueLayerTrackSlots,
  setQueueRate,
  setQueueTargetSlots,
  setQueueTimingMode,
  startQueue,
  stopQueue,
  type PlayContext,
} from "./play-queue"
import { __resetMemoryClipsForTests } from "./memory-clips"
import { __resetMixerForTests } from "./mixer"
import { __resetMicHoldForTests } from "./mic-hold"
import { getOutputContext, resetOutputContextForTests } from "./output-context"
import { audioCacheGet } from "./bytes-cache"
import { decodeWavFixture } from "./__fixtures__/wav-recording"
import { setSkipSilentLinesPref } from "@/lib/store/skip-silent-lines-pref"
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
  addEventListener() {}
  removeEventListener() {}
  outputLatency = 0
  baseLatency = 0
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

// ── The transport clock, fed by the queue ───────────────────────────────────

function mount(cells: CellData[]) {
  const store = createPlayheadStore()
  const scrubbingRef = { current: false }
  const scrollRef = createRef<HTMLDivElement>()
  render(
    <TimelineTransportClock
      store={store}
      cellIds={new Set(cells.map((c) => c.id))}
      cells={cells}
      audioFirst
      scrubbingRef={scrubbingRef}
      pxPerSec={100}
      follow={false}
      viewportPx={1000}
      trackWidthPx={5000}
      scrollRef={scrollRef}
      scrollTrackTo={() => {}}
    />,
  )
  return store
}
const step = (sec: number) => act(async () => { await run(sec) })

describe("the playhead store follows the queue's audio clock, through the transport clock (merge of dev)", () => {
  it("a memory run at 1×: the store is the queue's second at every moment, never ahead of the audio clock, never backward, and playing throughout", async () => {
    const cells = ["m1", "m2", "m3", "m4", "m5"].map((id) => bookLine(id, 2))
    const store = mount(cells)
    await act(async () => { startQueue(ctxFor(cells), 0); await settle() })
    await step(0.3)
    const t0 = heardAt("m1")!
    expect(t0).not.toBeNull()
    let worstLag = 0, worstAhead = 0, worstBack = 0, notPlaying = 0, last = store.sec(), off = 0
    for (let i = 0; i < 400; i++) {
      await step(0.02)
      const truth = ctx.currentTime - t0
      if (truth > 9.9) break
      const s = store.sec()
      worstLag = Math.max(worstLag, truth - s)
      worstAhead = Math.max(worstAhead, s - truth)
      worstBack = Math.max(worstBack, last - s)
      off = Math.max(off, Math.abs(getQueueProgress().currentTime - s))
      if (!store.transportPlaying()) notPlaying++
      last = s
    }
    expect(getQueueProgress().programmeClock).toBe(true)
    expect(off).toBe(0)
    expect(worstAhead).toBeLessThan(0.005)
    expect(worstBack).toBeLessThan(0.005)
    expect(worstLag).toBeLessThan(0.3)
    expect(notPlaying).toBe(0)
  })

  it("paused inside a line: the store stands where the clock stopped and says not playing; Play moves it on", async () => {
    const cells = ["m1", "m2", "m3"].map((id) => bookLine(id, 2))
    const store = mount(cells)
    await act(async () => { startQueue(ctxFor(cells), 0); await settle() })
    await step(2.9)
    await act(async () => { pauseQueue(); await settle() })
    const at = store.sec()
    await step(1)
    expect(store.transportPlaying()).toBe(false)
    expect(store.sec()).toBe(at)
    await act(async () => { await resumeQueue(); await settle() })
    await step(0.5)
    expect(store.transportPlaying()).toBe(true)
    expect(store.sec()).toBeGreaterThan(at)
  })

  // Review SHOULD 1 (Nov 14): the hold says "playing" for its first
  // HOLD_SAYS_LOADING_MS, and the transport clock drew that as playing, so the
  // head coasted on past the line's start and then jumped back. A hold parks
  // the head from its first moment: the queue's progress says `held`.
  it("a hold at a line change (its take's player still loading): the head is parked from the hold's first moment, and plays on when it ends", async () => {
    FakeAudio.loadSec = 3
    const cells = [bookLine("m1", 2), bookLine("p2", 2, { player: true }), bookLine("m3", 2)]
    const store = mount(cells)
    await act(async () => { startQueue(ctxFor(cells), 0); await settle() })
    await step(0.3)
    const t0 = heardAt("m1")!
    const trace: { t: number; kind: string; sec: number; playing: boolean; held: boolean }[] = []
    for (let i = 0; i < 200; i++) {
      await step(0.02)
      trace.push({
        t: ctx.currentTime - t0, kind: getQueueState().kind, sec: store.sec(),
        playing: store.transportPlaying(), held: getQueueProgress().held === true,
      })
    }
    // From just past the line change until the queue says "playing" again
    // after its "loading": the hold. The store stands at p2's start through it.
    const loadingFrom = trace.findIndex((x) => x.kind === "loading")
    expect(loadingFrom).toBeGreaterThan(0)
    const playsOn = trace.findIndex((x, i) => i > loadingFrom && x.kind === "playing")
    expect(playsOn).toBeGreaterThan(loadingFrom)
    const held = trace.slice(0, playsOn).filter((x) => x.t > 2.02)
    expect(held.length).toBeGreaterThan(20)
    expect(held.every((x) => Math.abs(x.sec - 2) < 0.01)).toBe(true)
    // "playing" for its first moment, "loading" after, by the one rule…
    expect(held.some((x) => x.kind === "playing")).toBe(true)
    expect(held.some((x) => x.kind === "loading")).toBe(true)
    // …and the head parked through all of it.
    expect(held.filter((x) => x.playing)).toEqual([])
    expect(held.every((x) => x.held)).toBe(true)
    // It plays on when the take's player is ready, and is not held.
    const after = trace.filter((x) => x.sec > 2.05)
    expect(after.length).toBeGreaterThan(0)
    expect(after[after.length - 1].playing).toBe(true)
    expect(getQueueProgress().held).toBe(false)
  })
})
