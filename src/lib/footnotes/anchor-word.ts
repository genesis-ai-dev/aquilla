import { isSpaceless, segmentWords } from "@/lib/forecast/forecast-tokenize"

const FOOTNOTE_ANCHOR_RE = /\\f\s+[^\s\\]+[\s\S]*?\\f\*/g

// Letters and digits with their vowel signs, tone marks and joiners.
const LAST_WORD_RE =
  /([\p{L}\p{N}](?:[\p{L}\p{M}\p{N}'’-]|\u200C|\u200D)*)[^\p{L}\p{M}\p{N}]*$/u

/** The last word a reader sees in `value`, ignoring footnotes and USFM markers. */
export function lastVisibleWordBeforeFootnote(value: string): string {
  const visible = value
    .replace(FOOTNOTE_ANCHOR_RE, "")
    .replace(/\\[a-z0-9*]+/gi, " ")
    .trim()
  const word = visible.match(LAST_WORD_RE)?.[1] ?? ""
  // Thai, Burmese and the like write a whole phrase with no spaces.
  if (Array.from(word).some(isSpaceless)) return segmentWords(visible).at(-1)?.surface ?? word
  return word
}
