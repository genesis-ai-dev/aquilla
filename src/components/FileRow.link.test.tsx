// COMEANDSEE slice 1 (board 77, Q87): the link mark after a linked file's name.
import { describe, expect, it, vi } from "vitest"
import { screen } from "@testing-library/react"

import { FileRow } from "./FileRow"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { expectTooltip, renderWithTooltips } from "@/test-utils/tooltip"
import type { FileReference } from "@/lib/parsers/types"

const file: FileReference = { id: "dub", name: "207 · Dub", type: "vtt", createdAt: "2026-11-30T00:00:00.000Z", cellCount: 670 }
const NOOP = {
  active: false, expanded: false, editing: false,
  onEditCommit: vi.fn(), onEditCancel: vi.fn(), onToggleExpand: vi.fn(), onSelect: vi.fn(), onStartRename: vi.fn(), onMove: vi.fn(),
}

describe("FileRow link mark", () => {
  it("draws ← on the Dub, naming the Subtitles file", async () => {
    renderWithTooltips(<I18nProvider><FileRow file={file} {...NOOP} linkDirection="from" linkOtherName="207 · Subtitles" /></I18nProvider>)
    const mark = screen.getByTestId("file-link-mark-from")
    expect(mark).toHaveTextContent("←")
    expect(mark).toHaveAccessibleName("Linked from 207 · Subtitles")
    await expectTooltip(mark, "Linked from 207 · Subtitles")
  })

  it("draws → on the Subtitles file", () => {
    renderWithTooltips(<I18nProvider><FileRow file={{ ...file, name: "207 · Subtitles" }} {...NOOP} linkDirection="to" linkOtherName="207 · Dub" /></I18nProvider>)
    expect(screen.getByTestId("file-link-mark-to")).toHaveAccessibleName("Links to 207 · Dub")
  })

  it("draws nothing on an unlinked file", () => {
    renderWithTooltips(<I18nProvider><FileRow file={file} {...NOOP} /></I18nProvider>)
    expect(screen.queryByTestId(/file-link-mark/)).toBeNull()
  })
})
