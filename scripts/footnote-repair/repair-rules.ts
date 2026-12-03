// Meaning-unchanged (M1–M4), the auto-review gate, and the paste-back note text.
// No database access. A failed check means the cell is not written.

import { CODEX_TOKEN, codexSups, hasCompleteNote, notesBalanced, uploadStorageOk } from "./fnrules"
import { cmp, fullUnescape, normalizeValue, nows } from "./textnorm"

/** Stray marker digit left in verse text (a digit glued to a word or to punctuation). */
export const STRAY = /(?<!\d)(?:(?<=[^\W\d_])|(?<=[.,;:!?»”’"')]))\d{1,2}(?!\d)(?=\s|$|[^\w])/gu

const NOTE_RE = /\\(fe|ef|f)\s+(.*?)\\\1\*/gs
const OPENER_RE = /\\(?:fe|ef|f)(?=\s)/g
const CLOSER_RE = /\\(?:fe|ef|f)\*/g
const FR_RE = /\\fr\b/g
const STRICT_NOTE = /^\\f \+ \\fr (?<ref>\S+) \\ft (?<body>[^\\]+)\\f\*$/

const PSPAN = /<(span|em|strong|i|b|u)(?:\s+(?:style|class)="[^"]*")+\s*>/gi
const QLCUR = /<span class="ql-cursor">\ufeff(?:<\/span>)?/g

export interface ParsedNote {
  raw: string
  start: number
  end: number
  caller: string
  ref: string
  /** Note body in comparison form: markers removed, entities decoded, whitespace collapsed. */
  body: string
}

/** Presentation-only spans, the Quill cursor, and a BOM, removed. Idempotent. */
export function unstyle(t: string | null | undefined): string {
  return (t ?? "").replace(PSPAN, (_m, tag: string) => `<${tag}>`).replace(QLCUR, "").replaceAll("\ufeff", "")
}

function stripTags(s: string): string {
  return s.replace(/<\/p>\s*<p>|<br\s*\/?>/gi, " ").replace(/<\/?[A-Za-z][^>]*>/g, "")
}

/** Every `\f` / `\fe` / `\ef` note in `v`. */
export function parseNotes(v: string | null | undefined): ParsedNote[] {
  const out: ParsedNote[] = []
  for (const m of (v ?? "").matchAll(NOTE_RE)) {
    const inner = m[2] ?? ""
    const cm = /^(\S+)\s+(.*)$/s.exec(inner)
    const caller = cm ? cm[1]! : ""
    const rest = cm ? cm[2]! : inner
    const fr = /^\\fr\s+(\S+)\s*(.*)$/s.exec(rest)
    const ref = fr ? fr[1]! : ""
    const rest2 = fr ? fr[2]! : rest
    const body = cmp(rest2.replace(/\\[A-Za-z]+\d*\*?/g, " "))
    out.push({ raw: m[0], start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, caller, ref, body })
  }
  return out
}

function outsidePrefixes(v: string, notes: Array<{ start: number; end: number }>): { pref: string[]; outside: string } {
  const pref: string[] = []
  let acc = ""
  let pos = 0
  for (const n of notes) {
    acc += v.slice(pos, n.start)
    pref.push(nows(stripTags(acc)))
    pos = n.end
  }
  acc += v.slice(pos)
  return { pref, outside: nows(stripTags(acc)) }
}

export interface HtmlNote {
  body: string
  start: number
  end: number
}

/** Notes held by Codex sups. The marker digit inside `<sup>…</sup>` is not part of the text. */
export function htmlNotes(h: string | null | undefined): HtmlNote[] {
  const html = h ?? ""
  const out: HtmlNote[] = []
  for (const sup of codexSups(html)) {
    const raw = sup.attrs["data-footnote"] ?? ""
    const close = /<\/sup\s*>/i.exec(html.slice(sup.end))
    const end = close ? sup.end + close.index + close[0].length : sup.end
    out.push({ body: cmp(stripTags(fullUnescape(raw))), start: sup.start, end })
  }
  return out
}

export interface MeaningResult {
  ok: boolean
  reasons: string[]
}

/**
 * M1 same note count (and at least one).
 * M2 each note body matches, `\fr` excluded.
 * M3 each note sits after the same verse text.
 * M4 verse text outside the notes matches.
 * Whitespace, nbsp, and entities are not a change of meaning. Case, punctuation, and diacritics are.
 */
export function meaningUnchanged(
  beforeValue: string | null | undefined,
  beforeHtml: string | null | undefined,
  afterValue: string | null | undefined,
): MeaningResult {
  const why: string[] = []
  const h = unstyle(beforeHtml)
  const sups = htmlNotes(h)
  const before = sups.length
    ? outsidePrefixes(h, sups)
    : outsidePrefixes(beforeValue ?? "", parseNotes(beforeValue))
  const bBodies = sups.length ? sups.map((n) => n.body) : parseNotes(beforeValue).map((n) => n.body)
  const afterNotes = parseNotes(afterValue)
  const after = outsidePrefixes(afterValue ?? "", afterNotes)
  const aBodies = afterNotes.map((n) => n.body)
  if (bBodies.length === 0) return { ok: false, reasons: ["M1: no footnote in the before state"] }
  if (bBodies.length !== aBodies.length) {
    return { ok: false, reasons: [`M1: note count ${bBodies.length} -> ${aBodies.length}`] }
  }
  for (let i = 0; i < bBodies.length; i++) {
    if (bBodies[i] !== aBodies[i]) why.push(`M2: note ${i + 1} text differs`)
  }
  for (let i = 0; i < before.pref.length; i++) {
    if (before.pref[i] !== after.pref[i]) why.push(`M3: note ${i + 1} position moved`)
  }
  if (before.outside !== after.outside) why.push("M4: verse text outside the notes differs")
  return { ok: why.length === 0, reasons: why }
}

export function strayCount(s: string | null | undefined): number {
  return [...(s ?? "").matchAll(STRAY)].length
}

/**
 * Empty list means every check passed.
 * `rescan_clean`, `marker_counts`, `expected_output`, and (convert only) `meaning_unchanged`.
 */
export function autoReviewFailures(args: {
  newValue: string | null | undefined
  action: string
  ref?: string | null
  beforeValue?: string | null
  beforeHtml?: string | null
  srcValue?: string | null
}): string[] {
  const failures: string[] = []
  const value = args.newValue ?? ""
  const beforeHtml = unstyle(args.beforeHtml)
  const notes = parseNotes(value)

  if (CODEX_TOKEN.test(value) || value.includes("<sup") || value.includes("data-footnote")) {
    failures.push("rescan_clean: Codex marker residue in new value")
  }
  if (/<\/?[A-Za-z][^>]*>/.test(value)) failures.push("rescan_clean: HTML tag in new value")
  if (/&(?:amp;)*(?:nbsp|#160|#[xX]0*[aA]0);/.test(value) || value.includes("\u00a0")) {
    failures.push("rescan_clean: nbsp left in new value")
  }
  if (!notesBalanced(value) || !hasCompleteNote(value)) {
    failures.push("rescan_clean: footnote not balanced/complete")
  } else if (!uploadStorageOk(value, null)) {
    failures.push("rescan_clean: not clean upload-storage form")
  }

  const outside = value.replace(NOTE_RE, " ").replace(/\s+/g, " ")
  const beforeSource = beforeHtml || args.beforeValue || ""
  const beforeOutside = beforeSource.replace(/<sup\b.*?<\/sup>/gs, " ").replace(/<\/?[A-Za-z][^>]*>/g, " ")
  if (args.action === "convert" && strayCount(outside) > strayCount(beforeOutside)) {
    failures.push("rescan_clean: stray marker digit left in verse text")
  }

  const nop = [...value.matchAll(OPENER_RE)].length
  const ncl = [...value.matchAll(CLOSER_RE)].length
  const nfr = [...value.matchAll(FR_RE)].length
  const convert = args.action === "convert"
  const expected = convert ? htmlNotes(beforeHtml).length : parseNotes(args.srcValue).length
  if (nop !== ncl || nop !== notes.length || (convert && nfr !== notes.length) || notes.length !== expected || expected < 1) {
    failures.push(`marker_counts: openers=${nop} closers=${ncl} notes=${notes.length} fr=${nfr} expected_notes=${expected}`)
  }

  if (convert) {
    const bad: string[] = []
    if (value !== value.trim()) bad.push("value has leading/trailing space")
    notes.forEach((n, i) => {
      const m = STRICT_NOTE.exec(n.raw)
      if (!m?.groups) {
        bad.push(`note ${i + 1} not in \`\\f + \\fr REF \\ft TEXT\\f*\` form`)
        return
      }
      if (args.ref && m.groups.ref !== args.ref) bad.push(`note ${i + 1} ref ${m.groups.ref} != cell ref ${args.ref}`)
      if (!m.groups.body?.trim()) bad.push(`note ${i + 1} empty`)
    })
    if (bad.length) failures.push("expected_output: " + bad.join("; "))
    const meaning = meaningUnchanged(args.beforeValue, beforeHtml, value)
    if (!meaning.ok) failures.push("meaning_unchanged: " + meaning.reasons.join("; "))
  } else if (args.srcValue == null || value !== normalizeValue(args.srcValue)) {
    failures.push("expected_output: new value differs from the source event value")
  }
  return failures
}

/**
 * USFM note(s) a reviewer can paste back, space-joined, in order.
 * Source event notes, else Codex sup bodies rebuilt as `\f + \fr REF \ft BODY\f*`,
 * else complete notes already in value. Empty when nothing is recoverable.
 */
export function restoreText(args: {
  value?: string | null
  valueHtml?: string | null
  srcValue?: string | null
  ref?: string | null
}): string {
  const fromSrc = parseNotes(args.srcValue)
  if (fromSrc.length) return fromSrc.map((n) => normalizeValue(n.raw)).join(" ")
  const fromHtml = htmlNotes(unstyle(args.valueHtml)).filter((n) => n.body)
  if (fromHtml.length) {
    const pre = args.ref ? `\\f + \\fr ${args.ref} \\ft ` : "\\f + \\ft "
    return fromHtml.map((n) => `${pre}${n.body}\\f*`).join(" ")
  }
  const value = args.value ?? ""
  if (notesBalanced(value)) {
    const notes = parseNotes(value)
    if (notes.length) return notes.map((n) => normalizeValue(n.raw)).join(" ")
  }
  return ""
}
