import type { CellStore } from "@/hooks/useActiveCellStore"
import { hasTiming } from "@/lib/timeline/derive"
import { timestampNeighbours } from "@/lib/timeline/timestamp-neighbours"

/**
 * What a list item reads from rows other than its own, as one string: its
 * footnote numbering offsets and the file's marker style (both follow the
 * footnotes of every earlier cell), the previous row's file, and on a
 * time-ordered file the nearest timed neighbours.
 *
 * AQU-2655: these answers change without the row's own cell changing, which
 * is why the whole-file store version used to ride in the list's `extraData`
 * and re-run every mounted item on every store change. The row now follows
 * the answers themselves, so it re-renders when one of them is different and
 * not otherwise. Anything the item body of `renderListItem`
 * (`EditorTable.tsx`) reads from the store for a cell other than its own must
 * be added here.
 */
export function crossRowKey(
  cellStore: Pick<CellStore, "getFootnoteOffsets" | "getFileTargetFootnoteStyle" | "getCellView">,
  cellId: string,
  index: number,
  displayCellIds: readonly string[],
  timeOrdered: boolean,
): string {
  const offsets = cellStore.getFootnoteOffsets(cellId)
  const previousFileId = index > 0 ? cellStore.getCellView(displayCellIds[index - 1])?.fileId : undefined
  // The item body asks for neighbours only on a timed row of a time-ordered
  // file. Row overlays (audio, back-translation) leave a cell's timing alone,
  // so the store's own view answers the same question.
  const own = timeOrdered ? cellStore.getCellView(cellId) : null
  const neighbours = timestampNeighbours(index, displayCellIds, cellStore, own != null && hasTiming(own))
  return [
    offsets.source,
    offsets.target,
    offsets.targetLetter,
    cellStore.getFileTargetFootnoteStyle() ?? "",
    previousFileId ?? "",
    neighbours.prevStartSec ?? "",
    neighbours.nextStartSec ?? "",
  ].join("|")
}
