import { useEffect, useRef } from "react"
import { readAtVersion } from "@/hooks/useActiveCellStore"
import type { CellStore } from "@/hooks/useActiveCellStore"
import { idmlTargetIsPreview } from "@/lib/idml/preview-segment"
import { repairInvalidIdmlTargetHtml } from "@/lib/idml/repair-invalid-target"
import {
  emitPinnedIdmlTargetMarkup,
  type PinnedIdmlTargetMarkupInput,
} from "@/lib/sync/events-emit"

/**
 * Writes back IDML targets whose words survived a mismatched repetition fill,
 * so an export and the next reader get the repaired markup too.
 *
 * Opening a file is not an edit, so this saves markup only: the words, their
 * author, the AI-draft mark, the history and every validation stay exactly as
 * they were. A commit would put the reader's name on somebody else's
 * translation, and re-validating it would put the reader's name on their
 * review.
 *
 * That write is a project lead's, so pass `enabled` for a lead or above. For
 * everyone else the editor still opens the repaired target
 * (`prepareIdmlEditorContent`), and their own edit is what saves it.
 *
 * A translation still sitting as a plain sentence is not broken. It opens and
 * edits as a preview and is placed on request or at export, so it is left be.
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
    const repairs: PinnedIdmlTargetMarkupInput[] = []
    const keys: string[] = []
    for (const cell of cells) {
      if (!cell.translatedHtml || !cell.originalHtml || !cell.targetEventId) continue
      const key = `${cell.id}\u0000${cell.targetEventId}\u0000${cell.translatedHtml}`
      if (attempted.current.has(key)) continue
      attempted.current.add(key)
      // An edit of this reader's own is on its way and carries its own markup.
      if (getPendingTargetEventId?.(cell.id)) continue
      const repaired = repairInvalidIdmlTargetHtml(cell)
      if (!repaired || idmlTargetIsPreview(cell.translatedHtml, cell.metadata ?? null)) continue
      keys.push(key)
      repairs.push({
        projectId,
        fileId,
        cellId: cell.id,
        targetHtml: repaired.valueHtml,
        editEventId: cell.targetEventId,
        targetLang,
        ...(laneId ? { laneId } : {}),
        author,
      })
    }
    if (repairs.length === 0) return
    void emitPinnedIdmlTargetMarkup(repairs).catch((error: unknown) => {
      for (const key of keys) attempted.current.delete(key)
      console.warn("[idml] could not save repaired markup for", repairs.length, "cells", error)
    })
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
  ])
}
