/**
 * The extension bridge's back-translation calls (`backtranslation.run`,
 * `backtranslation.save`), as `useExtensionEditorServices` wires them. Kept
 * out of the hook so the rule a tool lives by is tested where it is applied.
 *
 * AQU-2736: a tool is never labelled a translator, and never replaces a
 * reading a translator wrote or corrected by hand. There is no one to ask, so
 * both calls skip such a line and resolve false; the reading stays as it is.
 */
import type { CellData } from "@/hooks/useCells"
import {
  toolBacktranslationRun,
  toolBacktranslationSave,
  type BacktranslationActionSource,
  type BacktranslationRecord,
} from "@/lib/completion/bt-record"

export interface ToolBacktranslationDeps {
  cellOf: (cellId: string) => CellData
  cache: ReadonlyMap<string, BacktranslationRecord> | undefined
  runBacktranslation: (cell: CellData, source: BacktranslationActionSource) => Promise<void> | void
  saveBacktranslation: (cell: CellData, text: string, polished: boolean) => void
}

/** `backtranslation.run`: false when skipped. */
export async function toolBacktranslate(deps: ToolBacktranslationDeps, cellId: string): Promise<boolean> {
  const cell = deps.cellOf(cellId)
  const run = toolBacktranslationRun({ cell, record: deps.cache?.get(cellId) })
  if (run === "skip") return false
  await deps.runBacktranslation(cell, run)
  return true
}

/** `backtranslation.save`: stored as machine text; false when skipped. */
export function toolSaveBacktranslation(deps: ToolBacktranslationDeps, cellId: string, text: string): boolean {
  const cell = deps.cellOf(cellId)
  const save = toolBacktranslationSave({ cell, record: deps.cache?.get(cellId) })
  if (save === "skip") return false
  deps.saveBacktranslation(cell, text, save.polished)
  return true
}
