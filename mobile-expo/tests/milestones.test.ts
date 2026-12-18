// New milestones from the phone (src/data/milestones.ts): the website's rules before file.milestone.set is sent.

import { describe, expect, test } from 'bun:test'
import { saveMilestone } from '../src/data/milestones'
import { MemoryStorage } from '../src/data/storage'
import { SampleServer } from '../src/data/sampleServer'
import type { Line } from '../src/data/types'
import { TextWork } from '../src/state/textWork'

const line = (n: number): Line => ({ id: `f|c${n}`, chapterId: n < 4 ? 'ch1' : 'ch2', kind: 'verse', verse: n, source: '', target: '', isAiDraft: false, validations: [], comments: [], commentsResolved: false, history: [], isHidden: false, rev: 1 })
const lines = [1, 2, 3, 4, 5, 6].map(line)
const store = (can = true) => ({
  project: { files: { f: { chapterIds: ['ch1', 'ch2'] } } } as never,
  chapterLines: (c: string) => lines.filter((l) => l.chapterId === c),
  can: () => can,
  whyNot: () => 'Maintainers set milestones here.',
})

describe('new milestone', () => {
  test('sends file.milestone.set with the cells’ own ids, across chapters', () => {
    const tw = new TextWork(new MemoryStorage(), () => new SampleServer(), () => false, () => 'ana')
    const r = saveMilestone(store(), 'f', ' Part 1 ', 'f|c2', 'f|c5', tw)
    expect(r.ok).toBe(true)
    const ev = tw.events.pending()[0]!.event
    expect(ev).toMatchObject({ kind: 'file.milestone.set', fileId: 'f', payload: { name: 'Part 1', startCellId: 'c2', endCellId: 'c5' } })
    expect(tw.milestones(ev.projectId, 'f')!.map((m) => m.name)).toEqual(['Part 1'])
  })
  test('refused: no right, no name, ending before it starts, overlapping another', () => {
    const tw = new TextWork(new MemoryStorage(), () => new SampleServer(), () => false, () => 'ana')
    expect(saveMilestone(store(false), 'f', 'x', 'f|c1', 'f|c2', tw).said).toContain('Maintainers')
    expect(saveMilestone(store(), 'f', '  ', 'f|c1', 'f|c2', tw).ok).toBe(false)
    expect(saveMilestone(store(), 'f', 'x', 'f|c3', 'f|c1', tw).ok).toBe(false)
    expect(saveMilestone(store(), 'f', 'A', 'f|c1', 'f|c3', tw).ok).toBe(true)
    const r = saveMilestone(store(), 'f', 'B', 'f|c3', 'f|c6', tw)
    expect(r).toEqual({ ok: false, said: 'It overlaps “A”. End it before that one starts.' })
  })
})
