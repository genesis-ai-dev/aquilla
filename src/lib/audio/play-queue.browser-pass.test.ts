// AQU-2471 (browser pass, Nov 9): what the first run in a real browser found
// in "players and short clips from memory", each pinned here.
//
// The harness is play-queue.memory-review.test.ts's: a small fake AudioContext
// and fake players. Here the fake context can also take a player INTO the
// mixer (`createMediaElementSource`), and a clip's bytes can be on the device
// already, so its player is a blob the mixer may route.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  __resetPlayerCeilingForTests,
  getDubDebugSnapshot,
  getQueueState,
  setExternalDubsPlaying,
  setQueueAudibility,
  setQueueLayerTrackSlots,
  setQueueRate,
  setQueueTargetSlots,
  setQueueTimingMode,
  setQueueVolume,
  startExternalDubs,
  startQueue,
  stopExternalDubs,
  stopQueue,
  tickExternalDubs,
  type PlayContext,
} from "./play-queue"
import { audioCacheGet } from "./bytes-cache"
import { __resetMemoryClipsForTests } from "./memory-clips"
import { __resetMixerForTests } from "./mixer"
import { resetOutputContextForTests } from "./output-context"
import type { CellData } from "@/hooks/useCells"

/** Decoded length of each clip, by its audio id. */
const lengths = new Map<string, number>()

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
  buffer: { duration: number } | null = null
  onended: (() => void) | null = null
  started: { when: number; offset: number; duration: number } | null = null
  stopped = false
  constructor() { StubSource.all.push(this) }
  start(when: number, offset: number, duration: number) { this.started = { when, offset, duration } }
  stop() { this.stopped = true }
  connect() {}
  disconnect() {}
}
class StubCtx {
  state = "running"
  currentTime = 100
  resumes = 0
  /** A context that cannot wake: resume is asked and nothing happens. */
  resume(): Promise<void> { this.resumes++; return Promise.resolve() }
  destination = {}
  /** Every player sent through the mixer. */
  routed: FakeAudio[] = []
  createGain() { return new StubGain() }
  createBufferSource() { return new StubSource() }
  createMediaElementSource(el: FakeAudio) { this.routed.push(el); return { connect() {} } }
  decodeAudioData(b: ArrayBuffer): Promise<AudioBuffer> {
    const duration = lengths.get(new TextDecoder().decode(b)) ?? 2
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
    this.emit("play")
  }
  pause(): void {
    if (this.paused) return
    this.paused = true
    this.onpause?.()
    this.emit("pause")
  }
  /** A timeupdate tick at clip second `t`: playback, not a seek. */
  tick(t: number): void {
    this._t = t
    this.ontimeupdate?.()
    this.emit("timeupdate")
  }
  /** It played to its end. */
  end(): void {
    this.ended = true
    this.paused = true
    this.onended?.()
  }
  private listeners = new Map<string, Set<() => void>>()
  private emit(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn()
  }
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
const playersSounding = () => FakeAudio.instances.filter((a) => !a.paused)

beforeEach(() => {
  FakeAudio.instances = []
  StubSource.all = []
  lengths.clear()
  vi.stubGlobal("Audio", FakeAudio)
  vi.stubGlobal("AudioContext", function AC(this: unknown) {
    ctx = new StubCtx()
    return ctx
  } as unknown as typeof AudioContext)
  setQueueAudibility({ source: true, target: true })
})

afterEach(() => {
  stopExternalDubs()
  stopQueue()
  setQueueTimingMode("dubbing")
  setQueueRate(1)
  setQueueVolume(1)
  vi.mocked(audioCacheGet).mockImplementation(async () => null)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  __resetMemoryClipsForTests()
  __resetMixerForTests()
  resetOutputContextForTests()
})

// ── Check 7b ────────────────────────────────────────────────────────────────
// With the audio context asleep and unable to wake, a take was not handed to
// memory and a player was made for it: right. But a take whose bytes are on
// the device got a player wired THROUGH the mixer, and the mixer's context is
// the thing that is asleep: the player said "playing" for 4.6 s, its position
// never left 0 s, and nothing was heard.

describe("with the audio context asleep, a take's player goes straight to the output (browser pass, check 7b)", () => {
  /** Under a film: decode what is due (which opens the context), then go on. */
  async function film(cells: CellData[]): Promise<void> {
    startExternalDubs(ctxFor(cells))
    setExternalDubsPlaying(true)
    tickExternalDubs(5)
    await settle()
  }

  beforeEach(() => {
    // The takes' bytes are on the device: their players are blobs.
    vi.mocked(audioCacheGet).mockImplementation(async (audioId: string) => new TextEncoder().encode(audioId))
  })

  it("awake: a long take's player is sent through the mixer, as before", async () => {
    await film([line("bed", 10, 110, 90)])
    tickExternalDubs(10.05)
    await settle()
    const player = playersSounding()[0]
    expect(player.src.startsWith("blob:")).toBe(true)
    expect(ctx.routed).toContain(player)
    expect(player.volume).toBe(1)
  })

  // Safari keeps a context made outside a tap suspended; iOS reports one cut
  // off by a phone call (or the tab going away) as "interrupted".
  for (const state of ["suspended", "interrupted"]) {
    it(`${state}: the player made for a take in memory is not wired through the mixer, so it is heard`, async () => {
      await film([line("a", 10, 12, 2)])
      ctx.state = state
      tickExternalDubs(10.05)
      await settle()
      expect(pool()).toMatchObject([{ cellId: "a", memory: false }])
      const player = playersSounding()[0]
      expect(player).toBeTruthy()
      expect(player.src.startsWith("blob:")).toBe(true)
      expect(ctx.routed).not.toContain(player)
      // …and the context is asked to wake, so later takes can use it.
      expect(ctx.resumes).toBeGreaterThan(0)
    })
  }

  it("asleep: the main volume, the track's mute and the take's own volume still apply to it", async () => {
    setQueueVolume(0.8)
    await film([line("a", 10, 12, 2, { gainDb: -6 })])
    ctx.state = "suspended"
    tickExternalDubs(10.05)
    await settle()
    const player = playersSounding()[0]
    expect(ctx.routed).not.toContain(player)
    const takeLevel = Math.pow(10, -6 / 20)
    expect(player.volume).toBeCloseTo(0.8 * takeLevel, 4)
    setQueueVolume(0.5)
    expect(player.volume).toBeCloseTo(0.5 * takeLevel, 4)
    setQueueAudibility({ source: true, target: false })
    expect(player.muted).toBe(true)
  })

  it("asleep: a take turned UP plays as recorded (a player cannot go above that), and its fades still shape it", async () => {
    await film([line("a", 10, 14, 4, { gainDb: 6, fadeInMs: 1000 })])
    ctx.state = "suspended"
    tickExternalDubs(10.05)
    await settle()
    const player = playersSounding()[0]
    expect(ctx.routed).not.toContain(player)
    player.tick(0.5) // halfway up its fade-in: 2× as recorded × 0.5
    expect(player.volume).toBeCloseTo(1, 2)
    player.tick(0.25)
    expect(player.volume).toBeCloseTo(0.5, 2)
    player.tick(2)
    expect(player.volume).toBe(1)
  })

  it("once the context wakes, the next takes go through the mixer again; the one playing direct finishes direct", async () => {
    await film([line("a", 10, 12, 2), line("bed", 20, 120, 90)])
    ctx.state = "suspended"
    tickExternalDubs(10.05)
    await settle()
    const direct = playersSounding()[0]
    expect(ctx.routed).not.toContain(direct)
    ctx.state = "running"
    direct.tick(0.5)
    await settle()
    // Not re-wired in the middle of the take.
    expect(ctx.routed).not.toContain(direct)
    expect(direct.paused).toBe(false)
    for (let t = 11; t <= 20; t += 1) tickExternalDubs(t)
    tickExternalDubs(20.05)
    await settle()
    const bed = playersSounding().find((p) => p !== direct)!
    expect(bed).toBeTruthy()
    expect(ctx.routed).toContain(bed)
    expect(bed.volume).toBe(1)
  })
})
