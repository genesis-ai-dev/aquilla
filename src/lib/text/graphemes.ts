/**
 * User-perceived letters (grapheme clusters) for anything that cuts text by
 * length. A JS string index can fall between a letter and its vowel sign, tone
 * mark or surrogate half, which shows a different or broken letter in Hindi,
 * Thai, Burmese, vocalised Arabic and emoji.
 *
 * For words, use `segmentWords` in `lib/forecast/forecast-tokenize.ts`.
 */

let cachedSegmenter: Intl.Segmenter | null | undefined

function getSegmenter(): Intl.Segmenter | null {
  if (cachedSegmenter === undefined) {
    cachedSegmenter =
      typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
        ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
        : null
  }
  return cachedSegmenter
}

/**
 * Split `text` into grapheme clusters. Without Intl.Segmenter: code points,
 * with a mark or joiner kept on the letter before it.
 */
export function segmentGraphemes(text: string): string[] {
  const segmenter = getSegmenter()
  if (segmenter) return Array.from(segmenter.segment(text), (s) => s.segment)
  const out: string[] = []
  for (const ch of text) {
    if (out.length > 0 && /[\p{M}\u200C\u200D]/u.test(ch)) out[out.length - 1] += ch
    else out.push(ch)
  }
  return out
}

/** How far past the cut to look, so the letter at the cut is seen whole. */
const LOOKAHEAD = 32

/**
 * The start of `text`, at most `max` UTF-16 units long, never ending inside a
 * letter. Same result as `text.slice(0, max)` for plain Latin text.
 */
export function sliceGraphemes(text: string, max: number): string {
  if (text.length <= max) return text
  let end = 0
  for (const g of segmentGraphemes(text.slice(0, max + LOOKAHEAD))) {
    if (end + g.length > max) break
    end += g.length
  }
  return text.slice(0, end)
}

/** Thai and Lao vowels that are written before the consonant they follow. */
const LEADING_VOWELS = /^[เแโใไເແໂໃໄ]+/u
/** Signs that join a consonant to the next one (Indic virama, Burmese stacker). */
const JOINS_NEXT = /[\u094D\u09CD\u0A4D\u1039]\u200D?$/u

/** The letters of a name with a leading Thai/Lao vowel dropped and conjuncts whole. */
export function nameLetters(name: string): string[] {
  const out: string[] = []
  for (const g of segmentGraphemes(name.trim().replace(LEADING_VOWELS, ""))) {
    // Older ICU versions split प्रि after the virama; newer ones do not.
    if (out.length > 0 && JOINS_NEXT.test(out[out.length - 1])) out[out.length - 1] += g
    else out.push(g)
  }
  return out
}
