// The Library screen's plain logic (src/components/library/libraryWords.ts): filters, search, "and 2 more", finding a
// line to place a recording on, what a line plays now, and what a Library recording plays from.

import { describe, expect, test } from 'bun:test'
import type { LibraryRecording, LibraryVoice } from '../src/data/audio'
import type { Chapter, Line } from '../src/data/types'
import { emptyWords, filterRecordings, filterVoices, findLines, foundLabel, librarySource, playsNowWords, usedWords, type LibraryFilters } from '../src/components/library/libraryWords'

const rec = (id: string, name: string, by: string): LibraryRecording => ({ id, name, by, at: 0, format: 'm4a', durationSec: 2, sizeBytes: 1000, peaks: [] })
const voice = (id: string, name: string, role?: string): LibraryVoice => ({ id, name, role, speed: 'Normal', delivery: 'Calm', quality: 'High', language: 'Spanish', description: '' })
const all: LibraryFilters = { kind: 'everything', placed: 'any' }
const names: Record<string, string> = { u1: 'Ana', u2: 'Bob' }
const byName = (id: string) => names[id] ?? id

describe('filters and search', () => {
  const recs = [rec('a', 'Intro', 'u1'), rec('b', 'Psalm reading', 'u2'), rec('c', 'Outro', 'u1')]
  const placed = (id: string) => id === 'b'

  test('everything, any: all recordings', () => {
    expect(filterRecordings(recs, all, '', byName, placed).map((r) => r.id)).toEqual(['a', 'b', 'c'])
  })
  test('voices only hides recordings; recordings only hides voices', () => {
    expect(filterRecordings(recs, { ...all, kind: 'voices' }, '', byName, placed)).toEqual([])
    expect(filterVoices([voice('v', 'Narrator voice')], { ...all, kind: 'recordings' }, '')).toEqual([])
  })
  test('on a line / not on a line', () => {
    expect(filterRecordings(recs, { ...all, placed: 'on' }, '', byName, placed).map((r) => r.id)).toEqual(['b'])
    expect(filterRecordings(recs, { ...all, placed: 'off' }, '', byName, placed).map((r) => r.id)).toEqual(['a', 'c'])
  })
  test('search matches the name or who made it, ignoring case', () => {
    expect(filterRecordings(recs, all, 'psalm', byName, placed).map((r) => r.id)).toEqual(['b'])
    expect(filterRecordings(recs, all, ' ANA ', byName, placed).map((r) => r.id)).toEqual(['a', 'c'])
  })
  test('voices match name, role or language', () => {
    const vs = [voice('v1', 'Maria', 'Narrator'), voice('v2', 'Jose', 'Shepherd')]
    expect(filterVoices(vs, all, 'shep').map((v) => v.id)).toEqual(['v2'])
    expect(filterVoices(vs, all, 'spanish').map((v) => v.id)).toEqual(['v1', 'v2'])
  })
  test('empty words follow the filter', () => {
    expect(emptyWords(all, 'x')).toBe('No recording matches.')
    expect(emptyWords({ ...all, placed: 'on' }, '')).toBe('No recording is on a line yet.')
    expect(emptyWords({ ...all, placed: 'off' }, '')).toBe('Every recording is on a line.')
  })
})

describe('where it is used', () => {
  test('none, one, several', () => {
    expect(usedWords([])).toBeUndefined()
    expect(usedWords(['Psalms 1:1'])).toBe('Psalms 1:1')
    expect(usedWords(['Psalms 1:1', 'Psalms 1:2', 'Psalms 2:1'])).toBe('Psalms 1:1 and 2 more')
  })
})

describe('place on a line', () => {
  const ch = (id: string, number: number): Chapter => ({ id, fileId: 'f', number, title: `Psalms ${number}`, targetTitle: `Salmos ${number}`, lineIds: [] })
  const line = (id: string, chapterId: string, verse: number | undefined, source: string, target = ''): Line =>
    ({ id, chapterId, kind: verse === undefined ? 'heading' : 'verse', verse, source, target, isAiDraft: false, validations: [], comments: [], commentsResolved: false, history: [], isHidden: false }) as Line
  const chapters = [
    { chapter: ch('c1', 1), lines: [line('h', 'c1', undefined, 'Book One'), line('l1', 'c1', 1, 'Blessed is the man', 'Bienaventurado'), line('l2', 'c1', 2, 'But his delight') ] },
    { chapter: ch('c2', 2), lines: [line('l3', 'c2', 1, 'Why do the nations rage'), line('l4', 'c2', 3, 'Let us break')] },
  ]
  test('no words: the chosen chapter’s verses, without headings', () => {
    expect(findLines(chapters, 'c1', '').map((l) => l.id)).toEqual(['l1', 'l2'])
  })
  test('a reference like 2:3', () => {
    expect(findLines(chapters, 'c1', '2:3').map((l) => l.id)).toEqual(['l4'])
  })
  test('words in either language, across chapters', () => {
    expect(findLines(chapters, 'c1', 'bienaventurado').map((l) => l.id)).toEqual(['l1'])
    expect(findLines(chapters, 'c1', 'the').map((l) => l.id)).toEqual(['l1', 'l3'])
  })
  test('at most 40, and the label says so', () => {
    const many = [{ chapter: ch('c9', 9), lines: Array.from({ length: 60 }, (_, i) => line(`m${i}`, 'c9', i + 1, 'same words')) }]
    expect(findLines(many, 'c9', 'same').length).toBe(40)
    expect(foundLabel(40, 'same', 'Psalms 9')).toBe('The first 40 lines')
    expect(foundLabel(1, 'x', 'Psalms 9')).toBe('1 line')
    expect(foundLabel(3, '', 'Psalms 9')).toBe('Psalms 9')
  })
})

describe('plays now and sources', () => {
  test('what a line plays now', () => {
    expect(playsNowWords(undefined, false, byName)).toBe('Nothing recorded yet')
    expect(playsNowWords({ name: 'Take 1', by: 'u2' }, true, byName)).toBe('Plays now: Take 1 by Bob, approved')
    expect(playsNowWords({ name: 'Take 2', by: 'ai' }, false, byName)).toBe('Plays now: Take 2 by an AI voice')
  })
  test('a Library recording plays its file, else a plain URL, never a frontier-audio address', () => {
    expect(librarySource({ file: '/a.wav', url: 'https://x/y' })).toBe('/a.wav')
    expect(librarySource({ url: 'https://x/y' })).toBe('https://x/y')
    expect(librarySource({ url: 'frontier-audio://obj' })).toBeUndefined()
  })
})
