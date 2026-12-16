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
