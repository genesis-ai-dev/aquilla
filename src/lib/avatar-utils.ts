import { nameLetters } from "./text/graphemes"

/**
 * Letters of a script with no capitals, other than Chinese, Japanese and
 * Korean. Two of these side by side join up or read as a short word, so such
 * a name gets one letter.
 */
const SINGLE_LETTER_SCRIPT =
  /^(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])\p{Lo}/u

/** Two-letter identity glyph: first+last initial, or first two letters of a single word. */
export function initialsFromName(name: string): string {
  const t = name.trim()
  if (!t) return "?"
  const parts = t.split(/\s+/)
  const letters = nameLetters(parts[0])
  const first = letters[0] ?? "?"
  const second = (parts.length === 1 ? letters[1] : nameLetters(parts[parts.length - 1])[0]) ?? ""
  if (SINGLE_LETTER_SCRIPT.test(first) || SINGLE_LETTER_SCRIPT.test(second)) return first.toUpperCase()
  return (first + second).toUpperCase()
}

/** The first letter of a name, as written, for a one-letter avatar. */
export function firstLetterOfName(name: string): string {
  return nameLetters(name)[0] ?? ""
}

export function colorFromName(name: string): string {
  // Hash the full display name (trimmed) so a single-initial glyph and a
  // two-letter glyph for the same team always share one color.
  const t = name.trim()
  let h = 0
  for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0
  return `hsl(${Math.abs(h) % 360}, 55%, 45%)`
}
