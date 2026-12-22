// AQU-2838 (slow machines): audio by line no longer holds the whole zip in
// memory. Each file is written as soon as it is ready (zip-stream.ts), and an
// export too big for the device (about 300 MB on an iPad or phone) can come out
// in parts, each ending at a chapter where the file has chapters, with every
// line keeping its number.
//
// Merged onto AQU-2488's as-heard engine: the estimate and the split read the
// export's own list (so they take the file's Timing), the export decodes every
// take to measure it (so it takes a decoder), and the zip goes to a picked
// file through `exportAudioPerLineTo`.
import { describe, expect, it } from "vitest"
import JSZip from "jszip"

import {
  estimatePerLineZipBytes,
  exportAudioPerLine,
  exportAudioPerLineTo,
  perLineBudgetBytes,
  PER_LINE_DESKTOP_BUDGET_BYTES,
  PER_LINE_TOUCH_BUDGET_BYTES,
  splitPerLineExport,
} from "./audio-per-line"
import { blobZipSink, crc32, ZipStreamWriter, type ZipSink } from "./zip-stream"
import type { CellData } from "@/hooks/useCells"
import type { ProjectTtsSettings } from "@/lib/parsers/types"

const SETTINGS: ProjectTtsSettings = { voices: [], castAssignments: {} }
/** What the estimate and the split read, as the Export window hands it. */
const shape = (cells: CellData[], format?: "wav") => ({ cells, settings: SETTINGS, timing: "source" as const, ...(format ? { format } : {}) })
/** Every take is decoded to be measured: a tenth of a second of quiet. */
const decode = async () => new Float32Array(4800).fill(0.1)
const sizeOf = (c: Uint8Array | Blob) => (c instanceof Blob ? c.size : c.byteLength)

function line(id: string, startTime: number, over: { ext?: string; durationMs?: number; group?: string } = {}): CellData {
  const ext = over.ext ?? "wav"
  return {
    id, fileId: "f1", original: "", translated: "", context: "", group: over.group ?? "",
    type: "text", status: "unvalidated", validationStatus: "none",
    activeValidators: [], validationHistory: [], history: [], threads: [],
    startTime, endTime: startTime + 2,
    selectedAudioId: `a-${id}`,
    attachments: { [`a-${id}`]: { url: `frontier-audio://a-${id}.${ext}`, type: "audio", ...(over.durationMs ? { durationMs: over.durationMs } : {}) } },
  } as CellData
}

function makeWav(): Uint8Array {
  const bytes = new Uint8Array(52)
  const view = new DataView(bytes.buffer)
  const tag = (at: number, s: string) => { for (let i = 0; i < 4; i += 1) view.setUint8(at + i, s.charCodeAt(i)) }
  tag(0, "RIFF"); view.setUint32(4, bytes.length - 8, true); tag(8, "WAVE")
  tag(12, "fmt "); view.setUint32(16, 16, true)
  view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, 48000, true); view.setUint32(28, 96000, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  tag(36, "data"); view.setUint32(40, 8, true)
  return bytes
}

describe("the size estimate", () => {
  it("counts WAV at 16-bit 48 kHz mono and compressed takes at 128 kbit/s", () => {
    const cells = [line("a", 0, { durationMs: 10_000 }), line("b", 5, { ext: "webm", durationMs: 10_000 })]
    // 10 s × 96,000 + 10 s × 16,000, plus 200 bytes a file
    expect(estimatePerLineZipBytes(shape(cells))).toBe(960_200 + 160_200)
    // the WAV choice writes every take as WAV
    expect(estimatePerLineZipBytes(shape(cells, "wav"))).toBe(2 * 960_200)
  })

  it("falls back to the line's length, then 10 s, when the take has none on record", () => {
    expect(estimatePerLineZipBytes(shape([line("a", 0)]))).toBe(2 * 96_000 + 200)
  })

  it("is about 770 MB for 800 ten-second lines as WAV, over an iPad's budget, under a computer's", () => {
    const cells = Array.from({ length: 800 }, (_, i) => line(`c${i}`, i * 3, { durationMs: 10_000 }))
    const bytes = estimatePerLineZipBytes(shape(cells, "wav"))
    expect(Math.round(bytes / 1_000_000)).toBe(768)
    expect(bytes).toBeGreaterThan(perLineBudgetBytes(true))
    expect(bytes).toBeLessThan(perLineBudgetBytes(false))
    expect(perLineBudgetBytes(true)).toBe(PER_LINE_TOUCH_BUDGET_BYTES)
    expect(perLineBudgetBytes(false)).toBe(PER_LINE_DESKTOP_BUDGET_BYTES)
  })
})

describe("splitting an export too big for the device", () => {
  // Each line ≈ 960 kB (10 s of WAV).
  const verse = (id: string, start: number, ref: string) => line(id, start, { durationMs: 10_000, group: ref })
  const book = [
    verse("j1a", 0, "JHN 1:1"), verse("j1b", 3, "JHN 1:2"), verse("j1c", 6, "JHN 1:3"),
    verse("j2a", 9, "JHN 2:1"), verse("j2b", 12, "JHN 2:2"),
    verse("j3a", 15, "JHN 3:1"),
  ]

  it("ends each part at a chapter's end", () => {
    // room for three lines a part: chapter 1 alone, then chapters 2 and 3
    expect(splitPerLineExport(shape(book), 3 * 960_200)).toEqual([
      ["j1a", "j1b", "j1c"],
      ["j2a", "j2b", "j3a"],
    ])
  })

  it("cuts inside a chapter only when that chapter alone is over the budget", () => {
    expect(splitPerLineExport(shape(book), 2 * 960_200)).toEqual([
      ["j1a", "j1b"],
      ["j1c"],
      ["j2a", "j2b"],
      ["j3a"],
    ])
  })

  it("cuts a file with no chapters wherever the budget runs out", () => {
    const cells = Array.from({ length: 5 }, (_, i) => line(`c${i}`, i * 3, { durationMs: 10_000 }))
    expect(splitPerLineExport(shape(cells), 2 * 960_200)).toEqual([["c0", "c1"], ["c2", "c3"], ["c4"]])
  })

  it("keeps each line's number in its part", async () => {
    const cells = [line("c1", 0), line("c2", 3), line("c3", 6)]
    const result = await exportAudioPerLine({
      cells, settings: SETTINGS, projectId: "p1", langCode: "es", fileBase: "ep", timing: "source", decode,
      fetchBytes: async () => makeWav(),
      resolveName: () => "ANA",
      onlyCells: new Set(["c3"]),
    })
    const names = Object.keys((await JSZip.loadAsync(result.blob)).files).sort()
    expect(names).toEqual(["ep_es_L0003_ANA.wav", "manifest.csv"])
  })

  it("places each part's files on the whole export's clock, so the parts' lists agree", async () => {
    const cells = [line("c1", 0, { durationMs: 1000 }), line("c2", 3, { durationMs: 1000 }), line("c3", 6, { durationMs: 1000 })]
    const part = async (ids: string[]) => {
      const result = await exportAudioPerLine({
        cells, settings: SETTINGS, projectId: "p1", langCode: "es", fileBase: "ep", timing: "source", decode,
        fetchBytes: async () => makeWav(), resolveName: () => "ANA", onlyCells: new Set(ids),
      })
      const csv = await (await JSZip.loadAsync(result.blob)).file("manifest.csv")!.async("string")
      const [head, ...rows] = csv.trim().split("\n").map((r) => r.split(","))
      const col = (name: string) => head.indexOf(name)
      return rows.map((r) => [r[col("file")], r[col("line")], r[col("start_seconds")]])
    }
    expect(await part(["c1", "c2"])).toEqual([["ep_es_L0001_ANA.wav", "1", "0"], ["ep_es_L0002_ANA.wav", "2", "3"]])
    // Not moved to 0:00 because it is the first line of its part.
    expect(await part(["c3"])).toEqual([["ep_es_L0003_ANA.wav", "3", "6"]])
  })
})

describe("the zip is written file by file", () => {
  it("writes each file to the sink as it is ready, never holding them for the end", async () => {
    const written: number[] = []
    const inner = blobZipSink()
    const sink: ZipSink = { write: async (c) => { written.push(sizeOf(c)); await inner.write(c) }, close: () => inner.close() }
    let fetched = 0
    let sawFirst = false
    await exportAudioPerLineTo(sink, {
      // Lengths on record, so nothing is fetched first to be measured.
      cells: [line("c1", 0, { durationMs: 100 }), line("c2", 3, { durationMs: 100 })], settings: SETTINGS, projectId: "p1", langCode: "es", timing: "source", decode,
      fetchBytes: async () => { fetched += 1; return makeWav() },
      onProgress: (done) => {
        // by the time a line is counted done, its file is already in the sink
        if (done === 1) {
          sawFirst = true
          expect(written.length).toBeGreaterThanOrEqual(2)
        }
      },
    })
    expect(sawFirst).toBe(true)
    expect(fetched).toBe(2)
  })

  it("stops the export, rather than skipping, when the zip can't be written", async () => {
    let aborted = false
    const sink: ZipSink = {
      write: async () => { throw new Error("disk full") },
      close: async () => null,
      abort: async () => { aborted = true },
    }
    await expect(exportAudioPerLineTo(sink, {
      cells: [line("c1", 0)], settings: SETTINGS, projectId: "p1", langCode: "es", timing: "source", decode,
      fetchBytes: async () => makeWav(),
    })).rejects.toThrow("disk full")
    expect(aborted).toBe(true)
  })

  it("writes a zip any unzipper reads, with UTF-8 names", async () => {
    const writer = new ZipStreamWriter(blobZipSink())
    await writer.add("Ana/línea 1.wav", new Uint8Array([1, 2, 3]))
    await writer.add("manifest.csv", new TextEncoder().encode("a,b\n"))
    const blob = (await writer.finish())!
    const zip = await JSZip.loadAsync(blob)
    expect(Object.keys(zip.files)).toEqual(["Ana/línea 1.wav", "manifest.csv"])
    expect([...(await zip.file("Ana/línea 1.wav")!.async("uint8array"))]).toEqual([1, 2, 3])
    expect(await zip.file("manifest.csv")!.async("string")).toBe("a,b\n")
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926)
  })
})
