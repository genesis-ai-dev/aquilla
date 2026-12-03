// AQU-646 SUB-53 — the AUDIO-FIRST transport.
//
// Both sides of a verse start together; whichever is shorter falls silent for
// the rest of the verse; the longer side clocks it and hands on to the next.
// There is no synthetic clock, so the thing worth testing hard is the HAND-OFF:
// who is driving, when the other one goes quiet, and that "quiet" never reads
// as "the user paused".
//
// Element behaviour is driven by a fake <audio> — happy-dom's never fires a
// timeupdate, and the whole point here is what happens on those ticks.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  getQueueProgress,
  getQueueState,
  pauseQueue,
  resumeQueue,
  seekQueueToTime,
  setQueueProgrammeOrigin,
  setQueueTimingMode,
  skipForward,
  startQueue,
  startQueueAtTime,
  stopQueue,
  updateQueueCells,
  type PlayContext,
} from "./play-queue"
import type { CellData } from "@/hooks/useCells"
import { OnQueueClock, withQueueAudioContext } from "./__fixtures__/queue-audio-context"
import { HOLD_PATIENCE_MS, HOLD_SAYS_LOADING_MS } from "./hold-rules"

// AQU-2501 (review, Nov 9), finding 9: with an audio context, as in the app.
withQueueAudioContext()

/**
 * AQU-2501 (stage 2): the one "loading" rule — a wait says "playing" (never a
 * flash of "loading" for a hold of a few ms), then "loading" once it has
 * lasted HOLD_SAYS_LOADING_MS, with real timers or fake ones.
 */
async function expectSaysLoading(): Promise<void> {
  expect(getQueueState().kind).toBe("playing")
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(HOLD_SAYS_LOADING_MS)
  else await new Promise((r) => setTimeout(r, HOLD_SAYS_LOADING_MS + 20))
  expect(getQueueState().kind).toBe("loading")
}

const CLIP = "http://audio.test/imported.mp3" // direct URL → no token/network path

class FakeAudio {
  /** AQU-2501 (stage 3): it plays on the stand-in's audio clock (the fixture). */
  readonly onClock = new OnQueueClock()
  static instances: FakeAudio[] = []
  /** Readiness gate tests: sources matching this predicate construct UNREADY
   *  (readyState 0, no metadata, play() held) until `makeReady()` is called —
   *  a clip still crossing the network. Default: everything ready instantly. */
  static deferSrc: (src: string) => boolean = () => false
  /** Every ENGINE write to currentTime (a seek). `tick()` — the element's own
   *  playback progress — bypasses this. The seek-free boundary work (pre-merge
   *  round) asserts on it: an automatic contiguous advance must record ZERO
   *  seeks. */
  seekLog: number[] = []
  /** Engine-initiated pauses (progQuiet and friends). */
  pauseCount = 0
  private _t = 0
  get currentTime(): number {
    return this._t
  }
  set currentTime(v: number) {
    this.seekLog.push(v)
    this._t = v
  }
  duration = 600
  paused = true
  ended = false
  muted = false
  volume = 1
  playbackRate = 1
  /** HAVE_ENOUGH_DATA by default; 0 while deferred. */
  readyState = 4
  src: string
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  ontimeupdate: (() => void) | null = null
  onloadedmetadata: (() => void) | null = null
  oncanplay: (() => void) | null = null
  onplay: (() => void) | null = null
  onpause: (() => void) | null = null
  /** play() promises issued while unready — resolved by makeReady(). */
  private pendingPlays: (() => void)[] = []
  private deferred: boolean
  constructor(src: string) {
    this.src = src
    this.deferred = FakeAudio.deferSrc(src)
    if (this.deferred) this.readyState = 0
    FakeAudio.instances.push(this)
    // A real element announces metadata shortly after the src is set, which is
    // when the queue applies a pending seek (Safari rejects earlier ones).
    if (!this.deferred) queueMicrotask(() => this.onloadedmetadata?.())
  }
  async play(): Promise<void> {
    if (this.deferred) {
      // A real element's play() during buffering resolves once playback can
      // begin — hold it, like the network would.
      await new Promise<void>((res) => this.pendingPlays.push(res))
    }
    this.paused = false
    this.onClock.played(this._t)
    this.onplay?.()
  }
  pause(): void {
    if (this.paused) return
    this.pauseCount++
    this.paused = true
    this.onpause?.()
  }
  /** The deferred clip's bytes arrived: fire metadata + canplay, release
   *  held play() calls. */
  makeReady(): void {
    if (!this.deferred) return
    this.deferred = false
    this.readyState = 4
    this.onloadedmetadata?.()
    this.oncanplay?.()
    this.emit("canplay")
    const held = this.pendingPlays.splice(0)
    for (const res of held) res()
  }
  /** Simulate a network/decode failure for a deferred clip. */
  failLoad(): void {
    this.deferred = false
    this.pendingPlays.splice(0) // held play() promises just never resolve play
    this.onerror?.()
    this.emit("error")
  }
  /** Drive a timeupdate tick, the way a real element would ~4×/second.
   *  Writes the backing field directly — playback progress is not a seek. */
  tick(t: number): void {
    this.onClock.ticked(t, !this.paused)
    this._t = t
    this.ontimeupdate?.()
  }
  // Listener support for the gate's source-readiness watch (canplay/seeked/
  // error). makeReady/failLoad fire these alongside the on* fields.
  private listeners = new Map<string, Set<() => void>>()
  addEventListener(type: string, fn: () => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(fn)
    // Matches real elements closely enough for the gate: a ready element
    // fires canplay-class listeners immediately after subscription in our
    // fake (the gate checks readyState first, so this is rarely reached).
    if (!this.deferred && (type === "canplay" || type === "seeked")) queueMicrotask(() => this.emit(type))
  }
  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn)
  }
  private emit(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn()
  }
}

/** Let the transport's awaits (src resolution, overlay fire) settle. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
}
/** AQU-2501 (review, Nov 9), finding 3 and browser pass 2, check 6c: a line
 *  change waits a moment (250 ms) for a side with nothing stopped before it
 *  says "loading". */
const LINE_WAIT_MS = 300
const lineChangeWait = () => new Promise((r) => setTimeout(r, LINE_WAIT_MS))

const SOURCE_ID = "audio-f1-1690000000-shared.mp3"

/** A dubbed verse: source clip attached, a take selected with a real length.
 *  AQU-2204: following the recordings, a verse with no take lasts its
 *  stand-in length (its words at 14 characters a second), so an undubbed
 *  verse gets words that read in exactly its span — these tests are about the
 *  source-clocked transport, not the stand-in. */
function verse(id: string, startTime: number, endTime: number, takeMs?: number): CellData {
  const takeId = `audio-${id}-1700000000-take.webm`
  return {
    id,
    fileId: "f1",
    original: takeMs == null ? "x".repeat(Math.round((endTime - startTime) * 14)) : "",
    translated: "",
    medium: "media",
    startTime,
    endTime,
    ...(takeMs != null ? { selectedAudioId: takeId } : {}),
    attachments: {
      ...(takeMs != null
        ? { [takeId]: { type: "audio", url: `http://audio.test/${id}.webm`, durationMs: takeMs } }
        : {}),
      [SOURCE_ID]: { type: "audio", url: CLIP },
    },
  } as unknown as CellData
}

const ctxFor = (cells: CellData[]): PlayContext => ({
  cells,
  projectId: "p1",
  session: { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"],
})

/** The element playing the imported file (the original side). AQU-2501
 *  (review 2, Nov 9): the original has two players taking turns — the one
 *  playing, and one sought to the next line's piece — so the one playing,
 *  else the newest. */
const sourceEl = (): FakeAudio | undefined => {
  const all = [...FakeAudio.instances].reverse().filter((a) => a.src === CLIP)
  return all.find((a) => !a.paused) ?? all[0]
}
/** The element playing a verse's dub. */
const dubEl = (id: string): FakeAudio | undefined =>
  [...FakeAudio.instances].reverse().find((a) => a.src.includes(`/${id}.webm`))

beforeEach(() => {
  FakeAudio.instances = []
  FakeAudio.deferSrc = () => false
  vi.stubGlobal("Audio", FakeAudio)
})

afterEach(() => {
  stopQueue()
  setQueueTimingMode("dubbing")
  vi.unstubAllGlobals()
})

describe("audio-first transport — both sides start together", () => {
  it("opens a verse with the original AND the translation at the same moment", async () => {
    // v1: original file 0-6 (6s), translation 11s → the translation is longer.
    const cells = [verse("v1", 0, 6, 11_000), verse("v2", 6, 16, 4_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()

    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v1" })
    expect(sourceEl()?.paused).toBe(false)
    expect(dubEl("v1")?.paused).toBe(false)
    // The whole assembled length, not the imported file's: each verse as
    // long as its take (AQU-2204: v2's 10 s original is cut at its 4 s take).
    expect(getQueueProgress().duration).toBe(11 + 4)
  })

  it("the SHORTER side goes quiet without the programme reading as paused", async () => {
    const cells = [verse("v1", 0, 6, 11_000), verse("v2", 6, 16, 4_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()

    // The original runs out 6s into an 11s verse.
    sourceEl()!.tick(6)
    expect(sourceEl()!.paused).toBe(true)
    expect(getQueueState().kind).toBe("playing") // still going — the dub carries on
    expect(dubEl("v1")!.paused).toBe(false)

    // …and the programme plays on, on its clock (stage 3: the audio clock,
    // which the take plays on).
    dubEl("v1")!.tick(8)
    expect(getQueueProgress().currentTime).toBeCloseTo(8, 2)
  })

  it("the LONGER side clocks the verse and hands on to the next", async () => {
    const cells = [verse("v1", 0, 6, 11_000), verse("v2", 6, 16, 4_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    sourceEl()!.tick(6) // original done — parked exactly at v2's window start

    // The dub reaching its end ends the verse.
    const seeksBefore = sourceEl()!.seekLog.length
    dubEl("v1")!.tick(11)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
    // Pre-merge round: v2's original starts at file second 6, where the
    // element is ALREADY parked — the hand-off is a bare play(), never a
    // seek (this assertion used to pin the old re-cue's seek to 6; the
    // position is the same, the mechanism must not be).
    expect(sourceEl()!.currentTime).toBe(6)
    expect(sourceEl()!.seekLog.length).toBe(seeksBefore)
    expect(sourceEl()!.paused).toBe(false)
    expect(dubEl("v2")?.paused).toBe(false)
  })

  // AQU-2204 (Sam, Oct 27): following the recordings, only the take sets a
  // verse's length; an original that runs longer is cut where the take ends.
  it("when the ORIGINAL runs longer, it is cut where the take ends and the take ends the verse (AQU-2204)", async () => {
    // v2: original 10s, translation 4s.
    const cells = [verse("v1", 0, 6, 11_000), verse("v2", 6, 16, 4_000), verse("v3", 16, 20, 3_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    sourceEl()!.tick(6)
    dubEl("v1")!.tick(11)
    await settle()

    // Now on v2. Its take ending 4 s in ends the verse; the original's other
    // 6 s are never heard.
    dubEl("v2")!.tick(4)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v3" })
  })

  it("stops at the end of the last verse", async () => {
    const cells = [verse("v1", 0, 4, 2_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    // AQU-2204: the take sets the verse's length, so its end ends the programme.
    dubEl("v1")!.tick(2)
    await settle()
    expect(getQueueState().kind).toBe("idle")
  })

  it("a verse with no dub yet is clocked by its original", async () => {
    const cells = [verse("v1", 0, 5), verse("v2", 5, 9, 2_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    expect(dubEl("v1")).toBeUndefined()
    expect(getQueueProgress().currentTime).toBe(0)
    sourceEl()!.tick(5)
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "v2" })
  })
})

describe("audio-first transport — pausing, seeking and re-flowing", () => {
  it("pausing stops BOTH sides even when the original has already gone quiet", async () => {
    const cells = [verse("v1", 0, 6, 11_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    // AQU-2501 (review, Nov 9), finding 9: both sides started together and
    // play on together, on the audio clock.
    dubEl("v1")!.tick(6)
    sourceEl()!.tick(6) // original quiet, dub still going

    pauseQueue()
    expect(dubEl("v1")!.paused).toBe(true)
    expect(getQueueState().kind).toBe("paused")

    // Resuming brings back only the side that still has audio in this verse.
    getQueueProgress() // (clock sits at 6s into an 11s verse)
    await resumeQueue()
    expect(dubEl("v1")!.paused).toBe(false)
    expect(sourceEl()!.paused).toBe(true) // its part of the verse is over
    expect(getQueueState().kind).toBe("playing")
  })

  it("seeking uses PROGRAMME seconds and lands both clips correctly", async () => {
    const cells = [verse("v1", 0, 6, 11_000), verse("v2", 6, 16, 4_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()

    // Programme second 13 = 2s into v2 (which starts at 11).
    seekQueueToTime(13)
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "v2" })
    expect(getQueueProgress().currentTime).toBe(13)
    expect(sourceEl()!.currentTime).toBe(8) // file second 6 + 2s in
    expect(dubEl("v2")!.currentTime).toBe(2) // 2s into its own clip
  })

  it("seeking into the silent tail of a verse plays only the side that is left", async () => {
    const cells = [verse("v1", 0, 6, 11_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    const before = FakeAudio.instances.length

    seekQueueToTime(9) // past the original's 6s, still inside the 11s dub
    await settle()
    expect(dubEl("v1")!.currentTime).toBe(9)
    expect(sourceEl()!.paused).toBe(true)
    expect(FakeAudio.instances.length).toBeGreaterThanOrEqual(before)
  })

  it("skipping forward moves a whole verse", async () => {
    const cells = [verse("v1", 0, 6, 11_000), verse("v2", 6, 16, 4_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    skipForward()
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "v2" })
    expect(getQueueProgress().currentTime).toBe(11)
  })

  it("a trim re-flows the layout and keeps the transport on the same verse", async () => {
    const cells = [verse("v1", 0, 4, 12_000), verse("v2", 4, 8, 3_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    skipForward()
    await settle()
    expect(getQueueProgress().currentTime).toBe(12) // v2 sat after a 12s v1

    // Trim v1's take down to 5s — v2 slides left, and we stay on v2.
    const trimmed = [verse("v1", 0, 4, 12_000), verse("v2", 4, 8, 3_000)]
    const t = trimmed[0].attachments!["audio-v1-1700000000-take.webm"] as unknown as Record<string, number>
    t.trimStartMs = 1_000
    t.trimEndMs = 6_000
    updateQueueCells(trimmed)
    expect(getQueueState()).toMatchObject({ cellId: "v2" })
    expect(getQueueProgress().duration).toBe(5 + 3)
  })

  it("switching mode stops the transport rather than carrying a stale clock over", async () => {
    const cells = [verse("v1", 0, 6, 11_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    expect(getQueueState().kind).toBe("playing")

    setQueueTimingMode("dubbing")
    expect(getQueueState().kind).toBe("idle")
  })
})

// ── The readiness gate (smooth-playback round) ──────────────────────────────
// A verse's audio starts only when every DUE side is ready: until then the
// state says "loading" and the clock PARKS at the boundary (the fix for the
// PR-#229 "jumpy" rejection — the old flow reported "playing" while the dub
// still resolved, so the playhead ran ahead and snapped back, and the source
// started without its partner).

describe("audio-first readiness gate", () => {
  const dubDeferred = (id: string) => (src: string) => src.includes(`/${id}.webm`)

  it("a cold verse parks the clock as 'loading', then starts BOTH sides together", async () => {
    const cells = [verse("v1", 0, 3), verse("v2", 3, 7, 5_000)]
    FakeAudio.deferSrc = dubDeferred("v2")
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v1" })

    // v1's original runs out → the boundary. v2's dub is still "loading".
    sourceEl()!.tick(3)
    await settle()
    await lineChangeWait()
    expect(getQueueState()).toMatchObject({ kind: "loading", cellId: "v2" })
    // The clock is PARKED at the verse top — no run-ahead to snap back from.
    expect(getQueueProgress().currentTime).toBe(3)
    // The source is HELD, not started without its partner.
    expect(sourceEl()!.paused).toBe(true)
    expect(dubEl("v2")!.paused).toBe(true)

    // Bytes arrive → the gate opens → both sides start as one.
    dubEl("v2")!.makeReady()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
    expect(sourceEl()!.paused).toBe(false)
    expect(dubEl("v2")!.paused).toBe(false)
    expect(getQueueProgress().currentTime).toBe(3)
  })

  it("pause during a gate cancels the pending start; resume re-arms it", async () => {
    const cells = [verse("v1", 0, 3), verse("v2", 3, 7, 5_000)]
    FakeAudio.deferSrc = dubDeferred("v2")
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    sourceEl()!.tick(3)
    await settle()
    await lineChangeWait()
    expect(getQueueState().kind).toBe("loading")

    pauseQueue()
    expect(getQueueState().kind).toBe("paused")
    dubEl("v2")!.makeReady()
    await settle()
    // The gate opened while paused: everything cued at the verse top, silent.
    expect(getQueueState().kind).toBe("paused")
    expect(sourceEl()!.paused).toBe(true)
    expect(dubEl("v2")!.paused).toBe(true)

    await resumeQueue()
    expect(getQueueState().kind).toBe("playing")
    expect(dubEl("v2")!.paused).toBe(false)
  })

  it("resume during a still-pending gate stays 'loading' (nothing to play yet)", async () => {
    const cells = [verse("v1", 0, 3), verse("v2", 3, 7, 5_000)]
    FakeAudio.deferSrc = dubDeferred("v2")
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    sourceEl()!.tick(3)
    await settle()

    pauseQueue()
    await resumeQueue()
    await expectSaysLoading()
    dubEl("v2")!.makeReady()
    await settle()
    expect(getQueueState().kind).toBe("playing")
  })

  // (Browser pass, Nov 12): a take that fails as its line opens is a failed
  // read — its line holds for it until the patience runs out, as a failed
  // download does — and only then opens with the original alone.
  it("a dub that FAILS to load holds its line for the patience, then opens the gate with the original alone", async () => {
    vi.useFakeTimers()
    try {
      const cells = [verse("v1", 0, 3), verse("v2", 3, 7, 5_000)]
      FakeAudio.deferSrc = dubDeferred("v2")
      setQueueTimingMode("audioFirst")
      startQueue(ctxFor(cells), 0)
      await vi.advanceTimersByTimeAsync(0)
      sourceEl()!.tick(3)
      await vi.advanceTimersByTimeAsync(0)
      await expectSaysLoading()

      dubEl("v2")!.failLoad()
      await vi.advanceTimersByTimeAsync(1000)
      expect(getQueueState().kind).toBe("loading")
      await vi.advanceTimersByTimeAsync(HOLD_PATIENCE_MS)
      expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
      expect(sourceEl()!.paused).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it("a gate that outlasts its patience starts what's ready", async () => {
    vi.useFakeTimers()
    try {
      const cells = [verse("v1", 0, 3), verse("v2", 3, 7, 5_000)]
      FakeAudio.deferSrc = dubDeferred("v2")
      setQueueTimingMode("audioFirst")
      startQueue(ctxFor(cells), 0)
      await vi.advanceTimersByTimeAsync(0)
      sourceEl()!.tick(3)
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(LINE_WAIT_MS)
      expect(getQueueState().kind).toBe("loading")

      await vi.advanceTimersByTimeAsync(6_100)
      expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
      expect(sourceEl()!.paused).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it("seeking away orphans a pending gate — the landing verse plays, the old one never fires", async () => {
    const cells = [verse("v1", 0, 3), verse("v2", 3, 7, 5_000), verse("v3", 7, 10, 2_000)]
    FakeAudio.deferSrc = dubDeferred("v2")
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    sourceEl()!.tick(3)
    await settle()
    await lineChangeWait()
    expect(getQueueState().kind).toBe("loading")
    const orphaned = dubEl("v2")!

    // Seek into v3 (programme second 8.5 = 1.5s into v3's slot at 7… v1=3s,
    // v2=max(4,5)=5s → v3 starts at 8).
    seekQueueToTime(8.5)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v3" })

    // The orphaned dub coming ready must not touch the transport.
    orphaned.makeReady()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v3" })
  })

  it("a dub that DIES mid-verse leaves the original to carry the rest", async () => {
    // v1: original 6s, dub 11s → the dub clocks the verse.
    const cells = [verse("v1", 0, 6, 11_000), verse("v2", 6, 9, 2_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v1" })

    // 2s in, the dub's stream dies. The original still has 4s of this verse.
    sourceEl()!.tick(2)
    dubEl("v1")!.tick(2)
    dubEl("v1")!.failLoad()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v1" })

    // …and the original's window end now advances the verse (clock fell back).
    sourceEl()!.tick(6)
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "v2" })
  })

  it("a MUTED dub still gates the start — positional unmute depends on it", async () => {
    const { setQueueAudibility } = await import("./play-queue")
    setQueueAudibility({ source: true, target: false })
    try {
      const cells = [verse("v1", 0, 3), verse("v2", 3, 7, 5_000)]
      FakeAudio.deferSrc = dubDeferred("v2")
      setQueueTimingMode("audioFirst")
      startQueue(ctxFor(cells), 0)
      await settle()
      sourceEl()!.tick(3)
      await settle()
      await lineChangeWait()
      // Muted or not, the verse waits for its dub so both start aligned.
      expect(getQueueState().kind).toBe("loading")
      dubEl("v2")!.makeReady()
      await settle()
      expect(getQueueState().kind).toBe("playing")
      expect(dubEl("v2")!.muted).toBe(true)
      expect(dubEl("v2")!.paused).toBe(false)
    } finally {
      setQueueAudibility({ source: true, target: true })
    }
  })

  it("skipForward during a gate lands cleanly on the next verse", async () => {
    const cells = [verse("v1", 0, 3), verse("v2", 3, 7, 5_000), verse("v3", 7, 10, 2_000)]
    FakeAudio.deferSrc = dubDeferred("v2")
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    sourceEl()!.tick(3)
    await settle()
    await lineChangeWait()
    expect(getQueueState().kind).toBe("loading")

    skipForward()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v3" })
  })

  it("a dub-only verse gates and then reports 'playing' on its own", async () => {
    const takeId = "audio-v1-1700000000-take.webm"
    const dubOnly = {
      id: "v1", fileId: "f1", medium: "media", startTime: 0, endTime: 4,
      selectedAudioId: takeId,
      attachments: { [takeId]: { type: "audio", url: "http://audio.test/v1.webm", durationMs: 5_000 } },
    } as unknown as CellData
    FakeAudio.deferSrc = dubDeferred("v1")
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor([dubOnly]), 0)
    await settle()
    await expectSaysLoading()

    dubEl("v1")!.makeReady()
    await settle()
    // No source onplay exists to flip the state — the gate must do it itself.
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v1" })
    expect(dubEl("v1")!.paused).toBe(false)
  })
})

// ── Fortify round: live-truth boundaries + transport hardening ──────────────
// Regression net for the adversarial-sweep findings: the programme (not
// values frozen into pool entries) is the ONE authority for verse boundaries,
// so mid-playback edits — trims, deleted takes, deleted verses — act on the
// truth; and the transport can never wedge in a silent "playing".

describe("audio-first fortify — live edits during playback", () => {
  it("trimming the PLAYING verse's dub applies immediately — no ghost tail, advance at the new end", async () => {
    // v1: original 4s, dub 12s (dub clocks). Trim the dub to 6s at t≈5.
    const cells = [verse("v1", 0, 4, 12_000), verse("v2", 4, 8, 3_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    sourceEl()!.tick(4) // original done; dub-solo tail
    dubEl("v1")!.tick(5)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v1" })

    const trimmed = [verse("v1", 0, 4, 12_000), verse("v2", 4, 8, 3_000)]
    const att = trimmed[0].attachments!["audio-v1-1700000000-take.webm"] as unknown as Record<string, number>
    att.trimEndMs = 6_000
    updateQueueCells(trimmed)

    // The next tick past the LIVE end (6s) must end the verse — the frozen
    // cue-time stop (12s) is no longer consulted.
    dubEl("v1")!.tick(6.1)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
  })

  it("deleting the PLAYING take silences it and moves on instead of wedging", async () => {
    const cells = [verse("v1", 0, 4, 12_000), verse("v2", 4, 8, 3_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    sourceEl()!.tick(4) // dub-solo tail — nothing else can carry the verse
    dubEl("v1")!.tick(5)

    const deleted = [verse("v1", 0, 4, 12_000), verse("v2", 4, 8, 3_000)]
    const att = deleted[0].attachments!["audio-v1-1700000000-take.webm"] as unknown as Record<string, unknown>
    att.isDeleted = true
    updateQueueCells(deleted)
    await settle()

    // The removed dub was the only sounding side → transport moved to v2
    // rather than sitting in silent "playing" forever.
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
    expect(dubEl("v2")!.paused).toBe(false)
  })

  it("deleting the PLAYING VERSE re-enters at the next surviving verse", async () => {
    const cells = [verse("v1", 0, 4, 5_000), verse("v2", 4, 8, 3_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "v1" })

    updateQueueCells([verse("v2", 4, 8, 3_000)]) // v1 gone entirely
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
  })

  it("deleting the LAST verse while it plays finishes cleanly (no dead-end 'playing')", async () => {
    const cells = [verse("v1", 0, 4, 5_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    updateQueueCells([])
    await settle()
    expect(getQueueState().kind).toBe("idle")
  })
})

describe("audio-first fortify — transport can never wedge", () => {
  const dubDeferred = (id: string) => (src: string) => src.includes(`/${id}.webm`)

  it("cue-paused verse resumed BEFORE the dub resolves parks as 'loading', then starts both", async () => {
    const cells = [verse("v1", 0, 3, 8_000)]
    FakeAudio.deferSrc = dubDeferred("v1")
    setQueueTimingMode("audioFirst")
    // Cue paused at the verse (no gate on this path — but the cue DID create
    // the dub element, cold), then resume immediately.
    startQueueAtTime(ctxFor(cells), 0.5, { play: false })
    await settle()
    expect(getQueueState().kind).toBe("paused")
    await resumeQueue()
    await settle()
    // The dub element exists but is UNREADY — resume must not report
    // "playing" with a clock that can't tick (the playhead would extrapolate
    // ahead and snap back on the first real tick). It re-enters the gate.
    await expectSaysLoading()
    dubEl("v1")?.makeReady()
    await settle()
    expect(getQueueState().kind).toBe("playing")
    expect(dubEl("v1")!.paused).toBe(false)
  })

  it("the gate's patience timer is SUSPENDED while paused — the dub survives a long pause", async () => {
    vi.useFakeTimers()
    try {
      const cells = [verse("v1", 0, 3), verse("v2", 3, 7, 5_000)]
      FakeAudio.deferSrc = dubDeferred("v2")
      setQueueTimingMode("audioFirst")
      startQueue(ctxFor(cells), 0)
      await vi.advanceTimersByTimeAsync(0)
      sourceEl()!.tick(3)
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(LINE_WAIT_MS)
      expect(getQueueState().kind).toBe("loading")

      pauseQueue() // user answers the door…
      await vi.advanceTimersByTimeAsync(30_000) // …for 30 seconds
      // The dub was NOT struck while nobody was listening.
      expect(dubEl("v2")).toBeDefined()

      await resumeQueue()
      await expectSaysLoading()
      dubEl("v2")!.makeReady()
      await vi.advanceTimersByTimeAsync(0)
      expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
      expect(dubEl("v2")!.paused).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it("resume after the only side died RETRIES it gated, then advances when the retry dies too", async () => {
    vi.useFakeTimers()
    try {
      // Dub-only verse whose dub load fails while paused.
      const takeId = "audio-v1-1700000000-take.webm"
      const dubOnly = {
        id: "v1", fileId: "f1", medium: "media", startTime: 0, endTime: 4,
        selectedAudioId: takeId,
        attachments: { [takeId]: { type: "audio", url: "http://audio.test/v1.webm", durationMs: 5_000 } },
      } as unknown as CellData
      const cells = [dubOnly, verse("v2", 4, 8, 3_000)]
      FakeAudio.deferSrc = dubDeferred("v1")
      setQueueTimingMode("audioFirst")
      startQueue(ctxFor(cells), 0)
      await vi.advanceTimersByTimeAsync(0)
      await expectSaysLoading()

      pauseQueue()
      dubEl("v1")!.failLoad() // the only side of the verse dies while paused
      await vi.advanceTimersByTimeAsync(0)
      await resumeQueue()
      await vi.advanceTimersByTimeAsync(0)
      // Resume re-enters through progPlaySlot: the dead dub is RE-CUED (a
      // user-driven retry with the gate's bounded patience) instead of the
      // verse being skipped on a possibly-transient failure. Honest state.
      expect(getQueueState()).toMatchObject({ cellId: "v1" })
      await expectSaysLoading()

      // The retry dies too — its line holds for it the patience (browser pass,
      // Nov 12: a failed read), and then the verse has nothing left: on.
      dubEl("v1")!.failLoad()
      await vi.advanceTimersByTimeAsync(1000)
      expect(getQueueState()).toMatchObject({ cellId: "v1" })
      await vi.advanceTimersByTimeAsync(HOLD_PATIENCE_MS)
      expect(getQueueState()).toMatchObject({ cellId: "v2" })
    } finally {
      vi.useRealTimers()
    }
  })

  it("seeking past the programme end lands at the END, not a full last-verse replay", async () => {
    const cells = [verse("v1", 0, 3, 2_000), verse("v2", 3, 7, 3_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    seekQueueToTime(999)
    await settle()
    // The bug was replaying v2 from its TOP (programme second 3). Landing at
    // the final moment may legitimately play the verse's last instant — what
    // must never happen is a rewind to the verse start.
    // AQU-2204: each verse as long as its take, so the programme is 2 + 3 s.
    expect(getQueueProgress().currentTime).toBeGreaterThan(4.9)
  })
})

describe("audio-first fortify — plain content falls back to the dubbing path", () => {
  it("a TEXT cell in an audioFirst project still plays (single-line play button)", async () => {
    const textCell = {
      id: "t1", fileId: "f1", medium: "text",
      selectedGeneratedVoiceAudioId: "gen-1",
      attachments: { "gen-1": { type: "audio", url: "http://audio.test/gen-1.wav" } },
    } as unknown as CellData
    setQueueTimingMode("audioFirst")
    startQueue({ ...ctxFor([textCell]), snapshot: true }, 0)
    await settle()
    // The empty programme fell through to the plain path — audio plays.
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "t1" })
  })

  it("a snapshot context survives updateQueueCells — single-line play never marches on", async () => {
    const textCell = {
      id: "t1", fileId: "f1", medium: "text",
      selectedGeneratedVoiceAudioId: "gen-1",
      attachments: { "gen-1": { type: "audio", url: "http://audio.test/gen-1.wav" } },
    } as unknown as CellData
    const fullFile = [
      textCell,
      { id: "t2", fileId: "f1", medium: "text", selectedGeneratedVoiceAudioId: "gen-2",
        attachments: { "gen-2": { type: "audio", url: "http://audio.test/gen-2.wav" } } } as unknown as CellData,
    ]
    setQueueTimingMode("dubbing")
    startQueue({ ...ctxFor([textCell]), snapshot: true }, 0)
    await settle()
    updateQueueCells(fullFile) // the bar's keep-fresh effect fires
    // The one-cell snapshot was NOT clobbered: ending the clip ends playback.
    const el = [...FakeAudio.instances].reverse().find((a) => a.src.includes("gen-1"))!
    el.ended = true
    el.onended?.()
    await settle()
    expect(getQueueState().kind).toBe("idle")
  })
})

// ── Pre-merge round: seek-free automatic advance ────────────────────────────
// During continuous playback the engine never seeks — a contiguous boundary
// leaves a playing source element completely alone ("continue") or bare-
// play()s a parked one ("wake"). Seeks remain for explicit navigation,
// non-contiguous windows, and cold dub cueing. FakeAudio's seekLog is the
// instrument: every engine write to currentTime is recorded.


describe("audio-first seamless advance (no seeks in continuous playback)", () => {
  it("a source-clocked contiguous boundary touches the element NOT AT ALL", async () => {
    // No dubs anywhere: the source plays straight through both verses.
    const cells = [verse("v1", 0, 6), verse("v2", 6, 16)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    const el = sourceEl()!
    expect(el.paused).toBe(false)
    const seeksBefore = el.seekLog.length
    const pausesBefore = el.pauseCount

    el.tick(6.05) // ≤60ms poll overshoot past the boundary
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
    expect(el.seekLog.length).toBe(seeksBefore)
    expect(el.pauseCount).toBe(pausesBefore)
    expect(el.paused).toBe(false)
    // Progress landed at the overshoot — continuous, no snap-back.
    expect(getQueueProgress().currentTime).toBeCloseTo(6.05, 6)
  })

  it("the accepted overshoot becomes the dub's JOIN OFFSET", async () => {
    // v1 has no dub; v2 does. Crossing at 6.2 means v2's dub joins 0.2 in.
    const cells = [verse("v1", 0, 6), verse("v2", 6, 16, 8_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    const el = sourceEl()!
    const seeksBefore = el.seekLog.length

    el.tick(6.2)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
    expect(el.seekLog.length).toBe(seeksBefore) // source: still zero seeks
    // The dub is a COLD element — positioning it is allowed, and it must
    // land at the join offset, not the verse top (no double-audio there).
    expect(dubEl("v2")!.currentTime).toBeCloseTo(0.2, 6)
    expect(dubEl("v2")!.paused).toBe(false)
  })

  it("a cold dub parks the source IN PLACE (pause, never seek) and resumes seek-free", async () => {
    FakeAudio.deferSrc = (src) => src.includes("/v2.webm")
    const cells = [verse("v1", 0, 6), verse("v2", 6, 16, 8_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    const el = sourceEl()!
    const seeksBefore = el.seekLog.length

    el.tick(6.05)
    await settle()

    await lineChangeWait()
    // Honest park: the dub is still crossing the network.
    expect(getQueueState().kind).toBe("loading")
    expect(el.paused).toBe(true)
    expect(el.seekLog.length).toBe(seeksBefore)
    expect(el.currentTime).toBeCloseTo(6.05, 6) // frozen where it was

    dubEl("v2")!.makeReady()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
    expect(el.paused).toBe(false)
    expect(el.seekLog.length).toBe(seeksBefore) // resume was a bare play()
    // (Stage 3: its player opened cold with its line — a join this small, the
    // boundary's 50 ms, is not sought.)
    expect(dubEl("v2")!.currentTime).toBeLessThanOrEqual(0.05)
  })

  it("explicit navigation still seeks (skip mid-verse)", async () => {
    const cells = [verse("v1", 0, 6), verse("v2", 6, 16)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    const el = sourceEl()!
    el.tick(2) // mid-verse
    const seeksBefore = el.seekLog.length

    skipForward()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
    // A user's skip is a jump — the element must be repositioned.
    expect(el.seekLog.length).toBeGreaterThan(seeksBefore)
    expect(el.seekLog[el.seekLog.length - 1]).toBe(6)
  })

  it("a NON-contiguous boundary (legacy gap-y import) still cues with a seek", async () => {
    // v1 ends at 5, v2 begins at 6 — a 1s hole in the file.
    const cells = [verse("v1", 0, 5), verse("v2", 6, 16)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    const el = sourceEl()!
    const seeksBefore = el.seekLog.length

    el.tick(5.01) // the line change noticed on time (within the timer slack)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
    // Playing on from 5.01 would sound the hole — the engine must seek to 6.
    // (Review 2, Nov 9): on the original's other player, made ready there
    // while v1 played and started for v2; the one that played v1 stops.
    const next = sourceEl()!
    expect(next).not.toBe(el)
    expect(next.seekLog[next.seekLog.length - 1]).toBe(6)
    expect(next.paused).toBe(false)
    expect(el.paused).toBe(true)
    void seeksBefore
  })
})

describe("audio-first transport — video-less subtitle import (AQU-1704)", () => {
  /** A text cue (SRT/VTT line) with a take of its own and no source clip. */
  function cue(id: string, startTime: number, endTime: number, takeMs: number): CellData {
    const takeId = `audio-${id}-1700000000-take.webm`
    return {
      id,
      fileId: "f1",
      original: "line",
      translated: "",
      medium: "text",
      startTime,
      endTime,
      selectedAudioId: takeId,
      attachments: {
        [takeId]: { type: "audio", url: `http://audio.test/${id}.webm`, durationMs: takeMs },
      },
    } as unknown as CellData
  }

  it("lays the takes back to back on the programme clock, not at the cue times", async () => {
    // Cues 0-3, 3-6, 6-9 s; takes 1 s, 5 s, 2 s.
    const cells = [cue("c1", 0, 3, 1_000), cue("c2", 3, 6, 5_000), cue("c3", 6, 9, 2_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()

    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "c1" })
    expect(getQueueProgress().duration).toBe(1 + 5 + 2)

    // The 1 s take ends the verse: c2 starts at once, no wait until 3 s.
    dubEl("c1")!.tick(1)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "c2" })
    expect(getQueueProgress().currentTime).toBeCloseTo(1, 2) // (on the clock, which runs)

    // The 5 s take is not cut off at the cue's 3 s.
    dubEl("c2")!.tick(3)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "c2" })
    dubEl("c2")!.tick(5)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "c3" })
    // (On the clock, which runs: the stand-in's player is a few ms late, and
    // the line change is noticed there.)
    expect(getQueueProgress().currentTime).toBeGreaterThanOrEqual(6)
    expect(getQueueProgress().currentTime).toBeLessThan(6.01)
  })

  // AQU-1747. The takes played back to back correctly (the test above) while
  // the timeline's playhead sat on 0:00, because the only thing the queue said
  // about its clock was `queueClockIsFileTime` — true solely for an imported
  // source recording, which a video-less subtitle file does not have. So the
  // transport now says outright when its position is a PROGRAMME second, and
  // these pin the three answers a consumer may act on.
  it("publishes `programmeClock` while the programme is the transport", async () => {
    const cells = [cue("c1", 0, 3, 1_000), cue("c2", 3, 6, 5_000), cue("c3", 6, 9, 2_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()

    expect(getQueueProgress().programmeClock).toBe(true)
    // …and it stays true across a verse boundary and a pause — every position
    // the playhead would paint, not just the first one.
    dubEl("c1")!.tick(1)
    await settle()
    expect(getQueueProgress().programmeClock).toBe(true)
    pauseQueue()
    expect(getQueueProgress().programmeClock).toBe(true)
  })

  it("does NOT claim the programme clock for a one-cell 'play just this line'", async () => {
    // The guard that keeps the per-take regression from returning by another
    // route: a snapshot context builds a ONE-slot programme starting at 0, so a
    // consumer that painted it would yank a file-wide playhead to the left edge
    // while the take sounding is the one at 6-9 s.
    const cells = [cue("c1", 0, 3, 1_000), cue("c2", 3, 6, 5_000), cue("c3", 6, 9, 2_000)]
    setQueueTimingMode("audioFirst")
    startQueue({ ...ctxFor([cells[2]]), snapshot: true }, 0)
    await settle()

    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "c3" })
    expect(getQueueProgress().currentTime).toBe(0) // the slot's own clock
    expect(getQueueProgress().programmeClock).toBe(false)
  })

  it("does NOT claim the programme clock in dubbing mode", async () => {
    const cells = [cue("c1", 0, 3, 1_000), cue("c2", 3, 6, 5_000)]
    setQueueTimingMode("dubbing")
    startQueue(ctxFor(cells), 0)
    await settle()

    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "c1" })
    expect(getQueueProgress().programmeClock).toBe(false)
  })
})

// AQU-2204 (Sam, Oct 26): a file with NO times at all (an audio Bible book)
// following its recordings plays its recorded lines back to back, in order,
// and steps over the stand-ins (lines nobody has recorded yet).
describe("audio-first transport — a file with no times (AQU-2204)", () => {
  const bookLine = (id: string, takeMs?: number): CellData => {
    const takeId = `audio-${id}-1700000000-take.webm`
    return {
      id,
      fileId: "f1",
      original: `${id} words`,
      translated: "",
      medium: "text",
      ...(takeMs != null ? { selectedAudioId: takeId } : {}),
      attachments:
        takeMs != null ? { [takeId]: { type: "audio", url: `http://audio.test/${id}.webm`, durationMs: takeMs } } : {},
    } as unknown as CellData
  }

  it("lays the book out at the recordings' lengths plus the stand-ins, and starts on the first recorded line", async () => {
    // b1 recorded 2s, b2 not recorded (a stand-in: "b2 words" = 8 chars → the 1.5s floor), b3 recorded 3s.
    const cells = [bookLine("b1", 2_000), bookLine("b2"), bookLine("b3", 3_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    expect(getQueueProgress().duration).toBeCloseTo(2 + 1.5 + 3, 5)
    expect(getQueueState()).toMatchObject({ cellId: "b1" })
    expect(dubEl("b1")).toBeDefined()
  })

  it("keeps the plain line-by-line path when a take's length was never measured", async () => {
    const unmeasured = {
      id: "t1", fileId: "f1", medium: "text",
      selectedGeneratedVoiceAudioId: "gen-1",
      attachments: { "gen-1": { type: "audio", url: "http://audio.test/gen-1.wav" } },
    } as unknown as CellData
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor([unmeasured, bookLine("b2", 2_000)]), 0)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "t1" })
  })
})

// AQU-2204 (Sam, Oct 26): following the recordings, a pause someone left
// before a take is waited out — the timeline draws it inside the line.
describe("audio-first transport — a pause before the take (AQU-2204)", () => {
  it("waits out the pause in silence, then plays the take from its start", async () => {
    const takeId = "audio-v1-1700000000-take.webm"
    const paused = {
      id: "v1", fileId: "f1", medium: "media", startTime: 0, endTime: 4,
      selectedAudioId: takeId,
      attachments: { [takeId]: { type: "audio", url: "http://audio.test/v1.webm", durationMs: 2_000, targetOffsetMs: 300 } },
    } as unknown as CellData
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor([paused]), 0)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v1" })
    expect(dubEl("v1")?.paused ?? true).toBe(true)

    await new Promise((r) => setTimeout(r, 450))
    await settle()
    expect(dubEl("v1")!.paused).toBe(false)
    expect(getQueueProgress().currentTime).toBeGreaterThanOrEqual(0.29)
  })
})

// AQU-2253 (Sam, Oct 29): following the recordings on a file with a film, the
// film's own sound plays straight through with its picture, so the programme
// must not ALSO voice the original line by line — that would be the same
// speech twice, out of step. The original still clocks its verses (silently),
// so nothing about the layout or the hand-on changes.
describe("audio-first transport — the film voices the original (AQU-2253)", () => {
  it("the original plays muted while the film carries the sound, and its verse still runs", async () => {
    const { setProgrammeSourceVoicedByFilm } = await import("./play-queue")
    setProgrammeSourceVoicedByFilm(true)
    try {
      const cells = [verse("v1", 0, 6, 11_000), verse("v2", 6, 16, 4_000)]
      setQueueTimingMode("audioFirst")
      startQueue(ctxFor(cells), 0)
      await settle()
      expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v1" })
      expect(sourceEl()!.paused).toBe(false)
      expect(sourceEl()!.muted).toBe(true)
      expect(dubEl("v1")!.muted).toBe(false)
    } finally {
      setProgrammeSourceVoicedByFilm(false)
    }
  })

  it("turning it on mid-play silences the original at once; off gives it back", async () => {
    const { setProgrammeSourceVoicedByFilm } = await import("./play-queue")
    const cells = [verse("v1", 0, 6, 11_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    expect(sourceEl()!.muted).toBe(false)
    setProgrammeSourceVoicedByFilm(true)
    expect(sourceEl()!.muted).toBe(true)
    setProgrammeSourceVoicedByFilm(false)
    expect(sourceEl()!.muted).toBe(false)
  })

  it("following the source the recording stays the sound (the picture is the silent one)", async () => {
    const { setProgrammeSourceVoicedByFilm } = await import("./play-queue")
    setProgrammeSourceVoicedByFilm(true)
    try {
      const cells = [verse("v1", 0, 6, 11_000)]
      setQueueTimingMode("dubbing")
      startQueue(ctxFor(cells), 0)
      await settle()
      expect(sourceEl()!.muted).toBe(false)
    } finally {
      setProgrammeSourceVoicedByFilm(false)
    }
  })
})

// Sam, Nov 27: with Split into milestones on, the milestone is laid out from
// where it starts on the film's clock (`setQueueProgrammeOrigin`), so the
// clock and the bar read film time, and the bar's span starts there.
describe("audio-first transport — a milestone laid out from its place in the film", () => {
  afterEach(() => setQueueProgrammeOrigin(0))

  it("starts the clock at the milestone's start and the bar covers its window", async () => {
    const cells = [verse("v3", 750, 756, 11_000), verse("v4", 756, 766, 4_000)]
    setQueueTimingMode("audioFirst")
    setQueueProgrammeOrigin(750)
    startQueue(ctxFor(cells), 0)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v3" })
    expect(getQueueProgress().currentTime).toBeCloseTo(750, 6)
    expect(getQueueProgress().startSec).toBe(750)
    expect(getQueueProgress().duration).toBe(750 + 11 + 4)
    dubEl("v3")!.tick(8)
    expect(getQueueProgress().currentTime).toBeCloseTo(758, 2) // (on the clock, which runs)
  })

  it("a run of chosen lines inside it plays each where it sits on the film's clock", async () => {
    const cells = [verse("v3", 750, 756, 11_000), verse("v4", 756, 766, 4_000), verse("v5", 766, 770, 3_000)]
    setQueueTimingMode("audioFirst")
    setQueueProgrammeOrigin(750)
    startQueue({ ...ctxFor(cells), only: new Set(["v3", "v5"]) }, 0)
    await settle()
    expect(getQueueProgress().currentTime).toBeCloseTo(750, 6)
    dubEl("v3")!.tick(11)
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "v5" })
    // v5 sits after v4 (11 s + 4 s from the window's start), not right after v3.
    expect(getQueueProgress().currentTime).toBeCloseTo(765, 6)
  })

  it("a start from 0:00 (Space with nothing chosen) begins the milestone's first line, not its last", async () => {
    const cells = [verse("v3", 750, 756, 11_000), verse("v4", 756, 766, 4_000)]
    setQueueTimingMode("audioFirst")
    setQueueProgrammeOrigin(750)
    startQueueAtTime(ctxFor(cells), 0, { play: true })
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v3" })
    expect(getQueueProgress().currentTime).toBeCloseTo(750, 6)
  })

  it("the bar's window start goes when the queue stops, so a later run is not drawn from it", async () => {
    const cells = [verse("v3", 750, 756, 11_000)]
    setQueueTimingMode("audioFirst")
    setQueueProgrammeOrigin(750)
    startQueue(ctxFor(cells), 0)
    await settle()
    expect(getQueueProgress().startSec).toBe(750)
    stopQueue()
    expect(getQueueProgress().startSec).toBeUndefined()
  })

  it("the whole file is laid out from 0:00, with no span start", async () => {
    const cells = [verse("v1", 0, 6, 11_000)]
    setQueueTimingMode("audioFirst")
    startQueue(ctxFor(cells), 0)
    await settle()
    expect(getQueueProgress().currentTime).toBeCloseTo(0, 6)
    expect(getQueueProgress().startSec).toBeUndefined()
  })
})
