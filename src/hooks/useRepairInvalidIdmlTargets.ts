import { useEffect, useRef } from "react"
import { readAtVersion } from "@/hooks/useActiveCellStore"
import type { CellStore } from "@/hooks/useActiveCellStore"
import { repairInvalidIdmlTargetHtml } from "@/lib/idml/repair-invalid-target"
import {
  emitTargetCellCommit,
  emitTargetCellCommitAndValidate,
} from "@/lib/sync/events-emit"
import { resolveTargetCommitParent } from "@/lib/sync/target-commit-parent"

/**
 * Restores IDML targets whose slot texts survived a mismatched repetition
 * fill, then writes the repaired HTML back. Opening the cell is enough for
 * the editor (it hydrates the repair), but the yellow extra-whitespace flag
 * and the stored token mismatch stay until the write lands.
 */
export function useRepairInvalidIdmlTargets({
  enabled,
  projectId,
  fileId,
  author,
  targetLang,
  laneId,
  store,
  version,
  getPendingTargetEventId,
  onOptimisticEdit,
}: {
  enabled: boolean
  projectId: string
  fileId: string
  author: string
  targetLang: string
  laneId: string | null
  store: CellStore
  version: number
  getPendingTargetEventId?: (cellId: string) => string | null
  onOptimisticEdit?: (cellId: string, patch: { value: string; valueHtml?: string }) => void
}): void {
  const attempted = useRef(new Set<string>())
  const scope = `${projectId}:${fileId}:${targetLang}`
  const scopeRef = useRef(scope)
  if (scopeRef.current !== scope) {
    scopeRef.current = scope
    attempted.current = new Set()
  }

  useEffect(() => {
    if (!enabled || !projectId || !fileId || !author) return
    const cells = readAtVersion(version, () => store.getAllCellViews())
    for (const cell of cells) {
      if (!cell.translatedHtml || !cell.originalHtml) continue
      const key = `${cell.id}\u0000${cell.translatedHtml}`
      if (attempted.current.has(key)) continue
      attempted.current.add(key)
      const repaired = repairInvalidIdmlTargetHtml(cell)
      if (!repaired) continue
      const parentId = resolveTargetCommitParent({
        pending: [getPendingTargetEventId?.(cell.id)],
        targetEventId: cell.targetEventId,
        sourceEventId: cell.sourceEventId,
      })
      const commit = {
        projectId,
        fileId,
        cellId: cell.id,
        parentId,
        sourceEventId: cell.sourceEventId ?? null,
        sourceContentHash: cell.sourceContentHash ?? null,
        targetLang,
        ...(laneId ? { laneId } : {}),
        value: repaired.value,
        valueHtml: repaired.valueHtml,
        author,
      }
      onOptimisticEdit?.(cell.id, { value: repaired.value, valueHtml: repaired.valueHtml })
      const write = cell.status === "validated"
        ? emitTargetCellCommitAndValidate(commit, {
          projectId,
          fileId,
          cellId: cell.id,
          targetLang,
          ...(laneId ? { laneId } : {}),
          author,
        })
        : emitTargetCellCommit(commit)
      void Promise.resolve(write).catch((error: unknown) => {
        attempted.current.delete(key)
        console.warn("[idml] could not persist repaired target for", cell.id, error)
      })
    }
  }, [
    enabled,
    projectId,
    fileId,
    author,
    targetLang,
    laneId,
    store,
    version,
    getPendingTargetEventId,
    onOptimisticEdit,
  ])
}
