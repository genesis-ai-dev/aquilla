// Key terms, deleted files, a file's name, group and milestones (src/state/textWork.ts): the website's endpoints and
// sync events, shown at once and sent through the phone's project-event outbox.

import { afterEach, describe, expect, test } from 'bun:test'
import { HttpServer } from '../src/data/httpServer'
import { setFetcher } from '../src/data/net'
import { SampleServer } from '../src/data/sampleServer'
import { MemoryStorage } from '../src/data/storage'
import { attachRefusal, milestonesWith, termsWith, TextWork, type Term } from '../src/state/textWork'

const ID = 'http://identity.test'
const SYNC = 'http://sync.test'
type Call = { url: string; method: string; body?: unknown; auth?: string }

function fakeNet(routes: (c: Call) => unknown) {
  const calls: Call[] = []
  setFetcher(async (url, init) => {
    const c: Call = { url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers.Authorization }
    calls.push(c)
    const data = url.endsWith('/api/v2/sync-token') ? { token: `sync-${(c.body as { fileId: string }).fileId}`, expiresIn: 900 } : routes(c)
    return { status: 200, ok: true, text: async () => JSON.stringify(data), headers: { get: () => null } }
  })
  return calls
}
afterEach(() => setFetcher((url, init) => fetch(url, init) as never))

function http(online = true) {
  const server = new HttpServer(ID, SYNC, 'Test')
  server.resume({ account: { id: '1', username: 'ana', email: '', name: 'Ana' }, token: 'jwt', server: ID, syncBase: SYNC })
  return new TextWork(new MemoryStorage(), () => server, () => online, () => 'ana')
}

describe('key terms', () => {
  test('read from the sync worker with a project token; deleted terms left out', async () => {
    const calls = fakeNet((c) => (c.url.includes('/concepts') ? { concepts: [{ conceptId: 'c1', sourceTerm: 'law', renderings: [{ rendering: 'ley', status: 'preferred' }], status: 'active' }, { conceptId: 'c2', sourceTerm: 'old', renderings: [], status: 'active', deletedAt: 5 }] } : {}))
    const tw = http()
    expect(await tw.loadTerms('p1')).toBeUndefined()
    expect(tw.terms('p1')!.map((t) => t.sourceTerm)).toEqual(['law'])
    const read = calls.find((c) => c.url.includes('/concepts'))!
    expect(read.url).toBe(`${SYNC}/api/v1/projects/p1/concepts`)
    expect(read.auth).toBe('Bearer sync-__project__')
  })
  test('adding sends term.create on the __project__ file; a contributor’s is a suggestion', async () => {
    const calls = fakeNet(() => ({ accepted: [], rejected: [] }))
    const tw = http()
    tw.addTerm('p1', 'covenant', ['pacto', 'alianza'], '', false)
    await tw.flush()
    const ev = (calls.find((c) => c.url === `${SYNC}/events`)!.body as { events: { kind: string; fileId: string; author: string; payload: Record<string, unknown> }[] }).events[0]!
    expect(ev.kind).toBe('term.create')
    expect(ev.fileId).toBe('__project__')
    expect(ev.author).toBe('ana')
    expect(ev.payload).toMatchObject({ sourceTerm: 'covenant', status: 'draft', renderings: [{ rendering: 'pacto', status: 'preferred' }, { rendering: 'alianza', status: 'admitted' }] })
  })
  test('a term stays on the list once it is sent (until the next read brings the server’s copy)', async () => {
    fakeNet((c) => (c.url.includes('/concepts') ? { concepts: [{ conceptId: 'c1', sourceTerm: 'law', renderings: [{ rendering: 'ley', status: 'preferred' }], status: 'active' }] } : { accepted: [], rejected: [] }))
    const tw = http()
    await tw.loadTerms('p1')
    tw.addTerm('p1', 'covenant', ['pacto'], '', true)
    await tw.flush()
    expect(tw.events.pending('p1')).toHaveLength(0)
    expect(tw.terms('p1')!.map((t) => t.sourceTerm).sort()).toEqual(['covenant', 'law'])
  })
  test('the sample keeps an added term on the list too', async () => {
    const tw = new TextWork(new MemoryStorage(), () => new SampleServer(), () => true, () => 'alice')
    await tw.loadTerms('s1')
    const before = tw.terms('s1')!.length
    tw.addTerm('s1', 'covenant', ['pacto'], '', true)
    await tw.flush()
    expect(tw.terms('s1')!.map((t) => t.sourceTerm)).toContain('covenant')
    expect(tw.terms('s1')!).toHaveLength(before + 1)
  })
  test('with no signal a change shows at once and waits on the phone', () => {
    fakeNet(() => ({}))
    const tw = http(false)
    expect(tw.addTerm('p1', 'grace', ['gracia'], '', true)).toContain('back online')
    expect(tw.terms('p1')!.map((t) => [t.sourceTerm, t.status])).toEqual([['grace', 'active']])
    expect(tw.events.pending('p1')).toHaveLength(1)
  })
  test('waiting changes apply over the last list: update, approve, delete', () => {
    const list: Term[] = [{ id: 'a', sourceTerm: 'law', renderings: [], status: 'draft' }, { id: 'b', sourceTerm: 'sin', renderings: [], status: 'active' }]
    const out = termsWith(list, [
      { kind: 'term.update', payload: { conceptId: 'a', renderings: [{ rendering: 'ley', status: 'preferred' }] } },
      { kind: 'term.approve', payload: { conceptId: 'a' } },
      { kind: 'term.delete', payload: { conceptId: 'b' } },
    ])
    expect(out).toEqual([{ id: 'a', sourceTerm: 'law', renderings: [{ rendering: 'ley', status: 'preferred' }], status: 'active' }])
  })
})

describe('deleted files', () => {
  test('a project’s trash, newest first; bringing one back is file.restore with that file’s token', async () => {
    const calls = fakeNet((c) => (c.url.includes('trash=1') ? { files: [{ fileId: 'f1', name: 'Ruth.usfm', deletedAt: 10 }, { fileId: 'f2', name: 'Jonah', deletedAt: 20 }] } : { rejected: [] }))
    const tw = http()
    await tw.loadDeleted('p1')
    const list = tw.deleted('p1')!
    expect(list.map((f) => f.name)).toEqual(['Jonah', 'Ruth'])
    tw.restore(list[1]!)
    expect(tw.deleted('p1')!.map((f) => f.name)).toEqual(['Jonah'])
    await tw.flush()
    const send = calls.find((c) => c.url === `${SYNC}/events`)!
    expect(send.auth).toBe('Bearer sync-f1')
    expect((send.body as { events: { kind: string; fileId: string }[] }).events[0]).toMatchObject({ kind: 'file.restore', fileId: 'f1' })
  })
  test('an organization’s deleted files come from identity', async () => {
    const calls = fakeNet(() => ({ files: [{ fileId: 'f1', name: 'Ruth', projectId: 'p1', projectName: 'Bible', deletedAt: 1 }] }))
    const tw = http()
    await tw.loadOrgDeleted('7')
    expect(calls[0]!.url).toBe(`${ID}/api/v2/orgs/7/deleted-files`)
    expect(calls[0]!.auth).toBe('Bearer jwt')
    expect(tw.orgDeleted('7')!.map((f) => f.projectName)).toEqual(['Bible'])
  })
  test('a file joined into another can’t come back on its own', () => {
    const tw = http()
    expect(tw.restore({ fileId: 'f', name: 'Ruth', projectId: 'p', deletedAt: 1, joinedInto: 'Bible' })).toContain('joined')
    expect(tw.events.pending()).toHaveLength(0)
  })
})

describe('a file’s name, group and milestones', () => {
  test('rename and group show at once and send file.rename / file.corpus.set', async () => {
    const calls = fakeNet(() => ({ rejected: [] }))
    const tw = http()
    tw.rename('p1', 'f1', 'Rut')
    tw.moveToGroup('p1', 'f1', 'Old Testament')
    expect(tw.fileName('p1', 'f1')).toBe('Rut')
    expect(tw.fileGroup('p1', 'f1')).toBe('Old Testament')
    await tw.flush()
    const evs = calls.filter((c) => c.url === `${SYNC}/events`).flatMap((c) => (c.body as { events: { kind: string; payload: unknown }[] }).events)
    expect(evs.map((e) => [e.kind, e.payload])).toEqual([
      ['file.rename', { name: 'Rut' }],
      ['file.corpus.set', { corpusMarker: 'Old Testament' }],
    ])
  })
  test('milestones: set and remove apply over the file’s list', () => {
    const base = [{ id: 'm1', name: 'Part 1', startCellId: 'a', endCellId: 'b' }]
    expect(milestonesWith(base, [{ kind: 'file.milestone.set', payload: { milestoneId: 'm2', name: 'Part 2', startCellId: 'c', endCellId: 'd' } }, { kind: 'file.milestone.remove', payload: { milestoneId: 'm1' } }]).map((m) => m.name)).toEqual(['Part 2'])
  })
  test('the sample keeps its own lists', async () => {
    const tw = new TextWork(new MemoryStorage(), () => new SampleServer(), () => true, () => 'alice')
    await tw.loadTerms('sample')
    const n = tw.terms('sample')!.length
    tw.addTerm('sample', 'mercy', ['misericordia'], '', true)
    await tw.flush()
    await tw.loadTerms('sample')
    expect(tw.terms('sample')!.length).toBe(n + 1)
    expect(tw.events.pending()).toHaveLength(0)
  })
})

describe('attached files', () => {
  test('the bytes go up with that file’s token, then cell.attachment.add on the line’s cell', async () => {
    const calls = fakeNet((c) => (c.url.includes('/attachments?') ? { attachments: [] } : { rejected: [] }))
    const tw = http()
    const ups: { url: string; auth: string; type: string }[] = []
    const said = await tw.attach('p1', 'f1', 'f1|c9', { name: 'scan.PDF', size: 1000, mimeType: 'application/pdf', path: '/tmp/scan.PDF' }, async (url, _p, _s, type, auth) => {
      ups.push({ url, auth, type })
      return { status: 200, body: '{}' }
    })
    expect(said).toBe('Attached “scan.PDF”.')
    expect(ups[0]!.url).toMatch(new RegExp(`^${SYNC}/attachments/p1/f1/[0-9a-f-]{36}\\.pdf$`))
    expect(ups[0]!.auth).toBe('Bearer sync-f1')
    expect(tw.attachments('p1', 'f1|c9')!.map((a) => a.name)).toEqual(['scan.PDF'])
    await tw.flush()
    const ev = calls.filter((c) => c.url === `${SYNC}/events`).flatMap((c) => (c.body as { events: { kind: string; cellId: string; fileId: string }[] }).events)[0]!
    expect(ev).toMatchObject({ kind: 'cell.attachment.add', cellId: 'c9', fileId: 'f1' })
  })
  test('only pictures and PDFs up to 25 MB; a failed upload sends no event', async () => {
    expect(attachRefusal({ size: 10, mimeType: 'image/svg+xml' })).toContain('pictures and PDFs')
    expect(attachRefusal({ size: 26 * 1024 * 1024, mimeType: 'image/png' })).toContain('too big')
    fakeNet(() => ({}))
    const tw = http()
    const said = await tw.attach('p1', 'f1', 'f1|c9', { name: 'a.png', size: 10, mimeType: 'image/png', path: '/a' }, async () => ({ status: 0, body: '' }))
    expect(said).toContain('didn’t go up')
    expect(tw.events.pending()).toHaveLength(0)
  })
})

describe('review Dec 16 #4: the cache is per account', () => {
  test('B doesn’t see A’s cached lists', async () => {
    const { MemoryStorage: M } = await import('../src/data/storage')
    const { SampleServer: S } = await import('../src/data/sampleServer')
    const storage = new M()
    let who = 'ana'
    const tw = new TextWork(storage, () => new S(), () => false, () => who)
    ;(tw as unknown as { cache: { terms: Record<string, unknown[]> } }).cache.terms.p = [{ id: 't', sourceTerm: 'x', renderings: [], status: 'active' }]
    ;(tw as unknown as { save(): void }).save()
    who = 'ben'
    expect((tw as unknown as { cache: { terms: Record<string, unknown[]> } }).cache.terms.p).toBeUndefined()
    const again = new TextWork(storage, () => new S(), () => false, () => 'ana')
    expect((again as unknown as { cache: { terms: Record<string, unknown[]> } }).cache.terms.p).toHaveLength(1)
  })
})
