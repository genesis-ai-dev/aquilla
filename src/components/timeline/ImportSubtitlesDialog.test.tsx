// Extracting a clip's subtitles: the report is the point. (AQU-1139)
//
// A video arrives with several sidecar files — the subtitle track, a
// forced-narrative track, another language — and nothing about the filename
// tells them apart. So the dialog parses in the browser and states what it
// found BEFORE any event is written, and the two numbers that give a wrong pick
// away (how many cues, and the stretch of clip they cover) have to be on screen
// beside a confirm button that is dead until there is something to confirm.

import { describe, it, expect, vi } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"

import { ImportSubtitlesDialog } from "./ImportSubtitlesDialog"
import { filmFetch, framesAsHundredthsVtt, properlyTimedVtt, SAMPLE_CUE } from "@/lib/parsers/frame-timecode.fixtures"

const VTT = `WEBVTT

00:00:01.000 --> 00:00:03.500
The art of survival

00:00:04.000 --> 00:00:06.250
begins with water.
`

function open(props: Partial<React.ComponentProps<typeof ImportSubtitlesDialog>> = {}) {
  const onConfirm = vi.fn()
  const onCancel = vi.fn()
  render(
    <ImportSubtitlesDialog
      open
      textFileName="survival-ep1"
      onConfirm={onConfirm}
      onCancel={onCancel}
      {...props}
    />,
  )
  return { onConfirm, onCancel }
}

function pick(content: string, fileName: string) {
  const input = screen.getByTestId("import-subtitles-input")
  fireEvent.change(input, {
    target: { files: [new File([content], fileName, { type: "text/plain" })] },
  })
}

describe("ImportSubtitlesDialog", () => {
  it("offers nothing to confirm until a file has been read", () => {
    open()
    expect(screen.getByTestId("import-subtitles-confirm")).toBeDisabled()
  })

  it("reports the cue count and the span before anything is written", async () => {
    const { onConfirm } = open()
    pick(VTT, "survival-ep1.vtt")

    await waitFor(() =>
      expect(screen.getByTestId("import-subtitles-confirm")).not.toBeDisabled(),
    )
    expect(screen.getByTestId("import-subtitles-summary")).toHaveTextContent(
      "2 cues, 0:01 – 0:06",
    )
    // Nothing is written by picking — the confirm is the only write.
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it("hands the parsed cues over on confirm", async () => {
    const { onConfirm } = open()
    pick(VTT, "survival-ep1.vtt")
    await waitFor(() =>
      expect(screen.getByTestId("import-subtitles-confirm")).not.toBeDisabled(),
    )

    fireEvent.click(screen.getByTestId("import-subtitles-confirm"))
    expect(onConfirm).toHaveBeenCalledOnce()
    const [parsed] = onConfirm.mock.calls[0]
    expect(parsed.cues.map((c: { original: string }) => c.original)).toEqual([
      "The art of survival",
      "begins with water.",
    ])
    expect(parsed.report).toMatchObject({ format: "vtt", totalCues: 2 })
  })

  it("refuses a text file that isn't one of the three subtitle formats", async () => {
    open()
    pick("The art of survival\n", "survival-ep1.txt")

    await waitFor(() =>
      expect(screen.getByTestId("import-subtitles-error")).toHaveTextContent(
        /isn't a subtitle file/,
      ),
    )
    expect(screen.getByTestId("import-subtitles-confirm")).toBeDisabled()
  })

  it("refuses the clip itself, dropped onto the picker in place of its sidecar", async () => {
    // The crudest form of the mistake this dialog exists to catch. It is the
    // text DECODER that turns this one away rather than the format check, which
    // is why the message names bytes rather than extensions — worth pinning, so
    // nobody 'fixes' the decode gate and leaves a binary blob reaching a parser.
    open()
    pick("\u0000\u0000\u0000\u0018ftypmp42", "survival-ep1.mp4")

    await waitFor(() =>
      expect(screen.getByTestId("import-subtitles-error")).toHaveTextContent(/binary/),
    )
    expect(screen.getByTestId("import-subtitles-confirm")).toBeDisabled()
  })

  it("refuses a subtitle file that yielded no cues", async () => {
    open()
    pick("WEBVTT\n\n", "empty.vtt")

    await waitFor(() =>
      expect(screen.getByTestId("import-subtitles-error")).toHaveTextContent(
        /No subtitle cues/,
      ),
    )
    expect(screen.getByTestId("import-subtitles-confirm")).toBeDisabled()
  })

  it("counts a cue whose range it could not read, rather than losing it silently", async () => {
    // An untimed cue still imports — it is translatable text — but it cannot be
    // placed against the clip, and that is worth saying before the write rather
    // than leaving someone to hunt for a row that never appeared on a lane.
    open()
    pick(
      `WEBVTT

00:00:01.000 --> 00:00:02.000
timed

00:00:03.000 --> 00:00
untimed
`,
      "mixed.vtt",
    )

    await waitFor(() =>
      expect(screen.getByTestId("import-subtitles-confirm")).not.toBeDisabled(),
    )
    // The malformed range never opens a cue, so it reports as dropped rather
    // than as an untimed row — the silent-loss case the parser's strictness
    // creates and `repairShortFormCueTimestamps` exists to narrow.
    expect(screen.getByTestId("import-subtitles-dropped")).toHaveTextContent(
      "1 cue time could not be read, so its wording is not in this import.")
  })

  it("counts an SBV block whose time line can't be read (import map X-D-silent-cue-drop)", async () => {
    open()
    pick("0:00:01.000,0:00:04.000\nOne\n\nno time here\nTwo\n\n0:00:09.000,0:00:18.000\nThree\n", "ep.sbv")
    await waitFor(() => expect(screen.getByTestId("import-subtitles-confirm")).not.toBeDisabled())
    expect(screen.getByTestId("import-subtitles-dropped")).toHaveTextContent(
      "1 cue time could not be read, so its wording is not in this import.")
  })
})

describe("times written as frame numbers in hundredths (AQU-2197)", () => {
  it("warns, and imports the times converted at the suggested 23.976 fps", async () => {
    const { onConfirm } = open()
    pick(framesAsHundredthsVtt(), "ep101.vtt")
    await waitFor(() => expect(screen.getByTestId("frames-as-hundredths")).toBeInTheDocument())
    fireEvent.click(screen.getByTestId("import-subtitles-confirm"))
    const parsed = onConfirm.mock.calls[0][0]
    const cue = parsed.cues.find((c: { original: string }) => c.original === SAMPLE_CUE.text)
    expect(cue.start).toBeCloseTo(SAMPLE_CUE.startAt23976, 6)
    expect(parsed.report.spanStartMs).toBe(60060)
  })

  it("keeps them when asked", async () => {
    const { onConfirm } = open()
    pick(framesAsHundredthsVtt(), "ep101.vtt")
    await waitFor(() => expect(screen.getByTestId("frames-as-hundredths")).toBeInTheDocument())
    fireEvent.click(screen.getByTestId("frames-as-hundredths-keep"))
    fireEvent.click(screen.getByTestId("import-subtitles-confirm"))
    const cue = onConfirm.mock.calls[0][0].cues.find((c: { original: string }) => c.original === SAMPLE_CUE.text)
    expect(cue.start).toBeCloseTo(SAMPLE_CUE.start, 6)
  })

  it("converts at the file's linked film's own rate", async () => {
    vi.stubGlobal("fetch", vi.fn(filmFetch("23.976")))
    try {
      const { onConfirm } = open({ filmUrl: "https://cdn.example.test/videos/sidecar-film/master.m3u8" })
      pick(framesAsHundredthsVtt(), "ep101.vtt")
      await waitFor(() => expect(screen.getByTestId("frames-as-hundredths-rate-source"))
        .toHaveTextContent("Converted at 23.976 frames a second, the film's rate."))
      fireEvent.click(screen.getByTestId("import-subtitles-confirm"))
      const cue = onConfirm.mock.calls[0][0].cues.find((c: { original: string }) => c.original === SAMPLE_CUE.text)
      expect(cue.start).toBeCloseTo(SAMPLE_CUE.startAt23976, 6)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("covers SRT too", async () => {
    open()
    pick(framesAsHundredthsVtt(24, { srt: true }), "ep101.srt")
    await waitFor(() => expect(screen.getByTestId("frames-as-hundredths")).toBeInTheDocument())
  })

  it("stays quiet on a properly timed file", async () => {
    open()
    pick(properlyTimedVtt(), "ok.vtt")
    await waitFor(() => expect(screen.getByTestId("import-subtitles-summary")).toBeInTheDocument())
    expect(screen.queryByTestId("frames-as-hundredths")).toBeNull()
  })
})

// Import map X-G-dead-drop (Nov 2): the dashed box drew like a drop target, but
// a dropped file did nothing.
describe("ImportSubtitlesDialog's drop box", () => {
  it("takes a dropped file, as the button does, and lights up while one is over it", async () => {
    open()
    const box = screen.getByTestId("import-subtitles-drop")
    fireEvent.dragOver(box)
    expect(box).toHaveAttribute("data-drag-over", "true")
    fireEvent.drop(box, { dataTransfer: { files: [new File([VTT], "survival-ep1.vtt", { type: "text/plain" })] } })
    await waitFor(() => expect(screen.getByTestId("import-subtitles-confirm")).not.toBeDisabled())
    expect(screen.getByTestId("import-subtitles-summary")).toHaveTextContent("2 cues, 0:01 – 0:06")
  })
})
