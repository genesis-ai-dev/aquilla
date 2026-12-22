// COMEANDSEE slice 2 (board 79 B): the line-up chooser.
import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { LineUpDialog } from "./LineUpDialog"

const candidates = [
  { id: "sub-207", name: "207 · Subtitles", cellCount: 805, sameFilm: true, referenced: true },
  { id: "sub-206", name: "206 · Subtitles", cellCount: 790, sameFilm: false, referenced: false },
]

describe("LineUpDialog", () => {
  it("offers every file, says which share the film, and lines up with the one picked", () => {
    const onLineUp = vi.fn()
    render(<I18nProvider><LineUpDialog open candidates={candidates} filmLength="42:06" onLineUp={onLineUp} onCancel={vi.fn()} /></I18nProvider>)
    expect(screen.getByText("Link with a reference file")).toBeTruthy()
    expect(screen.getByText("805 lines · same film, 42:06")).toBeTruthy()
    expect(screen.getByText("790 lines")).toBeTruthy()
    fireEvent.click(screen.getByTestId("line-up-confirm"))
    expect(onLineUp).toHaveBeenCalledWith("sub-207")
    fireEvent.click(screen.getByTestId("line-up-choice-sub-206").querySelector("button, input, [role=radio]")!)
    fireEvent.click(screen.getByTestId("line-up-confirm"))
    expect(onLineUp).toHaveBeenLastCalledWith("sub-206")
  })

  it("opens what lining up does behind a click (i), never a hover", () => {
    render(<I18nProvider><LineUpDialog open candidates={candidates} onLineUp={vi.fn()} onCancel={vi.fn()} /></I18nProvider>)
    const reveal = document.getElementById("dub-line-up-info")!
    expect(reveal.getAttribute("data-open")).toBe("false")
    fireEvent.click(screen.getByTestId("line-up-info-toggle"))
    expect(reveal.getAttribute("data-open")).toBe("true")
    expect(reveal.textContent).toContain("becomes a reference of this one")
  })

  it("cannot line up when there is no other file", () => {
    render(<I18nProvider><LineUpDialog open candidates={[]} onLineUp={vi.fn()} onCancel={vi.fn()} /></I18nProvider>)
    expect((screen.getByTestId("line-up-confirm") as HTMLButtonElement).disabled).toBe(true)
  })
})
