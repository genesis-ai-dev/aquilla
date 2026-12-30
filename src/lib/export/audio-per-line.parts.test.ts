// AQU-2838 (slow machines), review Dec 5: Audio by line in parts, start to
// end (`exportAudioPerLineInParts`): one part held at a time, the takes
// measured once for every part, no empty part, parts numbered by what was
// downloaded, and no list-only zip left in a file the person picked.
import { describe, expect, it } from "vitest"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"

import {
  exportAudioPerLineInParts,
  exportAudioPerLineTo,
  splitPerLineExport,
  type ExportPerLineResult,
} from "./audio-per-line"
import type { ZipSink } from "./zip-stream"
import type { CellData } from "@/hooks/useCells"
import type { ProjectTtsSettings } from "@/lib/parsers/types"

const SETTINGS: ProjectTtsSettings = { voices: [], castAssignments: {} }
const decode = async () => new Float32Array(4800).fill(0.1)

function line(id: string, startTime: number, over: { durationMs?: number; noTake?: boolean } = {}): CellData {
  return {
    id, fileId: "f1", original: "", translated: "", context: "", group: "",
    type: "text", status: "unvalidated", validationStatus: "none",
    activeValidators: [], validationHistory: [], history: [], threads: [],
    startTime, endTime: startTime + 2,
    ...(over.noTake
      ? { attachments: {} }
      : {
          selectedAudioId: `a-${id}`,
          attachments: { [`a-${id}`]: { url: `frontier-audio://a-${id}.wav`, type: "audio", ...(over.durationMs ? { durationMs: over.durationMs } : {}) } },
        }),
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

const base = { settings: SETTINGS, projectId: "p1", langCode: "es", timing: "source" as const, decode }

const stubResult = (blob: Blob | null, files: number): ExportPerLineResult => ({
  blob, files, clips: files, skipped: 0, skippedClips: [], silenced: 0, peakPcmBytes: 0, clipFiles: [], untimed: 0,
})

/** The engine's own collector, for a test that a part is let go. */
function collectGarbage(): () => void {
  setFlagsFromString("--expose-gc")
  return runInNewContext("gc") as () => void
}

describe("Audio by line in parts", () => {
  it("holds one part at a time: each part's zip is let go once it is downloaded", async () => {
    const gc = collectGarbage()
    const made: WeakRef<Blob>[] = []
    let firstStillHeld: boolean | null = null
    await exportAudioPerLineInParts(
      { ...base, cells: [line("c1", 0), line("c2", 3)], fetchBytes: async () => makeWav() },
      [["c1"], ["c2"]],
      {
        deliver: () => {},
        run: async () => {
          if (made.length === 1) {
            await new Promise((r) => setTimeout(r, 0))
            gc()
            firstStillHeld = made[0].deref() !== undefined
          }
          const blob = new Blob([new Uint8Array(1024 * 1024)])
          made.push(new WeakRef(blob))
          return stubResult(blob, 1)
        },
      },
    )
    expect(firstStillHeld).toBe(false)
  })

  it("measures each take once for the whole export, not once a part", async () => {
    // No lengths on record: every take is fetched and decoded to be measured.
    const cells = [line("c1", 0), line("c2", 3), line("c3", 6)]
    const fetched: string[] = []
    const result = await exportAudioPerLineInParts(
      { ...base, cells, fetchBytes: async ({ audioId }) => { fetched.push(audioId); return makeWav() } },
      [["c1"], ["c2"], ["c3"]],
      { deliver: () => {} },
    )
    expect(result.files).toBe(3)
    // Once to be measured, once by its own part to be written.
    for (const id of ["a-c1", "a-c2", "a-c3"]) expect(fetched.filter((f) => f === id), id).toHaveLength(2)
  })

  it("numbers the parts by what was downloaded: a part with no audio is not counted", async () => {
    const names: number[] = []
    const result = await exportAudioPerLineInParts(
      { ...base, cells: [line("c1", 0), line("c2", 3), line("c3", 6)], fetchBytes: async () => makeWav() },
      [["c1"], ["c2"], ["c3"]],
      {
        deliver: (_blob, n) => names.push(n),
        run: async (_sink, args) => stubResult(new Blob([new Uint8Array(1)]), args.onlyCells?.has("c2") ? 0 : 1),
      },
    )
    expect(names).toEqual([1, 2])
    expect(result.delivered).toBe(2)
  })
})

describe("no empty part", () => {
  // Each recorded line ≈ 960 kB (10 s of WAV); the budget holds less than one.
  const big = (id: string, at: number) => line(id, at, { durationMs: 10_000 })
  const shape = (cells: CellData[]) => ({ cells, settings: SETTINGS, timing: "source" as const })

  it("a line with nothing to export first goes in with the part after it", () => {
    expect(splitPerLineExport(shape([line("c0", 0, { noTake: true }), big("c1", 3), big("c2", 6)]), 500_000)).toEqual([
      ["c0", "c1"],
      ["c2"],
    ])
  })

  it("a line with nothing to export after a part over the budget never stands alone", () => {
    expect(splitPerLineExport(shape([big("c1", 0), line("c2", 3, { noTake: true }), big("c3", 6)]), 500_000)).toEqual([
      ["c1"],
      ["c2", "c3"],
    ])
  })
})

describe("a picked file with no audio", () => {
  it("is thrown away, never left holding only the lists", async () => {
    const calls: string[] = []
    const sink: ZipSink = {
      write: async () => { calls.push("write") },
      close: async () => { calls.push("close"); return null },
      abort: async () => { calls.push("abort") },
    }
    const result = await exportAudioPerLineTo(sink, { ...base, cells: [line("c1", 0, { noTake: true })], fetchBytes: async () => makeWav() })
    expect(result.files).toBe(0)
    expect(result.blob).toBeNull()
    expect(calls).toEqual(["abort"])
  })
})
