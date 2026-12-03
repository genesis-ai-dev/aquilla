import { act, fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { TooltipProvider } from "@/components/ui/tooltip"
import { expectDisabledNote } from "@/test-utils/tooltip"
import { describe, expect, it, vi } from "vitest"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { CellTranscriptPreview, classifyTranscriptPreview } from "./CellTranscriptPreview"
import type { WordTiming } from "@/lib/codex-editor/types"

const timings: WordTiming[] = [
  { word: "teh", t0: 0, t1: 0.4, start: 0, end: 3 },
  { word: "house", t0: 0.4, t1: 0.9, start: 4, end: 9 },
]

describe("CellTranscriptPreview", () => {
  it("lets a contributor correct the heard words without re-transcribing", () => {
    const onCorrect = vi.fn()
    render(
      <I18nProvider>
        <CellTranscriptPreview
          timings={timings}
          cellText="the house"
          cellId="c1"
          alignedToCellText={false}
          editable
          onCorrectTranscript={onCorrect}
        />
      </I18nProvider>,
    )
    fireEvent.click(screen.getByRole("button", { name: "Correct the transcript" }))
    const area = screen.getByRole("textbox")
    fireEvent.change(area, { target: { value: "the house" } })
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }))
    expect(onCorrect).toHaveBeenCalledWith("the house")
  })

  // AQU-2733 review (Nov 27): unchanged words are no correction.
  it("Save with the words unchanged saves nothing", () => {
    const onCorrect = vi.fn()
    render(
      <I18nProvider>
        <CellTranscriptPreview timings={timings} cellText="the house" cellId="c1" alignedToCellText={false} editable onCorrectTranscript={onCorrect} />
      </I18nProvider>,
    )
    fireEvent.click(screen.getByRole("button", { name: "Correct the transcript" }))
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }))
    expect(onCorrect).not.toHaveBeenCalled()
    expect(screen.queryByRole("textbox")).toBeNull()
  })

  // AQU-2733 review 5: a person approved this take, so the machine's
  // difference is not a flag — the card shows the transcript neutrally.
  it("on an approved take shows the transcript neutrally, not as a mismatch", () => {
    const { unmount } = render(
      <I18nProvider>
        <CellTranscriptPreview timings={timings} cellText="the house" cellId="c1" alignedToCellText={false} editable />
      </I18nProvider>,
    )
    expect(screen.getByText("The automatic transcript doesn't match the text")).toBeTruthy()
    unmount()
    render(
      <I18nProvider>
        <CellTranscriptPreview timings={timings} cellText="the house" cellId="c1" alignedToCellText={false} editable approved />
      </I18nProvider>,
    )
    expect(screen.getByText("Automatic transcript")).toBeTruthy()
    expect(screen.queryByText(/doesn't match/)).toBeNull()
  })

  // AQU-2733, Sam Nov 27 (Work Review question 117): once a person corrected
  // the transcript it is theirs, not the app's, and the card says so — the way
  // the gloss says "Corrected by a translator".
  it("heads a transcript a person corrected 'Corrected transcript', not a mismatch or the app's", () => {
    const { unmount } = render(
      <I18nProvider>
        <CellTranscriptPreview timings={timings} cellText="the house" cellId="c1" alignedToCellText={false} editable corrected />
      </I18nProvider>,
    )
    expect(screen.getByText("Corrected transcript")).toBeTruthy()
    expect(screen.queryByText(/doesn't match/)).toBeNull()
    expect(screen.queryByText("Automatic transcript")).toBeNull()
    unmount()
    // On an approved take, and on a line with no text yet, too.
    render(
      <I18nProvider>
        <CellTranscriptPreview timings={timings} cellText="" cellId="c1" alignedToCellText={false} editable approved corrected />
      </I18nProvider>,
    )
    expect(screen.getByText("Corrected transcript")).toBeTruthy()
  })

  it("locks correction for reviewers", () => {
    render(
      <I18nProvider>
        <CellTranscriptPreview
          timings={timings}
          cellText="the house"
          cellId="c1"
          alignedToCellText={false}
          editable={false}
          onCorrectTranscript={vi.fn()}
        />
      </I18nProvider>,
    )
    expect(screen.getByLabelText("Contributor+ required to edit transcripts")).toBeTruthy()
  })

  it("does not ask to retranscribe when a correction runs past the cell", () => {
    const inserted = "des celles"
    const timings: WordTiming[] = [
      { word: "des", t0: 0, t1: 0.3, start: 0, end: 3 },
      { word: "cellules", t0: 0.3, t1: 0.9, start: 4, end: 12 },
    ]
    render(
      <I18nProvider>
        <CellTranscriptPreview
          timings={timings}
          cellText={inserted}
          cellId="c1"
          alignedToCellText
          editable
          onRetranscribe={vi.fn()}
          onUseAsCellText={vi.fn()}
        />
      </I18nProvider>,
    )
    expect(screen.queryByText("You changed the text after recording")).not.toBeInTheDocument()
    expect(screen.getByText("The automatic transcript doesn't match the text")).toBeInTheDocument()
  })

  // AQU-2733 (Sam, 2026-11-23): the machine never replaces a person's text in
  // one click — the transcript is offered as the text only on an empty line.
  it("never offers the transcript in place of text the line already has", () => {
    render(
      <I18nProvider>
        <CellTranscriptPreview
          timings={timings} cellText="the house" cellId="c1" alignedToCellText={false}
          editable onRetranscribe={vi.fn()} onUseAsCellText={vi.fn()}
        />
      </I18nProvider>,
    )
    expect(screen.queryByRole("button", { name: /^use /i })).toBeNull()
    expect(screen.getByRole("button", { name: /transcribe again/i })).toBeInTheDocument()
  })

  it("offers the automatic transcript as the text of an empty line", () => {
    const onUse = vi.fn()
    render(
      <I18nProvider>
        <CellTranscriptPreview
          timings={timings} cellText="" cellId="c1" alignedToCellText={false}
          editable onRetranscribe={vi.fn()} onUseAsCellText={onUse}
        />
      </I18nProvider>,
    )
    expect(screen.getByText("Automatic transcript")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Use as the text" }))
    expect(onUse).toHaveBeenCalledWith("teh house")
  })
})

describe("classifyTranscriptPreview", () => {
  const inserted = "first paragraph de section one, il y a des contenus qui seraient des celles."

  it("does not ask to retranscribe when a correction is longer than the text already in the cell", () => {
    // The heard text was inserted earlier. A later correction grew a word
    // and (older builds) reindexed offsets onto that longer string, so the
    // last offset runs past the cell even though the cell was not shortened.
    const corrected = inserted.replace(/celles\.$/, "cellules.")
    const words = corrected.split(/\s+/)
    let cursor = 0
    const timings: WordTiming[] = words.map((word, i) => {
      const start = cursor
      const end = start + word.length
      cursor = end + 1
      return { word, start, end, t0: i, t1: i + 1 }
    })
    expect(timings[timings.length - 1].end).toBeGreaterThan(inserted.length)
    expect(classifyTranscriptPreview(timings, inserted, true)).toBe("differs")
  })

  it("still asks to retranscribe when the cell itself lost the tail of the aligned text", () => {
    const timings: WordTiming[] = [
      { word: "hello", t0: 0, t1: 0.4, start: 0, end: 5 },
      { word: "world", t0: 0.4, t1: 0.9, start: 6, end: 11 },
    ]
    expect(classifyTranscriptPreview(timings, "hello worl", true)).toBe("stale")
  })
})

// AQU-2260 (Sam, Oct 29): a hover may only NAME an icon-only button.
describe("CellTranscriptPreview — no hover explanations", () => {
  async function expectNoHover(el: Element) {
    await userEvent.setup().hover(el)
    await act(() => new Promise((r) => setTimeout(r, 30)))
    expect(screen.queryByRole("tooltip")).toBeNull()
  }

  it("says why a reviewer cannot correct the transcript, on a click", async () => {
    render(
      <I18nProvider>
        <TooltipProvider delay={0}>
          <CellTranscriptPreview
            timings={timings} cellText="the house" cellId="c1" alignedToCellText={false}
            editable={false} onCorrectTranscript={vi.fn()}
          />
        </TooltipProvider>
      </I18nProvider>,
    )
    await expectDisabledNote(
      screen.getByLabelText("Contributor+ required to edit transcripts"),
      "Contributor+ required to edit transcripts",
    )
  })

  it("its text buttons have no hover", async () => {
    const heard: WordTiming[] = [
      { word: "des", t0: 0, t1: 0.3, start: 0, end: 3 },
      { word: "cellules", t0: 0.3, t1: 0.9, start: 4, end: 12 },
    ]
    render(
      <I18nProvider>
        <TooltipProvider delay={0}>
          <CellTranscriptPreview
            timings={heard} cellText="" cellId="c1" alignedToCellText={false} editable
            onRetranscribe={vi.fn()} onUseAsCellText={vi.fn()}
          />
        </TooltipProvider>
      </I18nProvider>,
    )
    await expectNoHover(screen.getByRole("button", { name: "Use as the text" }))
    await expectNoHover(screen.getByRole("button", { name: /Transcribe again/ }))
  })
})
