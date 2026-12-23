import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from "react"
import { Check, CheckCheck, Circle, Info, Trash2 } from "lucide-react"
import type { EditValidationSummary, ValidationStatus } from "@/hooks/useCells"
import { AppTooltip } from "@/components/ui/tooltip"
import type { Popover as PopoverPrimitive } from "@base-ui/react/popover"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { NOTE_CONTENT_CLASS, NoteOnClick } from "@/components/ui/info-note"
import { cn } from "@/lib/utils"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { roleNameKey } from "@/lib/frontier/roles"
import { DateTooltip } from "@/components/ui/date-tooltip"
import type { TextValidationBlock } from "@/lib/review/text-validation-policy"
import { nextValidatorsListState } from "./validators-list-state"
import { ValidatedOnLine } from "./ValidatedOnLine"
import { sliceGraphemes } from "@/lib/text/graphemes"

interface TargetValidationControlProps {
  cellRef: string
  hasContent: boolean
  validationStatus: ValidationStatus
  activeValidators: string[]
  /**
   * AQU-2296: username → when that person validated the cell's current head
   * (server clock, ms). A name missing from it gets no date line.
   */
  validatorDecidedTs?: Record<string, number>
  validationHistory: EditValidationSummary[]
  currentUsername: string
  validationRequirement: number
  canValidate: boolean
  canValidateThisCell: boolean
  /**
   * AQU-1571: why the project's own text rules refuse this viewer's vote here
   * (`textValidationBlock`), when they do. Only chooses the words: whether a
   * click votes is still `canValidateThisCell`, which the caller narrows by it.
   */
  blockedReason?: TextValidationBlock | null
  /** The project's minimum validator role, named when `blockedReason` is "role". */
  validationRoleFloor?: "reviewer" | "project_lead" | "maintainer" | null
  onValidationChange: (validated: boolean) => unknown
}

type PreventableReactEvent<T> = SyntheticEvent<T> & {
  preventBaseUIHandler?: () => void
}

function ValidationHistoryTimeline({
  entries,
  currentUsername,
}: {
  entries: EditValidationSummary[]
  currentUsername: string
}) {
  const { t } = useI18n()
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null)
  const historical = entries.slice(0, -1).reverse()
  if (historical.length === 0) return null

  return (
    <>
      <div className="my-1 h-px bg-border" />
      <div className="mb-1 px-1 text-xs text-muted-foreground">{t("editor.validation.history")}</div>
      <ul className="space-y-0.5">
        {historical.map((entry, index) => {
          const snippet = typeof entry.value === "string"
            ? (entry.value.length > 40 ? `${sliceGraphemes(entry.value, 40)}…` : entry.value)
            : ""
          const authors = entry.authors.join(", ")
          const expanded = expandedIdx === index
          return (
            <li key={`${entry.timestamp}-${index}`} className="rounded text-xs">
              <button
                type="button"
                className="flex w-full items-center justify-between gap-2 px-1 py-1 text-start hover:bg-muted/50"
                onClick={() => setExpandedIdx(expanded ? null : index)}
              >
                <span className="truncate">
                  <span className="text-muted-foreground">
                    <DateTooltip value={entry.timestamp} label={t("common.date.edited")} />
                    {" · "}
                  </span>
                  <span>{authors}</span>
                </span>
              </button>
              {snippet && (
                <div className="truncate px-1 pb-1 text-[11px] italic text-muted-foreground/80">“{snippet}”</div>
              )}
              {expanded && (
                <ul className="mb-1 ms-1 space-y-0.5 border-s border-border/50 ps-2">
                  {entry.validatorsAll.length === 0 ? (
                    <li className="px-1 py-0.5 text-[11px] text-muted-foreground/60">{t("editor.validation.noValidatorsOnState")}</li>
                  ) : entry.validatorsAll.map((validator) => (
                    <li
                      key={validator.username}
                      className={cn(
                        "flex items-center gap-1 px-1 py-0.5 text-[11px]",
                        validator.isDeleted && "text-muted-foreground/50 line-through",
                      )}
                    >
                      <span>{validator.username}{validator.username === currentUsername ? ` ${t("editor.validation.you")}` : ""}</span>
                      <span className="ms-auto text-muted-foreground/60">
                        <DateTooltip value={validator.updatedTimestamp} label={t("org.orgHome.table.validatedHeaderLabel")} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
    </>
  )
}

/**
 * The editor's real target-cell validation control. It owns the optimistic
 * toggle and validator popover so every presentation behaves identically.
 */
export function TargetValidationControl({
  cellRef,
  hasContent,
  validationStatus,
  activeValidators,
  validatorDecidedTs,
  validationHistory,
  currentUsername,
  validationRequirement,
  canValidate,
  canValidateThisCell,
  blockedReason = null,
  validationRoleFloor = null,
  onValidationChange,
}: TargetValidationControlProps) {
  const { t } = useI18n()
  const [popoverOpen, setPopoverOpen] = useState(false)
  // A click opened (or kept) the list, so the pointer leaving must not close it.
  const [popoverPinned, setPopoverPinned] = useState(false)
  // Closes the list THROUGH Base UI. Setting `open` to false from outside
  // leaves Base UI remembering the click that opened the list, and while it
  // remembers a click it ignores hover, so the check never opened the list on
  // hover again after "Remove your validation" (PR 1 area 5 step 6).
  const listActionsRef = useRef<PopoverPrimitive.Root.Actions | null>(null)
  const listInfoRef = useRef<HTMLButtonElement | null>(null)
  const [pendingValidation, setPendingValidation] = useState<{
    value: boolean
    authoritativeAtRequest: boolean
    /** AQU-2296: the click's own clock, so your row carries today's date the
     *  instant it appears rather than after the read lands. */
    at: number
  } | null>(null)
  const authoritativeSelfValidated = activeValidators.includes(currentUsername)
  useEffect(() => {
    if (pendingValidation && authoritativeSelfValidated === pendingValidation.value) {
      setPendingValidation(null)
    }
  }, [authoritativeSelfValidated, pendingValidation])
  const optimisticSelfValidation = pendingValidation
    && authoritativeSelfValidated === pendingValidation.authoritativeAtRequest
    ? pendingValidation.value
    : null

  const isSelfValidated = optimisticSelfValidation ?? authoritativeSelfValidated
  const displayedValidators = useMemo(() => {
    if (optimisticSelfValidation === null) return activeValidators
    if (optimisticSelfValidation) {
      return activeValidators.includes(currentUsername)
        ? activeValidators
        : [...activeValidators, currentUsername]
    }
    return activeValidators.filter((validator) => validator !== currentUsername)
  }, [activeValidators, currentUsername, optimisticSelfValidation])
  // AQU-2296: the same optimism, applied to the dates. The server's
  // `decided_ts` wins the moment the audit-stats read lands.
  const displayedDecidedTs = useMemo(() => {
    const stamps: Record<string, number> = { ...(validatorDecidedTs ?? {}) }
    if (optimisticSelfValidation === true && pendingValidation) {
      stamps[currentUsername] = validatorDecidedTs?.[currentUsername] ?? pendingValidation.at
    } else if (optimisticSelfValidation === false) {
      delete stamps[currentUsername]
    }
    return stamps
  }, [currentUsername, optimisticSelfValidation, pendingValidation, validatorDecidedTs])

  const state = optimisticSelfValidation === true
    ? displayedValidators.length >= validationRequirement ? "full-self" : "self"
    : optimisticSelfValidation === false
      ? displayedValidators.length >= validationRequirement ? "full-others" : displayedValidators.length > 0 ? "others" : "none"
      : validationStatus
  const hasValidatorInfo = displayedValidators.length > 0 || validationHistory.length > 1
  const ValidationIcon = state === "full-self" || state === "full-others" || state === "full"
    ? CheckCheck
    : state === "self" ? Check : Circle
  const validationColorClass = state === "full-self" || state === "full-others" || state === "full" || state === "self"
    ? "text-green-500"
    : state === "others" ? "text-muted-foreground/60" : "text-muted-foreground/30"
  // AQU-2888: name the project rule, the way audio has since AQU-2585. The
  // reader's own latest change says so, since the way forward is someone else.
  // A rule this client cannot name stays the general "unavailable" sentence.
  // Scope comes last, as the rule nearest to hand is the one worth reading.
  const roleKey = blockedReason === "role" && validationRoleFloor ? roleNameKey(validationRoleFloor) : undefined
  const tooltip = canValidateThisCell
    ? t("editor.validation.notValidatedTooltip")
    : blockedReason === "self"
      ? t("editor.validation.ownEditTooltip")
      : roleKey
        ? t("editor.validation.roleFloorTooltip", { role: t(roleKey, { count: 2 }) })
        : blockedReason === "allowlist"
          ? t("editor.validation.namedValidatorsOnlyTooltip")
          : !canValidate || blockedReason === "policy" || blockedReason === "role"
            ? t("editor.validation.unavailableTooltip")
            : t("editor.validation.outOfScopeTooltip")
  // Why the viewer cannot add a vote, at the foot of the "Text validated by" list —
  // the same place the audio control puts it, so a blocked reason is never
  // hidden just because somebody else voted first.
  const blockedNote = canValidateThisCell || isSelfValidated ? null : tooltip

  const changeValidation = (validated: boolean) => {
    setPendingValidation({
      value: validated,
      authoritativeAtRequest: authoritativeSelfValidated,
      at: Date.now(),
    })
    void Promise.resolve(onValidationChange(validated)).then((accepted) => {
      if (accepted === false) setPendingValidation(null)
    }).catch(() => setPendingValidation(null))
  }

  function handleOpenChange(nextOpen: boolean, details: { reason: string; cancel(): void; event?: Event }) {
    // A press on the (i) is its own toggle below; the list's outside-press
    // close must not race it, or a second click would shut and reopen it.
    const target = details.event?.target
    if (!nextOpen && target instanceof Node && listInfoRef.current?.contains(target)) {
      details.cancel()
      return
    }
    const decision = nextValidatorsListState(
      { open: nextOpen, reason: details.reason },
      {
        open: popoverOpen,
        pinned: popoverPinned,
        pressValidates: canValidateThisCell && !isSelfValidated,
        hasValidatorInfo,
      },
    )
    if (decision.cancel) details.cancel()
    setPopoverOpen(decision.open)
    setPopoverPinned(decision.pinned)
  }

  const renderButton = (onClick?: () => void) => (
    <button
      type="button"
      data-showcase="cell.validation"
      aria-pressed={isSelfValidated}
      // No "click to…" when a click would do nothing — the audio control's
      // rule. A viewer outside the lane used to be told to click a dead button.
      aria-label={
        // A press on your own validation pins the "Text validated by" list
        // (8bdd4f1be); removing it is that list's "Remove your validation"
        // button, which exists only while you may still validate here.
        isSelfValidated
          ? canValidate
            ? t("editor.validation.ariaValidatedByYou", { ref: cellRef })
            : t("editor.validation.ariaValidatedByYouNoAction", { ref: cellRef })
          : state === "full-others" || state === "others"
            ? canValidateThisCell
              ? t("editor.validation.ariaValidatedByOthers", { ref: cellRef })
              : t("editor.validation.ariaValidatedByOthersNoAction", { ref: cellRef })
            : canValidateThisCell
              ? t("editor.validation.ariaNotValidated", { ref: cellRef })
              : t("editor.validation.ariaNotValidatedNoAction", { ref: cellRef })
      }
      onClick={(event) => {
        if (!onClick) return
        onClick()
        ;(event as PreventableReactEvent<HTMLButtonElement>).preventBaseUIHandler?.()
      }}
      onKeyDown={(event) => {
        if (!onClick || (event.key !== " " && event.key !== "Enter")) return
        event.preventDefault()
        event.stopPropagation()
        onClick()
        ;(event as PreventableReactEvent<HTMLButtonElement>).preventBaseUIHandler?.()
      }}
      className={cn(
        "relative flex h-6 w-6 items-center justify-center rounded-lg transition-[transform,color,background-color] duration-150 ease-out",
        "active:scale-[0.88] aria-disabled:cursor-not-allowed aria-disabled:opacity-30 hover:bg-muted/80",
        validationColorClass,
        canValidateThisCell && (state === "none" || state === "others" || state === "full-others") && "hover:text-green-500",
      )}
      // aria-disabled, NOT `disabled`: a disabled button fires no pointer
      // events, so the tooltip or list explaining WHY this viewer cannot
      // validate never opened (Sam, 2026-09-23 — the AQU-1068 trap, which the
      // audio control beside it already avoids). A press does nothing because
      // no handler is wired when the viewer cannot vote.
      aria-disabled={!canValidateThisCell || undefined}
    >
      <ValidationIcon
        className="relative h-3.5 w-3.5"
        strokeWidth={2.5}
        {...(state === "others" ? { fill: "currentColor" } : {})}
      />
    </button>
  )

  return (
    <div data-testid="validation-gutter" className="flex w-6 shrink-0 flex-col items-center pt-1">
      {hasContent ? (
        hasValidatorInfo ? (
          <Popover key="list" open={popoverOpen} onOpenChange={handleOpenChange} actionsRef={listActionsRef}>
            {/* AQU-2260 (Oct 29, third pass): the list opens on a click, never
                on hover — on the check itself where a press does not vote,
                and on the (i) under it where it does. */}
            <PopoverTrigger
              render={renderButton(canValidateThisCell && !isSelfValidated
                ? () => changeValidation(true)
                : undefined)}
            />
            {canValidateThisCell && !isSelfValidated && (
              <button
                ref={listInfoRef}
                type="button"
                data-testid="validation-list-info"
                aria-label={t("common.aboutAria", { name: t("editor.validation.validatedBy") })}
                aria-expanded={popoverOpen}
                onClick={(e) => {
                  e.stopPropagation()
                  if (popoverOpen) { setPopoverOpen(false); setPopoverPinned(false); return }
                  setPopoverOpen(true)
                  setPopoverPinned(true)
                }}
                className="inline-flex rounded-sm p-0.5 text-muted-foreground/70 hover:text-foreground"
              >
                <Info className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
            {state !== "empty" && (
              <PopoverContent side="right" align="start" className="w-72 rounded-xl p-2">
                <ul className="space-y-0.5">
                  <li className="mb-1 px-1 text-xs text-muted-foreground">{t("editor.validation.validatedBy")}</li>
                  {displayedValidators.length === 0 ? (
                    <li className="px-1 py-1 text-xs text-muted-foreground">{t("editor.validation.noActiveValidators")}</li>
                  ) : displayedValidators.map((validator) => (
                    <li key={validator} className="flex items-start justify-between gap-2 rounded px-1 py-1 text-xs hover:bg-muted/50">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{validator}{validator === currentUsername ? ` ${t("editor.validation.you")}` : ""}</span>
                        {/* AQU-2296: when they validated THIS cell, on a second
                            muted line — the audio list's twin. */}
                        <ValidatedOnLine value={displayedDecidedTs[validator]} />
                      </span>
                      {validator === currentUsername && canValidate && (
                        <AppTooltip content={t("editor.validation.removeYours")}>
                          <button
                            type="button"
                            aria-label={t("editor.validation.removeYours")}
                            className="shrink-0 rounded p-0.5 text-muted-foreground/70 transition-colors hover:bg-destructive/10 hover:text-destructive"
                            onClick={() => {
                              changeValidation(false)
                              // Goes through handleOpenChange ("imperative-action"),
                              // which closes and unpins the list.
                              if (listActionsRef.current) listActionsRef.current.close()
                              else {
                                setPopoverOpen(false)
                                setPopoverPinned(false)
                              }
                            }}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </AppTooltip>
                      )}
                    </li>
                  ))}
                </ul>
                {validationHistory.length > 0 && (
                  <ValidationHistoryTimeline entries={validationHistory} currentUsername={currentUsername} />
                )}
                {blockedNote && (
                  <div data-testid="validation-blocked-note" className="mt-1 border-t border-border px-1 pt-1.5 text-[11px] text-muted-foreground">
                    {blockedNote}
                  </div>
                )}
              </PopoverContent>
            )}
          </Popover>
        ) : canValidateThisCell && !isSelfValidated ? (
          // AQU-2260 (Sam, Oct 29): a hover may only NAME an icon-only button,
          // so it stays only where a click validates. Why a click would not
          // opens on that click, in a note anchored to the check.
          <AppTooltip key="tooltip" content={tooltip}>
            {renderButton(() => changeValidation(true))}
          </AppTooltip>
        ) : (
          <Popover key="reason">
            <PopoverTrigger render={renderButton(undefined)} />
            <PopoverContent
              side="right"
              align="start"
              sideOffset={6}
              data-slot="disabled-reason-note"
              className={NOTE_CONTENT_CLASS}
            >
              {tooltip}
            </PopoverContent>
          </Popover>
        )
      ) : (
        // Nothing to validate: a line with no text. Drawn FADED rather than
        // left blank (Sam, 2026-09-23), so both gutter columns read full on
        // every row and "nothing here" looks different from "not validated
        // yet". Why it is faded opens on a click of it, never a hover
        // (AQU-2260, Sam, Oct 29); a click casts nothing.
        // Keyed, like every branch here: React would otherwise reuse this
        // shape for the real button when text arrives.
        <NoteOnClick key="unavailable" note={t("editor.validation.noContentTooltip")} side="right" tabStop={false} align="start">
          <span
            role="img"
            data-testid="validation-unavailable"
            aria-label={t("editor.validation.ariaNoContent", { ref: cellRef })}
            className="flex h-6 w-6 items-center justify-center text-muted-foreground/30 opacity-40"
          >
            <Circle className="h-3.5 w-3.5" strokeWidth={2.5} />
          </span>
        </NoteOnClick>
      )}
    </div>
  )
}
