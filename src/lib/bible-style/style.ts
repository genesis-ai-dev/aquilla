// AQU-1138 — the Bible stylesheet: the typographic decisions an organization or
// a project can make about how its Bibles are typeset, and the CSS that puts
// them on an exported page.
//
// The objection this answers is "you can't typeset like Paratext". Paratext's
// Publishing Assistant lets a publisher say, once, what their Bibles look like
// — typeface, size, leading, measure, how verse numbers are set, poetry indent,
// the colour of the words of Jesus — and have every book come out that way.
// This module is that house style, in the two scopes the request named: an
// **organization** default that every project inherits, and a **project**
// override for the one project that differs (the same rule as the org's
// validation counts and media defaults — see src/hooks/project-settings-overlay.ts).
//
// Three properties hold this module together, and the tests pin all three:
//
//  1. **A style only ever says how it DIFFERS from the built-in page.**
//     `bibleStyleCss` emits nothing for an absent key and nothing for a value
//     that already matches the exporter's own typography, so a project with no
//     house style — or one that only restates the default — exports exactly the
//     bytes it exported before this existed. Nobody's page changes until
//     somebody chooses a change.
//  2. **A stylesheet cannot alter the page's structure or escape its style
//     block.** Every value is either a key from a closed catalogue (typefaces),
//     a hex colour matched against a pattern, or a finite number clamped into a
//     documented range. There is no path from a stored style to arbitrary CSS,
//     let alone to markup — so a style saved by one member cannot rewrite the
//     page another member exports.
//  3. **Resolution is per field, not per object.** An org that sets a typeface
//     and a project that sets a measure give a page with both. A project does
//     not have to restate the house style to change one thing about it.
//
// Colours are deliberately absolute: a publisher's ink is not a theme, so a
// style that sets one opts that token out of the page's dark-mode block (the
// emitted `:root` follows the exporter's `prefers-color-scheme` rule and wins
// in both schemes). A style that sets no colour leaves dark mode alone.

/** The typefaces a Bible can be set in. A closed catalogue, not a free-text
 *  family: these are the faces Bible publishers actually typeset in (SIL's
 *  Gentium and Charis, Noto, a Times fallback), each stack ending in a generic
 *  family so a reader without the font still gets the right kind of face. */
export type BibleFontKey = "gentium" | "charis" | "doulos" | "noto-serif" | "noto-sans" | "times" | "system-sans"

const FONT_STACKS: Record<BibleFontKey, string> = {
  gentium: `"Gentium Plus","Gentium Book Plus",Gentium,"Noto Serif",Georgia,serif`,
  charis: `"Charis SIL","Charis SIL Compact",Charis,"Noto Serif",Georgia,serif`,
  doulos: `"Doulos SIL",Doulos,"Charis SIL","Noto Serif",Georgia,serif`,
  "noto-serif": `"Noto Serif",Georgia,"Times New Roman",serif`,
  "noto-sans": `"Noto Sans","Helvetica Neue",Arial,sans-serif`,
  times: `"Times New Roman",Times,Georgia,serif`,
  "system-sans": `system-ui,-apple-system,"Segoe UI",Roboto,sans-serif`,
}

/** How verse numbers are set. `superscript` is the exported page's own way. */
export type VerseNumberStyle = "superscript" | "inline" | "hidden"

/**
 * One scope's Bible stylesheet. Every key is optional and an absent key means
 * "inherit" — from the organization at project scope, and from the exported
 * page's own typography at organization scope. There is no `null`: clearing a
 * choice deletes the key, so "inherit" and "explicitly the default" never
 * become two different stored states.
 */
export interface BibleStyle {
  /** Typeface for scripture text. */
  bodyFont?: BibleFontKey
  /** Typeface for the book title, chapter titles and section headings. Absent
   *  leaves headings in the body face, which is what the page does today. */
  headingFont?: BibleFontKey
  /** Body text size in rem. Clamped to 0.75–2. */
  bodySize?: number
  /** Leading — line height as a multiple of the text size. Clamped to 1.1–2.4. */
  leading?: number
  /** Measure — the text column's width in rem. Clamped to 20–80. */
  measure?: number
  /** The indent step poetry lines, indented paragraphs and lists are set by, in
   *  rem; level N indents N steps. Clamped to 0.25–4. */
  indentStep?: number
  /** How verse numbers are set. */
  verseNumbers?: VerseNumberStyle
  /** Justify body paragraphs (with hyphenation), as a printed Bible is set. */
  justify?: boolean
  /** Ink colour for body text, as `#rgb` or `#rrggbb`. */
  textColor?: string
  /** Paper colour, as `#rgb` or `#rrggbb`. */
  pageColor?: string
  /** The colour the words of Jesus (`\wj`) are set in — "red letter", as
   *  `#rgb` or `#rrggbb`. */
  redLetter?: string
}

/** The page's own typography, so a style that restates it emits nothing. These
 *  mirror the exporter's CSS (src/lib/export/exporters/html.ts) — the one thing
 *  in this module that has to be kept in step with it. */
const PAGE_DEFAULTS = {
  bodySize: 1.0625,
  leading: 1.7,
  measure: 42,
  indentStep: 1.25,
  verseNumbers: "superscript" as VerseNumberStyle,
} as const

const LIMITS = {
  bodySize: { min: 0.75, max: 2 },
  leading: { min: 1.1, max: 2.4 },
  measure: { min: 20, max: 80 },
  indentStep: { min: 0.25, max: 4 },
} as const

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/

const VERSE_NUMBER_STYLES: readonly VerseNumberStyle[] = ["superscript", "inline", "hidden"]

function cleanNumber(value: unknown, limit: { min: number; max: number }): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined
  return Math.min(limit.max, Math.max(limit.min, value))
}

function cleanFont(value: unknown): BibleFontKey | undefined {
  return typeof value === "string" && value in FONT_STACKS ? (value as BibleFontKey) : undefined
}

function cleanColor(value: unknown): string | undefined {
  return typeof value === "string" && HEX_COLOR.test(value) ? value.toLowerCase() : undefined
}

/**
 * Everything this module trusts, in one place: a stored style — which may be
 * JSON a client or an older version of the app wrote — reduced to the keys and
 * values this module understands. An unrecognized typeface, a colour that is
 * not a hex colour, a size that is not a finite number: dropped. A number
 * outside its range is clamped rather than dropped, so an over-eager setting
 * still leaves a legible page.
 */
export function sanitizeBibleStyle(style: BibleStyle | null | undefined): BibleStyle {
  if (!style || typeof style !== "object") return {}
  const clean: BibleStyle = {}
  const bodyFont = cleanFont(style.bodyFont)
  if (bodyFont) clean.bodyFont = bodyFont
  const headingFont = cleanFont(style.headingFont)
  if (headingFont) clean.headingFont = headingFont
  const bodySize = cleanNumber(style.bodySize, LIMITS.bodySize)
  if (bodySize !== undefined) clean.bodySize = bodySize
  const leading = cleanNumber(style.leading, LIMITS.leading)
  if (leading !== undefined) clean.leading = leading
  const measure = cleanNumber(style.measure, LIMITS.measure)
  if (measure !== undefined) clean.measure = measure
  const indentStep = cleanNumber(style.indentStep, LIMITS.indentStep)
  if (indentStep !== undefined) clean.indentStep = indentStep
  if (typeof style.verseNumbers === "string" && VERSE_NUMBER_STYLES.includes(style.verseNumbers)) {
    clean.verseNumbers = style.verseNumbers
  }
  if (typeof style.justify === "boolean") clean.justify = style.justify
  const textColor = cleanColor(style.textColor)
  if (textColor) clean.textColor = textColor
  const pageColor = cleanColor(style.pageColor)
  if (pageColor) clean.pageColor = pageColor
  const redLetter = cleanColor(style.redLetter)
  if (redLetter) clean.redLetter = redLetter
  return clean
}

/**
 * The style in force for a project: the organization's house style with the
 * project's own choices laid over it, **field by field**. A project that sets
 * one key keeps the org's answer to every other, and a project that sets none
 * is the org's style exactly. Both scopes are sanitized on the way through, so
 * a bad value stored at either scope cannot reach a page.
 */
export function resolveBibleStyle(
  orgStyle: BibleStyle | null | undefined,
  projectStyle?: BibleStyle | null,
): BibleStyle {
  return { ...sanitizeBibleStyle(orgStyle), ...sanitizeBibleStyle(projectStyle) }
}

/** `1.25` → "1.25rem", `2.5` → "2.5rem"; no trailing zeros, no float dust. */
function rem(value: number): string {
  return `${Number(value.toFixed(4))}rem`
}

/**
 * The style as CSS, to be appended after the exported page's own stylesheet —
 * **only the rules that differ from it**. An empty style, or one that restates
 * the page's own typography, is the empty string, and the page is byte-for-byte
 * the page it was before any of this existed.
 */
export function bibleStyleCss(style: BibleStyle | null | undefined): string {
  const s = sanitizeBibleStyle(style)
  const rules: string[] = []

  const bodyDecls: string[] = []
  if (s.bodyFont) bodyDecls.push(`font-family:${FONT_STACKS[s.bodyFont]}`)
  if (s.bodySize !== undefined && s.bodySize !== PAGE_DEFAULTS.bodySize) bodyDecls.push(`font-size:${rem(s.bodySize)}`)
  if (s.leading !== undefined && s.leading !== PAGE_DEFAULTS.leading) {
    bodyDecls.push(`line-height:${Number(s.leading.toFixed(4))}`)
  }
  if (bodyDecls.length > 0) rules.push(`body{${bodyDecls.join(";")}}`)

  if (s.headingFont) {
    rules.push(
      `.book-title,.chapter-title,.chapter-label,.section-heading,.major-heading,.intro-heading{font-family:${FONT_STACKS[s.headingFont]}}`,
    )
  }

  if (s.measure !== undefined && s.measure !== PAGE_DEFAULTS.measure) {
    rules.push(`main{max-width:${rem(s.measure)}}`)
  }

  if (s.indentStep !== undefined && s.indentStep !== PAGE_DEFAULTS.indentStep) {
    const step = s.indentStep
    for (const level of [1, 2, 3, 4]) {
      rules.push(`.para-indent-${level},.list-${level},.poetry-${level}{padding-left:${rem(step * level)}}`)
    }
    rules.push(`.para-inset{padding-left:${rem(step)};padding-right:${rem(step)}}`)
    rules.push(`.para-hanging{text-indent:-${rem(step)}}`)
  }

  if (s.verseNumbers === "hidden") rules.push(`.verse-number{display:none}`)
  else if (s.verseNumbers === "inline") {
    // Run-in numbers: text size, on the baseline, still bold enough to find.
    rules.push(`.verse-number{font-size:inherit;line-height:inherit;vertical-align:baseline}`)
  }

  if (s.justify === true) rules.push(`.verse,.text,.para{text-align:justify;hyphens:auto}`)

  // A chosen colour is the house ink, not a theme, so these come after the
  // page's dark-mode block and hold in both schemes.
  const tokens: string[] = []
  if (s.textColor) tokens.push(`--text:${s.textColor}`)
  if (s.pageColor) tokens.push(`--bg:${s.pageColor}`)
  if (s.redLetter) tokens.push(`--accent:${s.redLetter}`)
  if (tokens.length > 0) rules.push(`:root{${tokens.join(";")}}`)

  return rules.join("\n")
}
