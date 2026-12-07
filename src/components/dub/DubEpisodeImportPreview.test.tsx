// Board 78 B and 78.2: the dubbing-episode import preview, on 207's own shapes.

import { describe, expect, it, vi } from "vitest"
import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { DubEpisodeImportPreview } from "./DubEpisodeImportPreview"
import { detectEpisodeRoles, readEpisodeSheet, type EpisodeInput } from "@/lib/dub/dub-episode-import"
import {
  CUE_SHEET_900_CSV, HEARD_207_VTT, HEARD_900_VTT, SHEET_207_CSV, SUB_SHEET_900_CSV, SUBTITLES_207_VTT, SUBTITLES_900_VTT,
} from "@/lib/dub/dub-episode-import.fixtures"
import { parseAudioVtt } from "@/lib/import/audio-vtt"
import { parseCsvToSheet } from "@/lib/parsers/spreadsheet"
import { parseTextFormat } from "@/lib/parsers/parse-text-formats"

const subtitle = (key: string, name: string, text: string): EpisodeInput => ({
  key, name, kind: "subtitle",
  subtitleCues: parseTextFormat({ fileType: "vtt", text, name })[0]!.strings,
  heardCues: parseAudioVtt(text).cues,
})
const sheet = readEpisodeSheet([parseCsvToSheet(SHEET_207_CSV, "207_subs_split_camera.xlsx")])!
const INPUTS: EpisodeInput[] = [
  // Dropped in no particular order.
  { key: "film", name: "TheChosen_207.mp4", kind: "film", durationSec: 2526.4 },
  subtitle("cues", "207_audio_timestamps.vtt", HEARD_207_VTT),
  { key: "sheet", name: "207_subs_split_camera.xlsx", kind: "sheet", sheetRows: sheet.rows, sheetHasCamera: sheet.hasCamera },
  subtitle("subs", "TheChosen_207_en_SingleSpeaker_v2.vtt", SUBTITLES_207_VTT),
]
const ROLES = detectEpisodeRoles(INPUTS)!

function renderPreview() {
  const onImport = vi.fn()
  const onCancel = vi.fn()
  render(<DubEpisodeImportPreview inputs={INPUTS} initialRoles={ROLES} onImport={onImport} onCancel={onCancel} />)
  return { onImport, onCancel }
}

describe("DubEpisodeImportPreview", () => {
  it("names the episode and says the roles were read from the files", () => {
    renderPreview()
    expect(screen.getByRole("heading", { name: "Import preview" })).toBeInTheDocument()
    expect(screen.getByText(
      "TheChosen_207_en_SingleSpeaker_v2 · each file's role, read from its contents. Change a role with its menu.",
    )).toBeInTheDocument()
  })

  it("shows five rows in the board's order, each with what it holds and its role", () => {
    renderPreview()
    const rows = within(screen.getByRole("list", { name: "Files and their roles" })).getAllByRole("listitem")
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual([
      "dub-episode-row-subs", "dub-episode-row-cues", "dub-episode-row-sheet", "dub-episode-row-dub-sheet", "dub-episode-row-film",
    ])
    expect(rows[0]).toHaveTextContent("TheChosen_207_en_SingleSpeaker_v2.vtt")
    expect(rows[0]).toHaveTextContent("Subtitles · 12 cues · 0:37 – 10:50")
    expect(rows[1]).toHaveTextContent("Heard lines · 11 cues, every one with a speaker")
    expect(rows[2]).toHaveTextContent("12 rows · 5 characters · camera on/off")
    expect(rows[3]).toHaveTextContent("speakers in 207_audio_timestamps.vtt")
    expect(rows[3]).toHaveTextContent("6 characters")
    expect(rows[3]).toHaveTextContent("Dub character sheet")
    expect(rows[4]).toHaveTextContent("Film · 42:06")
    expect(screen.getByRole("combobox", { name: "Role of TheChosen_207_en_SingleSpeaker_v2.vtt" })).toHaveTextContent("Subtitle file")
    expect(screen.getByRole("combobox", { name: "Role of 207_audio_timestamps.vtt" })).toHaveTextContent("Dubbing cue file")
    expect(screen.getByRole("combobox", { name: "Role of 207_subs_split_camera.xlsx" })).toHaveTextContent("Subtitle character sheet")
    expect(screen.getByRole("combobox", { name: "Role of TheChosen_207.mp4" })).toHaveTextContent("The film")
    // D8 (board 78 B): the dub sheet's row has a menu too.
    expect(within(rows[3]!).getByRole("combobox")).toHaveTextContent("Dub character sheet")
  })

  it("says the two files it makes, linked, and how they line up", () => {
    renderPreview()
    const subs = screen.getByTestId("dub-episode-makes-subtitles")
    expect(subs).toHaveTextContent("TheChosen_207_en_SingleSpeaker_v2 · Subtitles")
    expect(subs).toHaveTextContent("12 lines · text · subtitle sheet")
    expect(within(subs).getByTestId("file-link-mark-to")).toBeInTheDocument()
    const dub = screen.getByTestId("dub-episode-makes-dub")
    expect(dub).toHaveTextContent("TheChosen_207_en_SingleSpeaker_v2 · Dub")
    expect(dub).toHaveTextContent("11 lines · audio only · cue file speakers")
    expect(within(dub).getByTestId("file-link-mark-from")).toBeInTheDocument()
    expect(screen.getByTestId("dub-episode-line-up")).toHaveTextContent(
      "Both follow the film. Lined up by time: 10 heard lines match a subtitle; 1 matches none.",
    )
  })

  it("lists the characters only on the dub sheet, in amber", () => {
    renderPreview()
    const box = screen.getByTestId("dub-episode-dub-only")
    expect(box).toHaveTextContent("2 characters are only on the dub sheet")
    expect(box).toHaveTextContent("ROMAN SOLDIER #1 (1 line) · ROMAN SOLDIER #3 (1 line)")
    expect(box).toHaveTextContent("Each file keeps its own sheet. These are listed for a lead in the character check; until a lead settles one, the Dub keeps its own sheet's answer.")
    expect(box).toHaveTextContent("The dub sheet has no camera, so the Dub takes the camera from the subtitle sheet.")
  })

  it("Import 2 files hands back the plan; Cancel cancels", async () => {
    const user = userEvent.setup()
    const { onImport, onCancel } = renderPreview()
    await user.click(screen.getByRole("button", { name: "Import 2 files" }))
    expect(onImport).toHaveBeenCalledTimes(1)
    const [plan, roles] = onImport.mock.calls[0]!
    expect(plan).toMatchObject({ subtitlesName: "TheChosen_207_en_SingleSpeaker_v2 · Subtitles", dubName: "TheChosen_207_en_SingleSpeaker_v2 · Dub" })
    expect(roles.get("film")).toBe("film")
    await user.click(screen.getByRole("button", { name: "Cancel" }))
    expect(onCancel).toHaveBeenCalled()
  })

  it("leaving the sheet out with its menu takes away its sentence and the amber note", async () => {
    const user = userEvent.setup()
    renderPreview()
    await user.click(screen.getByRole("combobox", { name: "Role of 207_subs_split_camera.xlsx" }))
    await user.click(await screen.findByRole("option", { name: "Leave out" }))
    expect(screen.getByTestId("dub-episode-makes-subtitles")).toHaveTextContent("12 lines · text")
    expect(screen.getByTestId("dub-episode-makes-subtitles")).not.toHaveTextContent("subtitle sheet")
    expect(screen.queryByTestId("dub-episode-dub-only")).toBeNull()
  })

  it("with no cue file left, says what is missing and cannot import", async () => {
    const user = userEvent.setup()
    renderPreview()
    await user.click(screen.getByRole("combobox", { name: "Role of 207_audio_timestamps.vtt" }))
    await user.click(await screen.findByRole("option", { name: "Leave out" }))
    expect(screen.getByTestId("dub-episode-incomplete")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Import 2 files" })).toBeDisabled()
  })
})

// The 101 and 306 shape (made-up miniature): no speaker tags anywhere.
const sheet900 = (key: string, name: string, csv: string): EpisodeInput => {
  const read = readEpisodeSheet([parseCsvToSheet(csv, name)])!
  return { key, name, kind: "sheet", sheetRows: read.rows, sheetHasCamera: read.hasCamera }
}
const SUBS_900 = subtitle("subs", "Sample_900_en.vtt", SUBTITLES_900_VTT)
const CUES_900 = subtitle("cues", "900_audio_timestamps.vtt", HEARD_900_VTT)
const SUB_SHEET_900 = sheet900("subSheet", "900_split sub_character_camera.xlsx", SUB_SHEET_900_CSV)
const CUE_SHEET_900 = sheet900("cueSheet", "900_DL_camera.xlsx", CUE_SHEET_900_CSV)

function renderUntagged(inputs: EpisodeInput[]) {
  render(<DubEpisodeImportPreview inputs={inputs} initialRoles={detectEpisodeRoles(inputs)!} onImport={vi.fn()} onCancel={vi.fn()} />)
}

describe("DubEpisodeImportPreview, cue file without speakers", () => {
  it("306's shape: the guessed roles, and characters from the subtitle sheet through the links", () => {
    renderUntagged([SUB_SHEET_900, SUBS_900, CUES_900])
    const rows = within(screen.getByRole("list", { name: "Files and their roles" })).getAllByRole("listitem")
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual([
      "dub-episode-row-subs", "dub-episode-row-cues", "dub-episode-row-subSheet", "dub-episode-row-film-link",
    ])
    expect(rows[1]).toHaveTextContent("Heard lines · 4 cues")
    expect(rows[1]).not.toHaveTextContent("speaker")
    expect(screen.getByRole("combobox", { name: "Role of 900_audio_timestamps.vtt" })).toHaveTextContent("Dubbing cue file")
    expect(screen.getByRole("combobox", { name: "Role of 900_split sub_character_camera.xlsx" })).toHaveTextContent("Subtitle character sheet")
    expect(screen.getByTestId("dub-episode-makes-dub")).toHaveTextContent("4 lines · audio only · characters through the links")
    expect(screen.getByTestId("dub-episode-characters")).toHaveTextContent(
      "Characters: from the subtitle sheet, passed to the Dub through the links.",
    )
  })

  it("101's shape: the Dub sheet is a file with its own role, and the Dub's characters come from it", () => {
    renderUntagged([SUBS_900, CUES_900, CUE_SHEET_900, SUB_SHEET_900])
    const rows = within(screen.getByRole("list", { name: "Files and their roles" })).getAllByRole("listitem")
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual([
      "dub-episode-row-subs", "dub-episode-row-cues", "dub-episode-row-subSheet", "dub-episode-row-cueSheet", "dub-episode-row-film-link",
    ])
    expect(screen.getByRole("combobox", { name: "Role of 900_DL_camera.xlsx" })).toHaveTextContent("Dub character sheet")
    expect(screen.getByTestId("dub-episode-makes-dub")).toHaveTextContent("4 lines · audio only · dub sheet")
    expect(screen.getByTestId("dub-episode-characters")).toHaveTextContent(
      "Characters: the Subtitles' from the subtitle sheet; the Dub's from the dub sheet.",
    )
    expect(screen.getByTestId("dub-episode-dub-only")).toHaveTextContent("INNKEEPER (1 line)")
    expect(screen.getByTestId("dub-episode-dub-only")).not.toHaveTextContent("takes the camera")
  })

  it("no sheets: says there are no characters yet", () => {
    renderUntagged([SUBS_900, CUES_900])
    expect(screen.getByTestId("dub-episode-characters")).toHaveTextContent("No characters: name them later with the picker.")
  })

  it("a spreadsheet it can't use is listed as not used, with no menu", () => {
    renderUntagged([SUBS_900, CUES_900, { key: "notes", name: "notes.xlsx", kind: "sheet" }])
    const row = screen.getByTestId("dub-episode-row-notes")
    expect(row).toHaveTextContent("No character column · not used")
    expect(row).toHaveTextContent("Not used")
    expect(within(row).queryByRole("combobox")).toBeNull()
    expect(screen.getByRole("button", { name: "Import 2 files" })).toBeEnabled()
  })

  it("a wrong guess is fixed with the menus: swapping the two VTTs swaps the counts", async () => {
    const user = userEvent.setup()
    renderUntagged([SUBS_900, CUES_900, SUB_SHEET_900])
    expect(screen.getByTestId("dub-episode-makes-subtitles")).toHaveTextContent("5 lines · text")
    expect(screen.getByTestId("dub-episode-makes-dub")).toHaveTextContent("4 lines · audio only")
    await user.click(screen.getByRole("combobox", { name: "Role of Sample_900_en.vtt" }))
    await user.click(await screen.findByRole("option", { name: "Dubbing cue file" }))
    expect(screen.getByRole("combobox", { name: "Role of Sample_900_en.vtt" })).toHaveTextContent("Dubbing cue file")
    expect(screen.getByRole("combobox", { name: "Role of 900_audio_timestamps.vtt" })).toHaveTextContent("Subtitle file")
    expect(screen.getByTestId("dub-episode-makes-subtitles")).toHaveTextContent("900_audio_timestamps · Subtitles")
    expect(screen.getByTestId("dub-episode-makes-subtitles")).toHaveTextContent("4 lines · text")
    expect(screen.getByTestId("dub-episode-makes-dub")).toHaveTextContent("5 lines · audio only")
    expect(screen.getByRole("combobox", { name: "Role of 900_split sub_character_camera.xlsx" })).toHaveTextContent("Dub character sheet")
  })
})

// COMEANDSEE batch 2 (board 78 B): a linked film, the dub sheet's menu, and
// "Both follow the film" only with a film.
describe("DubEpisodeImportPreview, batch 2", () => {
  it("says 'Both follow the film' only when there is a film (D7)", () => {
    renderUntagged([SUBS_900, CUES_900])
    expect(screen.getByTestId("dub-episode-line-up")).not.toHaveTextContent("Both follow the film")
    expect(screen.getByTestId("dub-episode-line-up")).toHaveTextContent("Lined up by time")
  })

  it("links a film by its address and lists it as The film (M4)", async () => {
    const user = userEvent.setup()
    const onImport = vi.fn()
    render(<DubEpisodeImportPreview inputs={[SUBS_900, CUES_900]} initialRoles={detectEpisodeRoles([SUBS_900, CUES_900])!} onImport={onImport} onCancel={vi.fn()}
      measureFilmLink={async () => 2526} />)
    await user.click(screen.getByTestId("dub-episode-link-film"))
    await user.type(screen.getByTestId("dub-episode-film-link-input"), "https://cdn.example.org/videos/abc/master.m3u8")
    await user.click(screen.getByRole("button", { name: "Link" }))
    const row = screen.getByTestId("dub-episode-row-film-link")
    expect(row).toHaveTextContent("cdn.example.org/…/master.m3u8")
    expect(await within(row).findByText("Film · 42:06")).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "Role of cdn.example.org/…/master.m3u8" })).toHaveTextContent("The film")
    expect(screen.getByTestId("dub-episode-line-up")).toHaveTextContent("Both follow the film")
    await user.click(screen.getByRole("button", { name: "Import 2 files" }))
    expect(onImport.mock.calls[0]![0].film).toMatchObject({ url: "https://cdn.example.org/videos/abc/master.m3u8" })
  })

  it("leaves the cue file's speakers out with the dub sheet's menu (D8)", async () => {
    const user = userEvent.setup()
    renderPreview()
    expect(screen.getByTestId("dub-episode-makes-dub")).toHaveTextContent("cue file speakers")
    await user.click(screen.getByTestId("dub-episode-role-dub-sheet"))
    await user.click(await screen.findByRole("option", { name: "Leave out" }))
    expect(screen.getByTestId("dub-episode-makes-dub")).not.toHaveTextContent("cue file speakers")
    expect(screen.getByTestId("dub-episode-role-dub-sheet")).toHaveTextContent("Leave out")
  })
})
