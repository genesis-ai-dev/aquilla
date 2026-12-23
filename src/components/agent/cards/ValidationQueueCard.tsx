/**
 * ValidationQueueCard — staged cell.validate proposals as a per-item queue
 * (agent-complete design §3 tier 2, §6).
 *
 * Validation is testimony: "I, with this role, assert this translation is
 * right." The agent can PREPARE it — resolve heads, pin editEventIds, stage
 * the events — but each act of validation must be the human's own click.
 * Deliberately: one Confirm per row, no "validate all", and this tier is
 * exempt from any future auto-apply toggle.
 *
 * AQU-1639: the panel's emerald values are paired light/dark. The dark-only
 * emerald-900/950 it shipped with painted a near-black card in LIGHT mode, so
 * the muted counter and the testimony notice read dark-on-dark.
 */

import { useState } from "react"
import { BadgeCheck, Ban, Check, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { AppTooltip } from "@/components/ui/tooltip"
import { Spinner } from "@/components/ui/spinner"
import { useT } from "@/lib/i18n/I18nProvider"
import { applyStagedEvent, type ApplyContext } from "@/lib/agent/apply"
import { shortCellId } from "@/lib/cells/short-cell-id"
import type { AgentProposal, StagedEvent } from "@/lib/agent/protocol"
import { errorText } from "@/lib/errors/user-error"

export interface ValidationQueueCardProps {
  proposal: AgentProposal
  applyContext: ApplyContext
  /** Post-apply hook (flush outbox + revalidate), same as ProposalCard's. */
  onApplied?: (eventIds: string[], cellIds: string[]) => void | Promise<void>
  /** Below this role the buttons render disabled (server still enforces). */
  canValidate: boolean
  /**
   * AQU-1630: a per-row refusal the role floor can't see — today the project's
   * "Allow self-validation" being off on a line this reader last edited.
   * Returns the reason to show in place of the button, or null when the row is
   * offerable. The server stays authoritative either way; this only stops a
   * guaranteed-403 from being presented as an action.
   */
  blockedReasonFor?: (ev: StagedEvent) => string | null
}

type RowState = "idle" | "applying" | "done" | "error"

export function ValidationQueueCard({ proposal, applyContext, onApplied, canValidate, blockedReasonFor }: ValidationQueueCardProps) {
  const t = useT()
  const [rowState, setRowState] = useState<ReadonlyMap<number, RowState>>(new Map())
  const [rowError, setRowError] = useState<string | null>(null)

  const validations = proposal.events.filter((ev) => ev.kind === "cell.validate")
  const doneCount = [...rowState.values()].filter((s) => s === "done").length

  const confirm = async (ev: StagedEvent, idx: number) => {
    if (rowState.get(idx) === "applying" || rowState.get(idx) === "done") return
    setRowState((prev) => new Map(prev).set(idx, "applying"))
    setRowError(null)
    try {
      const eventId = await applyStagedEvent(ev, applyContext)
      setRowState((prev) => new Map(prev).set(idx, "done"))
      if (ev.cellId) await onApplied?.([eventId], [ev.cellId])
    } catch (err) {
      setRowState((prev) => new Map(prev).set(idx, "error"))
      setRowError(errorText(err))
    }
  }

  return (
    <div className="my-1.5 flex flex-col rounded-lg border border-emerald-200 bg-emerald-50 dark:border-emerald-900/50 dark:bg-emerald-950/20">
      <div className="flex items-center gap-1.5 border-b border-emerald-200 px-3 py-1.5 text-xs dark:border-emerald-900/40">
        <BadgeCheck className="h-3.5 w-3.5 text-emerald-500" />
        <span className="font-medium">
          {t("agent.validation.preparedCount", { count: validations.length })}
        </span>
        <span className="ms-auto text-[10px] text-muted-foreground">
          {t("agent.validation.confirmedCount", { done: doneCount, total: validations.length })}
        </span>
      </div>

      {/* The tier-2 contract, stated where the decision happens. */}
      <p className="border-b border-emerald-200/80 px-3 py-1 text-[10px] text-muted-foreground dark:border-emerald-900/30">
        {t("agent.validation.testimonyNotice")}
      </p>

      <div className="divide-y divide-emerald-200/80 dark:divide-emerald-900/20">
        {validations.map((ev, idx) => {
          const state = rowState.get(idx) ?? "idle"
          // Resolved per row, not per card: self-validation turns on the
          // line's last editor, so one proposal can mix offerable rows with
          // rows this reader must leave to someone else.
          const blockedReason = state === "idle" ? blockedReasonFor?.(ev) ?? null : null
          return (
            <div key={`${ev.cellId}-${idx}`} className="flex items-start gap-2 px-3 py-1.5 text-xs">
              <span className="w-16 shrink-0 pt-0.5 font-mono text-[10px] text-muted-foreground">
                {ev.display.canonicalRef ?? (ev.cellId ? shortCellId(ev.cellId) : "·")}
              </span>
              <span dir="auto" className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                {ev.display.before || "∅"}
              </span>
              {state === "done" ? (
                <span className="flex shrink-0 items-center gap-1 pt-0.5 text-[10px] text-emerald-700 dark:text-emerald-500">
                  <Check className="h-3 w-3" /> {t("editor.state.validated")}
                </span>
              ) : blockedReason ? (
                <span className="flex max-w-[14rem] shrink-0 items-start gap-1 pt-0.5 text-[10px] text-muted-foreground">
                  <Ban className="mt-px h-3 w-3 shrink-0" />
                  <span>{blockedReason}</span>
                </span>
              ) : (
                <AppTooltip
                  content={canValidate ? undefined : t("agent.validation.roleCannotValidate")}
                  disabled={canValidate}
                >
                  <Button
                    type="button"
                    variant="outline"
                    className="h-5 shrink-0 px-1.5 text-[10px]"
                    disabled={!canValidate || state === "applying"}
                    onClick={() => void confirm(ev, idx)}
                    aria-label={t("agent.validation.confirmAriaLabel", {
                      ref: ev.display.canonicalRef ?? (ev.cellId ? shortCellId(ev.cellId) : "cell"),
                    })}
                  >
                  {state === "applying" && <Spinner className="size-3" />}
                  {t("editor.selection.validate")}
                </Button>
                </AppTooltip>
              )}
              {state === "error" && <X className="h-3 w-3 shrink-0 text-destructive" aria-label={t("onboarding.checklist.aiModels.statusFailed")} />}
            </div>
          )
        })}
      </div>

      {rowError && <p className="px-3 py-1 text-[10px] text-destructive">{rowError}</p>}
    </div>
  )
}
