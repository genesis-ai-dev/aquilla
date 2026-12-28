// Volume-analysis word counting (Matecat-parity run).
//
// Rules per Matecat's public documentation
// (https://guides.matecat.com/volume-analysis-page):
//   - space-delimited scripts count words;
//   - CJK text counts characters instead;
//   - Thai, Lao, Khmer and Burmese, also written without spaces, count the
//     words Intl.Segmenter finds (Matecat's page does not mention them);
//   - URLs and numbers count as ONE word each;
//   - Unicode punctuation does not count.

import { isSpaceless, segmentWords } from "@/lib/forecast/forecast-tokenize"

const URL_RE = /(?:https?:\/\/|www\.)[^\s]+/gu
// Han, Hiragana, Katakana, Hangul — scripts counted per-character.
const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu

/** Count payable-analysis words for one segment of text. */
export function countWords(text: string): number {
  if (!text.trim()) return 0
  let count = 0
  // URLs count once each, then leave the token stream.
  const withoutUrls = text.replace(URL_RE, () => {
    count += 1
    return " "
  })
  // CJK characters count individually, then leave the token stream.
  const withoutCjk = withoutUrls.replace(CJK_RE, () => {
    count += 1
    return " "
  })
  for (const token of withoutCjk.split(/\s+/)) {
    // Strip Unicode punctuation/symbols; whatever remains (letters, digits,
    // marks) makes the token one word — so "1,000" or "café" count 1 and a
    // bare "—" counts 0.
    const stripped = token.replace(/[\p{P}\p{S}]+/gu, "")
    if (stripped.length > 0) count += hasSpaceless(stripped) ? segmentWords(stripped).length : 1
  }
  return count
}

function hasSpaceless(text: string): boolean {
  return Array.from(text).some((ch) => isSpaceless(ch))
}

/**
 * Words to SHOW for a stretch of text. The same as splitting on spaces, which
 * is how the word allowance is metered, except that text written without
 * spaces is counted by its words (or characters, for Chinese and Japanese)
 * rather than as one word per phrase. Never use it to charge or to gate.
 */
export function countWordsForDisplay(text: string): number {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .reduce((n, token) => n + (hasSpaceless(token) ? Math.max(1, countWords(token)) : 1), 0)
}

export interface FileWordCount {
  fileId: string
  segments: number
  words: number
}

/** Aggregate raw word counts per file and total (volume-analysis shape). */
export function countProjectWords(
  files: { fileId: string; segments: { source: string }[] }[],
): { files: FileWordCount[]; totalSegments: number; totalWords: number } {
  const perFile = files.map((f) => ({
    fileId: f.fileId,
    segments: f.segments.length,
    words: f.segments.reduce((sum, s) => sum + countWords(s.source), 0),
  }))
  return {
    files: perFile,
    totalSegments: perFile.reduce((a, f) => a + f.segments, 0),
    totalWords: perFile.reduce((a, f) => a + f.words, 0),
  }
}
