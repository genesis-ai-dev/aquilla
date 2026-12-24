import { Fragment, useEffect, useMemo, useRef, useState, type SyntheticEvent } from "react"
import { Check, CheckCheck, Circle, Info, Trash2 } from "lucide-react"
import { AppTooltip } from "@/components/ui/tooltip"
import type { Popover as PopoverPrimitive } from "@base-ui/react/popover"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { NOTE_CONTENT_CLASS, NoteOnClick } from "@/components/ui/info-note"
import { cn } from "@/lib/utils"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { lineState } from "./audio-validation-state"
import { myTakeVote, type MyTakeVote } from "@/lib/audio/audio-validation-permissions"
import { takeDisplayName } from "@/lib/audio/take-groups"
import { ValidatedOnLine } from "./ValidatedOnLine"

/**
 * AQU-490: one line's audio validation, as the five surfaces all draw it.
 *
 * THE DIFFERENCE FROM THE TEXT CONTROL, and the reason this is a sibling
 * rather than a prop on it: a vote is on a TAKE, and a line can hold several —
 * one per track, all of which sound at once. Sam's rule is that every track
 * holding a chosen take must be validated before the line counts, so this
 * control represents a SET and the icon shows the set's weakest member.
 *
 * The takes handed in are already the selected dub ones (`selectedDubTakes`);
 * this component never sees the imported programme audio, and never filters
 * for it either — one definition of that, in cell-audio-read-types.ts.
 */

export interface AudioValidationTake {
  audioId: string
  /**
   * Slice 3A: set on each piece of a cut take (the group's id). Pieces are
   * approved one by one (decision 7), so a press on the line's control opens
   * the list of pieces instead of voting on all of them at once.
   */
  pieceOf?: string
  /** The take's display name, or null to fall back to the track label. */
  label: string | null
  /** Which track it sits on. "recording" is the default track. */
  slot: string
  validatorCount: number
  validators: string[]
  /**
   * AQU-2296: username → when that person validated this take (ms). Optional:
   * a take built by hand (an unrecorded heard line, a test fixture) has none,
   * and a name with no stamp simply gets no date line.
   */
  validatorDecidedTs?: Record<string, number>
  /**
   * AQU-2733: which of `validators` is the recorder's automatic vote, cast by
   * the app when the take was made. Shown as their approval; a press turns it
   * into one they gave themselves.
   */
  autoValidators?: string[]
  /** TTS rather than a person. Never auto-validated; can still be validated by hand. */
  isGenerated: boolean
  /**
   * May the viewer validate THIS take? Computed by the caller, because it
   * folds the project's role floor, its named-validator list and — per take —
   * whether the viewer is the one who recorded it.
   */
  canValidate: boolean
  /** Why not, when `canValidate` is false. Shown as the tooltip. */
  blockedReason?: string
  /**
   * AQU-2588: may the viewer take back a vote of theirs on this take? Only the
   * role floor for removing one, which is all the server checks for your own
   * vote: not the project's minimum, its named list or self-validation, which
   * are rules about casting one.
   */
  canWithdraw: boolean
  /**
   * Not a take: a heard line performing this line that nobody has recorded
   * yet (a line split across heard lines, some done). It takes no vote, and
   * while it is there the line never reads fully validated.
   */
  unrecorded?: boolean
}

interface AudioValidationControlProps {
  cellRef: string
  takes: AudioValidationTake[]
  currentUsername: string
  /** The project's required number of validators for audio. */
  validationRequirement: number
  /** May the viewer validate audio anywhere in this project? */
  canValidate: boolean
  onValidationChange: (audioId: string, validated: boolean) => unknown
  /**
   * "gutter" wears the fixed-width column wrapper the text control uses, so
   * the two line up. "inline" is bare, for the take block and the chips.
   */
  variant?: "gutter" | "inline"
  /**
   * Show the take's validation without taking a vote (Sam, 2026-09-29). Only
   * the take that PLAYS for the line can be validated — where it can be heard:
   * the line's audio check, the top of the Recording tab, the recorder's
   * circled take — so every list of takes shows the others' votes read-only.
   * The icon and the "validated by" list are the same; the press, the
   * withdraw buttons and "Validate this take" are not there.
   */
  readOnly?: boolean
  /**
   * The line's recordings have not been read yet (the gutter only). Until they
   * have, an empty set means "not known", not "nothing recorded", so the slot
   * holds a placeholder instead of the faded "no audio" circle — and instead of a
   * partial count that would change as the heard lines' takes arrive.
   */
  checking?: boolean
}

type PreventableReactEvent<T> = SyntheticEvent<T> & {
  preventBaseUIHandler?: () => void
}

export function AudioValidationControl({
  cellRef,
  takes,
  currentUsername,
  validationRequirement,
  canValidate,
  onValidationChange,
  variant = "gutter",
  readOnly = false,
  checking = false,
}: AudioValidationControlProps) {
  const { t } = useI18n()
  const [popoverOpen, setPopoverOpen] = useState(false)
  // Closes the list THROUGH Base UI, as the text control does: setting `open`
  // to false from outside leaves Base UI remembering a click that opened the
  // list, and while it remembers one it ignores hover, so the check stopped
  // opening the list on hover after "Remove your validation".
  const listActionsRef = useRef<PopoverPrimitive.Root.Actions | null>(null)
  const listInfoRef = useRef<HTMLButtonElement | null>(null)
  /**
   * audioId → the vote we asked for, plus what the server said at the moment
   * we asked.
   *
   * Carrying `atRequest` is what lets the optimistic value expire during
   * RENDER rather than in an effect: once the server's answer for a take stops
   * matching what it was when we asked, our guess is stale by definition and
   * is simply ignored. Per take, because a line with three tracks sends three
   * events and they land as three separate reads — expiring them together
   * would snap the two that had arrived back to their old state while the
   * third was still in flight.
   */
  // AQU-2733: `atRequest` is your vote as it stood — none, automatic, or
  // yours — so a press that turns your automatic vote into your own shows at
  // once too, and expires the same way.
  const [pending, setPending] = useState<
    Record<string, { value: boolean; atRequest: MyTakeVote; at: number }>
  >({})

  // Retire a guess the moment the server's answer for that take has MOVED
  // from what it was when we asked. Leaving it in the map — which is what
  // this did — meant a later state that happened to match `atRequest` again
  // re-armed it: validate here, then withdraw from the Recording tab, and
  // the gutter painted the vote back on and kept it until the row recycled.
  // (Adversarial review, 2026-09-22.)
  useEffect(() => {
    const stale = takes.filter((take) => {
      const guess = pending[take.audioId]
      return guess && guess.atRequest !== myTakeVote(take, currentUsername)
    })
    if (stale.length === 0) return
    setPending((current) => {
      const next = { ...current }
      for (const take of stale) delete next[take.audioId]
      return next
    })
  }, [takes, pending, currentUsername])

  const displayed = useMemo(() => takes.map((take) => {
    const guess = pending[take.audioId]
    const now = myTakeVote(take, currentUsername)
    const target: MyTakeVote = guess?.value ? "mine" : "none"
    if (!guess || guess.atRequest !== now || target === now) return take
    const had = now !== "none"
    // AQU-2296: the optimistic row carries the click's own clock, so your name
    // never appears for a beat with a blank date line beside it. The server's
    // `decided_ts` replaces it as soon as the read lands.
    const stamps = { ...(take.validatorDecidedTs ?? {}) }
    if (guess.value) stamps[currentUsername] = guess.at
    else delete stamps[currentUsername]
    return {
      ...take,
      validators: guess.value
        ? (had ? take.validators : [...take.validators, currentUsername])
        : take.validators.filter((name) => name !== currentUsername),
      validatorCount: Math.max(0, take.validatorCount + (guess.value ? (had ? 0 : 1) : -1)),
      validatorDecidedTs: stamps,
      ...(take.autoValidators
        ? { autoValidators: take.autoValidators.filter((name) => name !== currentUsername) }
        : {}),
    }
  }), [takes, pending, currentUsername])

  const requirement = Math.max(1, validationRequirement)
  // A heard line nobody has recorded is in the set but is not a take (Sam,
  // 2026-09-30: a line split across heard lines, one of them done). It takes
  // no vote and counts toward nothing, but while it is there the line cannot
  // read fully validated: the double check drops to a single one (yours, or
  // others'), and the hover names the part still to record.
  const recorded = displayed.filter((take) => !take.unrecorded)
  const unrecorded = displayed.filter((take) => take.unrecorded)
  const recordedState = lineState(recorded, currentUsername, requirement)
  const state = unrecorded.length > 0 && recordedState === "full"
    ? (recorded.every((take) => take.validators.includes(currentUsername)) ? "self" : "others")
    : recordedState
  // AQU-2733: your automatic vote on your own fresh take is still to give —
  // a press makes it yours.
  const mineToGive = displayed.filter(
    (take) => take.canValidate && myTakeVote(take, currentUsername) !== "mine",
  )
  const onlyAutoToGive = mineToGive.length > 0
    && mineToGive.every((take) => myTakeVote(take, currentUsername) === "auto")
  // THE FRACTION IS YOUR PROGRESS ACROSS THE TRACKS, not the line's. Sam,
  // 2026-09-22, after seeing "0/2" beside a single check on a line he had
  // fully signed off: it used to count takes that had REACHED the threshold,
  // so at a threshold of two it sat at zero however much you had done and
  // read as if nothing had happened. It now counts the takes carrying YOUR
  // vote, out of the takes on the line, and shows only while a track still
  // needs you — once you have done every track it goes, and the icon alone
  // says the rest (single check: waiting on others; double: finished). That
  // is also exactly what a click does: give your vote to the tracks without
  // it. The hover list still tells the fuller story per take.
  // AQU-2733: your automatic vote is not done — only one you gave counts.
  const mineDone = recorded.filter((take) => myTakeVote(take, currentUsername) === "mine").length
  const showFraction = recorded.length > 1 && state !== "full" && mineToGive.length > 0
  const allMine = recorded.length > 0 && mineToGive.length === 0
    && recorded.every((take) => myTakeVote(take, currentUsername) === "mine")
  // AQU-2588: whether the list holds a vote of mine I may take back, so the
  // label never says "click to remove" to someone who can remove nothing.
  const mineToTakeBack = !readOnly && recorded.some(
    (take) => take.canWithdraw && take.validators.includes(currentUsername),
  )

  const change = (audioId: string, validated: boolean) => {
    const atRequest = myTakeVote(takes.find((take) => take.audioId === audioId), currentUsername)
    setPending((current) => ({
      ...current,
      [audioId]: { value: validated, atRequest, at: Date.now() },
    }))
    void Promise.resolve(onValidationChange(audioId, validated))
      .then((accepted) => {
        if (accepted === false) {
          setPending((current) => {
            const next = { ...current }
            delete next[audioId]
            return next
          })
        }
      })
      .catch(() => {
        setPending((current) => {
          const next = { ...current }
          delete next[audioId]
          return next
        })
      })
  }

  /** One gesture for the whole line: give every take still missing my vote. */
  const validateAll = () => {
    for (const take of mineToGive) change(take.audioId, true)
  }

  // AQU-2401: the SAME glyphs the text control draws — hollow circle,
  // filled circle, check, double check. The microphone this used to draw
  // (AQU-490) dated from before the table header marked the two columns
  // with the text and audio glyphs (AQU-2139), so since then it repeated on
  // every row what the header says once. Two checks of one shape also read
  // as the pair they are, and the header's mic is what tells them apart.
  const Icon = state === "full" ? CheckCheck : state === "self" ? Check : Circle
  const colorClass = state === "full" || state === "self"
    ? "text-green-500"
    : state === "others" ? "text-muted-foreground/60" : "text-muted-foreground/30"
  /**
   * SOMEBODY ELSE HAS VALIDATED THIS, and the threshold is not met yet.
   *
   * The text control says this by FILLING its circle (`fill="currentColor"`
   * on the icon), and until Sam pointed it out this one said it only by
   * stepping the grey from /30 to /60 — a difference you cannot see on a
   * 14px glyph. On a second account, "nobody has listened to this" and
   * "somebody has" looked identical, which is precisely the state a second
   * validator needs to find.
   *
   * AQU-2401: now the icon IS a circle, this is the text control's own
   * `fill="currentColor"` on the whole glyph, not the capsule-only
   * `[&_rect]:fill-current` the microphone needed (lucide's mic is three
   * sub-elements whose U-shaped stand is an open path, and SVG closes a path
   * implicitly to fill it, so a blanket fill turned the lower two-thirds of
   * it into a solid blob). The two checks now fill identically.
   */
  const fillCircle = state === "others"

  const hasVoterInfo = displayed.some((take) => take.validators.length > 0)
  const blocked = displayed.find((take) => !take.canValidate && take.blockedReason)
  const tooltip = readOnly
    ? t("editor.audioValidation.readOnlyNone")
    : onlyAutoToGive
    ? t("editor.audioValidation.autoValidatedTooltip")
    : mineToGive.length > 0
    ? t("editor.audioValidation.notValidatedTooltip")
    : unrecorded[0]?.blockedReason
      ?? blocked?.blockedReason
      ?? (canValidate
        ? t("editor.audioValidation.outOfScopeTooltip")
        : t("editor.audioValidation.unavailableTooltip"))

  // The shortest distance any take still is from the threshold, so the label
  // can say "one more needed" rather than a bare "validated" while the icon
  // beside it is still a single check. Found in the browser: at a threshold of
  // two the button announced "Recording validated" on a line that visibly was
  // not, which is the picture and the words disagreeing.
  const shortBy = recorded.reduce(
    (worst, take) => Math.max(worst, Math.max(0, requirement - take.validatorCount)),
    0,
  )
  const clickable = !readOnly && mineToGive.length > 0
  // Slice 3A (decision 7): a cut take's pieces are approved one by one, each
  // where it can be heard. While a piece still lacks my vote, a press opens
  // the list of pieces, each with its own "Validate this piece", instead of
  // voting on every piece at once (the old whole-take approve, removed). One
  // left to give is just that piece, so a press votes on it, which is also
  // how a surface showing a single piece (its row, its chip) keeps working.
  const pressOpensPieces = clickable && mineToGive.length > 1
    && mineToGive.some((take) => take.pieceOf != null)
  const pressVotes = clickable && !pressOpensPieces
  // Why the viewer cannot add a vote, for the foot of the list. Nothing when
  // they can, or when every take already carries theirs. Read-only, it is
  // why nobody can vote HERE.
  const blockedNote = readOnly
    ? t("editor.audioValidation.readOnlyNote")
    // AQU-2733: and why the check press still does something here.
    : onlyAutoToGive ? tooltip
    : !clickable && !allMine ? tooltip : null

  // THE LABEL IS DERIVED FROM `state`, the same thing the icon is. It used to
  // come from `allMine`, a different question — so a line two other people
  // had fully validated drew a green double check and announced "Audio not
  // validated, click to validate", and a line where I had just signed off the
  // last take I was allowed to touch said the same. Four such disagreements
  // were reachable (adversarial review, 2026-09-22); deriving both from one
  // value is what stops a fifth.
  const ariaLabel = readOnly
    // No "click to…" of any kind: there is nothing to click.
    ? (state === "full" || (state === "self" && shortBy === 0)
        ? t("editor.audioValidation.ariaValidatedNoAction", { ref: cellRef })
        : state === "self"
          ? t("editor.audioValidation.ariaYoursMoreNeeded", { ref: cellRef, count: shortBy })
          : state === "others"
            ? t("editor.audioValidation.ariaOthersValidated", { ref: cellRef, count: Math.max(1, shortBy) })
            : t("editor.audioValidation.ariaNotValidatedByYou", { ref: cellRef }))
    // Nothing left to give, and part of the line is not recorded: that is
    // the news, whatever the recorded parts say.
    : unrecorded.length > 0 && !clickable
    ? t("editor.audioValidation.ariaPartUnrecorded", { ref: cellRef })
    : pressOpensPieces
    ? t("editor.audioValidation.ariaPiecesOneByOne", { done: mineDone, total: recorded.length, ref: cellRef })
    // AQU-2733: what is left is only your automatic vote; a press makes it yours.
    : pressVotes && onlyAutoToGive
    ? t("editor.audioValidation.ariaAutoValidated", { ref: cellRef })
    : state === "full"
    // "Click to remove your validation" only when there IS one of mine on
    // every take. A line others finished used to say it to someone who had
    // never voted (Sam, 2026-09-23) — the text control's "by others" twin.
    ? (allMine
        ? t(mineToTakeBack ? "editor.audioValidation.ariaValidated" : "editor.audioValidation.ariaValidatedNoAction", { ref: cellRef })
        : clickable
          ? t("editor.audioValidation.ariaValidatedByOthers", { ref: cellRef })
          : t("editor.audioValidation.ariaValidatedNoAction", { ref: cellRef }))
    : state === "self"
      ? (shortBy > 0
          ? t("editor.audioValidation.ariaYoursMoreNeeded", { ref: cellRef, count: shortBy })
          : t(mineToTakeBack ? "editor.audioValidation.ariaValidated" : "editor.audioValidation.ariaValidatedNoAction", { ref: cellRef }))
      : showFraction
        // Slice 3A: a cut take's pieces are pieces, here too. With one piece
        // left a press votes on it alone, so "the rest" is that piece.
        ? t(recorded.every((take) => take.pieceOf != null)
            ? "editor.audioValidation.ariaPiecesPartlyValidated"
            : "editor.audioValidation.ariaPartlyValidated", {
            done: mineDone, total: recorded.length, ref: cellRef,
          })
        : state === "others"
          ? t("editor.audioValidation.ariaOthersValidated", { ref: cellRef, count: Math.max(1, shortBy) })
          // "Click to validate" only when a click would DO something. A line
          // whose remaining takes are all blocked for me — my own recording
          // on a project that forbids self-validation, say — used to point a
          // screen reader at a dead button.
          : clickable
            ? t("editor.audioValidation.ariaNotValidated", { ref: cellRef })
            : t("editor.audioValidation.ariaNotValidatedByYou", { ref: cellRef })

  const trackLabel = (take: AudioValidationTake) =>
    takeDisplayName(take.label, t)
    ?? (take.isGenerated
      ? t("editor.audioValidation.generatedTake")
      : take.slot === "recording"
        ? t("editor.audioValidation.defaultTrack")
        : take.slot)

  const renderButton = (onClick?: () => void) => (
    <button
      type="button"
      data-showcase="cell.audioValidation"
      data-testid="audio-validation-button"
      aria-pressed={readOnly ? undefined : allMine}
      aria-label={ariaLabel}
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
        "relative flex h-6 items-center justify-center gap-0.5 rounded-lg",
        // Touch screens: taps land 4px either side too (32px wide); not up or
        // down, where the "About" (i) sits under it.
        "pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1 pointer-coarse:after:inset-y-0 pointer-coarse:after:content-['']",
        "transition-[transform,color,background-color] duration-150 ease-out",
        "active:scale-[0.88] disabled:cursor-not-allowed disabled:opacity-30 hover:bg-muted/80",
        showFraction ? "w-auto px-1" : "w-6",
        colorClass,
        clickable && "hover:text-green-500",
      )}
      // NEVER `disabled`, deliberately. A disabled button fires no pointer
      // events, so disabling it would swallow the hover that explains WHY the
      // viewer cannot vote — the tooltip saying "you recorded this" would be
      // unreachable on exactly the lines that need it. A press does nothing
      // when there is nothing to give, because no handler is wired; the muted
      // colour is what says so. (Same trap as the AQU-1068 tooltip.)
    >
      <Icon
        className="relative h-3.5 w-3.5"
        strokeWidth={2.5}
        {...(fillCircle ? { fill: "currentColor" } : {})}
      />
      {showFraction && (
        <span className="text-[10px] font-medium tabular-nums leading-none" data-testid="audio-validation-fraction">
          {t("editor.audioValidation.takeFraction", { done: mineDone, total: recorded.length })}
        </span>
      )}
    </button>
  )

  // A line with nothing recorded draws a FADED circle in the gutter (Sam,
  // 2026-09-23, reversing the empty slot of 09-21): both gutter columns read
  // full on every row, and "nothing to validate" looks different from "not
  // validated yet". A span, not a disabled button — no tab stop, and it still
  // takes the hover that says why. Inline surfaces (the take block, the chips)
  // only ever mount beside a take, so there it is still nothing.
  // Still reading the file's recordings (Sam, 2026-10-01, from the 3G pass:
  // every line said "No audio to validate" for seconds, then changed its
  // mind). The app's skeleton pulse holds the slot: no click, no tab stop,
  // and a hover that says what it is waiting for.
  // AQU-2260 (Sam, Oct 29): what it waits for opens on a click, never a hover.
  if (checking && variant === "gutter") {
    return (
      <div data-testid="audio-validation-gutter" className="audio-check flex w-6 shrink-0 items-start pt-1">
        <NoteOnClick key="checking" note={t("editor.audioValidation.checkingTooltip")} side="right" tabStop={false} align="start">
          <span
            role="img"
            data-testid="audio-validation-checking"
            aria-label={t("editor.audioValidation.ariaChecking", { ref: cellRef })}
            className="flex h-6 w-6 items-center justify-center"
          >
            <Skeleton className="size-3.5 rounded-full" />
          </span>
        </NoteOnClick>
      </div>
    )
  }

  if (state === "empty") {
    if (variant === "inline") return null
    return (
      <div data-testid="audio-validation-gutter" className="audio-check flex w-6 shrink-0 items-start pt-1">
        <NoteOnClick key="unavailable" note={t("editor.audioValidation.noAudioTooltip")} side="right" tabStop={false} align="start">
          <span
            role="img"
            data-testid="audio-validation-unavailable"
            aria-label={t("editor.audioValidation.ariaNoAudio", { ref: cellRef })}
            className="flex h-6 w-6 items-center justify-center text-muted-foreground/30 opacity-40"
          >
            <Circle className="h-3.5 w-3.5" strokeWidth={2.5} />
          </span>
        </NoteOnClick>
      </div>
    )
  }

  const body = (
    <Popover open={popoverOpen} actionsRef={listActionsRef} onOpenChange={(next: boolean, details: { reason: string; cancel(): void; event?: Event }) => {
      // A press on the (i) is its own toggle; the list's outside-press close
      // must not race it, or a second click would shut and reopen it.
      const target = details.event?.target
      if (!next && target instanceof Node && listInfoRef.current?.contains(target)) {
        details.cancel()
        return
      }
      if (!next) { setPopoverOpen(false); return }
      // A press on a line the viewer can still act on is the VOTE, not the
      // popover — the same bargain the text control strikes. Once there is
      // nothing left to give, the press opens the list instead.
      if ((details.reason === "trigger-press" || details.reason === "keyboard") && pressVotes) {
        details.cancel()
        return
      }
      setPopoverOpen(true)
    }}>
      {/* AQU-2260 (Oct 29, third pass): the list opens on a click, never on
          hover — on the check itself where a press does not vote, and on
          the (i) under it where it does. Slice 3A: a press opens the list of
          pieces instead of voting when there is more than one to validate. */}
      <PopoverTrigger render={renderButton(pressVotes ? validateAll : undefined)} />
      <PopoverContent side="right" align="start" className="w-72 rounded-xl p-2">
        <ul className="space-y-1">
          {/* "Audio validated by", the twin of the text list's "Text validated
              by" (Sam, 2026-09-23) — both name their half, since the two sit
              side by side. Several takes keep the one heading; each take's
              name follows as a sub-heading above its own list.

              The heading is the list's FIRST ROW, as the text list keeps its
              own — not a sibling above the list. The popover shell is a flex
              column with a gap between its children, so a heading of its own
              opened the audio list 10px further below its title than the text
              list beside it: the "extra space" the two were still showing
              after AQU-2296's first pass (Oct 30). */}
          <li className="mb-1 px-1 text-xs text-muted-foreground">
            {t("editor.audioValidation.validatedBy")}
          </li>
          {displayed.map((take) => {
            const myVote = myTakeVote(take, currentUsername)
            // AQU-2733: your automatic vote offers "Validate it yourself"
            // (where you may) and, always, the bin to take it away (Sam,
            // Nov 30, question 189), so it is never stranded.
            const autoToGive = myVote === "auto" && take.canValidate && !readOnly
            const short = take.unrecorded ? 0 : Math.max(0, requirement - take.validatorCount)
            return (
              // AQU-2296: NO padding of its own. It used to carry `px-1 py-1`
              // on top of the `px-1 py-0.5` on each name below, so the audio
              // list sat lower than the text list and its names were indented
              // a step further — two popovers meant to be read side by side
              // that did not line up. The padding now lives where the text
              // list keeps it: on the rows themselves.
              <li key={take.audioId} className="rounded text-xs">
                {displayed.length > 1 && (
                  <div className="mb-0.5 flex items-center gap-1 px-1 font-medium">
                    {/* Wraps, never truncates: a piece's own name ends the
                        label ("“I'm scared.” · Target audio · Take 2 · 1"),
                        and cut off it left every piece's row reading the same
                        (slice 3A evidence, Oct 27). */}
                    <span data-testid="audio-validation-take-label" className="min-w-0 break-words">{trackLabel(take)}</span>
                    {short > 0 && (
                      <span className="ms-auto shrink-0 text-[10px] font-normal text-muted-foreground">
                        {t("editor.audioValidation.needsMore", { count: short })}
                      </span>
                    )}
                  </div>
                )}
                {take.unrecorded ? (
                  <div data-testid="audio-validation-unrecorded" className="px-1 py-1 text-muted-foreground">
                    {t("editor.audioValidation.notRecorded")}
                  </div>
                ) : take.validators.length === 0 ? (
                  <div className="px-1 py-1 text-muted-foreground">
                    {take.pieceOf != null
                      ? t("editor.audioValidation.noValidatorsPiece")
                      : t("editor.audioValidation.noValidators")}
                  </div>
                ) : (
                  // The same breath between names as the text list's.
                  <ul className="space-y-0.5">
                    {take.validators.map((validator) => (
                      <li key={validator} className="flex items-start justify-between gap-2 rounded px-1 py-1 hover:bg-muted/50">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">
                            {validator}
                            {validator === currentUsername ? ` ${t("editor.validation.you")}` : ""}
                          </span>
                          {/* AQU-2296: when they validated this TAKE, on a
                              second muted line — the same row shape the text
                              list uses, so the two popovers read alike. */}
                          <ValidatedOnLine value={take.validatorDecidedTs?.[validator]} />
                          {/* AQU-2733 (Sam, Nov 27): everyone sees which
                              vote is the app's, under the recorder's name;
                              yours follows your own click at once. */}
                          {(validator === currentUsername
                            ? myVote === "auto"
                            : (take.autoValidators ?? []).includes(validator)) && (
                            <span data-testid={`audio-validation-auto-${take.audioId}`} className="block text-[11px] text-muted-foreground">
                              {t("editor.audioValidation.validatedAutomatically")}
                            </span>
                          )}
                        </span>
                        {validator === currentUsername && autoToGive && (
                          <button
                            type="button"
                            className="shrink-0 rounded px-1 py-0.5 text-[11px] text-green-600 hover:bg-muted/60"
                            onClick={() => {
                              change(take.audioId, true)
                              if (displayed.length === 1) {
                                if (listActionsRef.current) listActionsRef.current.close()
                                else setPopoverOpen(false)
                              }
                            }}
                          >
                            {t("editor.audioValidation.validateItYourself")}
                          </button>
                        )}
                        {/* Withdrawing is NOT gated on `canValidate`. That
                            flag is false for a take you recorded yourself on
                            a project that forbids self-validation — right for
                            casting a vote, wrong for taking one back. The
                            recorder auto-validates a fresh take, so flipping
                            that setting afterwards used to strand the vote
                            with no way to remove it here. The bulk predicate
                            already refuses this gate for the same reason.
                            AQU-2588: it is gated on `canWithdraw`, the role
                            floor for removing a vote, so a Viewer demoted
                            after voting is not offered a press that the
                            server would refuse. */}
                        {/* AQU-2733 (Sam, Nov 30, question 189): the bin shows beside
                            "Validate it yourself" too, so an automatic vote can be
                            removed in one click. */}
                        {validator === currentUsername && !readOnly && take.canWithdraw && (
                          <AppTooltip content={t("editor.validation.removeYours")}>
                            <button
                              type="button"
                              aria-label={t("editor.validation.removeYours")}
                              className="shrink-0 rounded p-0.5 text-muted-foreground/70 transition-colors hover:bg-destructive/10 hover:text-destructive"
                              onClick={() => {
                                change(take.audioId, false)
                                if (displayed.length === 1) {
                                  if (listActionsRef.current) listActionsRef.current.close()
                                  else setPopoverOpen(false)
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
                )}
                {myVote === "none" && take.canValidate && !readOnly && displayed.length > 1 && (
                  <button
                    type="button"
                    className="mt-0.5 rounded px-1 py-0.5 text-[11px] text-green-600 hover:bg-muted/60"
                    onClick={() => change(take.audioId, true)}
                  >
                    {take.pieceOf != null
                      ? t("editor.audioValidation.validateThisPiece")
                      : t("editor.audioValidation.validateThisTake")}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
        {blockedNote && (
          <div data-testid="audio-validation-blocked-note" className="mt-1 border-t border-border px-1 pt-1.5 text-[11px] text-muted-foreground">
            {blockedNote}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )

  // THE SAME HOVER RULE AS TEXT (Sam, 2026-09-23). Until somebody has voted
  // there is no list worth opening, so the hover is a TOOLTIP saying what a
  // click would do — or why it would not. From the first vote on, the hover is
  // the "Audio validated by" list, and the why-not rides at its foot. This used to
  // open the popover on every line, and a popover suppresses the tooltip
  // around it: an untouched line said "Nobody has validated this take" where
  // text said "click to validate", and "you recorded this" was unreachable.
  //
  // THE KEYS ARE LOAD-BEARING. Every line first draws before its audio has
  // loaded, so as the faded "no audio" circle; the take arrives a moment later.
  // Without distinct keys React reuses that tooltip for the real button, and
  // Base UI attaches its hover listeners ONCE, to the element it first saw —
  // the span that has just been thrown away. The real button then never opened
  // its tooltip on hover (found in the browser, 2026-09-23: the button had no
  // mouseenter listener at all). A key makes each shape mount its own.
  //
  // AQU-2260 (Sam, Oct 29): a hover may only NAME an icon-only button. So the
  // hover is kept only where a click validates ("Audio not validated — click
  // to validate"); why a click would NOT opens on that click, in a small note
  // anchored to the check, and shuts on a second one.
  // Slice 3A: where a press opens the pieces' list, the list needs no (i) of
  // its own; the (i) is for lines where a press votes.
  const listInfo = hasVoterInfo && pressVotes ? (
    <button
      ref={listInfoRef}
      type="button"
      data-testid="audio-validation-list-info"
      aria-label={t("common.aboutAria", { name: t("editor.audioValidation.validatedBy") })}
      aria-expanded={popoverOpen}
      onClick={(e) => {
        e.stopPropagation()
        setPopoverOpen((o) => !o)
      }}
      className="inline-flex rounded-sm p-0.5 text-muted-foreground/70 hover:text-foreground"
    >
      <Info className="h-3 w-3" aria-hidden="true" />
    </button>
  ) : null
  // Pieces open their list even before anyone has voted: it is where each
  // one is validated (slice 3A).
  const wrapped = hasVoterInfo || pressOpensPieces
    ? <Fragment key="list">{body}{listInfo}</Fragment>
    : clickable
      ? (
          <AppTooltip key="tooltip" content={tooltip}>
            {renderButton(validateAll)}
          </AppTooltip>
        )
      : (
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
  if (variant === "inline") return wrapped
  return (
    <div data-testid="audio-validation-gutter" className="audio-check flex shrink-0 flex-col items-center pt-1">
      {wrapped}
    </div>
  )
}
