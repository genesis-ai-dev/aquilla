// AQU-2488 (fifth review, Nov 10): the writers' findings of the fifth review
// ("exports-fifth-findings.md"), each as the scenario the reviewer gave. Audio
// is faked as in write.test.ts: each recording is a known length at a known
// level.

import { afterEach, describe, expect, it, vi } from "vitest"
import { exportAudioByCharacter } from "@/lib/export/audio-by-character"
import { buildAsHeardList, type AsHeardArgs } from "./list"
import { ClipStore } from "./render"
import { MAIN, bookLine, fakeAudio, takeId, timedLine, withCutTake, withTake, type FakeRecording } from "./test-lines"
import { writeStems } from "./write"

const rec = (cellId: string, slot?: string, tag?: string) => takeId(cellId, slot, tag)
const RATE = 48_000

function setup(cells: AsHeardArgs["cells"], recordings: Record<string, FakeRecording>, extra: Partial<AsHeardArgs> = {}) {
  const tracks = extra.tracks ?? [MAIN]
  const list = buildAsHeardList({ cells, timing: "source", tracks, ...extra })
  const audio = fakeAudio(recordings)
  const ctx = { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }, tracks }
  return { list, audio, ctx }
}

/** Five one-second lines of one voice, a second apart. */
const fiveLines = (level: (i: number) => number) => {
  const cells = Array.from({ length: 5 }, (_, i) => withTake(timedLine(`v${i}`, i * 2, i * 2 + 1), { ms: 1000 }))
  const recordings = Object.fromEntries(cells.map((c, i) => [rec(c.id), { sec: 1, level: level(i) }]))
  return { cells, recordings }
}

describe("finding 2: a file of one voice is written once, and nothing of it is held whole", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("a stem that never passes full scale: one pass, each take let go as soon as it is written", async () => {
    const { cells, recordings } = fiveLines(() => 0.5)
    const { list, ctx, audio } = setup(cells, recordings)
    const out = await writeStems(list, { ...ctx, by: "character" })
    expect(out.entries).toHaveLength(1)
    // Each recording fetched and decoded once.
    expect(audio.fetched).toHaveLength(5)
    expect(audio.decoded).toHaveLength(5)
    // One take's sound at a time, never the five.
    expect(out.peakCutBytes).toBeLessThanOrEqual(RATE * 4)
  })

  it("a stem that passes full scale is written again, turned down, from its recordings read again", async () => {
    const { cells, recordings } = fiveLines((i) => (i === 3 ? 1.25 : 0.5))
    const { list, ctx, audio } = setup(cells, recordings)
    const out = await writeStems(list, { ...ctx, by: "character" })
    // Twice: once as it is, once turned down.
    expect(audio.fetched).toHaveLength(10)
    expect(audio.decoded).toHaveLength(10)
    expect(out.peakCutBytes).toBeLessThanOrEqual(RATE * 4)
    expect(out.rows.every((r) => r.note.startsWith("turned down 2.0 dB to fit"))).toBe(true)
    // Progress counts each take once.
    const ticks: number[] = []
    await writeStems(list, { ...ctx, by: "character", onProgress: (done) => ticks.push(done) })
    expect(ticks).toEqual([1, 2, 3, 4, 5])
  })

  it("everything a store holds is let go when its file is finished, cancelled or failed", async () => {
    // One recording cut in two: both pieces are cut when the first is asked for.
    const cells = [withCutTake(bookLine("v1"), 2000, [{ trimStartMs: 0, trimEndMs: 1000 }, { trimStartMs: 1000, trimEndMs: 2000 }])]
    const { list, ctx } = setup(cells, { [rec("v1", undefined, "p1")]: { sec: 2, level: 0.5 } }, { timing: "recordings" })
    const store = new ClipStore(list.clips, ctx.io)
    await store.get(0)
    expect(store.heldCutBytes).toBe(2 * RATE * 4)
    store.dispose()
    expect(store.heldCutBytes).toBe(0)
    expect(store.soundSamples(1)).toBe(RATE)
  })

  it("the browser running out of storage is one plain sentence, not the browser's own words", async () => {
    const { cells, recordings } = fiveLines(() => 0.5)
    const audio = fakeAudio(recordings)
    vi.spyOn(Blob.prototype, "arrayBuffer").mockRejectedValue(
      new DOMException("The requested file could not be read, typically due to permission problems that have occurred after a reference to a file was acquired.", "NotReadableError"),
    )
    const run = exportAudioByCharacter({
      cells, settings: undefined, projectId: "p1", langCode: "en", fileBase: "ep", timing: "source", tracks: [MAIN],
      fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    await expect(run).rejects.toMatchObject({
      name: "AudioFormatError", code: "write-failed",
      message: "The browser ran out of memory or storage while writing the audio, so the export stopped.",
    })
  })
})
