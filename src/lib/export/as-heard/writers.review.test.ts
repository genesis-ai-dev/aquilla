// AQU-2488 (review, Nov 9): the writers' half of the Nov 9 review
// ("exports-writers-findings.md"), each finding as the scenario the reviewer
// gave. Audio is faked as in write.test.ts: each recording is a known length
// at a known level.

import { describe, expect, it, vi } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { buildAsHeardList, type AsHeardArgs } from "./list"
import { MAIN, fakeAudio, takeId, timedLine, withTake, type FakeRecording } from "./test-lines"
import { writeStems } from "./write"

const rec = (cellId: string, slot?: string, tag?: string) => takeId(cellId, slot, tag)

/** The fake store, with every recording stored as `storedBytes` bytes, and a
 *  count of how many recordings are fetched and not yet decoded at once. */
function storedAudio(recordings: Record<string, FakeRecording>, storedBytes: number) {
  const audio = fakeAudio(recordings)
  let waiting = 0
  let peakWaiting = 0
  return {
    audio,
    peakWaiting: () => peakWaiting,
    io: {
      projectId: "p1",
      fetchBytes: async (args: { projectId: string; fileId: string; audioId: string; ext: string }) => {
        const marker = await audio.fetchBytes(args)
        const bytes = new Uint8Array(storedBytes)
        bytes.set(marker)
        waiting += 1
        peakWaiting = Math.max(peakWaiting, waiting)
        return bytes
      },
      decode: async (bytes: Uint8Array) => {
        waiting -= 1
        return audio.decode(bytes)
      },
    },
  }
}

/**
 * Every byte handed to `new Blob(...)` as an array (not as another Blob or a
 * slice of one): the new storage a run creates.
 */
async function countingNewBlobBytes<T>(run: () => Promise<T>): Promise<{ result: T; bytes: number }> {
  const Original = globalThis.Blob
  let bytes = 0
  class CountingBlob extends Original {
    constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
      super(parts, options)
      for (const p of parts ?? []) {
        if (p instanceof Original) continue
        bytes += typeof p === "string" ? new TextEncoder().encode(p).byteLength : (p as ArrayBufferView | ArrayBuffer).byteLength
      }
    }
  }
  vi.stubGlobal("Blob", CountingBlob)
  try {
    return { result: await run(), bytes }
  } finally {
    vi.unstubAllGlobals()
  }
}

describe("finding 4: the silence in every stem is one shared block, not new data", () => {
  it("ten characters with one line each over 109 s cost about their speech, not ten files' length", async () => {
    const cells: CellData[] = Array.from({ length: 10 }, (_, i) => withTake(timedLine(`l${i}`, i * 12, i * 12 + 1), { ms: 1000 }))
    const recordings = Object.fromEntries(cells.map((c) => [rec(c.id), { sec: 1, level: 0.1 }]))
    const characterOf = (cell: CellData) => ({ key: cell.id, name: `C${cell.id}` })
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN], characterOf, clockLengthSec: 109 })
    const audio = fakeAudio(recordings)
    const io = { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }
    const { result: out, bytes } = await countingNewBlobBytes(() => writeStems(list, { io, tracks: [MAIN], by: "character" }))
    expect(out.entries).toHaveLength(10)
    // Ten stems of 109 s: 104.6 MB of WAV between them.
    const filesBytes = out.entries.reduce((n, e) => n + e.data.size, 0)
    expect(filesBytes).toBeGreaterThan(100_000_000)
    // Ten seconds of speech is 0.96 MB as 16-bit (1.92 MB as floats). The new
    // storage is that, a few times over at most, and one shared block of
    // zeros — never the stems' length.
    expect(bytes).toBeLessThan(12_000_000)
  })
})

describe("finding 3: Stems per character hold only the recordings about to be decoded", () => {
  it("40 lines alternating between two characters: the first stem never piles up the second's recordings", async () => {
    const cells: CellData[] = Array.from({ length: 40 }, (_, i) => withTake(timedLine(`l${i}`, i * 2, i * 2 + 2), { ms: 1000 }))
    const recordings = Object.fromEntries(cells.map((c) => [rec(c.id), { sec: 1, level: 0.1 }]))
    const characterOf = (cell: CellData) => (Number(cell.id.slice(1)) % 2 === 0 ? { key: "A", name: "A" } : { key: "B", name: "B" })
    const args: AsHeardArgs = { cells, timing: "source", tracks: [MAIN], characterOf }
    const list = buildAsHeardList(args)
    const stored = storedAudio(recordings, 100_000)
    const out = await writeStems(list, { io: stored.io, tracks: [MAIN], by: "character" })
    expect(out.entries.map((e) => e.name)).toEqual(["A.wav", "B.wav"])
    // A recording is fetched shortly before it is decoded: a few ahead at
    // most, never the other stem's twenty.
    expect(stored.peakWaiting()).toBeLessThanOrEqual(5)
    // The stored bytes the run held at once, counted beside the decoded audio.
    expect(out.peakStoredBytes).toBeLessThanOrEqual(5 * 100_000)
    expect(stored.audio.decoded).toHaveLength(40)
  })
})
