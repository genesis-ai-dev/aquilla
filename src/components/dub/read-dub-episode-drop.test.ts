// Board 78: reading a drop as one dubbing episode, and the hand-off for
// "Import 2 files", on a made-up miniature in 101's and 306's shape (no
// speaker tags anywhere).

import { describe, expect, it, vi } from "vitest"

import { dubEpisodeImportFrom, readDubEpisodeDrop } from "./read-dub-episode-drop"
import { planEpisode } from "@/lib/dub/dub-episode-import"
import {
  CUE_SHEET_900_CSV, HEARD_900_VTT, SUB_SHEET_900_CSV, SUBTITLES_900_VTT,
} from "@/lib/dub/dub-episode-import.fixtures"
import type { PreparedImportFile } from "@/lib/import/import-service"
import type { FileReference } from "@/lib/parsers/types"
import { parseTextFormat } from "@/lib/parsers/parse-text-formats"

const file = (name: string, text: string) => new File([text], name)
const deps = {
  prepare: async (f: File): Promise<PreparedImportFile> => ({
    fileType: "vtt",
    results: parseTextFormat({ fileType: "vtt", text: await f.text(), name: f.name }) as PreparedImportFile["results"],
  }),
  measureMs: async () => undefined,
}

const SUBS = file("Sample_900_en.vtt", SUBTITLES_900_VTT)
const CUES = file("900_audio_timestamps.vtt", HEARD_900_VTT)
const SUB_SHEET = file("900_split sub_character_camera.csv", SUB_SHEET_900_CSV)
const CUE_SHEET = file("900_DL_camera.csv", CUE_SHEET_900_CSV)

describe("readDubEpisodeDrop", () => {
  it("two VTTs and a subtitle sheet, no speaker tags: an episode", async () => {
    const drop = (await readDubEpisodeDrop([SUB_SHEET, SUBS, CUES], deps))!
    expect([...drop.roles.values()]).toEqual(["cues", "subtitles", "sheet"])
    expect(drop.roles.get("2:900_audio_timestamps.vtt")).toBe("cues")
  })

  it("a spreadsheet with no character column is kept, not used", async () => {
    const drop = (await readDubEpisodeDrop([SUBS, CUES, file("notes.csv", "a,b\n1,2\n")], deps))!
    expect(drop.roles.get("2:notes.csv")).toBe("none")
  })

  it("not an episode: one spreadsheet alone, one VTT, three VTTs", async () => {
    const prepare = vi.fn(deps.prepare)
    expect(await readDubEpisodeDrop([SUB_SHEET], { ...deps, prepare })).toBeNull()
    expect(await readDubEpisodeDrop([SUBS, SUB_SHEET], { ...deps, prepare })).toBeNull()
    expect(await readDubEpisodeDrop([SUBS, CUES, file("c.vtt", HEARD_900_VTT)], { ...deps, prepare })).toBeNull()
    // Decided from the names alone: nothing was read.
    expect(prepare).not.toHaveBeenCalled()
  })

  it("the hand-off imports the cue file as an ordinary file: the Dub sheet's names as speakers, its camera by line id", async () => {
    const drop = (await readDubEpisodeDrop([SUBS, CUES, SUB_SHEET, CUE_SHEET], deps))!
    expect(drop.roles.get("3:900_DL_camera.csv")).toBe("cueSheet")
    const plan = planEpisode(drop.inputs, drop.roles)!
    const importOne = vi.fn(async (_f: File, p: PreparedImportFile) => ({ id: "x", name: p.results[0]!.name }) as FileReference)
    const episode = dubEpisodeImportFrom(drop, plan, drop.roles, importOne)
    await episode.importDub()
    const [cueFile, prepared] = importOne.mock.calls[0]!
    expect(cueFile.name).toBe("900_audio_timestamps.vtt")
    const lines = prepared.results[0]!.strings
    expect(prepared.results[0]!.name).toBe(plan.dubName)
    expect(lines.map((c) => c.speaker)).toEqual(["NAOMI", "TOBIAS", "NAOMI", "INNKEEPER"])
    expect([...episode.dubCameras!.values()].map((c) => c.cameraState)).toEqual(["on", "off", "on", "group"])
    expect([...episode.dubCameras!.keys()]).toEqual(lines.map((c) => c.id))
    expect(episode.sheetRows).toHaveLength(5)
  })
})
