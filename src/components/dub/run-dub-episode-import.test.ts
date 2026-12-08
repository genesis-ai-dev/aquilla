// Board 78, "Import 2 files": the run's order and its one toast.

import { beforeEach, describe, expect, it, vi } from "vitest"

const toastCalls: { kind: "add" | "update"; title: string; type?: string }[] = []
vi.mock("@/components/ui/toast", () => ({
  toast: {
    add: vi.fn((o: { title: string; type?: string }) => { toastCalls.push({ kind: "add", title: o.title, type: o.type }); return "t1" }),
    update: vi.fn((_id: string, o: { title: string; type?: string }) => { toastCalls.push({ kind: "update", title: o.title, type: o.type }) }),
  },
}))

import { finishDubEpisodeImport, startDubEpisodeImport, type FinishDubEpisodeDeps } from "./run-dub-episode-import"
import { readEpisodeSheet, type DubEpisodeImport } from "@/lib/dub/dub-episode-import"
import { SHEET_207_CSV, SUBTITLES_207_VTT } from "@/lib/dub/dub-episode-import.fixtures"
import { parseCsvToSheet } from "@/lib/parsers/spreadsheet"
import { parseTextFormat } from "@/lib/parsers/parse-text-formats"
import type { FileReference } from "@/lib/parsers/types"

const SUBTITLE_CELLS = parseTextFormat({ fileType: "vtt", text: SUBTITLES_207_VTT, name: "s.vtt" })[0]!.strings
  .map((s, i) => ({ cellId: `sub-${i}`, startTime: s.start, original: s.original }))
const SHEET_ROWS = readEpisodeSheet([parseCsvToSheet(SHEET_207_CSV, "sheet.csv")])!.rows

function episode(over: Partial<DubEpisodeImport> = {}): DubEpisodeImport {
  return {
    episodeName: "207",
    subtitlesName: "207 · Subtitles",
    dubName: "207 · Dub",
    subtitleLines: SUBTITLE_CELLS.length,
    importSubtitles: vi.fn(async () => ({ id: "subs", name: "207 · Subtitles" }) as FileReference),
    importDub: vi.fn(async () => ({ id: "dub", name: "207 · Dub" }) as FileReference),
    sheetRows: SHEET_ROWS,
    dubCameras: null,
    film: null,
    ...over,
  }
}

function deps(over: Partial<FinishDubEpisodeDeps> = {}) {
  const order: string[] = []
  const d: FinishDubEpisodeDeps = {
    projectId: "p1",
    cells: SUBTITLE_CELLS,
    importCharacters: vi.fn(async () => { order.push("sheet") }),
    setCameras: vi.fn(async () => { order.push("cameras") }),
    linkFilm: vi.fn(async (_url: string, id: string) => { order.push(`film:${id}`) }),
    getToken: async () => "token",
    uploadFilm: vi.fn(async (_f: File, id: string) => `https://audio.example/${id}/film.mp4`),
    ...over,
  }
  return { d, order }
}

beforeEach(() => {
  toastCalls.length = 0
  vi.stubGlobal("navigator", { onLine: true })
})

const JOB = { fileId: "subs", dubFileId: "dub", toastId: "t1" }

describe("startDubEpisodeImport", () => {
  it("makes both files, each on its own, hands them to the workspace to open, and queues the rest", async () => {
    const imported = vi.fn()
    const ep = episode()
    const job = await startDubEpisodeImport(ep, imported)
    expect(job).toEqual({ episode: ep, fileId: "subs", dubFileId: "dub", toastId: "t1" })
    expect(imported).toHaveBeenCalledWith([{ id: "subs", name: "207 · Subtitles" }, { id: "dub", name: "207 · Dub" }])
    expect(toastCalls[0]).toMatchObject({ kind: "add", title: "Importing 207 · Subtitles…" })
  })

  it("a Dub that fails: the Subtitles file still opens, and the run goes on without it", async () => {
    const imported = vi.fn()
    const job = await startDubEpisodeImport(episode({ importDub: vi.fn(async () => { throw new Error("413") }) }), imported)
    expect(job).toMatchObject({ fileId: "subs", dubFileId: null })
    expect(imported).toHaveBeenCalledWith([{ id: "subs", name: "207 · Subtitles" }])
  })

  it("nothing made: says why in the same toast, and queues nothing", async () => {
    const job = await startDubEpisodeImport(episode({ importSubtitles: vi.fn(async () => { throw new Error("413") }) }), vi.fn())
    expect(job).toBeNull()
    expect(toastCalls.at(-1)).toMatchObject({ kind: "update", type: "error", title: "Couldn't import 207 · Subtitles: 413" })
  })

  it("offline: refuses before anything is written", async () => {
    vi.stubGlobal("navigator", { onLine: false })
    const ep = episode()
    expect(await startDubEpisodeImport(ep, vi.fn())).toBeNull()
    expect(ep.importSubtitles).not.toHaveBeenCalled()
  })
})

describe("finishDubEpisodeImport", () => {
  it("the sheet on the Subtitles, then the film uploaded once and linked on each file, in one toast", async () => {
    const film = new File(["x"], "207.mp4", { type: "video/mp4" })
    const { d, order } = deps()
    await finishDubEpisodeImport({ episode: episode({ film }), ...JOB }, d)
    expect(order).toEqual(["sheet", "film:subs", "film:dub"])

    const [plan, opts] = vi.mocked(d.importCharacters).mock.calls[0]!
    expect(opts).toEqual({ toastId: "t1" })
    expect(plan.unmatchedRows).toEqual([])
    expect(plan.assignments).toHaveLength(12)

    // One upload, stored under the Subtitles file; both files link that address.
    expect(d.uploadFilm).toHaveBeenCalledTimes(1)
    expect(d.uploadFilm).toHaveBeenCalledWith(film, "subs")
    expect(d.linkFilm).toHaveBeenCalledWith("https://audio.example/subs/film.mp4", "subs")
    expect(d.linkFilm).toHaveBeenCalledWith("https://audio.example/subs/film.mp4", "dub")
    expect(d.setCameras).not.toHaveBeenCalled()
    expect(toastCalls.at(-1)).toMatchObject({
      kind: "update", type: "success",
      title: "207 · Subtitles and 207 · Dub are in. To show one on the other, add it in References.",
    })
  })

  it("a Dub sheet's camera is written on the Dub's own lines (101's shape)", async () => {
    const dubCameras = new Map([["c-1", { castName: "NAOMI", cameraState: "off" as const }]])
    const { d } = deps()
    await finishDubEpisodeImport({ episode: episode({ dubCameras }), ...JOB }, d)
    expect(d.setCameras).toHaveBeenCalledWith("dub", dubCameras)
  })

  it("a sheet that is not this file's is left off and said so", async () => {
    const { d, order } = deps({ cells: SUBTITLE_CELLS.slice(0, 3) })
    await finishDubEpisodeImport({ episode: episode(), ...JOB }, d)
    expect(order).toEqual([])
    expect(toastCalls).toContainEqual(expect.objectContaining({
      kind: "add", type: "warning",
      title: "The subtitle character sheet doesn't fit 207 · Subtitles, so it wasn't applied. Import it with Import characters.",
    }))
  })

  it("a Dub that wasn't made says how to add it later; the film is still linked to the Subtitles", async () => {
    const film = new File(["x"], "207.mp4", { type: "video/mp4" })
    const { d, order } = deps()
    await finishDubEpisodeImport({ episode: episode({ film, sheetRows: null }), ...JOB, dubFileId: null }, d)
    expect(order).toEqual(["film:subs"])
    expect(toastCalls).toContainEqual(expect.objectContaining({
      type: "warning", title: "207 · Subtitles is in, but its Dub wasn't made. Import its cue file on its own.",
    }))
    expect(toastCalls.some((c) => c.type === "success")).toBe(false)
  })

  it("a film that can't be linked is said for each file, and the episode still finishes", async () => {
    const film = new File(["x"], "207.mp4", { type: "video/mp4" })
    const { d } = deps({ uploadFilm: vi.fn(async () => { throw new Error("offline") }) })
    await finishDubEpisodeImport({ episode: episode({ film }), ...JOB }, d)
    expect(d.uploadFilm).toHaveBeenCalledTimes(1)
    expect(toastCalls).toContainEqual(expect.objectContaining({
      type: "warning", title: "The film couldn't be linked to 207 · Subtitles. Link it with Film on the timeline.",
    }))
    expect(toastCalls).toContainEqual(expect.objectContaining({
      type: "warning", title: "The film couldn't be linked to 207 · Dub. Link it with Film on the timeline.",
    }))
    expect(toastCalls.at(-1)).toMatchObject({ type: "success" })
  })
})
