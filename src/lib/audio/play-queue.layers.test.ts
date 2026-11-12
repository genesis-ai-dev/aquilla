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
//
// AQU-2501 (stage 3): on the memory path, where the app's takes play — the
// stand-in context decodes them and plays them as buffers, on the one audio
// clock, which the tests move. Every check reads where a buffer was told to
// start on that clock, and from where in its clip.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/** Each clip's length in seconds, by line (a layer's line is `<line>x`). */
const lengths = vi.hoisted(() => new Map<string, number>())
/** Lines whose take's download is held until let through (a slow link). */
const held = vi.hoisted(() => ({ lines: new Set<string>(), waiting: new Map<string, () => void>() }))
const lineOf = (s: string): string => /audio-([a-z0-9]+)-/.exec(s)?.[1] ?? ""

vi.mock("./upload", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getCellAudioStreamUrl: async () => null,
  probeCellAudioPresent: async () => "present",
  fetchCellAudio: async (args: { audioId: string }) => {
    const line = /audio-([a-z0-9]+)-/.exec(args.audioId)?.[1] ?? ""
    if (held.lines.has(line)) await new Promise<void>((resolve) => held.waiting.set(line, resolve))
    return new TextEncoder().encode(args.audioId)
  },
}))
vi.mock("./bytes-cache", () => ({
  audioCacheGet: async () => null,
  audioCacheGetRange: async () => null,
  audioCacheHas: async () => false,
  audioCachePut: async () => {},
}))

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
import { advanceQueueAudioClock, heardQueueSources, queueAudioNow, queueSources, withQueueAudioContext } from "./__fixtures__/queue-audio-context"
import { EDGE_FADE_SEC } from "./mixer"

withQueueAudioContext({
  decode: (bytes) => {
    const line = lineOf(new TextDecoder().decode(bytes))
    return { duration: lengths.get(line) ?? 2, line }
  },
})

/** Time on: the audio clock by `sec`, in steps; then a boundary beat (60 ms)
 *  comes round. (The audio clock moves faster than real time here, as under a
 *  busy page: what timers aimed at, the beat catches up with.) */
async function run(sec: number): Promise<void> {
  for (let left = sec; left > 1e-9; left -= 0.05) {
    advanceQueueAudioClock(Math.min(0.05, left))
    await new Promise((r) => setTimeout(r, 2))
  }
  await new Promise((r) => setTimeout(r, 70))
  await settle()
}
const settle = async (): Promise<void> => {
  for (let r = 0; r < 4; r++) {
    for (let i = 0; i < 8; i++) await Promise.resolve()
    await new Promise((res) => setTimeout(res, 0))
  }
}
/** Until line `id` opens: its take decoded and started from memory. */
async function opened(id: string): Promise<void> {
  for (let i = 0; i < 60 && heardQueueSources(id).length === 0; i++) await settle()
}

const TRACK = "trk-1"

type Take = { durationMs: number; trimStartMs?: number; trimEndMs?: number; targetOffsetMs?: number }

function line(id: string, mainMs: number | null, layer?: Take, over: Partial<CellData> = {}): CellData {
  const mainId = `audio-${id}-1700000000-main.wav`
  const layerId = `audio-${id}x-1700000500-layer.wav`
  if (mainMs != null) lengths.set(id, mainMs / 1000)
  if (layer) lengths.set(`${id}x`, layer.durationMs / 1000)
  return {
    id, fileId: "f1", original: `${id} words`, translated: "", medium: "text",
    ...(mainMs != null ? { selectedAudioId: mainId } : {}),
    ...(layer ? { selectedBySlot: { [TRACK]: layerId } } : {}),
    attachments: {
      ...(mainMs != null ? { [mainId]: { type: "audio", url: `frontier-audio://${mainId}`, slot: "recording", durationMs: mainMs } } : {}),
      ...(layer ? { [layerId]: { type: "audio", url: `frontier-audio://${layerId}`, slot: TRACK, ...layer } } : {}),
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

const layerEntries = () => getDubDebugSnapshot().pool.filter((e) => e.slot === TRACK)
/** Programme second zero on the audio clock, from a line's own take whose line starts at `lineSec`. */
const zeroFrom = (id: string, lineSec: number) => {
  const s = heardQueueSources(id)[0]!.started!
  return s.when - (lineSec + s.offset)
}
/** Is the buffer `s` sounding on the audio clock now? */
const soundingNow = (s: (typeof queueSources)[number]) => {
  const now = queueAudioNow()
  return now >= s.started!.when && now < Math.min(s.started!.when + s.started!.duration, s.stopsAt ?? Infinity)
}

beforeEach(() => {
  lengths.clear()
  held.lines.clear()
  held.waiting.clear()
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
})

describe("following the recordings, a take on an added track plays (AQU-2252)", () => {
  it("sounds from its own start, mixed with its line, in step with it on the one clock", async () => {
    startQueue(ctxFor(book()), 1)
    await opened("b2")
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
    // Its start is half a second into b2: nothing of it sounding yet.
    expect(heardQueueSources("b2x").filter(soundingNow)).toEqual([])
    await run(1) // programme 3.0 s
    const zero = zeroFrom("b2", 2)
    const layer = heardQueueSources("b2x")
    expect(layer).toHaveLength(1)
    expect(soundingNow(layer[0])).toBe(true)
    // Where it sits on the clock: its clip's second `offset` at programme
    // 2.5 + (offset − 0.5) — from its trim start, on its own place.
    const { when, offset } = layer[0].started!
    expect(offset).toBeGreaterThanOrEqual(0.5)
    expect(when - zero).toBeCloseTo(2.5 + (offset - 0.5), 3)
    // And the line's own take plays on beside it.
    expect(soundingNow(heardQueueSources("b2")[0])).toBe(true)
  })

  it("keeps ringing when the next line starts, and stops at its own end", async () => {
    startQueue(ctxFor(book()), 1)
    await opened("b2")
    const zero = zeroFrom("b2", 2)
    await run(2.1) // programme 4.1 s: on b3
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b3" })
    const layer = heardQueueSources("b2x")
    expect(layer).toHaveLength(1)
    expect(soundingNow(layer[0])).toBe(true)
    // It ends where its trim ends, programme 5.0 s, and is not started again.
    const end = Math.min(layer[0].started!.when + layer[0].started!.duration, layer[0].stopsAt ?? Infinity)
    expect(end - zero).toBeCloseTo(5, 3)
    await run(1.2)
    expect(layerEntries()).toHaveLength(0)
    expect(heardQueueSources("b2x")).toHaveLength(1)
    expect(soundingNow(heardQueueSources("b3")[0])).toBe(true)
  })

  it("a seek into the middle of it, on the next line, joins it there", async () => {
    startQueueAtTime(ctxFor(book()), 4.5)
    await opened("b3")
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b3" })
    await run(0.1)
    const layer = heardQueueSources("b2x")
    expect(layer).toHaveLength(1)
    // 2 s after its audible start at 2.5 s, past its 0.5 s head trim.
    expect(layer[0].started!.offset).toBeCloseTo(2.5, 1)
  })

  // AQU-2501 (stage 3 review, finding 5): a muted track is not played.
  it("its own track's mute lets it go, and the line's take plays on; unmuted, it comes back at its place", async () => {
    startQueueAtTime(ctxFor(book()), 3)
    await opened("b2")
    await run(0.1)
    setQueueAudibility({ source: true, target: true, bySlot: { [TRACK]: false } })
    let pool = getDubDebugSnapshot().pool
    expect(pool.find((e) => e.slot === TRACK)).toBeUndefined()
    expect(pool.find((e) => e.cellId === "b2" && e.slot === "recording")?.muted).toBe(false)
    await run(0.2)
    setQueueAudibility({ source: true, target: true })
    await settle()
    await run(0.05)
    pool = getDubDebugSnapshot().pool
    expect(pool.find((e) => e.slot === TRACK)?.muted).toBe(false)
    expect(heardQueueSources("b2x").at(-1)!.started!.offset).toBeGreaterThan(0.25)
  })

  it("pauses and resumes with the transport, from where it was", async () => {
    startQueueAtTime(ctxFor(book()), 3)
    await opened("b2")
    await run(0.5)
    const [first] = heardQueueSources("b2x")
    pauseQueue()
    await settle()
    // (Stage 3 review, finding 7): past the pause's fade on the stand-in's
    // clock, whatever this machine's speed.
    advanceQueueAudioClock(2 * EDGE_FADE_SEC)
    expect(soundingNow(first)).toBe(false)
    await run(2) // the clock runs on while paused: nothing starts
    expect(heardQueueSources("b2x")).toHaveLength(1)
    await resumeQueue()
    for (let i = 0; i < 60 && heardQueueSources("b2x").length < 2; i++) await settle()
    await run(0.1)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
    const again = heardQueueSources("b2x")
    expect(again).toHaveLength(2)
    // From where it was paused, not from its start.
    expect(again[1].started!.offset).toBeGreaterThan(first.started!.offset + 0.4)
  })

  it("waits for its line's take to be ready, like every side does", async () => {
    // b3's take is still crossing the network when we land on it.
    held.lines.add("b3")
    startQueueAtTime(ctxFor(book()), 4.5)
    await settle()
    // (AQU-2501, stage 2: the hold names the line it waits for.)
    expect(getQueueState()).toMatchObject({ cellId: "b3" })
    expect(heardQueueSources("b2x")).toEqual([])
    held.lines.delete("b3")
    held.waiting.get("b3")?.()
    await opened("b3")
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b3" })
    // Both start together, on the one clock (within the stand-in's own drift).
    expect(heardQueueSources("b2x")[0].started!.when).toBeCloseTo(heardQueueSources("b3")[0].started!.when, 3)
  })

  it("a hidden line's layer never sounds", async () => {
    startQueueAtTime(ctxFor(book({ hidden: true } as Partial<CellData>)), 4.5)
    await opened("b3")
    await run(0.3)
    expect(heardQueueSources("b2x")).toEqual([])
    expect(layerEntries()).toHaveLength(0)
  })

  it("a line nobody has recorded on the main track still plays its layer", async () => {
    // b2 has no main take: it lasts its stand-in, and its layer sounds in it.
    const cells = [line("b1", 2000), line("b2", null, { durationMs: 1000, targetOffsetMs: 0 }), line("b3", 2000)]
    startQueue(ctxFor(cells), 0)
    await opened("b1")
    await run(2.1)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b2" })
    expect(heardQueueSources("b2x").some(soundingNow)).toBe(true)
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
    await opened("a")
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "a" })
    skipForward()
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "c" })
    skipBack()
    await settle()
    expect(getQueueState()).toMatchObject({ cellId: "a" })
  })

  it("Play all: it is never the line playing, not even for an instant — and the music plays on across it", async () => {
    const playing: string[] = []
    startQueue(ctxFor(scored()), 0)
    await opened("a")
    for (let i = 0; i < 44; i++) {
      await run(0.05)
      const s = getQueueState()
      if (s.kind !== "idle" && "cellId" in s && s.cellId) playing.push(s.cellId)
    }
    expect(playing).not.toContain("b")
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "c" })
    expect(heardQueueSources("ax").some(soundingNow)).toBe(true)
  })
})
