// AQU-2838 (slow machines) on AQU-2488's as-heard engine: Audio by line bigger
// than this device can hold at once is offered in parts. "Download N files"
// runs the export once a part, each part's lines only, and downloads each part
// as soon as it is made, numbered by what was downloaded (review, Dec 5).

import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"

import { ExportDialog } from "./ExportDialog"
import type { CellData } from "@/hooks/useCells"

vi.mock("@/lib/export/export-service", () => ({ downloadBlob: vi.fn() }))
vi.mock("@/hooks/useProjectCells", () => ({ useProjectCells: vi.fn() }))
vi.mock("@/lib/export/audio-per-line", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/export/audio-per-line")>()
  // A budget of two ten-second lines' worth, so three lines come in two parts.
  return { ...actual, exportAudioPerLine: vi.fn(), exportAudioPerLineTo: vi.fn(), perLineBudgetBytes: () => 2 * 960_200 }
})
vi.mock("@/lib/export/zip-stream", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/export/zip-stream")>()
  return { ...actual, pickZipFile: vi.fn(async () => null) }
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
import { exportAudioPerLine, exportAudioPerLineTo } from "@/lib/export/audio-per-line"
import { downloadBlob } from "@/lib/export/export-service"
import { pickZipFile, type ZipSink } from "@/lib/export/zip-stream"
import { toast } from "@/components/ui/toast"

const mockByLine = vi.mocked(exportAudioPerLine)
const mockByLineTo = vi.mocked(exportAudioPerLineTo)

/** A run that goes on until it is stopped. */
const untilStopped = (signal: AbortSignal | undefined) =>
  new Promise<never>((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason)))

/** Press Cancel on the export's notice in the corner. */
function pressCancel(addToast: ReturnType<typeof vi.spyOn>) {
  const notice = addToast.mock.calls.at(-1)![0] as { actionProps: { onClick: () => void } }
  notice.actionProps.onClick()
}

function line(id: string, at: number): CellData {
  return {
    id, fileId: "f1", original: "source", translated: "translated", context: "", group: "",
    startTime: at, endTime: at + 1,
    selectedAudioId: `take-${id}`,
    attachments: { [`take-${id}`]: { url: `frontier-audio://take-${id}.wav`, type: "audio", durationMs: 10_000 } },
  } as CellData
}

const PROPS = {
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
  cells: [line("a", 0), line("b", 20), line("c", 40)],
}

beforeEach(() => {
  vi.clearAllMocks()
  try { localStorage.removeItem("aq.exportdlg.v1") } catch { /* ignore */ }
  vi.mocked(useProjectCells).mockReturnValue({ files: [], isLoading: false, isTruncated: false } as unknown as ReturnType<typeof useProjectCells>)
  mockByLine.mockImplementation(async (args) => ({
    blob: new Blob([new Uint8Array([1])], { type: "application/zip" }),
    files: args.onlyCells?.size ?? 3, clips: args.onlyCells?.size ?? 3, skipped: 0, skippedClips: [], untimed: 0, silenced: 0, peakPcmBytes: 0, clipFiles: [],
  }))
})

describe("Audio by line too big for this device (AQU-2838)", () => {
  it("asks first, then exports and downloads it part by part, each part its own lines", async () => {
    render(<ExportDialog {...PROPS} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by line"))
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    const offer = await screen.findByTestId("export-line-split")
    expect(offer).toHaveTextContent("Download it in parts?")
    // Nothing is fetched before the person answers.
    expect(mockByLine).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("export-line-split-parts"))
    await waitFor(() => expect(mockByLine).toHaveBeenCalledTimes(2))
    expect(mockByLine.mock.calls.map((c) => [...(c[0].onlyCells ?? [])])).toEqual([["a", "b"], ["c"]])
    // The export's own arguments go to every part.
    expect(mockByLine.mock.calls[1]![0]).toMatchObject({ timing: "source", cells: expect.any(Array) })
    const names = vi.mocked(downloadBlob).mock.calls.map((c) => c[1])
    expect(names).toHaveLength(2)
    expect(names[0]).toMatch(/_audio-by-line_part-1\.zip$/)
    expect(names[1]).toMatch(/_audio-by-line_part-2\.zip$/)
  })

  it("can be stopped from its notice, and no later part is made", async () => {
    mockByLine.mockImplementation(async (args) => untilStopped(args.signal))
    const addToast = vi.spyOn(toast, "add")
    const updateToast = vi.spyOn(toast, "update")
    render(<ExportDialog {...PROPS} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by line"))
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await screen.findByTestId("export-line-split")
    fireEvent.click(screen.getByTestId("export-line-split-parts"))
    await waitFor(() => expect(mockByLine).toHaveBeenCalledTimes(1))
    pressCancel(addToast)
    await waitFor(() =>
      expect(updateToast).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ title: "Export canceled. Nothing was downloaded." })),
    )
    expect(mockByLine).toHaveBeenCalledTimes(1)
    expect(vi.mocked(downloadBlob)).not.toHaveBeenCalled()
    expect(screen.queryByText(/failed/i)).not.toBeInTheDocument()
  })

  it("stopped while writing to a picked file, throws that file away", async () => {
    const abortFile = vi.fn(async () => {})
    const sink: ZipSink = { write: async () => {}, close: async () => null, abort: abortFile }
    vi.mocked(pickZipFile).mockResolvedValueOnce(sink)
    mockByLineTo.mockImplementation(async (_sink, args) => untilStopped(args.signal))
    const addToast = vi.spyOn(toast, "add")
    render(<ExportDialog {...PROPS} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by line"))
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await screen.findByTestId("export-line-split")
    fireEvent.click(screen.getByTestId("export-line-split-whole"))
    await waitFor(() => expect(mockByLineTo).toHaveBeenCalledTimes(1))
    expect(mockByLineTo.mock.calls[0]![0]).toBe(sink)
    pressCancel(addToast)
    await waitFor(() => expect(abortFile).toHaveBeenCalled())
  })

  it("exports one file when the person asks for it whole", async () => {
    render(<ExportDialog {...PROPS} />)
    fireEvent.click(screen.getByText("Export to another format"))
    fireEvent.click(screen.getByText("Audio by line"))
    fireEvent.click(screen.getByRole("button", { name: /^Export$/i }))
    await screen.findByTestId("export-line-split")
    fireEvent.click(screen.getByTestId("export-line-split-whole"))
    await waitFor(() => expect(mockByLine).toHaveBeenCalledTimes(1))
    expect(mockByLine.mock.calls[0]![0].onlyCells).toBeUndefined()
    await waitFor(() => expect(vi.mocked(downloadBlob)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(downloadBlob).mock.calls[0]![1]).toMatch(/_audio-by-line\.zip$/)
  })
})
