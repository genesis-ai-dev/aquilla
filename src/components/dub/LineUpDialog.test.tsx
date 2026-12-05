// COMEANDSEE slice 2 (board 79 B): the line-up chooser.
import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { LineUpDialog } from "./LineUpDialog"

const candidates = [
  { id: "sub-207", name: "207 · Subtitles", cellCount: 805, sameFilm: true, pickable: true },
  { id: "sub-206", name: "206 · Subtitles", cellCount: 790, sameFilm: false, pickable: false },
]

describe("LineUpDialog", () => {
  it("offers the Dub's own Subtitles file on the same film, greys a different film, and lines up", () => {
    const onLineUp = vi.fn()
    render(<I18nProvider><LineUpDialog open candidates={candidates} filmLength="42:06" onLineUp={onLineUp} onCancel={vi.fn()} /></I18nProvider>)
    expect(screen.getByText("Line up with another file on the same film")).toBeTruthy()
    expect(screen.getByText("805 lines · same film, 42:06")).toBeTruthy()
    expect(screen.getByText("a different film")).toBeTruthy()
    fireEvent.click(screen.getByTestId("line-up-confirm"))
    expect(onLineUp).toHaveBeenCalledWith("sub-207")
  })

  it("opens what lining up does behind a click (i), never a hover", () => {
    render(<I18nProvider><LineUpDialog open candidates={candidates} onLineUp={vi.fn()} onCancel={vi.fn()} /></I18nProvider>)
    const reveal = document.getElementById("dub-line-up-info")!
    expect(reveal.getAttribute("data-open")).toBe("false")
    fireEvent.click(screen.getByTestId("line-up-info-toggle"))
    expect(reveal.getAttribute("data-open")).toBe("true")
    expect(reveal.textContent).toContain("The link goes one way: Subtitles → Dub.")
  })

  it("cannot line up when nothing can be picked", () => {
    render(<I18nProvider><LineUpDialog open candidates={[candidates[1]]} onLineUp={vi.fn()} onCancel={vi.fn()} /></I18nProvider>)
    expect((screen.getByTestId("line-up-confirm") as HTMLButtonElement).disabled).toBe(true)
  })
})
