import { describe, it, expect } from "vitest"
import JSZip from "jszip"
import { exportAudioByChapter, type ExportChapterArgs } from "./audio-chapter"
import { quantisePcm16 } from "@/lib/audio/wav-encode"
import { TARGET_RATE } from "@/lib/audio/decode-mono"
import type { CellData } from "@/hooks/useCells"

// AQU-2488 (Sam, Nov 9): By chapter is the Mix, split at chapters, written
// from the list of what plays when. These fixtures are a book (lines with no
// times), which follows its recordings: the verses end to end, each as long as
// its take.

function cell(over: Partial<CellData>): CellData {
  return {
    id: "c", fileId: "f", original: "", translated: "", context: "", group: "",
    type: "verse", status: "unvalidated", validationStatus: "none",
    activeValidators: [], validationHistory: [], history: [], threads: [], ...over,
  }
}

const MS = TARGET_RATE / 1000 // samples per millisecond

/** A verse with a take `ms` long. The fake decoder reads the length and the
 *  level of each recording from this table, by its stored id. */
const withTake = (id: string, ref: string, ms = 10, extra: Partial<CellData> = {}): CellData =>
  cell({
    id,
    group: ref,
    selectedAudioId: `a-${id}`,
    attachments: { [`a-${id}`]: { url: `frontier-audio://a-${id}.wav`, type: "audio/wav", durationMs: ms } },
    ...extra,
  })

const fetchBytes: ExportChapterArgs["fetchBytes"] = async ({ audioId }) => new TextEncoder().encode(audioId)

/** A decoder: each recording `[ms, level]`, by stored id. */
const decodeFrom = (table: Record<string, [number, number]>): ExportChapterArgs["decode"] =>
  async (bytes) => {
    const [ms, level] = table[new TextDecoder().decode(bytes)] ?? [10, 0]
    return new Float32Array(ms * MS).fill(level)
  }

const run = (over: Partial<ExportChapterArgs> & Pick<ExportChapterArgs, "cells">) =>
  exportAudioByChapter({ projectId: "p1", timing: "recordings", fetchBytes, decode: decodeFrom({}), ...over })

async function pcmFromWav(blob: Blob): Promise<number[]> {
  const buf = await blob.arrayBuffer()
  const view = new DataView(buf)
  const samples: number[] = []
  for (let i = 44; i < buf.byteLength; i += 2) samples.push(view.getInt16(i, true))
  return samples
}

/** The level of each run of equal samples and how many milliseconds it lasts. */
function runs(samples: number[]): [number, number][] {
  const out: [number, number][] = []
  for (const s of samples) {
    const last = out[out.length - 1]
    if (last && last[0] === s) last[1] += 1
    else out.push([s, 1])
  }
  return out.map(([level, n]) => [level, n / MS])
}

describe("exportAudioByChapter", () => {
  it("writes verses back-to-back so playing the file is a continuous listen", async () => {
    const result = await run({
      // AQU-2488: in the order Play plays them — the file's own. (The old
      // stitch sorted a chapter's verses by number.)
      cells: [withTake("v1", "MAT 1:1", 20), withTake("v2", "MAT 1:2", 10), withTake("v3", "MAT 1:3", 30)],
      decode: decodeFrom({ "a-v1": [20, 0.5], "a-v2": [10, -0.5], "a-v3": [30, 0.25] }),
    })
    expect(result.chapters).toBe(1)
    expect(result.extension).toBe("wav")
    expect(result.downloadSuffix).toBe("_MAT_1.wav")
    expect(result.skipped).toBe(0)
    expect(runs(await pcmFromWav(result.blob))).toEqual([
      [quantisePcm16(0.5), 20],
      [quantisePcm16(-0.5), 10],
      [quantisePcm16(0.25), 30],
    ])
  })

  it("skips a missing verse without inserting silence", async () => {
    const cells = [
      withTake("v1", "MAT 1:1"),
      cell({ id: "v2", group: "MAT 1:2", translated: "A verse nobody has read yet." }),
      withTake("v3", "MAT 1:3"),
    ]
    const decode = decodeFrom({ "a-v1": [10, 0.5], "a-v3": [10, -0.5] })
    const result = await run({ cells, decode })
    expect(runs(await pcmFromWav(result.blob))).toEqual([[quantisePcm16(0.5), 10], [quantisePcm16(-0.5), 10]])
    // AQU-2488 (E6): …unless it is kept, as silence of its timeline length.
    const kept = runs(await pcmFromWav((await run({ cells, decode, keepSilentLines: true })).blob))
    expect(kept.map(([level]) => level)).toEqual([quantisePcm16(0.5), 0, quantisePcm16(-0.5)])
    expect(kept[1][1]).toBeGreaterThan(1000)
  })

  it("zips one WAV per chapter when the file holds more than one, with the list beside them", async () => {
    const result = await run({ cells: [withTake("a", "MAT 1:1"), withTake("b", "MAT 2:1")] })
    expect(result.extension).toBe("zip")
    expect(result.downloadSuffix).toBe("_audio-chapters.zip")
    expect(result.chapters).toBe(2)
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    // AQU-2488: one list in every zip.
    expect(Object.keys(zip.files).sort()).toEqual(["MAT_1.wav", "MAT_2.wav", "manifest.csv"])
    const rows = (await zip.file("manifest.csv")!.async("string")).trim().split("\n").slice(1).map((r) => r.split(","))
    // Each chapter's file starts at 0:00 of its own clock (file, …,
    // start_seconds, end_seconds).
    expect(rows.map((r) => [r[0], r[5], r[6]])).toEqual([["MAT_1.wav", "0", "0.01"], ["MAT_2.wav", "0", "0.01"]])
  })

  it("AQU-2488: names a chapter's file in the book's own script", async () => {
    // A chapter the file names in Arabic; it used to come out `unnamed.wav`.
    const result = await run({ cells: [withTake("a", "تكوين 1:1")] })
    expect(result.downloadSuffix).toBe("_تكوين_1.wav")
  })

  it("prefers the lossless WAV sibling for generated webm clips", async () => {
    const fetched: string[] = []
    await run({
      cells: [
        cell({
          id: "v1",
          group: "MAT 1:1",
          selectedGeneratedVoiceAudioId: "gen-1.webm",
          attachments: { "gen-1.webm": { url: "frontier-audio://gen-1.webm", type: "audio/webm", durationMs: 10 } },
        }),
      ],
      fetchBytes: async ({ audioId, ext }) => {
        fetched.push(`${audioId}.${ext}`)
        return new Uint8Array([1, 2, 3, 4])
      },
    })
    expect(fetched).toEqual(["gen-1.wav"])
  })

  it("falls back to the compressed bytes when the WAV sibling is missing", async () => {
    const fetched: string[] = []
    await run({
      cells: [
        cell({
          id: "v1",
          group: "MAT 1:1",
          selectedGeneratedVoiceAudioId: "gen-1.webm",
          attachments: { "gen-1.webm": { url: "frontier-audio://gen-1.webm", type: "audio/webm", durationMs: 10 } },
        }),
      ],
      fetchBytes: async ({ audioId, ext }) => {
        fetched.push(`${audioId}.${ext}`)
        if (ext === "wav") throw new Error("no sibling")
        return new Uint8Array([1, 2, 3, 4])
      },
    })
    expect(fetched).toEqual(["gen-1.wav", "gen-1.webm"])
  })

  it("applies the take's trim window so the stitch is what the line sounds like", async () => {
    // 1 second of PCM at 48 kHz. Trim to the middle 250–750 ms.
    const full = new Float32Array(TARGET_RATE)
    full.fill(0.5, 0, TARGET_RATE)
    full.fill(-0.5, Math.round(0.25 * TARGET_RATE), Math.round(0.75 * TARGET_RATE))
    const result = await run({
      cells: [
        withTake("v1", "MAT 1:1", 1000, {
          attachments: {
            "a-v1": { url: "frontier-audio://a-v1.wav", type: "audio/wav", durationMs: 1000, trimStartMs: 250, trimEndMs: 750 },
          },
        }),
      ],
      decode: async () => full,
    })
    const samples = await pcmFromWav(result.blob)
    expect(samples).toHaveLength(Math.round(0.5 * TARGET_RATE))
    expect(samples.every((s) => s === quantisePcm16(-0.5))).toBe(true)
  })

  it("measures a take whose length nobody stored, by decoding it, and writes it whole", async () => {
    // AQU-2488: a take with no stored length cannot be laid out (Play has no
    // layout for a book that holds one), so the export measures it first.
    const result = await run({
      cells: [
        cell({ id: "v1", group: "MAT 1:1", selectedAudioId: "a-v1", attachments: { "a-v1": { url: "frontier-audio://a-v1.wav", type: "audio/wav" } } }),
        withTake("v2", "MAT 1:2", 10),
      ],
      decode: decodeFrom({ "a-v1": [30, 0.5], "a-v2": [10, 0.25] }),
    })
    expect(result).toMatchObject({ chapters: 1, clips: 2, skipped: 0 })
    expect(runs(await pcmFromWav(result.blob))).toEqual([[quantisePcm16(0.5), 30], [quantisePcm16(0.25), 10]])
  })

  it("refuses rather than handing over an empty file when nothing decoded", async () => {
    const result = await run({
      cells: [withTake("v1", "MAT 1:1")],
      fetchBytes: async () => new Uint8Array([]),
    })
    expect(result.chapters).toBe(0)
    expect(result.clips).toBe(1)
    expect(result.skipped).toBe(1)
    expect(result.blob.size).toBe(0)
  })

  it("puts a chapter heading's samples ahead of the verses only when asked", async () => {
    const cells = [
      withTake("title", "", 10, { type: "heading", group: "" }),
      withTake("v1", "GEN 1:1"),
      withTake("v2", "GEN 1:2"),
    ]
    // Levels under Play's -1 dBFS peak guard, so each comes out as it went in.
    const decode = decodeFrom({ "a-title": [10, 0.8], "a-v1": [10, 0.5], "a-v2": [10, -0.5] })
    const levels = async (includeChapterHeadings: boolean) =>
      runs(await pcmFromWav((await run({ cells, includeChapterHeadings, decode })).blob)).map(([level]) => level)
    expect(await levels(false)).toEqual([quantisePcm16(0.5), quantisePcm16(-0.5)])
    expect(await levels(true)).toEqual([quantisePcm16(0.8), quantisePcm16(0.5), quantisePcm16(-0.5)])
  })

  it("counts a fetch failure as skipped rather than throwing", async () => {
    const result = await run({
      cells: [withTake("v1", "MAT 1:1"), withTake("v2", "MAT 1:2")],
      fetchBytes: async ({ audioId }) => {
        if (audioId === "a-v1") throw new Error("missing")
        return new TextEncoder().encode(audioId)
      },
      decode: decodeFrom({ "a-v2": [10, 0.25] }),
    })
    expect(result.chapters).toBe(1)
    expect(result.skipped).toBe(1)
    expect(result.skippedClips).toEqual([{ cellId: "v1", audioId: "a-v1", reason: "audio failed: missing" }])
    // AQU-2488: the verse that could not be read keeps its place, as silence,
    // so the rest of the chapter sits where Play has it. (The old stitch
    // closed it up.)
    expect(runs(await pcmFromWav(result.blob))).toEqual([[0, 10], [quantisePcm16(0.25), 10]])
  })

  it("AQU-2488: lets each decoded take go once it is written, and says how much it held", async () => {
    const cells = Array.from({ length: 40 }, (_, i) => withTake(`v${i}`, `MAT 1:${i + 1}`, 500))
    const result = await run({ cells, decode: async () => new Float32Array(500 * MS).fill(0.1) })
    expect(await pcmFromWav(result.blob)).toHaveLength(40 * 500 * MS)
    // One take's floats and its 16-bit copy, not all forty.
    expect(result.peakPcmBytes).toBeLessThanOrEqual(500 * MS * 4 * 1.5)
  })
})

// AQU-1758 (Sam, Oct 29): on a book, a pause someone dragged open — before a
// verse's take, or between two pieces of a cut take — plays as silence in the
// app, so the chapter puts it in as silence and sounds like playback. Every
// piece of a cut take is in it, not just the first.
describe("exportAudioByChapter — a book's dragged-open pauses", () => {
  const take = (id: string, ref: string, attachments: Record<string, unknown>) =>
    cell({ id, group: ref, selectedAudioId: Object.keys(attachments)[0], attachments: attachments as CellData["attachments"] })

  it("puts the pause before a verse's take in as silence", async () => {
    const result = await run({
      cells: [
        take("v1", "RUT 1:1", { "audio-v1-1700000000-take": { url: "frontier-audio://audio-v1-1700000000-take.wav", type: "audio", durationMs: 100, targetOffsetMs: 50 } }),
        withTake("v2", "RUT 1:2", 10),
      ],
      decode: decodeFrom({ "audio-v1-1700000000-take": [100, 0.5], "a-v2": [10, 0.25] }),
    })
    expect(runs(await pcmFromWav(result.blob))).toEqual([[0, 50], [quantisePcm16(0.5), 100], [quantisePcm16(0.25), 10]])
  })

  it("puts every piece of a cut take in, with the silence dragged open between them", async () => {
    // One recording, 100 ms. Piece 1 is its 0–40 ms on the line's start;
    // piece 2 is its 60–100 ms, moved 60 ms along from the first piece's end
    // (to 100 ms): 60 ms of silence between.
    const recording = new Float32Array(100 * MS)
    recording.fill(0.5, 0, 50 * MS)
    recording.fill(-0.5, 50 * MS)
    const result = await run({
      cells: [
        take("v1", "RUT 1:1", {
          "audio-v1-1700000000-take": { url: "frontier-audio://audio-v1-1700000000-take.wav", type: "audio", durationMs: 100, trimEndMs: 40 },
          "audio-v1-1700000001-take": { url: "frontier-audio://audio-v1-1700000000-take.wav", type: "audio", durationMs: 100, trimStartMs: 60, pieceOf: "audio-v1-1700000000-take", targetOffsetMs: 60 },
        }),
      ],
      decode: async () => recording,
    })
    expect(runs(await pcmFromWav(result.blob))).toEqual([[quantisePcm16(0.5), 40], [0, 60], [quantisePcm16(-0.5), 40]])
  })
})

// AQU-2432 (Sam, Nov 6, rule 7): a verse's take dragged over the end of the
// verse before it starts that much before it ends in the chapter too, and the
// two are mixed, as playback plays them.
describe("exportAudioByChapter — a verse dragged over the end of the one before it (AQU-2432)", () => {
  const verse = (id: string, ref: string, recordingsOffsetMs?: number) =>
    cell({
      id,
      group: ref,
      selectedAudioId: `audio-${id}-1700000000-take`,
      attachments: {
        [`audio-${id}-1700000000-take`]: {
          url: `frontier-audio://audio-${id}-1700000000-take.wav`, type: "audio", durationMs: 100,
          ...(recordingsOffsetMs != null ? { recordingsOffsetMs } : {}),
        },
      } as CellData["attachments"],
    })
  const runVerses = (cells: CellData[]) =>
    run({
      cells,
      decode: async (bytes) => new Float32Array(100 * MS).fill(new TextDecoder().decode(bytes).includes("-v1-") ? 0.5 : 0.25),
    })

  it("starts it 60 ms before the verse before it ends, and mixes the two", async () => {
    const samples = await pcmFromWav((await runVerses([verse("v1", "RUT 1:1"), verse("v2", "RUT 1:2", -60)])).blob)
    // The two takes summed where both sound. AQU-2488 (review, Nov 9): summed
    // as floats and rounded once, not as two 16-bit roundings added.
    expect(runs(samples)).toEqual([
      [quantisePcm16(0.5), 40],
      [quantisePcm16(0.5 + 0.25), 60],
      [quantisePcm16(0.25), 40],
    ])
  })

  it("verses end to end are joined end to end, as before", async () => {
    const samples = await pcmFromWav((await runVerses([verse("v1", "RUT 1:1"), verse("v2", "RUT 1:2")])).blob)
    expect(samples).toHaveLength(200 * MS)
  })
})

// AQU-2432 (Sam, Nov 9): a drag against a verse nobody has recorded sets that
// verse's room, never an overlap — so in the chapter the takes either side of
// it are joined end to end, and stay so the day someone records it.
describe("exportAudioByChapter — an unrecorded verse whose room was closed (AQU-2432, Nov 9)", () => {
  const MS = TARGET_RATE / 1000
  const level: Record<string, number> = { v1: 0.5, v2: 0.125, v3: 0.25 }
  const verse = (id: string, ref: string, over: Partial<CellData> = {}, recordingsOffsetMs?: number) =>
    cell({
      id,
      group: ref,
      selectedAudioId: `audio-${id}-1700000000-take`,
      attachments: {
        [`audio-${id}-1700000000-take`]: {
          url: `frontier-audio://audio-${id}-1700000000-take.wav`, type: "audio", durationMs: 100,
          ...(recordingsOffsetMs != null ? { recordingsOffsetMs } : {}),
        },
      } as CellData["attachments"],
      ...over,
    })
  const unrecorded = (roomMs?: number) =>
    cell({ id: "v2", group: "RUT 1:2", original: "v2 words", ...(roomMs != null ? { recordingsRoomMs: roomMs } : {}) })
  const run = (cells: CellData[]) =>
    exportAudioByChapter({
      cells,
      // AQU-2488: a book follows its recordings.
      timing: "recordings",
      projectId: "p1",
      fetchBytes: async ({ audioId }) => new TextEncoder().encode(audioId),
      decode: async (bytes) => {
        const id = new TextDecoder().decode(bytes)
        return new Float32Array(100 * MS).fill(level[id.split("-")[1]] ?? 0)
      },
    })

  it("the takes either side are end to end, whatever room the empty verse has — even with an old pull-back on the take after it", async () => {
    for (const cells of [
      [verse("v1", "RUT 1:1"), unrecorded(), verse("v3", "RUT 1:3")],
      [verse("v1", "RUT 1:1"), unrecorded(0), verse("v3", "RUT 1:3")],
      [verse("v1", "RUT 1:1"), unrecorded(0), verse("v3", "RUT 1:3", {}, -60)],
    ]) {
      const samples = await pcmFromWav((await run(cells)).blob)
      expect(samples).toHaveLength(200 * MS)
      expect(samples[100 * MS - 1]).toBe(quantisePcm16(0.5))
      expect(samples[100 * MS]).toBe(quantisePcm16(0.25))
    }
  })

  it("once the verse is recorded its take takes its place between them: three takes end to end, nothing mixed", async () => {
    const samples = await pcmFromWav((await run([
      verse("v1", "RUT 1:1"),
      verse("v2", "RUT 1:2", { recordingsRoomMs: 0 }),
      verse("v3", "RUT 1:3"),
    ])).blob)
    expect(samples).toHaveLength(300 * MS)
    expect(samples[100 * MS - 1]).toBe(quantisePcm16(0.5))
    expect(samples[100 * MS]).toBe(quantisePcm16(0.125))
    expect(samples[200 * MS - 1]).toBe(quantisePcm16(0.125))
    expect(samples[200 * MS]).toBe(quantisePcm16(0.25))
  })
})
