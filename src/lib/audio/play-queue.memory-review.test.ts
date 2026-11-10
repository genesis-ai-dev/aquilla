// AQU-2471 (review, Nov 9): what the review of "short clips play from memory"
// found, each pinned here.
//
// The harness is play-queue.memory-clips.test.ts's: a small fake AudioContext
// whose buffer sources record where they were started, and fake players.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  __resetPlayerCeilingForTests,
  getDubDebugSnapshot,
  setExternalDubsPlaying,
  setQueueAudibility,
  getQueueState,
  setQueueLayerTrackSlots,
  setQueueRate,
  setQueueTargetSlots,
  setQueueTimingMode,
  startExternalDubs,
  startQueue,
  stopExternalDubs,
  stopQueue,
  tickExternalDubs,
  updateExternalDubCells,
  updateQueueCells,
  type PlayContext,
} from "./play-queue"
import { __decodedClipKeysForTests, __resetMemoryClipsForTests } from "./memory-clips"
import { __resetMixerForTests } from "./mixer"
import { resetOutputContextForTests } from "./output-context"
import type { CellData } from "@/hooks/useCells"

// ── The clips' bytes: each one names itself, so the fake decode knows it ────

/** Decoded length of each clip, by its audio id. */
const lengths = new Map<string, number>()
/** "hang": decodes never land; "fail": the browser refuses them. */
let decodeMode: "ok" | "hang" | "fail" = "ok"

vi.mock("./upload", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchCellAudio: vi.fn(async (args: { audioId: string }) => new TextEncoder().encode(args.audioId)),
  getCellAudioStreamUrl: vi.fn(async (args: { audioId: string; ext: string }) => `http://stream.test/${args.audioId}.${args.ext}`),
}))
vi.mock("./bytes-cache", () => ({
  audioCacheGet: vi.fn(async () => null),
  audioCachePut: vi.fn(async () => {}),
}))

// ── A stand-in for the platform's audio graph ───────────────────────────────

class StubParam {
  value = 1
  set: { value: number; time: number }[] = []
  setValueAtTime(value: number, time: number) { this.set.push({ value, time }); this.value = value }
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
  buffer: { duration: number } | null = null
  onended: (() => void) | null = null
  started: { when: number; offset: number; duration: number } | null = null
  stopped = false
  playbackRate = { value: 1 }
  constructor() { StubSource.all.push(this) }
  start(when: number, offset: number, duration: number) { this.started = { when, offset, duration } }
  stop() { this.stopped = true }
  connect() {}
  disconnect() {}
  /** It played to the end of what it was given. */
  end() { this.onended?.() }
}
class StubCtx {
  state = "running"
  currentTime = 100
  resumes = 0
  resume(): Promise<void> { this.resumes++; return Promise.resolve() }
  destination = {}
  gains: StubGain[] = []
  createGain() { const g = new StubGain(); this.gains.push(g); return g }
  createBufferSource() { return new StubSource() }
  decodeAudioData(b: ArrayBuffer): Promise<AudioBuffer> {
    if (decodeMode === "hang") return new Promise(() => {})
    if (decodeMode === "fail") return Promise.reject(new Error("EncodingError"))
    const id = new TextDecoder().decode(b)
    const duration = lengths.get(id) ?? 2
    return Promise.resolve({ duration, length: duration * 48000, numberOfChannels: 1, sampleRate: 48000 } as AudioBuffer)
  }
}
let ctx: StubCtx

class FakeAudio {
  static instances: FakeAudio[] = []
  private _t = 0
  get currentTime(): number { return this._t }
  set currentTime(v: number) { this._t = v }
  duration = 600
  paused = true
  ended = false
  muted = false
  volume = 1
  playbackRate = 1
  readyState = 4
  error = null
  preload = ""
  src: string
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
  private listeners = new Map<string, Set<() => void>>()
  addEventListener(type: string, fn: () => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(fn)
    if (type === "canplay" || type === "seeked") queueMicrotask(fn)
  }
  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn)
  }
}

const settle = async (): Promise<void> => {
  for (let r = 0; r < 3; r++) {
    for (let i = 0; i < 10; i++) await Promise.resolve()
    await new Promise((res) => setTimeout(res, 0))
  }
}

/** A take of `takeSec` on a line of a film at [start, end), one of the app's own clips. */
function line(id: string, startTime: number, endTime: number, takeSec: number, att: Record<string, number> = {}): CellData {
  const audioId = `audio-${id}-1700000000-take`
  lengths.set(audioId, takeSec)
  return {
    id, fileId: "f1", original: "", translated: "", medium: "text", startTime, endTime,
    selectedAudioId: `${audioId}.wav`,
    attachments: { [`${audioId}.wav`]: { type: "audio", url: `frontier-audio://${audioId}.wav`, durationMs: takeSec * 1000, ...att } },
  } as unknown as CellData
}

const ctxFor = (cells: CellData[]): PlayContext => ({
  cells,
  projectId: "p1",
  session: { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"],
})

const pool = () => getDubDebugSnapshot().pool
/** The buffer sources started for a clip and not stopped since. */
const sourcesFor = (id: string) => StubSource.all.filter((s) => s.started && !s.stopped && s.buffer != null && buffers.get(s.buffer) === id)
const sourceFor = (id: string) => [...StubSource.all].reverse().find((s) => s.buffer === bufferOf(id))
const buffers = new WeakMap<object, string>()
const bufferOf = (id: string) => [...StubSource.all].map((s) => s.buffer).find((b) => b && buffers.get(b) === id)

beforeEach(() => {
  FakeAudio.instances = []
  StubSource.all = []
  lengths.clear()
  decodeMode = "ok"
  vi.stubGlobal("Audio", FakeAudio)
  vi.stubGlobal("AudioContext", function AC(this: unknown) {
    ctx = new StubCtx()
    // Tag each decoded buffer with its clip, so a test can find its source.
    const decodeAudioData = ctx.decodeAudioData.bind(ctx)
    ctx.decodeAudioData = async (b: ArrayBuffer) => {
      const id = new TextDecoder().decode(b)
      const buf = await decodeAudioData(b)
      buffers.set(buf, id.replace(/^audio-(.*)-1700000000-take$/, "$1"))
      return buf
    }
    return ctx
  } as unknown as typeof AudioContext)
  setQueueAudibility({ source: true, target: true })
})

afterEach(() => {
  stopExternalDubs()
  stopQueue()
  setQueueTimingMode("dubbing")
  setQueueRate(1)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  __resetMemoryClipsForTests()
  __resetMixerForTests()
  resetOutputContextForTests()
})

const CLIP = "http://audio.test/clip.mp3"
const SOURCE_ID = "audio-f1-1690000000-shared.mp3"
/** A section of an imported source recording with its dub take (one of the
 *  app's own clips) starting with it, or `offsetMs` from there. */
function section(id: string, start: number, end: number, takeSec = 2, offsetMs?: number): CellData {
  const audioId = `audio-${id}-1700000000-take`
  lengths.set(audioId, takeSec)
  return {
    id, fileId: "f1", original: "", translated: "", medium: "media", startTime: start, endTime: end,
    selectedAudioId: `${audioId}.wav`,
    attachments: {
      [`${audioId}.wav`]: {
        type: "audio", url: `frontier-audio://${audioId}.wav`, durationMs: takeSec * 1000,
        ...(offsetMs != null ? { targetOffsetMs: offsetMs } : {}),
      },
      [SOURCE_ID]: { type: "audio", url: CLIP },
    },
  } as unknown as CellData
}
const master = () => FakeAudio.instances.find((a) => a.src === CLIP)!

// ── Finding 1 ───────────────────────────────────────────────────────────────

describe("a take moved, deleted or re-recorded while the file plays (review finding 1)", () => {
  it("under a source recording: a moved take is silent at its old place and sounds at its new one", async () => {
    startQueue(ctxFor([section("s1", 0, 5), section("s2", 5, 10)]), 0)
    await settle() // s2's take is decoded, due at 5.0
    master().tick(4.5)
    await settle()
    // Dragged 2 s later while line 1 plays.
    updateQueueCells([section("s1", 0, 5), section("s2", 5, 10, 2, 2000)])
    master().tick(4.95) // inside the hand-over window of its OLD start
    await new Promise((r) => setTimeout(r, 30))
    await settle()
    expect(sourcesFor("s2")).toHaveLength(0)
    expect(pool().filter((e) => e.cellId === "s2")).toEqual([])
    master().tick(5.3)
    await settle()
    expect(sourcesFor("s2")).toHaveLength(0)
    // …and at its new place it is handed to the mixer, from its start.
    master().tick(6.95)
    await new Promise((r) => setTimeout(r, 30))
    await settle()
    expect(sourcesFor("s2")).toHaveLength(1)
    expect(sourceFor("s2")?.started?.offset).toBeCloseTo(0, 2)
  })

  it("under a source recording: a deleted take does not sound", async () => {
    startQueue(ctxFor([section("s1", 0, 5), section("s2", 5, 10)]), 0)
    await settle()
    master().tick(4.5)
    await settle()
    const gone = { ...section("s2", 5, 10), selectedAudioId: undefined, attachments: { [SOURCE_ID]: { type: "audio", url: CLIP } } } as unknown as CellData
    updateQueueCells([section("s1", 0, 5), gone])
    master().tick(4.95)
    await new Promise((r) => setTimeout(r, 30))
    await settle()
    master().tick(5.3)
    await settle()
    expect(sourcesFor("s2")).toHaveLength(0)
    expect(pool().filter((e) => e.cellId === "s2")).toEqual([])
  })

  it("under a film: a moved take is not handed to the mixer for its old start", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] })
    const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
    startExternalDubs(ctxFor([line("a", 10, 12, 2)]))
    setExternalDubsPlaying(true)
    tickExternalDubs(9.5)
    await flush()
    // Dragged 2 s later; the film's next tick has not come yet.
    updateExternalDubCells([line("a", 10, 12, 2, { targetOffsetMs: 2000 })])
    await vi.advanceTimersByTimeAsync(450) // the film at 9.95
    expect(sourceFor("a")).toBeUndefined()
    expect(pool()).toEqual([])
  })
})

// ── Finding 5 ───────────────────────────────────────────────────────────────

describe("following the recordings, a clip on another track near a line change (review finding 5)", () => {
  const TRACK = "trk-1"
  /** A line of a book with a main take on a player and, with `fxAtMs`, a
   *  half-second effect on Track 1 that far into the line. */
  function bookLine(id: string, mainSec: number, fxAtMs?: number): CellData {
    const mainId = `audio-${id}-1700000000-main.webm`
    const fx = `audio-${id}-1700000000-take`
    lengths.set(fx, 0.5)
    return {
      id, fileId: "f1", original: `${id} words`, translated: "", medium: "text",
      selectedAudioId: mainId,
      ...(fxAtMs != null ? { selectedBySlot: { [TRACK]: `${fx}.wav` } } : {}),
      attachments: {
        [mainId]: { type: "audio", url: `http://audio.test/${id}.webm`, slot: "recording", durationMs: mainSec * 1000 },
        ...(fxAtMs != null
          ? { [`${fx}.wav`]: { type: "audio", url: `frontier-audio://${fx}.wav`, slot: TRACK, durationMs: 500, recordingsOffsetMs: fxAtMs } }
          : {}),
      },
    } as unknown as CellData
  }
  const el = (id: string) => [...FakeAudio.instances].reverse().find((a) => a.src === `http://audio.test/${id}.webm`)!
  /** Every buffer source ever made for a clip, stopped or not. */
  const everFor = (id: string) => StubSource.all.filter((x) => x.started && x.buffer != null && buffers.get(x.buffer) === id)
  /** A boundary check (every 60 ms) and the timer it aims come round. */
  const beat = async () => { await new Promise((r) => setTimeout(r, 150)); await settle() }

  beforeEach(() => {
    setQueueTargetSlots(["recording", TRACK])
    setQueueLayerTrackSlots([TRACK])
    setQueueTimingMode("audioFirst")
  })
  afterEach(() => {
    stopQueue()
    setQueueTimingMode("dubbing")
    setQueueTargetSlots(["recording"])
    setQueueLayerTrackSlots([])
  })

  // AQU-2501 (review, Nov 9), findings 2 and 9: line 2's own take is on a
  // player, which sounds a moment after it is told to play; the clock waits
  // for it, so an effect of line 2 is not handed to the mixer ahead, during
  // line 1, for a moment line 2's take will not be at. It is timed on the
  // clock once that take sounds.
  it("one that starts just after the line change plays once, from its start — never stopped and started again", async () => {
    startQueue(ctxFor([bookLine("b1", 2), bookLine("b2", 2, 50)]), 0)
    await settle()
    el("b1").tick(1.96) // 90 ms before the effect, 40 ms before the line change
    await beat()
    expect(everFor("b2")).toHaveLength(0)
    ctx.currentTime += 0.11 // the audio clock runs on while the line change is noticed
    el("b1").tick(2)
    await beat()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
    el("b2").tick(0.001) // line 2's take sounds
    await beat()
    ctx.currentTime += 0.059 // the audio clock runs on with the player
    el("b2").tick(0.06) // line 2 is 60 ms in: the effect is due
    await beat()
    const made = everFor("b2")
    expect(made).toHaveLength(1)
    expect(made[0].stopped).toBe(false)
    expect(made[0].started!.offset).toBeLessThan(0.05)
  })

  it("one that starts ON the line change comes in with that line's own take, not ahead of it", async () => {
    startQueue(ctxFor([bookLine("b1", 2), bookLine("b2", 2, 0)]), 0)
    await settle()
    el("b1").tick(1.92) // inside the hand-over window of the effect's start
    await beat()
    // Not handed over during line 1: line 2's take will sound a moment after
    // the line change, and the effect waits to start with it.
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b1" })
    expect(everFor("b2")).toHaveLength(0)
    ctx.currentTime += 0.08 // the audio clock runs on with the player
    el("b1").tick(2)
    await beat()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
    expect(el("b2").paused).toBe(false)
    // Told to play, not sounding yet: nor is the effect.
    expect(everFor("b2")).toHaveLength(0)
    ctx.currentTime += 0.09
    el("b2").tick(0.001) // it sounds
    await beat()
    const made = everFor("b2")
    expect(made).toHaveLength(1)
    expect(made[0].stopped).toBe(false)
    // On the take's clock: from (all but) its first sample, starting now.
    expect(made[0].started!.offset).toBeLessThan(0.012)
    expect(made[0].started!.when - ctx.currentTime).toBeLessThan(0.012)
  })

  it("one handed to the mixer inside its own line is kept when the line's clock reads a little behind", async () => {
    startQueue(ctxFor([bookLine("b1", 3, 1000)]), 0)
    await settle()
    el("b1").tick(0.92)
    await beat()
    const made = everFor("b1")
    expect(made).toHaveLength(1) // handed over, to start at 1.0
    ctx.currentTime = made[0].started!.when + 0.02 // it has started…
    el("b1").tick(0.96) // …while the line's player still reads 40 ms short of it
    await beat()
    expect(made[0].stopped).toBe(false)
    expect(everFor("b1")).toHaveLength(1)
  })
})

// ── Finding 9 ───────────────────────────────────────────────────────────────

describe("an audio context that is not running (review finding 9)", () => {
  const playersSounding = () => FakeAudio.instances.filter((a) => !a.paused)
  /** Under a film: decode what is due (which opens the context), then go on. */
  async function film(cells: CellData[]): Promise<void> {
    startExternalDubs(ctxFor(cells))
    setExternalDubsPlaying(true)
    tickExternalDubs(5)
    await settle()
  }

  // Safari keeps a context made outside a tap suspended; iOS reports one cut
  // off by a phone call (or the tab going away) as "interrupted".
  for (const state of ["suspended", "interrupted"]) {
    it(`${state}: a take in memory plays on a player, so it is heard — and the context is asked to wake`, async () => {
      await film([line("a", 10, 12, 2)])
      ctx.state = state
      tickExternalDubs(10.05)
      await settle()
      expect(sourceFor("a")).toBeUndefined()
      expect(pool()).toMatchObject([{ cellId: "a", memory: false }])
      expect(playersSounding()).toHaveLength(1)
      expect(ctx.resumes).toBeGreaterThan(0)
    })
  }

  it("once it runs again, the next take plays from memory", async () => {
    await film([line("a", 10, 12, 2), line("b", 20, 22, 2)])
    ctx.state = "suspended"
    tickExternalDubs(10.05)
    await settle()
    expect(pool()).toMatchObject([{ cellId: "a", memory: false }])
    ctx.state = "running"
    tickExternalDubs(20.05) // a scrub on to line b
    await settle()
    expect(pool()).toMatchObject([{ cellId: "b", memory: true }])
  })

  it("a take paused in memory, resumed after the context was interrupted, carries on from its place on a player", async () => {
    await film([line("a", 10, 20, 4)])
    tickExternalDubs(10.05)
    await settle()
    const src = sourceFor("a")!
    ctx.currentTime = src.started!.when + 1 // a second of it has played
    setExternalDubsPlaying(false)
    ctx.state = "interrupted" // a phone call
    setExternalDubsPlaying(true)
    await settle()
    expect(sourcesFor("a")).toHaveLength(0)
    expect(pool()).toMatchObject([{ cellId: "a", memory: false }])
    const player = playersSounding()[0]
    expect(player).toBeTruthy()
    expect(player.currentTime).toBeCloseTo(1.05, 2)
  })
})

// ── Finding 10 ──────────────────────────────────────────────────────────────

describe("memory is judged by what is really decoded (review finding 10)", () => {
  const film = async (cells: CellData[]): Promise<void> => {
    startExternalDubs(ctxFor(cells))
    setExternalDubsPlaying(true)
    tickExternalDubs(5)
    await settle()
  }

  it("a one-second piece of a 110 s recording keeps its player: the whole recording is never decoded", async () => {
    // Decoding gives the WHOLE file, so the piece would cost 110 s of memory.
    await film([line("a", 10, 12, 110, { trimStartMs: 1000, trimEndMs: 2000 })])
    expect(__decodedClipKeysForTests()).toEqual([])
    tickExternalDubs(11.05) // the piece starts a second after its line does
    await settle()
    expect(pool()).toMatchObject([{ cellId: "a", memory: false }])
    expect(StubSource.all).toHaveLength(0)
  })

  it("at a speed other than 1×, where nothing plays from memory, nothing is decoded", async () => {
    setQueueRate(1.5)
    await film([line("a", 10, 12, 2), line("b", 11, 13, 2)])
    tickExternalDubs(10.05)
    await settle()
    expect(__decodedClipKeysForTests()).toEqual([])
    expect(pool().map((e) => e.memory)).toEqual([false])
  })
})

// ── Finding 12 ──────────────────────────────────────────────────────────────

describe("the player ceiling counts the players made ready ahead (review finding 12)", () => {
  /** Every player there is: sounding, or made ready for a clip still to start. */
  const players = () => FakeAudio.instances.filter((a) => a.src !== "")
  const bed = (id: string, start: number) => line(id, start, start + 100, 90) // 90 s: a player, never memory
  /** The film plays on to `sec`, a second at a time (a bigger step is a scrub). */
  async function playTo(from: number, sec: number): Promise<void> {
    for (let t = from; t < sec; t += 1) tickExternalDubs(t)
    tickExternalDubs(sec)
    await settle()
  }

  beforeEach(() => {
    // An iPad, which reports itself as a Mac: 16 players.
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15" })
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 })
    __resetPlayerCeilingForTests()
  })
  afterEach(() => {
    for (const key of ["userAgent", "maxTouchPoints"]) delete (navigator as unknown as Record<string, unknown>)[key]
    __resetPlayerCeilingForTests()
  })

  it("sixteen long clips sounding leave no room for players made ready: never more than 16 in all", async () => {
    const cells = [...Array.from({ length: 16 }, (_, i) => bed(`bed${i}`, 10)), bed("x", 30), bed("y", 40)]
    startExternalDubs(ctxFor(cells))
    setExternalDubsPlaying(true)
    tickExternalDubs(10.05)
    await settle()
    expect(pool()).toHaveLength(16)
    expect(players().length).toBeLessThanOrEqual(16)
  })

  it("under the ceiling the next takes are still made ready — as many as there is room for", async () => {
    const cells = [...Array.from({ length: 15 }, (_, i) => bed(`bed${i}`, 10)), bed("x", 30), bed("y", 40)]
    startExternalDubs(ctxFor(cells))
    setExternalDubsPlaying(true)
    tickExternalDubs(10.05)
    await settle()
    // Fifteen sounding, and room for one made ready: the next to start.
    expect(pool()).toHaveLength(15)
    expect(players()).toHaveLength(16)
    expect(players().filter((p) => p.src.includes("audio-x-"))).toHaveLength(1)
    expect(players().filter((p) => p.src.includes("audio-y-"))).toHaveLength(0)
    // It comes due and takes its own made-ready player: nobody is pushed out.
    await playTo(11, 30.05)
    expect(pool()).toHaveLength(16)
    expect(pool().map((e) => e.cellId)).toContain("bed0")
    expect(players()).toHaveLength(16)
  })
})
