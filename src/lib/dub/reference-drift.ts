// What a reference's card says when the reference has moved on since this
// file was pulled and paired (Sam, Dec 11). Pulling and pairing stay manual;
// the card only announces the drift and offers the existing action:
//   - "N lines changed in {file} since your pull" → Pull again: the lines
//     whose pulled text is no longer what their reference lines say (the
//     per-line "subtitle changed" rule, `subtitleChangedSincePull`), counting
//     only those still untouched, since those are what Pull again refills;
//   - "N lines not paired" → Re-pair: pairings the auto-pairing would make
//     where a line has no pair now (a line the reference gained, or one whose
//     partner it lost). Re-pair from the card writes exactly these, so the
//     count and the action never disagree, and it never unpairs anything.
//
// Pure.

import { linkedTextFor, pullAgainKind, subtitleChangedSincePull, type PullDubLine, type PullSubtitleLine } from "./pull-linked-text"
import type { CueLinkPlan } from "@/lib/timeline/cue-links"

export interface ChangedSincePullArgs {
  /** The open file's lines that have a pull record (others never count). */
  lines: readonly PullDubLine[]
  pulled: ReadonlyMap<string, string>
  textForCue: ReadonlyMap<string, readonly string[]>
  subtitles: ReadonlyMap<string, PullSubtitleLine>
  /** Only lines that still hold exactly what was pulled (what a card's Pull
   *  again refills without asking). */
  untouchedOnly?: boolean
}

/** The lines whose reference text changed since they were pulled, in order. */
export function linesChangedSincePull({ lines, pulled, textForCue, subtitles, untouchedOnly }: ChangedSincePullArgs): string[] {
  const out: string[] = []
  for (const line of lines) {
    if (untouchedOnly && pullAgainKind({ text: line.translated, pulled: pulled.get(line.id) }) !== "untouched") continue
    if (subtitleChangedSincePull({
      text: line.translated,
      pulled: pulled.get(line.id),
      linkedNow: linkedTextFor(line.id, textForCue, subtitles),
    })) out.push(line.id)
  }
  return out
}

const key = (textCellId: string, cueCellId: string) => `${textCellId} ${cueCellId}`

/**
 * The pairings `wanted` (autoPairs) would add where one of the two lines has
 * no pair now. A line paired by hand elsewhere keeps its pair: nothing here is
 * ever unpaired.
 */
export function newPairsForUnpaired(
  wanted: readonly CueLinkPlan[],
  current: readonly { fromCellId: string; toCellId: string }[],
): CueLinkPlan[] {
  const textPaired = new Set(current.map((l) => l.fromCellId))
  const cuePaired = new Set(current.map((l) => l.toCellId))
  const held = new Set(current.map((l) => key(l.fromCellId, l.toCellId)))
  return wanted.filter((p) =>
    !held.has(key(p.textCellId, p.cueCellId)) && (!textPaired.has(p.textCellId) || !cuePaired.has(p.cueCellId)))
}
