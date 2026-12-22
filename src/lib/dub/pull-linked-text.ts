// Pull linked text: fill a Dub file's empty lines with the translation of the
// subtitles each line is linked to. (COMEANDSEE slice 1, board 80; Q95)
//
// Pure. The rules, all from board 80 and question 95:
//   - Only EMPTY lines are filled. A line with any text of its own is left
//     exactly as it is (E), whoever typed it.
//   - The text is the linked subtitles' translations JOINED IN FILM ORDER by
//     `joinCueText` — the very string the recorder already shows a performer
//     for this heard line, so what is pulled and what is read never differ.
//     A joined line (693 ← 682 + 683 + 684) gets all three (G); a subtitle
//     split over two heard lines (700 → 706, 707) is pulled whole into both,
//     to be trimmed by a person (F).
//   - A line with no linked subtitle stays empty to type (H, a background
//     cue). A line whose subtitles have no translation yet in this language
//     also stays empty, and is counted apart so the window can say why.
//   - One way: the plan writes only the Dub's own lines (J).
//   - Pulled text is ordinary text (Q95): nothing here marks or counts it.

import { joinCueText } from "@/lib/audio/linked-takes"

export interface PullDubLine {
  id: string
  /** The line's own text in the open language ("" when empty). */
  translated: string
}

export interface PullSubtitleLine {
  id: string
  /** The subtitle's translation in the same language. */
  translated: string
  startTime?: number
}

export interface PlanPullArgs {
  /** The Dub lines in scope: one, the selected ones, or the whole file. */
  lines: readonly PullDubLine[]
  /** Heard line id → the subtitle lines it performs (`CueLinkIndex.textForCue`). */
  textForCue: ReadonlyMap<string, readonly string[]>
  /** The Subtitles file's lines, by id, with their translation in this language. */
  subtitles: ReadonlyMap<string, PullSubtitleLine>
}

export interface PullFill {
  cellId: string
  text: string
}

export interface PullPlan {
  /** Empty lines that will be filled, in the order given. */
  fills: PullFill[]
  /** Lines with text of their own, left as they are. */
  keptOwnText: number
  /** Lines linked to no subtitle (background speech): stay empty. */
  noLink: number
  /** Lines linked to subtitles that have no translation yet: stay empty. */
  linkedNotTranslated: number
}

/** The text a Dub line would be given: its linked subtitles, joined in film order. "" when none. */
export function linkedTextFor(
  lineId: string,
  textForCue: ReadonlyMap<string, readonly string[]>,
  subtitles: ReadonlyMap<string, PullSubtitleLine>,
): string {
  const ids = textForCue.get(lineId)
  if (!ids || ids.length === 0) return ""
  return joinCueText(ids, subtitles).text
}

export function planPull({ lines, textForCue, subtitles }: PlanPullArgs): PullPlan {
  const plan: PullPlan = { fills: [], keptOwnText: 0, noLink: 0, linkedNotTranslated: 0 }
  for (const line of lines) {
    if (line.translated.trim() !== "") {
      plan.keptOwnText++
      continue
    }
    const ids = textForCue.get(line.id)
    if (!ids || ids.length === 0) {
      plan.noLink++
      continue
    }
    const text = joinCueText(ids, subtitles).text
    if (text === "") {
      plan.linkedNotTranslated++
      continue
    }
    plan.fills.push({ cellId: line.id, text })
  }
  return plan
}

/**
 * Whether a line still holds exactly what a pull would give it — the board's
 * "pulled from 207 · Subtitles" mark. Read from the text itself, so it needs no
 * record: once someone trims or retypes the line, the mark goes.
 */
export function holdsLinkedText(
  line: PullDubLine,
  textForCue: ReadonlyMap<string, readonly string[]>,
  subtitles: ReadonlyMap<string, PullSubtitleLine>,
): boolean {
  const own = line.translated.trim()
  if (own === "") return false
  return own === linkedTextFor(line.id, textForCue, subtitles).trim()
}

// ── COMEANDSEE slice 2 (board 80 I / I2): "subtitle changed · Pull again" ──
//
// A pull leaves a record on the line: the exact text it put there
// (`cells.pulled_text`, read back as `pulledText`). Three strings decide
// everything, compared trimmed like the mark above:
//   - the line's text now,
//   - the record (what the last pull put there; none when never pulled or
//     emptied since),
//   - the linked subtitles' text now (`linkedTextFor`).
// The subtitle changed when the record differs from the subtitles now. Whether
// the line is "yours" is whether it differs from the record. The line is never
// overwritten by the mark; "Pull again" refills an untouched line, and asks
// first on a line you edited.

export interface PulledLineState {
  /** The line's own text now. */
  text: string
  /** What the last pull put on the line; null/undefined when there is no record. */
  pulled: string | null | undefined
  /** The linked subtitles' text now ("" when none or not translated). */
  linkedNow: string
}

/**
 * Board 80 I: show "subtitle changed · Pull again" on this line. Only a
 * non-empty line with a record, whose subtitles now hold different text than
 * was pulled, and something to pull again (the subtitles have text, and it is
 * not already what the line holds).
 */
export function subtitleChangedSincePull({ text, pulled, linkedNow }: PulledLineState): boolean {
  const own = text.trim()
  if (own === "" || pulled == null) return false
  const record = pulled.trim()
  const now = linkedNow.trim()
  if (record === "" || now === "") return false
  return record !== now && own !== now
}

/**
 * Board 80 I / I2: what "Pull again" does on this line — refill it at once
 * ("untouched": it still holds exactly what was pulled), or ask first
 * ("edited": someone changed it since the pull).
 */
export function pullAgainKind({ text, pulled }: Pick<PulledLineState, "text" | "pulled">): "untouched" | "edited" {
  return pulled != null && text.trim() === pulled.trim() ? "untouched" : "edited"
}
