// AQU-2488 (second review, Nov 9): Data egress's findings of the second
// review ("exports-writers-fixes-findings.md"), each entered where the
// organization's export enters: `buildProjectExport` with the real audio
// assembler, or `runOrgEgress` with what the server really sends.

import { describe, expect, it } from "vitest"
import type { CellData } from "@/hooks/useCells"
import type { FileAudioAttachmentsResponse } from "@/lib/sync/cell-audio-read-types"
import { buildProjectExport, type BuildProjectExportDeps } from "./build-project-export"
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
