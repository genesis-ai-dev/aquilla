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
import { HEARD_207_VTT, SHEET_207_CSV, SUBTITLES_207_VTT } from "@/lib/dub/dub-episode-import.fixtures"
import { parseAudioVtt } from "@/lib/import/audio-vtt"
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
    heard: parseAudioVtt(HEARD_207_VTT),
    cueFileName: "207_audio_timestamps.vtt",
    timebase: null,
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
    importDub: vi.fn(async () => { order.push("dub"); return { heardLines: 10 } }),
    linkFilm: vi.fn(async () => { order.push("film") }),
    getToken: async () => "token",
    uploadFilm: vi.fn(async () => "https://audio.example/subs/film.mp4"),
    ...over,
  }
  return { d, order }
}

beforeEach(() => {
  toastCalls.length = 0
  vi.stubGlobal("navigator", { onLine: true })
})

describe("startDubEpisodeImport", () => {
  it("imports the Subtitles file, hands it to the workspace to open, and queues the rest", async () => {
    const opened = vi.fn()
    const ep = episode()
    const job = await startDubEpisodeImport(ep, opened)
    expect(job).toEqual({ episode: ep, fileId: "subs", toastId: "t1" })
    expect(opened).toHaveBeenCalledWith({ id: "subs", name: "207 · Subtitles" })
    expect(toastCalls[0]).toMatchObject({ kind: "add", title: "Importing 207 · Subtitles…" })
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
  it("the sheet, then the Dub with the sheet's answers, then the film, in one toast", async () => {
    const film = new File(["x"], "207.mp4", { type: "video/mp4" })
    const { d, order } = deps()
    await finishDubEpisodeImport({ episode: episode({ film }), fileId: "subs", toastId: "t1" }, d)
    expect(order).toEqual(["sheet", "dub", "film"])

    const [plan, opts] = vi.mocked(d.importCharacters).mock.calls[0]!
    expect(opts).toEqual({ toastId: "t1" })
    expect(plan.unmatchedRows).toEqual([])
    expect(plan.assignments).toHaveLength(12)

    const [parsed, cueFile, timebase, dubOpts] = vi.mocked(d.importDub).mock.calls[0]!
    expect(parsed.cues).toHaveLength(11)
    expect(cueFile).toBe("207_audio_timestamps.vtt")
    expect(timebase).toBeNull()
    expect(dubOpts).toMatchObject({ toastId: "t1", dubName: "207 · Dub" })
    // The camera the Dub takes comes from what the sheet just wrote.
    expect(dubOpts.subtitleOverrides?.get("sub-0")).toEqual({ castName: "SCRIBE ROMAN MAN", cameraState: "on" })

    expect(d.linkFilm).toHaveBeenCalledWith("https://audio.example/subs/film.mp4", "subs")
    expect(toastCalls.at(-1)).toMatchObject({
      kind: "update", type: "success",
      title: "207 · Subtitles and 207 · Dub are in, linked. 10 heard lines match a subtitle.",
    })
  })

  it("a Dub sheet's camera goes to the Dub step beside the cues (101's shape)", async () => {
    const dubCameras = new Map([["c-1", "off" as const]])
    const { d } = deps()
    await finishDubEpisodeImport({ episode: episode({ dubCameras }), fileId: "subs", toastId: "t1" }, d)
    expect(vi.mocked(d.importDub).mock.calls[0]![3].dubCameras).toBe(dubCameras)
  })

  it("a sheet that is not this file's is left off, said so, and the Dub is still made", async () => {
    const { d, order } = deps({ cells: SUBTITLE_CELLS.slice(0, 3) })
    await finishDubEpisodeImport({ episode: episode(), fileId: "subs", toastId: "t1" }, d)
    expect(order).toEqual(["dub"])
    expect(toastCalls).toContainEqual(expect.objectContaining({
      kind: "add", type: "warning",
      title: "The subtitle character sheet doesn't fit 207 · Subtitles, so it wasn't applied. Import it with Import characters.",
    }))
    expect(vi.mocked(d.importDub).mock.calls[0]![3].subtitleOverrides).toBeUndefined()
  })

  it("a Dub that wasn't made says how to add it later; the film is still linked", async () => {
    const film = new File(["x"], "207.mp4", { type: "video/mp4" })
    const { d, order } = deps({ importDub: vi.fn(async () => null) })
    await finishDubEpisodeImport({ episode: episode({ film, sheetRows: null }), fileId: "subs", toastId: "t1" }, d)
    expect(order).toEqual(["film"])
    expect(toastCalls).toContainEqual(expect.objectContaining({
      type: "warning", title: "207 · Subtitles is in, but its Dub wasn't made. Add it on the timeline with Sources › Source cues.",
    }))
    expect(toastCalls.some((c) => c.type === "success")).toBe(false)
  })

  it("a film that can't be linked is said, and the episode still finishes", async () => {
    const film = new File(["x"], "207.mp4", { type: "video/mp4" })
    const { d } = deps({ uploadFilm: vi.fn(async () => { throw new Error("offline") }) })
    await finishDubEpisodeImport({ episode: episode({ film }), fileId: "subs", toastId: "t1" }, d)
    expect(toastCalls).toContainEqual(expect.objectContaining({
      type: "warning", title: "The film couldn't be linked to 207 · Subtitles. Link it with Film on the timeline.",
    }))
    expect(toastCalls.at(-1)).toMatchObject({ type: "success" })
  })
})
