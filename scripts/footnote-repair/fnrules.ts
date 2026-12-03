// Footnote scanner rules. A cell whose value holds a complete balanced USFM note
// and whose value_html is empty is normal upload storage, not a missing note.
// A Codex marker is a real <sup> with class token `footnote-marker` AND data-footnote.
// The editor's own `usfm-footnote-marker` span is not a Codex marker.

import { unescapeHtml } from "./html-unescape"

const SUPTAG = /<sup\b((?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*\/?>/giu
const ATTR = /([\w:-]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/gu

function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of s.matchAll(ATTR)) {
    const key = m[1]!.toLowerCase()
    out[key] = (m[2] ?? "").replace(/^["']|["']$/g, "")
  }
  return out
}

export interface CodexSup {
  /** Full opening tag. */
  tag: string
  start: number
  end: number
  attrs: Record<string, string>
}

/** Codex footnote sups: class token footnote-marker and a data-footnote attribute. */
export function codexSups(h: string | null | undefined): CodexSup[] {
  const out: CodexSup[] = []
  if (!h) return out
  for (const m of h.matchAll(SUPTAG)) {
    const a = attrs(m[1] ?? "")
    if ((a.class ?? "").split(/\s+/).includes("footnote-marker") && "data-footnote" in a) {
      out.push({ tag: m[0], start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, attrs: a })
    }
  }
  return out
}

export function hasCodexSup(h: string | null | undefined): boolean {
  return codexSups(h).length > 0
}

/**
 * Leftover Codex tokens after parsable sups are removed.
 * `data-usfm-footnote` and `usfm-footnote-marker` do not match.
 */
export const CODEX_TOKEN = /(?<![-\w])(?:data-footnote|footnote-marker)(?![-\w])/u

const NOTE_TOK = /\\(fe|ef|ex|f|x)(\*|(?=\s))/g
const COMPLETE = /\\(fe|ef|ex|f|x)\s.*?\\\1\*/s

/** Every note opener is closed by its own closer, in order, with no nesting. */
export function notesBalanced(v: string | null | undefined): boolean {
  let cur: string | null = null
  for (const m of (v ?? "").matchAll(NOTE_TOK)) {
    const kind = m[1]!
    const close = m[2] === "*"
    if (!close) {
      if (cur !== null) return false
      cur = kind
    } else {
      if (cur !== kind) return false
      cur = null
    }
  }
  return cur === null
}

export function hasCompleteNote(v: string | null | undefined): boolean {
  COMPLETE.lastIndex = 0
  return COMPLETE.test(v ?? "")
}

const TAG = /<\/?[A-Za-z][^>]*>/g

/** NULL, '', whitespace, or only empty wrapper tags such as <p></p> / <br>. */
export function htmlIsEmpty(h: string | null | undefined): boolean {
  if (!h) return true
  if (/data-(?:usfm-)?footnote/.test(h)) return false
  const text = unescapeHtml(h.replace(TAG, ""))
  return text.replace(/[\s\u00a0\ufeff\u200b]+/gu, "") === ""
}

/**
 * Normal upload storage: at least one complete note, every note balanced,
 * and value_html empty. The app renders from value. Not a defect.
 */
export function uploadStorageOk(v: string | null | undefined, h: string | null | undefined): boolean {
  return htmlIsEmpty(h) && hasCompleteNote(v) && notesBalanced(v)
}

/** Note strings parked in metadata.usfmNotes. Raw span when present, else the note text. */
export function usfmNotes(metadata: unknown): string[] {
  if (!metadata) return []
  let meta: unknown = metadata
  if (typeof meta === "string") {
    try {
      meta = JSON.parse(meta) as unknown
    } catch {
      return []
    }
  }
  if (!meta || typeof meta !== "object") return []
  const notes = (meta as { usfmNotes?: unknown }).usfmNotes
  if (!Array.isArray(notes)) return []
  const out: string[] = []
  for (const n of notes) {
    if (n && typeof n === "object" && typeof (n as { text?: unknown }).text === "string") {
      const note = n as { text: string; raw?: unknown }
      out.push(typeof note.raw === "string" ? note.raw : note.text)
    }
  }
  return out
}

const USFMSPAN = /<span\b[^>]*?data-usfm-footnote="([^"]*)"[^>]*>(?:<\/span>)?/g
const NOTE_ANY = /\\(fe|ef|ex|f|x)\s.*?\\\1\*/gs

function noteList(s: string): string[] {
  return [...s.matchAll(NOTE_ANY)]
    .map((m) => m[0].replace(/\s+/gu, " ").trim())
    .sort()
}

/**
 * HTML carries the editor's own data-usfm-footnote spans (no Codex sup) and
 * the notes they hold equal the complete, balanced notes in value.
 */
export function spanDisplayMatches(v: string | null | undefined, h: string | null | undefined): boolean {
  USFMSPAN.lastIndex = 0
  if (!h || hasCodexSup(h) || !USFMSPAN.test(h)) return false
  USFMSPAN.lastIndex = 0
  if (!(hasCompleteNote(v) && notesBalanced(v))) return false
  const inlined = h.replace(USFMSPAN, (_m, raw: string) => unescapeHtml(raw))
  const text = unescapeHtml(inlined.replace(TAG, ""))
  return noteList(v ?? "").join("\0") === noteList(text).join("\0")
}

export function noteStorageOk(v: string | null | undefined, h: string | null | undefined): boolean {
  return uploadStorageOk(v, h) || spanDisplayMatches(v, h)
}
