// AQU-2432 (Sam, Nov 9, rule 8): THE MARKER for a line with too little room.
//
// Following the recordings, dragging the next take earlier against a line
// nobody has recorded closes that line's room, down to nothing
// (lib/timeline/line-room). A line with no room has no width, so its usual
// box cannot be drawn — and a line that silently disappears is how its room
// "bit later" before this rule. So a line whose room was made too narrow to
// draw is drawn as a marker instead: always there, at every zoom.
//
// This module says WHICH lines get one and WHERE; the lanes draw it
// (components/timeline/EmptyLineMarker).
//
//   - Only a line whose room was MADE smaller than its natural length. A line
//     at its natural length that merely looks narrow because the timeline is
//     zoomed far out gets none — there would be one on every unrecorded line,
//     and nothing a drag could give it.
//   - Only while the room is narrower than the marker's own tab; wider, its
//     usual box fits and is drawn as always.
//   - AQU-2432 (review, Nov 9): and only when the squeeze is why: a room of
//     none, or one under the tab where its natural length would fill it.
//     Zoomed out so far that even its natural length would not, it is drawn
//     as its untouched neighbours are.
//   - Never a line the person has hidden.
//   - AQU-2503 (Sam, Nov 9; DECISIONS 8a): and a RECORDED line the next take
//     comes in over so far that it has no box left to draw — a line brought
//     back without room ("overlapped"): its take plays on under the next
//     line's, and the marker says so.

import type { CellData } from "@/hooks/useCells"
import { isHiddenCell } from "@/lib/cells/hidden"
import type { TimelineLayout } from "./layout"
import { isUnrecordedSlot, naturalStartSec, programmeLines, type Programme } from "./programme"

/** The marker's tab: wide enough to point at. A room narrower than this is
 *  drawn as the marker; one at least this wide as its usual box. */
export const LINE_MARKER_TAB_PX = 12

export interface EmptyLineMarkerSpec {
  cell: CellData
  /** Where the line sits, in px from the lane's start: the seam between its
   *  neighbours for a line with no room, the middle of its room otherwise. */
  atPx: number
  /** The left edge of its tab. Centred on `atPx`, unless another marker's tab
   *  is already there: then beside it, in the lines' order. */
  tabLeftPx: number
  /** How much room the line has, in seconds (0: none). */
  roomSec: number
  /** The line's place among the timeline's lines, from 1. */
  position: number
  /** AQU-2503: why it is a marker, when not for its room: "overlapped", a
   *  recorded line the next take comes in over; "hidden", where a hidden
   *  line lives (`hiddenLineMarkers`). Absent: its room. */
  kind?: "overlapped" | "hidden"
}

export function emptyLineMarkers(args: {
  /** The lines to consider, e.g. a track's lines with no take on it. */
  cells: readonly CellData[]
  programme: Programme | null | undefined
  pxPerSec: number
  viewStartSec: number
  viewEndSec: number
}): EmptyLineMarkerSpec[] {
  const { cells, programme, pxPerSec, viewStartSec, viewEndSec } = args
  if (!programme || cells.length === 0) return []
  const padSec = LINE_MARKER_TAB_PX / pxPerSec
  let positions: Map<string, number> | null = null
  const out: EmptyLineMarkerSpec[] = []
  for (const cell of cells) {
    const slot = programme.byCellId.get(cell.id)
    if (!slot || isHiddenCell(cell)) continue
    // `naturalLenSec` is only on an unrecorded line whose room was made
    // smaller; AQU-2503: `shortenedBySec`, on a line the next one was pulled
    // back over — a marker only for a recorded one (an unrecorded line's
    // pull-back reads as none: AQU-2432).
    const overlapped = slot.naturalLenSec == null && (slot.shortenedBySec ?? 0) > 0 && !isUnrecordedSlot(slot)
    const fullLenSec = slot.naturalLenSec ?? (overlapped ? slot.slotLenSec + slot.shortenedBySec! : null)
    if (fullLenSec == null) continue
    // AQU-2432 (review, Nov 9): only when the SQUEEZE, not the zoom, is why
    // its box cannot be drawn — no room at all, or a room too narrow for the
    // tab where its natural length would be wide enough. Zoomed far out, a
    // line narrowed a little is drawn as its untouched neighbours are.
    const squeezed = slot.slotLenSec <= 0 ||
      (slot.slotLenSec * pxPerSec < LINE_MARKER_TAB_PX && fullLenSec * pxPerSec >= LINE_MARKER_TAB_PX)
    if (!squeezed) continue
    const endSec = slot.startSec + slot.slotLenSec
    if (endSec + padSec < viewStartSec || slot.startSec - padSec > viewEndSec) continue
    positions ??= new Map(programme.slots.map((s, i) => [s.cellId, i + 1]))
    const atPx = (slot.startSec + slot.slotLenSec / 2) * pxPerSec
    out.push({
      cell, atPx, tabLeftPx: atPx - LINE_MARKER_TAB_PX / 2, roomSec: slot.slotLenSec, position: positions.get(cell.id) ?? 0,
      ...(overlapped ? { kind: "overlapped" as const } : {}),
    })
  }
  // Tabs that would land on each other sit side by side, in the lines' order —
  // and none hangs off the start of the timeline, where it could not be seen.
  out.sort((a, b) => a.position - b.position)
  let taken = 0
  for (const m of out) {
    m.tabLeftPx = Math.max(m.tabLeftPx, taken)
    taken = m.tabLeftPx + LINE_MARKER_TAB_PX
  }
  return out
}

/**
 * AQU-2503: the same side-by-side pass over markers from both lists — a row's
 * room markers and its hidden-line markers — so two at one seam never sit on
 * each other. In order along the row; a tie keeps the order given.
 */
export function placeMarkerTabs(markers: readonly EmptyLineMarkerSpec[]): EmptyLineMarkerSpec[] {
  const out = markers.map((m, i) => ({ m: { ...m }, i })).sort((a, b) => a.m.atPx - b.m.atPx || a.i - b.i).map((x) => x.m)
  let taken = 0
  for (const m of out) {
    m.tabLeftPx = Math.max(m.tabLeftPx, taken)
    taken = m.tabLeftPx + LINE_MARKER_TAB_PX
  }
  return out
}

/**
 * AQU-2503 (Sam, Nov 9; drawing 6, DECISIONS 8b): WHERE A HIDDEN LINE LIVES,
 * for a lead with "Show hidden cells" on — nobody else is ever handed a hidden
 * line (lib/timeline/media-lines). Hidden, the line is gone from the timeline,
 * so this is the only way to find it there; clicking it offers "Show cell".
 *   - Following the recordings (and in books): at the seam where it would come
 *     back — where the line after it would start were it not pulled back, or
 *     the end of the line before it when it is the last.
 *   - Following the source: at its own start.
 *   - A line laid out on its file's clock rather than as one of the lines (a
 *     cue file's subtitle following the recordings): where its card would sit.
 * `lines` is the timeline's lines with the hidden ones among them, in any
 * order: they are put in the order the layout lays lines out in.
 */
export function hiddenLineMarkers(args: {
  hidden: readonly CellData[]
  lines: readonly CellData[]
  layout: TimelineLayout | null | undefined
  pxPerSec: number
  viewStartSec: number
  viewEndSec: number
}): EmptyLineMarkerSpec[] {
  const { hidden, lines, layout, pxPerSec, viewStartSec, viewEndSec } = args
  if (!layout || hidden.length === 0) return []
  const padSec = LINE_MARKER_TAB_PX / pxPerSec
  const programme = layout.mode === "audioFirst" ? layout.programme : null
  const ordered = programme ? programmeLines(lines, { keepHidden: true }).lines : [...lines]
  const indexOf = new Map(ordered.map((c, i) => [c.id, i]))
  const seamSec = (cell: CellData): number | null => {
    const at = indexOf.get(cell.id)
    if (!programme || at == null) return layout.spanFor(cell, "subtitle")?.start ?? null
    for (let j = at + 1; j < ordered.length; j++) {
      const slot = programme.byCellId.get(ordered[j].id)
      if (slot) return naturalStartSec(slot)
    }
    for (let j = at - 1; j >= 0; j--) {
      const slot = programme.byCellId.get(ordered[j].id)
      if (slot) return slot.startSec + slot.slotLenSec
    }
    return 0
  }
  const out: EmptyLineMarkerSpec[] = []
  for (const cell of hidden) {
    if (!isHiddenCell(cell)) continue
    const sec = seamSec(cell)
    if (sec == null || sec + padSec < viewStartSec || sec - padSec > viewEndSec) continue
    const atPx = sec * pxPerSec
    out.push({ cell, atPx, tabLeftPx: atPx - LINE_MARKER_TAB_PX / 2, roomSec: 0, position: (indexOf.get(cell.id) ?? 0) + 1, kind: "hidden" })
  }
  return placeMarkerTabs(out)
}
