// AQU-2073: what the Export dialog calls a line when it lists the lines that
// would ship an unvalidated recording.
//
// A line with a human reference ("JHN 6:5", a script's "B4") is called by it —
// the name the editor's gutter and the selection bar already use; a subtitle
// cue's stored timing is not a name. Any other line is "L" and its place in
// the file, counted the way the by-line export numbers its files (time order,
// every line counted, 1-based; with "Convert every recording to WAV" ticked,
// the hidden lines not counted: `lineNumbersOf`), so the pill "L3" and the
// file "…_L0003_…" in the zip are the same line.

import { namedCellRef } from "@/lib/cell-named-ref"
import { isHiddenCell } from "@/lib/cells/hidden"

interface LabelledLine {
  id: string
  startTime?: number | null
  context?: string | null
  globalReferences?: readonly string[] | null
}

/** A subtitle cue keeps its timing where a reference would go
 *  ("00:00:02.000 --> 00:00:06.500"): that is when it plays, not its name. */
const CUE_TIMING = /-->|^\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?$/

/** AQU-2488: a line's own reference ("JHN 6:5"), or undefined when it has
 *  none — what an exported file is named by, so hiding another line never
 *  renames it. */
export function lineReference(cell: Pick<LabelledLine, "context" | "globalReferences">): string | undefined {
  return lineName({ id: "", ...cell })
}

function lineName(cell: LabelledLine): string | undefined {
  const isName = (value?: string | null) => Boolean(value) && !CUE_TIMING.test(value!.trim())
  return namedCellRef({
    context: isName(cell.context) ? cell.context : null,
    globalReferences: (cell.globalReferences ?? []).filter(isName),
  })
}

export interface LineNumbering {
  /** AQU-2488 (second review, Nov 9): count only the lines that are not
   *  hidden, as By line always numbered its files before AQU-2488 — what a
   *  vendor's scripts read (By line with "Convert every recording to WAV"
   *  ticked). A hidden line then has no number. Absent: every line counts. */
  shownOnly?: boolean
}

/**
 * Every line's number as the by-line export names its files ("…_L0047_…"):
 * its place among `cells` in time order, lines with no time after the timed
 * ones in their file order (a stable sort), 1-based. One rule for the files'
 * names, their list and the Export window's pills.
 */
export function lineNumbersOf(
  cells: readonly (Pick<LabelledLine, "id" | "startTime"> & { hidden?: boolean })[],
  opts: LineNumbering = {},
): Map<string, number> {
  const counted = opts.shownOnly ? cells.filter((c) => !isHiddenCell(c)) : cells
  const ordered = [...counted].sort((a, b) => (a.startTime ?? Infinity) - (b.startTime ?? Infinity))
  return new Map(ordered.map((cell, i) => [cell.id, i + 1]))
}

/** Every line's label, by id. */
export function audioLineLabels(cells: readonly (LabelledLine & { hidden?: boolean })[], opts: LineNumbering = {}): Map<string, string> {
  const numbers = lineNumbersOf(cells, opts)
  const byId = new Map(cells.map((c) => [c.id, c]))
  const labels = new Map<string, string>()
  // In number order; a line with no number (hidden, counting shown lines
  // only) is called by its reference when it has one.
  for (const [id, n] of numbers) labels.set(id, lineName(byId.get(id)!) ?? `L${n}`)
  for (const cell of cells) {
    if (numbers.has(cell.id)) continue
    const name = lineName(cell)
    if (name) labels.set(cell.id, name)
  }
  return labels
}
