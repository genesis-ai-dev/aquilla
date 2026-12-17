// Area 9: a translation file comes in as proposals (q226).

import { describe, expect, test } from 'bun:test'
import { makeSampleProject, SAMPLE_ME } from '../src/data/sample'
import { ProjectStore } from '../src/data/store'
import { MemoryStorage } from '../src/data/storage'
import { SampleTransport } from '../src/data/transport'
import { matchTranslation, readPlain, readTranslation, readUsfm, tickedAtFirst } from '../src/data/importText'
import { lineState } from '../src/data/types'

describe('reading a translation', () => {
  test('USFM verses, without markers, footnotes or headings', () => {
    const r = readUsfm('\\id PSA\n\\c 1\n\\s1 Two ways\n\\p\n\\v 1 Feliz \\nd Señor\\nd* es\\f + \\ft nota\\f* el hombre\n\\v 2 sino que\n\\q2 se deleita\n\\c 2\n\\v 1 ¿Por qué?')
    expect(r.book).toBe('PSA')
    expect(r.verses).toEqual([
      { chapter: 1, verse: 1, text: 'Feliz Señor es el hombre' },
      { chapter: 1, verse: 2, text: 'sino que se deleita' },
      { chapter: 2, verse: 1, text: '¿Por qué?' },
    ])
  })

  test('plain text with chapter:verse or a chapter line', () => {
    expect(readPlain('1:1 Uno\n1:2 Dos').verses.length).toBe(2)
    expect(readPlain('Chapter 3\n1 Uno\n2 Dos').verses[1]).toEqual({ chapter: 3, verse: 2, text: 'Dos' })
    expect(readTranslation('a.txt', '\\c 1\n\\v 1 x').format).toBe('usfm')
  })
})

describe('matching and bringing it in', () => {
  test('new, different and same; validated lines keep their words unless chosen; one Undo', () => {
    const data = makeSampleProject(1_000_000)
    const store = new ProjectStore(data, SAMPLE_ME, new SampleTransport(data, { latencyMs: 1 }), new MemoryStorage())
    store.setRole(SAMPLE_ME, 'contributor')
    const ch = store.chapter('ps1')
    const lines = store.chapterLines('ps1')
    const verses = lines.filter((l) => l.kind === 'verse')
    const text = verses.map((l, i) => `1:${l.verse} ${i === 0 ? l.target : `Nuevo ${i}`}`).join('\n')
    const m = matchTranslation(readPlain(text), [{ number: ch.number, lines }], (l) => lineState(l) === 'validated')
    expect(m.matches.length).toBe(verses.length)
    const ticked = m.matches.filter(tickedAtFirst)
    expect(ticked.every((x) => x.kind !== 'same' && !(x.kind === 'different' && x.validated))).toBe(true)
    const before = ticked.map((x) => store.line(x.line.id)!.target)
    expect(store.importTranslation(ticked.map((x) => ({ lineId: x.line.id, text: x.text })), 'Salmos.txt').ok).toBe(true)
    expect(ticked.every((x) => lineState(store.line(x.line.id)!) === 'translated')).toBe(true)
    store.undo()
    expect(ticked.map((x) => store.line(x.line.id)!.target)).toEqual(before)
  })
})
