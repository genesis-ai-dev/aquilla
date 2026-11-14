// AQU-2432 (review, Nov 9): the marker's words. It names its line the way the
// text table numbers it (the table's # column), not by the line's place among
// the lines the timeline happens to lay out (a book's chapter), and writes its
// seconds in the reader's own number format.
import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

let readerLocale = "en"
vi.mock("@/lib/i18n/I18nProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/i18n/I18nProvider")>()
  return { ...actual, useI18n: () => ({ ...actual.useI18n(), locale: readerLocale }) }
})

import { EmptyLineMarker } from "./EmptyLineMarker"
import { TimelineOrigin } from "./timeline-origin"
import { EditorActionsProvider } from "@/context/EditorActionsContext"
import type { EmptyLineMarkerSpec } from "@/lib/timeline/line-markers"
import type { CellData } from "@/hooks/useCells"

const line = (over: Partial<CellData> = {}) => ({ id: "b", fileId: "f1", original: "b words", translated: "", ...over }) as CellData
const spec = (roomSec: number, cell = line()): EmptyLineMarkerSpec => ({ cell, atPx: 100, tabLeftPx: 94, roomSec, position: 2 })
const said = () => (screen.getByTestId("tl-line-marker-b-tab").getAttribute("aria-label") ?? "").replace(/[⁦-⁩]/g, "")

describe("the marker's words (AQU-2432)", () => {
  it("a line with no label and no reference is named by the table's number for it, not its place on the timeline", () => {
    render(
      <EditorActionsProvider value={{ lineNumberFor: (id) => (id === "b" ? "14" : null) }}>
        <EmptyLineMarker marker={spec(0)} selected={false} onSelect={() => {}} />
      </EditorActionsProvider>,
    )
    expect(said()).toBe("Line 14 isn't recorded yet. It has no room here. Drag the next take later to give it room.")
  })

  it("its label or its reference still come first", () => {
    render(
      <EditorActionsProvider value={{ lineNumberFor: () => "14" }}>
        <EmptyLineMarker marker={spec(0, line({ globalReferences: ["GEN 2:3"] }))} selected={false} onSelect={() => {}} />
      </EditorActionsProvider>,
    )
    expect(said()).toMatch(/^Genesis 2:3 isn't recorded yet\./)
  })

  it("with no table to ask (a line the table does not show), its place on the timeline", () => {
    render(<EmptyLineMarker marker={spec(0)} selected={false} onSelect={() => {}} />)
    expect(said()).toMatch(/^Line 2 isn't recorded yet\./)
  })

  it("the seconds are written in the reader's number format", () => {
    readerLocale = "fr"
    try {
      render(<EmptyLineMarker marker={spec(0.2)} selected={false} onSelect={() => {}} />)
      expect(said()).toBe("Line 2 isn't recorded yet. It has only 0,2 s of room here. Drag the next take later to give it room.")
    } finally {
      readerLocale = "en"
    }
  })
})

// AQU-2503 (Sam, Nov 9; DECISIONS 8a): a recorded line brought back without
// room is drawn as the marker too, and says why it has no width.
describe("the marker of a line the next take plays over (AQU-2503)", () => {
  it("says it has no room because the next take plays over its take", () => {
    render(
      <EditorActionsProvider value={{ lineNumberFor: () => "3" }}>
        <EmptyLineMarker marker={{ ...spec(0), kind: "overlapped" }} selected={false} onSelect={() => {}} />
      </EditorActionsProvider>,
    )
    expect(said()).toBe("Line 3 has no room here: the next take plays over its take. Drag the next take later to give it room.")
  })
})

// AQU-2503 (Sam, Nov 9; drawing 6, DECISIONS 8b): the lead's marker where a
// hidden line lives — the existing marker, its 12 px tab solid with an
// eye-off icon, the existing "Hidden" words, and a click that offers "Show
// cell". The takes rows get just its dashed line.
describe("the marker where a hidden line lives (AQU-2503)", () => {
  const hiddenSpec = (): EmptyLineMarkerSpec => ({ ...spec(0), kind: "hidden" })

  it("is named as hidden, with a solid tab and an eye-off icon", () => {
    render(
      <EditorActionsProvider value={{ lineNumberFor: () => "3" }}>
        <EmptyLineMarker marker={hiddenSpec()} selected={false} onSelect={() => {}} onShowHidden={() => {}} />
      </EditorActionsProvider>,
    )
    const tab = screen.getByTestId("tl-line-marker-b-tab")
    expect(said()).toBe("Line 3 is hidden")
    expect(tab.className).not.toContain("border-dashed")
    expect(tab.querySelector("svg")).not.toBeNull()
    // The existing 12 px tab (DECISIONS 8b), not the drawing's 18 × 14.
    expect(screen.getByTestId("tl-line-marker-b").style.width).toBe("12px")
  })

  it("a click offers one thing, Show cell, and it shows the line", async () => {
    const onShowHidden = vi.fn()
    const onSelect = vi.fn()
    render(<EmptyLineMarker marker={hiddenSpec()} selected={false} onSelect={onSelect} onShowHidden={onShowHidden} />)
    fireEvent.click(screen.getByTestId("tl-line-marker-b-tab"))
    const items = await screen.findAllByRole("menuitem")
    expect(items.map((i) => i.textContent)).toEqual(["Show cell"])
    fireEvent.click(items[0])
    expect(onShowHidden).toHaveBeenCalledWith("b")
    expect(onSelect).not.toHaveBeenCalled()
  })

  it("in a takes row: just the dashed line, no tab", () => {
    render(<EmptyLineMarker marker={hiddenSpec()} selected={false} onSelect={() => {}} lineOnly />)
    expect(screen.getByTestId("tl-line-marker-b-line")).toBeInTheDocument()
    expect(screen.queryByTestId("tl-line-marker-b-tab")).toBeNull()
  })
})

// Merge of dev (Keean's clipped lane columns): a time column is one slice
// wide, and everything in it is drawn from that column's left edge. The
// marker is placed in canvas pixels, so it takes the column's origin off, as
// every chip does; its line keeps its place inside the marker.
describe("the marker inside a time column", () => {
  it("is drawn from the column's left edge", () => {
    render(
      <TimelineOrigin px={60}>
        <EmptyLineMarker marker={spec(0)} selected={false} onSelect={() => {}} />
      </TimelineOrigin>,
    )
    expect(screen.getByTestId("tl-line-marker-b").style.left).toBe("34px")
    expect(screen.getByTestId("tl-line-marker-b-line").style.left).toBe("6px")
  })
})
