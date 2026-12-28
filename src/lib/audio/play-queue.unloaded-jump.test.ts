// AQU-2266: a jump to a moment where another take sounds and is not loaded yet.
// Nothing of the line's own opens a gate there (it is still to come, or the
// line has none), so the line was held in silence, the take was found missing,
// the line was held for it by opening it again there, and so on without end.
// It waits for that take instead, and starts with it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/** Which clip an id names. */
const nameOf = vi.hoisted(() => (s: string): string => /audio-([a-z0-9]+)-/.exec(s)?.[1] ?? "")
const lengths = vi.hoisted(() => new Map<string, number>())
const held = vi.hoisted(() => ({ clips: new Set<string>(), waiting: new Map<string, () => void>() }))
const missing = vi.hoisted(() => new Set<string>())

vi.mock("./upload", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getCellAudioStreamUrl: async () => null,
  probeCellAudioPresent: async (a: { audioId: string }) => (missing.has(nameOf(a.audioId)) ? "missing" : "present"),
  fetchCellAudio: async (args: { audioId: string }) => {
    const name = nameOf(args.audioId)
    if (missing.has(name)) throw new Error("404")
    if (held.clips.has(name)) await new Promise<void>((resolve) => held.waiting.set(name, resolve))
    return new TextEncoder().encode(args.audioId)
  },
}))
vi.mock("./bytes-cache", () => ({
  audioCacheGet: async () => null,
  audioCacheGetRange: async () => null,
  audioCacheHas: async () => false,
  audioCachePut: async () => {},
}))

import { getQueueState, setQueueAudibility, setQueueLayerTrackSlots, setQueueTargetSlots, setQueueTimingMode, startQueueAtTime, stopQueue, type PlayContext } from "./play-queue"
import type { CellData } from "@/hooks/useCells"
import { advanceQueueAudioClock, heardQueueSources, withQueueAudioContext } from "./__fixtures__/queue-audio-context"

withQueueAudioContext({
  decode: (bytes) => {
    const line = nameOf(new TextDecoder().decode(bytes))
    return { duration: lengths.get(line) ?? 2, line }
  },
})

const settle = async (): Promise<void> => {
  for (let r = 0; r < 4; r++) {
    for (let i = 0; i < 8; i++) await Promise.resolve()
    await new Promise((res) => setTimeout(res, 0))
  }
}
async function run(sec: number): Promise<void> {
  for (let left = sec; left > 1e-9; left -= 0.05) {
    advanceQueueAudioClock(Math.min(0.05, left))
    await new Promise((r) => setTimeout(r, 2))
  }
  await new Promise((r) => setTimeout(r, 70))
  await settle()
}
async function heard(name: string): Promise<void> {
  for (let i = 0; i < 60 && heardQueueSources(name).length === 0; i++) await settle()
}

const TRACK = "trk-1"
const id = (name: string) => `audio-${name}-1700000000-x.wav`
const att = (name: string, sec: number, over: Record<string, unknown> = {}) => {
  lengths.set(name, sec)
  return { [id(name)]: { type: "audio", url: `frontier-audio://${id(name)}`, slot: "recording", durationMs: sec * 1000, ...over } }
}
const line = (name: string, over: Record<string, unknown>): CellData =>
  ({ id: name, fileId: "f1", original: "words", translated: "", medium: "text", ...over }) as unknown as CellData
const ctx = (cells: CellData[]): PlayContext => ({ cells, projectId: "p1", session: { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"] })

/** Jump to `sec` with `late` still on its way; it is waited for, then plays. */
async function jumpWaitsFor(late: string, cells: CellData[], sec: number): Promise<void> {
  held.clips.add(late)
  startQueueAtTime(ctx(cells), sec)
  await run(0.3)
  expect(heardQueueSources(late)).toHaveLength(0)
  // It says so once it has waited a moment, in real time.
  for (let i = 0; i < 20 && getQueueState().kind !== "loading"; i++) await run(0.05)
  expect(getQueueState().kind).toBe("loading")
  held.clips.delete(late)
  held.waiting.get(late)?.()
  for (let i = 0; i < 12 && heardQueueSources(late).length === 0; i++) await run(0.1)
  expect(heardQueueSources(late)).toHaveLength(1)
  expect(getQueueState().kind).toBe("playing")
}

beforeEach(() => {
  lengths.clear(); held.clips.clear(); held.waiting.clear(); missing.clear()
  setQueueAudibility({ source: true, target: true })
  setQueueTargetSlots(["recording", TRACK])
  setQueueLayerTrackSlots([TRACK])
  setQueueTimingMode("audioFirst")
})
afterEach(() => { stopQueue(); setQueueTimingMode("dubbing"); setQueueTargetSlots(["recording"]); setQueueLayerTrackSlots([]) })

describe("a jump to where a take that is not loaded sounds", () => {
  it("in the pause before the line's own take, under an added track's", async () => {
    const cells = [line("a", {
      selectedAudioId: id("a"), selectedBySlot: { recording: id("a"), [TRACK]: id("music") },
      attachments: { ...att("a", 2, { recordingsOffsetMs: 3000 }), ...att("music", 5, { slot: TRACK, recordingsOffsetMs: 0 }) },
    })]
    await jumpWaitsFor("music", cells, 1)
    for (let i = 0; i < 40 && heardQueueSources("a").length === 0; i++) await run(0.1)
    expect(heardQueueSources("a")).toHaveLength(1)
  })

  it("and once that take is given up on, the pause runs on into the line's own", async () => {
    missing.add("music")
    const cells = [line("a", {
      selectedAudioId: id("a"), selectedBySlot: { recording: id("a"), [TRACK]: id("music") },
      attachments: { ...att("a", 2, { recordingsOffsetMs: 3000 }), ...att("music", 5, { slot: TRACK, recordingsOffsetMs: 0 }) },
    })]
    startQueueAtTime(ctx(cells), 1)
    for (let i = 0; i < 150 && heardQueueSources("a").length === 0; i++) await run(0.1)
    expect(heardQueueSources("a")).toHaveLength(1)
    expect(heardQueueSources("a")[0].started!.offset).toBeLessThan(0.1)
  }, 25_000)

  it("in a line whose own take is here, under the take before it still ringing on", async () => {
    const cells = [
      line("one", { selectedAudioId: id("one"), attachments: att("one", 4) }),
      line("two", { selectedAudioId: id("two"), attachments: att("two", 4, { recordingsOffsetMs: -2000 }) }),
    ]
    await jumpWaitsFor("one", cells, 2.5)
  })
})
