// Check file on the phone (src/data/checkFile.ts): the website's deterministic check over the lines on the phone.

import { describe, expect, test } from 'bun:test'
import { checkFile, findingRefs, findingsOf, lineIssues, rulesFrom } from '../src/data/checkFile'
import type { Chapter, Line, ProjectData } from '../src/data/types'

const line = (id: string, verse: number, source: string, target: string): Line => ({ id, chapterId: 'c1', kind: 'verse', verse, source, target, isAiDraft: false, validations: [], comments: [], commentsResolved: false, history: [], isHidden: false, rev: 1 })
const lines = [line('l1', 1, 'In the beginning God created 2 lights.', 'En el principio Dios creó 3 lumbreras.'), line('l2', 2, 'And the earth was void.', 'Y la la tierra estaba vacía.'), line('l3', 3, 'And God said.', '')]
const chapter: Chapter = { id: 'c1', fileId: 'f', number: 1, title: 'Genesis 1', targetTitle: 'Génesis 1', lineIds: lines.map((l) => l.id) }
const project: ProjectData = { id: 'p', name: 'Bible', people: [], files: { f: { id: 'f', book: 'Genesis', targetBook: 'Génesis', sourceLanguage: 'en', targetLanguage: 'es', chapterIds: ['c1'], sizeBytes: 0 } }, chapters: { c1: chapter }, lines: Object.fromEntries(lines.map((l) => [l.id, l])), otherBibles: [] }
const store = { project, chapterLines: () => lines, line: (id: string) => project.lines[id], chapter: () => chapter }

describe('check file', () => {
  test('finds the website’s built-in problems: numbers, a repeated word, an empty line', async () => {
    const r = await checkFile(store, 'f')
    const f = findingsOf(r)
    const byLine = (id: string) => f.filter((x) => x.lineIds.includes(id)).map((x) => x.key)
    expect(byLine('l1').some((k) => k.includes('number'))).toBe(true)
    expect(byLine('l2').some((k) => k.includes('repeated'))).toBe(true)
    expect(byLine('l3').some((k) => k.includes('empty'))).toBe(true)
    expect(r.checkedCellCount).toBe(3)
  })
  test('a check the project switched off stays off', async () => {
    const r = await checkFile(store, 'f', { algorithmicChecks: { 'repeated-word': { enabled: false } } })
    expect(findingsOf(r).some((x) => x.key.includes('repeated'))).toBe(false)
  })
  test('the project’s own rules join the built-ins', () => {
    const own = [{ id: 'r1', name: 'No “Jehová”', description: '', severity: 'warning', source: 'manual', scope: 'project', enabled: true, createdAt: '', check: { type: 'target-forbids', pattern: 'Jehová' } }]
    expect(rulesFrom({ rules: own }).some((r) => r.id === 'r1')).toBe(true)
  })
  test('a finding names its lines by reference', () => {
    expect(findingRefs(store, ['l2', 'gone']).map((x) => x.ref)).toEqual(['Genesis 1:2'])
  })
  test('one line’s issues: only that line, only the per-line checks', async () => {
    const f = await lineIssues(store, 'l2')
    expect(f.every((x) => x.lineIds.every((id) => id === 'l2'))).toBe(true)
    expect(f.some((x) => x.key.includes('repeated'))).toBe(true)
    expect(f.some((x) => x.kind === 'spelling' || x.kind === 'case')).toBe(false)
  })
})
