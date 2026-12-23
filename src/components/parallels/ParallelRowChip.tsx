// AQU-2995: the line under a verse's source text that says it has a parallel
// passage, and what state the two translations are in. Clicking it opens the
// Parallels panel; an empty verse also gets a one-click "use that translation".

import { useEffect } from "react"
import { ArrowLeftRight, Check, CornerDownLeft, TriangleAlert } from "lucide-react"
import { useT } from "@/lib/i18n/I18nProvider"
import type { MessageKey } from "@/lib/i18n/messages/en"
import { cn } from "@/lib/utils"
import {
  listedParallel,
  parallelRefLabel,
  parallelState,
  primaryParallel,
  similarityPercent,
  type ParallelState,
} from "@/lib/parallels/parallel-state"
import {
  registerParallelInsert,
  requestParallelsPanel,
  setActiveParallelCell,
  useCellParallels,
  useIsActiveParallelCell,
} from "@/lib/parallels/parallels-store"

const CHIP: Record<ParallelState | "listed", { label: MessageKey; className: string; icon: typeof Check }> = {
  same: {
    label: "parallels.chip.same",
    className: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
    icon: Check,
  },
  reuse: {
    label: "parallels.chip.reuse",
    className: "bg-primary/20 text-primary-foreground dark:text-primary",
    icon: ArrowLeftRight,
  },
  differs: {
    label: "parallels.chip.differs",
    className: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
    icon: TriangleAlert,
  },
  listed: {
    label: "parallels.chip.listed",
    className: "bg-muted text-muted-foreground",
    icon: ArrowLeftRight,
  },
  pending: {
    label: "parallels.chip.pending",
    className: "bg-muted text-muted-foreground",
    icon: ArrowLeftRight,
  },
}

export interface ParallelRowChipProps {
  cellId: string
  /** The row's verse address or name, for the panel's heading. */
  label: string | null
  /** The source text the row shows. */
  source: string
  /** The row's current translation. */
  target: string
  /** Whether this row asks for parallels at all (it has enough source text). */
  enabled: boolean
  /** The row's editor is the one being typed in. */
  active: boolean
  fileNameFor: (fileId: string) => string | undefined
  /** Fills the row's editor. Absent when the row cannot take a write. */
  onInsert?: (text: string) => void
}

export function ParallelRowChip({
  cellId, label, source, target, enabled, active, fileNameFor, onInsert,
}: ParallelRowChipProps) {
  const t = useT()
  const matches = useCellParallels(cellId, enabled)

  // The panel is about the verse whose editor was last opened or whose chip
  // was last clicked. While that is this row, keep what the panel reads
  // current: the translation changes as the translator types.
  const isPanelCell = useIsActiveParallelCell(cellId)
  const writable = !!onInsert
  useEffect(() => {
    if (active || isPanelCell) setActiveParallelCell({ cellId, label, source, target, writable })
  }, [active, isPanelCell, cellId, label, source, target, writable])
  useEffect(() => {
    if (!onInsert) return
    return registerParallelInsert(cellId, onInsert)
  }, [cellId, onInsert])

  const copy = primaryParallel(matches)
  const match = copy ?? listedParallel(matches)
  if (!match) return null
  const state = copy ? parallelState(target, copy) : "listed"
  const { label: labelKey, className, icon: Icon } = CHIP[state]
  const ref = parallelRefLabel(match, fileNameFor, t("parallels.elsewhere"))
  const canUse = state === "reuse" && !!onInsert

  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5" data-testid="parallel-row">
      <button
        type="button"
        data-testid="parallel-chip"
        data-parallel-state={state}
        title={t("parallels.chip.open")}
        onClick={(event) => {
          // The source cell around this opens its own editor on a click.
          event.stopPropagation()
          setActiveParallelCell({ cellId, label, source, target, writable })
          requestParallelsPanel()
        }}
        className={cn(
          "inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs transition-opacity hover:opacity-80",
          className,
        )}
      >
        <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span className="truncate">
          {t(labelKey, { ref, percent: similarityPercent(match.similarity) })}
        </span>
      </button>
      {canUse && (
        <button
          type="button"
          data-testid="parallel-use"
          onClick={(event) => {
            event.stopPropagation()
            onInsert?.(match.targetText)
          }}
          className="inline-flex items-center gap-1 rounded border bg-background px-1.5 py-0.5 text-xs text-foreground hover:bg-accent"
        >
          <CornerDownLeft className="h-3 w-3" aria-hidden="true" />
          {t("parallels.useFrom", { ref })}
        </button>
      )}
    </div>
  )
}
