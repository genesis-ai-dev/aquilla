// Data-layer tests (bun test). The screens only read this layer, so it carries the offline and sync behaviour.

import { describe, expect, test } from 'bun:test'
import { makeSampleProject, SAMPLE_ME } from '../src/data/sample'
import { ProjectStore } from '../src/data/store'
import { MemoryStorage } from '../src/data/storage'
import { SampleTransport } from '../src/data/transport'
import { lineState } from '../src/data/types'
import { matchCaseOf, previewReplace, search } from '../src/data/search'
import { continuation, suggestNextWords, toOrrin } from '../src/data/orrin'

function setup(opts: { remoteEditLineId?: string } = {}) {
  const data = makeSampleProject(1_000_000)
  const transport = new SampleTransport(data, { latencyMs: 1, ...opts })
  const storage = new MemoryStorage()
  const store = new ProjectStore(data, SAMPLE_ME, transport, storage)
  return { store, transport, storage, data }
}

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))

describe('sample project', () => {
  test('Psalms 1 has a line in every state', () => {
    const { store } = setup()
    const states = store.chapterLines('ps1').map(lineState)
    expect(states).toEqual(['validated', 'validated', 'validated', 'validated', 'validated', 'translated', 'ai'])
    expect(store.chapterStats('ps23').empty).toBe(6)
    expect(store.chapterLines('ps119').length).toBe(177)
  })

  test('Orrin is stable and suggests the rest of a line', () => {
    const src = 'Yahweh is my shepherd: I shall lack nothing.'
    expect(toOrrin(src)).toBe(toOrrin(src))
    const full = toOrrin(src)
    const typed = full.split(' ').slice(0, 3).join(' ')
    expect(typed + ' ' + suggestNextWords(src, typed)).toBe(full)
    expect(suggestNextWords(src, 'something else')).toBe('')
  })

  test('the continuation joins the typed text exactly, mid-word too', () => {
    const src = 'Yahweh is my shepherd: I shall lack nothing.'
    const full = toOrrin(src)
    for (const cut of [3, full.indexOf(' '), full.indexOf(' ') + 1, full.length - 2]) {
      const typed = full.slice(0, cut)
      expect(typed.replace(/\s+$/, '') + continuation(src, typed)).toBe(full)
    }
    expect(continuation(src, 'something else')).toBe('')
    expect(continuation(src, '')).toBe('')
  })
})

describe('editing offline', () => {
  test('edits apply at once, wait in the outbox, and send when back online', async () => {
    const { store, transport } = setup()
    transport.setOnline(false)
    expect(store.editTarget('ps1.5', 'Ka na rasu').ok).toBe(true)
    expect(store.line('ps1.5')!.target).toBe('Ka na rasu')
    expect(store.toggleValidation('ps1.5').ok).toBe(true)
    expect(store.status).toEqual({ kind: 'offline', waiting: 1 })
    transport.setOnline(true)
    await store.syncNow()
    expect(store.waitingCount).toBe(0)
    expect(store.status.kind).toBe('synced')
    expect(store.line('ps1.5')!.rev).toBe(2)
  })

  test('editing removes validation and keeps one version per editing session', () => {
    const { store } = setup()
    const before = store.line('ps1.1')!.history.length
    store.editTarget('ps1.1', 'a')
    store.editTarget('ps1.1', 'ab')
    const line = store.line('ps1.1')!
    expect(lineState(line)).toBe('translated')
    // The sample's newest version is a day old, so the first edit adds a version and the second updates it
    expect(line.history.length).toBe(before + 1)
    expect(line.history[0]!.text).toBe('ab')
    expect(store.undoEntries.length).toBe(1)
  })

  test('undo puts lines and order back', () => {
    const { store } = setup()
    store.insertLine('ps1.2', 'below')
    expect(store.chapter('ps1').lineIds.length).toBe(8)
    store.removeLine('ps1.3')
    store.undo()
    store.undo()
    expect(store.chapter('ps1').lineIds).toEqual(['ps1.h', 'ps1.1', 'ps1.2', 'ps1.3', 'ps1.4', 'ps1.5', 'ps1.6'])
  })

  test('undo to here undoes everything newer', () => {
    const { store } = setup()
    store.validate(['ps1.5'])
    store.editTarget('ps1.6', 'x')
    store.toggleValidation('ps1.2')
    const oldest = store.undoEntries[2]!
    store.undoTo(oldest.id)
    expect(store.undoEntries.length).toBe(0)
    expect(lineState(store.line('ps1.5')!)).toBe('translated')
  })

  test('AI drafting refuses offline instead of waiting', () => {
    const { store, transport } = setup()
    transport.setOnline(false)
    const r = store.draftWithAI(['ps23.1'], 'empty-only')
    expect(r.ok).toBe(false)
  })
})

describe('someone else changed the line', () => {
  test('a remote change is applied and marked', async () => {
    const { store } = setup({ remoteEditLineId: 'ps1.3' })
    await store.syncNow()
    expect(store.line('ps1.3')!.remoteChange?.by).toBe('carol')
    store.markSeen('ps1.3')
    expect(store.line('ps1.3')!.remoteChange).toBeUndefined()
  })

  test('a change made after mine arrives marked, and my version stays in the history to restore', async () => {
    const { store, transport } = setup({ remoteEditLineId: 'ps1.3' })
    transport.setOnline(false)
    store.editTarget('ps1.3', 'mine')
    transport.setOnline(true)
    await store.syncNow()
    await tick()
    const line = store.line('ps1.3')!
    expect(line.remoteChange?.by).toBe('carol')
    const mine = line.history.find((v) => v.text === 'mine')!
    expect(store.restoreVersion('ps1.3', mine.id).ok).toBe(true)
    expect(store.line('ps1.3')!.target).toBe('mine')
  })
})

describe('undo after a teammate', () => {
  test('undo is refused, with a note, once someone else has changed the line', async () => {
    const { store } = setup({ remoteEditLineId: 'ps1.3' })
    const notes: string[] = []
    store.onNotice((t) => notes.push(t))
    store.editTarget('ps1.3', 'mine')
    await store.syncNow()
    await tick()
    const theirs = store.line('ps1.3')!.target
    expect(theirs).toContain('ka ta')
    store.undo()
    expect(store.line('ps1.3')!.target).toBe(theirs)
    expect(notes).toEqual(['Someone changed this line since; undo would overwrite it.'])
  })

  test('typing after a teammate\'s change starts a new undo step instead of joining the old one', async () => {
    const { store } = setup({ remoteEditLineId: 'ps1.3' })
    store.editTarget('ps1.3', 'mine')
    await store.syncNow()
    await tick()
    const theirs = store.line('ps1.3')!.target
    store.editTarget('ps1.3', `${theirs} more`)
    store.undo()
    expect(store.line('ps1.3')!.target).toBe(theirs)
  })
})

describe('refused by the server', () => {
  test('a 403 drops that change with a note, and the rest still send', async () => {
    const data = makeSampleProject(1_000_000)
    const transport = new SampleTransport(data, { latencyMs: 1, refuse: (e) => (e.lineId === 'ps1.5' ? 'Contributors and above can edit.' : undefined) })
    const store = new ProjectStore(data, SAMPLE_ME, transport, new MemoryStorage())
    const notes: string[] = []
    store.onNotice((t) => notes.push(t))
    transport.setOnline(false)
    store.editTarget('ps1.5', 'refused')
    store.editTarget('ps1.6', 'accepted')
    transport.setOnline(true)
    await store.syncNow()
    await tick()
    expect(store.waitingCount).toBe(0)
    expect(store.status.kind).toBe('synced')
    expect(store.line('ps1.6')!.rev).toBeGreaterThan(0)
    expect(notes.length).toBe(1)
    expect(notes[0]).toContain('Psalms 1:5')
  })
})

describe('roles', () => {
  test('a viewer cannot validate and is told who can', () => {
    const { store } = setup()
    store.actAs('vera')
    const r = store.toggleValidation('ps1.5')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('Reviewers')
  })
  test('the website\'s rules: project leads assign and delete files; labels and milestones are for maintainers unless the project opens them', () => {
    const { store } = setup()
    store.setRole(SAMPLE_ME, 'project_lead')
    expect(store.can('assignWork')).toBe(true)
    expect(store.can('deleteFile')).toBe(true)
    expect(store.can('setLabel')).toBe(false)
    expect(store.can('setMilestone')).toBe(false)
    store.project.policy = { cellLabelFloor: 'project_lead', milestoneFloor: 'project_lead' }
    expect(store.can('setLabel')).toBe(true)
    expect(store.can('setMilestone')).toBe(true)
    store.setRole(SAMPLE_ME, 'contributor')
    expect(store.can('assignWork')).toBe(false)
    expect(store.can('setLabel')).toBe(false)
    expect(store.setLabel('ps1.1', 'x').ok).toBe(false)
    store.setRole(SAMPLE_ME, 'owner')
    // Adding and removing lines follows the project's own tier (the website's canEditCells): unset = no one
    expect(store.can('changeLines')).toBe(false)
    expect(store.whyNot('changeLines')).toContain('lets no one add, remove or split lines')
    store.project.policy = { cellEditingFloor: 'project_lead' }
    expect(store.can('changeLines')).toBe(true)
    store.setRole(SAMPLE_ME, 'contributor')
    expect(store.can('changeLines')).toBe(false)
  })

  test('resolving a thread someone else opened needs a contributor; your own needs only a commenter', () => {
    const { store } = setup()
    const withThread = store.chapterLines('ps1').find((l) => l.comments.length > 0 && l.comments[0]!.author !== SAMPLE_ME)!
    store.setRole(SAMPLE_ME, 'commenter')
    expect(store.canResolveComments(withThread.id)).toBe(false)
    expect(store.resolveComments(withThread.id).ok).toBe(false)
    expect(store.addComment('ps1.6', 'mine').ok).toBe(true)
    expect(store.canResolveComments('ps1.6')).toBe(true)
    store.setRole(SAMPLE_ME, 'contributor')
    expect(store.resolveComments(withThread.id).ok).toBe(true)
  })
})

describe('search and replace', () => {
  test('finds whole words and marks them', () => {
    const { store } = setup()
    const lines = store.chapterLines('ps1').map((line) => ({ line, chapter: store.chapter('ps1') }))
    const results = search(lines, 'wicked', { matchCase: false, wholeWord: true, pattern: false, field: 'source' })
    expect(results.map((r) => r.ref)).toEqual(['Psalms 1:1', 'Psalms 1:4', 'Psalms 1:5', 'Psalms 1:6'])
    expect(results[0]!.runs.some((r) => r.kind === 'match' && r.text === 'wicked')).toBe(true)
  })

  test('replace previews keep case', () => {
    expect(matchCaseOf('LORD', 'god')).toBe('GOD')
    expect(matchCaseOf('Lord', 'god')).toBe('God')
    const { store } = setup()
    const lines = store.chapterLines('ps1').map((line) => ({ line, chapter: store.chapter('ps1') }))
    const word = toOrrin('wicked')
    const preview = previewReplace(lines, word, 'zz', { matchCase: false, wholeWord: true, pattern: false, preserveCase: true })
    expect(preview.length).toBeGreaterThan(0)
    expect(preview[0]!.newText).not.toContain(word)
    const r = store.replaceTargets(preview.map((p) => ({ lineId: p.lineId, text: p.newText })))
    expect(r.ok).toBe(true)
  })
})
