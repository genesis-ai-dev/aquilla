// AQU-2432 (Sam, Nov 9, rule 8): a line whose room is too narrow to draw as
// its usual box — down to no room at all — is drawn as a MARKER at the seam,
// so it is always possible to see that a line sits there. These pin WHICH
// lines get one and WHERE it goes; the look is the lane's
// (components/timeline/EmptyLineMarker).

import { describe, expect, it } from "vitest"
import { buildProgramme } from "./programme"
import { emptyLineMarkers, hiddenLineMarkers, LINE_MARKER_TAB_PX, placeMarkerTabs } from "./line-markers"
import { buildTimelineLayout } from "./layout"
import type { CellData } from "@/hooks/useCells"

const PX = 40
const takeId = (id: string) => `audio-${id}-1700000000-take.wav`

function bookLine(id: string, opts: { takeMs?: number; roomMs?: number; hidden?: boolean; pullMs?: number } = {}): CellData {
  return {
    id, fileId: "f1", original: `${id} words`, translated: "", medium: "text",
    ...(opts.takeMs != null ? { selectedAudioId: takeId(id) } : {}),
    ...(opts.roomMs != null ? { recordingsRoomMs: opts.roomMs } : {}),
    ...(opts.hidden ? { hidden: true } : {}),
    attachments: opts.takeMs != null
      ? { [takeId(id)]: { type: "audio", url: "frontier-audio://take", slot: "recording", durationMs: opts.takeMs, ...(opts.pullMs != null ? { recordingsOffsetMs: -opts.pullMs } : {}) } }
      : {},
  } as unknown as CellData
}

const markers = (cells: CellData[], pxPerSec = PX, view: [number, number] = [0, 1000]) =>
  emptyLineMarkers({
    cells,
    programme: buildProgramme(cells, { standInLenSec: () => 4 }),
    pxPerSec,
    viewStartSec: view[0],
    viewEndSec: view[1],
  })

describe("which lines get a marker", () => {
  it("a line with no room: one marker, at the seam between the takes either side", () => {
    const cells = [bookLine("a", { takeMs: 5_000 }), bookLine("b", { roomMs: 0 }), bookLine("c", { takeMs: 6_000 })]
    expect(markers(cells)).toEqual([
      { cell: cells[1], atPx: 200, tabLeftPx: 200 - LINE_MARKER_TAB_PX / 2, roomSec: 0, position: 2 },
    ])
  })

  it("a line whose room is narrower than the marker's tab: a marker in the middle of its room, saying how much it has", () => {
    const cells = [bookLine("a", { takeMs: 5_000 }), bookLine("b", { roomMs: 200 }), bookLine("c", { takeMs: 6_000 })]
    const [m] = markers(cells)
    expect(m.roomSec).toBeCloseTo(0.2, 5)
    expect(m.atPx).toBeCloseTo(204, 5) // 5.1 s
  })

  it("a narrowed room still wide enough for its usual box is drawn as that box: no marker", () => {
    const cells = [bookLine("a", { takeMs: 5_000 }), bookLine("b", { roomMs: 2_000 }), bookLine("c", { takeMs: 6_000 })]
    expect(markers(cells)).toEqual([])
  })

  it("…until the timeline is zoomed out far enough that it no longer fits, and back in again", () => {
    const cells = [bookLine("a", { takeMs: 5_000 }), bookLine("b", { roomMs: 2_000 }), bookLine("c", { takeMs: 6_000 })]
    expect(markers(cells, 4)).toHaveLength(1) // 2 s is 8 px
    expect(markers(cells, 400)).toHaveLength(0)
    // A line with no room has its marker at both zoom extremes.
    const closed = [bookLine("a", { takeMs: 5_000 }), bookLine("b", { roomMs: 0 }), bookLine("c", { takeMs: 6_000 })]
    expect(markers(closed, 2)).toHaveLength(1)
    expect(markers(closed, 2_000)).toHaveLength(1)
  })

  // AQU-2432 (review, Nov 9): the marker stands in for the box only when the
  // SQUEEZE, not the zoom, is why the box cannot be drawn.
  it("zoomed far out, a line narrowed a little is drawn like its untouched neighbours, not as a marker", () => {
    const cells = [bookLine("a", { takeMs: 5_000 }), bookLine("b", { roomMs: 3_500 }), bookLine("b2"), bookLine("c", { takeMs: 6_000 })]
    // At 2 px a second: b's 3.5 s is 7 px, and its natural 4 s would be 8 px —
    // too narrow for the tab either way, like b2 beside it.
    expect(markers(cells, 2)).toEqual([])
    // At 3 px a second its natural length would be 12 px and its room is
    // 10.5 px: now the squeeze is why, so it is a marker.
    expect(markers(cells, 3).map((m) => m.cell.id)).toEqual(["b"])
    // No room at all is a marker at every zoom.
    expect(markers([bookLine("a", { takeMs: 5_000 }), bookLine("b", { roomMs: 0 }), bookLine("c", { takeMs: 6_000 })], 0.5)).toHaveLength(1)
  })

  it("a line at its natural length never gets one, however far out the timeline is zoomed", () => {
    const cells = [bookLine("a", { takeMs: 5_000 }), bookLine("b"), bookLine("c", { takeMs: 6_000 })]
    expect(markers(cells, 1)).toEqual([])
  })

  it("a recorded line never gets one: its stored room is ignored", () => {
    const cells = [bookLine("a", { takeMs: 5_000 }), bookLine("b", { takeMs: 3_000, roomMs: 0 }), bookLine("c", { takeMs: 6_000 })]
    expect(markers(cells)).toEqual([])
  })

  it("a line the person has hidden stays hidden: no marker", () => {
    const cells = [bookLine("a", { takeMs: 5_000 }), bookLine("b", { roomMs: 0, hidden: true }), bookLine("c", { takeMs: 6_000 })]
    expect(markers(cells)).toEqual([])
  })

  it("only the lines in view", () => {
    const cells = [bookLine("a", { takeMs: 5_000 }), bookLine("b", { roomMs: 0 }), bookLine("c", { takeMs: 6_000 })]
    expect(markers(cells, PX, [20, 30])).toEqual([])
    expect(markers(cells, PX, [4.9, 30])).toHaveLength(1)
  })
})

describe("at the very start of the file", () => {
  it("the tab stays on the timeline: it starts at the edge instead of hanging off it, and the line keeps its place", () => {
    const cells = [bookLine("a", { roomMs: 0 }), bookLine("b", { takeMs: 6_000 })]
    const [m] = markers(cells)
    expect(m.atPx).toBe(0)
    expect(m.tabLeftPx).toBe(0)
  })
})

describe("several markers at one seam", () => {
  it("their tabs sit side by side, in the lines' order, so each can be pointed at; each line keeps its own place", () => {
    const cells = [
      bookLine("a", { takeMs: 5_000 }),
      bookLine("b", { roomMs: 0 }),
      bookLine("c", { roomMs: 0 }),
      bookLine("d", { takeMs: 6_000 }),
    ]
    const [b, c] = markers(cells)
    expect([b.cell.id, c.cell.id]).toEqual(["b", "c"])
    expect([b.atPx, c.atPx]).toEqual([200, 200])
    expect(b.tabLeftPx).toBe(194)
    expect(c.tabLeftPx).toBe(194 + LINE_MARKER_TAB_PX)
    expect([b.position, c.position]).toEqual([2, 3])
  })
})

// AQU-2503 (Sam, Nov 9; DECISIONS 8a): a recorded line brought back without
// room — the next take pulled back over the whole of its take — has no width
// of its own either. It is drawn as the same marker, saying why.
describe("a recorded line the next take comes in over", () => {
  it("over the whole of it: the marker at the seam, saying the next take plays over its take", () => {
    const cells = [bookLine("a", { takeMs: 4_000 }), bookLine("b", { takeMs: 4_000 }), bookLine("c", { takeMs: 4_000, pullMs: 4_000 })]
    expect(markers(cells)).toEqual([
      { cell: cells[1], atPx: 160, tabLeftPx: 160 - LINE_MARKER_TAB_PX / 2, roomSec: 0, position: 2, kind: "overlapped" },
    ])
  })

  it("over part of it, leaving room for its box: no marker", () => {
    const cells = [bookLine("a", { takeMs: 4_000 }), bookLine("b", { takeMs: 4_000 }), bookLine("c", { takeMs: 4_000, pullMs: 1_000 })]
    expect(markers(cells)).toEqual([])
  })
})

// AQU-2503 (Sam, Nov 9; drawing 6, DECISIONS 8b): for a lead with "Show hidden
// cells" on, a marker where a hidden line lives — at the seam following the
// recordings (and in books), at the line's own start following the source.
describe("hiddenLineMarkers — where a hidden line lives", () => {
  const PX40 = 40
  const four = () => [bookLine("l1", { takeMs: 4_000 }), bookLine("l2", { takeMs: 4_000 }), bookLine("l4", { takeMs: 4_000 }), bookLine("l5", { takeMs: 4_000 })]
  const hidden3 = () => bookLine("l3", { takeMs: 4_000, hidden: true })
  /** Laid out as the timeline lays it out, following the recordings. */
  const recordings = (lines: CellData[]) => buildTimelineLayout("audioFirst", lines, lines, null, { standInLenSec: () => 4 })

  it("following the recordings: at the seam where it would come back (drawing 6: 0:08, between lines 2 and 4)", () => {
    const lines = four()
    // l3 sits between l2 and l4 in the file's order.
    const order = [lines[0], lines[1], hidden3(), lines[2], lines[3]]
    const marks = hiddenLineMarkers({ hidden: [order[2]], lines: order, layout: recordings(lines), pxPerSec: PX40, viewStartSec: 0, viewEndSec: 100 })
    expect(marks).toEqual([{ cell: order[2], atPx: 320, tabLeftPx: 320 - LINE_MARKER_TAB_PX / 2, roomSec: 0, position: 3, kind: "hidden" }])
  })

  it("a hidden last line: at the end of the line before it", () => {
    const lines = four()
    const last = bookLine("l6", { takeMs: 4_000, hidden: true })
    const marks = hiddenLineMarkers({ hidden: [last], lines: [...lines, last], layout: recordings(lines), pxPerSec: PX40, viewStartSec: 0, viewEndSec: 100 })
    expect(marks.map((m) => m.atPx)).toEqual([640])
  })

  it("following the source: at the line's own start", () => {
    const cue = (id: string, s: number, e: number, hidden = false) =>
      ({ id, fileId: "f1", original: id, translated: "", medium: "text", startTime: s, endTime: e, attachments: {}, ...(hidden ? { hidden: true } : {}) }) as unknown as CellData
    const lines = [cue("l1", 0, 4), cue("l2", 4.5, 8), cue("l4", 12.5, 16)]
    const h = cue("l3", 8.5, 12, true)
    const layout = buildTimelineLayout("dubbing", lines, lines)
    const marks = hiddenLineMarkers({ hidden: [h], lines: [...lines, h], layout, pxPerSec: PX40, viewStartSec: 0, viewEndSec: 100 })
    expect(marks.map((m) => [m.cell.id, m.atPx, m.kind])).toEqual([["l3", 340, "hidden"]])
  })

  it("only in view", () => {
    const lines = four()
    const order = [lines[0], lines[1], hidden3(), lines[2], lines[3]]
    expect(hiddenLineMarkers({ hidden: [order[2]], lines: order, layout: recordings(lines), pxPerSec: PX40, viewStartSec: 10, viewEndSec: 20 })).toEqual([])
  })

  it("beside another marker at the same seam, the two tabs sit side by side", () => {
    // l2 has no room (its own marker at 4 s); l3, hidden, would come back at 4 s too.
    const lines = [bookLine("l1", { takeMs: 4_000 }), bookLine("l2", { roomMs: 0 }), bookLine("l4", { takeMs: 4_000 })]
    const h = bookLine("l3", { takeMs: 4_000, hidden: true })
    const layout = recordings(lines)
    const room = emptyLineMarkers({ cells: lines, programme: layout.programme, pxPerSec: PX40, viewStartSec: 0, viewEndSec: 100 })
    const hid = hiddenLineMarkers({ hidden: [h], lines: [lines[0], lines[1], h, lines[2]], layout, pxPerSec: PX40, viewStartSec: 0, viewEndSec: 100 })
    const all = placeMarkerTabs([...room, ...hid])
    expect(all.map((m) => [m.cell.id, m.atPx, m.tabLeftPx])).toEqual([
      ["l2", 160, 160 - LINE_MARKER_TAB_PX / 2],
      ["l3", 160, 160 + LINE_MARKER_TAB_PX / 2],
    ])
  })
})

// For the film merge (merge-recipes/hidden-lines-with-film-bundle-and-exports):
// a file laid out, following the recordings, from OTHER lines (a cue file's
// heard lines) — a hidden subtitle line is not among them, and its marker sits
// where its card would, never at 0:00.
describe("hiddenLineMarkers — a line laid out on its file's clock", () => {
  it("sits where its card would sit, not at the start", () => {
    const SRC = "audio-f1-1690000000-shared.mp3"
    const heard = (id: string, s: number, e: number) =>
      ({ id, fileId: "f1", original: id, translated: "", medium: "media", startTime: s, endTime: e, attachments: { [SRC]: { type: "audio", url: "frontier-audio://src" } } }) as unknown as CellData
    const lines = [heard("h1", 0, 4), heard("h2", 4, 8), heard("h3", 8, 12)]
    const sub = { id: "s2", fileId: "f1", original: "s2", translated: "", medium: "text", startTime: 4.5, endTime: 7.5, hidden: true, attachments: {} } as unknown as CellData
    const layout = buildTimelineLayout("audioFirst", lines, lines, null, { standInLenSec: () => 4 })
    const marks = hiddenLineMarkers({ hidden: [sub], lines: [...lines, sub], layout, pxPerSec: 40, viewStartSec: 0, viewEndSec: 100 })
    expect(marks).toHaveLength(1)
    expect(marks[0].atPx).toBeGreaterThan(0)
    expect(marks[0].atPx).toBeCloseTo(4.5 * 40, 0)
  })
})
