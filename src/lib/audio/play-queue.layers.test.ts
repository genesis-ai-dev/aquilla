// AQU-2252 (Sam, Oct 28, option A): following the recordings, a take on an
// added track is a LAYER, and it PLAYS — from its own start, for its own
// length, mixed with its line, still ringing when the next line starts, and
// silenced by its track's mute. (Sam, Oct 29: that is now a track MADE a
// layer — every track sets its lines' lengths by default — so these make
// Track 1 one; play-queue.track-lengths.test.ts has the default.)
//
// Before this the programme transport cued only each line's main take and its
// source: every added track was silent while the file followed its
// recordings.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  getDubDebugSnapshot,
  getQueueState,
  pauseQueue,
  resumeQueue,
  setQueueAudibility,
  setQueueLayerTrackSlots,
  setQueueTargetSlots,
  setQueueTimingMode,
  skipBack,
  skipForward,
  startQueue,
  startQueueAtTime,
  stopQueue,
  type PlayContext,
} from "./play-queue"
import type { CellData } from "@/hooks/useCells"
import { advanceQueueAudioClock, withQueueAudioContext } from "./__fixtures__/queue-audio-context"

// AQU-2501 (review, Nov 9), finding 9: with an audio context, as in the app.
withQueueAudioContext()

class FakeAudio {
  static instances: FakeAudio[] = []
  /** Sources matching this construct UNREADY until `makeReady()`. */
  static deferSrc: (src: string) => boolean = () => false
  private _t = 0
  get currentTime(): number {
    return this._t
  }
  set currentTime(v: number) {
    this._t = v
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
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  ontimeupdate: (() => void) | null = null
  onloadedmetadata: (() => void) | null = null
  oncanplay: (() => void) | null = null
  onplay: (() => void) | null = null
  onplaying: (() => void) | null = null
  onpause: (() => void) | null = null
  private pendingPlays: (() => void)[] = []
  private deferred: boolean
  constructor(src: string) {
    this.src = src
    this.deferred = FakeAudio.deferSrc(src)
    if (this.deferred) this.readyState = 0
    FakeAudio.instances.push(this)
    if (!this.deferred) queueMicrotask(() => this.onloadedmetadata?.())
  }
  async play(): Promise<void> {
    if (this.deferred) await new Promise<void>((res) => this.pendingPlays.push(res))
    this.paused = false
    this.onplay?.()
  }
  pause(): void {
    if (this.paused) return
    this.paused = true
    this.onpause?.()
  }
  makeReady(): void {
    if (!this.deferred) return
    this.deferred = false
    this.readyState = 4
    this.onloadedmetadata?.()
    this.oncanplay?.()
    for (const fn of [...(this.listeners.get("canplay") ?? [])]) fn()
    for (const res of this.pendingPlays.splice(0)) res()
  }
  /** A timeupdate tick at clip second `t` — playback, not a seek. */
  tick(t: number): void {
    this._t = t
    this.ontimeupdate?.()
  }
  private listeners = new Map<string, Set<() => void>>()
  addEventListener(type: string, fn: () => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(fn)
    if (!this.deferred && (type === "canplay" || type === "seeked")) queueMicrotask(fn)
  }
  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn)
  }
}

const settle = async (): Promise<void> => {
  for (let r = 0; r < 3; r++) {
    for (let i = 0; i < 8; i++) await Promise.resolve()
    await new Promise((res) => setTimeout(res, 0))
  }
}

const TRACK = "trk-1"

type Take = { durationMs: number; trimStartMs?: number; trimEndMs?: number; targetOffsetMs?: number }

/** A line of a book with no times: a main take and maybe a Track 1 take. */
function line(id: string, mainMs: number | null, layer?: Take, over: Partial<CellData> = {}): CellData {
  const mainId = `audio-${id}-1700000000-main.webm`
  const layerId = `audio-${id}-1700000500-layer.webm`
  return {
    id, fileId: "f1", original: `${id} words`, translated: "", medium: "text",
    ...(mainMs != null ? { selectedAudioId: mainId } : {}),
    ...(layer ? { selectedBySlot: { [TRACK]: layerId } } : {}),
    attachments: {
      ...(mainMs != null ? { [mainId]: { type: "audio", url: `http://audio.test/${id}.webm`, slot: "recording", durationMs: mainMs } } : {}),
      ...(layer ? { [layerId]: { type: "audio", url: `http://audio.test/${id}-layer.webm`, slot: TRACK, ...layer } } : {}),
    },
    ...over,
  } as unknown as CellData
}

/**
 * b1: 0–2 s. b2: 2–4 s, with a Track 1 take of 3 s trimmed to 0.5–3.0 whose
 * sample zero is placed on b2's start — so it sounds 2.5–5.0 s, running a
 * second over b3. b3: 4–6 s.
 */
const LAYER: Take = { durationMs: 3000, trimStartMs: 500, trimEndMs: 3000, targetOffsetMs: 0 }
const book = (over: Partial<CellData> = {}) => [line("b1", 2000), line("b2", 2000, LAYER, over), line("b3", 2000)]

const ctxFor = (cells: CellData[]): PlayContext => ({
  cells,
  projectId: "p1",
  session: { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"],
})

const el = (name: string): FakeAudio | undefined =>
  [...FakeAudio.instances].reverse().find((a) => a.src === `http://audio.test/${name}.webm`)

/** AQU-2501 (review, Nov 9), findings 2 and 9: the line's own take, told to
 *  play, really sounds (its player moves on): the programme's clock, held for
 *  it, runs, and what waited for it (the layers due with it) starts. */
async function sounds(name: string): Promise<void> {
  const a = el(name)!
  a.tick(a.currentTime + 0.001)
  await settle()
}
const layerEntries = () => getDubDebugSnapshot().pool.filter((e) => e.slot === TRACK)
/** AQU-2501 (stage 3): a line's take plays on to clip second `t` — the audio
 *  clock, which keeps the programme's time (nothing follows a player), with it
 *  (and the few ms each start is anchored ahead by). */
function playTo(a: FakeAudio, t: number): void {
  advanceQueueAudioClock(t - a.currentTime + 0.01)
  a.tick(t)
}

beforeEach(() => {
  FakeAudio.instances = []
  FakeAudio.deferSrc = () => false
  vi.stubGlobal("Audio", FakeAudio)
  setQueueTargetSlots(["recording", TRACK])
  setQueueLayerTrackSlots([TRACK])
  setQueueAudibility({ source: true, target: true })
  setQueueTimingMode("audioFirst")
})

afterEach(() => {
  stopQueue()
  setQueueTimingMode("dubbing")
  setQueueTargetSlots(["recording"])
  setQueueLayerTrackSlots([])
  vi.unstubAllGlobals()
})

describe("following the recordings, a take on an added track plays (AQU-2252)", () => {
  it("sounds from its own start, mixed with its line", async () => {
    startQueue(ctxFor(book()), 1)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
    expect(el("b2")!.paused).toBe(false)
    // Its start is half a second into b2: nothing sounding yet (it may be
    // made ready ahead of its turn, parked, like a line's next take).
    expect(layerEntries()).toHaveLength(0)
    expect(el("b2-layer")?.paused ?? true).toBe(true)

    playTo(el("b2")!, 1) // programme 3.0 s
    await settle()
    const layer = el("b2-layer")!
    expect(layerEntries()).toHaveLength(1)
    expect(layer.paused).toBe(false)
    // Joined half a second past its audible start, on its own clip's clock.
    expect(layer.currentTime).toBeCloseTo(1, 1)
    // And the line's own take plays on beside it.
    expect(el("b2")!.paused).toBe(false)
  })

  it("keeps ringing when the next line starts, and stops at its own end", async () => {
    startQueue(ctxFor(book()), 1)
    await settle()
    playTo(el("b2")!, 1)
    await settle()
    const layer = el("b2-layer")!

    playTo(el("b2")!, 2) // b2's take is over — on to b3
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b3" })
    expect(layer.paused).toBe(false)
    expect(layerEntries()).toHaveLength(1)

    layer.tick(3) // its trim end: stopped now, not on a later beat
    expect(layerEntries()).toHaveLength(0)
    // The programme is at 5.0 s then, so b3's take is a second in. Say so (the
    // audio clock with it): a layer stopped at its tail while the programme
    // still reads it as due (one clock ticked, the other not) is fired again
    // by the next 60 ms boundary beat, with a second of it left — which a
    // loaded CI runner saw whenever that beat landed inside settle().
    playTo(el("b3")!, 1)
    await settle()
    expect(layerEntries()).toHaveLength(0)
    expect(el("b3")!.paused).toBe(false)
  })

  it("a seek into the middle of it, on the next line, joins it there", async () => {
    startQueueAtTime(ctxFor(book()), 4.5)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b3" })
    await sounds("b3")
    const layer = el("b2-layer")!
    expect(layer.paused).toBe(false)
    // 2 s after its audible start at 2.5 s, past its 0.5 s head trim.
    expect(layer.currentTime).toBeCloseTo(2.5, 2)
  })

  it("is silenced by its own track's mute, and the line's take is not", async () => {
    startQueueAtTime(ctxFor(book()), 3)
    await settle()
    await sounds("b2")
    setQueueAudibility({ source: true, target: true, bySlot: { [TRACK]: false } })
    expect(el("b2-layer")!.muted).toBe(true)
    expect(el("b2")!.muted).toBe(false)
  })

  it("pauses and resumes with the transport", async () => {
    startQueueAtTime(ctxFor(book()), 3)
    await settle()
    await sounds("b2")
    const layer = el("b2-layer")!
    pauseQueue()
    expect(layer.paused).toBe(true)
    await resumeQueue()
    await settle()
    expect(layer.paused).toBe(false)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
  })

  it("waits for its line's take to be ready, like every side does", async () => {
    // b3's take is still crossing the network when we land on it.
    FakeAudio.deferSrc = (src) => src.endsWith("/b3.webm")
    startQueueAtTime(ctxFor(book()), 4.5)
    await settle()
    // (AQU-2501, stage 2: it says "loading" once the wait has lasted the one
    // quarter second; meanwhile it names the line it waits for.)
    expect(getQueueState()).toMatchObject({ cellId: "b3" })
    expect(el("b2-layer")?.paused ?? true).toBe(true)

    el("b3")!.makeReady()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b3" })
    await sounds("b3")
    expect(el("b2-layer")!.paused).toBe(false)
  })

  it("a hidden line's layer never sounds", async () => {
    startQueueAtTime(ctxFor(book({ hidden: true } as Partial<CellData>)), 4.5)
    await settle()
    expect(el("b2-layer")).toBeUndefined()
    expect(layerEntries()).toHaveLength(0)
  })

  it("a line nobody has recorded on the main track still plays its layer", async () => {
    // b2 has no main take: it lasts its stand-in, and its layer sounds in it.
    const cells = [line("b1", 2000), line("b2", null, { durationMs: 1000, targetOffsetMs: 0 }), line("b3", 2000)]
    startQueue(ctxFor(cells), 0)
    await settle()
    el("b1")!.tick(2)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
    expect(el("b2-layer")!.paused).toBe(false)
  })
})

// AQU-2432 (review, Nov 9): a line whose ROOM was closed to nothing (the next
// take dragged earlier against it) has no time to play, so it is never a stop
// for Next or Previous and never the line playing — whatever sounds under it.
// A music clip running across it used to make it a line "held under a layer".
describe("a line with no room, under a layer (AQU-2432)", () => {
  // a: 2 s, with a 20 s music clip on its start · b: no take, no room · c: 2 s.
  const scored = () => [
    line("a", 2000, { durationMs: 20_000, targetOffsetMs: 0 }),
    line("b", null, undefined, { recordingsRoomMs: 0 } as Partial<CellData>),
    line("c", 2000),
  ]

  it("Next from the line before goes straight to the line after, and Previous straight back", async () => {
    startQueue(ctxFor(scored()), 0)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "a" })
    skipForward()
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "c" })
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "a" })
  })

  it("Play all: it is never the line playing, not even for an instant", async () => {
    const playing: string[] = []
    startQueue(ctxFor(scored()), 0)
    await settle()
    el("a")!.tick(2)
    for (let i = 0; i < 12; i++) {
      await Promise.resolve()
      const s = getQueueState()
      if (s.kind !== "idle" && "cellId" in s && s.cellId) playing.push(s.cellId)
    }
    await settle()
    expect(playing).not.toContain("b")
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "c" })
    expect(el("a-layer")!.paused).toBe(false)
  })
})
