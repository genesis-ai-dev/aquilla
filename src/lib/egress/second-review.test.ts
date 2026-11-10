// AQU-2488 (second review, Nov 9): Data egress's findings of the second
// review ("exports-writers-fixes-findings.md"), each entered where the
// organization's export enters: `buildProjectExport` with the real audio
// assembler, or `runOrgEgress` with what the server really sends.

import { beforeEach, describe, expect, it } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { loadProjectCellFiles } from "@/hooks/useProjectCells"
import { egressRowsOf, egressSelections } from "@/hooks/useOrgEgressData"
import type { CloudProjectSummary } from "@/lib/sync/cloud-projects"
import type { FileAudioAttachmentsResponse } from "@/lib/sync/cell-audio-read-types"
import type { CellRow, FileSummary } from "@/lib/sync/cells-read-types"
import { buildProjectExport, type BuildProjectExportDeps } from "./build-project-export"
import { purgeEgressExportCache } from "./export-cache"
import { runOrgEgress } from "./org-egress"
import type { EgressFileRef, EgressOptions, EgressProjectSelection } from "./types"

const cell = (over: Partial<CellData> = {}): CellData => ({
  id: "c1", fileId: "f1", original: "Hello", translated: "Bonjour", context: "", group: "",
  type: "cue", status: "unvalidated", validationStatus: "none",
  activeValidators: [], validationHistory: [], history: [], threads: [], ...over,
})

const sel = (files: EgressFileRef[]): EgressProjectSelection => ({
  projectId: "p1", projectName: "Project One", sourceLanguage: "en", targetLanguage: "ar", files,
})

const opts = (over: Partial<EgressOptions> = {}): EgressOptions => ({
  textMode: "none", convertFormat: "txt", lanes: ["ar"], includeSourceDocs: false, audioMode: "separate-clips", useCache: true, ...over,
})

/** A listing with one chosen take, `audioId`, on line `cellId`, as the server sends it. */
const listingWith = (cellId: string, audioId: string, over: Record<string, unknown> = {}): FileAudioAttachmentsResponse => ({
  cells: {
    [cellId]: {
      attachments: {
        [audioId]: {
          audioId, url: `frontier-audio://${audioId}.wav`, slot: "recording", mimeType: "audio/wav", voiceId: null,
          referenceAudioId: null, durationMs: 1000, trimStartMs: null, trimEndMs: null, ...over,
        },
      },
      selectedAudioId: audioId,
      selectedGeneratedVoiceAudioId: null,
      audioTimings: {},
    },
  },
})

const deps = (over: Partial<BuildProjectExportDeps> = {}): BuildProjectExportDeps => ({
  jwt: "jwt",
  getToken: async () => "tok",
  freshnessKey: "fresh",
  loadCellFiles: async ({ projectFiles }) =>
    projectFiles.map((f) => ({ fileId: f.id, fileName: f.name, cells: [cell({ id: `c-${f.id}`, fileId: f.id, startTime: 1, endTime: 2 })] })),
  fetchAudioAttachments: async (_p, fileId) => listingWith(`c-${fileId}`, `a-${fileId}`),
  // Each recording's stored bytes name it.
  fetchAudioBytes: async ({ audioId }) => new TextEncoder().encode(audioId),
  decodeAudio: async () => new Float32Array(48_000).fill(0.1),
  ...over,
})

describe("finding 3: two files that share a name each get a folder of their own, and each list names its own recordings", () => {
  it('"Sermon 12.vtt" and "Sermon 12.srt", every clip separately', async () => {
    const { entries } = await buildProjectExport(
      sel([{ id: "f1", name: "Sermon 12.vtt", type: "vtt" }, { id: "f2", name: "Sermon 12.srt", type: "srt" }]),
      opts(),
      deps(),
    )
    const byPath = new Map(entries.map((e) => [e.path, e.data]))
    expect([...byPath.keys()]).toEqual([
      "audio/ar/Sermon-12/L0001_NO_CHARACTER.wav",
      "audio/ar/Sermon-12/manifest.csv",
      "audio/ar/Sermon-12_2/L0001_NO_CHARACTER.wav",
      "audio/ar/Sermon-12_2/manifest.csv",
    ])
    for (const [folder, fileId] of [["audio/ar/Sermon-12", "f1"], ["audio/ar/Sermon-12_2", "f2"]]) {
      const manifest = await (byPath.get(`${folder}/manifest.csv`) as Blob).text()
      const [header, ...rows] = manifest.trim().split("\n")
      const col = header.split(",")
      for (const row of rows.map((r) => r.split(","))) {
        const file = row[col.indexOf("file")]
        // The file the row names is in the same folder, and is this file's recording.
        const data = byPath.get(`${folder}/${file}`)
        expect(data, `${folder}/${file}`).toBeDefined()
        expect(await (data as Blob).text()).toBe(`a-${fileId}`)
        expect(row[col.indexOf("cell_id")]).toBe(`c-${fileId}`)
      }
    }
  })

  it('"Intro" and "intro" are told apart blind to case, as an unpacked zip is', async () => {
    const { entries } = await buildProjectExport(
      sel([{ id: "f1", name: "Intro", type: "vtt" }, { id: "f2", name: "intro", type: "vtt" }]),
      opts(),
      deps(),
    )
    expect(entries.map((e) => e.path)).toEqual([
      "audio/ar/Intro/L0001_NO_CHARACTER.wav", "audio/ar/Intro/manifest.csv",
      "audio/ar/intro_2/L0001_NO_CHARACTER.wav", "audio/ar/intro_2/manifest.csv",
    ])
  })
})

// ── Finding 1: the cache key covers everything the export is built from ────

/** A source row and its Arabic target row, as the cells read sends them. */
function rowsFor(cellId: string, src: Partial<CellRow> = {}): CellRow[] {
  const base = {
    cellId, valueHtml: null, type: "cue", canonicalRef: null, anchorCellId: null, sourceEventId: null,
    lastEditor: null, lastEditAt: 1000, validated: false, wordCount: 1,
  }
  return [
    { ...base, side: "source", targetLang: "", value: `src ${cellId}`, eventId: `src-${cellId}`, ...src } as CellRow,
    { ...base, side: "target", targetLang: "ar", value: `ar ${cellId}`, eventId: `ar-${cellId}`, startMs: src.startMs, endMs: src.endMs } as CellRow,
  ]
}

/** One file's state on the server, as the reads a Data egress run makes return it. */
interface ServerState {
  rows: CellRow[]
  listing: FileAudioAttachmentsResponse
  settings: Record<string, unknown>
  file: Partial<EgressFileRef>
}

const baseState = (): ServerState => ({
  rows: [...rowsFor("c1", { startMs: 0, endMs: 2000 }), ...rowsFor("c2", { startMs: 2000, endMs: 4000, canonicalRef: "GEN 1:31" })],
  listing: { cells: { ...listingWith("c1", "a1").cells, ...listingWith("c2", "a2").cells } },
  settings: { ttsSettings: { voices: [{ id: "v1", name: "Mary", color: "#000", prompt: "" }] } },
  file: {},
})

const fileSummary = (fileId: string): FileSummary => ({
  fileId, projectId: "p1", name: `${fileId}.vtt`, fileType: "vtt", declaredSourceLanguage: "en", declaredTargetLanguage: "ar",
  cellCount: 2, approvedCount: 0, filledCount: 2, wordCount: 2, lastEditAt: 1111,
} as FileSummary)

/** Run Data egress once against `state`, with the real builder; did it replay the cache? */
async function egressOnce(state: ServerState, options: EgressOptions = opts()): Promise<{ fromCache: boolean; built: number }> {
  let built = 0
  // The cells read, answered with the rows the server holds.
  const loadCellFiles: typeof loadProjectCellFiles = (args) => loadProjectCellFiles(args, async () => state.rows)
  const result = await runOrgEgress(
    {
      org: { id: 7, name: "Acme" }, jwt: "jwt", options,
      selections: [{ ...sel([{ id: "f1", name: "f1.vtt", type: "vtt", ...state.file }]) }],
    },
    {
      fetchToken: async () => ({ token: "tok", expiresIn: 900, role: { level: 600, name: "maintainer", source: "org" } }),
      fetchFiles: async () => [fileSummary("f1")],
      fetchSettings: async () => ({ version: 1, updatedAt: "2026-11-09T00:00:00Z", updatedBy: null, settings: state.settings }) as never,
      fetchAudioAttachments: async () => state.listing,
      loadCellFiles,
      buildExport: (selection, options, deps) => {
        built += 1
        return buildProjectExport(selection, options, {
          ...deps, loadCellFiles,
          fetchAudioBytes: async ({ audioId }) => new TextEncoder().encode(audioId), decodeAudio: async () => new Float32Array(48_000).fill(0.1),
        })
      },
      now: () => new Date(2026, 10, 9),
    },
  )
  return { fromCache: result.manifest.projects[0].fromCache, built }
}

/** `state` with one source row of `cellId` changed. */
const withRow = (state: ServerState, cellId: string, change: Partial<CellRow>): ServerState => ({
  ...state,
  rows: state.rows.map((r) => (r.cellId === cellId && r.side === "source" ? { ...r, ...change } : r)),
})
const withTakeField = (state: ServerState, field: Record<string, unknown>): ServerState => ({
  ...state,
  listing: {
    cells: {
      ...state.listing.cells,
      c1: { ...state.listing.cells.c1, attachments: { a1: { ...state.listing.cells.c1.attachments.a1, ...field } } },
    },
  },
})

describe("finding 1: Data egress's cache key covers everything its export is built from", () => {
  beforeEach(async () => {
    await purgeEgressExportCache()
  })

  it("a plain reload with nothing changed replays the cache", async () => {
    expect(await egressOnce(baseState())).toEqual({ fromCache: false, built: 1 })
    expect(await egressOnce(baseState())).toEqual({ fromCache: true, built: 0 })
  })

  const edits: [string, (s: ServerState) => ServerState, EgressOptions?][] = [
    ["a line moved on the timeline (cell.retime)", (s) => withRow(s, "c2", { startMs: 2500, endMs: 4500 })],
    ["a line given a character (cast.assign)", (s) => withRow(s, "c1", { metadata: { cast_name: "JESUS" } })],
    ["a line's timing in one language (cell.lane.retime)", (s) => withRow(s, "c1", { metadata: { target_offset_ms: 300 } })],
    ["an empty line's room in this language", (s) => withRow(s, "c2", { metadata: { "recordings_room_ms:ar": 1500 } })],
    ["a line hidden", (s) => withRow(s, "c2", { hidden: true })],
    ["a take approved", (s) => withTakeField(s, { validatorCount: 2 })],
    ["a take's volume", (s) => withTakeField(s, { gainDb: 3 })],
    ["a take's fade", (s) => withTakeField(s, { fadeInMs: 200 })],
    ["a track renamed", (s) => ({ ...s, file: { trackOverrides: { "target-audio": { name: "Arabic" } } as never } })],
    ["a character renamed", (s) => ({ ...s, settings: { ttsSettings: { voices: [{ id: "v1", name: "Martha", color: "#000", prompt: "" }] } } })],
    ["a chapter boundary moved", (s) => withRow(s, "c2", { canonicalRef: "GEN 2:1" })],
    ["the format settings", (s) => s, opts({ audioFormat: "wav" })],
  ]
  for (const [what, edit, options] of edits) {
    it(`rebuilds after ${what}`, async () => {
      expect((await egressOnce(baseState())).fromCache).toBe(false)
      expect(await egressOnce(edit(baseState()), options ?? opts())).toEqual({ fromCache: false, built: 1 })
    })
  }
})

// ── Finding 7: a file with an audio cue file is timed to its film ──────────

describe("finding 7: Data egress learns that a file has an audio cue file where the workspace does", () => {
  it("from the projects list the server sends (its files listing never lists cue files)", async () => {
    // GET /api/v2/projects, as auth-worker's projects route builds it: the
    // hidden cue file comes with its role and the file it times.
    const projects: CloudProjectSummary[] = [{
      id: "p1", name: "Project One", gitlabProjectId: null,
      files: [
        { id: "f1", name: "Sermon 12.vtt", type: "vtt", cellCount: 2 },
        { id: "cues-f1", name: "Sermon 12 audio.vtt", type: "vtt", cellCount: 500, role: "audio-cues", anchorFileId: "f1" },
      ],
    } as CloudProjectSummary]
    const rows = egressRowsOf(projects, new Map())
    // The cue file is not a row of its own…
    expect(rows.map((r) => r.fileId)).toEqual(["f1"])
    const selections = egressSelections(rows, new Set(["f1"]), new Map())

    const timings: string[] = []
    let filesListing: FileSummary[] = []
    await runOrgEgress(
      { org: { id: 7, name: "Acme" }, jwt: "jwt", options: opts({ useCache: false }), selections },
      {
        fetchToken: async () => ({ token: "tok", expiresIn: 900, role: { level: 600, name: "maintainer", source: "org" } }),
        // …and the files listing (files-read-route) leaves it out.
        fetchFiles: async () => (filesListing = [fileSummary("f1")]),
        // The project chose Free timing, before files had their own choice.
        fetchSettings: async () => ({ version: 1, updatedAt: "2026-11-09T00:00:00Z", updatedBy: null, settings: { audioTimingMode: "audioFirst" } }) as never,
        fetchAudioAttachments: async () => listingWith("c-f1", "a-f1"),
        buildExport: (selection, options, d) =>
          buildProjectExport(selection, options, {
            ...deps(), ...d, loadCellFiles: deps().loadCellFiles,
            assembleAudio: async (args) => {
              timings.push(args.timing)
              return { entries: [], skipped: [], peakPcmBytes: 0 }
            },
          }),
        now: () => new Date(2026, 10, 9),
      },
    )
    expect(filesListing.some((f) => f.role === "audio-cues")).toBe(false)
    // Timed to its film, as the workspace plays it, not by the project's old setting.
    expect(timings).toEqual(["source"])
  })
})
