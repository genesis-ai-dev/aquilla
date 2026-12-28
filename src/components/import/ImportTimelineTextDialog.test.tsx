import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { extractSrtStrings, extractVttStrings } from "@/lib/parsers/subtitle"
import { prepareImportFile } from "@/lib/import"
import { filmFetch, framesAsHundredthsVtt, SAMPLE_CUE } from "@/lib/parsers/frame-timecode.fixtures"
import { ImportTimelineTextDialog } from "./ImportTimelineTextDialog"

const text = "1\n00:00:00,500 --> 00:00:01,500\nSupplied wording"
const bytes = new TextEncoder().encode(text).buffer
vi.mock("@/lib/import", () => ({ prepareImportFile: vi.fn(async () => ({
  fileType: "srt", results: [{ strings: extractSrtStrings(text), rawBytes: bytes }],
})) }))
async function choose() {
  fireEvent.change(screen.getByLabelText("Caption file"), { target: {
    files: [new File([text], "captions.srt", { type: "text/plain" })],
  } })
  // Sam's D2: the review is one line per caption; open the first to edit it.
  fireEvent.click(await screen.findByRole("button", { name: "Edit caption 1" }))
}

// Sam, Dec 11 (Attach captions retired): the caption file comes in as its own
// file and is linked to the open file as a reference. The dialog hands back
// today's import of that one file with the reviewed captions in it.
describe("adding captions as a reference", () => {
  it("asks for no track and hands back the file with the reviewed captions", async () => {
    const confirm = vi.fn(async () => {})
    const cancel = vi.fn()
    render(<ImportTimelineTextDialog mode="reference" projectId="p" mediaName="Episode 1"
      onConfirm={confirm} onCancel={cancel} />)
    expect(screen.getByText(/in the same folder as Episode 1, and is linked to it as a reference/)).toBeInTheDocument()
    await choose()
    expect(screen.queryByLabelText("Destination track")).toBeNull()
    expect(screen.queryByLabelText("Track name")).toBeNull()
    fireEvent.change(screen.getByLabelText("Caption 1 wording"), { target: { value: "Reviewed wording" } })
    fireEvent.click(screen.getByRole("button", { name: "Add as a reference" }))
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce())
    expect(confirm).toHaveBeenCalledWith({
      signal: expect.any(AbortSignal),
      file: expect.objectContaining({ name: "captions.srt" }),
      prepared: { fileType: "srt", results: [expect.objectContaining({
        rawBytes: bytes, strings: [expect.objectContaining({ original: "Reviewed wording" })],
      })] },
    })
    await waitFor(() => expect(cancel).toHaveBeenCalledOnce())
  })

  it("keeps the reviewed captions when the import fails", async () => {
    const cancel = vi.fn()
    render(<ImportTimelineTextDialog mode="reference" projectId="p" mediaName="Episode 1"
      onConfirm={async () => { throw new Error("Couldn't add these captions as a reference. Try again.") }}
      onCancel={cancel} />)
    await choose()
    fireEvent.click(screen.getByRole("button", { name: "Add as a reference" }))
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't add these captions as a reference.")
    expect(cancel).not.toHaveBeenCalled()
    expect(screen.getByLabelText("Caption 1 wording")).toHaveValue("Supplied wording")
  })

  it("refuses a file that is not captions", async () => {
    render(<ImportTimelineTextDialog mode="reference" projectId="p" mediaName="Episode 1"
      onConfirm={async () => {}} onCancel={() => {}} />)
    fireEvent.change(screen.getByLabelText("Caption file"), { target: {
      files: [new File(["x"], "notes.docx")],
    } })
    expect(await screen.findByText("Choose a VTT, SRT, or SBV caption file.")).toBeInTheDocument()
  })
})

// AQU-1566 (option b): on a linked video with no rows the same dialog adds the
// captions as the file's own rows. Nothing about a track is asked.
describe("adding captions as a linked video's rows", () => {
  it("asks for no destination or name and confirms with the reviewed captions only", async () => {
    const confirm = vi.fn(async () => {})
    const cancel = vi.fn()
    render(<ImportTimelineTextDialog mode="rows" projectId="p" mediaName="Film"
      onConfirm={confirm} onCancel={cancel} />)
    expect(screen.getByText(/become this file's rows, ready to translate/)).toBeInTheDocument()
    await choose()
    expect(screen.queryByLabelText("Destination track")).toBeNull()
    expect(screen.queryByLabelText("Track name")).toBeNull()
    expect(screen.queryByRole("button", { name: "Add as a reference" })).toBeNull()
    fireEvent.change(screen.getByLabelText("Caption 1 wording"), { target: { value: "Reviewed wording" } })
    fireEvent.click(screen.getByRole("button", { name: "Add captions as rows" }))
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce())
    expect(confirm).toHaveBeenCalledWith({
      signal: expect.any(AbortSignal),
      source: expect.objectContaining({ artifact: { name: "captions.srt", format: "srt", bytes },
        cues: [expect.objectContaining({ original: "Reviewed wording" })] }),
    })
    await waitFor(() => expect(cancel).toHaveBeenCalledOnce())
  })

  it("keeps the review open with the reason when the rows cannot be added", async () => {
    const cancel = vi.fn()
    render(<ImportTimelineTextDialog mode="rows" projectId="p" mediaName="Film"
      onConfirm={async () => { throw new Error("Someone already added rows to this file. They're showing now.") }}
      onCancel={cancel} />)
    await choose()
    fireEvent.click(screen.getByRole("button", { name: "Add captions as rows" }))
    expect(await screen.findByRole("alert")).toHaveTextContent("Someone already added rows to this file. They're showing now.")
    expect(cancel).not.toHaveBeenCalled()
    expect(screen.getByLabelText("Caption 1 wording")).toHaveValue("Supplied wording")
  })
})

// AQU-2197: a caption file added as a reference gets the same frames-as-hundredths warning,
// choice and conversion as every other VTT import.
describe("adding captions whose times are frame numbers in hundredths (AQU-2197)", () => {
  it("warns, and saves the times converted at the suggested 23.976 fps", async () => {
    const vtt = framesAsHundredthsVtt()
    vi.mocked(prepareImportFile).mockResolvedValueOnce({
      fileType: "vtt", results: [{ name: "ep101.vtt", strings: extractVttStrings(vtt), rawBytes: new TextEncoder().encode(vtt).buffer }],
    } as never)
    const confirm = vi.fn(async () => {})
    render(<ImportTimelineTextDialog mode="reference" projectId="p" mediaName="Film"
      onConfirm={confirm} onCancel={() => {}} />)
    fireEvent.change(screen.getByLabelText("Caption file"), { target: {
      files: [new File([vtt], "ep101.vtt", { type: "text/vtt" })],
    } })
    expect(await screen.findByTestId("frames-as-hundredths")).toHaveTextContent(/frame numbers written as hundredths/)
    fireEvent.click(screen.getByRole("button", { name: "Add as a reference" }))
    await waitFor(() => expect(confirm).toHaveBeenCalled())
    const { prepared } = (confirm.mock.calls[0] as unknown as [{ prepared: { results: { strings: { original: string; start: number }[] }[] } }])[0]
    const cue = prepared.results[0].strings.find((c) => c.original === SAMPLE_CUE.text)!
    expect(cue.start).toBeCloseTo(SAMPLE_CUE.startAt23976, 6)
  })

  it("converts at the linked film's own rate", async () => {
    vi.stubGlobal("fetch", vi.fn(filmFetch("23.976")))
    try {
      const vtt = framesAsHundredthsVtt()
      vi.mocked(prepareImportFile).mockResolvedValueOnce({
        fileType: "vtt", results: [{ name: "ep101.vtt", strings: extractVttStrings(vtt), rawBytes: new TextEncoder().encode(vtt).buffer }],
      } as never)
      const confirm = vi.fn(async () => {})
      render(<ImportTimelineTextDialog mode="reference" projectId="p" mediaName="Film"
        filmUrl="https://cdn.example.test/videos/captions-film/master.m3u8"
        onConfirm={confirm} onCancel={() => {}} />)
      fireEvent.change(screen.getByLabelText("Caption file"), { target: {
        files: [new File([vtt], "ep101.vtt", { type: "text/vtt" })],
      } })
      await waitFor(() => expect(screen.getByTestId("frames-as-hundredths-rate-source"))
        .toHaveTextContent("Converted at 23.976 frames a second, the film's rate."))
      fireEvent.click(screen.getByRole("button", { name: "Add as a reference" }))
      await waitFor(() => expect(confirm).toHaveBeenCalled())
      const { prepared } = (confirm.mock.calls[0] as unknown as [{ prepared: { results: { strings: { original: string; start: number }[] }[] } }])[0]
      expect(prepared.results[0].strings.find((c) => c.original === SAMPLE_CUE.text)!.start).toBeCloseTo(SAMPLE_CUE.startAt23976, 6)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
