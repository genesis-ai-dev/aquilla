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
  getQueueProgress,
  getQueueState,
  pauseQueue,
  resumeQueue,
  setExternalDubsPlaying,
  setQueueAudibility,
  setQueueLayerTrackSlots,
  setQueueRate,
  setQueueTargetSlots,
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

// ── Check 6b ────────────────────────────────────────────────────────────────
// Eighteen long layers and a ceiling of 16 players. A player came free at 3 s
// (the first line's take ended), but the layer that had waited longest, due at
// 1.5 s, only came in at 5.2 s and the next at 8.5 s; two were never heard.
//
// The cause: when line 2 opened with every player sounding, a player was still
// MADE READY for line 3's take, one over the ceiling, and it was that player
// that took each seat as it came free. So a waiting layer got in only when a
// line's take ended with no made-ready player in hand.

describe("following the recordings, a layer waiting for a player gets the first one that comes free (browser pass, check 6b)", () => {
  const TRACKS = Array.from({ length: 18 }, (_, i) => `trk-${i + 1}`)

  /**
   * A line of a book with a 3 s take on the main track, pulled `pullBackMs`
   * back over the take before it. With `layers`: eighteen layer tracks, each
   * with a 12 s clip due 0.1 s apart from 0.1 s into the line — except the
   * first, which is 3.2 s long (0.1 s to 3.3 s).
   */
  function bookLine(id: string, pullBackMs = 0, layers = false, firstShort = true): CellData {
    const mainId = `audio-${id}-1700000000-main.webm`
    const attachments: Record<string, unknown> = {
      [mainId]: {
        type: "audio", url: `http://audio.test/${id}.webm`, slot: "recording", durationMs: 3000,
        ...(pullBackMs ? { recordingsOffsetMs: -pullBackMs } : {}),
      },
    }
    const selectedBySlot: Record<string, string> = {}
    if (layers) {
      TRACKS.forEach((track, i) => {
        const layerId = `audio-${id}-1700000500-${track}.webm`
        selectedBySlot[track] = layerId
        attachments[layerId] = {
          type: "audio", url: `http://audio.test/${id}-${track}.webm`, slot: track,
          durationMs: i === 0 && firstShort ? 3200 : 12000, recordingsOffsetMs: (i + 1) * 100,
        }
      })
    }
    return {
      id, fileId: "f1", original: `${id} words`, translated: "", medium: "text",
      selectedAudioId: mainId, ...(layers ? { selectedBySlot } : {}), attachments,
    } as unknown as CellData
  }
  /** b1 0–2 s (its take rings on to 3 s), b2 2–4 s (to 5 s), b3 4–7 s. */
  const scene = () => [bookLine("b1", 0, true), bookLine("b2", 1000), bookLine("b3", 1000)]

  const el = (name: string) => [...FakeAudio.instances].reverse().find((a) => a.src === `http://audio.test/${name}.webm`)
  /** Every player there is: sounding, or made ready for a clip still to start. */
  const players = () => FakeAudio.instances.filter((a) => a.src !== "")
  const layersSounding = () => pool().filter((e) => e.slot !== "recording").map((e) => e.slot)
  const tracks = (from: number, to: number) => TRACKS.slice(from - 1, to)
  /** A boundary check (every 60 ms) comes round. */
  const beat = async () => { await new Promise((r) => setTimeout(r, 150)); await settle() }

  /** The same book with only three layers: never at the ceiling. */
  const fewLayers = () => {
    const cells = scene()
    for (const track of TRACKS.slice(3)) delete (cells[0].selectedBySlot as Record<string, string>)[track]
    return cells
  }

  /** Play to just after line 2 has opened over the end of line 1's take. */
  async function toLineTwo(cells: CellData[] = scene()): Promise<void> {
    startQueue(ctxFor(cells), 0)
    await settle()
    el("b1")!.tick(1.9)
    await beat()
    el("b1")!.tick(2)
    await beat()
  }
  /** …and on to 3.05 s: line 1's take has ended, so a player is free. */
  async function toFirstFreePlayer(cells: CellData[] = scene()): Promise<void> {
    await toLineTwo(cells)
    el("b1")!.tick(3)
    el("b2")!.tick(1.05)
    await beat()
  }

  beforeEach(() => {
    // An iPad, which reports itself as a Mac: 16 players.
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15" })
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 })
    __resetPlayerCeilingForTests()
    setQueueTargetSlots(["recording", ...TRACKS])
    setQueueLayerTrackSlots(TRACKS)
    setQueueTimingMode("audioFirst")
  })
  afterEach(() => {
    stopQueue()
    setQueueTimingMode("dubbing")
    setQueueTargetSlots(["recording"])
    setQueueLayerTrackSlots([])
    for (const key of ["userAgent", "maxTouchPoints"]) delete (navigator as unknown as Record<string, unknown>)[key]
    __resetPlayerCeilingForTests()
  })

  it("with every player sounding, none is made ready for the next line's take: never more than 16 in all", async () => {
    startQueue(ctxFor(scene()), 0)
    await settle()
    el("b1")!.tick(1.9)
    await beat()
    // Line 1's take, fourteen layers, and the player made ready for line 2's take.
    expect(layersSounding()).toEqual(tracks(1, 14))
    expect(players()).toHaveLength(16)
    el("b1")!.tick(2)
    await beat()
    // Line 2's take came in on its made-ready player, on time, pushing nobody out…
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
    expect(el("b2")!.paused).toBe(false)
    expect(el("b1")!.paused).toBe(false)
    expect(layersSounding()).toEqual(tracks(1, 14))
    // …and that is all sixteen: no seventeenth is made ready for line 3's take.
    expect(pool()).toHaveLength(16)
    expect(players()).toHaveLength(16)
  })

  // AQU-2471 (review, Nov 9), finding 3: one seat is always kept for the next
  // line's own take. The first player to come free (line 1's take ending) is
  // made ready for line 3's take; the waiting layers get the ones after it.
  it("the first player to come free is made ready for the next line's take: the dialogue never pays for the layers", async () => {
    await toFirstFreePlayer()
    expect(layersSounding()).toEqual(tracks(1, 14))
    expect(el("b3")).toBeTruthy()
    expect(el("b3")!.paused).toBe(true)
    expect(players()).toHaveLength(16)
  })

  it("the layer that has waited longest starts as soon as a seat that is not the next take's is free, from the right place in its recording", async () => {
    await toFirstFreePlayer()
    el("b1-trk-1")!.tick(3.2) // the short layer reaches its end (3.3 s)
    el("b2")!.tick(1.35)
    await beat()
    expect(layersSounding()).toEqual(tracks(2, 15))
    const late = el("b1-trk-15")!
    expect(late.paused).toBe(false)
    // Due at 1.5 s, started at 3.35 s: it joins 1.85 s into its recording.
    expect(late.currentTime).toBeCloseTo(1.85, 1)
    expect(players()).toHaveLength(16)
  })

  /** On to line 3 opening at 4 s, with line 2's take ringing on under it. */
  async function toLineThree(cells: CellData[] = scene()): Promise<{ ready: FakeAudio; before: Map<FakeAudio, number> }> {
    await toFirstFreePlayer(cells)
    el("b1-trk-1")!.tick(3.2)
    el("b2")!.tick(1.35)
    await beat()
    const ready = el("b3")!
    const before = new Map(playersSounding().map((p) => [p, p.pauses]))
    el("b2")!.tick(2) // line 2 ends at 4 s; its take rings on, and line 3's is due
    await beat()
    return { ready, before }
  }

  // At the ceiling: line 2's take ringing on and fourteen layers sounding, the
  // sixteenth seat line 3's own. Below it: line 2's take and two layers.
  for (const [where, cells, sounding] of [["at the ceiling", scene, 15], ["below it", fewLayers, 3]] as const) {
    it(`${where}, a line change is warm: the next line's take comes in on its made-ready player and nothing pauses`, async () => {
      const { ready, before } = await toLineThree(cells())
      expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b3" })
      // Its own made-ready player, not one loaded cold when the line opened.
      expect(el("b3")).toBe(ready)
      expect(ready.paused).toBe(false)
      // Nothing that was sounding paused, or was stopped, for it.
      expect(before.size).toBe(sounding)
      for (const [p, n] of before) {
        expect(p.pauses).toBe(n)
        expect(p.paused).toBe(false)
      }
      expect(players().length).toBeLessThanOrEqual(16)
    })
  }

  it("the next waiting layer gets the next seat that frees, in the order they were due; after the last line no seat is kept", async () => {
    await toLineThree()
    // 5.05 s: line 2's take, ringing on, ended at 5 s.
    el("b3")!.tick(1.05)
    await beat()
    expect(el("b2")).toBeUndefined()
    expect(layersSounding()).toEqual(tracks(2, 16))
    expect(el("b1-trk-16")!.currentTime).toBeCloseTo(5.05 - 1.6, 1)
    expect(el("b1-trk-17")).toBeUndefined()
    expect(players()).toHaveLength(16)
  })

  // AQU-2471 (review, Nov 9), finding 4: fix 3 made a line whose take
  // overlaps the one before push out the oldest layer at the ceiling — a hole
  // of a second in the music bed at every overlapped line change.
  it("at the ceiling, a line whose take overlaps the one before stops no layer: the kept seat is its own", async () => {
    await toFirstFreePlayer()
    el("b1-trk-1")!.tick(3.2)
    el("b2")!.tick(1.35)
    await beat()
    const layersBefore = layersSounding()
    const players = new Map(layersBefore.map((t) => [t, el(`b1-${t}`)!]))
    el("b2")!.tick(2) // line 2 ends at 4 s; its take rings on under line 3's
    await beat()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b3" })
    expect(layersSounding()).toEqual(layersBefore)
    for (const [, p] of players) expect(p.pauses).toBe(0)
  })

  // What remains of the push-out rule: a line's own take never waits. With no
  // seat at all — the line opens while the takes of the two lines before it
  // still ring on, so no player could be made ready for it — it pushes out the
  // oldest layer on another track, never an earlier line's take.
  it("with no seat at all, a line's take pushes out the oldest layer, not an earlier take; that layer, which was being heard, gets the first seat back", async () => {
    // b1 0–2 s (its take rings to 3 s); b2 2–2.5 s, its take pulled 2.5 s
    // under line 3's (to 5 s); b3 from 2.5 s. Every layer 12 s long.
    startQueue(ctxFor([bookLine("b1", 0, true, false), bookLine("b2", 1000), bookLine("b3", 2500)]), 0)
    await settle()
    el("b1")!.tick(1.9)
    await beat()
    el("b1")!.tick(2)
    await beat()
    expect(layersSounding()).toEqual(tracks(1, 14))
    const bed = el("b1-trk-1")!
    el("b1")!.tick(2.5)
    el("b2")!.tick(0.5) // line 2 ends at 2.5 s: line 3 opens with both takes ringing on
    await beat()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b3" })
    expect(el("b3")!.paused).toBe(false)
    // (AQU-2501, stage 2): its take was loaded cold, so everything held for it
    // and carries on with it, as it sounds.
    el("b3")!.tick(0.01)
    await beat()
    // The two earlier lines' takes ring on; the oldest layer gave up its seat.
    expect(el("b1")!.paused).toBe(false)
    expect(el("b2")!.paused).toBe(false)
    expect(layersSounding()).toEqual(tracks(2, 14))
    expect(bed.src).toBe("")
    expect(players()).toHaveLength(16)
    // 3.05 s: line 1's take has ended. The layer pushed out while it was being
    // heard comes back first, at its place, ahead of layers never heard.
    el("b3")!.tick(0.55)
    await beat()
    expect(layersSounding()).toContain("trk-1")
    expect(el("b1-trk-1")!.currentTime).toBeCloseTo(3.05 - 0.1, 1)
    expect(el("b1-trk-15")).toBeUndefined()
    expect(players()).toHaveLength(16)
  })

  it("once a player is free and no layer is waiting, the next line's take is made ready again", async () => {
    // Three layers only: nothing ever waits. Line 2 opens under the ceiling.
    startQueue(ctxFor(fewLayers()), 0)
    await settle()
    el("b1")!.tick(2)
    await beat()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
    // Line 3's take is made ready ahead, as it always was.
    expect(el("b3")).toBeTruthy()
    expect(el("b3")!.paused).toBe(true)
  })
})

// ── Check 6c (second pass, Nov 9) ───────────────────────────────────────────
// Chromium told it is an iPad (16 players). Line 1's 6 s take and line 2's
// take (pulled back to 3 s) still ring when line 3 opens at 5 s, and 14 layers
// fill the other seats, so no player could be made ready for line 3's take.
// It pushed out the oldest layer, as it should, and was loaded cold; but the
// line waited for it with everything stopped: every layer and both earlier
// takes paused at 5.16 s, the queue said "loading", the mix was silent for
// about 100 ms, and it all came back 0.2 s later.

describe("following the recordings, a line that opens with no seat gives up only the oldest layer's seat, and everything holds together while its take loads (browser pass 2, check 6c; stage 2)", () => {
  const TRACKS = Array.from({ length: 18 }, (_, i) => `trk-${i + 1}`)
  /** A line with a take of `takeSec` on the main track, pulled `pullBackMs` back
   *  over the take before; with `layers`, eighteen 12 s layers 0.1 s apart from 0.1 s. */
  function bookLine(id: string, takeSec: number, pullBackMs = 0, layers = false): CellData {
    const mainId = `audio-${id}-1700000000-main.webm`
    const attachments: Record<string, unknown> = {
      [mainId]: {
        type: "audio", url: `http://audio.test/${id}.webm`, slot: "recording", durationMs: takeSec * 1000,
        ...(pullBackMs ? { recordingsOffsetMs: -pullBackMs } : {}),
      },
    }
    const selectedBySlot: Record<string, string> = {}
    if (layers) {
      TRACKS.forEach((track, i) => {
        const layerId = `audio-${id}-1700000500-${track}.webm`
        selectedBySlot[track] = layerId
        attachments[layerId] = { type: "audio", url: `http://audio.test/${id}-${track}.webm`, slot: track, durationMs: 12000, recordingsOffsetMs: (i + 1) * 100 }
      })
    }
    return {
      id, fileId: "f1", original: `${id} words`, translated: "", medium: "text",
      selectedAudioId: mainId, ...(layers ? { selectedBySlot } : {}), attachments,
    } as unknown as CellData
  }
  const el = (name: string) => [...FakeAudio.instances].reverse().find((a) => a.src === `http://audio.test/${name}.webm`)
  const beat = async () => { await new Promise((r) => setTimeout(r, 150)); await settle() }
  const layersSounding = () => pool().filter((e) => e.slot !== "recording").map((e) => e.slot)

  beforeEach(() => {
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15" })
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 })
    __resetPlayerCeilingForTests()
    setQueueTargetSlots(["recording", ...TRACKS])
    setQueueLayerTrackSlots(TRACKS)
    setQueueTimingMode("audioFirst")
  })
  afterEach(() => {
    stopQueue()
    setQueueTimingMode("dubbing")
    setQueueTargetSlots(["recording"])
    setQueueLayerTrackSlots([])
    for (const key of ["userAgent", "maxTouchPoints"]) delete (navigator as unknown as Record<string, unknown>)[key]
    __resetPlayerCeilingForTests()
  })

  it("only the oldest layer gives up its seat; everything else holds together while the take loads, a moment, and carries on together — never saying loading for it", async () => {
    // b1 0–3 s (its take rings on to 6 s), b2 3–5 s (to 6 s), b3 from 5 s.
    startQueue(ctxFor([bookLine("b1", 6, 0, true), bookLine("b2", 3, 3000), bookLine("b3", 3, 1000)]), 0)
    await settle()
    for (const t of [0.05, 0.5, 1, 1.5, 2, 2.5, 2.9]) {
      el("b1")!.tick(t)
      await beat()
    }
    el("b1")!.tick(3) // line 2 opens over line 1's take
    await beat()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
    el("b2")!.tick(0.05) // its player sounds
    await beat()
    for (const t of [0.5, 1, 1.5, 1.9]) {
      el("b1")!.tick(3 + t)
      el("b2")!.tick(t)
      await beat()
    }
    expect(layersSounding()).toEqual(TRACKS.slice(0, 14))
    const oldest = el("b1-trk-1")!
    const others = [el("b1")!, el("b2")!, ...TRACKS.slice(1, 14).map((t) => el(`b1-${t}`)!)]
    const pausesBefore = others.map((p) => p.pauses)
    const states: string[] = []
    const watch = setInterval(() => states.push(getQueueState().kind), 1)
    // Line 2 ends at 5 s: line 3 opens with both takes ringing on and no seat.
    el("b1")!.tick(5)
    el("b2")!.tick(2)
    await settle()
    await beat()
    clearInterval(watch)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b3" })
    expect(el("b3")!.paused).toBe(false)
    el("b3")!.tick(0.01) // its player sounds: everything carries on with it
    await beat()
    // The oldest layer gave up its seat…
    expect(oldest.src).toBe("")
    expect(layersSounding()).toEqual(TRACKS.slice(1, 14))
    // …and everything else held for the take once, together, and plays again
    // (stage 2: a hold pauses everything); a hold this short never says "loading".
    expect(others.map((p) => p.pauses)).toEqual(pausesBefore.map((n) => n + 1))
    expect(others.every((p) => !p.paused)).toBe(true)
    expect(states).not.toContain("loading")
  })
})
