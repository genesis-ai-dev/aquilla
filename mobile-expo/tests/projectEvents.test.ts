// The phone's outbox for project changes that aren't a line's words (src/data/projectEvents.ts).

import { describe, expect, test } from 'bun:test'
import { ProjectEvents, PROJECT_FILE, type ProjectEvent } from '../src/data/projectEvents'
import { ServerError } from '../src/data/server'
import { MemoryStorage } from '../src/data/storage'

function setup(answer: (fileId: string, events: ProjectEvent[]) => { rejected: { id: string; reason: string }[] } | Error) {
  const sent: { fileId: string; kinds: string[] }[] = []
  const storage = new MemoryStorage()
  const q = new ProjectEvents(
    storage,
    async (_p, fileId, events) => {
      const a = answer(fileId, events)
      if (a instanceof Error) throw a
      sent.push({ fileId, kinds: events.map((e) => e.kind) })
      return a
    },
    () => 'ana',
  )
  return { q, sent, storage }
}

describe('project events', () => {
  test('sent in the order made, one request per run of the same file', async () => {
    const { q, sent } = setup(() => ({ rejected: [] }))
    q.add('p', 'f1', 'file.rename', { name: 'Rut' }, 'Rename')
    q.add('p', 'f1', 'file.corpus.set', { corpusMarker: 'OT' }, 'Group')
    q.add('p', PROJECT_FILE, 'term.create', { conceptId: 'c' }, 'Term')
    await q.flush()
    expect(sent).toEqual([{ fileId: 'f1', kinds: ['file.rename', 'file.corpus.set'] }, { fileId: PROJECT_FILE, kinds: ['term.create'] }])
    expect(q.pending()).toEqual([])
  })
  test('with no connection everything stays, and survives a restart', async () => {
    const { q, storage } = setup(() => new ServerError('offline', 'offline'))
    const e = q.add('p', 'f1', 'file.rename', { name: 'Rut' }, 'Rename')
    await q.flush()
    expect(q.pending().map((w) => w.event.id)).toEqual([e.id])
    const again = new ProjectEvents(storage, async () => ({ rejected: [] }), () => 'ana')
    expect(again.pending()[0]!.event).toEqual(e)
    expect(e.author).toBe('ana')
  })
  test('a refusal is dropped and reported; the rest still go', async () => {
    const { q } = setup((_f, events) => ({ rejected: events.filter((x) => x.kind === 'file.restore').map((x) => ({ id: x.id, reason: 'forbidden' })) }))
    q.add('p', 'f1', 'file.restore', {}, 'Bring back Ruth')
    q.add('p', 'f2', 'file.rename', { name: 'Jonás' }, 'Rename')
    const r = await q.flush()
    expect(r.refused).toEqual([{ said: 'Bring back Ruth', reason: 'forbidden' }])
    expect(q.pending()).toEqual([])
  })
  test('a whole request refused for good drops that run only', async () => {
    const { q } = setup((f) => (f === 'f1' ? new ServerError('Not allowed', 'refused', 403) : { rejected: [] }))
    q.add('p', 'f1', 'file.restore', {}, 'Bring back')
    q.add('p', 'f2', 'file.rename', { name: 'x' }, 'Rename')
    const r = await q.flush()
    expect(r.refused.map((x) => x.said)).toEqual(['Bring back'])
    expect(q.pending()).toEqual([])
  })
})

describe('review Dec 16: per account (#4) and busy servers (#7)', () => {
  test('A’s waiting changes are never sent with B signed in, and B doesn’t see them', async () => {
    const storage = new MemoryStorage()
    let who = 'ana'
    const sentAs: string[] = []
    const q = new ProjectEvents(storage, async (_p, _f, events) => {
      sentAs.push(`${who}:${events.map((e) => e.author).join(',')}`)
      return { rejected: [] }
    }, () => who)
    q.add('p', 'f1', 'file.rename', { name: 'Rut' }, 'Rename')
    who = 'ben'
    expect(q.pending()).toEqual([])
    await q.flush()
    expect(sentAs).toEqual([])
    who = 'ana'
    expect(q.pending()).toHaveLength(1)
    await q.flush()
    expect(sentAs).toEqual(['ana:ana'])
  })
  test('the old shared list goes to each event’s author', () => {
    const storage = new MemoryStorage()
    const ev = (author: string, id: string) => ({ event: { id, schemaVersion: 1, kind: 'term.create', projectId: 'p', fileId: PROJECT_FILE, cellId: null, parentId: null, author, payload: {}, clientTs: 1 }, said: id })
    storage.set('aquilla.projectEvents.v1', JSON.stringify([ev('ana', 'a1'), ev('ben', 'b1')]))
    let who = 'ben'
    const q = new ProjectEvents(storage, async () => ({ rejected: [] }), () => who)
    expect(q.pending().map((w) => w.event.id)).toEqual(['b1'])
    who = 'ana'
    expect(q.pending().map((w) => w.event.id)).toEqual(['a1'])
    expect(storage.get('aquilla.projectEvents.v1')).toBeUndefined()
  })
  test('a 5xx or 429 refusal keeps the change for the next send; a 4xx drops it', async () => {
    let busy = true
    const { q } = setup((_f, events) => ({
      rejected: events.flatMap((e) => (e.kind === 'file.rename' && busy ? [{ id: e.id, reason: 'overloaded', status: 503 }] : e.kind === 'file.restore' ? [{ id: e.id, reason: 'forbidden', status: 403 }] : [])) as { id: string; reason: string }[],
    }))
    q.add('p', 'f1', 'file.restore', {}, 'Bring back')
    q.add('p', 'f1', 'file.rename', { name: 'Rut' }, 'Rename')
    const r = await q.flush()
    expect(r.refused.map((x) => x.said)).toEqual(['Bring back'])
    expect(q.pending().map((w) => w.said)).toEqual(['Rename'])
    busy = false
    await q.flush()
    expect(q.pending()).toEqual([])
  })
})

test('an event the server keeps answering "not now" is dropped after a few tries, so it can’t hold up the rest', async () => {
  const { MAX_TRIES } = await import('../src/data/projectEvents')
  const { q } = setup((_f, events) => ({ rejected: events.filter((e) => e.kind === 'file.rename').map((e) => ({ id: e.id, reason: 'boom', status: 500 })) as { id: string; reason: string }[] }))
  q.add('p', 'f1', 'file.rename', { name: 'Rut' }, 'Rename')
  q.add('p', 'f2', 'file.restore', {}, 'Bring back')
  let r = { refused: [] as { said: string }[] }
  for (let i = 0; i < MAX_TRIES; i++) r = await q.flush()
  expect(r.refused.map((x) => x.said)).toEqual(['Rename'])
  await q.flush()
  expect(q.pending()).toEqual([])
})
