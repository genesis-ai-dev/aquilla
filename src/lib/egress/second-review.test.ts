// AQU-2488 (second review, Nov 9): Data egress's findings of the second
// review ("exports-writers-fixes-findings.md"), each entered where the
// organization's export enters: `buildProjectExport` with the real audio
// assembler, or `runOrgEgress` with what the server really sends.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { loadProjectCellFiles } from "@/hooks/useProjectCells"
import { egressRowsOf, egressSelections } from "@/hooks/useOrgEgressData"
import type { CloudProjectSummary } from "@/lib/sync/cloud-projects"
import type { FileAudioAttachmentsResponse } from "@/lib/sync/cell-audio-read-types"
import type { CellRow, FileSummary } from "@/lib/sync/cells-read-types"
import { SourceExportError } from "@/lib/sync/source-export"
import { LinesReadOnce, buildProjectExport, type BuildProjectExportDeps } from "./build-project-export"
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
  /** AQU-2488 (fifth review, Nov 10): what the export route decides by: the
   *  person's role (absent: maintainer), the organization's export floor
   *  (absent: none set, so the route's maintainer), whether an original is
   *  stored (absent: it is), and a failure that may clear (503). */
  role?: number
  exportMinRole?: number | null
  stored?: boolean
  flaky?: true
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

/** How many times a file's lines were read, across the runs since it was set to 0. */
let cellReads = 0

/** What a fetch of the file's original package gets from the export route,
 *  decided as the route decides it. */
const routeError = (state: ServerState): SourceExportError | null => {
  if ((state.role ?? 600) < (state.exportMinRole ?? 600)) return new SourceExportError("no", 403)
  if (state.stored === false) return new SourceExportError("no", 404)
  return state.flaky ? new SourceExportError("no", 503) : null
}

/** Why the last run's files left something out, in its manifest. */
let lastSkips: string[] = []

/** Run Data egress once against `state`, with the real builder; did it replay the cache? */
async function egressOnce(state: ServerState, options: EgressOptions = opts()): Promise<{ fromCache: boolean; built: number }> {
  let built = 0
  // The cells read, answered with the rows the server holds (and counted:
  // AQU-2488, third review, Nov 10).
  const loadCellFiles: typeof loadProjectCellFiles = (args) => {
    cellReads += 1
    return loadProjectCellFiles(args, async () => state.rows)
  }
  const result = await runOrgEgress(
    {
      org: { id: 7, name: "Acme" }, jwt: "jwt", options,
      selections: [{ ...sel([{ id: "f1", name: "f1.vtt", type: "vtt", ...state.file }]) }],
    },
    {
      fetchToken: async () => ({ token: "tok", expiresIn: 900, role: { level: state.role ?? 600, name: "member", source: "org" } }),
      fetchFiles: async () => [{ ...fileSummary("f1"), hasOriginalSource: state.stored !== false }],
      fetchSettings: async () => ({
        version: 1, updatedAt: "2026-11-09T00:00:00Z", updatedBy: null, settings: state.settings,
        orgPolicy: { exportMinRole: state.exportMinRole ?? null },
      }) as never,
      fetchAudioAttachments: async () => state.listing,
      loadCellFiles,
      buildExport: (selection, options, deps) => {
        built += 1
        return buildProjectExport(selection, options, {
          ...deps, loadCellFiles,
          fetchAudioBytes: async ({ audioId }) => new TextEncoder().encode(audioId), decodeAudio: async () => new Float32Array(48_000).fill(0.1),
          fetchSidecar: async () => {
            const err = routeError(state)
            if (err) throw err
            return new ArrayBuffer(4)
          },
          exportDocxFn: async () => ({ blob: new Blob(["the document, translated"]) }),
        })
      },
      now: () => new Date(2026, 10, 9),
    },
  )
  const project = result.manifest.projects[0]
  lastSkips = project.files.flatMap((f) => f.skipped.map((sk) => sk.reason))
  return { fromCache: project.fromCache, built }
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

// ── Finding 6: a film episode's stems run the film's length in Data egress too ──

describe("finding 6: Data egress reads a film's length from what its file stores", () => {
  it("an uploaded film's Voice timeline stems last the film's 30 s, not to the last line", async () => {
    const FILM_ID = "audio-f1-1690000000-film.mp4"
    const film = `frontier-audio://${FILM_ID}`
    const TAKE = "audio-c1-1700000000-take"
    // As the import writes it: the film's sound on each line as its Source
    // audio, with the length measured at import; a dub take on line 1.
    const source = (lo: number, hi: number) => ({
      audioId: FILM_ID, url: film, slot: "recording", mimeType: "video/mp4", voiceId: null, referenceAudioId: null,
      durationMs: 30_000, trimStartMs: lo, trimEndMs: hi, role: "source",
    })
    const listing: FileAudioAttachmentsResponse = {
      cells: {
        c1: {
          // (A take's id names its line, which is how a media line tells it from its Source audio.)
          attachments: { [FILM_ID]: source(0, 2000), ...listingWith("c1", TAKE, { role: "dub" }).cells.c1.attachments },
          selectedAudioId: TAKE, selectedGeneratedVoiceAudioId: null, audioTimings: {},
        },
        c2: { attachments: { [FILM_ID]: source(2000, 4000) }, selectedAudioId: FILM_ID, selectedGeneratedVoiceAudioId: null, audioTimings: {} },
      },
    } as unknown as FileAudioAttachmentsResponse
    const media = (id: string, start: number, end: number) => cell({ id, fileId: "f1", medium: "media", startTime: start, endTime: end })
    const { entries, report } = await buildProjectExport(
      sel([{ id: "f1", name: "Episode 1.mp4", type: "video", coreMediaUrl: film }]),
      opts({ audioMode: "voice-timeline" }),
      deps({
        loadCellFiles: async () => [{ fileId: "f1", fileName: "Episode 1.mp4", cells: [media("c1", 0, 2), media("c2", 2, 4)] }],
        fetchAudioAttachments: async () => listing,
      }),
    )
    const stem = entries.find((e) => e.path.endsWith(".wav"))
    expect(stem, JSON.stringify({ paths: entries.map((e) => e.path), report })).toBeDefined()
    const bytes = new Uint8Array(await (stem!.data as Blob).arrayBuffer())
    // A 16-bit mono WAV: its data chunk's size says how long it is.
    const view = new DataView(bytes.buffer)
    let at = 12
    let seconds = 0
    while (at + 8 <= bytes.length) {
      const id = String.fromCharCode(...bytes.subarray(at, at + 4))
      const size = view.getUint32(at + 4, true)
      if (id === "data") seconds = size / 2 / 48_000
      at += 8 + size + (size % 2)
    }
    expect(seconds).toBe(30)
  })
})

// ── Finding 10: Data egress's `approved` uses the project's own requirement ──

describe("finding 10: Data egress calls a take approved by the project's own requirement, as the app does", () => {
  const approvedColumn = async (settingsResponse: Record<string, unknown>): Promise<string> => {
    let manifest = ""
    await runOrgEgress(
      { org: { id: 7, name: "Acme" }, jwt: "jwt", options: opts({ useCache: false }), selections: [sel([{ id: "f1", name: "f1.vtt", type: "vtt" }])] },
      {
        fetchToken: async () => ({ token: "tok", expiresIn: 900, role: { level: 600, name: "maintainer", source: "org" } }),
        fetchFiles: async () => [fileSummary("f1")],
        fetchSettings: async () => ({ version: 1, updatedAt: "2026-11-09T00:00:00Z", updatedBy: null, ...settingsResponse }) as never,
        // One take with one approval.
        fetchAudioAttachments: async () => listingWith("c-f1", "a-f1", { validatorCount: 1 }),
        buildExport: async (selection, options, d) => {
          const built = await buildProjectExport(selection, options, { ...deps(), ...d, loadCellFiles: deps().loadCellFiles })
          manifest = await (built.entries.find((e) => e.path.endsWith("manifest.csv"))!.data as Blob).text()
          return built
        },
        now: () => new Date(2026, 10, 9),
      },
    )
    const [header, row] = manifest.trim().split("\n").map((l) => l.split(","))
    return row[header.indexOf("approved")]
  }

  it("one approval is not enough where the project asks for two", async () => {
    expect(await approvedColumn({ settings: { validationCountAudio: 2 } })).toBe("no")
    expect(await approvedColumn({ settings: { validationCountAudio: 1 } })).toBe("yes")
  })

  it("…or where the project sets none and its organization's default asks for two", async () => {
    expect(await approvedColumn({ settings: {}, orgValidationCountAudio: 2 })).toBe("no")
    expect(await approvedColumn({ settings: {} })).toBe("yes")
  })
})

// ── Third review (Nov 10), finding 2: a stable skip replays the cache ───────

describe("third review, finding 2: a document whose original is missing or blocked still replays the cache", () => {
  beforeEach(async () => {
    await purgeEgressExportCache()
  })

  for (const [what, server] of [
    ["missing (404, imported before round-trip support)", { stored: false }], ["blocked by the organization (403)", { role: 400 }],
  ] as const) {
    it(`its original package ${what}: built once, then replayed`, async () => {
      const state = { ...docx(), ...server }
      expect(await egressOnce(state, original)).toMatchObject({ fromCache: false, built: 1 })
      expect(await egressOnce(state, original)).toMatchObject({ fromCache: true, built: 0 })
      expect(await egressOnce(state, original)).toMatchObject({ fromCache: true, built: 0 })
    })
  }

  it("…while a failure that could go the other way next time is never replayed", async () => {
    const state: ServerState = { ...docx(), flaky: true }
    expect(await egressOnce(state, original)).toMatchObject({ fromCache: false, built: 1 })
    expect(await egressOnce(state, original)).toMatchObject({ fromCache: false, built: 1 })
  })
})

/** A Word document, its text in its original package, its audio clip by clip. */
const docx = (): ServerState => ({ ...baseState(), file: { name: "f1.docx", type: "docx" } })
const original = opts({ textMode: "original" })

// ── Fourth review (Nov 10), finding 4: what the person may export is in the key ─
// AQU-2488 (fifth review, Nov 10, finding 3): read from what the run already
// holds, the person's role, the organization's floor and the files listing,
// with no request to the export route of its own.

describe("fourth review, finding 4: a document the organization blocked is exported once the block is lifted", () => {
  beforeEach(async () => {
    await purgeEgressExportCache()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("blocked: built without it, then replayed; the floor lowered: built again with it, then replayed", async () => {
    const blocked: ServerState = { ...docx(), role: 400 }
    expect(await egressOnce(blocked, original)).toEqual({ fromCache: false, built: 1 })
    expect(lastSkips).toEqual(["export blocked by org policy (HTTP 403)"])
    expect(await egressOnce(blocked, original)).toEqual({ fromCache: true, built: 0 })
    // The admin lowers the export floor; no line is edited.
    const allowed: ServerState = { ...docx(), role: 400, exportMinRole: 300 }
    expect(await egressOnce(allowed, original)).toEqual({ fromCache: false, built: 1 })
    expect(lastSkips).toEqual([])
    expect(await egressOnce(allowed, original)).toEqual({ fromCache: true, built: 0 })
  })

  it("…and the same when the person is promoted past the floor", async () => {
    expect(await egressOnce({ ...docx(), role: 400 }, original)).toEqual({ fromCache: false, built: 1 })
    expect(await egressOnce({ ...docx(), role: 600 }, original)).toEqual({ fromCache: false, built: 1 })
    expect(lastSkips).toEqual([])
    expect(await egressOnce({ ...docx(), role: 600 }, original)).toEqual({ fromCache: true, built: 0 })
  })

  it("its original stored at last (a re-import): built again with it", async () => {
    expect(await egressOnce({ ...docx(), stored: false }, original)).toEqual({ fromCache: false, built: 1 })
    expect(await egressOnce({ ...docx(), stored: false }, original)).toEqual({ fromCache: true, built: 0 })
    expect(await egressOnce(docx(), original)).toEqual({ fromCache: false, built: 1 })
    expect(lastSkips).toEqual([])
  })

  it("its source document too, when source documents are asked for", async () => {
    const withSource = opts({ includeSourceDocs: true })
    expect(await egressOnce({ ...docx(), role: 400 }, withSource)).toEqual({ fromCache: false, built: 1 })
    expect(await egressOnce({ ...docx(), role: 400 }, withSource)).toEqual({ fromCache: true, built: 0 })
    expect(await egressOnce({ ...docx(), role: 400, exportMinRole: 400 }, withSource)).toEqual({ fromCache: false, built: 1 })
    expect(lastSkips).toEqual([])
  })

  it("the cache key asks the export route nothing: a replayed project makes no request to it", async () => {
    const asked = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no request was expected"))
    expect(await egressOnce(docx(), original)).toEqual({ fromCache: false, built: 1 })
    expect(await egressOnce(docx(), original)).toEqual({ fromCache: true, built: 0 })
    expect(asked).not.toHaveBeenCalled()
  })
})

// ── Third review (Nov 10), finding 3: a rebuilt project reads its lines once ─

describe("third review, finding 3: the lines read for the cache key are the ones a rebuild is made from", () => {
  beforeEach(async () => {
    await purgeEgressExportCache()
    cellReads = 0
  })

  it("text and audio of one file: one read when it is rebuilt, one when it replays", async () => {
    const both = opts({ textMode: "convert", convertFormat: "txt" })
    expect(await egressOnce(baseState(), both)).toEqual({ fromCache: false, built: 1 })
    expect(cellReads).toBe(1)
    cellReads = 0
    expect(await egressOnce(baseState(), both)).toEqual({ fromCache: true, built: 0 })
    expect(cellReads).toBe(1)
    // …and an edit since still rebuilds, from one read.
    cellReads = 0
    expect(await egressOnce(withRow(baseState(), "c2", { startMs: 2500, endMs: 4500 }), both)).toEqual({ fromCache: false, built: 1 })
    expect(cellReads).toBe(1)
  })

  it("with the cache off nothing is probed, and the build reads the lines itself, once", async () => {
    expect(await egressOnce(baseState(), opts({ useCache: false }))).toEqual({ fromCache: false, built: 1 })
    expect(cellReads).toBe(1)
  })

  it("what is kept between the probe and the build is bounded; past the bound a unit is read again", () => {
    const kept = new LinesReadOnce(3)
    const lines = (n: number) => Array.from({ length: n }, (_, i) => cell({ id: `c${i}` }))
    kept.keep("f1", "ar", lines(2))
    kept.keep("f2", "ar", lines(2))
    expect(kept.cells).toBe(2)
    expect(kept.take("f2", "ar")).toBeUndefined()
    expect(kept.take("f1", "ar")).toHaveLength(2)
    // Taken once, and let go.
    expect(kept.take("f1", "ar")).toBeUndefined()
    expect(kept.cells).toBe(0)
  })
})
