// AQU-2471 (Sam, Nov 9): a short clip — a take, an effect, a footstep — is
// decoded into memory ahead of its turn and played straight from the mixer,
// with no player of its own, so many can sound at once and each starts on its
// planned moment. A long clip stays on a player, and so does a short one that
// is not in memory by its moment (or will not decode): nothing goes silent.
//
// happy-dom has no AudioContext, so a small fake stands in for it: a buffer
// source records where it was started on the context clock and from where in
// the clip. Players are the fake elements the other play-queue suites use.
// Under a film the master clock is just `tickExternalDubs`, which keeps these
// about the clips; the last block runs the same rule for layers following the
// recordings.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  getDubDebugSnapshot,
  getExternalDubsSnapshot,
  getQueueState,
  seekQueueToTime,
  setExternalDubsPlaying,
  setQueueAudibility,
  setQueueLayerTrackSlots,
  setQueueRate,
  setQueueTargetSlots,
  setQueueTimingMode,
  startExternalDubs,
  startQueueAtTime,
  stopExternalDubs,
  stopQueue,
  tickExternalDubs,
  type PlayContext,
} from "./play-queue"
import { __resetMemoryClipsForTests } from "./memory-clips"
import { decodeWavFixture, type FixtureBuffer } from "./__fixtures__/wav-recording"
import { __resetMixerForTests } from "./mixer"
import { resetOutputContextForTests } from "./output-context"
import type { CellData } from "@/hooks/useCells"

// ── The clips' bytes: each one names itself, so the fake decode knows it ────

/** Decoded length of each clip, by its audio id. */
const lengths = new Map<string, number>()
/** "hang": decodes never land; "fail": the browser refuses them. */
let decodeMode: "ok" | "hang" | "fail" = "ok"

/** AQU-2501 (stage 1): long WAV recordings, by audio id, and their length:
 *  their bytes are made as they are read (__fixtures__/wav-recording). */
const longWavs = vi.hoisted(() => new Map<string, number>())
vi.mock("./upload", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchCellAudio: vi.fn(async (args: { audioId: string }) => new TextEncoder().encode(args.audioId)),
  fetchCellAudioRange: vi.fn(async (args: { audioId: string; start: number; end: number }) => {
    const { wavFixtureBytes } = await import("./__fixtures__/wav-recording")
    const sec = longWavs.get(args.audioId)
    return (sec != null ? wavFixtureBytes(args.audioId, sec, args.start, args.end) : null) ?? new Uint8Array(0)
  }),
  getCellAudioStreamUrl: vi.fn(async (args: { audioId: string; ext: string }) => `http://stream.test/${args.audioId}.${args.ext}`),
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
  destination = {}
  gains: StubGain[] = []
  createGain() { const g = new StubGain(); this.gains.push(g); return g }
  createBufferSource() { return new StubSource() }
  decodeAudioData(b: ArrayBuffer): Promise<AudioBuffer> {
    if (decodeMode === "hang") return new Promise(() => {})
    if (decodeMode === "fail") return Promise.reject(new Error("EncodingError"))
    // AQU-2501 (stage 1): a window of a long WAV, really read.
    const wav = decodeWavFixture(b)
    if (wav) return Promise.resolve(wav as unknown as AudioBuffer)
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
function line(id: string, startTime: number, endTime: number, takeSec: number, att: Record<string, number> = {}, ext = "wav"): CellData {
  const audioId = `audio-${id}-1700000000-take`
  lengths.set(audioId, takeSec)
  return {
    id, fileId: "f1", original: "", translated: "", medium: "text", startTime, endTime,
    selectedAudioId: `${audioId}.${ext}`,
    attachments: { [`${audioId}.${ext}`]: { type: "audio", url: `frontier-audio://${audioId}.${ext}`, durationMs: takeSec * 1000, ...att } },
  } as unknown as CellData
}

const ctxFor = (cells: CellData[]): PlayContext => ({
  cells,
  projectId: "p1",
  session: { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"],
})

const pool = () => getExternalDubsSnapshot().pool
const fromMemory = () => pool().filter((e) => e.memory).map((e) => e.cellId)
const onPlayers = () => pool().filter((e) => !e.memory).map((e) => e.cellId)
const playersSounding = () => FakeAudio.instances.filter((a) => !a.paused)
const sourceFor = (id: string) => [...StubSource.all].reverse().find((s) => s.buffer === bufferOf(id))
const buffers = new WeakMap<object, string>()
const bufferOf = (id: string) => [...StubSource.all].map((s) => s.buffer).find((b) => b && buffers.get(b) === id)

/** Under a film: decode what is due, then play from `atSec`. */
async function film(cells: CellData[], decodeAt = 5): Promise<void> {
  startExternalDubs(ctxFor(cells))
  setExternalDubsPlaying(true)
  tickExternalDubs(decodeAt)
  await settle()
}

beforeEach(() => {
  FakeAudio.instances = []
  StubSource.all = []
  lengths.clear()
  longWavs.clear()
  decodeMode = "ok"
  vi.stubGlobal("Audio", FakeAudio)
  vi.stubGlobal("AudioContext", function AC(this: unknown) {
    ctx = new StubCtx()
    // Tag each decoded buffer with its clip, so a test can find its source.
    const decodeAudioData = ctx.decodeAudioData.bind(ctx)
    ctx.decodeAudioData = async (b: ArrayBuffer) => {
      const id = decodeWavFixture(b)?.id ?? new TextDecoder().decode(b)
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
  setQueueRate(1)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  __resetMemoryClipsForTests()
  __resetMixerForTests()
  resetOutputContextForTests()
})

describe("short clips play from memory (AQU-2471)", () => {
  it("a short take plays from memory, with no player; so does a long WAV, a window at a time; one memory cannot hold keeps its player", async () => {
    // AQU-2501 (stage 1): a 90 s WAV is read a window at a time; a three-hour
    // webm (a format memory cannot cut, too long to decode whole) is not.
    longWavs.set("audio-bed-1700000000-take", 90)
    await film([line("a", 10, 12, 2), line("bed", 10, 200, 90), line("tape", 10, 200, 3 * 3600, {}, "webm")])
    tickExternalDubs(10.05)
    await settle()
    expect(fromMemory().sort()).toEqual(["a", "bed"])
    expect(onPlayers()).toEqual(["tape"])
    // The take sounds from its buffer, joined where the film is.
    expect(sourceFor("a")?.started?.offset).toBeCloseTo(0.05, 3)
    // …and the long one from its first window, on the recording's own frame
    // 0.05 s in (its samples are their frame numbers), not on a player.
    const bed = sourceFor("bed")!
    expect((bed.buffer as unknown as FixtureBuffer).frameAt(Math.round(bed.started!.offset * 48000))).toBe(0.05 * 48000)
    expect(playersSounding().map((p) => p.src)).toEqual(["http://stream.test/audio-tape-1700000000-take.webm"])
  })

  it("a clip not in memory by its moment holds the film for it — no player, nothing silent (AQU-2501, stage 2)", async () => {
    decodeMode = "hang"
    await film([line("a", 10, 12, 2)])
    tickExternalDubs(10.05)
    await settle()
    expect(onPlayers()).toEqual([])
    expect(playersSounding()).toHaveLength(0)
    expect(fromMemory()).toHaveLength(0)
  })

  it("…and so does one the browser will not decode", async () => {
    decodeMode = "fail"
    await film([line("a", 10, 12, 2)])
    tickExternalDubs(10.05)
    await settle()
    expect(onPlayers()).toEqual(["a"])
    expect(playersSounding()).toHaveLength(1)
  })

  it("fifty at once all sound, far past the 32-player ceiling, and take no player", async () => {
    await film(Array.from({ length: 50 }, (_, i) => line(`fx${i}`, 10, 12, 1)))
    tickExternalDubs(10.05)
    await settle()
    expect(fromMemory()).toHaveLength(50)
    expect(StubSource.all.filter((s) => s.started && !s.stopped)).toHaveLength(50)
    expect(playersSounding()).toHaveLength(0)
  })

  it("a jump into the middle of a take starts it at that offset into its buffer", async () => {
    await film([line("a", 10, 20, 4)])
    tickExternalDubs(11.5) // a scrub, 1.5 s into the take
    await settle()
    expect(fromMemory()).toEqual(["a"])
    expect(sourceFor("a")?.started?.offset).toBeCloseTo(1.5, 3)
    expect(sourceFor("a")?.started?.duration).toBeCloseTo(2.5, 3)
  })

  it("stops at its trim end, and is let go there", async () => {
    await film([line("a", 10, 20, 3, { trimEndMs: 1500 })])
    tickExternalDubs(10.05)
    await settle()
    const src = sourceFor("a")!
    // Given exactly the part up to its trim end, so it stops ON it.
    expect(src.started?.offset).toBeCloseTo(0.05, 3)
    expect(src.started?.duration).toBeCloseTo(1.45, 3)
    src.end()
    expect(pool()).toEqual([])
  })

  it("pauses where it is and resumes from there", async () => {
    await film([line("a", 10, 20, 4)])
    tickExternalDubs(10.05)
    await settle()
    const first = sourceFor("a")!
    ctx.currentTime = first.started!.when + 0.5
    setExternalDubsPlaying(false)
    expect(first.stopped).toBe(true)
    expect(pool()).toMatchObject([{ cellId: "a", paused: true, memory: true }])
    setExternalDubsPlaying(true)
    const again = StubSource.all[StubSource.all.length - 1]
    expect(again).not.toBe(first)
    expect(again.started?.offset).toBeCloseTo(0.55, 3)
  })

  it("its track's mute silences it without letting it go", async () => {
    await film([line("a", 10, 20, 4)])
    tickExternalDubs(10.05)
    await settle()
    setQueueAudibility({ source: true, target: false })
    expect(pool()).toMatchObject([{ cellId: "a", muted: true, memory: true }])
    // The take's gain is what goes to zero (the mixer's take gain).
    expect(ctx.gains.some((g) => g.gain.value === 0)).toBe(true)
  })

  it("plays at its take's volume", async () => {
    await film([line("a", 10, 20, 4, { gainDb: -6 })])
    tickExternalDubs(10.05)
    await settle()
    expect(ctx.gains.some((g) => Math.abs(g.gain.value - Math.pow(10, -6 / 20)) < 1e-6)).toBe(true)
  })

  it("at another speed it is handed to a player at its place, which keeps its pitch", async () => {
    await film([line("a", 10, 20, 4)])
    tickExternalDubs(10.05)
    await settle()
    const src = sourceFor("a")!
    ctx.currentTime = src.started!.when + 1
    setQueueRate(1.5)
    await settle()
    expect(src.stopped).toBe(true)
    expect(onPlayers()).toEqual(["a"])
    const player = playersSounding()[0]
    expect(player.playbackRate).toBe(1.5)
    expect(player.currentTime).toBeCloseTo(1.05, 3)
  })

  it("is handed to the mixer just before its moment, timed on the context clock", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] })
    const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
    startExternalDubs(ctxFor([line("a", 10, 12, 2)]))
    setExternalDubsPlaying(true)
    tickExternalDubs(9.5)
    await flush()
    await vi.advanceTimersByTimeAsync(350) // the film at 9.85
    expect(sourceFor("a")).toBeUndefined()
    await vi.advanceTimersByTimeAsync(60) // the film at 9.91: handed over
    const src = sourceFor("a")!
    expect(src.started?.offset).toBe(0)
    // It starts when the film reaches 10.0 s, on the context clock.
    expect(src.started!.when - ctx.currentTime).toBeCloseTo(0.1, 2)
    expect(pool()).toMatchObject([{ cellId: "a", memory: true }])
    expect(playersSounding()).toHaveLength(0)
  })
})

// ── Following the recordings: layers ────────────────────────────────────────

describe("following the recordings, layers play from memory too (AQU-2471)", () => {
  const TRACK = "trk-1"
  /** A line of a book: a 0.1 s main take on a player, and a 6 s take on Track 1 from its start. */
  function bookLine(id: string): CellData {
    const mainId = `audio-${id}-1700000000-main.webm`
    const layer = `audio-${id}-1700000000-take`
    lengths.set(layer, 6)
    return {
      id, fileId: "f1", original: `${id} words`, translated: "", medium: "text",
      selectedAudioId: mainId,
      selectedBySlot: { [TRACK]: `${layer}.wav` },
      attachments: {
        [mainId]: { type: "audio", url: `http://audio.test/${id}.webm`, slot: "recording", durationMs: 100 },
        [`${layer}.wav`]: { type: "audio", url: `frontier-audio://${layer}.wav`, slot: TRACK, durationMs: 6000, targetOffsetMs: 0 },
      },
    } as unknown as CellData
  }
  const layers = () => getDubDebugSnapshot().pool.filter((e) => e.slot === TRACK)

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

  it("forty sounding at once all play — the ones in memory need no player", async () => {
    const book = Array.from({ length: 40 }, (_, i) => bookLine(`b${i + 1}`))
    startQueueAtTime(ctxFor(book), 0)
    await settle() // the layers due in the next few seconds are decoded
    seekQueueToTime(3.95)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b40" })
    // AQU-2501 (review, Nov 9), finding 2: the layers start with their line's
    // own take, once its player sounds.
    FakeAudio.instances.find((a) => a.src === "http://audio.test/b40.webm" && !a.paused)!.tick(0.051)
    await new Promise((r) => setTimeout(r, 10))
    await settle()
    const sounding = layers()
    expect(sounding).toHaveLength(40)
    // The first was due at once, before anything was in memory: Play waited
    // for it (AQU-2501, stage 2), so it too needs no player.
    expect(sounding.filter((e) => !e.memory).map((e) => e.cellId)).toEqual([])
    // The last one started 0.05 s ago: it joins that far into its clip (and
    // the moment it is handed to the mixer ahead).
    expect(sourceFor("b40")?.started?.offset).toBeGreaterThan(0.05)
    expect(sourceFor("b40")?.started?.offset).toBeLessThan(0.06)
  })
})
