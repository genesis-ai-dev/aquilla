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

const COMBINING_MARK = /\p{M}/u

/** Lower-case words with punctuation and apostrophes dropped — the transcript
 *  card's long-standing "loosely equal" rule, as a word list. With
 *  `keepMarks` false (the default) every combining mark goes too, and the
 *  letters NFD does not split (ø, ł, đ…) lose theirs. */
export function looseWords(text: string, { keepMarks = false }: { keepMarks?: boolean } = {}): string[] {
  let norm = text.toLowerCase().normalize("NFD")
  if (!keepMarks) norm = norm.replace(/\p{M}+/gu, "").replace(/[øłđħıŧ]/g, (c) => UNSPLIT_LETTERS[c] ?? c)
  norm = norm
    .replace(APOSTROPHE_LETTERS, "")
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, "")
    .normalize("NFC")
    .trim()
    .replace(/\s+/g, " ")
  return norm ? norm.split(" ") : []
}

/** How many words the heard text (the transcript) and the written text
 *  differ by. One rule for every script (AQU-2733): marks count only when the
 *  transcript writes them. A transcript with any combining mark — Hindi's
 *  vowel signs, Thai's tones, Vietnamese tones — is compared with marks kept
 *  on both sides, so कम and काम differ. A transcript with no marks at all is
 *  compared with every mark dropped from both: "jawa" heard for "jawá", an
 *  unpointed Arabic, Hebrew or Syriac transcript of a pointed verse. Every
 *  verdict (label, row dot, tab dot, the card) comes through here. */
export function transcriptWordDifferences(heard: string, written: string): number {
  const keepMarks = COMBINING_MARK.test(heard.normalize("NFD"))
  return wordDifferences(looseWords(heard, { keepMarks }), looseWords(written, { keepMarks }))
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
export function wordDifferences(a: readonly string[], b: readonly string[]): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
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
