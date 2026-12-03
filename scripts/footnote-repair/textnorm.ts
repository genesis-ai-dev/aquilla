// Value normalization for footnote repairs.
// Applied only to a value this repair is about to write. It does not walk
// other cells, and it does not strip a translator's nbsp from text we are not writing.

import { fullUnescape } from "./html-unescape"

/** `&nbsp;` / `&amp;nbsp;` / `&#160;` / `&#xA0;` at any `&amp;` depth. */
export const NBSP_LITERAL = /&(?:amp;)*(?:nbsp|#160|#[xX]0*[aA]0);/g

const SPACE_RUN = / {2,}/g

/**
 * Decode HTML character references fully (`&amp;nbsp;` → U+00A0).
 * Re-exported so repair code has one unescape entry.
 */
export { fullUnescape } from "./html-unescape"

/**
 * What the runner writes, before the app's hash and word count.
 * Literal nbsp entities and U+00A0 become an ASCII space. Runs of 2+ regular
 * spaces collapse to one. Newlines, tabs, and USFM markers stay. Leading and
 * trailing spaces are not trimmed here.
 */
export function normalizeValue(v: string | null | undefined): string {
  if (!v) return v ?? ""
  return v.replace(NBSP_LITERAL, " ").replaceAll("\u00a0", " ").replace(SPACE_RUN, " ")
}

/** Comparison form: full unescape, space-like code points to space, collapse whitespace, trim. */
export function cmp(s: string | null | undefined): string {
  const decoded = fullUnescape(s ?? "")
    .replaceAll("\u00a0", " ")
    .replaceAll("\ufeff", "")
    .replaceAll("\u200b", " ")
  return decoded.replace(/\s+/gu, " ").trim()
}

/** `cmp` with every whitespace character removed. */
export function nows(s: string | null | undefined): string {
  return cmp(s).replace(/\s+/gu, "")
}
