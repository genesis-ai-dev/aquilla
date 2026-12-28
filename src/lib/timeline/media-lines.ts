// AQU-2503 (Sam, Nov 9): "given hiding is intended as a more reversible
// removal, lets treat it that way in the timeline. we essentially remove that
// chip/cell entirely."
//
// So the media side never sees a hidden line: not the timeline, not the bottom
// bar, not the play queue or the film's dub driver, not the Station's Insert
// list, not the Voices panel's clone list, and not a caption track read from
// another file. That holds for EVERYONE — a lead with "Show hidden cells" on
// included: the Text table's revealed rows are where a hidden line is found,
// and the lead's own marker on the timeline (lib/timeline/line-markers) is the
// one exception, drawn from its own list. A contributor never learns that
// hiding exists.
//
// The workspace filters ONCE, where its lines are read, and every media list
// hangs off the result. These are that filter's pieces, pure so the rule is
// tested without the workspace.
//
// What still sees hidden lines (unfiltered, on purpose): the cell store and the
// Text table (order, counts, the "N hidden" button, revealed rows); the
// recorder, whose own filter keeps only the line it was opened on; the export
// dialog's audio; the script-alignment dialog; and the file-kind questions
// (has the file media lines, a source recording), which must not change when a
// line is hidden.

import type { CellData } from "@/hooks/useCells"
import { isHiddenCell, isVisibleCell } from "@/lib/cells/hidden"

/**
 * Every line but the hidden ones — THE SAME ARRAY when nothing is hidden: the
 * workspace's later memos compare arrays by identity (`timelineCells ===
 * audioMergedCells`), and a fresh copy on every read would rebuild them all.
 */
export function withoutHiddenLines<T extends { hidden?: boolean }>(cells: T[]): T[]
export function withoutHiddenLines<T extends { hidden?: boolean }>(cells: readonly T[]): readonly T[]
export function withoutHiddenLines<T extends { hidden?: boolean }>(cells: readonly T[]): readonly T[] {
  return cells.some((c) => !isVisibleCell(c)) ? cells.filter(isVisibleCell) : cells
}

/**
 * The caption tracks read from other files (`useTimelineTextCells`), without
 * those files' hidden cells. The same object when none is hidden.
 */
export function textTracksWithoutHidden(
  cellsByFile: Record<string, CellData[]>,
): Record<string, CellData[]> {
  let out: Record<string, CellData[]> | null = null
  for (const [fileId, cells] of Object.entries(cellsByFile)) {
    const kept = withoutHiddenLines(cells)
    if (kept === cells) continue
    out ??= { ...cellsByFile }
    out[fileId] = kept
  }
  return out ?? cellsByFile
}

/**
 * The bottom strip's lines: the timeline's own lines (`timelineCells`), by id,
 * from the plain (unmerged) lines the strip reads its audio for itself. When
 * the timeline shows the whole file it is all of them — the plain lines
 * WITHOUT the hidden ones (`plainLines`); before AQU-2503 this shortcut handed
 * the strip every line, hidden ones included, and Play with them.
 */
export function timelineBarLines(args: {
  timelineCells: readonly CellData[]
  /** The merged lines the timeline's own list was built from. */
  mergedLines: readonly CellData[]
  /** The plain lines, already without the hidden ones. */
  plainLines: CellData[]
}): CellData[] {
  const { timelineCells, mergedLines, plainLines } = args
  if (timelineCells === mergedLines) return plainLines
  const ids = new Set(timelineCells.map((c) => c.id))
  return plainLines.filter((c) => ids.has(c.id))
}

const NO_LINES: readonly never[] = []

/**
 * AQU-2503 (Sam, Nov 9; drawing 6): the one exception — the hidden lines the
 * timeline draws as markers where they live, so a lead can bring one back
 * from there. Only for someone who may hide lines AND has "Show hidden cells"
 * on; for everyone else, none: a contributor never learns hiding exists.
 */
export function leadHiddenLines<T extends { hidden?: boolean }>(args: {
  /** The "Show hidden cells" preference. */
  showHidden: boolean
  /** May hide and show lines in this project (Project Lead and up). */
  mayHide: boolean
  lines: readonly T[]
}): readonly T[] {
  if (!args.showHidden || !args.mayHide) return NO_LINES
  const hidden = args.lines.filter(isHiddenCell)
  return hidden.length > 0 ? hidden : NO_LINES
}

/** What the workspace tells playback (`setQueueLinesGone`) about which lines
 *  are gone from their file, and which files that answer is about. */
export interface LinesGoneAnswer {
  isGone: (line: { id: string; fileId?: string | null }) => boolean
  /** The open file, and its heard lines' file when it has one. */
  files: string[]
}

/**
 * AQU-2503: what playback is told whenever the lines change — which lines are
 * gone from their file, hidden or removed. (`setQueueLinesGone`, which finds
 * the run's place again from the answer.) Read from the store every view
 * keeps, so a hide, a show or a removal made in the Text view reaches a Play
 * all run as one made on the timeline does.
 *
 * A line is gone only when its file is the one the store positively holds and
 * that file no longer has it, or has it hidden:
 *   - the open file: a hidden line, or one the store no longer holds — how a
 *     removal here and a collaborator's removal both arrive (a live frame or a
 *     refetch delta drops the cell's rows);
 *   - the cue file's heard lines that are hidden there.
 * The store positively holds the open file when it is pointed at it and its
 * rows are that file's. While it is switching files, or holds another one,
 * nothing can be told (null), and the caller tells nothing while the file is
 * read, read again, or its read has failed (fourth review, finding 2; fifth
 * review, finding 1). Browser pass (Nov 10), 11b and 11d: the answer is taken
 * here, once — it never reads the store again — so whatever the store passes
 * through afterwards (another file opened, a re-read page by page) changes
 * nothing about the lines it was asked about.
 */
export function linesGoneIn(
  store: {
    getFileId(): string | null
    getLoadedRowsFileId(): string | null
    getCellIds(): readonly string[]
    isCellHidden(cellId: string): boolean
    getRemovedCellIds(): readonly string[]
  },
  opts: { openFileId: string | null; heardHidden: ReadonlySet<string>; heardFileId: string | null },
): LinesGoneAnswer | null {
  const fileId = opts.openFileId
  if (!fileId || store.getFileId() !== fileId || store.getLoadedRowsFileId() !== fileId) return null
  const held = new Set(store.getCellIds())
  const hidden = new Set([...held].filter((id) => store.isCellHidden(id)))
  const removed = new Set(store.getRemovedCellIds())
  const heardHidden = new Set(opts.heardHidden)
  return {
    files: opts.heardFileId ? [fileId, opts.heardFileId] : [fileId],
    isGone: ({ id, fileId: lineFileId }) => {
      if (lineFileId === fileId) return hidden.has(id) || !held.has(id)
      if (lineFileId == null) return hidden.has(id) || removed.has(id) || heardHidden.has(id)
      return heardHidden.has(id)
    },
  }
}

/**
 * Review (Nov 27), finding 7: where Play starts from a selected line. The
 * line itself while the timeline shows it; hidden or removed since it was
 * selected (by the person, or a collaborator), the next line after it in the
 * file that is still shown — as a run moves on from a line hidden while it
 * plays. Null: Play starts as with nothing selected.
 */
export function startLineFor(
  selectedId: string | null,
  fileLines: readonly { id: string }[],
  shownLines: readonly { id: string }[],
): string | null {
  if (!selectedId) return null
  const shown = new Set(shownLines.map((l) => l.id))
  if (shown.has(selectedId)) return selectedId
  const at = fileLines.findIndex((l) => l.id === selectedId)
  if (at < 0) return null
  for (let i = at + 1; i < fileLines.length; i++) if (shown.has(fileLines[i].id)) return fileLines[i].id
  return null
}
