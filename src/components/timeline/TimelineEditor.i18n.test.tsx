// AQU-2259: the Sources and Check menu rows were hard-coded English ("Film",
// "Audio cues", "Subtitles", "Characters", "Check links"), so they stayed
// English in every language. Rendered here through a marking translator: a
// label that skips t() comes out unmarked.
import { describe, it, expect, vi } from "vitest"
import { render, screen, fireEvent } from "@testing-library/react"
import { translate } from "@/lib/i18n/translate"
import { TimelineEditor } from "./TimelineEditor"

vi.mock("@/lib/i18n/I18nProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/i18n/I18nProvider")>()
  const marked = (key: string, vars?: Record<string, unknown>) =>
    `⟦${translate(undefined, key as never, vars as never)}⟧`
  return { ...actual, useT: () => marked }
})

describe("timeline menus go through translation (AQU-2259)", () => {
  it("labels every Sources row from the catalog", () => {
    render(
      <TimelineEditor
        fileId="f1"
        coreMediaUrl={null}
        editable
        cells={[]}
        onRetimeSubtitle={() => {}}
        onRequestLinkVideo={() => {}}
        // Question 267 (Dec 9): the Film row is in the menu only for someone
        // who may not link (the bar's "Link film" button is the way in
        // otherwise), and the menu has no Source cues or Characters row.
        canLinkVideo={false}
        onRequestImportCaptions={() => {}}
        canImportCaptions
        onRequestAlignScript={() => {}}
        canAlignScript
        onRequestExtractSubtitles={() => {}}
        canExtractSubtitles
      />,
    )
    const trigger = screen.getByTestId("tl-sources-menu")
    // The menu is the film's: its name comes from the catalog too.
    expect(trigger).toHaveAccessibleName("⟦Film⟧")
    fireEvent.click(trigger)
    const rows = screen.getAllByRole("menuitem")
    expect(rows).toHaveLength(4)
    for (const row of rows) {
      // The row's own label, before its badge.
      expect(row.textContent?.trimStart().startsWith("⟦")).toBe(true)
    }
    expect(screen.getByRole("menuitem", { name: /⟦Film⟧/ })).toBeInTheDocument()
    expect(screen.getByRole("menuitem", { name: /⟦Attach captions⟧/ })).toBeInTheDocument()
    expect(screen.getByRole("menuitem", { name: /⟦Align script⟧/ })).toBeInTheDocument()
    expect(screen.getByRole("menuitem", { name: /⟦Subtitles⟧/ })).toBeInTheDocument()
    expect(screen.queryByRole("menuitem", { name: /⟦Source cues⟧/ })).toBeNull()
    expect(screen.queryByRole("menuitem", { name: /⟦Characters⟧/ })).toBeNull()
  })
})
