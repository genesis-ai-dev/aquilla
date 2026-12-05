import { describe, expect, it } from "vitest"

import { parseAudioVtt } from "@/lib/import/audio-vtt"
import { parseCsvToSheet } from "@/lib/parsers/spreadsheet"
import { parseTextFormat } from "@/lib/parsers/parse-text-formats"
import {
  changeRole,
  detectEpisodeRoles,
  episodeClock,
  episodeNameFrom,
  everyCueHasSpeaker,
  planEpisode,
  readEpisodeSheet,
  roleOptions,
  type EpisodeInput,
} from "./dub-episode-import"
import { HEARD_207_VTT, SHEET_207_CSV, SUBTITLES_207_VTT } from "./dub-episode-import.fixtures"

const SUB_NAME = "TheChosen_207_en_SingleSpeaker_v2.vtt"
const CUE_NAME = "207_audio_timestamps.vtt"
const SHEET_NAME = "207_subs_split_camera.xlsx"

function subtitleInput(key: string, name: string, text: string): EpisodeInput {
  return {
    key,
    name,
    kind: "subtitle",
    subtitleCues: parseTextFormat({ fileType: "vtt", text, name })[0]!.strings,
    heardCues: parseAudioVtt(text).cues,
  }
}

function sheetInput(): EpisodeInput {
  const sheet = readEpisodeSheet([parseCsvToSheet(SHEET_207_CSV, SHEET_NAME)])!
  return { key: "sheet", name: SHEET_NAME, kind: "sheet", sheetRows: sheet.rows, sheetHasCamera: sheet.hasCamera }
}

const SUBS = subtitleInput("subs", SUB_NAME, SUBTITLES_207_VTT)
const CUES = subtitleInput("cues", CUE_NAME, HEARD_207_VTT)
const SHEET = sheetInput()
const FILM: EpisodeInput = { key: "film", name: "TheChosen_207.mp4", kind: "film", durationSec: 42 * 60 + 6.4 }

describe("reading each file's role from its contents", () => {
  it("a VTT with a speaker on every cue is the dubbing cue file; the other is the subtitle file", () => {
    expect(everyCueHasSpeaker(CUES.heardCues)).toBe(true)
    expect(everyCueHasSpeaker(SUBS.heardCues)).toBe(false)
    // Names don't matter: the cue file dropped first, under a misleading name.
    const renamed = { ...CUES, name: "subtitles.vtt" }
    const roles = detectEpisodeRoles([renamed, SUBS, SHEET, FILM])!
    expect(Object.fromEntries(roles)).toEqual({ cues: "cues", subs: "subtitles", sheet: "sheet", film: "film" })
  })

  it("the sheet and the film are optional", () => {
    expect(Object.fromEntries(detectEpisodeRoles([SUBS, CUES])!)).toEqual({ subs: "subtitles", cues: "cues" })
  })

  it("is not an episode without a cue file, with two of anything, or with only a cue file", () => {
    expect(detectEpisodeRoles([SUBS, subtitleInput("b", "b.vtt", SUBTITLES_207_VTT)])).toBeNull()
    expect(detectEpisodeRoles([CUES])).toBeNull()
    expect(detectEpisodeRoles([SUBS, CUES, SHEET, { ...SHEET, key: "sheet2" }])).toBeNull()
    expect(detectEpisodeRoles([SUBS, CUES, FILM, { ...FILM, key: "film2" }])).toBeNull()
    expect(detectEpisodeRoles([SUBS, CUES, subtitleInput("c2", "c2.vtt", HEARD_207_VTT)])).toBeNull()
  })

  it("an SRT can be the subtitle file, never the cue file", () => {
    const srt: EpisodeInput = { ...SUBS, key: "srt", name: "ep.srt", heardCues: undefined }
    expect(roleOptions(srt)).toEqual(["subtitles", "none"])
    expect(roleOptions(CUES)).toEqual(["subtitles", "cues", "none"])
    expect(roleOptions(SHEET)).toEqual(["sheet", "none"])
    expect(roleOptions(FILM)).toEqual(["film", "none"])
  })
})

describe("changing a role with its menu", () => {
  const inputs = [SUBS, CUES, SHEET]
  const roles = detectEpisodeRoles(inputs)!

  it("swaps with the file that held the role", () => {
    const next = changeRole(inputs, roles, "cues", "subtitles")
    expect(next.get("cues")).toBe("subtitles")
    // The plain subtitle file can't be a cue file, so it is left out.
    expect(next.get("subs")).toBe("none")
    expect(planEpisode(inputs, next)).toBeNull()
  })

  it("leaving a file out takes its row out of the plan", () => {
    const next = changeRole(inputs, roles, "sheet", "none")
    const plan = planEpisode(inputs, next)!
    expect(plan.sheet).toBeNull()
    expect(plan.dubOnly).toEqual([])
    expect(plan.dubTakesCamera).toBe(false)
  })
})

describe("what the preview says (207 excerpt)", () => {
  const plan = planEpisode([SUBS, CUES, SHEET, FILM], detectEpisodeRoles([SUBS, CUES, SHEET, FILM])!)!

  it("names the two files after the subtitle file", () => {
    expect(episodeNameFrom(SUB_NAME)).toBe("TheChosen_207_en_SingleSpeaker_v2")
    expect(plan.subtitlesName).toBe("TheChosen_207_en_SingleSpeaker_v2 · Subtitles")
    expect(plan.dubName).toBe("TheChosen_207_en_SingleSpeaker_v2 · Dub")
  })

  it("counts each file", () => {
    expect(plan.subtitles).toMatchObject({ fileName: SUB_NAME, lines: 12 })
    expect(episodeClock(plan.subtitles.firstStartSec)).toBe("0:37")
    expect(episodeClock(plan.subtitles.lastEndSec)).toBe("10:50")
    expect(plan.cues).toMatchObject({ fileName: CUE_NAME, lines: 11 })
    expect(plan.sheet).toMatchObject({ fileName: SHEET_NAME, rows: 12, characters: 5, hasCamera: true })
    expect(plan.dubSheet).toEqual({ fromFileName: CUE_NAME, characters: 6 })
    expect(plan.film).toEqual({ key: "film", fileName: "TheChosen_207.mp4", durationSec: 42 * 60 + 6.4 })
    expect(episodeClock(plan.film!.durationSec!)).toBe("42:06")
  })

  it("lines up by time with today's auto-linker: every heard line but the background one", () => {
    // 192 ("Is there anything else you'd like to report?") has no subtitle.
    expect(plan.lineUp).toEqual({ matched: 10, unmatched: 1 })
  })

  it("lists the characters only on the dub sheet, with their lines", () => {
    expect(plan.dubOnly).toEqual([
      { name: "ROMAN SOLDIER #1", lines: 1 },
      { name: "ROMAN SOLDIER #3", lines: 1 },
    ])
    // The subtitle sheet has a camera; the cue file never does.
    expect(plan.dubTakesCamera).toBe(true)
  })

  it("compares names case and spacing aside", () => {
    const shouty = subtitleInput("cues", CUE_NAME, HEARD_207_VTT.replace("<v ROMAN SOLDIER #1>", "<v roman  soldier #1>"))
    const sheetWithSoldier: EpisodeInput = {
      ...SHEET,
      sheetRows: [...SHEET.sheetRows!, { ...SHEET.sheetRows![0]!, castName: "ROMAN SOLDIER #1", rowNumber: 99 }],
    }
    const p = planEpisode([SUBS, shouty, sheetWithSoldier], detectEpisodeRoles([SUBS, shouty, sheetWithSoldier])!)!
    expect(p.dubOnly.map((d) => d.name)).toEqual(["ROMAN SOLDIER #3"])
  })
})

describe("episodeClock", () => {
  it("m:ss under the hour, h:mm:ss over", () => {
    expect(episodeClock(37.329)).toBe("0:37")
    expect(episodeClock(40 * 60 + 23.9)).toBe("40:23")
    expect(episodeClock(3600 + 65)).toBe("1:01:05")
    expect(episodeClock(Number.NaN)).toBe("0:00")
  })
})
