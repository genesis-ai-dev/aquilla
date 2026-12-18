// The Bible text's typeface (q325, Sam Dec 18): Literata by default; Preferences → Match interface sets it in the
// interface's sans (Geist), with lines a touch closer (24 against 25.6 at the same size, as in the Claude app).

import { describe, expect, test } from 'bun:test'
import { bibleFace, bibleLine } from '../src/data/bibleType'
import { MemoryStorage } from '../src/data/storage'
import { SessionStore } from '../src/state/session'

const PHONE = { serif: 'serif', sans: 'sans-serif' }

describe('Bible text font', () => {
  test('serif (the default) leaves Literata alone, and sends letters Literata lacks to the phone’s serif', () => {
    expect(bibleFace(false, 'text', 'In the beginning', PHONE)).toBeUndefined()
    expect(bibleFace(false, 'text', 'Ɔbɛ', PHONE)).toEqual({ fontFamily: 'serif' })
    expect(bibleFace(false, 'strong', 'Ɔbɛ', PHONE)).toEqual({ fontFamily: 'serif', fontWeight: '600' })
    expect(bibleFace(false, 'italic', 'Ɔbɛ', PHONE)).toEqual({ fontFamily: 'serif', fontStyle: 'italic' })
  })
  test('Match interface: Geist, semibold for headings, italic for a heading’s source; the phone’s sans for letters Literata lacks', () => {
    expect(bibleFace(true, 'text', 'In the beginning', PHONE)).toEqual({ fontFamily: 'Geist' })
    expect(bibleFace(true, 'regular', 'In the beginning', PHONE)).toEqual({ fontFamily: 'Geist' })
    expect(bibleFace(true, 'strong', 'Two ways', PHONE)).toEqual({ fontFamily: 'Geist', fontWeight: '600' })
    expect(bibleFace(true, 'italic', 'Two ways', PHONE)).toEqual({ fontFamily: 'Geist', fontStyle: 'italic' })
    expect(bibleFace(true, 'text', 'Ɔbɛ', PHONE)).toEqual({ fontFamily: 'sans-serif' })
  })
  test('sans lines sit a touch closer: 25.6 → 24', () => {
    expect(bibleLine(false, 26)).toBe(26)
    expect(bibleLine(true, 25.6)).toBe(24)
    expect(bibleLine(true, 31)).toBe(29)
  })
})

describe('The Match interface switch', () => {
  test('is off by default', () => {
    expect(new SessionStore(new MemoryStorage()).prefs.matchInterface).toBeFalsy()
  })
  test('a phone that had “Use phone’s font” on starts with Match interface off (it meant something else), and the old value is gone', () => {
    const storage = new MemoryStorage()
    storage.set('aquilla.session.v1', JSON.stringify({ prefs: { systemFont: true, theme: 'light' } }))
    const session = new SessionStore(storage)
    expect(session.prefs.matchInterface).toBeFalsy()
    expect('systemFont' in session.prefs).toBe(false)
    expect(session.prefs.theme).toBe('light')
    expect(JSON.parse(storage.get('aquilla.session.v1')!).prefs.systemFont).toBeUndefined()
  })
  test('is kept across a restart', () => {
    const storage = new MemoryStorage()
    new SessionStore(storage).setPrefs({ matchInterface: true })
    expect(new SessionStore(storage).prefs.matchInterface).toBe(true)
  })
})
