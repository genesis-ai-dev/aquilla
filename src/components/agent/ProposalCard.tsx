/**
 * ProposalCard.tsx — staged agent proposal with Apply / Discard.
 *
 * One card per `proposal` SSE frame. Each staged event renders as a row:
 * canonicalRef, before → after (truncated with expand), and deterministic
 * lint badges from `checkRulesForCell` re-run client-side on the AFTER text
 * with the project's active rules (same rule list the editor's health pass
 * uses — pass `rules` from useRules).
 *
 * Apply pushes the staged events through the existing outbox write path
 * (src/lib/agent/apply.ts → enqueueEvent) authored by the CURRENT USER, then
 * reports back via `onApplied` so the workspace can flush + revalidate.
 * Role gate mirrors the server floors (src/lib/agent/role-floors.ts): Apply
 * is disabled with the reason inline when the user's role is provably below
 * the floor of any staged kind. Unknown kinds render as raw JSON with Apply
 * disabled ("not supported yet").
 */

import { useMemo, useState } from "react"
import { Check, ChevronDown, ChevronUp, FileText, MessageSquare, Pencil, Plus, ShieldCheck } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { AppTooltip } from "@/components/ui/tooltip"
import { NoteOnClick } from "@/components/ui/info-note"
import { Spinner } from "@/components/ui/spinner"
import type { MessageKey } from "@/lib/i18n/messages/en"
import type { TranslationRule, RuleInfraction } from "@/lib/parsers/types"
import type { CellData } from "@/hooks/useCells"
import { checkRulesForCell } from "@/lib/rules/rule-engine"
import type { AgentProposal, StagedEvent } from "@/lib/agent/protocol"
import { proposalHeadline } from "@/lib/agent/approval-headline"
import { applyStagedEvents, type ApplyContext } from "@/lib/agent/apply"
import { ValidationQueueCard } from "./cards/ValidationQueueCard"
import { AlternativesCard } from "./cards/AlternativesCard"
import { isAlternativesProposal, isValidationProposal } from "./cards/registry"
import { canApply, canApplyStagedEvent, isSupportedApplyKind } from "@/lib/agent/role-floors"
import { useT } from "@/lib/i18n/I18nProvider"
import { translateRuleName } from "@/lib/lqa/builtin-resolver"
import { formatInfractionMessage } from "@/lib/rules/format-infraction"
import { InlineAiError } from "@/components/InlineAiError"
import { sliceGraphemes } from "@/lib/text/graphemes"
import { errorText } from "@/lib/errors/user-error"

// ── Lint ───────────────────────────────────────────────────────────────────

/**
 * Build the CellData `checkRulesForCell` needs, with the staged AFTER text
 * in place of the current translation. Prefers the live cell (so
 * source-dependent rules see the real source text); falls back to a minimal
 * synthetic cell when the projection hasn't loaded that cell.
 *
 * Exported for the workbench's working set, which lints the row's CURRENT
 * text (the user may have edited the draft) — pass it as `afterOverride`.
 */
export function lintCellFor(
  ev: StagedEvent,
  resolveCell: ((cellId: string) => CellData | undefined) | undefined,
  afterOverride?: string,
): CellData {
  const after = afterOverride ?? ev.display.after ?? ""
  const live = ev.cellId ? resolveCell?.(ev.cellId) : undefined
  const base: CellData =
    live ??
    ({
      id: ev.cellId ?? "agent-staged",
      fileId: ev.fileId ?? "",
      original: ev.display.before ?? "",
      translated: "",
      context: "",
      group: ev.display.canonicalRef ?? "",
      type: "text",
      status: "empty",
      validationStatus: "empty",
      activeValidators: [],
      validationHistory: [],
      history: [],
      threads: [],
    } satisfies CellData)
  return {
    ...base,
    translated: after,
    translatedHtml: undefined,
    status: after.trim() ? "unvalidated" : "empty",
  }
}

// ── Per-event row ──────────────────────────────────────────────────────────

const TRUNCATE_AT = 160

function TruncatableText({ text, className }: { text: string; className?: string }) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  const needsTruncation = text.length > TRUNCATE_AT
  const shown = expanded || !needsTruncation ? text : `${sliceGraphemes(text, TRUNCATE_AT)}…`
  return (
    <span className={className}>
      {shown}
      {needsTruncation && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="ms-1 inline-flex items-center align-baseline text-[10px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
        >
          {expanded ? (
            <>{t("common.showLess")} <ChevronUp className="ms-0.5 h-2.5 w-2.5" /></>
          ) : (
            <>{t("common.showMore")} <ChevronDown className="ms-0.5 h-2.5 w-2.5" /></>
          )}
        </button>
      )}
    </span>
  )
}

const KIND_META: Record<string, { labelKey: MessageKey; Icon: typeof Pencil }> = {
  "target.cell.commit": { labelKey: "agent.proposal.kind.edit", Icon: Pencil },
  // AQU-890: creates read as "new row" — the label names the lane so a source
  // insertion is never mistaken for a translation.
  "source.cell.create": { labelKey: "agent.proposal.kind.newSourceRow", Icon: Plus },
  "target.cell.create": { labelKey: "agent.proposal.kind.newTargetRow", Icon: Plus },
  "comment.create": { labelKey: "agent.proposal.kind.comment", Icon: MessageSquare },
  "cell.validate": { labelKey: "agent.proposal.kind.validate", Icon: ShieldCheck },
}

/** True for the genesis kinds that mint a row rather than editing one. */
function isCellCreateKind(kind: string): boolean {
  return kind === "source.cell.create" || kind === "target.cell.create"
}

function StagedEventRow({
  ev,
  infractions,
  ruleById,
}: {
  ev: StagedEvent
  infractions: RuleInfraction[]
  /** Rule lookup for the lint badges below — needed so a `builtin:` id
   *  translates its check name instead of showing the raw id. */
  ruleById: Map<string, TranslationRule>
}) {
  const t = useT()
  const meta = KIND_META[ev.kind]

  if (!meta) {
    // Unknown kind — show it honestly rather than guessing a rendering.
    return (
      <div className="space-y-1 rounded-md border border-dashed px-2 py-1.5">
        <div className="flex items-center gap-1.5 text-[11px]">
          <Badge variant="outline" className="px-1.5 py-0 font-mono text-[10px]">{ev.kind}</Badge>
          <span className="text-muted-foreground">{t("autopilot.proposal.unsupportedKind")}</span>
        </div>
        <pre className="overflow-x-auto font-mono text-[10px] leading-relaxed text-muted-foreground">
          {JSON.stringify(ev, null, 2)}
        </pre>
      </div>
    )
  }

  const { labelKey, Icon } = meta
  const label = t(labelKey)
  const body =
    ev.kind === "comment.create" && typeof ev.payload.body === "string"
      ? ev.payload.body
      : undefined

  return (
    <div className="space-y-1 rounded-md border px-2 py-1.5">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <Icon className="h-3 w-3 shrink-0 text-muted-foreground" />
        <span className="font-medium">{label}</span>
        {/* AQU-846: name the destination file on every row. The user approves
            believing the change lands in the file they have open — say so
            explicitly rather than leaving it to a bare verse ref. */}
        {ev.display.fileName && (
          <NoteOnClick note={t("agent.proposal.landsInFile", { fileName: ev.display.fileName })} className="max-w-[12rem]">
            <Badge variant="outline" className="max-w-full gap-1 px-1.5 py-0 text-[10px]">
              <FileText className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">{ev.display.fileName}</span>
            </Badge>
          </NoteOnClick>
        )}
        {ev.display.canonicalRef && (
          <Badge variant="secondary" className="px-1.5 py-0 font-mono text-[10px]">
            {ev.display.canonicalRef}
          </Badge>
        )}
        {infractions.map((inf) => {
          const rule = ruleById.get(inf.ruleId)
          const ruleName = rule ? translateRuleName(rule, t) : inf.ruleId
          return (
            <Badge key={inf.ruleId} variant="destructive" className="px-1.5 py-0 text-[10px]">
              {formatInfractionMessage(inf, ruleName, t)}
            </Badge>
          )
        })}
      </div>

      {ev.kind === "target.cell.commit" && (
        <div className="space-y-0.5 text-xs">
          {ev.display.before ? (
            <div className="text-muted-foreground line-through decoration-muted-foreground/50">
              <TruncatableText text={ev.display.before} />
            </div>
          ) : (
            <div className="text-[10px] italic text-muted-foreground">{t("autopilot.proposal.currentlyEmpty")}</div>
          )}
          <div>
            <TruncatableText text={ev.display.after ?? ""} />
          </div>
        </div>
      )}

      {isCellCreateKind(ev.kind) && (
        <div className="space-y-0.5 text-xs">
          <div className="text-[10px] italic text-muted-foreground">{t("autopilot.proposal.newRow")}</div>
          <div>
            <TruncatableText
              text={
                ev.display.after ??
                (typeof ev.payload.value === "string" ? ev.payload.value : "")
              }
            />
          </div>
        </div>
      )}

      {ev.kind === "comment.create" && body !== undefined && (
        <div className="text-xs">
          <TruncatableText text={body} />
        </div>
      )}

      {ev.kind === "cell.validate" && ev.display.after && (
        <div className="text-xs text-muted-foreground">
          <TruncatableText text={ev.display.after} />
        </div>
      )}
    </div>
  )
}

// ── Card ───────────────────────────────────────────────────────────────────

export interface ProposalCardProps {
  proposal: AgentProposal
  /** Current user's project role level (project.syncRole.level); null = unknown. */
  roleLevel: number | null
  /** Project's active rules — same list the editor's health pass consumes. */
  rules: TranslationRule[]
  /** Live cell lookup from useCells, for lint context + fresh chain heads. */
  resolveCell?: (cellId: string) => CellData | undefined
  /** Write-path context (projectId + current user as author). */
  applyContext: ApplyContext
  /** Called after a successful apply so the caller can flush + revalidate. */
  onApplied?: (eventIds: string[], cellIds: string[]) => void | Promise<void>
  /**
   * AQU-1630: the project's "Allow self-validation" setting
   * (`project.allowSelfValidation`). When it is off, a prepared
   * `cell.validate` on a line this reader last edited is shown as not
   * applicable instead of being offered and refused by the server.
   */
  allowSelfValidation?: boolean
}

type CardState = "idle" | "applying" | "applied" | "discarded"

export function ProposalCard({
  proposal,
  roleLevel,
  rules,
  resolveCell,
  applyContext,
  onApplied,
  allowSelfValidation,
}: ProposalCardProps) {
  const t = useT()
  // The author the applied events carry, and the live last-editor lookup the
  // self-validation rule compares it against (same column the server reads).
  const selfGate = {
    allowSelfValidation,
    username: applyContext.author,
    resolveLastEditor: resolveCell
      ? (cellId: string) => resolveCell(cellId)?.lastEditor
      : undefined,
  }
  // AQU-2398: alternative wordings of one cell are a CHOICE, not a set of
  // changes — apply-all would chain them and leave the last one. The pick-one
  // card goes first: a proposal cannot be both, and routing it to the generic
  // card would quietly write every option.
  if (isAlternativesProposal(proposal)) {
    return (
      <AlternativesCard
        proposal={proposal}
        rules={rules}
        resolveCell={resolveCell}
        applyContext={applyContext}
        onApplied={onApplied}
        blockedReason={canApply(t, "target.cell.commit", roleLevel).reason ?? null}
      />
    )
  }
  // Tier 2 (testimony): all-validation proposals get the per-item queue —
  // one Confirm per cell, no apply-all (agent-complete design §3/§6).
  // Before any hooks: a proposal's composition never changes, but React
  // still wants an unconditional hook order per code path.
  if (isValidationProposal(proposal)) {
    return (
      <ValidationQueueCard
        proposal={proposal}
        applyContext={applyContext}
        onApplied={onApplied}
        canValidate={canApply(t, "cell.validate", roleLevel).allowed}
        blockedReasonFor={(ev) => {
          // The role floor keeps its own treatment (disabled button + role
          // tooltip, above) — this reports only the extra per-line refusal.
          if (!canApply(t, ev.kind, roleLevel).allowed) return null
          return canApplyStagedEvent(t, ev, roleLevel, selfGate).reason ?? null
        }}
      />
    )
  }
  return <StagedProposalCard proposal={proposal} roleLevel={roleLevel} rules={rules} resolveCell={resolveCell} applyContext={applyContext} onApplied={onApplied} allowSelfValidation={allowSelfValidation} />
}

/** The generic staged-diff card (tier 1 / mixed proposals). */
function StagedProposalCard({
  proposal,
  roleLevel,
  rules,
  resolveCell,
  applyContext,
  onApplied,
  allowSelfValidation,
}: ProposalCardProps) {
  const t = useT()
  const [state, setState] = useState<CardState>("idle")
  const [applyError, setApplyError] = useState<string | null>(null)

  const enabledRules = useMemo(() => rules.filter((r) => r.enabled), [rules])
  const ruleById = useMemo(() => new Map(rules.map((r) => [r.id, r])), [rules])

  // Deterministic lint on every commit's AFTER text, before any apply.
  const lintByIndex = useMemo(() => {
    const out = new Map<number, RuleInfraction[]>()
    proposal.events.forEach((ev, i) => {
      // Rules run over TARGET text only — a new target row is draft text just
      // like a commit, but source text must never be linted as a translation.
      if (ev.kind !== "target.cell.commit" && ev.kind !== "target.cell.create") return
      if (enabledRules.length === 0) return
      const cell = lintCellFor(ev, resolveCell)
      out.set(i, checkRulesForCell(cell, ev.fileId ?? "", enabledRules))
    })
    return out
  }, [proposal.events, enabledRules, resolveCell])

  const hasUnsupported = proposal.events.some((ev) => !isSupportedApplyKind(ev.kind))
  // AQU-1630: a mixed proposal carrying a cell.validate this reader may not
  // make is blocked here too, with the same reason the queue card shows —
  // Apply is all-or-nothing, so one unapplicable row blocks the card.
  const roleBlock = useMemo(() => {
    const gate = {
      allowSelfValidation,
      username: applyContext.author,
      resolveLastEditor: resolveCell
        ? (cellId: string) => resolveCell(cellId)?.lastEditor
        : undefined,
    }
    for (const ev of proposal.events) {
      const verdict = canApplyStagedEvent(t, ev, roleLevel, gate)
      if (!verdict.allowed) return verdict
    }
    return null
  }, [proposal.events, roleLevel, t, allowSelfValidation, applyContext.author, resolveCell])

  const blockedReason = hasUnsupported
    ? t("agent.proposal.unsupportedKinds")
    : roleBlock?.reason ?? null

  async function handleApply() {
    if (state !== "idle" || blockedReason) return
    setState("applying")
    setApplyError(null)
    try {
      const eventIds = await applyStagedEvents(proposal.events, applyContext)
      setState("applied")
      const cellIds = proposal.events
        .map((ev) => ev.cellId)
        .filter((id): id is string => Boolean(id))
      await onApplied?.(eventIds, [...new Set(cellIds)])
    } catch (err) {
      setState("idle")
      setApplyError(errorText(err))
    }
  }

  const headline = proposalHeadline(t, proposal)

  if (state === "discarded") {
    return (
      <div className="rounded-lg border border-dashed px-2.5 py-1.5 text-[11px] text-muted-foreground">
        {t("autopilot.proposal.discarded", { summary: headline })}
      </div>
    )
  }

  return (
    <div className="space-y-2 rounded-lg border bg-card px-2.5 py-2">
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{headline}</span>
        <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
          {t("agent.proposal.changeCount", { count: proposal.events.length })}
        </Badge>
      </div>

      <div className="space-y-1.5">
        {proposal.events.map((ev, i) => (
          <StagedEventRow
            key={`${proposal.proposalId}-${i}`}
            ev={ev}
            infractions={lintByIndex.get(i) ?? []}
            ruleById={ruleById}
          />
        ))}
      </div>

      {applyError && (
        <InlineAiError message={applyError} label={t("autopilot.proposal.applyFailed")} className="text-[11px]" />
      )}

      {state === "applied" ? (
        <div className="flex items-center gap-1 text-[11px] font-medium text-emerald-600">
          <Check className="h-3 w-3" /> {t("autopilot.evidence.status.applied")}
        </div>
      ) : (
        <div className="space-y-1">
          <div className="flex items-center justify-end gap-1.5">
            <Button
              variant="ghost"
              className="h-6 text-[11px]"
              onClick={() => setState("discarded")}
              disabled={state === "applying"}
            >
              {t("common.discard")}
            </Button>
            <AppTooltip content={blockedReason ?? undefined} disabled={!blockedReason}>
              <Button
                className="h-6 text-[11px]"
                onClick={() => void handleApply()}
                disabled={Boolean(blockedReason) || state === "applying"}
              >
              {state === "applying" ? (
                <>
                  <Spinner className="size-3" /> {t("autopilot.proposal.applying")}
                </>
              ) : (
                t("autopilot.proposal.apply")
              )}
            </Button>
            </AppTooltip>
          </div>
          {blockedReason && (
            <div className="text-end text-[10px] text-muted-foreground">{blockedReason}</div>
          )}
        </div>
      )}
    </div>
  )
}
