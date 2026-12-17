// Footnotes on a line (src/data/footnotes.ts): inline USFM inside the translation, as the website keeps them.

import { describe, expect, test } from 'bun:test'
import { footnotesIn, readable, withFootnote, withFootnoteText, withoutFootnote } from '../src/data/footnotes'

describe('footnotes', () => {
  const base = 'La virgen concebirá.'
  test('adding puts the website’s marker at the end, with its reference', () => {
    const t = withFootnote(base, 'O “joven”', '7:14')
    expect(t).toBe('La virgen concebirá.\\f + \\fr 7:14 \\ft O “joven”\\f*')
    expect(footnotesIn(t)).toEqual([{ index: 0, ref: '7:14', text: 'O “joven”' }])
  })
  test('changing and removing one keeps the words around it', () => {
    const t = withFootnote(withFootnote(base, 'uno', ''), 'dos', '')
    expect(footnotesIn(withFootnoteText(t, 1, 'tres')).map((f) => f.text)).toEqual(['uno', 'tres'])
    expect(withoutFootnote(withoutFootnote(t, 1), 0)).toBe(base)
  })
  test('a card shows a mark, or the note in brackets', () => {
    const t = withFootnote(base, 'O “joven”', '7:14')
    expect(readable(t, false)).toBe('La virgen concebirá.*')
    expect(readable(t, true)).toBe('La virgen concebirá. [O “joven”]')
    expect(readable(base, true)).toBe(base)
  })
})
