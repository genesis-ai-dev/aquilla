// AQU-965: "validated takes only" across the audio deliverables.
//
// AQU-2488 (Sam, Nov 9): it now means ONE thing everywhere. The list every
// audio export is written from marks a take short of approval as withheld
// (lib/export/as-heard/list), and each shape does the same with it:
//
//   Clips  (By line)       → no file for that take
//   Stems  (By character)  → silence in place
//   Mix    (By chapter)    → silence in place, of the take's own length
//
// so the timing holds. The exporters are asked through `onlyApproved` and the
// project's `approvalsNeeded`; nothing marks the cells any more. (Data egress
// has no "only approved" choice: its options are a later step.)
import { describe, it, expect } from "vitest"
import JSZip from "jszip"
import type { CellData } from "@/hooks/useCells"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import type { ProjectTtsSettings } from "@/lib/parsers/types"
import { TARGET_RATE } from "@/lib/audio/decode-mono"
import { quantisePcm16 } from "@/lib/audio/wav-encode"
import { exportAudioPerLine } from "./audio-per-line"
import { exportAudioByCharacter } from "./audio-by-character"
import { exportAudioByChapter } from "./audio-chapter"
import { buildAsHeardList } from "./as-heard/list"
import { MAIN } from "./as-heard/test-lines"

const SETTINGS: ProjectTtsSettings = {
  voices: [{ id: "v-mary", name: "Mary" }],
  defaultVoiceId: "v-mary",
  castAssignments: { v1: "v-mary", v2: "v-mary" },
}

function cell(over: Partial<CellData>): CellData {
  return {
    id: "c", fileId: "f1", original: "", translated: "", context: "", group: "",
    type: "verse", status: "unvalidated", validationStatus: "none",
    activeValidators: [], validationHistory: [], history: [], threads: [], ...over,
  }
}

const MS = TARGET_RATE / 1000

/** A recorded line: one take on the default track, `votes` validators. */
const line = (
  id: string,
  votes: number,
  over: Partial<CellData> = {},
  att: Partial<CodexCellAttachment> = {},
): CellData =>
  cell({
    id,
    selectedAudioId: `a-${id}`,
    attachments: {
      [`a-${id}`]: {
        url: `frontier-audio://a-${id}.wav`,
        type: "audio/wav",
        slot: "recording",
        durationMs: 1000,
        validatorCount: votes,
        ...att,
      },
    },
    ...over,
  })

/** Byte payload = the audioId, so a fake decode can key its PCM off it. */
const fetchBytes = async ({ audioId }: { audioId: string }) =>
  new TextEncoder().encode(audioId)

/** Each recording `[ms, level]`, by stored id. */
const decodeFrom = (table: Record<string, [number, number]>) =>
  async (bytes: Uint8Array): Promise<Float32Array> => {
    const [ms, level] = table[new TextDecoder().decode(bytes)] ?? [1000, 0]
    return new Float32Array(ms * MS).fill(level)
  }

async function wavSamples(blob: Blob): Promise<number[]> {
  const buf = await blob.arrayBuffer()
  const dv = new DataView(buf)
  const out: number[] = []
  for (let i = 44; i < buf.byteLength; i += 2) out.push(dv.getInt16(i, true))
  return out
}

/** Only approved recordings, at a threshold of one vote. */
const ONLY_APPROVED = { onlyApproved: true, approvalsNeeded: 1 } as const

const wavNames = async (blob: Blob): Promise<string[]> =>
  Object.keys((await JSZip.loadAsync(await blob.arrayBuffer())).files).filter((n) => n.endsWith(".wav"))

describe("by line — a withheld take writes no file", () => {
  const cells = [
    line("v1", 1, { startTime: 0, endTime: 1 }),
    line("v2", 0, { startTime: 1, endTime: 2 }),
  ]
  const run = (over: Partial<Parameters<typeof exportAudioPerLine>[0]> = {}) =>
    exportAudioPerLine({
      cells,
      settings: SETTINGS,
      projectId: "p1",
      langCode: "swh",
      fileBase: "ep1",
      timing: "source",
      fetchBytes,
      decode: decodeFrom({}),
      ...over,
    })

  it("omits the unvalidated line and keeps the validated one, numbering untouched", async () => {
    const result = await run(ONLY_APPROVED)
    // L0001 is still L0001: lines are numbered per file, recorded or not, so
    // the files that remain keep the names they would have had.
    expect(await wavNames(result.blob)).toEqual(["ep1_swh_L0001_Mary.wav"])
    expect(result).toMatchObject({ files: 1, silenced: 1 })
    // The lists beside the files: every row of manifest.csv names a file, and
    // what was left out is in not-exported.csv, with why (AQU-2488, review).
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const table = async (name: string) => (await zip.file(name)!.async("string")).trim().split("\n").slice(1).map((r) => r.split(","))
    // file, …, cell_id, …, approved
    expect((await table("manifest.csv")).map((r) => [r[0], r[11], r[15]])).toEqual([["ep1_swh_L0001_Mary.wav", "v1", "yes"]])
    // line, character, reason, …, cell_id
    expect((await table("not-exported.csv")).map((r) => [r[0], r[2], r[6]])).toEqual([["2", "not approved", "v2"]])
  })

  it("exports both lines in the default mode, validated or not", async () => {
    const result = await run()
    expect((await wavNames(result.blob)).length).toBe(2)
  })

  // AQU-1767 × AQU-965: a cut take's pieces are each validated on their own,
  // and each is its own file, so withholding one drops only its file and the
  // piece that ships keeps the number it would have had.
  it("withholds only the unvalidated piece of a cut take", async () => {
    const cut = line("v1", 1, { startTime: 0, endTime: 2 }, { durationMs: 2000, trimStartMs: 0, trimEndMs: 1000 })
    cut.attachments = {
      ...cut.attachments,
      "a-v1-p2": {
        url: "frontier-audio://a-v1.wav",
        type: "audio/wav",
        slot: "recording",
        pieceOf: "a-v1",
        durationMs: 2000,
        trimStartMs: 1000,
        validatorCount: 0,
      } as CodexCellAttachment,
    }
    const pieces = (over: object) =>
      buildAsHeardList({ cells: [cut], timing: "source", tracks: [MAIN], ...over }).clips.map((c) => [c.audioId, c.piece, c.withheld ?? false])
    expect(pieces({})).toEqual([["a-v1", 1, false], ["a-v1-p2", 2, false]])
    expect(pieces(ONLY_APPROVED)).toEqual([["a-v1", 1, false], ["a-v1-p2", 2, true]])
    const result = await run({ cells: [cut], ...ONLY_APPROVED, decode: decodeFrom({ "a-v1": [2000, 0.5] }) })
    expect(await wavNames(result.blob)).toEqual(["ep1_swh_L0001p1_Mary.wav"])
  })
})

describe("by character — a withheld take leaves silence in place", () => {
  it("keeps every surviving take at its own timeline second", async () => {
    const result = await exportAudioByCharacter({
      cells: [
        line("v1", 0, { startTime: 0, endTime: 1 }),
        line("v2", 1, { startTime: 1, endTime: 2 }),
      ],
      ...ONLY_APPROVED,
      settings: SETTINGS,
      projectId: "p1",
      langCode: "swh",
      fileBase: "ep1",
      timing: "source",
      fetchBytes,
      decode: decodeFrom({ "a-v2": [1000, 0.5] }),
    })
    expect(result).toMatchObject({ characters: 1, silenced: 1, skipped: 0 })
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const entry = Object.keys(zip.files).find((n) => n.endsWith(".wav"))!
    const samples = await wavSamples(new Blob([await zip.files[entry].async("uint8array") as BlobPart]))
    // The withheld v1 occupied second 0; v2 still starts at second 1 rather
    // than sliding forward into the gap.
    expect(samples.length).toBe(2 * TARGET_RATE)
    expect(samples[TARGET_RATE]).toBe(quantisePcm16(0.5))
    expect(samples.slice(0, TARGET_RATE).every((s) => s === 0)).toBe(true)
  })

  it("never fetches the audio it will not ship", async () => {
    const fetched: string[] = []
    await exportAudioByCharacter({
      cells: [line("v1", 0, { startTime: 0, endTime: 1 }), line("v2", 1, { startTime: 1, endTime: 2 })],
      ...ONLY_APPROVED,
      settings: SETTINGS, projectId: "p1", langCode: "swh", timing: "source",
      fetchBytes: async (args) => { fetched.push(args.audioId); return fetchBytes(args) },
      decode: decodeFrom({}),
    })
    expect(fetched).toEqual(["a-v2"])
  })
})

describe("chapter — a withheld take becomes silence of its own length", () => {
  const run = (cells: CellData[], decode: (bytes: Uint8Array) => Promise<Float32Array>, over: object = ONLY_APPROVED) =>
    exportAudioByChapter({ cells, projectId: "p1", timing: "recordings", fetchBytes, decode, ...over })

  it("writes silence the length of the take instead of closing the gap up", async () => {
    const cells = [
      line("v1", 1, { group: "MAT 1:1" }, { durationMs: 10 }),
      line("v2", 0, { group: "MAT 1:2" }, { durationMs: 1000 }),
      line("v3", 1, { group: "MAT 1:3" }, { durationMs: 10 }),
    ]
    const result = await run(cells, decodeFrom({ "a-v1": [10, 0.5], "a-v3": [10, 0.25] }))
    expect(result.silenced).toBe(1)
    const samples = await wavSamples(result.blob)
    expect(samples.length).toBe(20 * MS + TARGET_RATE)
    expect(samples[0]).toBe(quantisePcm16(0.5))
    expect(samples.slice(10 * MS, 10 * MS + TARGET_RATE).every((s) => s === 0)).toBe(true)
    expect(samples[10 * MS + TARGET_RATE]).toBe(quantisePcm16(0.25))
  })

  it("sizes the silence off the audible slice, not the whole stored clip", async () => {
    // A two-second recording trimmed to 500–1000 ms: half a second of silence.
    const cells = [
      line("v1", 0, { group: "MAT 1:1" }, { durationMs: 2000, trimStartMs: 500, trimEndMs: 1000 }),
      line("v2", 1, { group: "MAT 1:2" }, { durationMs: 10 }),
    ]
    const samples = await wavSamples((await run(cells, decodeFrom({ "a-v2": [10, 0.25] }))).blob)
    expect(samples.length).toBe(500 * MS + 10 * MS)
    expect(samples.slice(0, 500 * MS).every((s) => s === 0)).toBe(true)
    expect(samples.at(-1)).toBe(quantisePcm16(0.25))
  })

  it("sizes the silence off the decoded samples when the duration is unknown", async () => {
    // No stored length: the export measures the take by decoding it, then
    // leaves it silent.
    const unmeasured = line("v1", 0, { group: "MAT 1:1" })
    delete (unmeasured.attachments!["a-v1"] as { durationMs?: number }).durationMs
    const result = await run(
      [unmeasured, line("v2", 1, { group: "MAT 1:2" }, { durationMs: 20 })],
      decodeFrom({ "a-v1": [30, 0.5], "a-v2": [20, 0.25] }),
    )
    expect(result.silenced).toBe(1)
    const samples = await wavSamples(result.blob)
    expect(samples.length).toBe(30 * MS + 20 * MS)
    expect(samples.slice(0, 30 * MS).every((s) => s === 0)).toBe(true)
    expect(samples[30 * MS]).toBe(quantisePcm16(0.25))
  })

  it("stitches an unvalidated take as before in the default mode", async () => {
    const cells = [line("v1", 0, { group: "MAT 1:1" }, { durationMs: 10 })]
    const result = await run(cells, decodeFrom({ "a-v1": [10, 0.5] }), {})
    expect(result.silenced).toBe(0)
    const samples = await wavSamples(result.blob)
    expect(samples.length).toBe(10 * MS)
    expect(samples.every((s) => s === quantisePcm16(0.5))).toBe(true)
  })

  it("hands over nothing when no recording in the file is approved", async () => {
    const result = await run([line("v1", 0, { group: "MAT 1:1" }, { durationMs: 10 })], decodeFrom({}))
    expect(result).toMatchObject({ chapters: 0, clips: 1, silenced: 1, skipped: 0 })
    expect(result.blob.size).toBe(0)
  })
})
