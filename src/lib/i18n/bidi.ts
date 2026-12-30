/**
 * Bidi isolation for right-to-left interface languages (AQU-3025).
 *
 * A Latin or numeric value dropped into an Arabic or Urdu sentence is reordered
 * by the bidi algorithm when it starts with a digit or ends in punctuation:
 * `01_GEN.usfm`, `1 John`, `12.4 / 40.0 MB (31%)`. Wrapping it in U+2068 …
 * U+2069 keeps it in one piece and stops it moving its neighbours.
 *
 * `translate()`, `<RichMessage>` and the byte-size formatters do this
 * themselves, so call sites need not. The marks are invisible but they are real
 * characters: text that leaves the screen (clipboard, file names, exported
 * documents, prompts, values sent to the server) goes through
 * `stripBidiIsolates` first.
 */

import { directionFor } from "./locales"

/** Unicode "First Strong Isolate" — opens an isolated bidi run. */
export const BIDI_FSI = "\u2068"
/** Unicode "Pop Directional Isolate" — closes the isolated bidi run. */
export const BIDI_PDI = "\u2069"

/**
 * Wrap a formatted number, ratio, or other Latin/neutral token in FSI/PDI
 * isolates so embedding it inside RTL text doesn't let the bidi algorithm
 * reorder it. Apply this at the call site, around the *whole* token
 * (`"2/4"`, `"12%"`, `"40.0 MB"`) — not around the sentence it sits in.
 */
export function bidiIsolate(value: string | number): string {
  return `${BIDI_FSI}${value}${BIDI_PDI}`
}

/** One number, grouped or not: a single run that never reorders. */
const PLAIN_NUMBER = /^\p{Nd}+(?:[.,٫٬\u00a0\u202f]\p{Nd}+)*$/u

/** `bidiIsolate`, only when `locale` is right to left and `value` needs it. */
export function isolateFor(locale: string, value: string | number): string {
  const text = String(value)
  if (directionFor(locale) !== "rtl" || text === "" || PLAIN_NUMBER.test(text)) return text
  // Already one isolate, from `bidiIsolate` or a formatter.
  if (text.startsWith(BIDI_FSI) && text.indexOf(BIDI_PDI) === text.length - 1) return text
  return bidiIsolate(text)
}

/** Take the isolates back out of text that is about to leave the screen. */
export function stripBidiIsolates(text: string): string {
  return text.replace(/[\u2068\u2069]/g, "")
}
