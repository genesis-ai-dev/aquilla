// Review fixes of Dec 16 (imports, export, project setup): the phone calls the server the way the website does.

import { afterEach, describe, expect, test } from 'bun:test'
import { HttpServer } from '../src/data/httpServer'
import { setFetcher } from '../src/data/net'

const ID = 'http://identity.test'
const SYNC = 'http://sync.test'
type Call = { url: string; method: string; headers: Record<string, string>; body?: string }
/** Answers by URL: the sync token, then whatever `answer` says for the rest. */
function net(answer: (c: Call) => { status?: number; data?: unknown; text?: string } = () => ({})) {
  const calls: Call[] = []
  setFetcher(async (url, init) => {
    const c = { url, method: init.method, headers: init.headers, body: init.body }
    calls.push(c)
    if (url.endsWith('/api/v2/sync-token')) return { status: 200, ok: true, text: async () => JSON.stringify({ token: 'st', expiresIn: 3600 }), headers: { get: () => null } }
    const a = answer(c)
    const status = a.status ?? 200
    return { status, ok: status < 300, text: async () => a.text ?? JSON.stringify(a.data ?? {}), headers: { get: () => null } }
  })
  return calls
}
afterEach(() => setFetcher((url, init) => fetch(url, init) as never))
function server() {
  const s = new HttpServer(ID, SYNC, 'Test')
  s.resume({ account: { id: '1', username: 'ana', email: '', name: 'Ana' }, token: 'jwt', server: ID })
  return s
}

describe('USFM, as uploaded, writes the file’s own translation language (#14)', () => {
  test('the lane goes in ?lane=', async () => {
    const calls = net(() => ({ text: '\\id GEN' }))
    await server().exportSourceFile('p', 'f', { validatedOnly: false, lane: 'quy' })
    const get = calls.find((c) => c.url.includes('/files/f/source'))!
    expect(new URL(get.url).searchParams.get('lane')).toBe('quy')
  })
  test('no lane known: no ?lane= (the default lane, as before)', async () => {
    const calls = net(() => ({ text: '\\id GEN' }))
    await server().exportSourceFile('p', 'f', { validatedOnly: true })
    const get = calls.find((c) => c.url.includes('/files/f/source'))!
    expect(new URL(get.url).searchParams.has('lane')).toBe(false)
  })
})

import { MemoryStorage } from '../src/data/storage'
import { subtitleStart } from '../src/data/subtitles'
import { withoutSent } from '../src/components/import/logic'

describe('an import that stops part way carries on into the same file (#9)', () => {
  const file = { name: 'Big.txt', fileType: 'text' as const, orderedBy: 'sequence' as const, cells: Array.from({ length: 500 }, (_, i) => ({ value: `line ${i}` })) }
  test('a later part refused: the retry goes into the same file, not a second copy', async () => {
    const storage = new MemoryStorage()
    let posts = 0
    const calls = net((c) => {
      if (!c.url.endsWith('/events')) return {}
      posts++
      const events = JSON.parse(c.body!).events as { id: string }[]
      // The second part is refused the first time round
      return posts === 2 ? { data: { rejected: [{ id: events[0]!.id, reason: 'busy' }] } } : { data: {} }
    })
    await expect(server().importFile('p', file, storage)).rejects.toThrow('Try again to send the rest into the same file')
    const fileIdOf = (i: number) => (JSON.parse(calls.filter((c) => c.url.endsWith('/events'))[i]!.body!).events[0] as { fileId: string }).fileId
    const r = await server().importFile('p', file, storage)
    expect(r.fileId).toBe(fileIdOf(0))
    expect(fileIdOf(2)).toBe(fileIdOf(0))
  })
  test('the file itself refused: nothing is there, so a retry starts afresh', async () => {
    const keys = new Set<string>()
    const storage = new MemoryStorage()
    const set = storage.set.bind(storage)
    storage.set = (k, v) => (keys.add(k), set(k, v))
    let first = true
    net((c) => {
      if (!c.url.endsWith('/events')) return {}
      const events = JSON.parse(c.body!).events as { id: string }[]
      const r = first ? { data: { rejected: [{ id: events[0]!.id, reason: 'no' }] } } : { data: {} }
      first = false
      return r
    })
    await expect(server().importFile('p', file, storage)).rejects.toThrow('didn’t take the new file')
    expect([...keys].filter((k) => storage.get(k) !== undefined)).toEqual([])
  })
  test('books already sent are unticked, so trying again sends only the rest', () => {
    expect([...withoutSent(new Set(['GEN', 'EXO', 'LEV']), [{ bookCode: 'GEN' }, { bookCode: 'EXO' }, { bookCode: 'LEV' }], 2)]).toEqual(['LEV'])
  })
  test('subtitles: a file with the first cues already in carries on after them', () => {
    const cues = [{ text: 'a' }, { text: 'b' }, { text: 'c' }]
    const media = { cellId: 'm', medium: 'media', sequenceIndex: 0 }
    expect(subtitleStart([media], cues)).toEqual({ from: 0, anchorCellId: 'm', sequenceIndex: 1 })
    const partial = [media, { cellId: 'x1', medium: 'text', type: 'cue', value: 'a', sequenceIndex: 1 }, { cellId: 'x2', medium: 'text', type: 'cue', value: 'b', sequenceIndex: 2 }]
    expect(subtitleStart(partial, cues)).toEqual({ from: 2, anchorCellId: 'x2', sequenceIndex: 3 })
    // Other lines (not these cues): still refused, nothing doubles
    expect(subtitleStart([media, { cellId: 'y', medium: 'text', type: 'cue', value: 'zzz', sequenceIndex: 1 }], cues)).toEqual({ refusal: expect.stringMatching(/double/) })
    expect(subtitleStart([{ cellId: 'y', medium: 'text' }], cues)).toEqual({ refusal: expect.stringMatching(/no film/) })
  })
})

import { importFileOf, importLaneOf, parseSource, parsedCounts } from '../src/data/sourceParse'

describe('a bilingual file brings its translations (#15)', () => {
  test('a CSV’s translation column is counted and becomes each line’s first commit, in the lane', async () => {
    const [p] = await parseSource({ name: 'terms.csv', text: 'source,target\nHello,Hola\nBye,\n' })
    expect(parsedCounts(p!).translations).toBe(1)
    const f = importFileOf(p!)
    expect(f.translations).toEqual([{ index: 0, value: 'Hola' }])
    const calls = net(() => ({ data: {} }))
    const r = await server().importFile('p', f, undefined, { laneId: 'lane-es' })
    expect(r.translations).toBe(1)
    const events = calls.filter((c) => c.url.endsWith('/events')).flatMap((c) => JSON.parse(c.body!).events as { id: string; kind: string; cellId: string; parentId: string | null; payload: Record<string, unknown> }[])
    const create = events.find((e) => e.kind === 'source.cell.create')!
    const commit = events.find((e) => e.kind === 'target.cell.commit')!
    expect(commit).toMatchObject({ cellId: create.cellId, parentId: create.id, payload: { value: 'Hola', sourceEventId: create.id, laneId: 'lane-es' } })
    // Never inside the source line
    expect(create.payload.value).toBe('Hello')
    expect(events.indexOf(commit)).toBeGreaterThan(events.indexOf(create))
  })
  test('left out when the lane can’t be told', async () => {
    const [p] = await parseSource({ name: 'terms.csv', text: 'source,target\nHello,Hola\n' })
    const calls = net(() => ({ data: {} }))
    const r = await server().importFile('p', importFileOf(p!), undefined, { translations: false })
    expect(r.translations).toBe(0)
    expect(calls.some((c) => c.body?.includes('target.cell.commit'))).toBe(false)
  })
  test('which lane: the only one, none (default), the working one, or none of several', () => {
    expect(importLaneOf([])).toEqual({})
    expect(importLaneOf([{ id: 'a' }])).toEqual({ laneId: 'a' })
    expect(importLaneOf([{ id: 'a' }, { id: 'b' }], 'b')).toEqual({ laneId: 'b' })
    expect(importLaneOf([{ id: 'a' }, { id: 'b' }])).toEqual({ translations: false })
  })
})

describe('the file’s original is kept on the server (#16)', () => {
  const usfm = '\\id RUT\n\\c 1\n\\v 1 In the days.\n'
  test('PUT …/source with the picked bytes, after the lines', async () => {
    const [p] = await parseSource({ name: 'RUT.usfm', text: usfm })
    expect(p!.original).toEqual({ text: usfm, format: 'usfm' })
    const calls = net(() => ({ data: {} }))
    const r = await server().importFile('p', importFileOf(p!))
    expect(r.originalStored).toBe(true)
    const put = calls.find((c) => c.method === 'PUT')!
    expect(put.url).toMatch(/\/api\/v1\/projects\/p\/files\/[0-9a-f-]+\/source$/)
    expect(put.headers['X-Source-Format']).toBe('usfm')
    expect(put.headers['X-Artifact-Id']).toMatch(/^[0-9a-f-]{36}$/)
    expect(new TextDecoder().decode(put.body as unknown as Uint8Array)).toBe(usfm)
    expect(calls.indexOf(put)).toBeGreaterThan(calls.findIndex((c) => c.url.endsWith('/events')))
  })
  test('each book of a multi-book file keeps its own USFM', async () => {
    const files = await parseSource({ name: 'two.usfm', text: '\\id RUT\n\\c 1\n\\v 1 A.\n\\id JON\n\\c 1\n\\v 1 B.\n' })
    expect(files.map((f) => f.original?.text?.slice(0, 7))).toEqual(['\\id RUT', '\\id JON'])
  })
  test('refused for good (a role below Project lead): the import stands without it', async () => {
    const [p] = await parseSource({ name: 'RUT.usfm', text: usfm })
    net((c) => (c.method === 'PUT' ? { status: 403, data: { error: 'role too low' } } : { data: {} }))
    expect((await server().importFile('p', importFileOf(p!))).originalStored).toBe(false)
  })
  test('no answer: it says so, and the retry goes into the same file', async () => {
    const [p] = await parseSource({ name: 'RUT.usfm', text: usfm })
    const storage = new MemoryStorage()
    let fail = true
    const calls = net((c) => (c.method === 'PUT' && fail ? { status: 503, data: {} } : { data: {} }))
    await expect(server().importFile('p', importFileOf(p!), storage)).rejects.toThrow('the original file didn’t')
    fail = false
    const r = await server().importFile('p', importFileOf(p!), storage)
    const puts = calls.filter((c) => c.method === 'PUT')
    expect(puts.at(-1)!.url).toContain(`/files/${r.fileId}/source`)
    expect(puts[0]!.url).toBe(puts.at(-1)!.url)
  }, 20_000)
})
