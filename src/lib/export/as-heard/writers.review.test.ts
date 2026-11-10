// AQU-2488 (review, Nov 9): the writers' half of the Nov 9 review
// ("exports-writers-findings.md"), each finding as the scenario the reviewer
// gave. Audio is faked as in write.test.ts: each recording is a known length
// at a known level.

import { describe, expect, it } from "vitest"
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
