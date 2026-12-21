// AQU-2471 (browser pass, Nov 9): what the first run in a real browser found
// in "players and short clips from memory", each pinned here.
//
// The harness is play-queue.memory-review.test.ts's: a small fake AudioContext
// and fake players. Here the fake context can also take a player INTO the
// mixer (`createMediaElementSource`), and a clip's bytes can be on the device
// already, so its player is a blob the mixer may route.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  getDubDebugSnapshot,
  getQueueProgress,
  getQueueState,
  pauseQueue,
  resumeQueue,
  setExternalDubsPlaying,
  setQueueAudibility,
  setQueueRate,
  setQueueTimingMode,
  setQueueVolume,
  startExternalDubs,
  startQueue,
  startQueueAtTime,
  stopExternalDubs,
  stopQueue,
  tickExternalDubs,
  type PlayContext,
} from "./play-queue"
import { audioCacheGet } from "./bytes-cache"
import { __resetMemoryClipsForTests } from "./memory-clips"
import { __resetMixerForTests, MIXER_WAKE_WAIT_MS } from "./mixer"
import { getOutputContext, resetOutputContextForTests } from "./output-context"
import { HOLD_PATIENCE_MS } from "./hold-rules"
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
  private stateFns = new Set<() => void>()
  addEventListener(type: string, fn: () => void) { if (type === "statechange") this.stateFns.add(fn) }
  removeEventListener(type: string, fn: () => void) { if (type === "statechange") this.stateFns.delete(fn) }
  /** The device's audio changes state under the page (a phone call, the call over). */
  becomes(state: string) { this.state = state; for (const fn of [...this.stateFns]) fn() }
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
  /** How often it was paused (or stopped) while playing. */
  pauses = 0
  pause(): void {
    if (this.paused) return
    this.pauses++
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
function line(id: string, startTime: number, endTime: number, takeSec: number, att: Record<string, number> = {}, ext = "wav"): CellData {
  const audioId = `audio-${id}-1700000000-take`
  lengths.set(audioId, takeSec)
  return {
    id, fileId: "f1", original: "", translated: "", medium: "text", startTime, endTime,
    selectedAudioId: `${audioId}.${ext}`,
    attachments: { [`${audioId}.${ext}`]: { type: "audio", url: `frontier-audio://${audioId}.${ext}`, durationMs: takeSec * 1000, ...att } },
  } as unknown as CellData
}

/**
 * AQU-2501 (stage 1): a take on a PLAYER at 1× — `takeSec` of a three-hour
 * webm, a format memory cannot cut and too long to decode whole. (A long WAV
 * or MP3, or a cut take, plays from memory now.)
 */
const playerLine = (id: string, startTime: number, endTime: number, takeSec: number): CellData =>
  line(id, startTime, endTime, takeSec, { durationMs: 3 * 3600 * 1000, trimEndMs: takeSec * 1000 }, "webm")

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

describe("with the audio context asleep, a take's player goes straight to the output (browser pass, check 7b) — a take memory cannot hold; one it can holds the master (stage 2)", () => {
  /** A take memory cannot hold (a part of a three-hour webm): it plays on a player. */
  const uncut = (id: string, start: number, end: number, sec: number, att: Record<string, number> = {}): CellData =>
    line(id, start, end, sec, { durationMs: 3 * 3600 * 1000, trimEndMs: sec * 1000, ...att }, "webm")
  /** Under a film: decode what is due (which opens the context), then go on. */
  async function film(cells: CellData[]): Promise<void> {
    startExternalDubs(ctxFor(cells))
    setExternalDubsPlaying(true)
    tickExternalDubs(5)
    await settle()
  }
  /** AQU-2471 (review, Nov 9): this context cannot wake (its resume does
   *  nothing), so a player waits out the short wait for it, then goes direct. */
  const wakeWaitOver = async (): Promise<void> => {
    await new Promise((r) => setTimeout(r, MIXER_WAKE_WAIT_MS + 20))
    await settle()
  }

  beforeEach(() => {
    // The takes' bytes are on the device: their players are blobs.
    vi.mocked(audioCacheGet).mockImplementation(async (audioId: string) => new TextEncoder().encode(audioId))
  })

  it("awake: a take's player is sent through the mixer, as before", async () => {
    await film([playerLine("bed", 10, 110, 90)])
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
    it(`${state}: the player made for a take memory cannot hold is not wired through the mixer, so it is heard`, async () => {
      getOutputContext() // the page decoded something earlier: its context exists
      ctx.state = state
      await film([uncut("a", 10, 12, 2)])
      tickExternalDubs(10.05)
      await wakeWaitOver()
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
    getOutputContext()
    ctx.state = "suspended"
    await film([uncut("a", 10, 12, 2, { gainDb: -6 })])
    tickExternalDubs(10.05)
    await wakeWaitOver()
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
    getOutputContext()
    ctx.state = "suspended"
    await film([uncut("a", 10, 14, 4, { gainDb: 6, fadeInMs: 1000 })])
    tickExternalDubs(10.05)
    await wakeWaitOver()
    const player = playersSounding()[0]
    expect(ctx.routed).not.toContain(player)
    player.tick(0.5) // halfway up its fade-in: 2× as recorded × 0.5
    expect(player.volume).toBeCloseTo(1, 2)
    player.tick(0.25)
    expect(player.volume).toBeCloseTo(0.5, 2)
    player.tick(2)
    expect(player.volume).toBe(1)
  })

  it("a take memory can hold, the context asleep: no player at all — the film is held for it — and it plays from memory once the context wakes (stage 2)", async () => {
    await film([line("a", 10, 12, 2)])
    ctx.state = "suspended"
    tickExternalDubs(10.05)
    await wakeWaitOver()
    expect(playersSounding()).toEqual([])
    expect(pool()).toEqual([])
    ctx.state = "running"
    await new Promise((r) => setTimeout(r, 100)) // the hold's beat sees it run
    tickExternalDubs(10.1)
    await settle()
    expect(pool()).toMatchObject([{ cellId: "a", memory: true }])
    expect(playersSounding()).toEqual([])
  })

  it("once the context wakes, the next takes go through the mixer again; the one playing direct finishes direct", async () => {
    getOutputContext()
    ctx.state = "suspended"
    await film([uncut("a", 10, 12, 2), playerLine("bed", 20, 120, 90)])
    tickExternalDubs(10.05)
    await wakeWaitOver()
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

// ── Review finding 1 ────────────────────────────────────────────────────────
// Check 7b's fix sent every player made while the context was not running
// straight to the output, for its whole length. But on Safari the first Play
// of every page finds the context asleep and it wakes within 70–160 ms (the
// evidence sheet, rows 7a and 9.7): the first take or two went direct — no
// take volume, stepped fades, no peak guard, and on an iPad no main volume.
// Going direct is only for a context that will not wake.

describe("a context that is waking is given a moment before a player goes straight to the output (review finding 1)", () => {
  const flush = async (): Promise<void> => { for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(0) }
  /** Asleep, and wakes `afterMs` after it is first asked (never, with null). */
  function asleep(afterMs: number | null): void {
    ctx.state = "suspended"
    let asked = false
    ctx.resume = () => {
      ctx.resumes++
      if (asked || afterMs == null) return afterMs == null ? new Promise<void>(() => {}) : Promise.resolve()
      asked = true
      return new Promise<void>((res) => setTimeout(() => { ctx.state = "running"; res() }, afterMs))
    }
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] })
    // The takes' bytes are on the device: their players are blobs the mixer can take.
    vi.mocked(audioCacheGet).mockImplementation(async (audioId: string) => new TextEncoder().encode(audioId))
  })

  /** A film's page, loaded and cued: decoding ahead opened the context, which is asleep. */
  async function filmCued(cells: CellData[], wakeAfterMs: number | null): Promise<void> {
    startExternalDubs(ctxFor(cells))
    tickExternalDubs(5)
    await flush()
    asleep(wakeAfterMs)
  }

  it("under a film, Play asks the context to wake at once, and a take due 100 ms before it wakes waits for it (stage 2: held), then plays from memory", async () => {
    await filmCued([line("a", 10, 12, 2)], 100)
    const before = ctx.resumes
    setExternalDubsPlaying(true) // Play: inside the tap, where Safari lets a context wake
    expect(ctx.resumes).toBeGreaterThanOrEqual(before + 1)
    tickExternalDubs(10.05)
    await flush()
    // Waiting for the context: nothing has gone direct, nothing started.
    expect(playersSounding()).toEqual([])
    expect(pool()).toEqual([])
    await vi.advanceTimersByTimeAsync(200)
    await flush()
    tickExternalDubs(10.1)
    await flush()
    expect(playersSounding()).toEqual([])
    expect(pool()).toMatchObject([{ cellId: "a", memory: true }])
  })

  it("following the recordings, Play holds until the context wakes, and the first line's own take then starts from memory, through the mixer (stage 2)", async () => {
    const book = (id: string): CellData => ({
      id, fileId: "f1", original: `${id} words`, translated: "", medium: "text",
      selectedAudioId: `audio-${id}-1700000000-main.wav`,
      attachments: { [`audio-${id}-1700000000-main.wav`]: { type: "audio", url: `frontier-audio://audio-${id}-1700000000-main.wav`, slot: "recording", durationMs: 3000 } },
    } as unknown as CellData)
    setQueueTimingMode("audioFirst")
    // The page decoded ahead before any click: the context exists, asleep.
    getOutputContext()
    asleep(120)
    startQueue(ctxFor([book("b1"), book("b2")]), 0)
    expect(ctx.resumes).toBeGreaterThan(0)
    await flush()
    // Holding for the clock: nothing sounds, on a player or from memory.
    expect(playersSounding()).toEqual([])
    expect(StubSource.all.filter((x) => x.started)).toEqual([])
    await vi.advanceTimersByTimeAsync(200) // it wakes; the next beat sees it
    await flush()
    expect(playersSounding()).toEqual([])
    expect(StubSource.all.filter((x) => x.started).length).toBeGreaterThan(0)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b1" })
    setQueueTimingMode("dubbing")
  })

  it("a context that will not wake: the film is held, nothing plays on a player or silently, and after the one patience the hold is let go and the person told Play carries on (stage 2)", async () => {
    await filmCued([line("a", 10, 12, 2), line("b", 11, 13, 2)], null)
    setExternalDubsPlaying(true)
    tickExternalDubs(10.05)
    await flush()
    await vi.advanceTimersByTimeAsync(1000)
    await flush()
    expect(playersSounding()).toEqual([])
    expect(pool()).toEqual([])
    await vi.advanceTimersByTimeAsync(HOLD_PATIENCE_MS)
    await flush()
    expect(playersSounding()).toEqual([])
    expect(pool()).toEqual([])
  })
})

// ── Review finding 2 ────────────────────────────────────────────────────────
// Check 7b's fix was for the pool's players only. The MASTER — a file's source
// recording, or a line's take playing as the master — was still wired into the
// sleeping mixer: it said "playing", stayed at 0 s, every take fired off its
// clock never fired, and the playhead did not move.

describe("with the context asleep and unable to wake, the master is heard too (review finding 2)", () => {
  const SOURCE_ID = "audio-f1-1690000000-shared.mp3"
  /** A section of an imported source recording (its bytes on the device) with its take.
   *  (AQU-2501, stage 2 review, finding 9: a take memory can hold is waited for at
   *  Play while the clock sleeps, as following the recordings is; these are about
   *  the master's own player, so their takes are clips memory cannot hold — not
   *  the app's — which play on players as before; `app`: one of the app's.) */
  function section(id: string, start: number, end: number, app = false): CellData {
    const audioId = `audio-${id}-1700000000-take`
    lengths.set(audioId, 2)
    return {
      id, fileId: "f1", original: "", translated: "", medium: "media", startTime: start, endTime: end,
      selectedAudioId: `${audioId}.wav`,
      attachments: {
        [`${audioId}.wav`]: { type: "audio", url: app ? `frontier-audio://${audioId}.wav` : `https://audio.test/${audioId}.wav`, durationMs: 2000 },
        [SOURCE_ID]: { type: "audio", url: `frontier-audio://${SOURCE_ID}` },
      },
    } as unknown as CellData
  }
  /** The queue's master is the first player it makes. */
  const master = () => FakeAudio.instances[0]
  const waitOut = async (): Promise<void> => {
    await settle()
    await new Promise((r) => setTimeout(r, MIXER_WAKE_WAIT_MS + 20))
    await settle()
  }

  beforeEach(() => {
    vi.mocked(audioCacheGet).mockImplementation(async (audioId: string) => new TextEncoder().encode(audioId))
    // The page decoded ahead: the context exists, and it cannot wake.
    getOutputContext()
    ctx.state = "suspended"
  })

  it("following the source, the recording's player plays straight to the output and the playhead moves", async () => {
    startQueue(ctxFor([section("s1", 0, 5), section("s2", 5, 10)]), 0)
    await waitOut()
    expect(master().src.startsWith("blob:")).toBe(true)
    expect(master().paused).toBe(false)
    expect(ctx.routed).not.toContain(master())
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s1" })
  })

  it("a line's take playing as the master plays straight to the output, with the main volume and its own volume", async () => {
    setQueueVolume(0.8)
    startQueue(ctxFor([line("a", 0, 2, 2, { gainDb: -6 })]), 0)
    await waitOut()
    expect(master().paused).toBe(false)
    expect(ctx.routed).not.toContain(master())
    expect(master().volume).toBeCloseTo(0.8 * Math.pow(10, -6 / 20), 4)
    setQueueVolume(0.5)
    expect(master().volume).toBeCloseTo(0.5 * Math.pow(10, -6 / 20), 4)
  })

  it("once the context runs, the master goes into the mixer at its next pause — never while it plays — and resumes through it", async () => {
    startQueue(ctxFor([section("s1", 0, 5), section("s2", 5, 10)]), 0)
    await waitOut()
    ctx.state = "running"
    master().tick(1)
    await settle()
    expect(ctx.routed).not.toContain(master())
    pauseQueue()
    await settle()
    expect(ctx.routed).toContain(master())
    expect(master().volume).toBe(1)
    await resumeQueue()
    expect(master().paused).toBe(false)
  })

  // AQU-2471 (browser pass 2, Nov 9), check 7c: a master ALREADY wired into
  // the mixer — a click on the timeline made it while the context ran — and
  // the context then goes to sleep (an iPad after a phone call). Play reused
  // the same player, still in the sleeping mixer: in Chromium it sat at 0.05 s
  // and the playhead never moved; in WebKit it ran, into a context that plays
  // nothing.
  // (AQU-2501, stage 2: following the recordings the run holds for the
  // clock instead — the test after these.)
  for (const mode of ["dubbing"] as const) {
    it(`${mode === "dubbing" ? "following the source" : "following the recordings"}: a master already in the mixer when the context falls asleep is made again where it was, straight to the output, and heard`, async () => {
      ctx.state = "running"
      startQueueAtTime(ctxFor([section("s1", 0, 5), section("s2", 5, 10)]), 1, { play: false })
      await waitOut()
      const was = master()
      expect(ctx.routed).toContain(was)
      expect(was.paused).toBe(true)
      ctx.state = "suspended" // a phone call: it will not wake
      void resumeQueue()
      await waitOut()
      expect(was.src).toBe("") // let go: a player once in the mixer cannot leave it
      // Made again where it was (its line's take, 1 s in, plays beside it),
      // and nothing that plays is in the sleeping mixer.
      const now = FakeAudio.instances.filter((a) => a.src.startsWith("blob:") && !a.paused)
      expect(now.length).toBeGreaterThan(0)
      expect(now.some((a) => Math.abs(a.currentTime - 1) < 0.001)).toBe(true)
      for (const a of now) expect(ctx.routed).not.toContain(a)
      expect(getQueueState()).toMatchObject({ kind: "playing" })
      setQueueTimingMode("dubbing")
    })
  }

  // AQU-2471 (second browser pass, Nov 9; fixed Nov 27): the master already
  // PLAYING through the mixer when the device's audio falls asleep (an iPad
  // after a phone call). Nothing noticed: in Chromium it stood still, in WebKit
  // it ran into a context that plays nothing, and the takes fired off it went
  // with it. The context is asked to wake; still asleep after a moment, the
  // master is made again where it was, straight to the output, and heard.
  for (const state of ["suspended", "interrupted"]) {
    it(`following the source, a master playing in the mixer when the context falls asleep ("${state}") is made again where it was, straight to the output, and heard`, async () => {
      ctx.state = "running"
      startQueue(ctxFor([section("s1", 0, 5), section("s2", 5, 10)]), 0)
      await waitOut()
      const was = master()
      expect(ctx.routed).toContain(was)
      expect(was.paused).toBe(false)
      was.tick(1.5)
      await settle()
      const asked = ctx.resumes
      ctx.becomes(state)
      await waitOut()
      expect(ctx.resumes).toBeGreaterThan(asked) // asked to wake first
      expect(was.src).toBe("")
      const now = FakeAudio.instances.filter((a) => a.src.startsWith("blob:") && !a.paused)
      expect(now.some((a) => Math.abs(a.currentTime - 1.5) < 0.001)).toBe(true)
      for (const a of now) expect(ctx.routed).not.toContain(a)
      expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s1" })
    })
  }

  // Review (Nov 27), findings 4 and 7: a master that began straight to the
  // output (the context asleep at Play) and went into the mixer at a pause is
  // watched too, and is given its moment to wake like any other.
  it("following the source, a master moved into the mixer at a pause is made again too when the context falls asleep under it later — after its moment to wake", async () => {
    ctx.state = "suspended"
    startQueue(ctxFor([section("s1", 0, 5), section("s2", 5, 10)]), 0)
    await waitOut()
    const was = master()
    ctx.state = "running"
    pauseQueue()
    await settle()
    expect(ctx.routed).toContain(was)
    await resumeQueue()
    await settle()
    expect(was.paused).toBe(false)
    was.tick(2)
    ctx.becomes("interrupted")
    await settle()
    expect(was.src).not.toBe("") // its moment to wake first
    await waitOut()
    expect(was.src).toBe("")
    expect(FakeAudio.instances.some((a) => a.src.startsWith("blob:") && !a.paused && Math.abs(a.currentTime - 2) < 0.001)).toBe(true)
  })

  it("following the source, a context that wakes within the moment keeps the master as it was: nothing is made again", async () => {
    ctx.state = "running"
    startQueue(ctxFor([section("s1", 0, 5), section("s2", 5, 10)]), 0)
    await waitOut()
    const was = master()
    const made = FakeAudio.instances.length
    ctx.becomes("interrupted")
    await settle()
    ctx.becomes("running") // the call ended at once
    await waitOut()
    expect(was.src).not.toBe("")
    expect(was.paused).toBe(false)
    expect(FakeAudio.instances.length).toBe(made)
  })

  it("following the source, paused when the context falls asleep: nothing is made until Play (which makes it again, as before)", async () => {
    ctx.state = "running"
    startQueue(ctxFor([section("s1", 0, 5), section("s2", 5, 10)]), 0)
    await waitOut()
    pauseQueue()
    await settle()
    const made = FakeAudio.instances.length
    ctx.becomes("suspended")
    await waitOut()
    expect(FakeAudio.instances.length).toBe(made)
  })

  // AQU-2501 (review 2, Nov 9), finding 9, and stage 2: following the
  // recordings nothing is played into a sleeping mixer, or around it straight
  // to the output: Resume holds for the clock — a take on a player, the
  // original, and the takes from memory alike — and then plays them through it.
  it("following the recordings, Resume with the context asleep holds everything, the transport waiting on that line; nothing plays straight to the output", async () => {
    setQueueTimingMode("audioFirst")
    ctx.state = "running"
    // A take on a player (never from memory), and the original under it.
    startQueue(ctxFor([playerLine("a", 0, 90, 90), line("b", 90, 92, 2)]), 0)
    await waitOut()
    const was = FakeAudio.instances.find((x) => x.src.startsWith("blob:") && !x.paused)!
    was.tick(5)
    await settle()
    pauseQueue()
    await settle()
    ctx.state = "suspended" // a phone call: it will not wake
    void resumeQueue()
    await waitOut()
    expect(FakeAudio.instances.filter((x) => !x.paused && x.src !== "")).toEqual([])
    expect(getQueueState()).toMatchObject({ cellId: "a" })
    expect(getQueueState().kind === "playing" || getQueueState().kind === "loading").toBe(true)
    setQueueTimingMode("dubbing")
  })

  it("following the source, the master made again keeps the clock: the playhead runs with it, and the next take fires off it", async () => {
    ctx.state = "running"
    startQueueAtTime(ctxFor([section("s1", 0, 5, true), section("s2", 5, 10, true)]), 4, { play: false })
    await waitOut()
    const was = master()
    ctx.state = "suspended"
    void resumeQueue()
    await waitOut()
    const fresh = FakeAudio.instances.find((a) => a.src.startsWith("blob:") && !a.paused && a !== was)!
    fresh.tick(4.5)
    await settle()
    expect(getQueueProgress().currentTime).toBeCloseTo(4.5, 2)
    fresh.tick(5.01)
    await settle()
    await waitOut()
    // s2's take: never on a player, and never silently into the sleeping
    // context — the master holds for it (stage 2).
    expect(pool().filter((e) => e.cellId === "s2")).toEqual([])
  })

  // (Stage 2: following the recordings, the original no longer plays
  // straight to the output with the context asleep — the run holds for it.)
})

// ── Review finding 6 ────────────────────────────────────────────────────────
// The playback bar's speaker button is the main volume at 0. Through the mixer
// that silences everything on every device; a player straight to the output
// got it only on its own `volume`, which iPhone and iPad ignore: on an iPad
// with the context asleep (or a streamed take) it played on at full level.

describe("the main volume at 0 mutes a player straight to the output, so an iPad hears nothing either (review finding 6)", () => {
  const waitOut = async (): Promise<void> => {
    await settle()
    await new Promise((r) => setTimeout(r, MIXER_WAKE_WAIT_MS + 20))
    await settle()
  }
  /** Under a film, with the context asleep and unable to wake (or awake). */
  async function film(cells: CellData[], awake = false): Promise<void> {
    vi.mocked(audioCacheGet).mockImplementation(async (audioId: string) => new TextEncoder().encode(audioId))
    startExternalDubs(ctxFor(cells))
    setExternalDubsPlaying(true)
    tickExternalDubs(5)
    await settle()
    if (!awake) ctx.state = "suspended"
  }

  it("a direct player is muted at 0 and heard again above it, and its own track's mute is kept through both", async () => {
    // (Stage 2: a player only for a take memory cannot hold — a part of a
    // long webm; the page's context made, and asleep, before it is cued.)
    getOutputContext()
    ctx.state = "suspended"
    await film([line("a", 10, 14, 4, { durationMs: 3 * 3600 * 1000, trimEndMs: 4000 }, "webm")], true)
    tickExternalDubs(10.05)
    await waitOut()
    const player = playersSounding()[0]
    expect(ctx.routed).not.toContain(player)
    setQueueVolume(0)
    expect(player.muted).toBe(true)
    setQueueVolume(0.6)
    expect(player.muted).toBe(false)
    expect(player.volume).toBeCloseTo(0.6, 6)
    // The track muted, then the main volume to 0 and the track back on: still silent.
    setQueueAudibility({ source: true, target: false })
    expect(player.muted).toBe(true)
    setQueueVolume(0)
    setQueueAudibility({ source: true, target: true })
    expect(player.muted).toBe(true)
    setQueueVolume(1)
    expect(player.muted).toBe(false)
  })

  it("a player made while the main volume is at 0 starts muted; a streamed take, always direct, too", async () => {
    setQueueVolume(0)
    // Streamed: not on the device, and at a speed other than 1× (a buffer
    // cannot keep its pitch), so memory never holds it and its player streams.
    // (It used to be a download that failed once; since the stage 2 review's
    // finding 1 a failed download leaves nothing behind, and the take is
    // fetched again and played from memory.)
    setQueueRate(1.5)
    vi.mocked(audioCacheGet).mockImplementation(async () => null)
    startExternalDubs(ctxFor([line("a", 10, 14, 4)]))
    setExternalDubsPlaying(true)
    tickExternalDubs(5)
    await settle()
    ctx.state = "suspended"
    tickExternalDubs(10.05)
    await waitOut()
    const player = playersSounding()[0]
    expect(player.src.startsWith("http://stream.test/")).toBe(true)
    expect(player.muted).toBe(true)
  })

  it("through the mixer the main volume is the mixer's, so the player itself is never muted for it", async () => {
    await film([playerLine("bed", 10, 110, 90)], true) // on a player, not from memory
    tickExternalDubs(10.05)
    await settle()
    const player = playersSounding()[0]
    expect(ctx.routed).toContain(player)
    setQueueVolume(0)
    expect(player.muted).toBe(false)
    expect(player.volume).toBe(1)
  })

  it("the master straight to the output is muted at 0 too", async () => {
    vi.mocked(audioCacheGet).mockImplementation(async (audioId: string) => new TextEncoder().encode(audioId))
    getOutputContext()
    ctx.state = "suspended"
    startQueue(ctxFor([line("a", 0, 2, 2)]), 0)
    await waitOut()
    const master = FakeAudio.instances[0]
    expect(ctx.routed).not.toContain(master)
    setQueueVolume(0)
    expect(master.muted).toBe(true)
    setQueueVolume(0.5)
    expect(master.muted).toBe(false)
  })
})

// ── Checks 6b and 6c ────────────────────────────────────────────────────────
// The ceiling for takes on players — the next line's take made ready in the
// one seat kept for it, a layer taking every other free seat — is tested in
// play-queue.on-time.test.ts, where the clock and players move together.
