// Comment threads (area 7): replies, resolve and reopen, edit, delete, and the events the real server gets for them.

import { describe, expect, test } from 'bun:test'
import { makeSampleProject, SAMPLE_ME } from '../src/data/sample'
import { ProjectStore } from '../src/data/store'
import { MemoryStorage } from '../src/data/storage'
import { SampleTransport } from '../src/data/transport'
import { threadsOf, type Line } from '../src/data/types'
import { commentSig, eventsFor, type ServerCell } from '../src/data/cells'

function setup() {
  const data = makeSampleProject(1_000_000)
  const transport = new SampleTransport(data, { latencyMs: 1 })
  const store = new ProjectStore(data, SAMPLE_ME, transport, new MemoryStorage())
  return { store, transport }
}

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms))

describe('threads', () => {
  test('an old flat list reads as one thread; a reply joins it', () => {
    const { store } = setup()
    const line = store.chapterLines('ps1').find((l) => l.comments.length > 0)!
    const [thread] = threadsOf(line)
    expect(thread!.head.id).toBe(line.comments[0]!.id)
    expect(store.addComment(line.id, 'A reply', thread!.head.id).ok).toBe(true)
    const after = threadsOf(store.line(line.id)!)
    expect(after.length).toBe(1)
    expect(after[0]!.replies.at(-1)!.text).toBe('A reply')
    expect(after[0]!.replies.at(-1)!.pending).toBe(true)
  })

  test('a second thread on a line, then resolve and reopen each', () => {
    const { store } = setup()
    store.setRole(SAMPLE_ME, 'contributor')
    expect(store.addComment('ps1.6', 'First').ok).toBe(true)
    expect(store.addComment('ps1.6', 'Second').ok).toBe(true)
    let threads = threadsOf(store.line('ps1.6')!)
    expect(threads.length).toBe(2)
    expect(store.setThreadResolved('ps1.6', threads[0]!.head.id, true).ok).toBe(true)
    expect(store.line('ps1.6')!.commentsResolved).toBe(false)
    expect(store.setThreadResolved('ps1.6', threads[1]!.head.id, true).ok).toBe(true)
    expect(store.line('ps1.6')!.commentsResolved).toBe(true)
    expect(store.setThreadResolved('ps1.6', threads[0]!.head.id, false).ok).toBe(true)
    threads = threadsOf(store.line('ps1.6')!)
    expect(threads.map((t) => !!t.head.resolved)).toEqual([false, true])
  })

  test('edit and delete your own words; not someone else’s', () => {
    const { store } = setup()
    store.setRole(SAMPLE_ME, 'contributor')
    const theirs = store.chapterLines('ps1').find((l) => l.comments.length > 0 && l.comments[0]!.author !== SAMPLE_ME)!
    expect(store.editComment(theirs.id, theirs.comments[0]!.id, 'changed').ok).toBe(false)
    expect(store.deleteComment(theirs.id, theirs.comments[0]!.id).ok).toBe(false)
    store.addComment('ps1.6', 'Mine')
    const mine = store.line('ps1.6')!.comments.at(-1)!
    expect(store.editComment('ps1.6', mine.id, 'Mine, better').ok).toBe(true)
    expect(store.line('ps1.6')!.comments.at(-1)!.edited).toBe(true)
    expect(store.deleteComment('ps1.6', mine.id).ok).toBe(true)
    expect(store.line('ps1.6')!.comments.at(-1)!.deleted).toBe(true)
    store.undo()
    expect(store.line('ps1.6')!.comments.at(-1)!.deleted).toBeFalsy()
  })

  test('waiting comments stop waiting once the server has them', async () => {
    const { store } = setup()
    store.addComment('ps1.6', 'Sent soon')
    expect(store.line('ps1.6')!.comments.at(-1)!.pending).toBe(true)
    await store.syncNow()
    await tick()
    expect(store.line('ps1.6')!.comments.at(-1)!.pending).toBe(false)
  })

  test('the Comments page lists every thread, newest first', () => {
    const { store } = setup()
    store.addComment('ps1.6', 'Newest')
    const all = store.allThreads()
    expect(all[0]!.thread.head.text).toBe('Newest')
    expect(all.length).toBeGreaterThan(1)
  })
})

describe('comment events for the real server', () => {
  const base: ServerCell = {
    fileId: 'f',
    cellId: 'c1',
    target: 'x',
    targetEventId: 'e1',
    sourceEventId: 's1',
    targetLang: 'es',
    laneId: null,
    validated: false,
    hidden: false,
    commentIds: ['0190a0b0-0000-7000-8000-000000000001'],
    commentSigs: { '0190a0b0-0000-7000-8000-000000000001': commentSig({ text: 'Hi', resolved: false }) },
  }
  const line = (comments: Line['comments']): Line => ({
    id: 'f|c1',
    chapterId: 'ch',
    kind: 'verse',
    verse: 1,
    source: 's',
    target: 'x',
    isAiDraft: false,
    validations: [],
    comments,
    commentsResolved: false,
    history: [],
    isHidden: false,
    rev: 1,
  })
  const head = { id: '0190a0b0-0000-7000-8000-000000000001', author: 'alice', at: 1, text: 'Hi', parentId: null }
  let n = 0
  const id = () => `ev-${++n}`

  test('a reply is created with its thread', () => {
    const ev = eventsFor(base, line([head, { id: '0190a0b0-0000-7000-8000-000000000002', author: 'dev', at: 2, text: 'Yes', parentId: head.id }]), 'dev', 'p', id, 5)
    expect(ev.map((e) => e.kind)).toEqual(['comment.create'])
    expect((ev[0]!.payload as { parentCommentId: string }).parentCommentId).toBe(head.id)
  })

  test('resolve, edit and delete become their own events', () => {
    expect(eventsFor(base, line([{ ...head, resolved: true }]), 'dev', 'p', id, 5).map((e) => e.kind)).toEqual(['comment.resolve'])
    expect(eventsFor(base, line([{ ...head, text: 'Hello', edited: true }]), 'dev', 'p', id, 5).map((e) => e.kind)).toEqual(['comment.edit'])
    expect(eventsFor(base, line([{ ...head, text: '', deleted: true }]), 'dev', 'p', id, 5).map((e) => e.kind)).toEqual(['comment.delete'])
    expect(eventsFor(base, line([head]), 'dev', 'p', id, 5)).toEqual([])
  })
})

import { fromWireMentions, mentionsUser, toWireMentions } from '../src/data/cells'

test('@mentions go out in the website’s @[username] form and read back plain', () => {
  expect(toWireMentions('@alice can you look? cc @bob.k.')).toBe('@[alice] can you look? cc @[bob.k].')
  expect(toWireMentions('write to ana@example.org')).toBe('write to ana@example.org')
  expect(fromWireMentions('@[alice] can you look?')).toBe('@alice can you look?')
  expect(mentionsUser('@[dev] hi', 'dev')).toBe(true)
  expect(mentionsUser('@dev hi', 'dev')).toBe(true)
  expect(mentionsUser('@developer hi', 'dev')).toBe(false)
})
