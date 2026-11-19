// AQU-2432 (Sam, Nov 9, rule 8): the line's OWN rows. A line whose room was
// closed too narrow to draw its dashed box — down to none — is drawn there as
// the same marker the takes row shows, so the line never silently disappears
// from the rows that are its own (its box would be a sliver under the next
// line's box).

import { describe, it, expect, vi } from "vitest"
import { screen, fireEvent } from "@testing-library/react"
import { renderWithTooltips } from "@/test-utils/tooltip"
import { TimelineLane } from "./TimelineLane"
import { buildTimelineLayout } from "@/lib/timeline/layout"
import { LINE_MARKER_TAB_PX } from "@/lib/timeline/line-markers"
import { TimelineOrigin } from "./timeline-origin"
import type { CellData } from "@/hooks/useCells"

const PX = 40
const takeId = (id: string) => `audio-${id}-1700000000-take.wav`

function bookLine(id: string, opts: { takeMs?: number; roomMs?: number; hidden?: boolean } = {}): CellData {
  return {
    id, fileId: "f1", original: `${id} words`, translated: "", medium: "text",
    ...(opts.takeMs != null ? { selectedAudioId: takeId(id) } : {}),
    ...(opts.roomMs != null ? { recordingsRoomMs: opts.roomMs } : {}),
    ...(opts.hidden ? { hidden: true } : {}),
    attachments: opts.takeMs != null
      ? { [takeId(id)]: { type: "audio", url: "frontier-audio://take", slot: "recording", durationMs: opts.takeMs } }
      : {},
  } as unknown as CellData
}

const book = (b: Parameters<typeof bookLine>[1] = {}) => [bookLine("a", { takeMs: 5_000 }), bookLine("b", b), bookLine("c", { takeMs: 6_000 })]

function renderLane(cells: CellData[], props: Partial<Parameters<typeof TimelineLane>[0]> = {}) {
  const layout = buildTimelineLayout("audioFirst", cells, cells, null, { standInLenSec: () => 4 })
  return renderWithTooltips(
    <TimelineLane
      cells={cells}
      variant="subtitle"
      layout={layout}
      pxPerSec={PX}
      viewStartSec={0}
      viewEndSec={100}
      selectedId={null}
      editable
      retimable={false}
      onSelect={() => {}}
      onRetime={() => {}}
      {...props}
    />,
  )
}

describe("a line with too little room, in its own rows (AQU-2432, Nov 9)", () => {
  it("at its natural length it is its usual dashed box", () => {
    renderLane(book())
    const card = screen.getByTestId("tl-card-b")
    expect(card).toHaveAttribute("data-stand-in")
    expect(card.className).toContain("border-dashed")
    expect(screen.queryByTestId("tl-line-marker-b")).toBeNull()
  })

  it("with no room it is the marker at the seam, in place of a box nobody could see", () => {
    renderLane(book({ roomMs: 0 }))
    expect(screen.queryByTestId("tl-card-b")).toBeNull()
    const marker = screen.getByTestId("tl-line-marker-b")
    expect(parseFloat(marker.style.left)).toBe(5 * PX - LINE_MARKER_TAB_PX / 2)
    // Its neighbours' boxes are where the layout puts them.
    expect(parseFloat(screen.getByTestId("tl-card-c").style.left)).toBe(5 * PX)
  })

  // The lanes draw in time columns 2048px wide, each positioned from its own
  // left edge; a marker drawn at its whole-timeline x was clipped away in
  // every column after the first.
  it("past the first time column it is drawn from that column's edge, at the seam, as its neighbour is", () => {
    const cells = [bookLine("a", { takeMs: 60_000 }), bookLine("b", { roomMs: 0 }), bookLine("c", { takeMs: 6_000 })]
    const layout = buildTimelineLayout("audioFirst", cells, cells, null, { standInLenSec: () => 4 })
    renderWithTooltips(
      <TimelineOrigin px={2048}>
        <TimelineLane
          cells={cells} variant="subtitle" layout={layout} pxPerSec={PX}
          viewStartSec={51.2} viewEndSec={102.4} selectedId={null} editable retimable={false}
          onSelect={() => {}} onRetime={() => {}}
        />
      </TimelineOrigin>,
    )
    const marker = screen.getByTestId("tl-line-marker-b")
    expect(parseFloat(marker.style.left)).toBe(60 * PX - 2048 - LINE_MARKER_TAB_PX / 2)
    const seam = parseFloat(marker.style.left) + parseFloat(screen.getByTestId("tl-line-marker-b-line").style.left)
    expect(seam).toBe(parseFloat(screen.getByTestId("tl-card-c").style.left))
  })

  it("a narrowed room still wide enough for its box keeps the box", () => {
    renderLane(book({ roomMs: 2_000 }))
    expect(screen.getByTestId("tl-card-b")).toBeInTheDocument()
    expect(screen.queryByTestId("tl-line-marker-b")).toBeNull()
  })

  it("clicking the marker selects the line and takes the playhead to it, as clicking its box does", () => {
    const onSelect = vi.fn()
    const onSeek = vi.fn()
    renderLane(book({ roomMs: 0 }), { onSelect, onSeek })
    fireEvent.click(screen.getByTestId("tl-line-marker-b-tab"))
    expect(onSelect).toHaveBeenCalledWith("b")
    expect(onSeek).toHaveBeenCalledWith("b")
  })

  // AQU-2503 (Sam, Nov 9): a hidden line is gone from the timeline: no card,
  // and no room marker (the lead's own marker is a separate list).
  it("a hidden line is not drawn: no card, and no room marker", () => {
    renderLane(book({ roomMs: 0, hidden: true }))
    expect(screen.queryByTestId("tl-line-marker-b")).toBeNull()
    expect(screen.queryByTestId("tl-card-b")).toBeNull()
  })

  it("following the source there is no room and no marker", () => {
    const cells = book({ roomMs: 0 }).map((c, i) => ({ ...c, startTime: i * 4, endTime: i * 4 + 4 }) as CellData)
    renderWithTooltips(
      <TimelineLane
        cells={cells} variant="subtitle" layout={buildTimelineLayout("dubbing", cells, cells)}
        pxPerSec={PX} viewStartSec={0} viewEndSec={100} selectedId={null} editable retimable={false}
        onSelect={() => {}} onRetime={() => {}}
      />,
    )
    expect(screen.queryByTestId("tl-line-marker-b")).toBeNull()
    expect(screen.getByTestId("tl-card-b")).toBeInTheDocument()
  })
})

// AQU-2503 (Sam, Nov 9; drawing 6): a lead's marker where a hidden line lives,
// its tab in this row, beside any room marker at the same seam.
describe("the Lines row: where a hidden line lives (AQU-2503)", () => {
  const hiddenAt = (cell: CellData, atPx: number) => ({ cell, atPx, tabLeftPx: atPx - LINE_MARKER_TAB_PX / 2, roomSec: 0, position: 2, kind: "hidden" as const })

  it("draws its tab, and a click there offers Show cell", async () => {
    const onShowHidden = vi.fn()
    const h = bookLine("h", { takeMs: 4_000, hidden: true })
    renderLane([bookLine("a", { takeMs: 5_000 }), bookLine("c", { takeMs: 6_000 })], { hiddenMarkers: [hiddenAt(h, 200)], onShowHidden })
    const tab = screen.getByTestId("tl-line-marker-h-tab")
    expect(tab).toHaveAttribute("data-kind", "hidden")
    fireEvent.click(tab)
    fireEvent.click(await screen.findByTestId("tl-line-marker-h-show"))
    expect(onShowHidden).toHaveBeenCalledWith("h")
  })

  it("beside a room marker at the same seam, the tabs sit side by side", () => {
    const h = bookLine("h", { takeMs: 4_000, hidden: true })
    renderLane(book({ roomMs: 0 }), { hiddenMarkers: [hiddenAt(h, 200)] })
    const room = screen.getByTestId("tl-line-marker-b")
    const hidden = screen.getByTestId("tl-line-marker-h")
    expect(parseFloat(hidden.style.left)).toBe(parseFloat(room.style.left) + LINE_MARKER_TAB_PX)
  })

  it("without them (a contributor, or a lead with Show hidden cells off) there is nothing", () => {
    renderLane([bookLine("a", { takeMs: 5_000 }), bookLine("c", { takeMs: 6_000 })])
    expect(document.querySelector('[data-kind="hidden"]')).toBeNull()
  })
})
