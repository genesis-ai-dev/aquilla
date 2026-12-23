// References on the timeline: each file the open file refers to draws its
// lines as a read-only row after the tracks, while the timeline follows the
// source, never while it follows recordings.

import { describe, it, expect, vi } from "vitest"
import { screen, fireEvent, within } from "@testing-library/react"
import { renderWithTooltips } from "@/test-utils/tooltip"
import { TimelineEditor } from "./TimelineEditor"
import type { CellData } from "@/hooks/useCells"
import { referenceCells, subtitleLinesFromRows, type ReferenceLaneProps } from "@/lib/dub/reference-lane"
import type { CellRow } from "@/lib/sync/cells-read-types"

const line = (id: string, start: number, fileId = "subs"): CellData =>
  ({ id, fileId, original: `${id} words`, translated: "", medium: "text", type: "text", startTime: start, endTime: start + 1.5, attachments: {} }) as unknown as CellData

const own = [line("s1", 1), line("s2", 4)]
const row = (cellId: string, startMs: number): CellRow => ({
  cellId, side: "source", value: `${cellId} words`, valueHtml: null, type: "text", canonicalRef: null, anchorCellId: null,
  eventId: "e", sourceEventId: null, lastEditor: null, lastEditAt: 0, validated: false, wordCount: 0, startMs, endMs: startMs + 1500,
})
/** An added reference's row, built the way the workspace builds it. */
const added = (fileId: string, name: string, ids: string[]): ReferenceLaneProps => ({
  name,
  sub: "reference",
  cells: referenceCells(subtitleLinesFromRows(ids.map((id, i) => row(id, 1000 + i * 3000)), ""), fileId),
  pairedIds: () => new Set(),
  heardFor: () => null,
  readout: () => null,
})

function renderTimeline(props: Partial<Parameters<typeof TimelineEditor>[0]>) {
  return renderWithTooltips(
    <TimelineEditor
      fileId="subs" coreMediaUrl={null} editable cells={own} timingMode="dubbing"
      onRetimeSubtitle={() => {}} onRetimeTarget={() => {}} onTrimTarget={() => {}}
      {...props}
    />,
  )
}

describe("reference rows", () => {
  it("draws a row for an added reference, named for that file", () => {
    renderTimeline({ referenceLanes: [added("script", "Script", ["x1", "x2"])] })
    expect(screen.getByTestId("tl-reference-label").textContent).toContain("Script")
    const lane = screen.getByTestId("tl-reference-lane")
    expect(within(lane).getByTestId("tl-card-x1")).toBeTruthy()
    expect(within(lane).getByTestId("tl-card-x2")).toBeTruthy()
  })

  it("draws one row per reference, in order", () => {
    renderTimeline({ referenceLanes: [added("a", "First", ["a1"]), added("b", "Second", ["b1"])] })
    expect(screen.getAllByTestId("tl-reference-label").map((l) => l.textContent)).toEqual([
      expect.stringContaining("First"),
      expect.stringContaining("Second"),
    ])
    const lanes = screen.getAllByTestId("tl-reference-lane")
    expect(within(lanes[0]).getByTestId("tl-card-a1")).toBeTruthy()
    expect(within(lanes[1]).getByTestId("tl-card-b1")).toBeTruthy()
  })

  it("no references, no row", () => {
    renderTimeline({})
    expect(screen.queryByTestId("tl-reference-lane")).toBeNull()
    expect(screen.queryByTestId("tl-reference-label")).toBeNull()
  })

  it("is not there while the timeline follows recordings", () => {
    renderTimeline({ referenceLanes: [added("script", "Script", ["x1"])], timingMode: "audioFirst" })
    expect(screen.queryByTestId("tl-reference-lane")).toBeNull()
  })

  it("is read-only: a drag retimes nothing", () => {
    const onRetimeSubtitle = vi.fn()
    renderTimeline({ referenceLanes: [added("script", "Script", ["x1"])], onRetimeSubtitle })
    const card = within(screen.getByTestId("tl-reference-lane")).getByTestId("tl-card-x1")
    fireEvent.pointerDown(card, { clientX: 200, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 260 })
    fireEvent.pointerUp(window, { clientX: 260 })
    expect(onRetimeSubtitle).not.toHaveBeenCalled()
  })
})
