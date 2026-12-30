// AQU-2503 (Sam, Nov 9): THE WINDOW for bringing a hidden line back.
//
// "if it needs to be added back, we need to present the user with choices of
// how to deal with timings/chips around that cell." Drawing 5 of Hidden Lines
// Options: a title naming the line, one sentence saying why there is a
// choice, a radio row per choice — its name and ONE short line saying what it
// does — and Cancel / Show line. The first choice is chosen to start with.
// Escape and Cancel keep the line hidden.
//
// Built from the app's own pieces: the alert dialog, the radio rows of the
// repetition conflict dialog (`ConflictOption`), and the (i) that opens a
// longer explanation in place on a click, never a hover (ui/info-tip). No
// pills, chips or badges.
//
// With ONE way to bring the line back it is a plain confirmation (Sam, Nov
// 10: "it's important that the user sees how it's going to come back and that
// they confirm"): the title, how it comes back and what that does around it —
// at most two short sentences — and Cancel / Show line. No radio button.
//
// It describes the consequences in words, so it works with no timeline on
// screen: "Show cell" is most often pressed in the Text table. What it
// offers, and what each choice says, comes from lib/timeline/show-line.

import { useId, useState } from "react"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { InfoReveal, InfoToggle, useInfoOpen } from "@/components/ui/info-tip"
import { RadioGroup } from "@/components/ui/radio-group"
import { ConflictOption } from "@/components/repetition/RepetitionDialogs"
import { useT } from "@/lib/i18n/I18nProvider"
import { useFormat } from "@/lib/i18n/format"
import type { CellData } from "@/hooks/useCells"
import { parseScriptureReference } from "@/lib/scripture-reference"
import type { ShowChoice, ShowChoiceId, ShowConsequence, ShowLinePlan } from "@/lib/timeline/show-line"

/** What the window calls a line: its number in the text table, or its name
 *  (its label or reference — `markerLineName`'s rule). */
export type ShowLineName = { number: string } | { text: string }

/** `markerLineName`'s rule, kept apart so a sentence can say "line 4" or
 *  "Lines 4 and 5" where the line has only a number. */
export function showLineNameFor(
  cell: Pick<CellData, "cellLabel" | "group" | "globalReferences"> | null | undefined,
  tableNumber: string | null | undefined,
  position: number,
): ShowLineName {
  const label = cell?.cellLabel?.trim()
  if (label) return { text: label }
  const ref = parseScriptureReference(cell?.group) ?? parseScriptureReference(cell?.globalReferences?.[0])
  if (ref?.verse) return { text: `${ref.bookName} ${ref.chapter}:${ref.verse}` }
  return { number: tableNumber || String(position) }
}

type Plan = Extract<ShowLinePlan, { kind: "choose" } | { kind: "over" }>
type T = ReturnType<typeof useT>

const isNumber = (n: ShowLineName): n is { number: string } => "number" in n
/** A line's name at the start of a sentence: "Line 4", or its own name. */
function full(t: T, n: ShowLineName): string {
  return isNumber(n) ? t("editor.row.lineAria", { number: n.number }) : n.text
}

/** One short line: what a choice does. `returning` is the line being brought back. */
export function consequenceText(
  t: T,
  seconds: (sec: number) => string,
  c: ShowConsequence,
  nameOf: (cellId: string) => ShowLineName,
  returning: ShowLineName,
): string {
  switch (c.kind) {
    case "moves": {
      if (c.cellIds.length === 0) return ""
      const later = c.bySec >= 0
      const s = seconds(Math.abs(c.bySec))
      const first = nameOf(c.cellIds[0])
      if (c.cellIds.length === 1) {
        const args = { line: full(t, first), seconds: s }
        return later ? t("editor.showLine.movesOneLater", args) : t("editor.showLine.movesOneEarlier", args)
      }
      const last = nameOf(c.cellIds[c.cellIds.length - 1])
      const two = c.cellIds.length === 2
      // Not every line moves by as much: no one number is said of them, in
      // one sentence (third review, finding 7; fourth review, finding 9).
      if (c.uneven) {
        return isNumber(first) && isNumber(last)
          ? t(two ? "editor.showLine.movesUnevenTwoNumbered" : "editor.showLine.movesUnevenManyNumbered", { first: first.number, last: last.number })
          : t(two ? "editor.showLine.movesUnevenTwo" : "editor.showLine.movesUnevenMany", { first: full(t, first), last: full(t, last) })
      }
      if (isNumber(first) && isNumber(last)) {
        const args = { first: first.number, last: last.number, seconds: s }
        return two
          ? (later ? t("editor.showLine.movesTwoLaterNumbered", args) : t("editor.showLine.movesTwoEarlierNumbered", args))
          : (later ? t("editor.showLine.movesManyLaterNumbered", args) : t("editor.showLine.movesManyEarlierNumbered", args))
      }
      const args = { first: full(t, first), last: full(t, last), seconds: s }
      return two
        ? (later ? t("editor.showLine.movesTwoLater", args) : t("editor.showLine.movesTwoEarlier", args))
        : (later ? t("editor.showLine.movesManyLater", args) : t("editor.showLine.movesManyEarlier", args))
    }
    case "over": {
      const n = nameOf(c.cellId)
      return isNumber(n) ? t("editor.showLine.overNumbered", { number: n.number }) : t("editor.showLine.over", { line: n.text })
    }
    case "marker":
      return t("editor.showLine.marker")
    case "narrows":
      return t("editor.showLine.narrows", { line: full(t, nameOf(c.cellId)), seconds: seconds(c.bySec) })
    case "trims": {
      if (c.cellIds.length !== 1 || c.side === "both") return t("editor.showLine.trimsBoth")
      // Fifth review (Nov 10): both lines named, so no "it" can be misread.
      const line = full(t, nameOf(c.cellIds[0]))
      const end = c.side === "end"
      return isNumber(returning)
        ? t(end ? "editor.showLine.trimsEndNumbered" : "editor.showLine.trimsStartNumbered", { line, number: returning.number })
        : t(end ? "editor.showLine.trimsEnd" : "editor.showLine.trimsStart", { line, returning: returning.text })
    }
    case "shorter": {
      const shorter = t("editor.showLine.shorter", { seconds: seconds(c.toSec), oldSeconds: seconds(c.fromSec) })
      if (!c.over) return shorter
      // Browser pass (Nov 10), 3b: its take keeps its length, so it plays on
      // over the next line's — said, in one short sentence.
      const n = nameOf(c.over.cellId)
      const over = isNumber(n)
        ? t("editor.showLine.shorterTakeOverNumbered", { seconds: seconds(c.over.bySec), number: n.number })
        : t("editor.showLine.shorterTakeOver", { seconds: seconds(c.over.bySec), line: n.text })
      return `${shorter} ${over}`
    }
  }
}

/** With one way: how it comes back, the sentence before what that does around
 *  it. Null for "Bring it back without room", which is never the only way
 *  and whose own line says it whole. */
function comesBackText(t: T, id: ShowChoiceId): string | null {
  switch (id) {
    case "makeRoom": return t("editor.showLine.backWithRoom")
    case "oldTime": return t("editor.showLine.backAtOwnTime")
    case "fit": return t("editor.showLine.backInSpaceLeft")
    case "withoutRoom": return null
  }
}

function choiceLabel(t: T, id: ShowChoiceId): string {
  switch (id) {
    case "makeRoom": return t("editor.showLine.makeRoom")
    case "withoutRoom": return t("editor.showLine.withoutRoom")
    case "oldTime": return t("editor.showLine.oldTime")
    case "fit": return t("editor.showLine.fit")
  }
}

function choiceInfo(t: T, choice: ShowChoice, recorded: boolean): string {
  switch (choice.id) {
    case "makeRoom": return t("editor.showLine.makeRoomInfo")
    case "withoutRoom":
      // Review (Nov 10), finding 4: the next line, having no take, gives up
      // its room — no take turns red.
      if (choice.consequence.kind === "narrows") return t("editor.showLine.withoutRoomNarrowsInfo")
      return recorded ? t("editor.showLine.withoutRoomTakeInfo") : t("editor.showLine.withoutRoomEmptyInfo")
    case "oldTime": return t("editor.showLine.oldTimeInfo")
    case "fit": return t("editor.showLine.fitInfo")
  }
}

function ChoiceRow({ choice, selected, recorded, says }: {
  choice: ShowChoice
  selected: boolean
  recorded: boolean
  says: string
}) {
  const t = useT()
  const [open, toggle] = useInfoOpen()
  const id = useId()
  // The (i) sits beside the row, not inside its label: a click anywhere in
  // the label chooses that row, and opening the explanation must not.
  return (
    <div data-testid={`show-line-choice-${choice.id}`} data-selected={selected ? "true" : undefined}>
      <div className="flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <ConflictOption value={choice.id} selected={selected}>
            <span className="text-sm font-medium">{choiceLabel(t, choice.id)}</span>
            <span data-testid={`show-line-choice-${choice.id}-says`} className="text-xs text-muted-foreground">{says}</span>
          </ConflictOption>
        </div>
        <span className="pt-2 pe-1">
          <InfoToggle open={open} onToggle={toggle} label={t("editor.showLine.infoAria")} controls={id} testId={`show-line-choice-${choice.id}-info`} />
        </span>
      </div>
      <InfoReveal open={open} id={id} testId={`show-line-choice-${choice.id}-info-text`} className="ps-8 pe-2 text-xs leading-snug text-muted-foreground">
        {choiceInfo(t, choice, recorded)}
      </InfoReveal>
    </div>
  )
}

export function ShowLineDialog({ plan, name, nameOf, changed = false, initialChoice, onShow, onCancel }: {
  plan: Plan
  /** Review (Nov 10), finding 10: the plan changed while the window was open
   *  (a collaborator moved something); this is the new situation. */
  changed?: boolean
  /** Question 33 (d), Sam's pick: the choice the person had made, when the
   *  window asks again. It starts on it while it is still offered, else on
   *  the first choice. */
  initialChoice?: ShowChoiceId | null
  /** The line being brought back. */
  name: ShowLineName
  nameOf(cellId: string): ShowLineName
  /** Show it, this way (null: it comes back over a line). */
  onShow(choice: ShowChoiceId | null): void
  /** Keep it hidden: Cancel, Escape, or a click outside. */
  onCancel(): void
}) {
  const t = useT()
  const fmt = useFormat()
  const seconds = (sec: number) => fmt.isolate(fmt.number(sec, { minimumFractionDigits: 1, maximumFractionDigits: 1 }))
  const [pick, setPick] = useState<string>(
    plan.kind !== "choose" ? "" : (plan.choices.find((c) => c.id === initialChoice) ?? plan.choices[0]).id,
  )
  const title = isNumber(name) ? t("editor.showLine.titleNumbered", { number: name.number }) : t("editor.showLine.title", { line: name.text })
  // One way: the confirmation — how it comes back, then what that does.
  const only = plan.kind === "choose" && plan.choices.length === 1 ? plan.choices[0] : null
  let why: string
  if (plan.kind === "over") {
    const n = nameOf(plan.cellId)
    why = isNumber(n) ? t("editor.showLine.comesBackOverNumbered", { number: n.number }) : t("editor.showLine.comesBackOver", { line: n.text })
  } else if (only) {
    why = [comesBackText(t, only.id), consequenceText(t, seconds, only.consequence, nameOf, name)].filter(Boolean).join(" ")
  } else if (plan.reason.kind === "closedUp") {
    why = t("editor.showLine.closedUp")
  } else {
    why = plan.reason.cellIds.length === 1
      ? t("editor.showLine.across", { line: full(t, nameOf(plan.reason.cellIds[0])) })
      : t("editor.showLine.acrossMany")
  }
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) onCancel() }}>
      <AlertDialogContent data-testid="show-line-dialog" className="sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription data-testid="show-line-why">{why}</AlertDialogDescription>
        </AlertDialogHeader>
        {changed && (
          <p data-testid="show-line-changed" className="text-sm font-medium">{t("editor.showLine.changed")}</p>
        )}
        {plan.kind === "choose" && !only && (
          <RadioGroup value={pick} onValueChange={(value) => setPick(String(value))} className="gap-1">
            {plan.choices.map((choice) => (
              <ChoiceRow
                key={choice.id}
                choice={choice}
                selected={pick === choice.id}
                recorded={plan.recorded}
                says={consequenceText(t, seconds, choice.consequence, nameOf, name)}
              />
            ))}
          </RadioGroup>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel data-testid="show-line-cancel">{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            data-testid="show-line-confirm"
            onClick={() => onShow(plan.kind === "choose" ? (pick as ShowChoiceId) : null)}
          >
            {t("editor.showLine.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
