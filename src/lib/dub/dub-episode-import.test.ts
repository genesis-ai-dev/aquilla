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
  guessCueFile,
  planEpisode,
  readEpisodeSheet,
  roleOptions,
  type EpisodeInput,
} from "./dub-episode-import"
import {
  CUE_SHEET_900_CSV,
  HEARD_207_VTT,
  HEARD_900_VTT,
  SHEET_207_CSV,
  SUB_SHEET_900_CSV,
  SUBTITLES_207_VTT,
  SUBTITLES_900_VTT,
} from "./dub-episode-import.fixtures"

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

  it("is not an episode with one subtitle file, three, three sheets or two films", () => {
    expect(detectEpisodeRoles([CUES])).toBeNull()
    expect(detectEpisodeRoles([SHEET])).toBeNull()
    expect(detectEpisodeRoles([SUBS, SHEET])).toBeNull()
    expect(detectEpisodeRoles([SUBS, CUES, SHEET, { ...SHEET, key: "sheet2" }, { ...SHEET, key: "sheet3" }])).toBeNull()
    expect(detectEpisodeRoles([SUBS, CUES, FILM, { ...FILM, key: "film2" }])).toBeNull()
    expect(detectEpisodeRoles([SUBS, CUES, subtitleInput("c2", "c2.vtt", HEARD_207_VTT)])).toBeNull()
  })

  it("an SRT can be the subtitle file, never the cue file", () => {
    const srt: EpisodeInput = { ...SUBS, key: "srt", name: "ep.srt", heardCues: undefined }
    expect(roleOptions(srt)).toEqual(["subtitles", "none"])
    expect(roleOptions(CUES)).toEqual(["subtitles", "cues", "none"])
    expect(roleOptions(SUBS)).toEqual(["subtitles", "cues", "none"])
    expect(roleOptions(SHEET)).toEqual(["sheet", "cueSheet", "none"])
    expect(roleOptions(FILM)).toEqual(["film", "none"])
    // Two SRTs: neither can be the cue file.
    expect(detectEpisodeRoles([srt, { ...srt, key: "srt2" }])).toBeNull()
  })
})

// The 101 and 306 shape: no speaker tags anywhere (made-up miniature).
const SUBS_900 = subtitleInput("subs", "Sample_900_en.vtt", SUBTITLES_900_VTT)
const CUES_900 = subtitleInput("cues", "Sample_900_en_AUDIO_ONLY.vtt", HEARD_900_VTT)
function sheet900(key: string, name: string, csv: string): EpisodeInput {
  const read = readEpisodeSheet([parseCsvToSheet(csv, name)])!
  return { key, name, kind: "sheet", sheetRows: read.rows, sheetHasCamera: read.hasCamera }
}
const SUB_SHEET_900 = sheet900("subSheet", "900_split sub_character_camera.xlsx", SUB_SHEET_900_CSV)
const CUE_SHEET_900 = sheet900("cueSheet", "900_DL_camera.xlsx", CUE_SHEET_900_CSV)

describe("guessing the cue file when no cue names a speaker", () => {
  it("two VTTs without speaker tags are an episode when a name says audio or a sheet comes with them", () => {
    expect(everyCueHasSpeaker(CUES_900.heardCues)).toBe(false)
    expect(Object.fromEntries(detectEpisodeRoles([SUBS_900, CUES_900])!)).toEqual({ subs: "subtitles", cues: "cues" })
    const plain = { ...CUES_900, name: "b.vtt" }
    expect(Object.fromEntries(detectEpisodeRoles([SUBS_900, plain, SUB_SHEET_900])!))
      .toEqual({ subs: "subtitles", cues: "cues", subSheet: "sheet" })
  })

  it("two plain subtitle files with nothing else are not: today's import, file by file", () => {
    expect(detectEpisodeRoles([{ ...SUBS_900, name: "a.vtt" }, { ...CUES_900, name: "b.vtt" }])).toBeNull()
    // Nor with only a spreadsheet it can't use.
    expect(detectEpisodeRoles([{ ...SUBS_900, name: "a.vtt" }, { ...CUES_900, name: "b.vtt" },
      { key: "n", name: "notes.xlsx", kind: "sheet" }])).toBeNull()
  })

  it("speaker tags first: a tagged VTT is the cue file whatever the names say", () => {
    const tagged = { ...CUES, name: "Episode_subtitles.vtt" }
    const named = { ...SUBS, name: "Episode_AUDIO_ONLY.vtt" }
    expect(guessCueFile([named, tagged])).toBe(tagged)
  })

  it("then a name that says audio: audio, AUDIO_ONLY, timestamps, in any case", () => {
    // The named file has MORE cues here, so only its name can pick it.
    const plain = { ...CUES_900, key: "plain", name: "Sample_900_en.vtt" }
    for (const name of ["900_audio.vtt", "Sample_900_AUDIO_ONLY.vtt", "900_Timestamps.vtt"]) {
      const named = { ...SUBS_900, key: "named", name }
      expect(guessCueFile([plain, named])).toBe(named)
      expect(detectEpisodeRoles([plain, named])!.get("named")).toBe("cues")
    }
  })

  it("else the one with fewer cues, since subtitles are split finer", () => {
    const a = { ...SUBS_900, name: "a.vtt" }
    const b = { ...CUES_900, name: "b.vtt" }
    expect(a.heardCues!.length).toBe(5)
    expect(b.heardCues!.length).toBe(4)
    expect(guessCueFile([a, b])).toBe(b)
    expect(guessCueFile([b, a])).toBe(b)
    expect(Object.fromEntries(detectEpisodeRoles([b, a, SUB_SHEET_900])!)).toEqual({ subs: "subtitles", cues: "cues", subSheet: "sheet" })
  })
})

describe("character sheets, read by which lines they fit", () => {
  it("a sheet keyed to the subtitle lines is the subtitle sheet; one keyed to the heard lines is the Dub's", () => {
    const roles = detectEpisodeRoles([CUE_SHEET_900, SUBS_900, SUB_SHEET_900, CUES_900])!
    expect(roles.get("subSheet")).toBe("sheet")
    expect(roles.get("cueSheet")).toBe("cueSheet")
    // Names don't decide it: swapped names, same roles.
    const renamed = detectEpisodeRoles([
      { ...CUE_SHEET_900, name: "split sub characters.xlsx" }, SUBS_900, { ...SUB_SHEET_900, name: "audio.xlsx" }, CUES_900,
    ])!
    expect(renamed.get("subSheet")).toBe("sheet")
    expect(renamed.get("cueSheet")).toBe("cueSheet")
  })

  it("a spreadsheet with no character column is listed as not used, and the drop is still an episode", () => {
    const other: EpisodeInput = { key: "other", name: "notes.xlsx", kind: "sheet" }
    expect(roleOptions(other)).toEqual(["none"])
    const roles = detectEpisodeRoles([SUBS_900, CUES_900, other])!
    expect(roles.get("other")).toBe("none")
    expect(planEpisode([SUBS_900, CUES_900, other], roles)).not.toBeNull()
  })
})

describe("where the characters come from", () => {
  it("306's shape: from the subtitle sheet, passed to the Dub through the links", () => {
    const inputs = [SUBS_900, CUES_900, SUB_SHEET_900]
    const plan = planEpisode(inputs, detectEpisodeRoles(inputs)!)!
    expect(plan.characters).toBe("links")
    expect(plan.dubSheet).toBeNull()
    expect(plan.dubCharacters.size).toBe(0)
    expect(plan.dubOnly).toEqual([])
    expect(plan.dubTakesCamera).toBe(true)
    expect(plan).toMatchObject({ subtitles: { lines: 5 }, cues: { lines: 4 }, lineUp: { matched: 4, unmatched: 0 } })
  })

  it("101's shape: the Dub's own from its sheet, names and camera, keyed by the words", () => {
    const inputs = [SUBS_900, CUES_900, SUB_SHEET_900, CUE_SHEET_900]
    const plan = planEpisode(inputs, detectEpisodeRoles(inputs)!)!
    expect(plan.characters).toBe("dubSheet")
    expect(plan.dubSheet).toMatchObject({ from: "sheet", fileName: "900_DL_camera.xlsx", characters: 3, hasCamera: true, fits: true })
    const ids = CUES_900.heardCues!.map((c) => c.id)
    expect(plan.dubCharacters.get(ids[1]!)).toEqual({ castName: "TOBIAS", cameraState: "off" })
    expect(plan.dubCharacters.get(ids[3]!)).toEqual({ castName: "INNKEEPER", cameraState: "group" })
    // The sheet's names ride on the heard lines as speakers.
    expect(plan.heardCues.map((c) => c.speaker)).toEqual(["NAOMI", "TOBIAS", "NAOMI", "INNKEEPER"])
    // "TOBIAS." on the subtitle sheet is TOBIAS; only the innkeeper is new.
    expect(plan.dubOnly).toEqual([{ name: "INNKEEPER", lines: 1 }])
    // The Dub sheet has its own camera.
    expect(plan.dubTakesCamera).toBe(false)
  })

  it("a Dub sheet that is not this cue file's is not used", () => {
    const wrong = sheet900("cueSheet", "other_DL.xlsx", CUE_SHEET_900_CSV
      .replace("Wait for me!", "Something else entirely.").replace('"Hurry, then."', "Another episode's line."))
    const inputs = [SUBS_900, CUES_900, wrong]
    const roles = new Map(detectEpisodeRoles(inputs)!)
    roles.set("cueSheet", "cueSheet")
    const plan = planEpisode(inputs, roles)!
    expect(plan.dubSheet).toMatchObject({ from: "sheet", fits: false })
    expect(plan.dubCharacters.size).toBe(0)
    expect(plan.characters).toBe("none")
  })

  it("no sheet and no speakers: none yet", () => {
    // (The cue file's name says audio, which is what makes this an episode.)
    const plan = planEpisode([SUBS_900, CUES_900], detectEpisodeRoles([SUBS_900, CUES_900])!)!
    expect(plan.characters).toBe("none")
  })

  it("207's shape: the cue file's speakers", () => {
    const plan = planEpisode([SUBS, CUES, SHEET], detectEpisodeRoles([SUBS, CUES, SHEET])!)!
    expect(plan.characters).toBe("speakers")
    expect(plan.dubSheet).toEqual({ from: "speakers", fromFileName: CUE_NAME, characters: 6 })
  })
})

describe("changing a role with its menu", () => {
  const inputs = [SUBS, CUES, SHEET]
  const roles = detectEpisodeRoles(inputs)!

  it("swaps with the file that held the role", () => {
    const next = changeRole(inputs, roles, "cues", "subtitles")
    expect(next.get("cues")).toBe("subtitles")
    expect(next.get("subs")).toBe("cues")
  })

  it("swapping the two VTTs swaps the counts, and the sheets' roles with them", () => {
    const all = [SUBS_900, CUES_900, SUB_SHEET_900, CUE_SHEET_900]
    const guessed = detectEpisodeRoles(all)!
    const before = planEpisode(all, guessed)!
    expect([before.subtitles.lines, before.cues.lines]).toEqual([5, 4])
    // From either menu.
    for (const [key, role] of [["subs", "cues"], ["cues", "subtitles"]] as const) {
      const swapped = changeRole(all, guessed, key, role)
      expect(Object.fromEntries(swapped)).toEqual({ subs: "cues", cues: "subtitles", subSheet: "cueSheet", cueSheet: "sheet" })
      const after = planEpisode(all, swapped)!
      expect([after.subtitles.lines, after.cues.lines]).toEqual([4, 5])
      expect(after.subtitlesName).toBe("Sample_900_en_AUDIO_ONLY · Subtitles")
      // And back.
      expect(Object.fromEntries(changeRole(all, swapped, key, role === "cues" ? "subtitles" : "cues"))).toEqual(Object.fromEntries(guessed))
    }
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
    expect(plan.dubSheet).toEqual({ from: "speakers", fromFileName: CUE_NAME, characters: 6 })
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

describe("COMEANDSEE batch 2: film links and speakers left out", () => {
  it("names a film link by its host and file", async () => {
    const { filmLinkName } = await import("./dub-episode-import")
    expect(filmLinkName("https://cdn.thechosen.media/videos/cmk/master.m3u8")).toBe("cdn.thechosen.media/…/master.m3u8")
    expect(filmLinkName("not a url")).toBe("not a url")
  })

  it("strips speaker tags and leaves the rest of each line", async () => {
    const { withoutSpeakers } = await import("./dub-episode-import")
    const out = withoutSpeakers([{ id: "a", original: "Hi", start: 1, end: 2, speaker: "SIMON" } as never])
    expect(out[0]).toEqual({ id: "a", original: "Hi", start: 1, end: 2 })
  })
})
