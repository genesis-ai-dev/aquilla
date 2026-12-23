import { useMemo, useState } from "react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { DECAY_DEFAULTS } from "@/lib/health/decay-engine"
import { useT } from "@/lib/i18n/I18nProvider"
import { useFormat } from "@/lib/i18n/format"

const HAS_LETTER = /\p{L}/u

interface DecayBreakdownProps {
  /** Scope health 0-100 (1 - mean(decay)). */
  health: number
  /** The card's title, e.g. "Project health". */
  scopeLabel: string
  /** Read current per-cell health only while the breakdown is open. */
  getHealthByCell: () => Array<{ cellId: string; health: number }>
  /** AQU-2278: what to call the lines shown, in the order given. Asked only
   *  for the few drags on screen, never for the whole file. */
  nameCells: (cellIds: readonly string[]) => string[]
  /** Decay warn threshold (0-1). Cells above it "need attention". */
  warnThreshold?: number
  /** Number of cells whose pinned source has advanced (AD-9). Optional row. */
  staleSourceCount?: number
  onJumpToCell?: (cellId: string) => void
  /** The trigger's name for screen readers ("Project health: 55%"). */
  label: string
  children: React.ReactNode
}

/**
 * AD-14 health breakdown popover. Replaces the retired four-sub-score
 * breakdown. Shows the "biggest drags" — cells sorted by descending decay
 * (ascending health) — plus a single "X% of cells need attention" summary.
 * Stale-source is a separate sibling row, never folded into the number.
 */
export function DecayBreakdown({
  health,
  scopeLabel,
  getHealthByCell,
  nameCells,
  warnThreshold = DECAY_DEFAULTS.decayWarnThreshold,
  staleSourceCount,
  onJumpToCell,
  label,
  children,
}: DecayBreakdownProps) {
  const t = useT()
  const format = useFormat()
  const [open, setOpen] = useState(false)
  // needsAttention ⟺ decay > warnThreshold ⟺ health < (1 - warnThreshold)*100.
  const attentionHealthCutoff = (1 - warnThreshold) * 100

  const { needsAttentionPct, drags } = useMemo(() => {
    if (!open) return { needsAttentionPct: 0, drags: [] }
    const healthByCell = getHealthByCell()
    const total = healthByCell.length
    const attention = healthByCell.filter((c) => c.health < attentionHealthCutoff)
    const shown = [...attention]
      .sort((a, b) => a.health - b.health)
      .slice(0, 8)
    const names = shown.length > 0 ? nameCells(shown.map((c) => c.cellId)) : []
    const drags = shown.map((c, i) => ({ ...c, label: names[i] ?? "" }))
    return {
      needsAttentionPct: total > 0 ? Math.round((attention.length / total) * 100) : 0,
      drags,
    }
  }, [open, getHealthByCell, nameCells, attentionHealthCutoff])

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {/* AQU-2260 (Oct 29, fourth pass): opens on a click, never on hover. */}
      <PopoverTrigger
        nativeButton={false}
        aria-label={label}
        render={
          <span className="inline-flex cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
            {children}
          </span>
        }
      />
      <PopoverContent side="top" align="start" className="w-72 rounded-lg border-0 bg-card p-3">
        <div className="mb-2 flex items-baseline justify-between">
          <span className="text-xs font-medium text-muted-foreground">
            {scopeLabel}
          </span>
          <span className="text-sm font-semibold tabular-nums">{format.percent(health / 100)}</span>
        </div>

        <p className="mb-2 text-xs text-muted-foreground">
          {t("editor.health.needsAttention", { percent: needsAttentionPct })}
        </p>

        {typeof staleSourceCount === "number" && staleSourceCount > 0 && (
          <p className="mb-2 text-xs text-amber-600">
            {t("editor.health.staleSource", { count: staleSourceCount })}
          </p>
        )}

        {drags.length > 0 ? (
          <>
            <p className="mb-1 text-xs text-muted-foreground">
              {t("editor.health.biggestDrags")}
            </p>
            <ul className="space-y-0.5">
              {drags.map((c) => (
                <li key={c.cellId}>
                  <button
                    type="button"
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-start text-xs hover:bg-card"
                    onClick={() => onJumpToCell?.(c.cellId)}
                    disabled={!onJumpToCell}
                  >
                    {/* A name takes its own direction (a Hebrew label in an
                        English UI); one with no letters, a cue's timing, reads
                        left to right as the editor's timing line does. */}
                    <span className="truncate" dir={HAS_LETTER.test(c.label) ? "auto" : "ltr"}>{c.label}</span>
                    <span className="flex-shrink-0 tabular-nums text-muted-foreground">{format.percent(c.health / 100)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">{t("editor.health.noneNeedAttention")}</p>
        )}
      </PopoverContent>
    </Popover>
  )
}
