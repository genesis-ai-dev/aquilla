// AQU-2995: the workspace's side of parallel passages — point the store at the
// open file, read the file's parallels, and hand back the toolbar button and
// the check dialog. Kept out of ProjectWorkspace so that file gains a call and
// two slots, not a feature.

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { ArrowLeftRight } from "lucide-react"
import { useT } from "@/lib/i18n/I18nProvider"
import { namedCellRef } from "@/lib/cell-named-ref"
import type { ParallelMatch } from "@/lib/sync/parallels-read"
import { buildParallelPairs, withLocalTranslations } from "@/lib/parallels/parallel-state"
import {
  configureParallels,
  refreshParallels,
  requestParallels,
  useAllParallels,
} from "@/lib/parallels/parallels-store"
import { ParallelsCheckDialog, type CheckCell } from "./ParallelsCheckDialog"

/** A file longer than this has only its first lines checked: every 500 lines
 *  is a request that reads the project's whole source corpus. */
export const PARALLEL_CHECK_LIMIT = 1500

export interface ParallelsFeatureCell {
  id: string
  fileId: string
  original: string
  translated: string
  context?: string | null
  globalReferences?: readonly string[] | null
  cellLabel?: string
}

export type ApplyParallelOutcome = "ok" | "blocked" | "failed"

export interface ParallelsFeatureArgs {
  /** The editor's text view is showing a file. */
  enabled: boolean
  projectId: string | null | undefined
  fileId: string | null | undefined
  fileName: string
  lane: string
  getJwt: (fileId: string) => Promise<string | null>
  /** The open file's rows, in order. */
  cells: readonly ParallelsFeatureCell[]
  fileNameFor: (fileId: string) => string | undefined
  canWrite: boolean
  /** Commit `text` as the translation of a row of the open file. */
  applyTarget: (cellId: string, text: string) => Promise<ApplyParallelOutcome>
  onOpenVerse: (match: ParallelMatch) => void
  notify: (kind: "success" | "error", message: string) => void
}

export interface ParallelsFeature {
  /** The toolbar button; null while the file has no parallel passages. */
  control: ReactNode
  dialog: ReactNode
  /** Opens the check view; absent while the file has no parallel passages. */
  openCheck: (() => void) | undefined
  /** Pairs in the open file, and how many of them are translated differently. */
  pairCount: number
  differCount: number
}

export function useParallelsFeature({
  enabled, projectId, fileId, fileName, lane, getJwt, cells, fileNameFor, canWrite,
  applyTarget, onOpenVerse, notify,
}: ParallelsFeatureArgs): ParallelsFeature {
  const t = useT()
  const [open, setOpen] = useState(false)
  const active = enabled && !!projectId && !!fileId

  useEffect(() => {
    if (!active || !projectId || !fileId) {
      configureParallels(null)
      return
    }
    configureParallels({ projectId, fileId, lane, getJwt: () => getJwt(fileId) })
  }, [active, projectId, fileId, lane, getJwt])
  useEffect(() => () => configureParallels(null), [])

  const checked = useMemo(
    () => (active ? cells.filter((cell) => cell.fileId === fileId).slice(0, PARALLEL_CHECK_LIMIT) : []),
    [active, cells, fileId],
  )
  const ids = useMemo(() => checked.map((cell) => cell.id), [checked])
  const idsKey = ids.join("\n")
  useEffect(() => {
    // After `configureParallels` above (effects run in order), so the ids go
    // to this file's store, not the last one's.
    if (active && ids.length > 0) requestParallels(ids)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- idsKey is ids by value
  }, [active, idsKey, projectId, fileId, lane])

  const all = useAllParallels()
  const byId = useMemo(() => new Map(checked.map((cell) => [cell.id, cell])), [checked])
  const pairs = useMemo(
    () => buildParallelPairs(checked, (cellId) => {
      const matches = all.get(cellId)
      return matches && fileId
        ? withLocalTranslations(matches, fileId, (id) => byId.get(id)?.translated)
        : matches
    }),
    [checked, all, fileId, byId],
  )
  const done = useMemo(() => ids.reduce((n, id) => n + (all.has(id) ? 1 : 0), 0), [ids, all])
  const differ = pairs.reduce((n, pair) => n + (pair.group === "different" ? 1 : 0), 0)

  const cellFor = useCallback((cellId: string): CheckCell | undefined => {
    const cell = byId.get(cellId)
    if (!cell) return undefined
    return {
      id: cell.id,
      label: namedCellRef(cell) ?? cell.cellLabel ?? null,
      source: cell.original,
      translated: cell.translated,
    }
  }, [byId])

  const onApply = useCallback(async (cellId: string, text: string) => {
    const outcome = await applyTarget(cellId, text).catch((): ApplyParallelOutcome => "failed")
    if (outcome === "ok") {
      // Both ends of every pair this row is in may read differently now.
      refreshParallels()
      notify("success", t("parallels.check.applied", {
        ref: cellFor(cellId)?.label ?? t("parallels.check.thisLine"),
      }))
    } else {
      notify("error", t(outcome === "blocked" ? "parallels.check.blocked" : "parallels.check.failed"))
    }
  }, [applyTarget, notify, t, cellFor])

  const openCheck = useCallback(() => setOpen(true), [])
  const label = differ > 0
    ? `${t("parallels.title")}: ${t("parallels.check.differ", { count: differ })}`
    : t("parallels.title")
  const control = active && pairs.length > 0 ? (
    <button
      type="button"
      data-testid="parallels-check-button"
      aria-label={label}
      title={label}
      onClick={openCheck}
      className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      <ArrowLeftRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {/* The row this sits in is shared with the chapter picker and the view
          switch; the word only shows where there is room for it. */}
      <span className="hidden 2xl:inline">{t("parallels.title")}</span>
      {differ > 0 && (
        <span
          data-testid="parallels-differ-count"
          className="rounded-md bg-amber-100 px-1.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-900/50 dark:text-amber-300"
        >
          {differ}
        </span>
      )}
    </button>
  ) : null

  const dialog = active && fileId && open ? (
    <ParallelsCheckDialog
      open
      onOpenChange={setOpen}
      fileName={fileName}
      fileId={fileId}
      pairs={pairs}
      cellFor={cellFor}
      fileNameFor={fileNameFor}
      progress={{ done, total: ids.length }}
      checkedLimit={cells.length > PARALLEL_CHECK_LIMIT ? PARALLEL_CHECK_LIMIT : null}
      canWrite={canWrite}
      onApply={onApply}
      onOpenVerse={onOpenVerse}
    />
  ) : null

  return {
    control,
    dialog,
    openCheck: active && pairs.length > 0 ? openCheck : undefined,
    pairCount: pairs.length,
    differCount: differ,
  }
}
