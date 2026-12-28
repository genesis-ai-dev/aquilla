// How a take's transcript compares with the line's text — one answer for the
// transcript card and for the short verdict beside every take in the Recording
// tab (2026-09-29), so the two can never disagree.

import { tokenizeWords } from "@/lib/audio/timings"
import { selectedPieceIds } from "@/lib/sync/cell-audio-read-types"

export type TranscriptVerdict =
  /** Never transcribed. */
  | { kind: "none" }
  /** The words heard are the words written (case and punctuation aside). */
  | { kind: "match" }
  /** They differ, by this many words: added, dropped or changed. */
  | { kind: "differs"; words: number }
  /** They differ, and a person approved the take anyway: their verdict beats
   *  the machine's (Sam, 2026-11-23, AQU-2733), so nothing is flagged. */
  | { kind: "approved"; words: number }
  /** Transcribed against text that has since been shortened — the same
   *  words up to the cut, its word positions running past the text's end —
   *  so it needs transcribing again. */
  | { kind: "stale" }
  /** Transcribed, and the line has no text to compare it with yet. */
  | { kind: "noText" }
  /** Transcribed, and there is nothing it can reliably be compared with: a
   *  heard line that performs one part of a line split across several. */
  | { kind: "unchecked" }

// Letters NFD does not split into a base and a mark.
const UNSPLIT_LETTERS: Record<string, string> = { ø: "o", ł: "l", đ: "d", ħ: "h", ı: "i", ŧ: "t" }
// Apostrophe-like letters (ʼ ʻ ʹ ʾ ʿ) are letters to Unicode, so the
// punctuation rule alone kept them.
const APOSTROPHE_LETTERS = /[\u02B9-\u02BF]/g
// Variation selectors (emoji vs text style) and enclosing marks (1️⃣'s
// keycap) are marks to Unicode, not spelling.
const VARIATION_SELECTORS = /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}\p{Me}]/gu
// A symbol, emoji or punctuation, with any marks riding on it.
const NOT_A_WORD_CHAR = /[^\p{L}\p{M}\p{N}\s]\p{M}*/gu
// Marks left with nothing to sit on once their symbol has gone.
const ORPHAN_MARKS = /(^|\s)\p{M}+/gu

/** One regex per script, built separately: an older Safari that does not
 *  know a script's name throws on it, and that script is simply skipped
 *  rather than taking the whole check down. */
function scriptsPattern(names: readonly string[]): RegExp[] {
  const out: RegExp[] = []
  for (const name of names) {
    try {
      out.push(new RegExp(`\\p{Script=${name}}`, "u"))
    } catch {
      // Unknown to this browser: skip it.
    }
  }
  return out
}

// Scripts whose marks are part of spelling: drop a vowel sign or a tone and
// it is a different word (कम / काम, มา / ม้า, かき / がぎ).
const MARKS_ARE_SPELLING = scriptsPattern([
  "Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada", "Malayalam",
  "Sinhala", "Thai", "Lao", "Tibetan", "Myanmar", "Khmer", "Balinese", "Javanese", "Sundanese",
  "Tai_Tham", "Tai_Viet", "Batak", "Buginese", "Lepcha", "Limbu", "Chakma", "Cham", "New_Tai_Lue",
  "Tagalog", "Hiragana", "Katakana",
])
// Scripts whose marks are pointing, a reading help most text leaves out: a
// stray tanween or dagesh in a transcript says nothing about the word.
const MARKS_ARE_POINTING = scriptsPattern(["Arabic", "Hebrew", "Syriac", "Samaritan", "Mandaic"])

const inScripts = (word: string, scripts: readonly RegExp[]) => scripts.some((re) => re.test(word))

/** Lower-case words with punctuation, symbols and apostrophes dropped — the
 *  transcript card's long-standing "loosely equal" rule, as a word list. With
 *  `keepMarks` false (the default) every combining mark goes too, and the
 *  letters NFD does not split (ø, ł, đ…) lose theirs. */
export function looseWords(text: string, { keepMarks = false }: { keepMarks?: boolean } = {}): string[] {
  let norm = text.toLowerCase().normalize("NFD").replace(VARIATION_SELECTORS, "")
  norm = norm.replace(APOSTROPHE_LETTERS, "").replace(NOT_A_WORD_CHAR, "").replace(ORPHAN_MARKS, "$1")
  if (!keepMarks) norm = norm.replace(/\p{M}+/gu, "").replace(/[øłđħıŧ]/g, (c) => UNSPLIT_LETTERS[c] ?? c)
  norm = norm.normalize("NFC").trim().replace(/\s+/g, " ")
  return norm ? norm.split(" ") : []
}

type MarkedWord = { marked: string; bare: string; hasMarks: boolean }

function markedWords(text: string): MarkedWord[] {
  return looseWords(text, { keepMarks: true }).map((marked) => {
    const bare = looseWords(marked)[0] ?? ""
    return { marked, bare, hasMarks: bare !== marked }
  })
}

/** Is the word heard the word written? Decided word by word: the marks count
 *  when the script spells with them, or when the heard word writes them
 *  (outside the pointed scripts); otherwise both are compared without. */
function sameWord(heard: MarkedWord, written: MarkedWord): boolean {
  if (heard.bare !== written.bare) return false
  const marksCount =
    inScripts(heard.marked, MARKS_ARE_SPELLING) || inScripts(written.marked, MARKS_ARE_SPELLING) ||
    (heard.hasMarks && !inScripts(heard.marked, MARKS_ARE_POINTING))
  return marksCount ? heard.marked === written.marked : true
}

/** How many words the heard text (the transcript) and the written text
 *  differ by. Marks are decided word by word in the alignment (AQU-2733):
 *  "jawa" heard for "jawá" matches while "mà" heard for "má" does not, a
 *  Hindi vowel sign or a Thai tone always counts, an unpointed Arabic,
 *  Hebrew or Syriac transcript matches a pointed verse. Every verdict
 *  (label, row dot, tab dot, the card, auto-open) comes through here. */
export function transcriptWordDifferences(heard: string, written: string): number {
  return wordDifferences(markedWords(heard), markedWords(written), sameWord)
}

/** Has a person approved this take? A split take counts when every piece is
 *  approved. The app's own meaning of approved — a validation vote on the
 *  take (AQU-490) — minus the one vote the app casts by itself: the
 *  recorder's, the moment a take is made (AQU-2733). Counting that one would
 *  silence the check on nearly every recording, and the check is there to
 *  catch a misread verse. The recorder clicking approve on their own take
 *  later does count. */
export function takeApproved(
  takes: ReadonlyArray<{
    validators?: readonly string[] | null
    validatorCount?: number | null
    autoValidators?: readonly string[] | null
  } | null | undefined>,
): boolean {
  return takes.length > 0 && takes.every((t) => {
    const auto = t?.autoValidators ?? []
    return (t?.validators ?? []).some((name) => !auto.includes(name)) || (t?.validatorCount ?? 0) > auto.length
  })
}

type TakeVotes = {
  validators?: readonly string[] | null
  validatorCount?: number | null
  autoValidators?: readonly string[] | null
}

/** The selected take as its own label checks it (CellTakeBlock, TakesStrip):
 *  a split take whole — approved only when every live piece on its track is,
 *  its transcript off whichever piece holds one. The row's dot and the panel's
 *  first tab read this, so they agree with the label on a split take too. */
export function selectedTakeCheck<T extends { word: string; end: number }>(cell: {
  attachments?: Record<string, TakeVotes & {
    pieceOf?: string | null
    slot?: string
    trimStartMs?: number | null
    isDeleted?: boolean
  }> | null
  audioTimings?: Record<string, readonly T[] | undefined> | null
  selectedAudioId?: string | null
}): { approved: boolean; timings: readonly T[] | undefined } {
  const ids = selectedPieceIds(cell.attachments ?? undefined, cell.selectedAudioId)
  const timings = ids.map((id) => cell.audioTimings?.[id]).find((tm) => tm && tm.length > 0)
    ?? (cell.selectedAudioId ? cell.audioTimings?.[cell.selectedAudioId] : undefined)
  return { approved: takeApproved(ids.map((id) => cell.attachments?.[id])), timings }
}

/** Does this verdict ask for a look — the amber label, the row's dot and the
 *  Recording tab's dot all read this, so they can never disagree. */
export function verdictNeedsAttention(verdict: TranscriptVerdict): boolean {
  return verdict.kind === "differs" || verdict.kind === "stale"
}

/** Words to add, drop or change to turn one list into the other. */
export function wordDifferences<T = string>(
  a: readonly T[],
  b: readonly T[],
  same: (x: T, y: T) => boolean = Object.is,
): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (same(a[i - 1], b[j - 1]) ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length]
}

export function transcriptVerdict({
  timings,
  cellText,
  alignedToCellText,
  approved = false,
}: {
  timings: ReadonlyArray<{ word: string; end: number }> | null | undefined
  /** The words the take should say, or null when nothing can say that
   *  (Sam, 2026-09-30: a part of a split line). */
  cellText: string | null
  /** Whether the timings' offsets point into the cell text (the heard words
   *  matched its word count). Worked out from the two when not given. */
  alignedToCellText?: boolean
  /** A person approved the take (`takeApproved`): words that differ are
   *  not flagged. Un-approving brings the flag back. */
  approved?: boolean
}): TranscriptVerdict {
  if (!timings || timings.length === 0) return { kind: "none" }
  if (cellText == null) return { kind: "unchecked" }
  // "2 words differ" from an empty line said the take was wrong when it was
  // the text that was missing.
  if (looseWords(cellText).length === 0) return { kind: "noText" }
  const transcript = timings.map((t) => t.word).join(" ")
  const words = transcriptWordDifferences(transcript, cellText)
  if (words === 0) return { kind: "match" }
  // "Stale" only when the cell lost the tail of the text these offsets were
  // aligned to: a shortened cell, the same words up to the cut (AQU-1211). A
  // corrected transcript can run past the cell without anyone shortening it —
  // that is a wording difference, not a reason to transcribe again.
  const aligned = alignedToCellText ?? tokenizeWords(cellText).length === timings.length
  const lostTheTail = aligned && timings[timings.length - 1].end > cellText.length && transcript.startsWith(cellText)
  if (lostTheTail) return { kind: "stale" }
  return approved ? { kind: "approved", words } : { kind: "differs", words }
}
