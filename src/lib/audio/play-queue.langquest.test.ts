// AQU-2266: a LangQuest version is one take of several cards, each its OWN
// recording. Following the recordings, Play sounds every card in card order:
// the first at once, the next loaded ahead and started where it ends, the
// line held for one still on its way, and the next line only after the last.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"

/** Which clip an id names: a card by its hash, a take by its line. */
const nameOf = vi.hoisted(() => (s: string): string => /lq-[^-]+-[^-]+-([a-z0-9]+)/.exec(s)?.[1] ?? /audio-([a-z0-9]+)-/.exec(s)?.[1] ?? "")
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

vi.mock("./decode-mono", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  decodeToMono48k: async (bytes: Uint8Array) => new Float32Array(Math.round((lengths.get(nameOf(new TextDecoder().decode(bytes))) ?? 2) * 48_000)),
}))

import { getQueueProgress, getQueueState, setQueueAudibility, setQueueTimingMode, startQueue, startQueueAtTime, stopQueue, useQueueWordTime, type PlayContext } from "./play-queue"
import type { CellData } from "@/hooks/useCells"
import { langquestAudioId } from "@/lib/langquest/plan"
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

const CARDS: [string, number][] = [["zz", 1], ["mm", 1.5], ["aa", 2]]
function book(): CellData[] {
  const id = "4f9c2a1e-7b3d-5e6f-8a9b-0c1d2e3f4a5b"
  const ids = CARDS.map(([hash]) => langquestAudioId(id, "take1", { hash }))
  CARDS.forEach(([name, sec]) => lengths.set(name, sec))
  lengths.set("next", 2)
  const next = "audio-next-1700000000-main.wav"
  return [
    {
      id, fileId: "f1", original: "words", translated: "", medium: "text", selectedAudioId: ids[0],
      attachments: Object.fromEntries(ids.map((a, i) => [a, {
        type: "audio", url: `frontier-audio://${a}.wav`, slot: "recording", durationMs: CARDS[i][1] * 1000, ...(i > 0 ? { pieceOf: ids[0] } : {}),
      }])),
    },
    { id: "next", fileId: "f1", original: "more", translated: "", medium: "text", selectedAudioId: next, attachments: { [next]: { type: "audio", url: `frontier-audio://${next}`, slot: "recording", durationMs: 2000 } } },
  ] as unknown as CellData[]
}
const ctx = (cells: CellData[]): PlayContext => ({ cells, projectId: "p1", session: { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"] })
const startOf = (name: string) => heardQueueSources(name)[0].started!.when - heardQueueSources(name)[0].started!.offset

beforeEach(() => {
  lengths.clear(); held.clips.clear(); held.waiting.clear(); missing.clear()
  setQueueAudibility({ source: true, target: true })
  setQueueTimingMode("audioFirst")
})
afterEach(() => { stopQueue(); setQueueTimingMode("dubbing") })

describe("following the recordings, a LangQuest version", () => {
  it("plays every card in card order, end to end, then the next line", async () => {
    startQueue(ctx(book()), 0)
    await heard("zz")
    expect(getQueueProgress().duration).toBeCloseTo(6.5)
    await run(4.8)
    const zero = startOf("zz")
    expect(startOf("mm") - zero).toBeCloseTo(1, 1)
    expect(startOf("aa") - zero).toBeCloseTo(2.5, 1)
    await heard("next")
    expect(startOf("next") - zero).toBeCloseTo(4.5, 1)
    for (const name of ["zz", "mm", "aa", "next"]) expect(heardQueueSources(name)).toHaveLength(1)
  })

  it("starts with the first card while the others are still on their way, and waits for a late one", async () => {
    held.clips.add("mm")
    startQueue(ctx(book()), 0)
    await heard("zz")
    expect(getQueueState()).toMatchObject({ kind: "playing" })
    await run(1.6)
    expect(heardQueueSources("mm")).toHaveLength(0)
    expect(heardQueueSources("next")).toHaveLength(0)
    held.clips.delete("mm")
    held.waiting.get("mm")?.()
    await heard("mm")
    // From its start, not from the middle.
    expect(heardQueueSources("mm")[0].started!.offset).toBeLessThan(0.1)
  })

  it("starts inside a later card when asked to play from there", async () => {
    startQueueAtTime(ctx(book()), 3)
    for (let i = 0; i < 12 && heardQueueSources("aa").length === 0; i++) await run(0.1)
    expect(heardQueueSources("aa")[0].started!.offset).toBeCloseTo(0.5, 1)
    expect(heardQueueSources("zz")).toHaveLength(0)
    expect(heardQueueSources("mm")).toHaveLength(0)
  })

  it("a card nobody can load is passed over; the rest play", async () => {
    missing.add("mm")
    startQueue(ctx(book()), 0)
    await heard("zz")
    // Given up on after the patience, which is real time (HOLD_PATIENCE_MS).
    for (let i = 0; i < 150 && heardQueueSources("aa").length === 0; i++) await run(0.1)
    expect(heardQueueSources("aa")).toHaveLength(1)
  }, 25_000)

  it("plays every card too when a take in the file has no known length, as one clip", async () => {
    // The file then plays line by line on one player (`playedProgramme`).
    const clips: Blob[] = []
    vi.spyOn(URL, "createObjectURL").mockImplementation((b) => `blob:test/${clips.push(b as Blob)}`)
    const [version, next] = book()
    const [nextId] = Object.keys(next.attachments!)
    const unmeasured = { ...next, attachments: { [nextId]: { ...next.attachments![nextId], durationMs: undefined } } } as CellData
    startQueue(ctx([version, unmeasured]), 0)
    await vi.waitFor(() => expect(clips).toHaveLength(1))
    const seconds = (i: number) => (clips[i].size - 44) / 2 / 48_000
    expect(seconds(0)).toBeCloseTo(4.5, 1)
    // One card gone: the rest still play.
    stopQueue()
    missing.add("mm")
    startQueue(ctx([version, unmeasured]), 0)
    await vi.waitFor(() => expect(clips).toHaveLength(2))
    expect(seconds(1)).toBeCloseTo(3, 1)
    vi.restoreAllMocks()
  })

  it("plays every card when one of the version's own cards has no known length", async () => {
    const clips: Blob[] = []
    vi.spyOn(URL, "createObjectURL").mockImplementation((b) => `blob:test/${clips.push(b as Blob)}`)
    const [version, next] = book()
    const second = Object.keys(version.attachments!)[1]
    const unmeasured = { ...version, attachments: { ...version.attachments, [second]: { ...version.attachments![second], durationMs: undefined } } } as CellData
    // The first card's file runs on past its stated length, as a cleaned one does.
    lengths.set("zz", 1.3)
    startQueue(ctx([unmeasured, next]), 0)
    await vi.waitFor(() => expect(clips).toHaveLength(1))
    expect((clips[0].size - 44) / 2 / 48_000).toBeCloseTo(4.5, 1)
    vi.restoreAllMocks()
  })

  it("tells the word highlight where the version is, on the version's own clock", async () => {
    const [version, next] = book()
    // The version second: the programme's clock is 2 s ahead of its own.
    startQueueAtTime(ctx([next, version]), 2 + 1.2)
    await heard("mm")
    const { result } = renderHook(() => useQueueWordTime(version))
    expect(getQueueProgress().currentTime).toBeGreaterThan(3)
    expect(result.current).toBeGreaterThan(1.1)
    expect(result.current).toBeLessThan(1.6)
  })

  it("tells the word highlight where an ordinary take is, on any line, by its own recording", async () => {
    const [, first] = book()
    const line = (id: string, atts: Record<string, object>) => {
      const [main] = Object.keys(atts)
      return {
        id, fileId: "f1", original: "more", translated: "", medium: "text", selectedAudioId: main,
        attachments: Object.fromEntries(Object.entries(atts).map(([a, more]) => [a, { type: "audio", url: `frontier-audio://${main}`, slot: "recording", durationMs: 4000, ...more }])),
      } as unknown as CellData
    }
    lengths.set("trim", 4)
    lengths.set("cut", 4)
    // Heard from 1 s in; and cut in two with the middle second taken out.
    const trimmed = line("trim", { "audio-trim-1700000000-main.wav": { trimStartMs: 1000, trimEndMs: 3000 } })
    const cut = line("cut", { "audio-cut-1700000000-a.wav": { trimEndMs: 1000 }, "audio-cut-1700000001-b.wav": { trimStartMs: 2000, pieceOf: "audio-cut-1700000000-a.wav" } })
    const wordTimeAt = async (cell: CellData, sec: number) => {
      const { result, unmount } = renderHook(() => useQueueWordTime(cell))
      startQueueAtTime(ctx([first, trimmed, cut]), sec)
      await vi.waitFor(() => expect(result.current).not.toBeNull())
      const at = result.current!
      unmount()
      stopQueue()
      return at
    }
    expect(Math.abs((await wordTimeAt(first, 0.6)) - 0.6)).toBeLessThan(0.2)
    expect(Math.abs((await wordTimeAt(trimmed, 2 + 0.6)) - 1.6)).toBeLessThan(0.2)
    expect(Math.abs((await wordTimeAt(cut, 4 + 0.5)) - 0.5)).toBeLessThan(0.2)
    expect(Math.abs((await wordTimeAt(cut, 4 + 1.5)) - 2.5)).toBeLessThan(0.2)
  })
})
