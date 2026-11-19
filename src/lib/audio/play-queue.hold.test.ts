// AQU-2501 (Sam, Nov 10), stage 2: "Play never runs ahead of what it has to
// play." When something a moment needs is not ready, Play HOLDS everything —
// the playhead, the takes on other tracks, the music, the original — and
// carries on together, from the same place, when it is (play-queue.ts, "the
// hold"). One "loading" rule, one patience.
//
// The real queue runs here with the realistic order of events the reviewers
// asked for: a player fires `play` and `pause` a task after it is told to,
// never inside the call; downloads share one slow link, one at a time, as a
// phone hotspot does; the audio clock and the timers move together in 1 ms
// steps. Every take's bytes name it, and a decoded buffer remembers which take
// it is, so where each part starts on the audio clock is read exactly.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  getDubDebugSnapshot,
  getQueueProgress,
  getQueueState,
  pauseQueue,
  resumeQueue,
  seekQueueToTime,
  setExternalDubsPlaying,
  setQueueAudibility,
  setQueueRate,
  setQueueLayerTrackSlots,
  setQueueTargetSlots,
  setQueueTimingMode,
  skipForward,
  startExternalDubs,
  startQueue,
  stopExternalDubs,
  stopQueue,
  tickExternalDubs,
  type PlayContext,
} from "./play-queue"
import { __resetMemoryClipsForTests } from "./memory-clips"
import { __resetMixerForTests, EDGE_FADE_SEC } from "./mixer"
import { getOutputContext, resetOutputContextForTests } from "./output-context"
import { HOLD_PATIENCE_MS, HOLD_SAYS_LOADING_MS } from "./hold-rules"
import { playedProgramme } from "@/lib/timeline/programme"
import { clearVideoControllerIf, setVideoController, type VideoController } from "@/lib/timeline/video-controller"
import type { CellData } from "@/hooks/useCells"
import { decodeWavFixture } from "./__fixtures__/wav-recording"

// ── The network: one slow link, one download at a time ──────────────────────

const net = vi.hoisted(() => ({
  /** How long each whole-take download holds the link, in ms (0: at once). */
  perTakeMs: 0,
  /** When the link is next free, on the page's clock. */
  freeAt: 0,
  /** Takes whose download does not come (a dead connection) until let through, by line. */
  never: new Set<string>(),
  /** Those downloads, waiting: let one through. */
  waiting: new Map<string, () => void>(),
  /** Takes whose clip is gone from the store (a 404), by line. */
  missing: new Set<string>(),
  /** Takes whose next download fails at once (a network blip), by line: once each. */
  failOnce: new Set<string>(),
  /** Takes whose every download fails at once (a server error, an outage), by line. */
  failAlways: new Set<string>(),
  /** (Re-check review, findings 2 and 3): the downloads' memory of a failure, as
   *  upload.ts keeps it: a background ask (`orLastFailure`) gets it with no request,
   *  until it is forgotten (`forgetTakeFailures`) or a fresh ask comes. */
  remembered: new Set<string>(),
  /** Each ask of a take's download, by line: whether it took the last failure as its answer. */
  asks: [] as { line: string; orLastFailure: boolean }[],
  /** Every download aborted, by line, in order. */
  aborted: [] as string[],
  /** Long WAV recordings read a range at a time, by line: their length in seconds. */
  wavs: new Map<string, number>(),
  /** How long each range read takes, its bytes trickling in meanwhile (0: at once). */
  rangeMs: 0,
  /** Range reads asked for. */
  ranges: 0,
  /** Every download asked for: its line, and when it landed (null: not yet). */
  log: [] as { line: string; landedAt: number | null }[],
  /** How many are out at once now, and at most. */
  out: 0,
  maxOut: 0,
}))
const lineOf = (s: string): string => /(?:audio\.test\/|audio-)([a-z0-9]+)[.-]/.exec(s)?.[1] ?? ""

vi.mock("./upload", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>()
  const { wavFixtureBytes } = await import("./__fixtures__/wav-recording")
  return {
    ...real,
    forgetTakeFailures: vi.fn(() => net.remembered.clear()),
    fetchCellAudio: vi.fn(async (args: { audioId: string; signal?: AbortSignal; onBytes?: () => void; orLastFailure?: boolean }) => {
      const line = lineOf(args.audioId + ".")
      net.asks.push({ line, orLastFailure: Boolean(args.orLastFailure) })
      if (args.orLastFailure && net.remembered.has(line)) throw new Error("audio fetch failed (503): try again")
      const entry = { line, landedAt: null as number | null }
      net.log.push(entry)
      net.out++
      net.maxOut = Math.max(net.maxOut, net.out)
      if (net.missing.has(line)) {
        net.out--
        const err = new Error("audio not found (404): not found") as Error & { status: number }
        err.status = 404
        throw err
      }
      if (net.failOnce.delete(line) || net.failAlways.has(line)) {
        net.out--
        net.remembered.add(line)
        throw new Error("audio fetch failed (503): try again")
      }
      net.remembered.delete(line)
      const now = performance.now()
      const held = net.never.has(line)
      const done = held ? Infinity : Math.max(net.freeAt, now) + net.perTakeMs
      if (!held) net.freeAt = done
      // Its bytes trickle in while it holds the link (not while it waits its
      // turn, nor while a dead connection sends nothing).
      const start = Math.max(net.freeAt - net.perTakeMs, now)
      const trickle = held ? null : setInterval(() => { if (performance.now() >= start) args.onBytes?.() }, 250)
      try {
        await new Promise<void>((resolve, reject) => {
          const t = held ? null : setTimeout(resolve, done - now)
          if (held) net.waiting.set(line, resolve)
          args.signal?.addEventListener("abort", () => {
            if (t != null) clearTimeout(t)
            net.aborted.push(line)
            reject(new DOMException("aborted", "AbortError"))
          })
        })
      } finally {
        if (trickle != null) clearInterval(trickle)
        net.out--
      }
      entry.landedAt = performance.now()
      return new TextEncoder().encode(args.audioId)
    }),
    fetchCellAudioRange: vi.fn(async (args: { audioId: string; start: number; end: number; signal?: AbortSignal; onBytes?: () => void }) => {
      const sec = net.wavs.get(lineOf(args.audioId + ".")) ?? 0
      const out = wavFixtureBytes(args.audioId, sec, args.start, args.end) ?? new Uint8Array(0)
      net.ranges++
      if (net.rangeMs > 0) {
        const trickle = setInterval(() => args.onBytes?.(), 250)
        try {
          await new Promise<void>((resolve, reject) => {
            const t = setTimeout(resolve, net.rangeMs)
            args.signal?.addEventListener("abort", () => { clearTimeout(t); reject(new DOMException("aborted", "AbortError")) })
          })
        } finally { clearInterval(trickle) }
      }
      return out
    }),
    getCellAudioStreamUrl: vi.fn(async (args: { audioId: string; ext: string }) => `http://stream.test/${args.audioId}.${args.ext}`),
    probeCellAudioPresent: vi.fn(async (args: { audioId: string }) => (net.missing.has(lineOf(args.audioId + ".")) ? "missing" : "present")),
  }
})
/** The device's copies: kept only when `keeps` (most tests: a device that keeps nothing). */
const device = vi.hoisted(() => ({ keeps: false, files: new Map<string, Uint8Array>() }))
vi.mock("./bytes-cache", () => ({
  audioCacheGet: vi.fn(async (id: string, ext: string) => device.files.get(`${id}.${ext}`) ?? null),
  audioCacheGetRange: vi.fn(async () => null),
  audioCachePut: vi.fn(async (id: string, ext: string, bytes: Uint8Array) => { if (device.keeps) device.files.set(`${id}.${ext}`, bytes) }),
  audioCacheHas: vi.fn(async (id: string, ext: string) => device.files.has(`${id}.${ext}`)),
}))
// What a hold tells the person.
const said = vi.hoisted(() => ({ skipped: [] as string[], tap: 0 }))
vi.mock("./hold-notice", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sayLineSkipped: vi.fn((line: string) => { said.skipped.push(line) }),
  sayTapToHear: vi.fn(() => { said.tap++ }),
}))

/** Let a held download through: it lands now. */
function release(line: string): void {
  net.never.delete(line)
  net.waiting.get(line)?.()
  net.waiting.delete(line)
}

// ── The audio graph, on a clock the tests move ──────────────────────────────

/** Each take's length, by line. */
const lengths = new Map<string, number>()
/** Takes whose decode takes this long, by line (a long file on a slow device). */
const slowDecode = new Map<string, number>()
/** Every decode asked for, by line, with the film's second then (NaN: no film). */
const decodes: { line: string; filmSec: number }[] = []
const film = { sec: NaN }

class StubParam { value = 1; setValueAtTime(v: number) { this.value = v } linearRampToValueAtTime() {} cancelScheduledValues() {} }
class StubGain { gain = new StubParam(); connect() {} disconnect() {} }
class StubSource {
  static all: StubSource[] = []
  buffer: { duration: number; line: string } | null = null
  onended: (() => void) | null = null
  started: { when: number; offset: number; duration: number } | null = null
  /** When it stops sounding: told to stop now, or at a moment to come. */
  stopsAt: number | null = null
  endedFired = false
  constructor() { StubSource.all.push(this) }
  start(when: number, offset: number, duration: number) { this.started = { when, offset, duration } }
  stop(when?: number) { if (this.stopsAt == null) this.stopsAt = Math.max(when ?? 0, ctx.currentTime) }
  connect() {} disconnect() {}
  pump(now: number): void {
    if (!this.started || this.endedFired) return
    const end = Math.max(this.started.when, 0) + this.started.duration
    if (this.stopsAt != null && this.stopsAt < end) return
    if (now >= end) { this.endedFired = true; this.onended?.() }
  }
  /** Where it ends on the audio clock: its own end, or where it was stopped. */
  get endsAt(): number { return Math.min(this.started!.when + this.started!.duration, this.stopsAt ?? Infinity) }
}
class StubCtx {
  state: AudioContextState = "running"
  currentTime = 100
  sampleRate = 48000
  destination = {}
  resumes = 0
  /** A context asleep that will not wake (iOS refusing outside a tap). */
  wakes = true
  resume(): Promise<void> {
    this.resumes++
    if (this.wakes) this.state = "running"
    return Promise.resolve()
  }
  createGain() { return new StubGain() }
  createBufferSource() { return new StubSource() }
  decodeAudioData(b: ArrayBuffer): Promise<AudioBuffer> {
    // A window of a long WAV: its frames name the recording.
    const wav = decodeWavFixture(b)
    if (wav) return Promise.resolve(Object.assign(wav, { line: lineOf(wav.id + ".") }) as unknown as AudioBuffer)
    const line = lineOf(new TextDecoder().decode(b))
    decodes.push({ line, filmSec: film.sec })
    const duration = lengths.get(line) ?? 2
    const buffer = { duration, length: duration * 48000, numberOfChannels: 1, sampleRate: 48000, line } as unknown as AudioBuffer
    const ms = slowDecode.get(line)
    return ms ? new Promise((resolve) => setTimeout(() => resolve(buffer), ms)) : Promise.resolve(buffer)
  }
}
let ctx: StubCtx

/** A player: `play` and `pause` events a task after the call, as browsers fire them. */
class FakeAudio {
  static instances: FakeAudio[] = []
  static starts: { line: string; pos: number; heardAt: number }[] = []
  /** Every stretch a player played: from `pos`, told at `calledAt`, heard from `heardAt`, until `endAt`. */
  static runs: { el: FakeAudio; line: string; pos: number; calledAt: number; heardAt: number; endAt: number | null }[] = []
  private pos = 0
  private movingAt: number | null = null
  get currentTime(): number {
    return this.movingAt == null ? this.pos : Math.min(this.duration, this.pos + Math.max(0, ctx.currentTime - this.movingAt))
  }
  set currentTime(v: number) {
    this.pos = v
    FakeAudio.seeks++
    // (Stage 2 fix review, finding 9): a seek that lands a moment later.
    if (FakeAudio.seekLagSec > 0) {
      this.seeking = true
      this.seekLandsAt = ctx.currentTime + FakeAudio.seekLagSec
    }
    if (this.movingAt == null) return
    this.movingAt = Math.max(this.movingAt, ctx.currentTime)
    // Sought while it plays: a stretch of its own from here.
    for (const r of FakeAudio.runs) if (r.el === this && r.endAt == null) r.endAt = ctx.currentTime
    FakeAudio.runs.push({ el: this, line: this.line, pos: v, calledAt: ctx.currentTime, heardAt: this.movingAt, endAt: null })
  }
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
  seeking = false
  private seekLandsAt = 0
  private onSeeked: (() => void)[] = []
  /** How long a seek takes to land (0: at once); played meanwhile, it says `waiting`. */
  static seekLagSec = 0
  /** (Stage 3 fix review, finding 8): a browser that says `canplay` while a
   *  seek is still landing (the data there was buffered). */
  static canplayMidSeek = false
  static seeks = 0
  private lastTick = 0
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  ontimeupdate: (() => void) | null = null
  onloadedmetadata: (() => void) | null = null
  oncanplay: (() => void) | null = null
  onplay: (() => void) | null = null
  onplaying: (() => void) | null = null
  onpause: (() => void) | null = null
  onwaiting: (() => void) | null = null
  constructor(src: string) {
    this.src = src
    if (FakeAudio.stuck.has(lineOf(src))) this.readyState = 0
    FakeAudio.instances.push(this)
    queueMicrotask(() => this.onloadedmetadata?.())
  }
  get line(): string { return lineOf(this.src) }
  async play(): Promise<void> {
    if (!this.paused || this.src === "") return
    if (this.seeking) setTimeout(() => this.onwaiting?.(), 0)
    this.paused = false
    // Played while a seek lands, it moves only once the seek has landed.
    this.movingAt = Math.max(ctx.currentTime, this.seeking ? this.seekLandsAt : 0) + 0.09
    FakeAudio.starts.push({ line: this.line, pos: this.pos, heardAt: this.movingAt })
    FakeAudio.runs.push({ el: this, line: this.line, pos: this.pos, calledAt: ctx.currentTime, heardAt: this.movingAt, endAt: null })
    setTimeout(() => { if (!this.paused) this.onplay?.() }, 0)
  }
  pause(): void {
    if (this.paused) return
    for (const r of FakeAudio.runs) if (r.el === this && r.endAt == null) r.endAt = ctx.currentTime
    this.pos = this.currentTime
    this.movingAt = null
    this.paused = true
    setTimeout(() => this.onpause?.(), 0)
  }
  pump(): void {
    if (this.seeking && ctx.currentTime >= this.seekLandsAt) {
      this.seeking = false
      for (const fn of this.onSeeked.splice(0)) fn()
    }
    if (this.paused || this.src === "") return
    if (this.currentTime >= this.duration) { this.pos = this.duration; this.movingAt = null; this.paused = true; this.ended = true; this.onended?.(); return }
    if (ctx.currentTime - this.lastTick >= 0.25) { this.lastTick = ctx.currentTime; this.ontimeupdate?.() }
  }
  addEventListener(type: string, fn: () => void): void {
    // While a seek lands it can play only once it has: `canplay` then too.
    if ((type === "seeked" || (type === "canplay" && !FakeAudio.canplayMidSeek)) && this.seeking) this.onSeeked.push(fn)
    else if ((type === "canplay" || type === "seeked") && !FakeAudio.stuck.has(this.line)) queueMicrotask(fn)
  }
  /** Recordings whose players never get ready (a stream that never comes), by line. */
  static stuck = new Set<string>()
  removeEventListener(): void {}
}

/** Time on: the audio clock, the players and the timers together, 1 ms a step. */
async function run(sec: number): Promise<void> {
  const steps = Math.round(sec * 1000)
  for (let i = 0; i < steps; i++) {
    if (ctx.state === "running") ctx.currentTime += 0.001
    for (const a of [...FakeAudio.instances]) a.pump()
    for (const s of [...StubSource.all]) s.pump(ctx.currentTime)
    await vi.advanceTimersByTimeAsync(1)
  }
}
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0) }

// ── A book that follows its recordings ──────────────────────────────────────

const TRACK = "trk-1"

/** A line with a take of `sec`, one of the app's clips; `bed`: a take on Track 1 under it. */
function line(id: string, sec = 2, opts: { bedSec?: number; layerAtMs?: number; layerSec?: number } = {}): CellData {
  lengths.set(id, sec)
  const mainId = `audio-${id}-1700000000-main.wav`
  const attachments: Record<string, unknown> = {
    [mainId]: { type: "audio", url: `frontier-audio://${mainId}`, slot: "recording", durationMs: sec * 1000 },
  }
  const layerSec = opts.bedSec ?? opts.layerSec
  let selectedBySlot: Record<string, string> | undefined
  if (layerSec != null) {
    const layerId = `audio-${id}x-1700000000-layer.wav`
    lengths.set(`${id}x`, layerSec)
    attachments[layerId] = { type: "audio", url: `frontier-audio://${layerId}`, slot: TRACK, durationMs: layerSec * 1000, recordingsOffsetMs: opts.layerAtMs ?? 0 }
    selectedBySlot = { [TRACK]: layerId }
  }
  return {
    id, fileId: "f1", original: `${id} words`, translated: "", medium: "text",
    selectedAudioId: mainId, ...(selectedBySlot ? { selectedBySlot } : {}), attachments,
  } as unknown as CellData
}
/** A line whose take is a long WAV (`sec`), not on the device: read a window at a time. */
function wavLine(id: string, sec: number): CellData {
  net.wavs.set(id, sec)
  const mainId = `audio-${id}-1700000000-main.wav`
  return {
    id, fileId: "f1", original: `${id} words`, translated: "", medium: "text", selectedAudioId: mainId,
    attachments: { [mainId]: { type: "audio", url: `frontier-audio://${mainId}`, slot: "recording", durationMs: sec * 1000 } },
  } as unknown as CellData
}
const placeOf = (cells: CellData[], id: string): number => {
  const slot = playedProgramme(cells, { layerSlots: [TRACK], layerTrackSlots: [TRACK] })!.programme.byCellId.get(id)!
  return slot.startSec + (slot.targetLeadSec ?? 0)
}
const ctxFor = (cells: CellData[]): PlayContext => ({ cells, projectId: "p1", session: { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"] })
/** Every buffer source of `line`'s take that sounded, in order. (Stage 3: one
 *  handed to the mixer ahead and let go before its start — a hold re-times
 *  what was handed over for the lines after it — never sounded.) */
const sourcesOf = (id: string) => StubSource.all.filter((s) => s.buffer?.line === id && s.started && (s.stopsAt == null || s.stopsAt > s.started.when))
/** Where take `id` (from memory) is at audio-clock time `t`, on its own clock; null when silent then. */
function takeAt(id: string, t: number): number | null {
  for (const s of sourcesOf(id)) {
    if (t >= s.started!.when - 1e-9 && t < s.endsAt - 1e-9) return s.started!.offset + (t - s.started!.when)
  }
  return null
}
const pool = () => getDubDebugSnapshot().pool
const kind = () => getQueueState().kind
const cell = () => (getQueueState() as { cellId?: string }).cellId

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] })
  net.perTakeMs = 0
  net.freeAt = 0
  net.never.clear()
  net.waiting.clear()
  net.missing.clear()
  net.failOnce.clear()
  net.remembered.clear()
  net.asks = []
  net.failAlways.clear()
  net.aborted = []
  device.keeps = false
  device.files.clear()
  net.wavs.clear()
  net.rangeMs = 0
  net.ranges = 0
  slowDecode.clear()
  decodes.length = 0
  film.sec = NaN
  net.log = []
  net.out = 0
  net.maxOut = 0
  said.skipped = []
  said.tap = 0
  FakeAudio.instances = []
  FakeAudio.starts = []
  FakeAudio.runs = []
  FakeAudio.stuck.clear()
  FakeAudio.seekLagSec = 0
  FakeAudio.canplayMidSeek = false
  FakeAudio.seeks = 0
  StubSource.all = []
  lengths.clear()
  vi.stubGlobal("Audio", FakeAudio)
  vi.stubGlobal("AudioContext", function AC(this: unknown) { ctx = new StubCtx(); return ctx } as unknown as typeof AudioContext)
  getOutputContext()
  setQueueAudibility({ source: true, target: true })
  setQueueTargetSlots(["recording", TRACK])
  setQueueLayerTrackSlots([TRACK])
  setQueueTimingMode("audioFirst")
})
afterEach(() => {
  stopQueue()
  setQueueTimingMode("dubbing")
  setQueueTargetSlots(["recording"])
  setQueueLayerTrackSlots([])
  vi.useRealTimers()
  vi.unstubAllGlobals()
  __resetMemoryClipsForTests()
  __resetMixerForTests()
  resetOutputContextForTests()
})

// ── The hold ────────────────────────────────────────────────────────────────

describe("a moment not ready holds everything, and everything carries on together (AQU-2501, stage 2)", () => {
  it("a slow connection, ten lines, every download slower than its line, music under all of them: each take starts on its sample, the music where it was held, and nothing drifts across the holds", async () => {
    // Ten 2 s lines; a 20 s music bed on Track 1 from line 1. One link, each
    // take's download 3 s — slower than the line it is for.
    net.perTakeMs = 3000
    const ids = Array.from({ length: 10 }, (_, i) => `n${i}`)
    const cells = ids.map((id, i) => line(id, 2, i === 0 ? { bedSec: 20 } : {}))
    startQueue(ctxFor(cells), 0)
    await settle()
    const seen: { t: number; kind: string; at: number }[] = []
    for (let i = 0; i < 60_000 && kind() !== "idle"; i += 50) {
      await run(0.05)
      seen.push({ t: ctx.currentTime, kind: kind(), at: getQueueProgress().currentTime })
    }
    expect(kind()).toBe("idle")
    // Every take was heard once, from its first sample, and never before its
    // download landed: nothing was ever given to a player.
    expect(FakeAudio.instances).toEqual([])
    for (const id of ids) {
      expect(sourcesOf(id).map((s) => s.started!.offset)).toEqual([0])
    }
    // Against the music, which was held with every hold and carried on from
    // the very sample it was held at: each take starts where the timeline
    // lays it, to the sample — nothing drifts, however many holds there were.
    for (const id of ids) {
      const start = sourcesOf(id)[0].started!.when
      expect(takeAt("n0x", start)).toBeCloseTo(placeOf(cells, id), 6)
    }
    // The music's own pieces join where each was held: nothing skipped, and at
    // most the few ms of the fade out (stage 2 review, finding 12) heard again
    // as it fades in.
    const bed = sourcesOf("n0x")
    for (let i = 1; i < bed.length; i++) {
      const soundedTo = bed[i - 1].started!.offset + (bed[i - 1].endsAt - bed[i - 1].started!.when)
      expect(bed[i].started!.offset).toBeLessThanOrEqual(soundedTo + 1e-6)
      expect(bed[i].started!.offset).toBeGreaterThanOrEqual(soundedTo - EDGE_FADE_SEC - 1e-6)
    }
    // It held — the link is slower than the audio — and said so by the one rule.
    const holds = bed.length - 1
    expect(holds).toBeGreaterThanOrEqual(2)
    expect(seen.some((x) => x.kind === "loading")).toBe(true)
    // While it held the playhead stood still.
    for (let i = 1; i < seen.length; i++) {
      if (seen[i].kind === "loading" && seen[i - 1].kind === "loading") expect(seen[i].at).toBeCloseTo(seen[i - 1].at, 6)
    }
    note("slow link, ten 2 s lines, each download 3 s (serial)", { holds, heldSec: +(ctx.currentTime - 100 - 20).toFixed(2), skipped: said.skipped.length })
  })

  it("a hold of a few milliseconds never says \"loading\"; one that lasts says it after the one quarter second, naming the line it waits for", async () => {
    net.perTakeMs = 1000
    const cells = [line("a"), line("b")]
    startQueue(ctxFor(cells), 0)
    await settle()
    // Play waits for line 1's take: "playing" for the quarter second, then "loading".
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "a" })
    await run((HOLD_SAYS_LOADING_MS - 20) / 1000)
    expect(kind()).toBe("playing")
    await run(0.04)
    expect(getQueueState()).toMatchObject({ kind: "loading", cellId: "a" })
    await run(1)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "a" })
  })

  it("a take on another track due mid-line, not in memory by its moment: everything holds on that moment, and the take, the music and the playhead carry on from it together", async () => {
    // Line a: 3 s, music under it all; an effect 1 s in, on Track 2.
    const cells = [line("a", 3, { bedSec: 6 }), line("b", 3)]
    lengths.set("fxa", 0.5)
    const fxId = "audio-fxa-1700000000-main.wav"
    ;(cells[0].attachments as Record<string, unknown>)[fxId] = { type: "audio", url: `frontier-audio://${fxId}`, slot: "trk-2", durationMs: 500, recordingsOffsetMs: 1000 }
    ;(cells[0] as { selectedBySlot: Record<string, string> }).selectedBySlot["trk-2"] = fxId
    setQueueTargetSlots(["recording", TRACK, "trk-2"])
    setQueueLayerTrackSlots([TRACK, "trk-2"])
    net.never.add("fxa")
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(0.3)
    expect(kind()).toBe("playing")
    const t0 = sourcesOf("a")[0].started!.when
    await run(1.2) // past the effect's moment, 1 s in
    // Held on it: the take and the music stopped on that very sample.
    const take = sourcesOf("a")[0]
    expect(take.stopsAt).not.toBeNull()
    expect(take.endsAt - t0).toBeCloseTo(1, 2)
    expect(takeAt("ax", take.endsAt - 1e-4)).toBeCloseTo(1, 2)
    const heldAt = getQueueProgress().currentTime
    await run(1)
    expect(getQueueProgress().currentTime).toBe(heldAt)
    // It comes: everything carries on from where it was held, on one sample.
    release("fxa")
    await settle()
    await run(0.2)
    const again = sourcesOf("a").at(-1)!
    const fxSrc = sourcesOf("fxa")
    expect(fxSrc).toHaveLength(1)
    expect(fxSrc[0].started!.when).toBeCloseTo(again.started!.when - (again.started!.offset - 1), 6)
    expect(takeAt("ax", again.started!.when)).toBeCloseTo(again.started!.offset, 6)
  })

  it("held, Pause stays paused; Play carries on together from the held place, the hold waiting on if it must", async () => {
    net.perTakeMs = 2500
    const cells = [line("a", 2, { bedSec: 6 }), line("b"), line("c")]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(5) // a's download landed at 2.5 s; b's lands at 5 s, c's at 7.5 s
    // Holding at line c's moment, a little later.
    while (cell() !== "c") await run(0.01)
    await run(0.4)
    expect(kind()).toBe("loading")
    const heldAt = getQueueProgress().currentTime
    pauseQueue()
    await settle()
    expect(kind()).toBe("paused")
    await run(5) // c lands meanwhile: nothing starts on its own
    expect(kind()).toBe("paused")
    expect(sourcesOf("c")).toEqual([])
    void resumeQueue()
    await settle()
    await run(0.05)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "c" })
    const c = sourcesOf("c")[0]
    expect(c.started!.offset).toBe(0)
    expect(takeAt("ax", c.started!.when)).toBeCloseTo(heldAt, 6)
  })

  it("held, a seek goes where it is told, and a Next opens the next line, each through a hold of its own", async () => {
    net.never.add("c")
    const cells = [line("a"), line("b"), line("c"), line("d")]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (cell() !== "c") await run(0.01)
    await run(0.5)
    expect(getQueueState()).toMatchObject({ kind: "loading", cellId: "c" })
    // Next: line d, which is ready, plays at once.
    skipForward()
    await settle()
    await run(0.05)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "d" })
    expect(sourcesOf("d")[0].started!.offset).toBe(0)
    // A seek back into line c holds again, for c.
    seekQueueToTime(placeOf(cells, "c") + 0.5)
    await settle()
    await run(0.5)
    expect(getQueueState()).toMatchObject({ kind: "loading", cellId: "c" })
    // …and a seek into line a plays it from there.
    seekQueueToTime(0.5)
    await settle()
    await run(0.05)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "a" })
    expect(sourcesOf("a").at(-1)!.started!.offset).toBeCloseTo(0.5, 2)
  })

  it("a hold during a hold: a line whose take and whose take on another track land at different times waits for both, then starts them together", async () => {
    net.never.add("b")
    net.never.add("bx")
    const cells = [line("a"), line("b", 2, { layerSec: 1 })]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (cell() !== "b") await run(0.01)
    await run(0.5)
    expect(kind()).toBe("loading")
    release("b")
    await settle()
    await run(0.5)
    // b's take is in; its layer is not: still held.
    expect(kind()).toBe("loading")
    expect(sourcesOf("b")).toEqual([])
    release("bx")
    await settle()
    await run(0.05)
    expect(kind()).toBe("playing")
    expect(sourcesOf("b")[0].started!.when).toBeCloseTo(sourcesOf("bx")[0].started!.when, 9)
  })
})

// ── What a dropped download leaves behind (stage 2 review, finding 1) ───────

describe("a download aborted or failed leaves nothing behind: the next need fetches it again (AQU-2501, stage 2 review, finding 1)", () => {
  /** Run until the run ends (or `maxSec` passes). */
  const toEnd = async (maxSec = 60): Promise<void> => {
    const from = ctx.currentTime
    while (kind() !== "idle" && ctx.currentTime - from < maxSec) await run(0.05)
  }
  /** Every take heard from memory, from its start, and nothing given to a player. */
  const allFromMemory = (ids: string[]): void => {
    for (const id of ids) expect(sourcesOf(id).some((s) => s.started!.offset === 0)).toBe(true)
    expect(FakeAudio.instances).toEqual([])
  }

  it("Play, a click on another line a tenth of a second later, then Play from the top: every line plays from memory, nothing waits out the patience, nothing is skipped", async () => {
    net.perTakeMs = 300
    const ids = ["a", "b", "c", "d", "e"]
    const cells = ids.map((id) => line(id))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(0.1)
    seekQueueToTime(placeOf(cells, "d"))
    await settle()
    await toEnd()
    expect(said.skipped).toEqual([])
    StubSource.all = []
    const pressed = ctx.currentTime
    startQueue(ctxFor(cells), 0)
    await settle()
    await toEnd()
    expect(said.skipped).toEqual([])
    allFromMemory(ids)
    // Line 1 came in as soon as its take was there, not after a held patience.
    expect(sourcesOf("a")[0].started!.when - pressed).toBeLessThan(1)
  })

  it("Play, then Stop before the first takes land, then Play again: every line plays from memory", async () => {
    net.perTakeMs = 1500
    const ids = ["a", "b", "c", "d", "e"]
    const cells = ids.map((id) => line(id))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(0.5)
    stopQueue()
    await settle()
    net.freeAt = performance.now() // the link is free again once the aborted downloads are gone
    startQueue(ctxFor(cells), 0)
    await settle()
    await toEnd()
    expect(said.skipped).toEqual([])
    allFromMemory(ids)
  })

  it("Next while the next take is downloading: the line landed on plays from memory once its take lands, not held for the patience and skipped", async () => {
    net.perTakeMs = 1500
    const ids = ["a", "b", "c"]
    const cells = ids.map((id) => line(id))
    startQueue(ctxFor(cells), 0)
    await settle()
    while (sourcesOf("a").length === 0) await run(0.05)
    await run(0.2) // b's download is on the link now
    skipForward()
    await settle()
    const pressed = ctx.currentTime
    await toEnd()
    expect(said.skipped).toEqual([])
    allFromMemory(["b", "c"])
    expect(sourcesOf("b")[0].started!.when - pressed).toBeLessThan(HOLD_PATIENCE_MS / 1000 - 1)
  })

  it("a download that fails once (a network blip) is fetched again by the next need, and its take plays from memory, never on a player", async () => {
    net.perTakeMs = 200
    net.failOnce.add("b")
    const ids = ["a", "b", "c"]
    const cells = ids.map((id) => line(id))
    startQueue(ctxFor(cells), 0)
    await settle()
    await toEnd()
    expect(said.skipped).toEqual([])
    allFromMemory(ids)
  })
})

// ── A download that fails is not asked for again on every beat (stage 2 fix review, finding 1) ──

describe("a download that fails at once is asked for again only when its own line opens, or after a jump or Stop: never on every beat (AQU-2501, stage 2 fix review, finding 1)", () => {
  const asked = (id: string): number => net.log.filter((l) => l.line === id).length

  it("one take whose every download fails at once, held for it: a couple of requests in its whole patience, then the run goes on without it", async () => {
    net.failAlways.add("b")
    const cells = [line("a"), line("b"), line("c")]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (kind() !== "idle" && ctx.currentTime - 100 < 30) await run(0.05)
    expect(said.skipped).toEqual(["line 2"])
    // Once fetched ahead, once when its line opened: never on every 60 ms beat.
    expect(asked("b")).toBeLessThanOrEqual(2)
    expect(sourcesOf("c").map((s) => s.started!.offset)).toEqual([0])
  })

  it("every take after line 1 failing at once (a server outage) during a 20 s line 1: each is asked for once, not hundreds of times a second", async () => {
    const ids = Array.from({ length: 10 }, (_, i) => `o${i}`)
    const cells = ids.map((id, i) => line(id, i === 0 ? 20 : 2))
    for (const id of ids.slice(1)) net.failAlways.add(id)
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(10)
    for (const id of ids.slice(1)) expect(asked(id)).toBeLessThanOrEqual(1)
  })

  it("a take whose download fails at once does not start and abort a later take's download over and over: the later one comes in once", async () => {
    net.perTakeMs = 1500
    net.failAlways.add("b")
    const ids = ["a", "b", "c", "d", "e", "f"]
    startQueue(ctxFor(ids.map((id) => line(id))), 0)
    await settle()
    while (kind() !== "idle" && ctx.currentTime - 100 < 60) await run(0.05)
    expect(said.skipped).toEqual(["line 2"])
    for (const id of ["c", "d", "e", "f"]) {
      expect(net.aborted.filter((l) => l === id).length).toBeLessThanOrEqual(1)
      expect(sourcesOf(id).map((s) => s.started!.offset)).toEqual([0])
    }
  })

  // (Stage 3 review, finding 6): it used to ask for nothing — "loading" for
  // the whole patience with nothing out, then the take left out.
  it("Play after a Pause during the hold for it counts as its line opening: asked for again, once — the network back, it plays", async () => {
    net.failAlways.add("b")
    const cells = [line("a"), line("b"), line("c")]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (cell() !== "b") await run(0.01)
    await run(1)
    expect(kind()).toBe("loading")
    pauseQueue()
    await run(3)
    net.failAlways.delete("b") // the Wi-Fi back
    const before = asked("b")
    void resumeQueue()
    await settle()
    await run(0.3)
    expect(asked("b")).toBe(before + 1)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b" })
    expect(sourcesOf("b").map((s) => s.started!.offset)).toEqual([0])
    expect(said.skipped).toEqual([])
  })

  it("…and after a jump it is asked for again (once): a seek back onto its line", async () => {
    net.failAlways.add("b")
    const cells = [line("a"), line("b"), line("c")]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (cell() !== "b") await run(0.01)
    await run(0.5)
    const before = asked("b")
    seekQueueToTime(placeOf(cells, "b") + 0.2)
    await settle()
    await run(1)
    expect(asked("b")).toBe(before + 1)
  })
})

// ── A take given up on is left out for the run (stage 2 fix review, finding 2) ──

describe("a take given up on is left out of the run until a jump: never downloaded again, never keeping a slot (AQU-2501, stage 2 fix review, finding 2)", () => {
  for (const bed of [true, false]) {
    it(`eight 3 s lines${bed ? " under a 24 s music bed" : ""}, the takes of lines 2 and 4 never coming: only lines 2 and 4 are left out, and every other line plays from memory on its moment`, async () => {
      net.perTakeMs = 200
      net.never.add("b")
      net.never.add("d")
      const ids = ["a", "b", "c", "d", "e", "f", "g", "h"]
      const cells = ids.map((id, i) => line(id, 3, bed && i === 0 ? { bedSec: 24 } : {}))
      startQueue(ctxFor(cells), 0)
      await settle()
      while (kind() !== "idle" && ctx.currentTime - 100 < 120) await run(0.05)
      expect(said.skipped).toEqual(["line 2", "line 4"])
      for (const id of ["c", "e", "f", "g", "h"]) expect(sourcesOf(id).map((s) => s.started!.offset)).toEqual([0])
      // A take given up on was asked for once — never again for the rest of the run.
      expect(net.log.filter((l) => l.line === "b")).toHaveLength(1)
      expect(net.log.filter((l) => l.line === "d")).toHaveLength(1)
      if (bed) {
        for (const id of ["c", "e", "f", "g", "h"]) {
          const start = sourcesOf(id)[0].started!.when
          expect(takeAt("ax", start)).toBeCloseTo(placeOf(cells, id), 3)
        }
      }
    })
  }
})

// ── The patience counts each thing's own progress (review, findings 2, 3) ───

describe("the patience is six seconds in which THAT thing made no progress (AQU-2501, stage 2 review, findings 2 and 3)", () => {
  /** How long the run is held at line `id`: from when it reaches it until it leaves it. */
  const heldAt = async (id: string, maxSec = 90): Promise<number> => {
    while (cell() !== id && kind() !== "idle") await run(0.01)
    const from = ctx.currentTime
    while (cell() === id && kind() !== "idle" && ctx.currentTime - from < maxSec) await run(0.05)
    return ctx.currentTime - from
  }

  it("a take that never comes while the next minute downloads: held about the patience, then moved past — the other downloads' bytes do not keep it waiting", async () => {
    net.perTakeMs = 2000
    net.never.add("p2")
    const ids = Array.from({ length: 14 }, (_, i) => `p${i}`)
    startQueue(ctxFor(ids.map((id) => line(id))), 0)
    await settle()
    const held = await heldAt("p2")
    expect(held).toBeGreaterThanOrEqual(HOLD_PATIENCE_MS / 1000 - 0.1)
    expect(held).toBeLessThan(HOLD_PATIENCE_MS / 1000 + 0.5)
    expect(said.skipped).toEqual(["line 3"])
  })

  it("two downloads that stall without failing (a hotspot hand-over): their lines are moved past after the patience, their slots are freed, and every line after them plays from memory", async () => {
    net.perTakeMs = 500
    net.never.add("a")
    net.never.add("b")
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"]
    startQueue(ctxFor(ids.map((id) => line(id))), 0)
    await settle()
    const from = ctx.currentTime
    while (kind() !== "idle" && ctx.currentTime - from < 120) await run(0.05)
    expect(said.skipped).toEqual(["line 1", "line 2"])
    for (const id of ids.slice(2)) expect(sourcesOf(id).map((s) => s.started!.offset)).toEqual([0])
    expect(FakeAudio.instances).toEqual([])
    // Two lines' patience, then twelve seconds of audio: never a third patience.
    expect(ctx.currentTime - from).toBeLessThan(2 * HOLD_PATIENCE_MS / 1000 + 12 + 2)
  })

  // (Browser pass, Nov 12, failure 6): a 66 s take on line 2 on a 1 Mbit/s
  // link was left out while its first window was still arriving.
  it("…and on line 2, after a short take on line 1: held while its header and first window arrive, never skipped", async () => {
    net.rangeMs = 7000
    const cells = [line("a", 2), wavLine("w", 66), line("c", 2)]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (sourcesOf("w").length === 0 && ctx.currentTime < 100 + 40) await run(0.05)
    expect(said.skipped).toEqual([])
    expect(sourcesOf("w")[0].started!.offset).toBe(0)
  })

  it("a long take not on the device whose range reads each take longer than the patience, its bytes arriving all the while: held until it comes, never skipped", async () => {
    net.rangeMs = 7000
    const cells = [wavLine("w", 120)]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (sourcesOf("w").length === 0 && ctx.currentTime < 100 + 40) await run(0.05)
    expect(said.skipped).toEqual([])
    expect(sourcesOf("w")[0].started!.offset).toBe(0)
    expect(FakeAudio.instances).toEqual([])
    // Its header, then its first window: two reads of seven seconds each.
    expect(ctx.currentTime - 100).toBeGreaterThan(13)
  })

  it("a decode reports nothing: its patience is counted from its bytes being complete, whatever else downloads", async () => {
    // Line a's bytes take 4 s to come, then its decode never ends in time; b and
    // c download after it, their bytes arriving until 12 s.
    net.perTakeMs = 4000
    slowDecode.set("a", 60_000)
    startQueue(ctxFor([line("a"), line("b"), line("c")]), 0)
    await settle()
    while (said.skipped.length === 0 && ctx.currentTime - 100 < 40) await run(0.05)
    expect(said.skipped).toEqual(["line 1"])
    // Moved past six seconds after its bytes were complete (4 s), not when the
    // last of the other downloads' bytes came (12 s), nor six seconds after Play.
    expect(ctx.currentTime - 100).toBeGreaterThan(4 + HOLD_PATIENCE_MS / 1000 - 0.2)
    expect(ctx.currentTime - 100).toBeLessThan(4 + HOLD_PATIENCE_MS / 1000 + 0.5)
  })
})

// ── Looking ahead ───────────────────────────────────────────────────────────

describe("takes are fetched a minute ahead, in the order they are needed, two at a time (AQU-2501, stage 2)", () => {
  const heldAhead = async (): Promise<number> =>
    ((await import("./play-queue")) as unknown as { __heldAheadBytesForTests: () => number }).__heldAheadBytesForTests()

  it("takes fetched ahead are let go once the device has them, and each is downloaded once (stage 2 review, finding 10)", async () => {
    device.keeps = true
    const ids = Array.from({ length: 20 }, (_, i) => `k${i}`)
    startQueue(ctxFor(ids.map((id) => line(id))), 0)
    await settle()
    await run(1)
    expect(net.log.length).toBeGreaterThan(10) // the minute ahead is in
    expect(await heldAhead()).toBe(0)
    while (kind() !== "idle" && ctx.currentTime - 100 < 60) await run(0.05)
    for (const id of ids) expect(net.log.filter((l) => l.line === id)).toHaveLength(1)
    expect(said.skipped).toEqual([])
  })

  it("…and where the device keeps no copy, what is held is counted against the budget, never past what it has left", async () => {
    const { memoryBytesFree } = await import("./memory-clips")
    const ids = Array.from({ length: 20 }, (_, i) => `k${i}`)
    startQueue(ctxFor(ids.map((id) => line(id))), 0)
    await settle()
    await run(1)
    const held = await heldAhead()
    expect(held).toBeGreaterThan(0)
    expect(held).toBeLessThanOrEqual(memoryBytesFree())
  })

  // (Re-check review, finding 3): the one link between the downloads' memory
  // of a failure and playback. A take whose download failed while fetched
  // ahead is asked for afresh as its line opens — not answered by that
  // failure — and plays; fetching ahead takes the failure as its answer.
  it("a take whose download failed while fetched ahead: its line opening asks afresh, and it plays", async () => {
    net.perTakeMs = 100
    net.failOnce.add("b")
    startQueue(ctxFor(["a", "b", "c"].map((id) => line(id))), 0)
    await settle()
    while (kind() !== "idle" && ctx.currentTime - 100 < 20) await run(0.05)
    const asksB = net.asks.filter((x) => x.line === "b")
    expect(asksB[0].orLastFailure).toBe(true) // fetched ahead
    expect(asksB.some((x) => !x.orLastFailure)).toBe(true) // its line, afresh
    expect(sourcesOf("b").map((s) => s.started!.offset)).toEqual([0])
    expect(said.skipped).toEqual([])
  })

  // (Third browser run, item 1): the line on hold when the network came back
  // was not asked for again — it waited out its 6 s and was left out. The
  // network back forgets the failed reads, as a Stop or a jump does, and the
  // line on hold is asked for again at once, once, its patience from then.
  it("the network back while line 1 holds after its download failed: line 1 is asked for again at once, once, and plays", async () => {
    net.failOnce.add("a")
    startQueue(ctxFor(["a", "b"].map((id) => line(id))), 0)
    await settle()
    await run(3)
    expect(kind()).toBe("loading")
    const asked = net.log.filter((l) => l.line === "a").length
    globalThis.dispatchEvent(new Event("online"))
    await settle()
    expect(net.log.filter((l) => l.line === "a").length).toBe(asked + 1)
    await run(5)
    expect(sourcesOf("a").map((s) => s.started!.offset)).toEqual([0])
    expect(said.skipped).toEqual([])
    expect(net.log.filter((l) => l.line === "a").length).toBe(asked + 1)
  })

  it("…and if what it asks for then does not come either, its line is left out the patience after the network came back", async () => {
    net.failOnce.add("a")
    startQueue(ctxFor(["a", "b"].map((id) => line(id))), 0)
    await settle()
    await run(3)
    net.never.add("a")
    globalThis.dispatchEvent(new Event("online"))
    await settle()
    await run(HOLD_PATIENCE_MS / 1000 - 2) // past the first patience, not the new one
    expect(said.skipped).toEqual([])
    await run(2.5)
    expect(said.skipped).toEqual(["line 1"])
  })

  // (Review of da4da3102): a connection that flaps — an `online` every 2 s,
  // the server still failing — held the line on "loading" for ever: each event
  // counted the patience again. It is counted from the first one only.
  it("the network coming back every 2 s with the server still failing: line 1 is asked again each time, and left out the patience after the first", async () => {
    net.failAlways.add("a")
    startQueue(ctxFor(["a", "b"].map((id) => line(id))), 0)
    await settle()
    await run(1)
    const asked = net.log.filter((l) => l.line === "a").length
    // Events at 1, 3 and 5 s; the patience from the first runs out at 7 s.
    for (const wait of [2, 2, 1.8]) {
      globalThis.dispatchEvent(new Event("online"))
      await settle()
      await run(wait)
      expect(said.skipped).toEqual([])
    }
    await run(0.4)
    expect(said.skipped).toEqual(["line 1"])
    expect(net.log.filter((l) => l.line === "a").length).toBe(asked + 3) // one ask per event
  })

  // (Review of da4da3102, note): the failed reads forgotten when the network
  // comes back are those of the later lines too: fetched ahead again in time.
  it("a later line's download fails while fetched ahead, then the network comes back: it is fetched ahead again, before its line, which does not hold", async () => {
    net.perTakeMs = 300
    net.failOnce.add("c")
    startQueue(ctxFor(["a", "b", "c", "d"].map((id) => line(id))), 0)
    await settle()
    await run(1)
    expect(net.remembered.has("c")).toBe(true)
    globalThis.dispatchEvent(new Event("online"))
    await settle()
    const kinds = new Set<string>()
    let t = 0
    while (kind() !== "idle" && t++ < 200) { await run(0.05); kinds.add(kind()) }
    expect(kinds.has("loading")).toBe(false)
    const c = sourcesOf("c")
    expect(c.map((s) => s.started!.offset)).toEqual([0])
    expect(c[0].started!.when - sourcesOf("b")[0].endsAt).toBeLessThan(0.02)
  })

  // (Re-check review, finding 2): one rule for both memories of a failure —
  // asked again when its line opens, or after a jump or Stop.
  it("a take whose download failed ahead, then Stop and Play: it is fetched ahead again, and its line does not hold", async () => {
    net.perTakeMs = 300
    net.failOnce.add("c")
    const cells = ["a", "b", "c", "d"].map((id) => line(id))
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(0.5)
    expect(net.remembered.has("c")).toBe(true)
    stopQueue()
    await settle()
    startQueue(ctxFor(cells), 0)
    await settle()
    const kinds = new Set<string>()
    let t = 0
    while (kind() !== "idle" && t++ < 400) { await run(0.05); kinds.add(kind()) }
    // Once Play's own first take is in, nothing holds: line 3 was in memory by its moment.
    const c = sourcesOf("c")
    expect(c.map((s) => s.started!.offset)).toEqual([0])
    expect(c[0].started!.when - sourcesOf("b")[0].endsAt).toBeLessThan(0.02)
    expect(said.skipped).toEqual([])
  })

  it("the two download slots are always the soonest-due takes' (stage 2 fix review, finding 6): a take asked for again as its line opens takes a slot from a later one that hangs, and plays", async () => {
    net.perTakeMs = 300
    net.failOnce.add("b") // its download fetched ahead fails; asked again when its line opens
    net.never.add("c")
    net.never.add("d") // both later downloads hang, holding both slots
    const ids = ["a", "b", "c", "d", "e"]
    startQueue(ctxFor(ids.map((id) => line(id))), 0)
    await settle()
    while (kind() !== "idle" && ctx.currentTime - 100 < 60) await run(0.05)
    // Line 2 was not starved behind the two that hang: it played from memory.
    expect(sourcesOf("b").map((s) => s.started!.offset)).toEqual([0])
    expect(said.skipped).not.toContain("line 2")
    expect(net.aborted).toContain("d")
  })

  it("forty 2 s lines not on the device: at Play the first minute's takes are asked for, soonest first, never more than two out at once, and the run never holds after its first take", async () => {
    // (The link here is quick: what is checked is what is asked for, when, in
    // what order, and how many at once.)
    const ids = Array.from({ length: 40 }, (_, i) => `f${i}`)
    const cells = ids.map((id) => line(id))
    net.perTakeMs = 0
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(0.1)
    // The first minute's takes: thirty lines, in programme order.
    const asked = net.log.map((l) => l.line)
    expect(asked.slice(0, 30)).toEqual(ids.slice(0, 30))
    expect(net.maxOut).toBeLessThanOrEqual(2)
    await run(20)
    // Twenty seconds on, the minute has moved with the run.
    expect(net.log.map((l) => l.line)).toContain("f39")
    expect(net.maxOut).toBeLessThanOrEqual(2)
    expect(said.skipped).toEqual([])
  })
})

// ── Patience ────────────────────────────────────────────────────────────────

describe("after the one patience Play moves on past what did not come, and says which line, once (AQU-2501, stage 2)", () => {
  it("a take that never arrives: held for the patience, then the run goes on without it, the person told \"line 3\" once", async () => {
    net.never.add("c")
    const cells = [line("a"), line("b"), line("c"), line("d")]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (cell() !== "c") await run(0.01)
    const heldFrom = ctx.currentTime
    while (cell() === "c" && ctx.currentTime - heldFrom < 30) await run(0.05)
    // Waited the patience, no less.
    expect((ctx.currentTime - heldFrom) * 1000).toBeGreaterThanOrEqual(HOLD_PATIENCE_MS - 100)
    expect(said.skipped).toEqual(["line 3"])
    // On to line d, from its start.
    expect(cell()).toBe("d")
    await run(2.2)
    expect(sourcesOf("d").map((s) => s.started!.offset)).toEqual([0])
    expect(said.skipped).toEqual(["line 3"])
  })

  it("a take that never comes under music on another track (stage 2 review, findings 5 and 13): the line is LEFT without it and plays on with the music, in step — every later line where the music has it", async () => {
    net.never.add("b")
    const ids = ["a", "b", "c", "d", "e"]
    const cells = ids.map((id, i) => line(id, 3, i === 0 ? { bedSec: 20 } : {}))
    startQueue(ctxFor(cells), 0)
    await settle()
    const from = ctx.currentTime
    while (kind() !== "idle" && ctx.currentTime - from < 60) await run(0.05)
    expect(said.skipped).toEqual(["line 2"])
    expect(sourcesOf("b")).toEqual([])
    // Each line after it starts where the music, carried on across line 2's
    // time, has it — not one line's length ahead of it.
    for (const id of ["c", "d", "e"]) {
      const start = sourcesOf(id).find((x) => x.started!.offset === 0)!.started!.when
      expect(takeAt("ax", start)).toBeCloseTo(placeOf(cells, id), 3)
    }
  })

  // (Stage 3 fix review, finding 2): mute changes only what is heard — the
  // muted bed carries the line exactly as an unmuted one does.
  it("…under a MUTED music bed: mute changes only what is heard, so the bed carries the line on, in step, as an unmuted one does", async () => {
    net.never.add("b")
    const cells = [line("a", 3, { bedSec: 12 }), line("b", 3), line("c", 3)]
    setQueueAudibility({ source: true, target: true, bySlot: { [TRACK]: false } })
    startQueue(ctxFor(cells), 0)
    await settle()
    while (cell() !== "b") await run(0.01)
    const heldFrom = ctx.currentTime
    while (cell() === "b" && ctx.currentTime - heldFrom < 30) await run(0.05)
    expect(said.skipped).toEqual(["line 2"])
    // Line 2's own time, kept after the patience, then line 3.
    const c = sourcesOf("c").find((s) => s.started!.offset === 0)!.started!.when
    expect(c - heldFrom).toBeGreaterThan(HOLD_PATIENCE_MS / 1000 + 2.5)
    expect(sourcesOf("ax").length).toBeGreaterThan(0)
  })

  // (Stage 3 fix review, finding 2): mute changes only what is heard — a take
  // on a muted track is waited for, and plays in step, silently, exactly as an
  // unmuted one; unmuted, it is heard at once.
  it("…and a take on a MUTED track that is not in memory by its moment holds the line as an unmuted one does; once it lands it plays in step, silently, and unmuted it is heard at once — never started again", async () => {
    net.never.add("ax")
    const cells = [line("a", 3, { layerSec: 2 }), line("b", 3)]
    setQueueAudibility({ source: true, target: true, bySlot: { [TRACK]: false } })
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(0.5)
    expect(kind()).not.toBe("idle")
    expect(sourcesOf("a")).toEqual([]) // held for it, as for any take
    release("ax")
    await settle()
    await run(0.3)
    const ax = sourcesOf("ax")
    expect(ax).toHaveLength(1)
    expect(sourcesOf("a")[0].started!.when).toBeCloseTo(ax[0].started!.when, 6)
    expect(pool().find((e) => e.cellId === "a" && e.slot === TRACK)?.muted).toBe(true)
    setQueueAudibility({ source: true, target: true })
    await settle()
    expect(pool().find((e) => e.cellId === "a" && e.slot === TRACK)?.muted).toBe(false)
    await run(0.3)
    expect(sourcesOf("ax")).toEqual(ax) // the same sound, never stopped or started again
    expect(ax[0].stopsAt).toBeNull()
    expect(said.skipped).toEqual([])
  })

  // (Browser pass, Nov 12): "loading" came 320–450 ms after the sound stopped.
  for (const lateMs of [0, 100]) {
    it(`"loading" shows HOLD_SAYS_LOADING_MS after the sound stops at a hold, not later${lateMs ? `, the line change noticed ${lateMs} ms late` : ""}`, async () => {
      net.never.add("b")
      const cells = [line("a", 3), line("b", 3), line("c", 3)]
      startQueue(ctxFor(cells), 0)
      await settle()
      while (!(ctx.currentTime >= sourcesOf("a")[0].started!.when + 3 - 0.002)) await run(0.001)
      const heldAt = sourcesOf("a")[0].started!.when + 3 // when line 1's take stopped, on its sample
      if (lateMs) {
        ctx.currentTime += lateMs / 1000 // the page busy: no timer fires
        for (const x of [...StubSource.all]) x.pump(ctx.currentTime)
      }
      while (kind() !== "loading" && ctx.currentTime - heldAt < 2) await run(0.001)
      expect(kind()).toBe("loading")
      expect((ctx.currentTime - heldAt) * 1000).toBeGreaterThanOrEqual(HOLD_SAYS_LOADING_MS - 1)
      expect((ctx.currentTime - heldAt) * 1000).toBeLessThanOrEqual(HOLD_SAYS_LOADING_MS + 5)
    })
  }

  it("…and with nothing else to sound in that line, Play goes straight on to the next", async () => {
    net.never.add("b")
    const cells = [line("a"), line("b"), line("c")]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (cell() !== "b") await run(0.01)
    const heldFrom = ctx.currentTime
    while (cell() === "b") await run(0.05)
    expect(cell()).toBe("c")
    // Straight on after the patience: line 2's own time was not crossed in silence.
    const c = sourcesOf("c")[0].started!.when
    expect(c - heldFrom).toBeLessThan(HOLD_PATIENCE_MS / 1000 + 0.5)
    expect(said.skipped).toEqual(["line 2"])
  })

  it("said once per line (stage 2 fix review, finding 6): a line whose own take and whose take on another track both never come is named once", async () => {
    net.never.add("b")
    net.never.add("bx")
    const cells = [line("a"), line("b", 2, { layerSec: 1 }), line("c")]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (kind() !== "idle" && ctx.currentTime - 100 < 30) await run(0.05)
    expect(said.skipped).toEqual(["line 2"])
  })

  it("the line is named as the person sees it: the number the table gives it", async () => {
    net.never.add("b")
    const { setHoldLineNumbers } = (await import("./hold-notice")) as unknown as { setHoldLineNumbers: (f: ((cellId: string) => string | null) | null) => void }
    setHoldLineNumbers((cellId) => (cellId === "b" ? "17" : null))
    try {
      startQueue(ctxFor([line("a"), line("b"), line("c")]), 0)
      await settle()
      while (said.skipped.length === 0 && ctx.currentTime - 100 < 30) await run(0.05)
      expect(said.skipped).toEqual(["line 17"])
    } finally {
      setHoldLineNumbers(null)
    }
  })

  it("a take known never to come (its clip gone from the store) is moved past at once, not after the patience", async () => {
    net.missing.add("c")
    const cells = [line("a"), line("b"), line("c"), line("d")]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (cell() !== "c" && kind() !== "idle") await run(0.01)
    // Memory cannot hold it (its download failed): it is offered to a player,
    // whose stream fails too — and the line is left at once.
    const stream = () => FakeAudio.instances.find((a) => a.line === "c")
    while (!stream() && kind() !== "idle") await run(0.01)
    stream()!.onerror?.()
    await settle()
    await run(0.05)
    expect(cell()).toBe("d")
    expect(said.skipped).toEqual(["line 3"])
  })
})

// ── The audio clock ─────────────────────────────────────────────────────────

describe("the audio clock asleep is a moment not ready (AQU-2501, stage 2)", () => {
  it("Play holds until it runs, then plays from memory on its sample; after the patience asleep, the run pauses and says Play carries on, and Play does", async () => {
    ctx.state = "suspended"
    ctx.wakes = false // iOS: not outside a tap
    const cells = [line("a"), line("b")]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(1)
    expect(getQueueState()).toMatchObject({ kind: "loading", cellId: "a" })
    expect(StubSource.all.filter((s) => s.started)).toEqual([])
    expect(FakeAudio.starts).toEqual([])
    await run(HOLD_PATIENCE_MS / 1000)
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "a" })
    expect(said.tap).toBe(1)
    expect(said.skipped).toEqual([])
    // Play — a tap, which lets it wake.
    ctx.wakes = true
    void resumeQueue()
    await settle()
    await run(0.1)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "a" })
    expect(sourcesOf("a").map((s) => s.started!.offset)).toEqual([0])
    await run(2)
    expect(sourcesOf("b")[0].started!.when - sourcesOf("a")[0].started!.when).toBeCloseTo(2, 9)
  })

  it("stopping under the run (a phone call): everything holds on the moment it stopped, and carries on from there when it runs again", async () => {
    const cells = [line("a", 3, { bedSec: 6 }), line("b", 3)]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(1)
    ctx.state = "interrupted"
    ctx.wakes = false
    const stoppedAt = ctx.currentTime
    await run(0.3)
    expect(cell()).toBe("a")
    const take = sourcesOf("a")[0]
    // Held where it stopped; its sound fades out over the next few ms (finding 12).
    expect(take.stopsAt! - stoppedAt).toBeGreaterThanOrEqual(-1e-6)
    expect(take.stopsAt! - stoppedAt).toBeLessThanOrEqual(EDGE_FADE_SEC + 1e-6)
    ctx.wakes = true
    ctx.state = "running"
    await run(0.3)
    expect(kind()).toBe("playing")
    const again = sourcesOf("a").at(-1)!
    expect(again).not.toBe(take)
    expect(again.started!.offset).toBeCloseTo(stoppedAt - take.started!.when, 6)
    expect(takeAt("ax", again.started!.when)).toBeCloseTo(again.started!.offset, 6)
  })
})

// ── The original across holds (stage 2 review, finding 4) ───────────────────

describe("the original under lines that follow on is put back in step with its take at every hold (AQU-2501, stage 2 review, finding 4)", () => {
  const SOURCE = "audio-f1-1690000000-src.mp3"
  /** A line under the imported recording, its window [start, end), its 2 s take. */
  const under = (id: string, start: number, end: number): CellData => {
    lengths.set(id, 2)
    const takeId = `audio-${id}-1700000000-main.wav`
    return {
      id, fileId: "f1", original: `${id} words`, translated: "", medium: "media", startTime: start, endTime: end,
      selectedAudioId: takeId,
      attachments: {
        [takeId]: { type: "audio", url: `frontier-audio://${takeId}`, slot: "recording", durationMs: 2000 },
        [SOURCE]: { type: "audio", url: `frontier-audio://${SOURCE}` },
      },
    } as unknown as CellData
  }
  /** Where the original is, on the recording's clock, at audio-clock time `t`. */
  const originalAt = (t: number): number | null => {
    const r = [...FakeAudio.runs].reverse().find((x) => x.line === "f1" && x.calledAt <= t && (x.endAt == null || t < x.endAt))
    return r ? r.pos + Math.max(0, t - r.heardAt) : null
  }

  it("ten holds over touching originals: at each take's first sample the original is within the accepted tenth of a second of it, and the error does not grow", async () => {
    // Ten 2 s lines, each under the next 2 s of the recording; every take's
    // download slower than its line, so the run holds at every line.
    net.perTakeMs = 2500
    const n = 10
    const cells = Array.from({ length: n }, (_, i) => under(`t${i}`, 2 * i, 2 * i + 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    const from = ctx.currentTime
    while (kind() !== "idle" && ctx.currentTime - from < 90) await run(0.05)
    const errs: number[] = []
    for (let i = 1; i < n; i++) {
      const take = sourcesOf(`t${i}`).find((x) => x.started!.offset === 0)!
      const at = originalAt(take.started!.when)
      expect(at).not.toBeNull()
      errs.push(at! - 2 * i)
    }
    note("ten holds over touching originals: original minus take at each take's start (ms)", errs.map((e) => Math.round(e * 1000)))
    for (const e of errs) expect(Math.abs(e)).toBeLessThanOrEqual(0.1)
    // Not accumulating: the last is no further behind than the first.
    expect(errs.at(-1)!).toBeGreaterThanOrEqual(errs[0] - 0.005)
    expect(said.skipped).toEqual([])
  })

  // (Stage 3 fix review, finding 2): mute changes only what is heard — the
  // muted original carries the line exactly as an unmuted one does.
  it("a line whose take is left out, with only a MUTED original under it: the original carries the line, exactly as an unmuted one does — its time is kept, then the next line", async () => {
    const carried = async (muted: boolean): Promise<number> => {
      setQueueAudibility({ source: !muted, target: true })
      net.never.add("t1")
      said.skipped = []
      StubSource.all = []
      const cells = [under("t0", 0, 2), under("t1", 2, 6), under("t2", 6, 8)]
      startQueue(ctxFor(cells), 0)
      await settle()
      while (cell() !== "t1") await run(0.01)
      const heldFrom = ctx.currentTime
      while (cell() === "t1" && ctx.currentTime - heldFrom < 30) await run(0.05)
      expect(said.skipped).toEqual(["line 2"])
      const t2 = sourcesOf("t2").find((x) => x.started!.offset === 0)!.started!.when
      stopQueue()
      return Math.round((t2 - heldFrom) * 1000)
    }
    const muted = await carried(true)
    expect(muted).toBe(await carried(false))
    expect(muted).toBeGreaterThan(HOLD_PATIENCE_MS + 1500) // the line's time kept after the patience
  })

  // (Stage 3 review, finding 8): the guard that the original is not ready while
  // its seek is still landing had no test that could fail.
  for (const canplayMidSeek of [false, true]) it(`a seek of the original that takes 0.2 s to land${canplayMidSeek ? ", its player saying \`canplay\` before it has (stage 3 fix review, finding 8)" : ""}: the line opened there holds for it, and the original comes in with its take — not the seek's time behind it`, async () => {
    FakeAudio.seekLagSec = 0.2
    FakeAudio.canplayMidSeek = canplayMidSeek
    const cells = [under("t0", 0, 2), under("t1", 2.5, 4.5), under("t2", 5, 7)]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(0.5)
    seekQueueToTime(2.5) // line 2, 0.5 s in: the original is sought
    await settle()
    await run(1)
    const r = [...FakeAudio.runs].reverse().find((x) => x.line === "f1" && Math.abs(x.pos - 3) < 0.01)!
    const take = sourcesOf("t1").at(-1)!
    // Heard within its own start delay of where its take is, not 0.2 s more.
    expect(r.heardAt - take.started!.when).toBeLessThanOrEqual(0.1)
    expect(Math.abs(take.started!.offset - 0.5)).toBeLessThan(0.01)
  })

  it("an original that says `waiting` when it is played before its seek has landed (stage 2 fix review, finding 9): Play waits for the seek, and the run plays through — no seek, wait, seek loop", async () => {
    FakeAudio.seekLagSec = 0.03
    const n = 6
    const cells = Array.from({ length: n }, (_, i) => under(`t${i}`, 2 * i, 2 * i + 2))
    startQueue(ctxFor(cells), 0)
    await settle()
    const from = ctx.currentTime
    while (kind() !== "idle" && ctx.currentTime - from < 30) await run(0.05)
    expect(kind()).toBe("idle")
    for (let i = 0; i < n; i++) expect(sourcesOf(`t${i}`).some((x) => x.started!.offset === 0)).toBe(true)
    expect(FakeAudio.seeks).toBeLessThan(20)
  })
})

// ── Headphones and media keys ───────────────────────────────────────────────

describe("a headphone or media-key Pause and Play are the person's Pause and Play (AQU-2501, stage 2; round 3, finding 2)", () => {
  const SOURCE = "audio-f1-1690000000-src.mp3"
  /** A line under the imported recording, its window [start, end), its 2 s take from memory. */
  const under = (id: string, start: number, end: number): CellData => {
    lengths.set(id, 2)
    const takeId = `audio-${id}-1700000000-main.wav`
    return {
      id, fileId: "f1", original: `${id} words`, translated: "", medium: "media", startTime: start, endTime: end,
      selectedAudioId: takeId,
      attachments: {
        [takeId]: { type: "audio", url: `frontier-audio://${takeId}`, slot: "recording", durationMs: 2000 },
        [SOURCE]: { type: "audio", url: `frontier-audio://${SOURCE}` },
      },
    } as unknown as CellData
  }
  const original = () => FakeAudio.instances.find((a) => a.line === "f1" && a.src !== "")!

  it("AirPods out, then back in: the system pauses the original — the whole run pauses — and plays it again — the whole run carries on, the take from memory with it", async () => {
    const cells = [under("r1", 0, 2), under("r2", 2.5, 4.5)]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(1)
    expect(kind()).toBe("playing")
    original().pause() // the system's, not the queue's
    await run(0.05)
    expect(kind()).toBe("paused")
    const heard = sourcesOf("r1").length
    original().play() // the system's again
    await run(0.1)
    expect(kind()).toBe("playing")
    // The take from memory came back with it, where it was.
    expect(sourcesOf("r1").length).toBeGreaterThan(heard)
    await run(2.5)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "r2" })
    // Heard once, from its start (one handed over ahead and let go unheard is not heard).
    const heardR2 = sourcesOf("r2").filter((x) => x.stopsAt == null || x.stopsAt > x.started!.when)
    expect(heardR2.map((x) => x.started!.offset)).toEqual([0])
  })

  it("the keyboard's or headset's Pause and Play keys reach the queue while it is the transport, and are let go when it stops", async () => {
    const handlers = new Map<string, (() => void) | null>()
    vi.stubGlobal("navigator", { ...navigator, mediaSession: { setActionHandler: (a: string, h: (() => void) | null) => handlers.set(a, h) } })
    startQueue(ctxFor([line("a", 3), line("b")]), 0)
    await settle()
    await run(0.5)
    handlers.get("pause")!()
    await settle()
    expect(kind()).toBe("paused")
    handlers.get("play")!()
    await settle()
    await run(0.05)
    expect(kind()).toBe("playing")
    stopQueue()
    expect(handlers.get("play")).toBeNull()
    expect(handlers.get("pause")).toBeNull()
  })

  // (Stage 2 review, finding 8, reversed — stage 3 fix review, finding 2):
  // mute changes only what is heard. A muted original is waited for, and
  // plays in step with its takes, silently, exactly as an unmuted one.
  it("a muted original is waited for and plays in step, silently, exactly as an unmuted one", async () => {
    const positions = async (muted: boolean) => {
      setQueueAudibility({ source: !muted, target: true })
      FakeAudio.runs = []
      StubSource.all = []
      startQueue(ctxFor([under("r1", 0, 2), under("r2", 2.5, 4.5)]), 0)
      await settle()
      await run(5)
      const out = {
        takes: ["r1", "r2"].map((id) => Math.round((sourcesOf(id)[0].started!.when - sourcesOf("r1")[0].started!.when) * 1000)),
        original: FakeAudio.runs.filter((x) => x.line === "f1").map((x) => [Math.round(x.pos * 1000), Math.round((x.heardAt - sourcesOf("r1")[0].started!.when) * 1000)]),
        muted: FakeAudio.instances.filter((a) => a.line === "f1").map((a) => a.muted),
      }
      stopQueue()
      return out
    }
    const muted = await positions(true)
    const heard = await positions(false)
    expect(muted.takes).toEqual(heard.takes)
    expect(muted.original).toEqual(heard.original)
    expect(muted.muted.every(Boolean)).toBe(true)
    expect(said.skipped).toEqual([])
  })

  it("the media keys after a run ends (stage 2 review, finding 7): let go, and nothing is left that plays the original on alone past the last line", async () => {
    const handlers = new Map<string, (() => void) | null>()
    const session = { playbackState: "none", setActionHandler: (a: string, h: (() => void) | null) => handlers.set(a, h) }
    vi.stubGlobal("navigator", { ...navigator, mediaSession: session })
    startQueue(ctxFor([under("r1", 0, 2), under("r2", 2, 4)]), 0)
    await settle()
    await run(0.5)
    expect(kind()).toBe("playing")
    const pressedPlay = handlers.get("play")!
    while (kind() !== "idle" && ctx.currentTime - 100 < 20) await run(0.05)
    expect(kind()).toBe("idle")
    expect(handlers.get("play")).toBeNull()
    expect(handlers.get("pause")).toBeNull()
    // A key the browser still sends to the old handler does nothing; and the
    // original's player is let go, so the browser has nothing of it to resume.
    pressedPlay()
    await settle()
    await run(0.5)
    expect(kind()).toBe("idle")
    expect(FakeAudio.instances.filter((a) => a.line === "f1" && !a.paused)).toEqual([])
    expect(FakeAudio.instances.filter((a) => a.src !== "" && lineOf(a.src) === "f1")).toEqual([])
  })

  it("the browser is told whether the run plays: playing — a hold too — then paused, then nothing once it is over", async () => {
    const handlers = new Map<string, (() => void) | null>()
    const session = { playbackState: "none" as string, setActionHandler: (a: string, h: (() => void) | null) => handlers.set(a, h) }
    vi.stubGlobal("navigator", { ...navigator, mediaSession: session })
    net.never.add("b")
    startQueue(ctxFor([line("a"), line("b")]), 0)
    await settle()
    await run(0.5)
    expect(session.playbackState).toBe("playing")
    while (cell() !== "b") await run(0.01)
    await run(HOLD_SAYS_LOADING_MS / 1000 + 0.1)
    expect(kind()).toBe("loading")
    expect(session.playbackState).toBe("playing") // held: the person means it to play
    handlers.get("pause")!()
    await settle()
    expect(session.playbackState).toBe("paused")
    stopQueue()
    expect(session.playbackState).toBe("none")
  })

  // Merge of dev: an unchanged state is not published (Keean's `sameState`),
  // and the keys still follow it. Play with nothing to play claims the keys
  // and lands on idle again, which lets them go.
  it("Play with nothing to play lets the keys go again", async () => {
    const handlers = new Map<string, (() => void) | null>()
    const session = { playbackState: "none" as string, setActionHandler: (a: string, h: (() => void) | null) => handlers.set(a, h) }
    vi.stubGlobal("navigator", { ...navigator, mediaSession: session })
    expect(kind()).toBe("idle")
    startQueue(ctxFor([{ id: "nothing", fileId: "f1", original: "", translated: "" } as CellData]), 0)
    await settle()
    expect(kind()).toBe("idle")
    expect(handlers.get("play")).toBeNull()
    expect(handlers.get("pause")).toBeNull()
    expect(session.playbackState).toBe("none")
  })
})

// ── Following the source ────────────────────────────────────────────────────

describe("following the source, the master holds — the source recording, or the film through its own controller (AQU-2501, stage 2)", () => {
  // (A source recording's id is seeded with its file's.)
  const SOURCE = "audio-f1-1690000000-src.mp3"
  /** A section of the imported recording with its line's 2 s take. */
  const section = (id: string, start: number, end: number): CellData => {
    lengths.set(id, 2)
    const takeId = `audio-${id}-1700000000-main.wav`
    return {
      id, fileId: "f1", original: "", translated: "", medium: "media", startTime: start, endTime: end,
      selectedAudioId: takeId,
      attachments: {
        [takeId]: { type: "audio", url: `frontier-audio://${takeId}`, durationMs: 2000 },
        [SOURCE]: { type: "audio", url: `frontier-audio://${SOURCE}` },
      },
    } as unknown as CellData
  }
  const master = () => FakeAudio.instances.find((a) => a.line === "f1")!
  beforeEach(() => setQueueTimingMode("dubbing"))

  it("a take not ready by its moment: the recording pauses a moment before it, says \"loading\" by the one rule, and plays on when it lands — the take then from memory on its moment, never a player", async () => {
    net.never.add("s2")
    startQueue(ctxFor([section("s1", 0, 3), section("s2", 3, 6)]), 0)
    await settle()
    await run(0.2)
    expect(master().paused).toBe(false)
    while (!master().paused && ctx.currentTime < 110) await run(0.01)
    // Held a moment before s2's take, never past it.
    const heldAt = master().currentTime
    expect(heldAt).toBeLessThanOrEqual(3)
    expect(heldAt).toBeGreaterThan(2.8)
    await run(0.05)
    expect(kind()).toBe("playing")
    // Dev-port review, SHOULD 1: "playing" by the one rule, and held — the
    // timeline parks its playhead on this from the hold's first moment.
    expect(getQueueProgress().held).toBe(true)
    await run(HOLD_SAYS_LOADING_MS / 1000)
    expect(kind()).toBe("loading")
    expect(getQueueProgress().held).toBe(true)
    expect(FakeAudio.instances.filter((a) => a.line === "s2")).toEqual([])
    release("s2")
    await settle()
    await run(0.4)
    expect(master().paused).toBe(false)
    expect(kind()).toBe("playing")
    expect(getQueueProgress().held).toBe(false)
    const take = sourcesOf("s2")
    expect(take).toHaveLength(1)
    expect(take[0].started!.offset).toBeLessThan(0.02)
    expect(FakeAudio.instances.filter((a) => a.line === "s2")).toEqual([])
  })

  it("the take due at Play, not ready (stage 2 review, finding 9): Play holds for it like any other — the recording waits, then both start together, the take from memory, never a cold player", async () => {
    net.perTakeMs = 1000
    startQueue(ctxFor([section("s1", 0, 3), section("s2", 3, 6)]), 0)
    await settle()
    await run(0.4)
    expect(master().paused).toBe(true)
    expect(FakeAudio.instances.filter((a) => a.line === "s1")).toEqual([])
    await run(1)
    expect(master().paused).toBe(false)
    expect(kind()).toBe("playing")
    expect(sourcesOf("s1")).toHaveLength(1)
    expect(sourcesOf("s1")[0].started!.offset).toBeLessThan(0.05)
    expect(FakeAudio.instances.filter((a) => a.line === "s1")).toEqual([])
  })

  it("…and right after a seek into a take not in memory: held there, then the take from memory where the seek put it", async () => {
    net.perTakeMs = 200
    net.never.add("s3") // s3's take does not come until after the seek
    startQueue(ctxFor([section("s1", 0, 3), section("s2", 3, 8), section("s3", 8, 11)]), 0)
    await settle()
    await run(1)
    expect(master().paused).toBe(false)
    seekQueueToTime(9) // a second into s3's take
    await settle()
    await run(0.4)
    expect(master().paused).toBe(true)
    expect(FakeAudio.instances.filter((a) => a.line === "s3")).toEqual([])
    release("s3")
    await settle()
    await run(0.3)
    expect(master().paused).toBe(false)
    const s3 = sourcesOf("s3")
    expect(s3).toHaveLength(1)
    expect(s3[0].started!.offset).toBeCloseTo(1, 1)
  })

  // (Stage 3 fix review, finding 2): mute changes only what is heard.
  it("…a take on a MUTED track that is not ready holds the master as an unmuted one does, and plays in step, silently, once it lands", async () => {
    net.never.add("s2")
    setQueueAudibility({ source: true, target: false })
    startQueue(ctxFor([section("s1", 0, 3), section("s2", 3, 6), section("s3", 6, 9)]), 0)
    await settle()
    while (!master().paused && ctx.currentTime < 110) await run(0.01)
    expect(master().currentTime).toBeLessThanOrEqual(3)
    release("s2")
    await settle()
    await run(0.3)
    expect(master().paused).toBe(false)
    expect(sourcesOf("s2").map((s) => s.started!.offset)).toEqual([0])
    expect(FakeAudio.instances.filter((a) => a.line === "s2")).toEqual([])
    expect(said.skipped).toEqual([])
  })

  it("…one that never comes: after the one patience the recording plays on without it, and the person is told which line", async () => {
    net.never.add("s2")
    startQueue(ctxFor([section("s1", 0, 3), section("s2", 3, 6), section("s3", 6, 9)]), 0)
    await settle()
    while (!master().paused && ctx.currentTime < 110) await run(0.01)
    await run(HOLD_PATIENCE_MS / 1000 + 0.2)
    expect(said.skipped).toEqual(["line 2"])
    expect(master().paused).toBe(false)
    await run(4)
    expect(sourcesOf("s3")).toHaveLength(1)
  })

  it("…and once the person is told it was left out, it is not heard late on a player, nor from memory if it lands after all (stage 2 fix review, finding 3)", async () => {
    net.never.add("s2")
    startQueue(ctxFor([section("s1", 0, 3), section("s2", 3, 6), section("s3", 6, 9)]), 0)
    await settle()
    while (!master().paused && ctx.currentTime < 110) await run(0.01)
    await run(HOLD_PATIENCE_MS / 1000 + 0.2)
    expect(said.skipped).toEqual(["line 2"])
    await run(0.5)
    release("s2")
    await settle()
    await run(1)
    expect(FakeAudio.instances.filter((a) => a.line === "s2")).toEqual([])
    expect(sourcesOf("s2")).toEqual([])
  })

  it("…one whose every download fails at once (stage 2 fix review, finding 1): held for it, it is asked for a couple of times in its whole patience, not on every beat", async () => {
    net.failAlways.add("s2")
    startQueue(ctxFor([section("s1", 0, 3), section("s2", 3, 6), section("s3", 6, 9)]), 0)
    await settle()
    while (!master().paused && ctx.currentTime < 110) await run(0.01)
    await run(HOLD_PATIENCE_MS / 1000 + 0.5)
    expect(said.skipped).toEqual(["line 2"])
    expect(net.log.filter((l) => l.line === "s2").length).toBeLessThanOrEqual(2)
  })

  it("under a film: the film is held through its own controller's hold, and let go when the take lands", async () => {
    const hold = vi.fn()
    const controller: VideoController = { play() {}, pause() {}, isPaused: () => false, seek() {}, setRate() {}, setVolume() {}, hold }
    setVideoController(controller)
    try {
      net.never.add("b")
      const cells = [section("a", 10, 12), section("b", 13, 15)]
      startExternalDubs(ctxFor(cells))
      setExternalDubsPlaying(true)
      tickExternalDubs(5) // the film plays from 5 s: the next takes are fetched and decoded
      await run(0.1)
      for (let t = 5.1; t < 10; t += 0.25) {
        tickExternalDubs(t)
        await run(0.25)
      }
      for (let t = 10; t < 12.85; t += 0.05) {
        tickExternalDubs(t)
        await run(0.05)
      }
      expect(hold).not.toHaveBeenCalled()
      // Held a moment (the hand-over's lead) before b's take is due at 13 s —
      // and a held film stops: its clock no longer moves.
      let t = 12.85
      for (; t < 13.05 && !hold.mock.calls.some((c) => c[0] === true); t += 0.01) {
        tickExternalDubs(t)
        await run(0.01)
      }
      expect(hold).toHaveBeenCalledWith(true)
      expect(t).toBeLessThan(13)
      await run(0.5)
      expect(sourcesOf("b")).toEqual([])
      release("b")
      await settle()
      await run(0.1)
      expect(hold).toHaveBeenLastCalledWith(false, true)
      // The film plays on from where it stopped: b comes in on its moment, once.
      for (; t < 13.3; t += 0.01) {
        tickExternalDubs(t)
        await run(0.01)
      }
      expect(sourcesOf("b")).toHaveLength(1)
      expect(FakeAudio.instances.filter((a) => a.line === "b")).toEqual([])
    } finally {
      stopExternalDubs()
      clearVideoControllerIf(controller)
    }
  })
})

// ── A linked film at 1×: takes from memory never hold it when they could have been ready ──

describe("a linked film at 1× never waits for a take that could have been ready: a take handed over early from memory asks for the next ones (AQU-2501, film pauses every third line)", () => {
  /** A line on the film at `start` with its 2 s take. */
  const cue = (id: string, start: number): CellData => {
    lengths.set(id, 2)
    slowDecode.set(id, 400) // every take takes a while to decode, as on a real device
    const takeId = `audio-${id}-1700000000-main.wav`
    return {
      id, fileId: "f1", original: `${id} words`, translated: "", medium: "media", startTime: start, endTime: start + 2.5,
      selectedAudioId: takeId,
      attachments: { [takeId]: { type: "audio", url: `frontier-audio://${takeId}`, durationMs: 2000 } },
    } as unknown as CellData
  }
  beforeEach(() => setQueueTimingMode("dubbing"))

  /** Play the film from `fromSec` to `toSec`: it moves only while not held, and
   *  says where it is about four times a second, as a video's timeupdate does
   *  (started off the whole second, so no tick lands exactly on a take's end).
   *  Returns each hold: the film second it began and how long it lasted. */
  async function playFilm(
    cells: CellData[],
    fromSec: number,
    toSec: number,
    o: { said?: (sec: number) => number; freeze?: (sec: number) => boolean } = {},
  ): Promise<{ atSec: number; forSec: number }[]> {
    let held = false
    const holds: { atSec: number; forSec: number }[] = []
    let heldSince = 0
    const hold = vi.fn((on: boolean) => {
      if (on && !held) { held = true; heldSince = ctx.currentTime; holds.push({ atSec: film.sec, forSec: NaN }) }
      if (!on && held) { held = false; holds[holds.length - 1].forSec = ctx.currentTime - heldSince }
    })
    const controller: VideoController = { play() {}, pause() {}, isPaused: () => held, seek() {}, setRate() {}, setVolume() {}, hold }
    setVideoController(controller)
    try {
      film.sec = fromSec
      startExternalDubs(ctxFor(cells))
      setExternalDubsPlaying(true)
      tickExternalDubs(film.sec)
      let sinceTick = 0
      let frozen = 0
      while (film.sec < toSec) {
        await run(0.01)
        if (held) continue
        // `freeze`: the picture stops moving for 1 s without pausing (a Safari wedge).
        if (o.freeze?.(film.sec) && frozen < 100) frozen++
        else film.sec += 0.01
        sinceTick += 0.01
        if (sinceTick >= 0.25 - 1e-9) {
          sinceTick = 0
          // `said`: what the picture reports — a little late, now and then.
          tickExternalDubs((o.said ?? ((sec) => sec))(film.sec))
        }
      }
      return holds
    } finally {
      stopExternalDubs()
      clearVideoControllerIf(controller)
    }
  }
  /** The film second each line's take was first asked to decode. */
  const firstDecode = (id: string): number => decodes.find((d) => d.line === id)?.filmSec ?? NaN

  // AQU-2501 (Nov 19): a take from memory is timed on the audio clock and
  // leaves the pool at its own end; a picture says where it is a little after
  // it was there. So a tick could land just before a take's end after its
  // audio had played out: not sounding, inside it, so the planner started its
  // tail again. A take that has played to its end is now remembered as heard
  // until the next jump or line change, and never started again before then.
  describe("a take that has played to its end is never started again before a jump (the restart at a take's end)", () => {
    it("a tick 25 ms late, after the take has played out: its tail is not started again", async () => {
      await playFilm([cue("e", 1)], 0.02, 4, { said: (sec) => (Math.abs(sec - 3.02) < 0.001 ? 2.995 : sec) })
      expect(sourcesOf("e")).toHaveLength(1)
    })

    it("a tick 80 ms late: nothing is played again", async () => {
      await playFilm([cue("e", 1)], 0.02, 4, { said: (sec) => (Math.abs(sec - 3.02) < 0.001 ? 2.94 : sec) })
      expect(sourcesOf("e")).toHaveLength(1)
    })

    it("the picture freezes for 1 s without pausing, partway through a take: when it moves on, nothing of the take is played twice", async () => {
      await playFilm([cue("e", 1)], 0.02, 5, { freeze: (sec) => sec > 2.0 && sec < 2.02 })
      expect(sourcesOf("e")).toHaveLength(1)
    })

    it("a cut take: its second piece starts on its own start, from its own first second", async () => {
      // Line "p": a 4 s take cut at 1.5 s — piece A at 1.0–2.5 on the film, piece B moved 1 s on, 3.5–6.0.
      lengths.set("p", 4)
      const A = "audio-p-1700000000-main.wav"
      const B = "audio-p-1700000500-piece.wav"
      const p = {
        id: "p", fileId: "f1", original: "p", translated: "", medium: "media", startTime: 1, endTime: 6.5, selectedAudioId: A,
        attachments: {
          [A]: { type: "audio", url: `frontier-audio://${A}`, durationMs: 4000, trimEndMs: 1500 },
          [B]: { type: "audio", url: `frontier-audio://${A}`, durationMs: 4000, trimStartMs: 1500, pieceOf: A, targetOffsetMs: 1000 },
        },
      } as unknown as CellData
      // Another line's take is handed over at 2.40, so the next takes are asked for on the tick at 2.47, inside A's last moments.
      const q = cue("q", 2.5)
      const holds = await playFilm([p, q], 0.22, 7)
      expect(holds).toEqual([])
      const starts = sourcesOf("p").map((x) => x.started!)
      expect(starts).toHaveLength(2)
      expect(starts[1].offset).toBeCloseTo(1.5, 2)
      expect(starts[1].duration).toBeCloseTo(2.5, 2)
    })
  })

  it("lines 4 s apart, every take decoding in time: across twelve lines nothing holds the film, every take is decoded before its line and plays from memory once", async () => {
    const cells = Array.from({ length: 12 }, (_, i) => cue(`l${i + 1}`, 1 + 4 * i))
    const holds = await playFilm(cells, 0.1, 48)
    expect(holds).toEqual([])
    for (let i = 0; i < 12; i++) {
      const id = `l${i + 1}`
      expect(firstDecode(id), id).toBeLessThan(1 + 4 * i - 0.5)
      expect(sourcesOf(id), id).toHaveLength(1)
    }
    expect(FakeAudio.instances).toEqual([])
  })

  it("after a gap of more than 8 s between lines (a scene break), the next take is decoded during the gap and the film does not hold", async () => {
    const cells = [cue("a", 1), cue("b", 5), cue("c", 20), cue("d", 24)]
    const holds = await playFilm(cells, 0.1, 27)
    expect(holds).toEqual([])
    expect(firstDecode("c")).toBeLessThan(20 - 4)
    expect(firstDecode("d")).toBeLessThan(24 - 0.5)
    for (const id of ["a", "b", "c", "d"]) expect(sourcesOf(id), id).toHaveLength(1)
  })

  it("a take whose decode is genuinely slow still holds the film until it is ready (the fallback), then it plays from memory and the film carries on", async () => {
    // The film starts half a second before line 1: its take cannot be ready in time.
    const cells = [cue("a", 1), cue("b", 5)]
    slowDecode.set("a", 1500)
    const holds = await playFilm(cells, 0.5, 7)
    expect(holds).toHaveLength(1)
    expect(holds[0].atSec).toBeLessThan(1)
    expect(holds[0].forSec).toBeGreaterThan(0.5)
    expect(sourcesOf("a")).toHaveLength(1)
    expect(sourcesOf("b")).toHaveLength(1)
    expect(said.skipped).toEqual([])
  })
})

// ── The bar during a hold under the clock of a file with no master (review, finding 6) ──

describe("following the source on a file with neither film nor recording, the bar and the hold agree (AQU-2501, stage 2 review, finding 6)", () => {
  /** A timed line with its 2 s take and no recording under it. */
  const cue = (id: string, start: number, end: number): CellData => {
    lengths.set(id, 2)
    const takeId = `audio-${id}-1700000000-main.wav`
    return {
      id, fileId: "f1", original: `${id} words`, translated: "", medium: "media", startTime: start, endTime: end,
      selectedAudioId: takeId,
      attachments: { [takeId]: { type: "audio", url: `frontier-audio://${takeId}`, durationMs: 2000 } },
    } as unknown as CellData
  }
  type Clock = typeof import("@/lib/timeline/virtual-clock")
  let clock: Clock
  let lastSec: number | null = null
  let lastPlaying = false
  /** The workspace's four calls, made as its effects would after each change. */
  const drive = (): void => {
    const sec = clock.getVirtualClockSec()
    if (sec != null && sec !== lastSec) tickExternalDubs(sec)
    lastSec = sec
    const playing = clock.getVirtualClockPlaying()
    if (playing !== lastPlaying) setExternalDubsPlaying(playing)
    lastPlaying = playing
  }
  const runV = async (sec: number): Promise<void> => {
    for (let i = 0; i < Math.round(sec * 1000); i++) {
      await run(0.001)
      drive()
    }
  }
  /** What the bar shows, by the real transport rule. */
  const bar = async () => {
    const { selectTransportForFile } = await import("./transport")
    const vc = (await import("@/lib/timeline/video-controller")) as unknown as { getTransportHeld?: () => "playing" | "loading" | null }
    const idle = { active: false, playing: false, running: false, cellId: null, kind: "idle", errorMessage: null, progress: getQueueProgress() } as const
    return selectTransportForFile(
      idle as unknown as Parameters<typeof selectTransportForFile>[0],
      null,
      { currentSec: clock.getVirtualClockSec(), playing: clock.getVirtualClockPlaying(), durationSec: 20, soundingCellId: null, rate: 1, volume: 1 },
      vc.getTransportHeld?.() ?? null,
    )
  }
  /** The bar's Play/Pause button, as VoicePlaybackBar decides it for a non-queue transport. */
  const pressBar = async (): Promise<void> => {
    const t = await bar()
    const c = clock.virtualClockController
    if (t.kind === "loading") c.pause()
    else if (c.isPaused()) c.play()
    else c.pause()
    drive()
    await settle()
  }

  beforeEach(async () => {
    setQueueTimingMode("dubbing")
    clock = await import("@/lib/timeline/virtual-clock")
    clock.resetVirtualClockForTests()
    lastSec = null
    lastPlaying = false
  })
  afterEach(() => {
    stopExternalDubs()
    clearVideoControllerIf(clock.virtualClockController)
    clock.resetVirtualClockForTests()
  })

  /** Two cues, a's take ready, b's not until released; the clock plays from 0 to b's hold. */
  const toHoldAtB = async (): Promise<CellData[]> => {
    net.never.add("b")
    const cells = [cue("a", 1, 3), cue("b", 4, 6)]
    clock.startVirtualClock(20)
    setVideoController(clock.virtualClockController)
    startExternalDubs(ctxFor(cells))
    drive()
    clock.virtualClockController.play()
    await runV(0.1)
    while (clock.getVirtualClockPlaying() && clock.getVirtualClockSec()! < 6) await runV(0.01)
    return cells
  }

  it("while held the bar shows \"playing\", then \"loading\" by the one rule — never \"paused\" — and its button means Pause", async () => {
    await toHoldAtB()
    expect(clock.getVirtualClockSec()!).toBeLessThan(4)
    expect((await bar()).kind).toBe("playing")
    await runV(HOLD_SAYS_LOADING_MS / 1000 + 0.05)
    expect((await bar()).kind).toBe("loading")
    await pressBar()
    expect((await bar()).kind).toBe("paused")
    expect(clock.virtualClockController.isPaused()).toBe(true)
  })

  it("Pause during the hold sticks (no patience runs out meanwhile); Play resumes into the hold, and the clock never runs past the take that is not there; when it lands everything carries on", async () => {
    await toHoldAtB()
    const heldAt = clock.getVirtualClockSec()!
    await runV(0.1)
    await pressBar() // Pause
    await runV(HOLD_PATIENCE_MS / 1000 + 2)
    expect(said.skipped).toEqual([])
    expect((await bar()).kind).toBe("paused")
    await pressBar() // Play: b is still not there
    await runV(1)
    expect(clock.getVirtualClockSec()!).toBeLessThan(4)
    expect(clock.getVirtualClockSec()!).toBeCloseTo(heldAt, 1)
    expect(["playing", "loading"]).toContain((await bar()).kind)
    release("b")
    await settle()
    await runV(0.5)
    expect(clock.getVirtualClockPlaying()).toBe(true)
    expect(sourcesOf("b")).toHaveLength(1)
    expect(sourcesOf("b")[0].started!.offset).toBeLessThan(0.1)
  })

  it("a scrub during the hold decides afresh at the new place: back where every take is ready, the clock plays on", async () => {
    await toHoldAtB()
    await runV(0.3)
    clock.virtualClockController.seek(0.5)
    drive()
    await runV(0.3)
    expect(clock.getVirtualClockPlaying()).toBe(true)
    expect(clock.getVirtualClockSec()!).toBeGreaterThan(0.6)
    expect((await bar()).kind).toBe("playing")
  })
})

// ── Stage 3: what is left once the player machinery for takes is gone ───────

describe("stage 3: takes in memory need none of the player rules (AQU-2501, stage 3)", () => {
  it("a seek to a moment before the end of a take on another track: its last fraction of a second sounds, from memory (no quarter-second rule)", async () => {
    const cells = [line("a", 3, { layerSec: 2 }), line("b")]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(0.5)
    seekQueueToTime(1.85)
    await settle()
    await run(0.4)
    const tail = sourcesOf("ax").at(-1)!
    expect(tail.started!.offset).toBeCloseTo(1.85, 2)
    expect(tail.endsAt).toBeGreaterThan(tail.started!.when)
  })
})

// ── Measurements for the report (not assertions) ────────────────────────────

import { appendFileSync } from "node:fs"
function note(what: string, data: unknown): void {
  const log = process.env.AQU2501_HOLD_LOG
  if (log) appendFileSync(log, `${what}: ${JSON.stringify(data)}\n`)
}
void getDubDebugSnapshot

// ── Mute changes only what is heard (stage 3 fix review, finding 2) ─────────

describe("mute changes only what is heard: a muted track is held for and kept in step as an unmuted one, an unmute is heard at once, and the playhead never moves (AQU-2501, stage 3 fix review, finding 2)", () => {
  const SOURCE = "audio-f1-1690000000-src.mp3"
  /** A line under the imported recording, its window [start, end), its take of `takeSec`. */
  const under = (id: string, start: number, end: number, takeSec = 2): CellData => {
    lengths.set(id, takeSec)
    const takeId = `audio-${id}-1700000000-main.wav`
    return {
      id, fileId: "f1", original: `${id} words`, translated: "", medium: "media", startTime: start, endTime: end,
      selectedAudioId: takeId,
      attachments: {
        [takeId]: { type: "audio", url: `frontier-audio://${takeId}`, slot: "recording", durationMs: takeSec * 1000 },
        [SOURCE]: { type: "audio", url: `frontier-audio://${SOURCE}` },
      },
    } as unknown as CellData
  }
  const MUTED_MAIN = { source: true, target: false }
  const ALL = { source: true, target: true }

  // Stage 3 review, finding 5a: such a take used to be dropped from its line
  // and never come in, even unmuted.
  it("the line's own take on a muted track, not in memory by its moment: the line holds for it as for any take; it lands and plays in step, silently; unmuted, it is heard at once — the same sound, never started again", async () => {
    net.never.add("c")
    const cells = [line("a", 3), line("b", 3), line("c", 3), line("d", 3)]
    setQueueAudibility(MUTED_MAIN)
    startQueue(ctxFor(cells), 0)
    await settle()
    while (cell() !== "c") await run(0.01)
    await run(1)
    expect(kind()).toBe("loading") // held for, as for any take
    release("c")
    await settle()
    await run(0.5)
    const c = sourcesOf("c")
    expect(c.map((x) => x.started!.offset)).toEqual([0])
    setQueueAudibility(ALL)
    await settle()
    expect(pool().find((e) => e.cellId === "c")?.muted).toBe(false)
    await run(0.5)
    expect(sourcesOf("c")).toEqual(c)
    expect(c[0].stopsAt).toBeNull()
    while (cell() !== "d") await run(0.01)
    await run(0.1)
    expect(sourcesOf("d")[0].started!.when - c[0].started!.when).toBeCloseTo(3, 6)
    expect(said.skipped).toEqual([])
  })

  it("muting during a hold changes nothing but what is heard: the hold goes on for what it waits for, and the line plays when it comes", async () => {
    net.never.add("b")
    const cells = [line("a", 3), line("b", 3), line("c", 3)]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (cell() !== "b") await run(0.01)
    await run(1)
    expect(kind()).toBe("loading")
    setQueueAudibility(MUTED_MAIN)
    await settle()
    await run(1)
    expect(kind()).toBe("loading")
    release("b")
    await settle()
    await run(0.1)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b" })
    expect(sourcesOf("b").map((x) => x.started!.offset)).toEqual([0])
    expect(said.skipped).toEqual([])
  })

  // Stage 3 review, finding 4: muting the original that carries a line whose
  // take was left out used to move the playhead to the next line.
  it("muting the original that carries a line whose take was left out moves nothing: the line keeps the time decided when its take was left out", async () => {
    net.never.add("t1")
    const cells = [under("t0", 0, 2), under("t1", 2, 5), under("t2", 5, 7)]
    startQueue(ctxFor(cells), 0)
    await settle()
    while (cell() !== "t1") await run(0.01)
    // Its take never comes: after the patience it is left out, and the
    // original carries the line.
    while (said.skipped.length === 0) await run(0.01)
    expect(said.skipped).toEqual(["line 2"])
    await run(0.75)
    expect(kind()).toBe("playing")
    expect(cell()).toBe("t1")
    const before = getQueueProgress().currentTime
    setQueueAudibility({ source: false, target: true })
    await settle()
    await run(0.3)
    // Still line 2, the playhead running on (it is shown five times a second).
    expect(cell()).toBe("t1")
    expect(getQueueProgress().currentTime).toBeGreaterThan(before)
    expect(getQueueProgress().currentTime).toBeLessThan(before + 0.4)
    // Line 3 when line 2's time is up, from its start.
    while (cell() === "t1") await run(0.01)
    await run(0.1)
    expect(cell()).toBe("t2")
    expect(sourcesOf("t2")[0].started!.offset).toBe(0)
  })

  // Stage 3 review, finding 14; stage 3 fix review, finding 2: unmuting the
  // original used to stop the take for the original's seek.
  it("a muted original plays in step, silently: unmuted mid-line it is heard at once — no seek, no new start, and the take never paused", async () => {
    setQueueAudibility({ source: false, target: true })
    const cells = [under("t0", 0, 3, 3), under("t1", 3, 6, 3)]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(1)
    // (The original's second player, primed at Play, played nothing.)
    const heardRuns = () => FakeAudio.runs.filter((x) => x.line === "f1" && (x.endAt == null || x.endAt > x.heardAt))
    const runs = heardRuns()
    expect(runs).toHaveLength(1)
    const seeks = FakeAudio.seeks
    setQueueAudibility(ALL)
    await settle()
    expect(FakeAudio.instances.find((a) => a.line === "f1" && !a.paused)?.muted).toBe(false)
    await run(0.5)
    expect(heardRuns()).toEqual(runs)
    expect(FakeAudio.seeks).toBe(seeks)
    expect(sourcesOf("t0")).toHaveLength(1)
    expect(sourcesOf("t0")[0].stopsAt).toBeNull()
    expect(said.skipped).toEqual([])
  })

  // …and at another speed, and following the source: the unmuted take is the
  // player (or the sound from memory) that was playing all along.
  it("at 1.5×, the main track unmuted mid-line: its take's player, playing all along, is heard at once — nothing else stops", async () => {
    setQueueRate(1.5)
    setQueueAudibility(MUTED_MAIN)
    const cells = [under("t0", 0, 3, 3), under("t1", 3, 6, 3)]
    startQueue(ctxFor(cells), 0)
    await settle()
    await run(1)
    const take = FakeAudio.instances.find((a) => a.line === "t0" && !a.paused)!
    expect(take.muted).toBe(true)
    const before = FakeAudio.runs.length
    setQueueAudibility(ALL)
    await settle()
    expect(take.muted).toBe(false)
    await run(0.5)
    expect(take.paused).toBe(false)
    expect(FakeAudio.runs.slice(before)).toEqual([]) // nothing paused or started again
    expect(kind()).toBe("playing")
  })

  for (const rate of [1, 1.5]) {
    it(`following the source at ${rate}×, the main track unmuted mid-take: the take, playing all along in step with the recording, is heard at once`, async () => {
      setQueueTimingMode("dubbing")
      setQueueRate(rate)
      setQueueAudibility(MUTED_MAIN)
      const SRC = "audio-f1-1690000000-src.mp3"
      const section = (id: string, start: number, end: number): CellData => {
        lengths.set(id, 2)
        const takeId = `audio-${id}-1700000000-main.wav`
        return {
          id, fileId: "f1", original: "", translated: "", medium: "media", startTime: start, endTime: end, selectedAudioId: takeId,
          attachments: { [takeId]: { type: "audio", url: `frontier-audio://${takeId}`, durationMs: 2000 }, [SRC]: { type: "audio", url: `frontier-audio://${SRC}` } },
        } as unknown as CellData
      }
      startQueue(ctxFor([section("s1", 0, 3), section("s2", 3, 6)]), 0)
      await settle()
      await run(0.8)
      const entry = pool().find((e) => e.cellId === "s1")!
      expect(entry.muted).toBe(true)
      const sources = sourcesOf("s1").length
      const players = FakeAudio.instances.filter((a) => a.line === "s1").length
      const runs = FakeAudio.runs.length
      setQueueAudibility(ALL)
      await settle()
      expect(pool().find((e) => e.cellId === "s1")!.muted).toBe(false)
      await run(0.3)
      expect(sourcesOf("s1").length).toBe(sources)
      expect(FakeAudio.instances.filter((a) => a.line === "s1").length).toBe(players)
      expect(FakeAudio.runs.slice(runs).filter((x) => x.line === "s1")).toEqual([])
    })
  }
})
