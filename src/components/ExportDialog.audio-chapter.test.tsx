// AQU-1201: chapter stitch is a third audio shape. By-character and by-line
// stay on the card exactly as they were; this file pins that the new option
// is offered, that choosing it stitches, and that the other two still export.

import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { ExportDialog } from "./ExportDialog"
import type { CellData } from "@/hooks/useCells"
import type { TimelineTrack } from "@/lib/timeline/tracks"

const analytics = vi.hoisted(() => ({ capture: vi.fn(), captureException: vi.fn(), enabled: () => false }))
vi.mock("@/hooks/useAccountAnalytics", () => ({ useAccountAnalytics: () => analytics }))
vi.mock("@/lib/export/export-service", () => ({ downloadBlob: vi.fn() }))
vi.mock("@/hooks/useProjectCells", () => ({ useProjectCells: vi.fn() }))
vi.mock("@/lib/export/audio-chapter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/export/audio-chapter")>()
  return {
    ...actual,
    exportAudioByChapter: vi.fn(),
  }
})
vi.mock("@/lib/export/audio-by-character", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/export/audio-by-character")>()
  return {
    ...actual,
    exportAudioByCharacter: vi.fn(),
  }
})
vi.mock("@/lib/export/audio-per-line", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/export/audio-per-line")>()
  return {
    ...actual,
    exportAudioPerLine: vi.fn(),
  }
})
vi.mock("@/lib/audio/decode-mono", () => ({
  decodeToMono48k: vi.fn(async () => new Float32Array([0])),
  TARGET_RATE: 48000,
  concatPcm: (clips: Float32Array[]) => clips[0] ?? new Float32Array(),
}))
vi.mock("@/lib/audio/upload", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audio/upload")>()
  return { ...actual, fetchCellAudio: vi.fn() }
})

import { toast } from "@/components/ui/toast"
import { downloadBlob } from "@/lib/export/export-service"
import { useProjectCells } from "@/hooks/useProjectCells"
import { exportAudioByChapter } from "@/lib/export/audio-chapter"
import { exportAudioByCharacter } from "@/lib/export/audio-by-character"
import { exportAudioPerLine } from "@/lib/export/audio-per-line"
import { DEFAULT_EXPORT_MEMORY, readExportMemory, writeExportMemory } from "@/lib/export/export-dialog-memory"

const mockDownload = vi.mocked(downloadBlob)
const mockProjectCells = vi.mocked(useProjectCells)
const mockChapter = vi.mocked(exportAudioByChapter)
const mockByCharacter = vi.mocked(exportAudioByCharacter)
const mockByLine = vi.mocked(exportAudioPerLine)

function verse(id: string, ref: string): CellData {
  return {
    id,
    fileId: "f1",
    original: "source",
    translated: "translated",
    context: "",
    group: ref,
    selectedAudioId: `take-${id}`,
    attachments: { [`take-${id}`]: { url: `frontier-audio://take-${id}.wav`, type: "audio" } },
  } as CellData
}

const BASE = {
  open: true,
  onOpenChange: vi.fn(),
  projectId: "p1",
  projectName: "Pattani Malay",
  activeFileId: "f1",
  activeFileName: "MAT.usfm",
  activeFileType: "usfm",
  projectFiles: [{ id: "f1", name: "MAT.usfm", type: "usfm" }],
  targetLanguage: "mfa",
  getToken: async () => null,
  cells: [verse("v1", "MAT 1:1"), verse("v2", "MAT 1:2")],
}

const track = (id: string, name: string, kind: TimelineTrack["kind"]) =>
  ({ id, kind, name, order: 0 }) as unknown as TimelineTrack

beforeEach(() => {
  vi.clearAllMocks()
  try { localStorage.removeItem("aq.exportdlg.v1") } catch { /* ignore */ }
  mockProjectCells.mockReturnValue({
    files: [], isLoading: false, isTruncated: false,
  } as unknown as ReturnType<typeof useProjectCells>)
  mockChapter.mockResolvedValue({
    blob: new Blob([new Uint8Array([1, 2, 3])], { type: "audio/wav" }),
    extension: "wav",
    downloadSuffix: "_MAT_1.wav",
    chapters: 1,
    clips: 2,
    skipped: 0,
    skippedClips: [],
    silenced: 0,
    untimed: 0,
    peakPcmBytes: 0,
  })
  mockByCharacter.mockResolvedValue({
    blob: new Blob([new Uint8Array([1])], { type: "application/zip" }),
    skipped: 0, skippedClips: [], clips: 2, characters: 1, untimed: 0, silenced: 0, peakPcmBytes: 0,
  })
  mockByLine.mockResolvedValue({
    blob: new Blob([new Uint8Array([1])], { type: "application/zip" }),
    files: 2, clips: 2, skipped: 0, skippedClips: [], untimed: 0, silenced: 0, peakPcmBytes: 0, clipFiles: [],
  })
})

describe("chapter audio export (AQU-1201)", () => {
  it("offers Chapter audio in the format list for a scripture file", () => {
    render(<ExportDialog {...BASE} />)
    fireEvent.click(screen.getByText("Export to another format"))
    expect(screen.getByText("Chapter audio")).toBeInTheDocument()
    expect(screen.getByText("Audio by character")).toBeInTheDocument()
    expect(screen.getByText("Audio by line")).toBeInTheDocument()
  })

  it("downloads one stitched WAV when Chapter audio is exported", async () => {
    render(<ExportDialog {...BASE} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Chapter audio"))
    expect(screen.getByTestId("export-chapter-preview")).toHaveTextContent(/2 verses recorded · 1 chapters/i)
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() => expect(mockChapter).toHaveBeenCalledTimes(1))
    expect(mockByCharacter).not.toHaveBeenCalled()
    expect(mockByLine).not.toHaveBeenCalled()
    expect(mockDownload).toHaveBeenCalledWith((await mockChapter.mock.results[0].value).blob, expect.stringMatching(/_MAT_1\.wav$/), analytics)
    expect(mockChapter).toHaveBeenCalledWith(expect.objectContaining({ includeChapterHeadings: false }))
  })

  it("remembers a checked include-chapter-headings box and sends it with the export", async () => {
    const heading = verse("h1", "")
    heading.type = "heading"
    heading.group = ""
    render(<ExportDialog {...BASE} cells={[heading, ...BASE.cells]} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Chapter audio"))
    const box = screen.getByTestId("export-include-chapter-headings")
    expect(box).toHaveAttribute("aria-checked", "false")
    await userEvent.click(box)
    expect(box).toHaveAttribute("aria-checked", "true")
    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem("aq.exportdlg.v1")!) as {
        state: { includeChapterHeadings: boolean }
      }[]
      expect(stored[0]!.state.includeChapterHeadings).toBe(true)
    })
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() => expect(mockChapter).toHaveBeenCalledTimes(1))
    expect(mockChapter).toHaveBeenCalledWith(expect.objectContaining({ includeChapterHeadings: true }))
  })

  // AQU-2489 (review, Dec 16): what you see is what you get. A remembered M4A
  // this browser cannot write shows as today's WAV, and WAV is what is
  // exported; the memory keeps the M4A for a browser that can write it.
  it("exports the format the menus show, not a remembered one this browser cannot write", async () => {
    writeExportMemory("local", "p1", { ...DEFAULT_EXPORT_MEMORY, section: "fold", audioFormat: "m4a-48k-stereo" })
    render(<ExportDialog {...BASE} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Chapter audio"))
    await waitFor(() => expect(screen.getByTestId("export-audio-format-channels-select")).toBeInTheDocument())
    expect(screen.getByTestId("export-audio-format").dataset.format).toBe("wav-16-48k-mono")
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() => expect(mockChapter).toHaveBeenCalledTimes(1))
    expect(mockChapter).toHaveBeenCalledWith(expect.objectContaining({ format: "wav-16-48k-mono" }))
    expect(readExportMemory("local", "p1").audioFormat).toBe("m4a-48k-stereo")
  })

  it("still exports by-character without going through the stitcher", async () => {
    render(<ExportDialog {...BASE} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by character"))
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() => expect(mockByCharacter).toHaveBeenCalledTimes(1))
    expect(mockChapter).not.toHaveBeenCalled()
    expect(mockDownload).toHaveBeenCalledWith((await mockByCharacter.mock.results[0].value).blob, expect.stringMatching(/audio-by-character\.zip$/), analytics)
  })

  // AQU-2488 (Sam, Nov 9): a film episode's Mix and Stems run the film's full
  // length when the file follows its source, not to its last line.
  it("hands the film's length to By character and By chapter when the file follows its source", async () => {
    const { unmount } = render(<ExportDialog {...BASE} timingMode="dubbing" filmLengthSec={1800} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by character"))
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() => expect(mockByCharacter).toHaveBeenCalledTimes(1))
    expect(mockByCharacter).toHaveBeenCalledWith(expect.objectContaining({ clockLengthSec: 1800 }))
    unmount()
    const again = render(<ExportDialog {...BASE} timingMode="dubbing" filmLengthSec={1800} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Chapter audio"))
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() => expect(mockChapter).toHaveBeenCalledTimes(1))
    expect(mockChapter).toHaveBeenCalledWith(expect.objectContaining({ clockLengthSec: 1800 }))
    again.unmount()
    // Following its recordings the film is not the clock.
    render(<ExportDialog {...BASE} timingMode="audioFirst" filmLengthSec={1800} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by character"))
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() => expect(mockByCharacter).toHaveBeenCalledTimes(2))
    expect(mockByCharacter.mock.calls[1][0].clockLengthSec ?? null).toBeNull()
  })

  // AQU-2488 (review, Nov 9): recordings on lines with no time are fine and
  // have no place; the window says so, not "could not be read".
  it("says why there is nothing to export when every recording is on a line with no time", async () => {
    mockByCharacter.mockResolvedValueOnce({
      blob: new Blob([], { type: "application/zip" }),
      skipped: 0, skippedClips: [], clips: 2, characters: 0, untimed: 2, silenced: 0, peakPcmBytes: 0,
    })
    render(<ExportDialog {...BASE} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by character"))
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() =>
      expect(screen.getAllByText("All 2 recordings here are on lines with no time, so there is nothing to export.").length).toBeGreaterThan(0),
    )
  })

  // AQU-2488 (second review, Nov 9): the film's length is the one its file
  // stores (an uploaded film's); a film linked from the web stores none, and
  // the window says the files end at the last line rather than differing
  // silently from one opening of the window to the next.
  it("says plainly when a linked film's length is not known, so the files end at the last line", () => {
    const episode = { ...BASE, activeFileName: "ep1.vtt", activeFileType: "vtt", projectFiles: [{ id: "f1", name: "ep1.vtt", type: "vtt" }] }
    const note = "This file's film has no length stored, so the tracks and chapter files end at the last line, not at the end of the film."
    const first = render(<ExportDialog {...episode} timingMode="dubbing" filmLinked />)
    expect(screen.getByTestId("export-film-length-unknown").textContent).toBe(note)
    first.unmount()
    // Stored (an uploaded film), or following the recordings: nothing to say.
    const stored = render(<ExportDialog {...episode} timingMode="dubbing" filmLinked filmLengthSec={1800} />)
    expect(screen.queryByTestId("export-film-length-unknown")).toBeNull()
    stored.unmount()
    render(<ExportDialog {...episode} timingMode="audioFirst" filmLinked />)
    expect(screen.queryByTestId("export-film-length-unknown")).toBeNull()
  })

  // AQU-2488 / AQU-2489 (Nov 9, sam/export-formats merged): the MP3
  // encoder's refusals are said in the format module's own plain sentences.
  it("says why an MP3 could not be made: its encoder could not be loaded, or may not run here", async () => {
    const refused = (code: string, reason: string) =>
      Object.assign(new Error(`audio-format: ${reason}`), { name: "AudioFormatError", code, reason, shortName: "MP3" })
    for (const [code, reason, said] of [
      ["cannot-load", "encoder-unavailable", "MP3 needs a file this app couldn't load. Check your connection and try again."],
      ["cannot-write", "webassembly-blocked", "This copy of the app doesn't let the MP3 encoder run, so MP3 can't be made here. Choose WAV, or update the app."],
    ] as const) {
      mockByCharacter.mockRejectedValueOnce(refused(code, reason))
      const { unmount } = render(<ExportDialog {...BASE} />)
      fireEvent.click(screen.getByText("Export to another format"))
      fireEvent.click(screen.getByText("Audio by character"))
      fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
      expect((await screen.findAllByText(said)).length).toBeGreaterThan(0)
      unmount()
    }
  })

  it("still exports by-line without going through the stitcher", async () => {
    render(<ExportDialog {...BASE} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by line"))
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() => expect(mockByLine).toHaveBeenCalledTimes(1))
    expect(mockChapter).not.toHaveBeenCalled()
    expect(mockDownload).toHaveBeenCalledWith((await mockByLine.mock.results[0].value).blob, expect.stringMatching(/audio-by-line\.zip$/), analytics)
  })
})

describe("the dubbing audio card offers the chapter stitch", () => {
  const dubbing = {
    ...BASE,
    activeFileName: "episode.vtt",
    activeFileType: "vtt",
    projectFiles: [{ id: "f1", name: "episode.vtt", type: "vtt" }],
    cells: [verse("s1", ""), verse("s2", "")].map((c, i) => ({
      ...c,
      group: "",
      startTime: i + 1,
      endTime: i + 2,
    })),
    timelineTracks: [
      track("source-subtitles", "Source text", "source-subtitles"),
      track("target-subtitles", "Target text", "target-subtitles"),
      track("source-audio", "Source audio", "source-audio"),
      track("target-audio", "Target audio", "target-audio"),
    ],
  }

  it("adds By chapter next to By character and By line", () => {
    render(<ExportDialog {...dubbing} />)
    const card = screen.getByTestId("export-audio-card") as HTMLDetailsElement
    if (!card.open) fireEvent.click(card.querySelector("summary")!)
    expect(screen.getByRole("radio", { name: /^By character/ })).toBeInTheDocument()
    expect(screen.getByRole("radio", { name: /^By line/ })).toBeInTheDocument()
    expect(screen.getByRole("radio", { name: /^By chapter/ })).toBeInTheDocument()
  })

  // AQU-2488 (second review, Nov 9): By character writes a stem for a second
  // voice and one for each music track; the preview names them too.
  it("the By character preview lists the second voice's and the music track's files", () => {
    const withExtra = {
      ...dubbing,
      timelineTracks: [
        ...dubbing.timelineTracks,
        { ...track("trk-v2", "Voices 2", "audio") },
        { ...track("trk-music", "Music", "audio"), setsLineLengths: false } as unknown as TimelineTrack,
      ],
      cells: dubbing.cells.map((c, i) => ({
        ...c,
        selectedBySlot: i === 0 ? { "trk-v2": "v2-s1" } : { "trk-music": "music-s2" },
        attachments: {
          ...c.attachments,
          ...(i === 0
            ? { "v2-s1": { url: "frontier-audio://v2-s1.wav", type: "audio", slot: "trk-v2" } }
            : { "music-s2": { url: "frontier-audio://music-s2.wav", type: "audio", slot: "trk-music" } }),
        },
      })) as unknown as CellData[],
    }
    render(<ExportDialog {...withExtra} />)
    const preview = screen.getByTestId("export-character-preview").textContent ?? ""
    expect(preview).toContain("(no character assigned) (Voices 2)")
    expect(preview).toContain("Music")
  })

  it("exports the stitched file from the audio card", async () => {
    render(<ExportDialog {...dubbing} />)
    const card = screen.getByTestId("export-audio-card") as HTMLDetailsElement
    if (!card.open) fireEvent.click(card.querySelector("summary")!)
    fireEvent.click(screen.getByRole("radio", { name: /^By chapter/ }))
    fireEvent.click(screen.getByRole("button", { name: /Export audio/i }))
    await waitFor(() => expect(mockChapter).toHaveBeenCalledTimes(1))
    expect(mockByCharacter).not.toHaveBeenCalled()
    expect(mockByLine).not.toHaveBeenCalled()
  })

  // Wendi, 2026-11-17: the stitched file runs every line together, so an
  // episode comes out half its length. The dubbing card has to offer the
  // other single file — the one that keeps each line at its timestamp — and
  // hand back a WAV, not a zip with one entry to dig out.
  it("offers Full episode and downloads it as one WAV with every line on one track", async () => {
    mockByCharacter.mockResolvedValue({
      blob: new Blob([new Uint8Array([1])], { type: "audio/wav" }),
      fileName: "episode_und_full-episode.wav",
      skipped: 0, skippedClips: [], clips: 2, characters: 1, untimed: 0, silenced: 0, peakPcmBytes: 0,
    })
    render(<ExportDialog {...dubbing} />)
    const card = screen.getByTestId("export-audio-card") as HTMLDetailsElement
    if (!card.open) fireEvent.click(card.querySelector("summary")!)
    fireEvent.click(screen.getByRole("radio", { name: /^Full episode/ }))
    // What it will be is said before anything is asked for.
    expect(screen.getByTestId("export-episode-estimate")).toHaveTextContent(/One file, about 1 minute long/)
    fireEvent.click(screen.getByRole("button", { name: /Export audio/i }))
    // An hour of WAV is not something to start by a stray click: it asks first.
    const confirm = await screen.findByTestId("export-episode-confirm")
    expect(mockByCharacter).not.toHaveBeenCalled()
    expect(confirm).toHaveTextContent(/usually takes about 1 minute/)
    expect(confirm).toHaveTextContent(/You can close this window/)
    fireEvent.click(screen.getByRole("button", { name: "Start export" }))
    await waitFor(() => expect(mockByCharacter).toHaveBeenCalledTimes(1))
    expect(mockByCharacter).toHaveBeenCalledWith(
      expect.objectContaining({ singleTrack: true, signal: expect.any(AbortSignal) }),
    )
    expect(mockChapter).not.toHaveBeenCalled()
    expect(mockDownload).toHaveBeenCalledWith(
      (await mockByCharacter.mock.results[0].value).blob,
      expect.stringMatching(/_full-episode\.wav$/),
      analytics,
    )
  })

  // AQU-2650 on the as-heard engine: the file is named by what the export
  // wrote, so a Full episode written as MP3 is downloaded as one.
  it("names the Full episode download by the file written: an MP3 is .mp3", async () => {
    mockByCharacter.mockResolvedValue({
      blob: new Blob([new Uint8Array([1])], { type: "audio/mpeg" }),
      fileName: "episode_und_full-episode.mp3",
      skipped: 0, skippedClips: [], clips: 2, characters: 1, untimed: 0, silenced: 0, peakPcmBytes: 0,
    })
    render(<ExportDialog {...dubbing} />)
    const card = screen.getByTestId("export-audio-card") as HTMLDetailsElement
    if (!card.open) fireEvent.click(card.querySelector("summary")!)
    fireEvent.click(screen.getByRole("radio", { name: /^Full episode/ }))
    fireEvent.click(screen.getByRole("button", { name: /Export audio/i }))
    fireEvent.click(await screen.findByRole("button", { name: "Start export" }))
    await waitFor(() => expect(mockDownload).toHaveBeenCalledTimes(1))
    expect(mockDownload).toHaveBeenCalledWith(expect.anything(), expect.stringMatching(/_full-episode\.mp3$/), analytics)
  })

  it("exports nothing when the full-episode confirm step is cancelled", async () => {
    render(<ExportDialog {...dubbing} />)
    const card = screen.getByTestId("export-audio-card") as HTMLDetailsElement
    if (!card.open) fireEvent.click(card.querySelector("summary")!)
    fireEvent.click(screen.getByRole("radio", { name: /^Full episode/ }))
    fireEvent.click(screen.getByRole("button", { name: /Export audio/i }))
    const confirm = await screen.findByTestId("export-episode-confirm")
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByTestId("export-episode-confirm")).not.toBeInTheDocument())
    expect(mockByCharacter).not.toHaveBeenCalled()
    expect(mockDownload).not.toHaveBeenCalled()
  })

  // Cancelled on purpose is not a failure: no download, and no error shown.
  it("stops a running full-episode export without downloading or reporting an error", async () => {
    mockByCharacter.mockImplementation(
      ({ signal }) =>
        new Promise((_, reject) => {
          signal!.addEventListener("abort", () => reject(signal!.reason))
        }),
    )
    const addToast = vi.spyOn(toast, "add")
    render(<ExportDialog {...dubbing} />)
    const card = screen.getByTestId("export-audio-card") as HTMLDetailsElement
    if (!card.open) fireEvent.click(card.querySelector("summary")!)
    fireEvent.click(screen.getByRole("radio", { name: /^Full episode/ }))
    fireEvent.click(screen.getByRole("button", { name: /Export audio/i }))
    fireEvent.click(await screen.findByRole("button", { name: "Start export" }))
    await waitFor(() => expect(mockByCharacter).toHaveBeenCalledTimes(1))
    expect(await screen.findByTestId("export-keeps-running")).toBeInTheDocument()
    // The notice in the corner carries the Cancel button; press it.
    const notice = addToast.mock.calls.at(-1)![0] as { actionProps: { onClick: () => void } }
    notice.actionProps.onClick()
    await waitFor(() => expect(screen.queryByTestId("export-keeps-running")).not.toBeInTheDocument())
    expect(mockDownload).not.toHaveBeenCalled()
    expect(screen.queryByText(/failed/i)).not.toBeInTheDocument()
  })

  it("keeps By character a zip of separate tracks", async () => {
    render(<ExportDialog {...dubbing} />)
    const card = screen.getByTestId("export-audio-card") as HTMLDetailsElement
    if (!card.open) fireEvent.click(card.querySelector("summary")!)
    fireEvent.click(screen.getByRole("radio", { name: /^By character/ }))
    fireEvent.click(screen.getByRole("button", { name: /Export audio/i }))
    await waitFor(() => expect(mockByCharacter).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId("export-episode-confirm")).not.toBeInTheDocument()
    expect(mockByCharacter).toHaveBeenCalledWith(expect.objectContaining({ singleTrack: false }))
    expect(mockDownload).toHaveBeenCalledWith(expect.anything(), expect.stringMatching(/audio-by-character\.zip$/), analytics)
  })

  // AQU-2650 (review, Nov 19): Full episode carries the voices only, so its
  // preview lists the voices only, as on dev: a second voice's file yes, the
  // music and effects tracks no.
  const withMusic = () => ({
    ...dubbing,
    timelineTracks: [
      ...dubbing.timelineTracks,
      { ...track("trk-v2", "Voices 2", "audio") },
      { ...track("trk-music", "Music", "audio"), setsLineLengths: false } as unknown as TimelineTrack,
    ],
    cells: dubbing.cells.map((c, i) => ({
      ...c,
      selectedBySlot: i === 0 ? { "trk-v2": "v2-s1" } : { "trk-music": "music-s2" },
      attachments: {
        ...c.attachments,
        ...(i === 0
          ? { "v2-s1": { url: "frontier-audio://v2-s1.wav", type: "audio", slot: "trk-v2" } }
          : { "music-s2": { url: "frontier-audio://music-s2.wav", type: "audio", slot: "trk-music" } }),
      },
    })) as unknown as CellData[],
  })
  const chooseFullEpisode = () => {
    const card = screen.getByTestId("export-audio-card") as HTMLDetailsElement
    if (!card.open) fireEvent.click(card.querySelector("summary")!)
    fireEvent.click(screen.getByRole("radio", { name: /^Full episode/ }))
  }

  it("lists the voices only in Full episode's preview, not the music it leaves out", () => {
    render(<ExportDialog {...withMusic()} />)
    chooseFullEpisode()
    const preview = screen.getByTestId("export-character-preview").textContent ?? ""
    expect(preview).toContain("(no character assigned) (Voices 2)")
    expect(preview).not.toContain("Music")
  })

  // AQU-2650 (review, Nov 19): Full episode follows the file's Timing choice,
  // so it lines up with the film only when the file follows its source.
  it("says Full episode lines up with the film when the file follows its source", () => {
    render(<ExportDialog {...dubbing} />)
    const card = screen.getByTestId("export-audio-card") as HTMLDetailsElement
    if (!card.open) fireEvent.click(card.querySelector("summary")!)
    expect(screen.getByText(/so it lines up with the film when the file follows its source\./)).toBeInTheDocument()
  })

  // AQU-2650 (review, Nov 19): an episode recorded only on a music track has
  // recordings, none of them a voice. The refusal says so, as the preview
  // does, never "No recordings found".
  it("refuses an episode recorded only on music by saying Full episode carries the voices only", async () => {
    mockByCharacter.mockResolvedValue({
      blob: new Blob([]), skipped: 0, skippedClips: [], clips: 0, characters: 0, untimed: 0, silenced: 0, peakPcmBytes: 0,
    })
    const onlyMusic = {
      ...withMusic(),
      cells: dubbing.cells.map((c) => ({
        ...c,
        selectedAudioId: undefined,
        selectedBySlot: { "trk-music": `music-${c.id}` },
        attachments: { [`music-${c.id}`]: { url: `frontier-audio://music-${c.id}.wav`, type: "audio", slot: "trk-music" } },
      })) as unknown as CellData[],
    }
    render(<ExportDialog {...onlyMusic} />)
    chooseFullEpisode()
    expect(screen.getByTestId("export-nothing-to-preview")).toHaveTextContent(/music or effects track/)
    fireEvent.click(screen.getByRole("button", { name: /Export audio/i }))
    await waitFor(() => expect(mockByCharacter).toHaveBeenCalledTimes(1))
    const said = "Full episode carries the voice tracks only, and this file's recordings are all on music or effects tracks."
    await waitFor(() => expect(screen.getAllByText(said).length).toBeGreaterThan(0))
    expect(screen.queryByText(/No recordings found/)).toBeNull()
  })
})

// AQU-2488 (fifth review, Nov 10): what an export did to its sound is said in
// the window's own result line, so nobody has to open manifest.csv.
describe("the result line says when files were turned down or damaged samples silenced", () => {
  const level = { turnedDown: [1.2, 3.14], silencedSamples: 4 }
  const said = "2 files were turned down so they would not pass full volume, the most by 3.1 dB; 4 damaged samples in the recordings were silenced."

  it("in each of the three audio exports, and only when either happened", async () => {
    mockByCharacter.mockResolvedValueOnce({ ...(await mockByCharacter({} as never)), ...level })
    mockByLine.mockResolvedValueOnce({ ...(await mockByLine({} as never)), turnedDown: [2], silencedSamples: 0 })
    mockChapter.mockResolvedValueOnce({ ...(await mockChapter({} as never)), turnedDown: [], silencedSamples: 1 })
    for (const [shape, text] of [
      ["Audio by character", `Exported 1 character track. ${said}`],
      ["Audio by line", "Exported 2 recordings. 1 file was turned down 2.0 dB so it would not pass full volume."],
      ["Chapter audio", "Exported 1 chapter as a continuous audio file. 1 damaged sample in a recording was silenced."],
    ] as const) {
      const { unmount } = render(<ExportDialog {...BASE} />)
      fireEvent.click(screen.getByText("Export to another format"))
      fireEvent.click(screen.getByText(shape))
      fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
      await waitFor(() => expect(screen.getByRole("status").textContent).toContain(text))
      unmount()
    }
    // Neither: nothing said.
    render(<ExportDialog {...BASE} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by character"))
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Exported 1 character track."))
  })
})

// AQU-2488 (fifth review, Nov 10): the window's words for a recording left
// out for want of a place are the true ones, in either timing, and come from
// the catalogue.
describe("the result line says why a recording was left out, as the export's list says it", () => {
  it("on a line with no time, and on a line that is not a section of the file's recording, apart", async () => {
    mockByLine.mockResolvedValueOnce({ ...(await mockByLine({} as never)), untimed: 1, notASection: 2 })
    render(<ExportDialog {...BASE} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by line"))
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "Exported 2 recordings. 1 recording is on a line with no time, so it was left out; " +
          "2 recordings are on lines that are not sections of this file's recording, so they were left out.",
      ),
    )
  })

  it("when every recording is on a line that is not a section, it says that, and names no timing", async () => {
    mockByCharacter.mockResolvedValueOnce({ ...(await mockByCharacter({} as never)), characters: 0, untimed: 0, notASection: 2 })
    render(<ExportDialog {...BASE} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by character"))
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "All 2 recordings here are on lines that are not sections of this file's recording, so there is nothing to export.",
      ),
    )
  })
})

// AQU-2488 (fifth review, Nov 10): the browser running out of room is one
// plain sentence in the window, never the browser's own words.
describe("an export that runs out of memory or storage", () => {
  it("says so in one plain sentence", async () => {
    mockByCharacter.mockRejectedValueOnce(Object.assign(new Error("The browser ran out of memory or storage"), { name: "AudioFormatError", code: "write-failed" }))
    render(<ExportDialog {...BASE} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by character"))
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    expect((await screen.findAllByText("The browser ran out of memory or storage while writing the audio, so the export stopped.")).length).toBeGreaterThan(0)
  })
})
