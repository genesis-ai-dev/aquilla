// COMEANDSEE slice 2 (board 78): a dubbing episode's files dropped together
// get the episode preview, and "Import 2 files" hands the host the subtitle
// import (renamed "<episode> · Subtitles"), the cue file and the sheet.

import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"

vi.mock("@/lib/import", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/import")>(),
  probeMediaDurationMs: vi.fn(async () => 2526_400),
  importFile: vi.fn(async (_file: File, _ctx: unknown, prepared?: { results: { name: string }[] }) => ({
    refs: [{ id: "subs-file", name: prepared?.results[0]?.name ?? "?", type: "vtt", cellCount: 12,
      createdAt: "2026-12-05T00:00:00Z", orderedBy: "time" }],
    speakerPairs: [],
  })),
}))

import { ImportDialog } from "./ImportDialog"
import { importFile } from "@/lib/import"
import type { DubEpisodeImport } from "@/lib/dub/dub-episode-import"
import {
  HEARD_207_VTT, HEARD_900_VTT, SHEET_207_CSV, SUB_SHEET_900_CSV, SUBTITLES_207_VTT, SUBTITLES_900_VTT,
} from "@/lib/dub/dub-episode-import.fixtures"

beforeEach(() => { vi.clearAllMocks() })

function drop(files: File[], props: { onDubEpisodeImport?: (e: DubEpisodeImport) => void; onOpenChange?: (open: boolean) => void } = {}) {
  const onImported = vi.fn()
  render(<ImportDialog open onOpenChange={props.onOpenChange ?? (() => {})}
    projectId="p1" username="dev" sourceLanguage="en" targetLanguage="ar"
    getToken={async () => "token"} onImported={onImported}
    onDubEpisodeImport={props.onDubEpisodeImport} />)
  fireEvent.click(screen.getByRole("button", { name: /^Upload files/ }))
  const input = document.querySelector('input[type="file"][multiple]')!
  fireEvent.change(input, { target: { files } })
  return { onImported }
}

const episodeFiles = () => [
  new File([HEARD_207_VTT], "207_audio_timestamps.vtt", { type: "text/vtt" }),
  new File([SUBTITLES_207_VTT], "TheChosen_207_en_SingleSpeaker_v2.vtt", { type: "text/vtt" }),
  new File([SHEET_207_CSV], "207_subs_split_camera.csv", { type: "text/csv" }),
]

describe("a dubbing episode dropped into Upload files", () => {
  it("shows the episode preview, and Import 2 files hands the episode to the host and closes", async () => {
    const onDubEpisodeImport = vi.fn()
    const onOpenChange = vi.fn()
    drop(episodeFiles(), { onDubEpisodeImport, onOpenChange })
    expect(await screen.findByRole("heading", { name: "Import preview" })).toBeInTheDocument()
    expect(screen.getByTestId("dub-episode-makes-subtitles")).toHaveTextContent("TheChosen_207_en_SingleSpeaker_v2 · Subtitles")
    expect(screen.getByTestId("dub-episode-dub-only")).toHaveTextContent("2 characters are only on the dub sheet")
    expect(importFile).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole("button", { name: "Import 2 files" }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onDubEpisodeImport).toHaveBeenCalledTimes(1)
    const episode: DubEpisodeImport = onDubEpisodeImport.mock.calls[0]![0]
    expect(episode).toMatchObject({
      episodeName: "TheChosen_207_en_SingleSpeaker_v2",
      subtitlesName: "TheChosen_207_en_SingleSpeaker_v2 · Subtitles",
      dubName: "TheChosen_207_en_SingleSpeaker_v2 · Dub",
      subtitleLines: 12,
      film: null,
    })
    expect(episode.sheetRows).toHaveLength(12)

    // The subtitle import is today's, of the subtitle file, under its new name.
    const ref = await episode.importSubtitles()
    expect(ref.name).toBe("TheChosen_207_en_SingleSpeaker_v2 · Subtitles")
    const [file, ctx, prepared] = vi.mocked(importFile).mock.calls[0]!
    expect(file.name).toBe("TheChosen_207_en_SingleSpeaker_v2.vtt")
    expect(ctx).toMatchObject({ projectId: "p1", author: "dev" })
    expect(prepared!.results[0]).toMatchObject({
      name: "TheChosen_207_en_SingleSpeaker_v2 · Subtitles",
      originalName: "TheChosen_207_en_SingleSpeaker_v2.vtt",
    })

    // The Dub is the same import of one file, of the cue file, under its own
    // name: an ordinary file, its speakers as characters, linked to nothing.
    await episode.importDub()
    const [cueFile, , dubPrepared] = vi.mocked(importFile).mock.calls[1]!
    expect(cueFile.name).toBe("207_audio_timestamps.vtt")
    expect(dubPrepared!.results[0]).toMatchObject({
      name: "TheChosen_207_en_SingleSpeaker_v2 · Dub",
      originalName: "207_audio_timestamps.vtt",
    })
    expect(dubPrepared!.results[0]!.strings).toHaveLength(11)
    expect(dubPrepared!.results[0]!.strings[0]!.speaker).toBeTruthy()
    expect(dubPrepared!.results[0]).not.toHaveProperty("anchorFileId")
  })

  it("Cancel goes back to the drop area with nothing imported", async () => {
    drop(episodeFiles(), { onDubEpisodeImport: vi.fn() })
    await screen.findByRole("heading", { name: "Import preview" })
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByTestId("dub-episode-preview")).toBeNull())
    expect(screen.getByRole("button", { name: "Choose files" })).toBeInTheDocument()
    expect(importFile).not.toHaveBeenCalled()
  })

  it("two plain subtitle files are today's import, file by file", async () => {
    drop([
      new File([SUBTITLES_207_VTT], "a.vtt", { type: "text/vtt" }),
      new File([SUBTITLES_207_VTT], "b.vtt", { type: "text/vtt" }),
    ], { onDubEpisodeImport: vi.fn() })
    // Today's preview, not the episode's.
    await waitFor(() => expect(screen.queryByText(/a\.vtt/)).toBeInTheDocument())
    expect(screen.queryByTestId("dub-episode-preview")).toBeNull()
  })

  it("306's shape, no speaker tags anywhere: still the episode preview, with the roles guessed", async () => {
    drop([
      new File([SUB_SHEET_900_CSV], "900_split sub_character_camera.csv", { type: "text/csv" }),
      new File([SUBTITLES_900_VTT], "Sample_900_en.vtt", { type: "text/vtt" }),
      new File([HEARD_900_VTT], "900_audio_timestamps.vtt", { type: "text/vtt" }),
    ], { onDubEpisodeImport: vi.fn() })
    expect(await screen.findByRole("heading", { name: "Import preview" })).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "Role of 900_audio_timestamps.vtt" })).toHaveTextContent("Dubbing cue file")
    expect(screen.getByRole("combobox", { name: "Role of Sample_900_en.vtt" })).toHaveTextContent("Subtitle file")
    expect(screen.getByTestId("dub-episode-characters")).toHaveTextContent(
      "Characters: the Subtitles' from the subtitle sheet; the Dub has none yet.",
    )
    expect(importFile).not.toHaveBeenCalled()
  })

  it("one spreadsheet alone is today's import", async () => {
    drop([new File([SUB_SHEET_900_CSV], "900_split sub_character_camera.csv", { type: "text/csv" })], { onDubEpisodeImport: vi.fn() })
    // Decided from the drop's size alone; give today's import a moment to show.
    await new Promise((r) => setTimeout(r, 100))
    expect(screen.queryByTestId("dub-episode-preview")).toBeNull()
  })

  it("without a host for it, the episode's files import as today", async () => {
    drop(episodeFiles().slice(0, 2))
    await waitFor(() => expect(screen.queryByText(/207_audio_timestamps\.vtt/)).toBeInTheDocument())
    expect(screen.queryByTestId("dub-episode-preview")).toBeNull()
  })
})
