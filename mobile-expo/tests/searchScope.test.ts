// Search's scope (src/data/searchScope.ts): this file, or every file of the project that is on the phone.

import { describe, expect, test } from 'bun:test'
import { scopeLines } from '../src/data/searchScope'
import { search } from '../src/data/search'
import type { Chapter, Line, ProjectData } from '../src/data/types'

const line = (id: string, chapterId: string, verse: number, target: string): Line => ({ id, chapterId, kind: 'verse', verse, source: '', target, isAiDraft: false, validations: [], comments: [], commentsResolved: false, history: [], isHidden: false, rev: 1 })
const chapter = (id: string, fileId: string, title: string, lineIds: string[]): Chapter => ({ id, fileId, number: 1, title, targetTitle: title, lineIds })
const file = (id: string, book: string, chapterIds: string[]) => ({ id, book, targetBook: book, sourceLanguage: 'en', targetLanguage: 'es', chapterIds, sizeBytes: 0 })

const project: ProjectData = {
  id: 'p',
  name: 'Bible',
  people: [],
  files: { a: file('a', 'Ruth', ['ca']), b: file('b', 'Jonah', ['cb']), c: file('c', 'Mark', ['cc']) },
  chapters: { ca: chapter('ca', 'a', 'Ruth 1', ['a1']), cb: chapter('cb', 'b', 'Jonah 1', ['b1']), cc: chapter('cc', 'c', 'Mark 1', []) },
  lines: { a1: line('a1', 'ca', 1, 'Noemí fue a Belén'), b1: line('b1', 'cb', 1, 'Jonás huyó de Belén') },
  otherBibles: [],
}
const store = (waiting: string[] = []) => ({
  project,
  chapter: (id: string) => project.chapters[id]!,
  chapterLines: (id: string) => project.chapters[id]!.lineIds.map((l) => project.lines[l]!),
  fileState: (id: string) => (waiting.includes(id) ? ({ kind: 'waiting' } as const) : ({ kind: 'ready' } as const)),
})
const opts = { matchCase: false, wholeWord: true, pattern: false, field: 'both' as const }

describe('search scope', () => {
  test('this file finds only its own lines', () => {
    expect(search(scopeLines(store(), ['a']), 'Belén', opts).map((r) => r.ref)).toEqual(['Ruth 1:1'])
  })
  test('the whole project finds every file’s lines, in file order', () => {
    expect(search(scopeLines(store(), ['a', 'b', 'c']), 'Belén', opts).map((r) => r.ref)).toEqual(['Ruth 1:1', 'Jonah 1:1'])
  })
  test('a file not on the phone yet is skipped, never an error', () => {
    expect(search(scopeLines(store(['b']), ['a', 'b', 'c']), 'Belén', opts).map((r) => r.ref)).toEqual(['Ruth 1:1'])
    expect(scopeLines(store(), ['gone'])).toEqual([])
  })
})
