// Footnotes on a line, as the website keeps them: inline USFM inside the translation ("\f + \fr 1:2 \ft A note\f*"),
// saved with the line's words (a normal translation change, so it goes through the line outbox and works offline).
// The website's own helpers (src/lib/footnotes) find, change and remove them; this adds the phone's wording and how
// a card shows them (Editor settings → Footnotes: Hidden shows a small mark, Shown shows the note in brackets).

import { deleteFootnote, insertFootnoteMarkerAtAnchor, spliceFootnoteText } from '@/lib/footnotes/splice'
import { createUsfmFootnoteMarker } from '@/lib/footnotes/insert'
import { extractUsfmFootnotes } from '@/lib/footnotes/extract'

export type Footnote = { index: number; ref: string; text: string }

export function footnotesIn(text: string): Footnote[] {
  return extractUsfmFootnotes(text).map((f, index) => ({ index, ref: f.ref, text: f.text }))
}

/** The translation with a new footnote at its end (where the website puts one with no place chosen). */
export function withFootnote(text: string, note: string, ref: string): string {
  const marker = createUsfmFootnoteMarker({ caller: '+', ref, text: note.trim() })
  return insertFootnoteMarkerAtAnchor(text, marker, null)
}

/** The translation with footnote `i`'s words changed; unchanged when it isn't there any more. */
export function withFootnoteText(text: string, i: number, note: string): string {
  return spliceFootnoteText(text, i, note.trim()) ?? text
}

export function withoutFootnote(text: string, i: number): string {
  return deleteFootnote(text, i)
}

/** How a card shows the words: each footnote as a small mark, or with its note in brackets. */
export function readable(text: string, shown: boolean): string {
  if (!text.includes('\\f')) return text
  const notes = extractUsfmFootnotes(text)
  let out = ''
  let at = 0
  for (const f of notes) {
    out += text.slice(at, f.index) + (shown ? ` [${f.text.trim()}]` : '*')
    at = f.index + f.raw.length
  }
  return out + text.slice(at)
}
