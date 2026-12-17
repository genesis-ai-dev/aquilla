// Edit timestamps (subtitle files): the typed time, the website's span rule, the timing lock, and the cell.retime
// event the real server gets.

import { describe, expect, test } from 'bun:test'
import { makeSampleProject, SAMPLE_ME } from '../src/data/sample'
import { ProjectStore } from '../src/data/store'
import { MemoryStorage } from '../src/data/storage'
import { SampleTransport } from '../src/data/transport'
import { eventsFor, fileFromRows, type CellRow, type ServerCell } from '../src/data/cells'
import { fmtTimecode, readTimecode } from '../src/data/timecode'
import { rulesFrom } from '../src/data/httpServer'

function setup(timingLocked?: boolean) {
  const data = makeSampleProject(1_000_000)
  // Give Psalm 1 times: line i runs i*5 s to i*5+4 s
  data.chapters.ps1!.lineIds.forEach((id, i) => {
    data.lines[id] = { ...data.lines[id]!, startMs: i * 5000, endMs: i * 5000 + 4000 }
  })
  const transport = new SampleTransport(data, { latencyMs: 1 })
  const store = new ProjectStore(data, SAMPLE_ME, transport, new MemoryStorage())
  store.setRules({ policy: { timingLocked } })
  return { store, ids: data.chapters.ps1!.lineIds }
}

describe('typed times', () => {
  test('read as people type them, shown exactly', () => {
    expect(readTimecode('62.5')).toBe(62500)
    expect(readTimecode('1:02.5')).toBe(62500)
    expect(readTimecode(' 00:01:02.500 ')).toBe(62500)
    expect(readTimecode('soon')).toBeNull()
    expect(fmtTimecode(62500)).toBe('1:02.500')
    expect(fmtTimecode(3_723_004)).toBe('1:02:03.004')
  })
})

describe('setTimes', () => {
  test('locked timing: only Maintainers, and the reason says it is locked', () => {
    const { store, ids } = setup(true)
    store.setRole(SAMPLE_ME, 'project_lead')
    const r = store.setTimes(ids[2]!, 10500, 14000)
    expect(r.ok).toBe(false)
    expect(!r.ok && r.reason).toContain('locked')
    store.setRole(SAMPLE_ME, 'maintainer')
    expect(store.setTimes(ids[2]!, 10500, 14000).ok).toBe(true)
    expect(store.line(ids[2]!)!.startMs).toBe(10500)
  })

  test('unlocked: Contributors move times; the start stays between its neighbours, overlap is fine', () => {
    const { store, ids } = setup(false)
    store.setRole(SAMPLE_ME, 'contributor')
    expect(store.setTimes(ids[2]!, 9000, 8000).ok).toBe(false)
    expect(store.setTimes(ids[2]!, 4000, 12000).ok).toBe(false)
    expect(store.setTimes(ids[2]!, 15500, 17000).ok).toBe(false)
    expect(store.setTimes(ids[2]!, 5000, 16000).ok).toBe(true)
    store.undo()
    expect(store.line(ids[2]!)!.endMs).toBe(14000)
  })
})

describe('the server', () => {
  const base: ServerCell = { fileId: 'f', cellId: 'c', target: 'x', targetEventId: 'e1', sourceEventId: 's1', targetLang: 'es', laneId: null, validated: false, hidden: false, commentIds: [], startMs: 1000, endMs: 2000 }
  const line = (startMs: number, endMs: number) => ({ id: 'f|c', chapterId: 'f#all', kind: 'verse' as const, verse: 1, source: 's', target: 'x', isAiDraft: false, validations: [], comments: [], commentsResolved: false, history: [], isHidden: false, rev: 1, startMs, endMs })
  let n = 0
  const id = () => `ev-${++n}`

  test('a new span is one cell.retime with no parent; an unchanged one sends nothing', () => {
    const ev = eventsFor(base, line(1500, 2500), 'dev', 'p', id, 5)
    expect(ev.map((e) => e.kind)).toEqual(['cell.retime'])
    expect(ev[0]!.parentId).toBeNull()
    expect(ev[0]!.payload).toEqual({ startMs: 1500, endMs: 2500 })
    expect(eventsFor(base, line(1000, 2000), 'dev', 'p', id, 5)).toEqual([])
  })

  test('cells read with startMs/endMs carry them onto the line and the server copy', () => {
    const row = (side: 'source' | 'target'): CellRow => ({ cellId: 'c1', side, value: side, type: 'cue', canonicalRef: null, eventId: `${side}-1`, sourceEventId: null, lastEditor: 'dev', lastEditAt: 1, validated: false, startMs: 3000, endMs: 4500 })
    const out = fileFromRows({ fileId: 'f', name: 'Ep 1.vtt', sourceLanguage: 'en', targetLanguage: 'es' } as never, [row('source'), row('target')], [])
    expect(out.lines['f|c1']!.startMs).toBe(3000)
    expect(out.server['f|c1']!.endMs).toBe(4500)
  })

  test('the lock reads as on unless the project says false', () => {
    expect(rulesFrom({}, {}).policy.timingLocked).toBe(true)
    expect(rulesFrom({}, { timingLocked: false }).policy.timingLocked).toBe(false)
  })
})
