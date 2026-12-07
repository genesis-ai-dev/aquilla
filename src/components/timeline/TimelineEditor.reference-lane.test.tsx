// COMEANDSEE batch 3 (review item 2): the both-ways row on the timeline. It is
// the reference row batch 1 built, so it draws while the timeline follows the
// source, never while it follows recordings, and it is read-only.

import { describe, it, expect, vi, beforeEach } from "vitest"
import { screen, fireEvent, within } from "@testing-library/react"
import { renderWithTooltips } from "@/test-utils/tooltip"
import { TimelineEditor } from "./TimelineEditor"
import type { CellData } from "@/hooks/useCells"
import { bothWaysLane } from "@/lib/files/file-references"
import { buildCueLinkIndex } from "@/lib/sync/cell-links-read"

const line = (id: string, start: number, fileId = "subs"): CellData =>
  ({ id, fileId, original: `${id} words`, translated: "", medium: "text", type: "text", startTime: start, endTime: start + 1.5, attachments: {} }) as unknown as CellData

const subtitles = [line("s1", 1), line("s2", 4)]
const heard = [line("h1", 1.2, "dub"), line("h2", 4.1, "dub")]
const links = buildCueLinkIndex([
  { kind: "text-audio", fromFileId: "subs", fromCellId: "s1", toFileId: "dub", toCellId: "h1", origin: "auto", confidence: 1 },
])
const lane = (on: boolean) => bothWaysLane({ possible: true, on, name: "207 · Dub", sub: "both ways · reference", lines: heard, links })

function renderTimeline(props: Partial<Parameters<typeof TimelineEditor>[0]>) {
  return renderWithTooltips(
    <TimelineEditor
      fileId="subs" coreMediaUrl={null} editable cells={subtitles} timingMode="dubbing"
      onRetimeSubtitle={() => {}} onRetimeTarget={() => {}} onTrimTarget={() => {}}
      {...props}
    />,
  )
}

describe("the both-ways row", () => {
  beforeEach(() => localStorage.clear())

  it("draws the referring file's lines, named for that file, with both ways on", () => {
    renderTimeline({ referenceLane: lane(true) })
    expect(screen.getByTestId("tl-reference-label").textContent).toContain("207 · Dub")
    const row = screen.getByTestId("tl-reference-lane")
    expect(within(row).getByTestId("tl-card-h1")).toBeTruthy()
    expect(within(row).getByTestId("tl-card-h2")).toBeTruthy()
  })

  it("is not there with both ways off", () => {
    renderTimeline({ referenceLane: lane(false) })
    expect(screen.queryByTestId("tl-reference-lane")).toBeNull()
    expect(screen.queryByTestId("tl-reference-label")).toBeNull()
  })

  it("is not there while the timeline follows recordings", () => {
    renderTimeline({ referenceLane: lane(true), timingMode: "audioFirst" })
    expect(screen.queryByTestId("tl-reference-lane")).toBeNull()
  })

  it("is read-only: a drag retimes nothing, and a click selects the paired line of this file", () => {
    const onRetimeSubtitle = vi.fn()
    const onSelectedCellChange = vi.fn()
    renderTimeline({ referenceLane: lane(true), onRetimeSubtitle, onSelectedCellChange })
    const card = within(screen.getByTestId("tl-reference-lane")).getByTestId("tl-card-h1")
    fireEvent.pointerDown(card, { clientX: 200, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 260 })
    fireEvent.pointerUp(window, { clientX: 260 })
    expect(onRetimeSubtitle).not.toHaveBeenCalled()
    fireEvent.click(card)
    expect(onSelectedCellChange).toHaveBeenLastCalledWith("s1")
  })
})
