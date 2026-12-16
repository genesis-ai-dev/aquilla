// Import's screen rules (src/components/import/logic.ts): who may start which import, picked files, the Review
// step's counts and Tick all, and which recording plays when two land on one line.

import { describe, expect, test } from 'bun:test'
import { bookCode, bookNameOf, chosenKind, counts, importKinds, keepOrder, matchWord, pickedTextProblem, playsAfter, shownMatches, sourceFileName, tickAll } from '../src/components/import/logic'
import type { Match, Matched } from '../src/data/importText'
import type { RecMatch } from '../src/data/importAudio'
import type { Line } from '../src/data/types'

const line = (id: string, target = ''): Line => ({ id, chapterId: 'c1', kind: 'verse', verse: Number(id.slice(1)), source: 's', target, isAiDraft: false, validations: [], comments: [], commentsResolved: false, history: [], isHidden: false })
const match = (id: string, kind: Match['kind'], validated = false): Match => ({ line: line(id, 'old'), chapter: 1, text: 'new', kind, validated })

describe('step What', () => {
  test('the sample can’t import source; a choice someone can’t use is never the one Upload opens', () => {
    const kinds = importKinds({ sample: true, canRecord: true })
    expect(kinds[0]!.why).toContain('sample')
    expect(chosenKind(kinds, 'source')!.key).toBe('translation')
    expect(chosenKind(kinds, 'recordings')!.key).toBe('recordings')
    const viewer = importKinds({ sample: false, importSourceWhy: 'no', editTranslationWhy: 'no', canRecord: false })
    expect(chosenKind(viewer, 'translation')).toBeUndefined()
    expect(viewer[2]!.why).toBe('Adding recordings needs Contributor or above.')
  })
})

describe('files and books', () => {
  test('a picked file with no words says why', () => {
    expect(pickedTextProblem({ size: 10, text: 'x' })).toBeUndefined()
    expect(pickedTextProblem({ size: 9 * 1024 * 1024, text: '' })).toContain('too big')
    expect(pickedTextProblem({ size: 100, text: '' })).toContain('isn’t a text file')
  })

  test('book codes and the new file’s name', () => {
    expect(bookCode(' mrk ')).toBe('MRK')
    expect(bookCode('Mark')).toBeUndefined()
    expect(bookNameOf('MRK')).toBe('Mark')
    expect(bookNameOf('ZZZ')).toBe('ZZZ')
    expect(sourceFileName('Pasted text', 'RUT')).toBe('Ruth')
    expect(sourceFileName('marcos.usfm', 'MRK')).toBe('marcos')
  })
})

describe('step Review', () => {
  const m: Matched = { matches: [match('v1', 'new'), match('v2', 'different'), match('v3', 'different', true), match('v4', 'same')], notInFile: [], noLine: [] }

  test('counts, All / To check, and the word on each card', () => {
    expect(counts(m)).toEqual({ new: 1, different: 2, same: 1 })
    expect(shownMatches(m, 'all').length).toBe(4)
    expect(shownMatches(m, 'check').map((x) => x.line.id)).toEqual(['v2', 'v3'])
    expect(m.matches.map(matchWord)).toEqual(['New', 'Different', 'Validated, kept', 'Already there'])
  })

  test('Tick all ticks every line that would change; with any ticked it unticks all', () => {
    expect([...tickAll(m, new Set())]).toEqual(['v1', 'v2', 'v3'])
    expect(tickAll(m, new Set(['v1'])).size).toBe(0)
  })
})

describe('recordings on one line', () => {
  const rec = (name: string, lineId?: string, takeNo?: number): RecMatch => ({ name, lineId, how: lineId ? 'name' : 'none', takeNo })

  test('a choice made stays while it is still on that line; the one that plays is kept last', () => {
    const ms = [rec('a.mp3', 'l1'), rec('a take 2.mp3', 'l1', 2), rec('b.mp3', 'l2'), rec('c.mp3')]
    expect(playsAfter(ms, {})).toEqual({ l1: 0 })
    expect(playsAfter(ms, { l1: 1 })).toEqual({ l1: 1 })
    // the chosen one moved away: the line falls back to its default
    const moved = ms.map((x, i) => (i === 0 ? { ...x, lineId: 'l2' } : x))
    expect(playsAfter(moved, { l1: 0 })).toEqual({ l2: 0 })
    expect(keepOrder(ms, { l1: 1 })).toEqual([0, 2, 1])
  })
})
