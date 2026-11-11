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
import { fetchCellAudio, fetchCellAudioRange, WholeFileAnswer } from "./upload"
import { audioCacheGet, audioCachePut } from "./bytes-cache"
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
  resumes = 0
  resume(): Promise<void> { this.resumes++; return Promise.resolve() }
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
  longWavs.clear()
  vi.mocked(fetchCellAudio).mockClear()
  vi.mocked(fetchCellAudioRange).mockClear()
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

  // AQU-2501 (review 2, Nov 9): line 2's own take is on a player, which sounds
  // a moment after it is told to play — so it is told to play that long
  // BEFORE the line change (the first guess, 40 ms, before any start is
  // measured), and sounds on it. An effect of line 2 is handed to the mixer
  // ahead, during line 1, for its own moment on the same clock: once, from
  // its start, never stopped and started again, and never waiting for the
  // player (which put that player's start delay into the clock at every line).
  it("one that starts just after the line change is handed over for its moment during line 1, and plays once, from its start", async () => {
    startQueue(ctxFor([bookLine("b1", 2), bookLine("b2", 2, 50)]), 0)
    await settle()
    el("b1").tick(1.96) // 90 ms before the effect, 40 ms before the line change
    await beat()
    const made = everFor("b2")
    expect(made).toHaveLength(1)
    expect(made[0].started!.offset).toBe(0)
    const lineChangeAt = made[0].started!.when - 0.05
    ctx.currentTime = lineChangeAt // the audio clock runs on to the line change
    el("b1").tick(2)
    await beat()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
    ctx.currentTime += 0.06
    el("b2").tick(0.06) // line 2 is 60 ms in: the effect has started
    await beat()
    expect(everFor("b2")).toHaveLength(1)
    expect(made[0].stopped).toBe(false)
  })

  it("one that starts ON the line change is handed over for that moment, and that line's own take's player is told to play its start delay before it", async () => {
    startQueue(ctxFor([bookLine("b1", 2), bookLine("b2", 2, 0)]), 0)
    await settle()
    el("b1").tick(1.92) // inside the hand-over window of the effect's start
    await beat()
    const made = everFor("b2")
    expect(made).toHaveLength(1)
    expect(made[0].started!.offset).toBe(0)
    const lineChangeAt = made[0].started!.when
    // Not yet: line 2's player is told to play 40 ms before the line change.
    expect(el("b2").paused).toBe(true)
    ctx.currentTime = lineChangeAt - 0.04
    el("b1").tick(1.96) // line 1's player runs on with the clock
    await beat()
    expect(el("b2").paused).toBe(false)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b1" })
    ctx.currentTime = lineChangeAt
    el("b1").tick(2)
    await beat()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
    expect(made[0].stopped).toBe(false)
    expect(everFor("b2")).toHaveLength(1)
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
  // AQU-2501 (stage 2): "not ready" — the film is held for the clock; a take
  // memory can hold is never given a player, nor started into silence.
  for (const state of ["suspended", "interrupted"]) {
    it(`${state}: a take in memory holds the film until the context runs — no player, no silent start — and the context is asked to wake`, async () => {
      await film([line("a", 10, 12, 2)])
      ctx.state = state
      tickExternalDubs(10.05)
      await settle()
      expect(sourceFor("a")).toBeUndefined()
      expect(pool()).toEqual([])
      expect(playersSounding()).toHaveLength(0)
      expect(ctx.resumes).toBeGreaterThan(0)
    })
  }

  it("once it runs again, the take plays from memory", async () => {
    await film([line("a", 10, 12, 2), line("b", 20, 22, 2)])
    ctx.state = "suspended"
    tickExternalDubs(10.05)
    await settle()
    expect(pool()).toEqual([])
    ctx.state = "running"
    await new Promise((r) => setTimeout(r, 100)) // the hold's beat sees it run
    tickExternalDubs(10.1)
    await settle()
    expect(pool()).toMatchObject([{ cellId: "a", memory: true }])
  })

  it("a take paused in memory, resumed after the context was interrupted, waits for it — then carries on from its place, from memory", async () => {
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
    expect(playersSounding()).toHaveLength(0)
    expect(pool()).toMatchObject([{ cellId: "a", memory: true }])
    ctx.state = "running"
    await new Promise((r) => setTimeout(r, 100))
    await settle()
    const again = sourcesFor("a")
    expect(again).toHaveLength(1)
    expect(again[0].started!.offset).toBeCloseTo(1.05, 2) // it started 0.05 s in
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

  it("a one-second piece of a 110 s recording plays from memory, and the whole recording is never decoded: only the window it sounds in", async () => {
    // AQU-2501 (stage 1): decoding gives the WHOLE file, so the piece would
    // cost 110 s of memory — it is read a window at a time instead.
    longWavs.set("audio-a-1700000000-take", 110)
    await film([line("a", 10, 12, 110, { trimStartMs: 1000, trimEndMs: 2000 })])
    // Its header, and the 8 s window its second sounds in: nothing else.
    // (Stage 1 review, finding 7): its header is kept after its windows.
    expect(__decodedClipKeysForTests()).toEqual(["frontier-audio://audio-a-1700000000-take.wav\u0000w0", "frontier-audio://audio-a-1700000000-take.wav\u0000cut"])
    const asked = vi.mocked(fetchCellAudioRange).mock.calls.map(([a]) => a.end - a.start)
    expect(asked.reduce((a, b) => a + b, 0)).toBeLessThan(10 * 48000 * 4)
    expect(fetchCellAudio).not.toHaveBeenCalled()
    tickExternalDubs(11.05) // the piece starts a second after its line does
    await settle()
    expect(pool()).toMatchObject([{ cellId: "a", memory: true }])
    // From the recording's own frame at 1.05 s, up to its trim end.
    const src = StubSource.all.find((x) => x.started)!
    expect((src.buffer as unknown as FixtureBuffer).frameAt(Math.round(src.started!.offset * 48000))).toBe(Math.round(1.05 * 48000))
    expect(src.started!.duration).toBeCloseTo(0.95, 6)
  })

  it("a range answered with the whole file (a 200, not a 206) is that file's one download: kept on the device, every window after it read from there", async () => {
    // (Stage 1 review, finding 13): cut down and asked again, it downloaded
    // the whole file for every window.
    const id = "audio-a-1700000000-take"
    longWavs.set(id, 110)
    const device = new Map<string, Uint8Array>()
    vi.mocked(audioCachePut).mockImplementation(async (audioId: string, _ext: string, bytes: Uint8Array) => { device.set(audioId, bytes) })
    vi.mocked(audioCacheGet).mockImplementation(async (audioId: string) => device.get(audioId) ?? null)
    vi.mocked(fetchCellAudioRange).mockImplementationOnce(async () => {
      const { wavFixtureBytes } = await import("./__fixtures__/wav-recording")
      throw new WholeFileAnswer(wavFixtureBytes(id, 110, 0, Infinity)!)
    })
    try {
      await film([line("a", 10, 40, 110, { trimStartMs: 1000, trimEndMs: 30000 })])
      expect(fetchCellAudioRange).toHaveBeenCalledTimes(1)
      expect(device.has(id)).toBe(true)
      // The windows it plays across are read from the device, not fetched.
      tickExternalDubs(11.05)
      for (let t = 11.1; t < 30; t += 0.25) {
        ctx.currentTime += 0.25
        tickExternalDubs(t)
        await settle()
      }
      expect(fetchCellAudioRange).toHaveBeenCalledTimes(1)
      expect(fetchCellAudio).not.toHaveBeenCalled()
      expect(__decodedClipKeysForTests().filter((k) => k.includes(`${id}.wav\u0000w`)).length).toBeGreaterThan(1)
    } finally {
      vi.mocked(audioCachePut).mockImplementation(async () => {})
      vi.mocked(audioCacheGet).mockImplementation(async () => null)
    }
  })

  it("Stop aborts the reads still out, and leaves the take free to be read again at once", async () => {
    // (Stage 1 review, finding 8): a long download carried on after Stop, and
    // a window fetched after a seek landed and was decoded for nothing.
    const id = "audio-a-1700000000-take"
    longWavs.set(id, 110)
    const signals: AbortSignal[] = []
    vi.mocked(fetchCellAudioRange).mockImplementationOnce(async (args: { signal?: AbortSignal }) => {
      signals.push(args.signal!)
      return new Promise<Uint8Array>((_, reject) => args.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))
    })
    await film([line("a", 10, 40, 110, { trimStartMs: 1000, trimEndMs: 30000 })])
    expect(signals).toHaveLength(1)
    expect(signals[0].aborted).toBe(false)
    stopExternalDubs()
    stopQueue()
    await settle()
    expect(signals[0].aborted).toBe(true)
    // Not refused for having been aborted: played again, it is read again.
    await film([line("a", 10, 40, 110, { trimStartMs: 1000, trimEndMs: 30000 })])
    // The header again, then the windows its first seconds need.
    expect(vi.mocked(fetchCellAudioRange).mock.calls.length).toBeGreaterThanOrEqual(3)
    expect(__decodedClipKeysForTests().some((k) => k.includes(`${id}.wav\u0000w`))).toBe(true)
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
  // AQU-2501 (stage 1): a take on a player at 1× — 90 s of a three-hour webm,
  // a format memory cannot cut, too long to decode whole. (A 90 s WAV plays
  // from memory now, a window at a time.)
  const bed = (id: string, start: number) => line(id, start, start + 100, 90, { durationMs: 3 * 3600 * 1000, trimEndMs: 90_000 }, "webm")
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
