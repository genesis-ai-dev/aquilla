// AQU-2432 (Sam, Nov 9, rule 8): THE MARKER for a line with too little room.
//
// Following the recordings, a line nobody has recorded can have its room
// closed, down to nothing, by dragging the next take earlier against it. A
// line with no room has no width, so its usual dashed box cannot be drawn.
// This is what is drawn instead, so it is always possible to see that a line
// sits there: a thin dashed line the full height of the row, at the seam, with
// a small dashed tab at the row's top edge.
//
// THE LOOK IS THE APP'S DASHED PLACEHOLDER (`TRACK_DASH_CLASS`): the same
// dash, in the row's own hue, filling under the pointer. No new colour, and
// no pill, badge or chip.
//
// IT NEVER MOVES ITS NEIGHBOURS. It is laid over them, and only the TAB
// answers the pointer: the tab lives in the band above the takes (the row's
// own top padding), so it covers no take, no trim handle and no red overlap
// mark; the line through the row lets clicks and drags through to the takes.
//
// Which lines get one, and where, is lib/timeline/line-markers.
//
// AQU-2503 (Sam, Nov 9; drawing 6, DECISIONS 8b): the same marker stands
// where a HIDDEN line lives, for a lead with "Show hidden cells" on: its tab
// solid, with an eye-off icon, saying "Hidden" as the table's badge does, and
// a click offers one thing, "Show cell". It keeps the 12 px tab, in the Lines
// row only; the takes rows draw just its dashed line (`lineOnly`).

import { Eye, EyeOff } from "lucide-react"
import { AppTooltip } from "@/components/ui/tooltip"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import type { CellData } from "@/hooks/useCells"
import { useT } from "@/lib/i18n/I18nProvider"
import { LINE_MARKER_TAB_PX, type EmptyLineMarkerSpec } from "@/lib/timeline/line-markers"
// AQU-2432 (review, Nov 9): under it a room is none, here and in the layout.
import { MIN_ROOM_SEC } from "@/lib/timeline/line-room"
import { TRACK_DASH_CLASS } from "@/lib/timeline/track-colors"
import { parseScriptureReference } from "@/lib/scripture-reference"
import { cn } from "@/lib/utils"
import { useEditorActions } from "@/context/EditorActionsContext"
import { useFormat } from "@/lib/i18n/format"
import { useTimelineOriginPx } from "./timeline-origin"

/** What the marker calls its line: its own label, its reference, else its
 *  number. AQU-2432 (review, Nov 9): the number is the one the text table's
 *  # column shows for it (`tableNumber`); its place among the lines the
 *  timeline lays out (a book's chapter) only when the table has none. */
export function markerLineName(
  cell: Pick<CellData, "cellLabel" | "group" | "globalReferences">,
  position: number,
  t: ReturnType<typeof useT>,
  tableNumber?: string | null,
): string {
  const label = cell.cellLabel?.trim()
  if (label) return label
  const ref = parseScriptureReference(cell.group) ?? parseScriptureReference(cell.globalReferences?.[0])
  if (ref?.verse) return `${ref.bookName} ${ref.chapter}:${ref.verse}`
  return t("editor.row.lineAria", { number: tableNumber || position })
}

export function EmptyLineMarker({
  marker,
  selected,
  onSelect,
  onSeek,
  onShowHidden,
  lineOnly = false,
  zIndex = 10,
}: {
  marker: EmptyLineMarkerSpec
  selected: boolean
  /** AQU-2503: a hidden line's marker — "Show cell" (`requestShowCell`). */
  onShowHidden?(cellId: string): void
  /** AQU-2503: the dashed line alone, with no tab (a hidden line's, in a takes row). */
  lineOnly?: boolean
  /** Its place in its row's paint order: over its neighbours at rest. A text
   *  row's boxes come forward at 10 (the default: the marker is later in the
   *  row, so it wins the tie); the takes row hands in one above its takes. */
  zIndex?: number
  /** Select the line, exactly as clicking its box would. */
  onSelect(cellId: string): void
  /** Take the playhead to the line, as a click on its box does. */
  onSeek?(cellId: string): void
}) {
  const t = useT()
  const fmt = useFormat()
  const { lineNumberFor } = useEditorActions()
  const { cell, atPx, tabLeftPx, roomSec, position } = marker
  // Drawn from its time column's left edge, as every chip is: a column is
  // one slice wide and clips what lies outside it.
  const originPx = useTimelineOriginPx()
  const line = markerLineName(cell, position, t, lineNumberFor?.(cell.id))
  // AQU-2432 (review, Nov 9): the seconds in the reader's own number format,
  // isolated like every number in translated prose.
  const hidden = marker.kind === "hidden"
  // AQU-2503: a recorded line brought back without room; a hidden line.
  const says = hidden
    ? t("editor.timeline.hiddenLineMarkerAria", { line })
    : marker.kind === "overlapped"
    ? t("editor.timeline.lineMarkerOverlapped", { line })
    : roomSec < MIN_ROOM_SEC
    ? t("editor.timeline.lineMarkerNoRoom", { line })
    : t("editor.timeline.lineMarkerNarrowRoom", {
        line,
        seconds: fmt.isolate(fmt.number(roomSec, { minimumFractionDigits: 1, maximumFractionDigits: 1 })),
      })
  return (
    <div
      data-testid={`tl-line-marker-${cell.id}`}
      data-selected={selected ? "true" : undefined}
      // Over its neighbours either side (a hovered or dragged take still
      // comes in front of it), and never in their way: see the header.
      className="pointer-events-none absolute inset-y-0"
      style={{ left: `${tabLeftPx - originPx}px`, width: `${LINE_MARKER_TAB_PX}px`, zIndex }}
    >
      <span
        aria-hidden
        data-testid={`tl-line-marker-${cell.id}-line`}
        className={cn(
          "absolute inset-y-0 w-0 border-l border-dashed border-[color:var(--tl-track-hue)]",
          selected && "border-sky-500",
        )}
        // On the line's own place, wherever its tab had to sit.
        style={{ left: `${atPx - tabLeftPx}px` }}
      />
      {lineOnly ? null : hidden ? (
        <HiddenLineTab cellId={cell.id} says={says} selected={selected} onShowHidden={onShowHidden} />
      ) : (
      <AppTooltip content={says} side="top">
        <button
          type="button"
          data-testid={`tl-line-marker-${cell.id}-tab`}
          aria-label={says}
          // Space plays, as it does on a line's box; Enter selects.
          data-spacebar-transport=""
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onSelect(cell.id)
            onSeek?.(cell.id)
          }}
          onContextMenu={(e) => {
            // The row behind it is the TRACK's menu; this is not the track.
            e.preventDefault()
            e.stopPropagation()
          }}
          className={cn(
            "pointer-events-auto absolute inset-x-0 top-0 h-[var(--tl-chip-top,10px)] min-h-[6px] cursor-pointer rounded-b-[3px] border bg-background transition-colors",
            TRACK_DASH_CLASS,
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500",
            selected && "ring-2 ring-sky-500",
          )}
        />
      </AppTooltip>
      )}
    </div>
  )
}

/** AQU-2503: the hidden line's tab — solid, an eye-off icon, "Hidden" on
 *  hover as on the table's badge, and a one-item menu on a click. */
function HiddenLineTab({ cellId, says, selected, onShowHidden }: {
  cellId: string
  says: string
  selected: boolean
  onShowHidden?(cellId: string): void
}) {
  const t = useT()
  return (
    <DropdownMenu>
      <AppTooltip content={t("editor.row.hiddenBadgeTooltip")} side="top">
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              data-testid={`tl-line-marker-${cellId}-tab`}
              data-kind="hidden"
              aria-label={says}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
              }}
              className={cn(
                "pointer-events-auto absolute inset-x-0 top-0 grid h-[var(--tl-chip-top,10px)] min-h-[6px] cursor-pointer place-items-center rounded-b-[3px] border border-[color:var(--tl-track-hue)] bg-background text-muted-foreground transition-colors hover:text-foreground",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500",
                selected && "ring-2 ring-sky-500",
              )}
            >
              <EyeOff aria-hidden className="h-[8px] w-[8px]" />
            </button>
          }
        />
      </AppTooltip>
      <DropdownMenuContent align="start" className="w-auto">
        <DropdownMenuItem data-testid={`tl-line-marker-${cellId}-show`} onClick={() => onShowHidden?.(cellId)}>
          <Eye className="h-3.5 w-3.5" />
          {t("editor.row.showCell")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
