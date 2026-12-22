// AQU-2259: the Sources menu rows were hard-coded English ("Film", "Audio
// cues", "Subtitles", "Characters"), so they stayed English in every language.
// Rendered here through a marking translator: a label that skips t() comes out
// unmarked.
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
  it("labels every film menu row from the catalog", () => {
    render(
      <TimelineEditor
        fileId="f1"
        coreMediaUrl="https://cdn/v.mp4"
        film={{ name: "v.mp4", showing: true, onHide: () => {}, onShow: () => {} }}
        editable
        cells={[]}
        onRetimeSubtitle={() => {}}
        onRequestLinkVideo={() => {}}
        onRequestImportCaptions={() => {}}
        canImportCaptions
      />,
    )
    const trigger = screen.getByTestId("tl-sources-menu")
    // The menu is the film's: its name comes from the catalog too.
    expect(trigger).toHaveAccessibleName("⟦Film⟧")
    fireEvent.click(trigger)
    const rows = screen.getAllByRole("menuitem")
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      // The row's own label, before its badge.
      expect(row.textContent?.trimStart().startsWith("⟦")).toBe(true)
    }
    // Question 281 (Dec 10): captions, script alignment and subtitles moved to
    // the open file's ⋯ menu.
    for (const gone of [/⟦Attach captions⟧/, /⟦Align script⟧/, /⟦Subtitles⟧/, /⟦Source cues⟧/, /⟦Characters⟧/]) {
      expect(screen.queryByRole("menuitem", { name: gone })).toBeNull()
    }
  })
})
