// AQU-2432 + AQU-2471 together (review, Nov 9). Following the recordings, a
// take pulled back over the take before it lets the earlier take ring on under
// the next line as its TAIL (AQU-2432) — the line's own take, on its own
// player. Short clips play from memory (AQU-2471). Where the two meet:
//
//   - a SPLIT take's tail is on its JOINED copy's clock, so it must never be
//     played from the raw recording in memory — on a jump into the overlap it
//     plays the joined copy, on a player;
//   - a tail is already sounding on its line's player, so it is never handed to
//     the mixer a second time beside a memory clip that starts just before it,
//     and its recording is never decoded into memory for that.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { encodeWavPcm16 } from "./wav-encode"

/** The bytes on the device, by audio id. */
const cached = vi.hoisted(() => ({ bytes: new Map<string, Uint8Array>() }))
vi.mock("./upload", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchCellAudio: vi.fn(async (args: { audioId: string }) => cached.bytes.get(args.audioId) ?? new TextEncoder().encode(args.audioId)),
  getCellAudioStreamUrl: vi.fn(async (args: { audioId: string; ext: string }) => `http://stream.test/${args.audioId}.${args.ext}`),
}))
vi.mock("./bytes-cache", () => ({
  audioCacheGet: vi.fn(async (audioId: string) => cached.bytes.get(audioId) ?? null),
  audioCachePut: vi.fn(async () => {}),
}))

import {
  getDubDebugSnapshot,
  getQueueState,
  seekQueueToTime,
  setQueueAudibility,
  setQueueLayerTrackSlots,
  setQueueTargetSlots,
  setQueueTimingMode,
  startQueue,
  startQueueAtTime,
  stopQueue,
  type PlayContext,
} from "./play-queue"
import { __decodedClipKeysForTests, __resetMemoryClipsForTests, decodeClipAhead } from "./memory-clips"
import { __resetMixerForTests } from "./mixer"
import { getOutputContext, peekOutputContext, resetOutputContextForTests } from "./output-context"
import type { CellData } from "@/hooks/useCells"

// ── A stand-in for the platform's audio graph (as play-queue.memory-clips) ──

/** Decoded length of each clip, by its audio id (its bytes name it). */
const lengths = new Map<string, number>()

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
  playbackRate = { value: 1 }
  constructor() { StubSource.all.push(this) }
  start(when: number, offset: number, duration: number) { this.started = { when, offset, duration } }
  stop() { this.stopped = true }
  connect() {}
  disconnect() {}
}
class StubCtx {
  state = "running"
  currentTime = 100
  destination = {}
  createGain() { return new StubGain() }
  createBufferSource() { return new StubSource() }
  decodeAudioData(b: ArrayBuffer): Promise<AudioBuffer> {
    // A clip's fake bytes are its id; real WAV bytes (the split take) are 4 s.
    const duration = lengths.get(new TextDecoder().decode(b)) ?? 4
    return Promise.resolve({ duration, length: duration * 48000, numberOfChannels: 1, sampleRate: 48000 } as AudioBuffer)
  }
}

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
  /** A timeupdate tick at clip second `t` — playback, not a seek. */
  tick(t: number): void {
    this._t = t
    this.ontimeupdate?.()
  }
  addEventListener(type: string, fn: () => void): void {
    if (type === "canplay" || type === "seeked") queueMicrotask(fn)
  }
  removeEventListener(): void {}
}

const settle = async (): Promise<void> => {
  for (let r = 0; r < 4; r++) {
    for (let i = 0; i < 10; i++) await Promise.resolve()
    await new Promise((res) => setTimeout(res, 0))
  }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** AQU-2501 (review, Nov 9), finding 2: line `id`'s own take, told to play,
 *  really sounds (its player moves on), and the clock that waited for it runs. */
async function lineTakeSounds(id: string): Promise<void> {
  const el = [...FakeAudio.instances].reverse().find((a) => a.src === `http://audio.test/${id}.webm` && !a.paused)!
  el.tick(el.currentTime + 0.001)
  await wait(10)
  await settle()
}

const ctxFor = (cells: CellData[]): PlayContext => ({
  cells,
  projectId: "p1",
  session: { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"],
})

const TRACK = "trk-1"
const pool = () => getDubDebugSnapshot().pool
const fromMemory = () => StubSource.all.filter((s) => s.started && !s.stopped)

let blobs: Blob[] = []
beforeEach(() => {
  FakeAudio.instances = []
  StubSource.all = []
  blobs = []
  lengths.clear()
  cached.bytes.clear()
  vi.stubGlobal("Audio", FakeAudio)
  vi.stubGlobal("AudioContext", function AC() { return new StubCtx() } as unknown as typeof AudioContext)
  vi.spyOn(URL, "createObjectURL").mockImplementation((b) => { blobs.push(b as Blob); return `blob:test/${blobs.length}` })
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  __resetMemoryClipsForTests()
  __resetMixerForTests()
  resetOutputContextForTests()
})

describe("a split take's tail, on a jump into the overlap", () => {
  const TAKE = "audio-b1-1700000000-take"
  const PIECE = "audio-b1-1700000500-piece"
  const TAKE_URL = `frontier-audio://${TAKE}.wav`

  /** b1: a 4 s take split and trimmed to 0.2–1.5 s and 2.5–3.7 s — 2.5 s joined.
   *  b2: a 2 s take pulled 1 s back over its end, so b1's line is 0–1.5 s and
   *  its last second (joined copy 1.5–2.5 s) rings on under b2. */
  const scene = (): CellData[] => [
    {
      id: "b1", fileId: "f1", original: "b1 words", translated: "", medium: "text",
      selectedAudioId: `${TAKE}.wav`,
      attachments: {
        [`${TAKE}.wav`]: { type: "audio", url: TAKE_URL, slot: "recording", durationMs: 4000, trimStartMs: 200, trimEndMs: 1500 },
        [`${PIECE}.wav`]: { type: "audio", url: TAKE_URL, slot: "recording", pieceOf: `${TAKE}.wav`, durationMs: 4000, trimStartMs: 2500, trimEndMs: 3700 },
      },
    } as unknown as CellData,
    {
      id: "b2", fileId: "f1", original: "b2 words", translated: "", medium: "text",
      selectedAudioId: "audio-b2-1700000000-main.webm",
      attachments: {
        "audio-b2-1700000000-main.webm": { type: "audio", url: "http://audio.test/b2.webm", slot: "recording", durationMs: 2000, recordingsOffsetMs: -1000 },
      },
    } as unknown as CellData,
  ]

  beforeEach(async () => {
    cached.bytes.set(TAKE, new Uint8Array(await encodeWavPcm16(new Float32Array(48000 * 4), 48000).arrayBuffer()))
  })

  // AQU-2501 (stage 1): the tail is on its joined copy's clock, and plays
  // from memory as the copy would: its second piece from the raw recording,
  // at its place on that clock — no joined copy made, no player.
  it("plays from memory: its second piece, from the raw recording at its place on the joined copy's clock — no copy made, no player", async () => {
    // The raw recording is in memory (a piece of it played from there before).
    await decodeClipAhead(TAKE_URL, async () => cached.bytes.get(TAKE)!, { durationSec: 4 })
    expect(__decodedClipKeysForTests()).toContain(TAKE_URL)

    startQueueAtTime(ctxFor(scene()), 2.0) // half a second into the overlap
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
    // AQU-2501 (review, Nov 9), finding 2: the take ringing on under line 2
    // comes in with line 2's own take, once its player sounds.
    await lineTakeSounds("b2")
    const tail = pool().filter((e) => e.cellId === "b1")
    expect(tail).toHaveLength(1)
    expect(tail[0].memory).toBe(true)
    expect(FakeAudio.instances.filter((a) => a.src.startsWith("blob:test/"))).toHaveLength(0)
    expect(blobs).toHaveLength(0)
    // Joined second 2.0 is 0.7 s into the second piece (it starts at 1.3 s on
    // the joined clock, at 2.5 s of the recording): the recording from 3.2 s,
    // joined a moment later where the line is by then — and it stops ON that
    // piece's end in the recording, 3.7 s.
    const src = fromMemory()
    expect(src).toHaveLength(1)
    expect(src[0].started!.offset).toBeGreaterThanOrEqual(3.2)
    expect(src[0].started!.offset).toBeLessThan(3.25)
    expect(src[0].started!.offset + src[0].started!.duration).toBeCloseTo(3.7, 9)
  })

  it("…and played up to the overlap, the take plays from memory from Play, and the jump into its tail sounds it once, from memory, never on a player as well", async () => {
    // The page's audio context exists, as it does once anything has played
    // or been decoded (at the very first Play of a page there is none yet,
    // and the first take is heard on a player — until stage 2).
    getOutputContext()
    startQueue(ctxFor(scene()), 0)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b1" })
    // Both pieces, from the raw recording, each at its place: no joined copy.
    expect(__decodedClipKeysForTests()).toContain(TAKE_URL)
    expect(fromMemory().map((s) => [s.started!.offset, s.started!.duration])).toEqual([[0.2, expect.closeTo(1.3, 9)], [2.5, expect.closeTo(1.2, 9)]])
    seekQueueToTime(2.0)
    await settle()
    await lineTakeSounds("b2")
    expect(pool().filter((e) => e.cellId === "b1").map((e) => e.memory)).toEqual([true])
    expect(FakeAudio.instances.filter((a) => a.src.startsWith("blob:test/"))).toHaveLength(0)
  })
})

describe("a tail beside a memory clip that starts a moment before it", () => {
  const MAIN = "audio-b1-1700000000-main"
  const MAIN_URL = `frontier-audio://${MAIN}.wav`
  const FX = "audio-b1-1700000000-fx"

  /** Mia's b1 (a 3 s take, one of the app's own clips); Lee's b2 (2 s) pulled
   *  1 s back over its end, so b1's line is 0–2 s and its last second rings on
   *  under b2 — and a half-second effect on Track 1 starts 50 ms before that,
   *  at 1.95 s: the timer that hands the effect to the mixer wakes with the
   *  tail's start inside its reach. */
  const scene = (onPlayer = false): CellData[] => {
    lengths.set(MAIN, 3)
    lengths.set(FX, 0.5)
    return [
      {
        id: "b1", fileId: "f1", original: "b1 words", translated: "", medium: "text",
        selectedAudioId: `${MAIN}.wav`,
        selectedBySlot: { [TRACK]: `${FX}.wav` },
        attachments: {
          // (AQU-2501, stage 2: on a player only where memory cannot hold it —
          // a clip that is not one of the app's.)
          [`${MAIN}.wav`]: { type: "audio", url: onPlayer ? `http://audio.test/${MAIN}.wav` : MAIN_URL, slot: "recording", durationMs: 3000 },
          [`${FX}.wav`]: { type: "audio", url: `frontier-audio://${FX}.wav`, slot: TRACK, durationMs: 500, recordingsOffsetMs: 1950 },
        },
      } as unknown as CellData,
      {
        id: "b2", fileId: "f1", original: "b2 words", translated: "", medium: "text",
        selectedAudioId: "audio-b2-1700000000-main.webm",
        attachments: {
          "audio-b2-1700000000-main.webm": { type: "audio", url: "http://audio.test/b2.webm", slot: "recording", durationMs: 2000, recordingsOffsetMs: -1000 },
        },
      } as unknown as CellData,
    ]
  }
  const mia = () => FakeAudio.instances.find((a) => a.src.includes(MAIN))!

  /** Play b1 to just before its line's end, and let the timer that hands the
   *  effect to the mixer (0.1 s ahead of its start) come round. */
  async function playToTheOverlap(): Promise<void> {
    startQueue(ctxFor(scene(true)), 0)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b1" })
    // (Stage 3): the audio clock, which keeps the programme's time, with it.
    ;(peekOutputContext() as unknown as { currentTime: number }).currentTime += 1.885
    mia().tick(1.88)
    await wait(200)
    await settle()
  }

  it("the earlier take sounds once — on its own player, not a second time from memory", async () => {
    await playToTheOverlap()
    // The effect was handed to the mixer ahead of its start…
    expect(pool().filter((e) => e.slot === TRACK).map((e) => e.memory)).toEqual([true])
    // …and Mia's take is still only her line's own player.
    const b1 = pool().filter((e) => e.cellId === "b1" && e.slot === "recording")
    expect(b1).toHaveLength(1)
    expect(b1[0].memory).toBe(false)
    expect(fromMemory()).toHaveLength(1)
    expect(mia().paused).toBe(false)
  })

  // AQU-2501 (Sam, Nov 9): a line's own take in memory now plays from there,
  // on the programme's clock. It still sounds once: its tail is the same
  // buffer playing on, never a second copy.
  it("…and once from memory, when its recording is there: one buffer for it, none for its tail", async () => {
    await decodeClipAhead(MAIN_URL, async () => new TextEncoder().encode(MAIN), { durationSec: 3 })
    startQueue(ctxFor(scene()), 0)
    await settle()
    // No player to tick: the audio clock runs on to just before the line's end.
    ;(peekOutputContext() as unknown as { currentTime: number }).currentTime += 1.88
    await wait(200)
    await settle()
    expect(pool().filter((e) => e.slot === TRACK).map((e) => e.memory)).toEqual([true])
    const b1 = pool().filter((e) => e.cellId === "b1" && e.slot === "recording")
    expect(b1).toHaveLength(1)
    expect(b1[0].memory).toBe(true)
    expect(fromMemory()).toHaveLength(2) // her take and the effect
    expect(FakeAudio.instances.filter((a) => a.src.includes(MAIN))).toEqual([])
  })

  it("…and its recording, not on the device, is downloaded once, for memory — Play waits for it, nothing streams it — and the tail never plays it a second time (stage 2)", async () => {
    startQueue(ctxFor(scene()), 0)
    await settle()
    ;(peekOutputContext() as unknown as { currentTime: number }).currentTime += 1.88
    await wait(200)
    await settle()
    expect(__decodedClipKeysForTests().filter((k) => k === MAIN_URL)).toHaveLength(1)
    expect(pool().filter((e) => e.cellId === "b1" && e.slot === "recording").map((e) => e.memory)).toEqual([true])
    expect(fromMemory()).toHaveLength(2) // her take and the effect
    expect(FakeAudio.instances.filter((a) => a.src.includes(MAIN))).toEqual([])
  })
})
