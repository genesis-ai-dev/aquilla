// AQU-2502 (Sam, Nov 9): one tick beside Audio by line's other option, off
// until ticked, that adds session files for studios (a REAPER project, the XML
// Premiere and DaVinci Resolve open, Audacity labels) to the zip. One short
// line on screen; the rest opens under it on a click of its (i), never on a
// hover. Remembered per person and project like the WAV box beside it.

import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { ExportDialog } from "./ExportDialog"
import type { CellData } from "@/hooks/useCells"
import type { TimelineTrack } from "@/lib/timeline/tracks"

vi.mock("@/lib/export/export-service", () => ({ downloadBlob: vi.fn() }))
vi.mock("@/hooks/useProjectCells", () => ({ useProjectCells: vi.fn() }))
vi.mock("@/lib/export/audio-per-line", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/export/audio-per-line")>()
  return { ...actual, exportAudioPerLine: vi.fn() }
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

import { useProjectCells } from "@/hooks/useProjectCells"
import { exportAudioPerLine } from "@/lib/export/audio-per-line"
import { writeExportMemory, DEFAULT_EXPORT_MEMORY } from "@/lib/export/export-dialog-memory"

const mockProjectCells = vi.mocked(useProjectCells)
const mockByLine = vi.mocked(exportAudioPerLine)

function line(id: string, at: number): CellData {
  return {
    id,
    fileId: "f1",
    original: "source",
    translated: "translated",
    context: "",
    group: "",
    startTime: at,
    endTime: at + 1,
    selectedAudioId: `take-${id}`,
    attachments: { [`take-${id}`]: { url: `frontier-audio://take-${id}.wav`, type: "audio" } },
  } as CellData
}

const track = (id: string, name: string, kind: TimelineTrack["kind"]) =>
  ({ id, kind, name, order: 0 }) as unknown as TimelineTrack

const FOLD = {
  open: true,
  onOpenChange: vi.fn(),
  projectId: "p1",
  projectName: "Journey Arabic",
  activeFileId: "f1",
  activeFileName: "MAT.usfm",
  activeFileType: "usfm",
  projectFiles: [{ id: "f1", name: "MAT.usfm", type: "usfm" }],
  targetLanguage: "ar",
  getToken: async () => null,
  cells: [line("a", 1), line("b", 2)],
}

const DUBBING = {
  ...FOLD,
  activeFileName: "episode.vtt",
  activeFileType: "vtt",
  projectFiles: [{ id: "f1", name: "episode.vtt", type: "vtt" }],
  timelineTracks: [
    track("source-subtitles", "Source text", "source-subtitles"),
    track("target-subtitles", "Target text", "target-subtitles"),
    track("source-audio", "Source audio", "source-audio"),
    track("target-audio", "Target audio", "target-audio"),
  ],
}

const openAudioCard = () => {
  const card = screen.getByTestId("export-audio-card") as HTMLDetailsElement
  if (!card.open) fireEvent.click(card.querySelector("summary")!)
}

const tick = () => screen.getByTestId("export-line-session-files")

beforeEach(() => {
  vi.clearAllMocks()
  try { localStorage.removeItem("aq.exportdlg.v1") } catch { /* ignore */ }
  mockProjectCells.mockReturnValue({
    files: [], isLoading: false, isTruncated: false,
  } as unknown as ReturnType<typeof useProjectCells>)
  mockByLine.mockResolvedValue({
    blob: new Blob([new Uint8Array([1])], { type: "application/zip" }),
    files: 2, clips: 2, skipped: 0, skippedClips: [], untimed: 0, silenced: 0, peakPcmBytes: 0, clipFiles: [],
  })
})

describe("the session-files tick on Audio by line (AQU-2502)", () => {
  it("is off until ticked, and an export without it asks for no session files", async () => {
    render(<ExportDialog {...FOLD} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by line"))
    expect(tick()).toHaveAttribute("aria-checked", "false")
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() => expect(mockByLine).toHaveBeenCalledTimes(1))
    expect(mockByLine).toHaveBeenCalledWith(expect.objectContaining({ sessionFiles: false }))
  })

  it("sends a ticked box to the exporter, and remembers it", async () => {
    render(<ExportDialog {...FOLD} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by line"))
    await userEvent.click(tick())
    expect(tick()).toHaveAttribute("aria-checked", "true")
    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem("aq.exportdlg.v1")!) as { state: { lineSessionFiles: boolean } }[]
      expect(stored[0]!.state.lineSessionFiles).toBe(true)
    })
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() => expect(mockByLine).toHaveBeenCalledTimes(1))
    expect(mockByLine).toHaveBeenCalledWith(expect.objectContaining({ sessionFiles: true }))
  })

  it("shows one short line; the rest opens under it on a click of its (i), and the click does not tick the box", async () => {
    render(<ExportDialog {...FOLD} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by line"))
    expect(screen.getByText("Add session files for studio programs")).toBeInTheDocument()
    const info = screen.getByTestId("export-line-session-files-info")
    const text = screen.getByTestId("export-line-session-files-info-text")
    expect(text).toHaveAttribute("data-open", "false")
    // A hover opens nothing.
    fireEvent.mouseEnter(info)
    expect(text).toHaveAttribute("data-open", "false")
    await userEvent.click(info)
    expect(text).toHaveAttribute("data-open", "true")
    expect(text).toHaveTextContent(/REAPER project/)
    expect(text).toHaveTextContent(/Premiere Pro and DaVinci Resolve/)
    expect(text).toHaveTextContent(/Audacity/)
    expect(tick()).toHaveAttribute("aria-checked", "false")
    await userEvent.click(info)
    expect(text).toHaveAttribute("data-open", "false")
    // The short line is the box's label: a click on it ticks the box.
    await userEvent.click(screen.getByText("Add session files for studio programs"))
    expect(tick()).toHaveAttribute("aria-checked", "true")
  })

  it("is on the dubbing audio card's By line too, ticked when remembered", async () => {
    writeExportMemory("local", "p1", {
      ...DEFAULT_EXPORT_MEMORY,
      section: "audio",
      audioMode: "audio-by-line",
      lineSessionFiles: true,
    })
    render(<ExportDialog {...DUBBING} />)
    openAudioCard()
    expect(tick()).toHaveAttribute("aria-checked", "true")
    fireEvent.click(screen.getByRole("button", { name: /Export audio/i }))
    await waitFor(() => expect(mockByLine).toHaveBeenCalledTimes(1))
    expect(mockByLine).toHaveBeenCalledWith(expect.objectContaining({ sessionFiles: true }))
  })

  // AQU-2502 (review finding 1, Nov 9): studio programs need WAV, so with
  // session files on every take is written as WAV: the WAV box shows ticked
  // and cannot be changed, and says why; off again, it is as the person left it.
  it("ticks the WAV box and holds it while session files are on, and gives it back after", async () => {
    render(<ExportDialog {...FOLD} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by line"))
    const wav = () => screen.getByTestId("export-line-audio-wav")
    expect(wav()).toHaveAttribute("aria-checked", "false")
    expect(screen.queryByText("Studio programs need WAV.")).toBeNull()
    await userEvent.click(tick())
    expect(wav()).toHaveAttribute("aria-checked", "true")
    expect(wav()).toHaveAttribute("data-disabled")
    expect(screen.getByText("Studio programs need WAV.")).toBeInTheDocument()
    // A click on the held box changes nothing.
    await userEvent.click(wav())
    expect(wav()).toHaveAttribute("aria-checked", "true")
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() => expect(mockByLine).toHaveBeenCalledTimes(1))
    expect(mockByLine).toHaveBeenCalledWith(expect.objectContaining({ format: "wav", sessionFiles: true }))
    // Off again: the WAV box is as it was left (off), and remembered so.
    await userEvent.click(tick())
    expect(wav()).toHaveAttribute("aria-checked", "false")
    expect(wav()).not.toHaveAttribute("data-disabled")
    expect(screen.queryByText("Studio programs need WAV.")).toBeNull()
    const stored = JSON.parse(localStorage.getItem("aq.exportdlg.v1")!) as { state: { lineAudioFormat: string } }[]
    expect(stored[0]!.state.lineAudioFormat).toBe("original")
  })

  // AQU-2502 (merge with the format module, Nov 9): an MP3 or an M4A can
  // never be a session's. By line offers no other format than the WAV box,
  // and with session files on that box is held ticked: the export is asked
  // for WAV and for no other format.
  it("cannot ask for session files in an MP3 or an M4A", async () => {
    render(<ExportDialog {...FOLD} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by line"))
    await userEvent.click(tick())
    expect(screen.queryByText(/\bMP3\b|\bM4A\b/)).toBeNull()
    expect(screen.queryByRole("radio", { name: /MP3|M4A/ })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() => expect(mockByLine).toHaveBeenCalledTimes(1))
    const asked = mockByLine.mock.calls[0][0]
    expect([asked.format, asked.audioFormat, asked.sessionFiles]).toEqual(["wav", undefined, true])
  })

  // AQU-2502 (Nov 12): a recording this browser cannot read has no file when
  // every take is written as WAV. With session files on the WAV box is held,
  // so the way out names the session-files box first: unticked, the WAV box
  // can be unticked too.
  it("with session files on, says to untick them first to get an unreadable recording as it was saved", async () => {
    mockByLine.mockResolvedValueOnce({
      blob: new Blob([new Uint8Array([1])], { type: "application/zip" }),
      files: 1, clips: 2, skipped: 1,
      skippedClips: [{ cellId: "b", audioId: "take-b", reason: "audio failed: Unable to decode audio data", undecodable: true }],
      untimed: 0, silenced: 0, peakPcmBytes: 0, clipFiles: [],
    })
    render(<ExportDialog {...FOLD} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by line"))
    await userEvent.click(tick())
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() => expect(screen.getByText(
      /1 recording could not be read by this browser \(L2\), so it has no file: untick Convert to WAV \(and Add session files, which needs it\) to get it as it was saved, or try another browser/,
    )).toBeInTheDocument())
    // The advice can be followed: session files off frees the WAV box.
    await userEvent.click(tick())
    expect(screen.getByTestId("export-line-audio-wav")).not.toHaveAttribute("data-disabled")
  })

  it("gives back a WAV box the person had ticked, ticked", async () => {
    writeExportMemory("local", "p1", { ...DEFAULT_EXPORT_MEMORY, section: "audio", audioMode: "audio-by-line", lineAudioFormat: "wav" })
    render(<ExportDialog {...DUBBING} />)
    openAudioCard()
    await userEvent.click(tick())
    await userEvent.click(tick())
    expect(screen.getByTestId("export-line-audio-wav")).toHaveAttribute("aria-checked", "true")
    expect(screen.getByTestId("export-line-audio-wav")).not.toHaveAttribute("data-disabled")
  })

  // AQU-2502 (review finding 6, Nov 9): the film's frame rate reaches the
  // session's README, which says which XML matches the film.
  it("hands the export the film's frame rate when the window knows it", async () => {
    render(<ExportDialog {...FOLD} filmFrameRate="25" />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by line"))
    await userEvent.click(tick())
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await waitFor(() => expect(mockByLine).toHaveBeenCalledTimes(1))
    expect(mockByLine).toHaveBeenCalledWith(expect.objectContaining({ sessionFiles: true, filmFrameRate: "25" }))
  })

  it("is not offered for the other audio shapes", () => {
    render(<ExportDialog {...DUBBING} />)
    openAudioCard()
    fireEvent.click(screen.getByRole("radio", { name: /^By character/ }))
    expect(screen.queryByTestId("export-line-session-files")).toBeNull()
    fireEvent.click(screen.getByRole("radio", { name: /^By line/ }))
    expect(tick()).toBeInTheDocument()
  })
})
