// The agent on the phone (area 7): it proposes, a person applies; drafts to check are kept or thrown away.

import { describe, expect, test } from 'bun:test'
import { makeSampleProject, SAMPLE_ME } from '../src/data/sample'
import { ProjectStore } from '../src/data/store'
import { MemoryStorage } from '../src/data/storage'
import { SampleTransport } from '../src/data/transport'
import { finding, nextPassage, think } from '../src/data/agent'
import { lineState } from '../src/data/types'

function setup() {
  const data = makeSampleProject(1_000_000)
  const store = new ProjectStore(data, SAMPLE_ME, new SampleTransport(data, { latencyMs: 1 }), new MemoryStorage())
  store.setRole(SAMPLE_ME, 'contributor')
  return store
}

describe('agent', () => {
  test('drafting is a card; nothing changes until it is applied', () => {
    const store = setup()
    const before = JSON.stringify(store.project.lines)
    const r = think(store, 'Draft the untranslated lines')
    expect(r.card?.kind).toBe('drafts')
    expect(JSON.stringify(store.project.lines)).toBe(before)
    const ids = r.card!.kind === 'drafts' ? r.card!.lineIds : []
    expect(ids.every((id) => lineState(store.line(id)!) === 'empty')).toBe(true)
    expect(store.draftWithAI(ids, 'empty-only').ok).toBe(true)
    const label = store.undoEntries[0]!.label
    expect(store.undoIf('something else')).toBe(false)
    expect(store.undoIf(label)).toBe(true)
    expect(ids.every((id) => lineState(store.line(id)!) === 'empty')).toBe(true)
  })

  test('another wording never replaces the line by itself', () => {
    const store = setup()
    const line = store.chapterLines('ps1').find((l) => l.verse === 6)!
    const r = think(store, 'Show other ways to say 1:6', 'ps1')
    expect(r.card?.kind).toBe('wording')
    expect(store.line(line.id)!.target).toBe(line.target)
  })

  test('keep and throw away drafts; keeping isn’t validating', () => {
    const store = setup()
    const drafts = Object.values(store.project.lines).filter((l) => l.isAiDraft)
    expect(drafts.length).toBeGreaterThan(1)
    expect(store.keepDrafts([drafts[0]!.id]).ok).toBe(true)
    expect(lineState(store.line(drafts[0]!.id)!)).toBe('translated')
    expect(store.throwAwayDraft(drafts[1]!.id).ok).toBe(true)
    expect(store.line(drafts[1]!.id)!.isAiDraft).toBe(false)
  })

  test('findings and the next passage', () => {
    const store = setup()
    const l = store.chapterLines('ps1')[1]!
    expect(finding({ ...l, target: l.source })).toBe('The same words as the source.')
    expect(nextPassage(store)?.empty.length).toBeGreaterThan(0)
  })

  test('what’s left counts every line', () => {
    const store = setup()
    expect(think(store, 'What’s left to do in this project?').text).toContain('lines are validated')
  })
})
