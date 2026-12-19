// Line changes made on the phone reach the server (Dec 16): insert above/below, remove (and Undo it), split at
// quotes, hide/show and a label, sent as the website's events (data/structure.ts, cells.ts eventsFor), offline first
// and sent later. Proven against a fake sync worker that keeps the anchor chain and refuses a chained event whose
// parent isn't the row's head (the server's AD-2 rule), so a wrong anchor or parent fails here as it would there.

import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { fileFromRows, type CellRow } from '../src/data/cells'
import { HttpServer, HttpSyncTransport } from '../src/data/httpServer'
import { setFetcher, setProbeUrl, type Fetcher } from '../src/data/net'
import { MemoryStorage } from '../src/data/storage'
import { ProjectStore } from '../src/data/store'
import { planStructure, walkChain, type SourceRow } from '../src/data/structure'
import type { ProjectData } from '../src/data/types'

// ---------------------------------------------------------------- a fake sync worker

type Row = { cellId: string; anchorCellId: string | null; eventId: string; value: string; sequenceIndex: number | null; hidden: boolean; metadata: Record<string, unknown>; type: string | null; valueHtml?: string | null; startMs?: number; endMs?: number }
type Target = { eventId: string; value: string; validated: boolean; valueHtml?: string | null; sourceEventId?: string | null }
type Ev = { id: string; kind: string; cellId: string; parentId: string | null; payload: Record<string, unknown> }

class FakeSync {
  rows = new Map<string, Row>()
  targets = new Map<string, Target>()
  archive = new Map<string, { row: Row; target?: Target }>()
  seen = new Set<string>()
  log: Ev[] = []
  seq = 100
  /** Refuses an event for good (a test's server rule): its status and reason, or nothing. */
  refuse: (e: Ev) => { status: number; reason: string } | undefined = () => undefined
  posts: { url: string; body: unknown }[] = []

  constructor(cells: { id: string; text: string; target?: string }[]) {
    let prev: string | null = null
    cells.forEach((c, i) => {
      this.rows.set(c.id, { cellId: c.id, anchorCellId: prev, eventId: `src-${c.id}`, value: c.text, sequenceIndex: i, hidden: false, metadata: {}, type: null })
      if (c.target) this.targets.set(c.id, { eventId: `tgt-${c.id}`, value: c.target, validated: false })
      prev = c.id
    })
  }

  order(): string[] {
    return walkChain([...this.rows.values()].map((r) => ({ cellId: r.cellId, anchorCellId: r.anchorCellId, eventId: r.eventId })))
  }

  cellRows(): CellRow[] {
    const out: CellRow[] = []
    for (const id of this.order()) {
      const r = this.rows.get(id)!
      const span = r.startMs !== undefined ? { startMs: r.startMs, endMs: r.endMs } : {}
      out.push({ cellId: id, side: 'source', value: r.value, valueHtml: r.valueHtml ?? null, type: r.type, canonicalRef: null, eventId: r.eventId, sourceEventId: null, lastEditor: 'alice', lastEditAt: 1, validated: false, sequenceIndex: r.sequenceIndex, anchorCellId: r.anchorCellId, hidden: r.hidden, metadata: r.metadata, ...span })
      const t = this.targets.get(id)
      if (t) out.push({ cellId: id, side: 'target', targetLang: 'es', laneId: null, value: t.value, valueHtml: t.valueHtml ?? null, type: null, canonicalRef: null, eventId: t.eventId, sourceEventId: r.eventId, lastEditor: 'alice', lastEditAt: 1, validated: t.validated, ...span })
    }
    return out
  }

  /** One event, as the sync worker applies it: chained kinds need the row's head as their parent, else stale. */
  apply(e: Ev): 'ok' | 'stale' | string {
    if (this.seen.has(e.id)) return 'ok'
    const no = this.refuse(e)
    if (no) return `${no.status}:${no.reason}`
    const row = this.rows.get(e.cellId)
    const head = (want: string | null | undefined) => (e.parentId === want ? null : 'stale')
    switch (e.kind) {
      case 'source.cell.create': {
        if (row) return 'cell exists'
        const p = e.payload as { anchorCellId: string | null; value: string; sequenceIndex?: number; metadata?: Record<string, unknown>; type?: string }
        if (p.anchorCellId && !this.rows.has(p.anchorCellId)) return 'anchor missing'
        this.rows.set(e.cellId, { cellId: e.cellId, anchorCellId: p.anchorCellId, eventId: e.id, value: p.value, sequenceIndex: p.sequenceIndex ?? null, hidden: false, metadata: p.metadata ?? {}, type: p.type ?? null })
        break
      }
      case 'source.cell.commit':
      case 'source.cell.reorder':
      case 'source.cell.delete': {
        if (!row) return 'no row'
        if (head(row.eventId)) return 'stale'
        if (e.kind === 'source.cell.commit') row.value = (e.payload as { value: string }).value
        if (e.kind === 'source.cell.reorder') {
          const a = (e.payload as { anchorCellId: string | null }).anchorCellId
          if (a && !this.rows.has(a)) return 'anchor missing'
          row.anchorCellId = a
        }
        row.eventId = e.id
        if (e.kind === 'source.cell.delete') {
          this.archive.set(e.id, { row: { ...row, eventId: e.parentId! }, target: this.targets.get(e.cellId) })
          this.rows.delete(e.cellId)
          this.targets.delete(e.cellId)
        }
        break
      }
      case 'source.cell.restore': {
        if (row) return 'live row'
        const id = (e.payload as { deleteEventId?: string }).deleteEventId ?? [...this.archive.keys()].reverse().find((k) => this.archive.get(k)!.row.cellId === e.cellId)
        const a = id ? this.archive.get(id) : undefined
        if (!a) return 'nothing to restore'
        this.rows.set(e.cellId, { ...a.row })
        if (a.target) this.targets.set(e.cellId, { ...a.target })
        this.archive.delete(id!)
        break
      }
      case 'source.cell.visibility.set':
        if (!row || e.parentId !== null) return 'bad'
        row.hidden = (e.payload as { hidden: boolean }).hidden
        break
      case 'cell.label.set': {
        if (!row || e.parentId !== null) return 'bad'
        const label = (e.payload as { label: string | null }).label
        if (label) row.metadata = { ...row.metadata, cellLabel: label }
        else delete row.metadata.cellLabel
        break
      }
      case 'cell.retime': {
        if (!row || e.parentId !== null) return 'bad'
        const p = e.payload as { startMs: number; endMs: number }
        row.startMs = p.startMs
        row.endMs = p.endMs
        break
      }
      case 'target.cell.create':
        if (!row || this.targets.has(e.cellId)) return 'bad create'
        this.targets.set(e.cellId, { eventId: e.id, value: (e.payload as { value: string }).value, validated: false })
        break
      case 'target.cell.commit': {
        const t = this.targets.get(e.cellId)
        // A row's first translation chains on its source create (the website's getCommitHandle)
        if (!t) {
          if (!row) return 'no target'
          const p = e.payload as { value: string; valueHtml?: string; sourceEventId?: string }
          this.targets.set(e.cellId, { eventId: e.id, value: p.value, validated: false, valueHtml: p.valueHtml ?? null, sourceEventId: p.sourceEventId ?? null })
          break
        }
        if (head(t.eventId)) return 'stale'
        const p = e.payload as { value: string; valueHtml?: string; sourceEventId?: string }
        this.targets.set(e.cellId, { eventId: e.id, value: p.value, validated: false, valueHtml: p.valueHtml ?? null, sourceEventId: p.sourceEventId ?? null })
        break
      }
      case 'cell.validate':
      case 'cell.unvalidate': {
        const t = this.targets.get(e.cellId)
        if (t) t.validated = e.kind === 'cell.validate'
        break
      }
      default:
        return `unexpected ${e.kind}`
    }
    this.seen.add(e.id)
    this.log.push(e)
    this.seq += 1
    return 'ok'
  }

  fetcher(): Fetcher {
    const answer = (status: number, body: unknown) => ({ status, ok: status < 300, text: async () => JSON.stringify(body), headers: { get: () => null } })
    return async (url, init) => {
      if (url.endsWith('/health')) return answer(200, { ok: true })
      if (url.includes('/sync-token')) return answer(200, { token: 'tok', expiresIn: 900 })
      if (url.endsWith('/events')) {
        const { events } = JSON.parse(init.body!) as { events: Ev[] }
        const accepted: { id: string }[] = []
        const rejected: { id: string; status: number; reason: string }[] = []
        const stale: { id: string }[] = []
        for (const e of events) {
          const r = this.apply(e)
          if (r === 'ok') accepted.push({ id: e.id })
          else if (r === 'stale') stale.push({ id: e.id })
          else if (/^\d{3}:/.test(r)) rejected.push({ id: e.id, status: Number(r.slice(0, 3)), reason: r.slice(4) })
          else rejected.push({ id: e.id, status: 409, reason: r })
        }
        return answer(200, { accepted, rejected, stale })
      }
      if (url.includes('/cells')) {
        if (url.includes('since=')) return answer(200, { delta: true, cells: [], changedCellIds: [], maxServerSeq: this.seq, projectEpoch: 'e' })
        return answer(200, { cells: this.cellRows(), nextCursor: null, maxServerSeq: this.seq, projectEpoch: 'e' })
      }
      if (url.includes('/comments')) return answer(200, { comments: [] })
      if (url.includes('/split-casts')) {
        this.posts.push({ url, body: JSON.parse(init.body!) })
        return answer(200, { changed: true })
      }
      if (url.endsWith('/settings')) return answer(200, { lanes: [{ id: 'lane-src', role: 'source', language: 'English' }, { id: 'lane-es', role: 'target', language: 'Spanish' }] })
      return answer(404, 'no')
    }
  }
}

// ---------------------------------------------------------------- the phone, opened on the fake server's file

const ids = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`)

function open(server: FakeSync, targetLanguage = 'es') {
  const meta = { fileId: 'f1', name: 'Notes', sourceLanguage: 'en', targetLanguage }
  const part = fileFromRows(meta, server.cellRows(), [])
  const data: ProjectData = { id: 'p1', name: 'P', people: [{ id: 'dev', name: 'dev', role: 'maintainer' }], files: { f1: part.file }, chapters: part.chapters, lines: part.lines, otherBibles: [], policy: { cellEditingFloor: 'maintainer' } } as ProjectData
  const http = new HttpServer('http://id', 'http://sync', 'Test')
  http.resume({ account: { id: '1', username: 'dev', email: '', name: 'Dev' }, token: 'jwt', server: 'http://id', syncBase: 'http://sync' })
  const storage = new MemoryStorage()
  storage.set('aquilla.serverstate.v1', JSON.stringify({ cells: part.server, cursors: { f1: { seq: server.seq, epoch: 'e' } }, files: ['f1'], commentsSeen: [] }))
  const t = new HttpSyncTransport(http, 'p1', storage)
  const store = new ProjectStore(data, 'dev', t, storage)
  const chapterId = Object.keys(part.chapters)[0]!
  const lineOf = (cellId: string) => `f1|${cellId}`
  const phoneOrder = () => store.chapter(chapterId).lineIds.map((id) => id.slice(3))
  return { store, t, lineOf, phoneOrder }
}

setProbeUrl('http://sync/health')
afterAll(() => {
  setProbeUrl(undefined)
  setFetcher((url, init) => fetch(url, init) as never)
})

let server: FakeSync
beforeEach(() => {
  server = new FakeSync(ids('c', 4).map((id) => ({ id, text: `Source ${id}`, target: `Target ${id}` })))
  setFetcher(server.fetcher())
})

// ---------------------------------------------------------------- the plan alone

describe('the plan, as the website makes it', () => {
  const rows = (): SourceRow[] => ['a', 'b', 'c'].map((id, i) => ({ cellId: id, anchorCellId: i ? ['a', 'b', 'c'][i - 1]! : null, eventId: `e-${id}`, sequenceIndex: i }))
  const base = { projectId: 'p', fileId: 'f', author: 'dev', now: 5, removed: new Set<string>(), sourceEdits: new Map<string, string>(), newId: (k: string) => `id(${k.split('|')[0]}:${k.split('|')[1]})` }

  test('insert below the middle row: one create on it, and the row after re-pointed onto the new one', () => {
    const plan = planStructure({ ...base, rows: rows(), added: new Map([['n', { value: '' }]]), orders: [['a', 'b', 'n', 'c']] })
    expect(plan.events.map((e) => [e.kind, e.cellId, e.parentId, (e.payload as { anchorCellId?: unknown }).anchorCellId])).toEqual([
      ['source.cell.create', 'n', null, 'b'],
      ['source.cell.reorder', 'c', 'e-c', 'n'],
    ])
    const create = plan.events[0]!.payload as { sequenceIndex: number; metadata: { aquillaOrigin: { kind: string } } }
    expect(create.sequenceIndex).toBe(1.5)
    expect(create.metadata.aquillaOrigin.kind).toBe('user-insert')
  })

  test('insert above the first row: the new row heads the file and the old head follows it', () => {
    const plan = planStructure({ ...base, rows: rows(), added: new Map([['n', { value: '' }]]), orders: [['n', 'a', 'b', 'c']] })
    expect(plan.events.map((e) => [e.kind, e.cellId, (e.payload as { anchorCellId?: unknown }).anchorCellId])).toEqual([
      ['source.cell.create', 'n', null],
      ['source.cell.reorder', 'a', 'n'],
    ])
  })

  test('remove: the row after is re-pointed first, then the delete on the removed row’s head', () => {
    const plan = planStructure({ ...base, rows: rows(), added: new Map(), removed: new Set(['b']), orders: [['a', 'c']] })
    expect(plan.events.map((e) => [e.kind, e.cellId, e.parentId])).toEqual([
      ['source.cell.reorder', 'c', 'e-c'],
      ['source.cell.delete', 'b', 'e-b'],
    ])
    expect((plan.events[0]!.payload as { anchorCellId: string }).anchorCellId).toBe('a')
  })

  test('split: the row’s own commit, the pieces chained after it, and the follower moved onto the last piece', () => {
    const plan = planStructure({
      ...base,
      rows: rows(),
      added: new Map([
        ['p1', { value: '“Go.”', splitFrom: 'a' }],
        ['p2', { value: 'he said.', splitFrom: 'a' }],
      ]),
      sourceEdits: new Map([['a', 'Then']]),
      orders: [['a', 'p1', 'p2', 'b', 'c']],
    })
    expect(plan.events.map((e) => [e.kind, e.cellId, e.parentId, (e.payload as { anchorCellId?: unknown }).anchorCellId])).toEqual([
      ['source.cell.create', 'p1', null, 'a'],
      ['source.cell.create', 'p2', null, 'p1'],
      ['source.cell.commit', 'a', 'e-a', undefined],
      ['source.cell.reorder', 'b', 'e-b', 'p2'],
    ])
    expect((plan.events[0]!.payload as { metadata: { aquillaOrigin: { splitFrom: string } } }).metadata.aquillaOrigin.splitFrom).toBe('a')
  })

  test('a new line with no neighbour the server has is not sent', () => {
    const plan = planStructure({ ...base, rows: rows(), added: new Map([['n', { value: '' }]]), orders: [['n']] })
    expect(plan.events).toHaveLength(0)
    expect(plan.unplaced).toEqual(['n'])
  })
})

// ---------------------------------------------------------------- the phone and the fake server, end to end

describe('line changes reach the server (offline first, sent later)', () => {
  test('insert above and below, with words typed into the new line, sent when the connection comes back', async () => {
    const { store, t, lineOf, phoneOrder } = open(server)
    t.setOnline(false)
    const below = store.insertLine(lineOf('c2'), 'below')
    const above = store.insertLine(lineOf('c1'), 'above')
    expect(below.ok && above.ok).toBe(true)
    store.editTarget(below.lineId!, 'Nueva línea')
    await store.syncNow()
    expect(server.log).toHaveLength(0)
    expect(store.waitingCount).toBeGreaterThan(0)

    t.setOnline(true)
    await store.syncNow()
    expect(store.waitingCount).toBe(0)
    expect(server.order()).toEqual(phoneOrder())
    expect(server.order()).toHaveLength(6)
    const newCell = below.lineId!.slice(3)
    expect(server.targets.get(newCell)?.value).toBe('Nueva línea')
    expect(server.rows.get(newCell)?.metadata.aquillaOrigin).toMatchObject({ kind: 'user-insert' })
    store.dispose()
  })

  test('remove, then Undo after it was sent: the same row comes back (restore), in its place, with its translation', async () => {
    const { store, lineOf, phoneOrder } = open(server)
    store.removeLine(lineOf('c2'))
    await store.syncNow()
    expect(server.rows.has('c2')).toBe(false)
    expect(server.order()).toEqual(['c1', 'c3', 'c4'])
    expect(server.log.map((e) => e.kind)).toEqual(['source.cell.reorder', 'source.cell.delete'])

    store.undo()
    await store.syncNow()
    expect(server.order()).toEqual(phoneOrder())
    expect(server.order()).toEqual(['c1', 'c2', 'c3', 'c4'])
    expect(server.targets.get('c2')?.value).toBe('Target c2')
    expect(server.log.map((e) => e.kind)).toContain('source.cell.restore')
    store.dispose()
  })

  test('split at quotes: the line keeps its id as the first piece, the rest are new rows after it', async () => {
    server = new FakeSync([
      { id: 'c1', text: 'Jesus said, “Follow me.” And they went.', target: 'Jesús dijo, «Sígueme.» Y fueron.' },
      { id: 'c2', text: 'Next.' },
    ])
    setFetcher(server.fetcher())
    const { store, lineOf, phoneOrder } = open(server)
    expect(store.splitAtQuotes(lineOf('c1')).ok).toBe(true)
    expect(store.chapter(store.line(lineOf('c1'))!.chapterId).lineIds).toHaveLength(4)
    await store.syncNow()
    expect(store.waitingCount).toBe(0)
    expect(server.order()).toEqual(phoneOrder())
    expect(server.order().map((id) => server.rows.get(id)!.value)).toEqual(['Jesus said,', '“Follow me.”', 'And they went.', 'Next.'])
    // The translation splits the same way, so each piece has its part (the website's "divided")
    expect(server.order().slice(0, 3).map((id) => server.targets.get(id)?.value)).toEqual(['Jesús dijo,', '«Sígueme.»', 'Y fueron.'])
    expect(server.rows.get(server.order()[1]!)!.metadata.aquillaOrigin).toMatchObject({ kind: 'user-insert', splitFrom: 'c1' })
    store.dispose()
  })

  test('hide, show and a label are sent as the website’s visibility and label events', async () => {
    const { store, lineOf } = open(server)
    store.setHidden(lineOf('c3'), true)
    store.setLabel(lineOf('c1'), 'Poetry')
    await store.syncNow()
    expect(server.rows.get('c3')!.hidden).toBe(true)
    expect(server.rows.get('c1')!.metadata.cellLabel).toBe('Poetry')
    store.setHidden(lineOf('c3'), false)
    store.setLabel(lineOf('c1'), '')
    await store.syncNow()
    expect(server.rows.get('c3')!.hidden).toBe(false)
    expect(server.rows.get('c1')!.metadata.cellLabel).toBeUndefined()
    // Each was one event with no parent, nothing else
    expect(server.log.map((e) => [e.kind, e.parentId])).toEqual([
      ['source.cell.visibility.set', null],
      ['cell.label.set', null],
      ['source.cell.visibility.set', null],
      ['cell.label.set', null],
    ])
    store.dispose()
  })

  test('a label already on the server shows on the phone', () => {
    server.rows.get('c2')!.metadata = { cellLabel: 'Narrator' }
    const { store, lineOf } = open(server)
    expect(store.line(lineOf('c2'))!.label).toBe('Narrator')
    store.dispose()
  })

  test('someone re-pointed the rows at the same moment: planned again from a fresh read, nothing lost', async () => {
    const { store, lineOf, phoneOrder } = open(server)
    store.insertLine(lineOf('c2'), 'below')
    // The first send meets a head that moved (someone else's re-point of c3 onto itself lands first)
    let first = true
    let sends = 0
    const real = server.fetcher()
    setFetcher(async (url, init) => {
      if (url.endsWith('/events')) sends += 1
      if (first && url.endsWith('/events')) {
        first = false
        const c3 = server.rows.get('c3')!
        server.apply({ id: 'theirs', kind: 'source.cell.reorder', cellId: 'c3', parentId: c3.eventId, payload: { anchorCellId: 'c2' } })
      }
      return real(url, init)
    })
    await store.syncNow()
    expect(store.waitingCount).toBe(0)
    expect(server.order()).toEqual(phoneOrder())
    // Their re-point is kept, mine went in on top of it in a second send
    expect(server.log.map((e) => e.id)).toContain('theirs')
    expect(sends).toBe(2)
    expect(server.log.filter((e) => e.kind === 'source.cell.create')).toHaveLength(1)
    store.dispose()
  })

  test('words typed on a new line in a file nobody has translated yet name the project’s one translation lane', async () => {
    server = new FakeSync(ids('c', 3).map((id) => ({ id, text: `Source ${id}` })))
    setFetcher(server.fetcher())
    // The file declares no translation language either (as a fresh import on the local stack did)
    const { store, lineOf, phoneOrder } = open(server, '')
    const n = store.insertLine(lineOf('c1'), 'below')
    store.editTarget(n.lineId!, 'Hola')
    await store.syncNow()
    expect(store.waitingCount).toBe(0)
    expect(server.order()).toEqual(phoneOrder())
    const create = server.log.find((e) => e.kind === 'target.cell.create')!
    expect(create.payload).toMatchObject({ value: 'Hola', laneId: 'lane-es', targetLang: 'Spanish' })
    store.dispose()
  })

  test('removing several lines and inserting between them, all offline, ends in the phone’s order', async () => {
    const { store, t, lineOf, phoneOrder } = open(server)
    t.setOnline(false)
    store.removeLine(lineOf('c2'))
    const n = store.insertLine(lineOf('c3'), 'above')
    store.removeLine(lineOf('c4'))
    store.insertLine(n.lineId!, 'below')
    t.setOnline(true)
    await store.syncNow()
    expect(store.waitingCount).toBe(0)
    expect(server.order()).toEqual(phoneOrder())
    expect(server.order()).toHaveLength(4)
    store.dispose()
  })
})

// ---------------------------------------------------------------- review Dec 16 (#1, #2, #3, #5, #6, #30)

describe('review Dec 16: splits, partial refusals and fields changed on a computer', () => {
  const quoted = { id: 'c1', text: 'Jesus said, “Follow me.” And they went.', target: 'Jesús dijo, «Sígueme.» Y fueron.' }

  test('#1 a source corrected on a computer after the phone read it: the split is refused, nothing is sent', async () => {
    server = new FakeSync([quoted, { id: 'c2', text: 'Next.' }])
    setFetcher(server.fetcher())
    const { store, t, lineOf } = open(server)
    const notes: string[] = []
    store.onNotice((n) => notes.push(n))
    t.setOnline(false)
    expect(store.splitAtQuotes(lineOf('c1')).ok).toBe(true)
    // Meanwhile, on a computer
    server.rows.get('c1')!.value = 'Jesus said, “Follow me.” And they all went.'
    server.rows.get('c1')!.eventId = 'src-c1-fixed'
    t.setOnline(true)
    await store.syncNow()
    expect(server.order()).toEqual(['c1', 'c2'])
    expect(server.rows.get('c1')!.value).toBe('Jesus said, “Follow me.” And they all went.')
    expect(server.log.filter((e) => e.kind.startsWith('source.'))).toHaveLength(0)
    expect(notes.some((n) => /source changed on the server/.test(n))).toBe(true)
    store.dispose()
  })

  test('#2 a formatted source on the server: the split is refused (the website refuses it too)', async () => {
    server = new FakeSync([quoted, { id: 'c2', text: 'Next.' }])
    server.rows.get('c1')!.valueHtml = '<p>Jesus said, <em>“Follow me.”</em> And they went.</p>'
    setFetcher(server.fetcher())
    const { store, lineOf } = open(server)
    const notes: string[] = []
    store.onNotice((n) => notes.push(n))
    expect(store.splitAtQuotes(lineOf('c1')).ok).toBe(true)
    await store.syncNow()
    expect(server.order()).toEqual(['c1', 'c2'])
    expect(server.log).toHaveLength(0)
    expect(notes.some((n) => /formatting/.test(n))).toBe(true)
    store.dispose()
  })

  test('#30 a formatted translation is kept whole with its formatting, pinned to the source before the split; voices copied', async () => {
    server = new FakeSync([quoted, { id: 'c2', text: 'Next.' }])
    server.targets.get('c1')!.valueHtml = '<p>Jesús dijo, <strong>«Sígueme.»</strong> Y fueron.</p>'
    setFetcher(server.fetcher())
    const { store, lineOf } = open(server)
    expect(store.splitAtQuotes(lineOf('c1')).ok).toBe(true)
    await store.syncNow()
    expect(store.waitingCount).toBe(0)
    const [first, ...pieces] = server.order().slice(0, 3)
    expect(server.targets.get(first!)).toMatchObject({ value: 'Jesús dijo, «Sígueme.» Y fueron.', valueHtml: '<p>Jesús dijo, <strong>«Sígueme.»</strong> Y fueron.</p>', sourceEventId: 'src-c1' })
    expect(pieces.map((id) => server.targets.get(id))).toEqual([undefined, undefined])
    // The phone shows what the server kept (the whole translation on the first piece, none on the others)
    expect(store.line(lineOf('c1'))!.target).toBe('Jesús dijo, «Sígueme.» Y fueron.')
    expect(pieces.map((id) => store.line(lineOf(id))!.target)).toEqual(['', ''])
    // Narration after narration ("And they went.") takes the line's voice
    expect(server.posts).toEqual([{ url: 'http://id/api/v2/projects/p1/split-casts', body: { fileId: 'f1', splits: [{ cellId: 'c1', sameKindAsFirst: [pieces[1]] }] } }])
    store.dispose()
  })

  test('#30 a divided translation: each piece’s first translation chains on its create, pinned to the old source; words typed since are sent over it', async () => {
    server = new FakeSync([quoted, { id: 'c2', text: 'Next.' }])
    setFetcher(server.fetcher())
    const { store, t, lineOf } = open(server)
    t.setOnline(false)
    store.splitAtQuotes(lineOf('c1'))
    const pieceLine = store.chapter(store.line(lineOf('c1'))!.chapterId).lineIds[1]!
    store.editTarget(pieceLine, '«¡Sígueme!»')
    t.setOnline(true)
    await store.syncNow()
    expect(store.waitingCount).toBe(0)
    const piece = pieceLine.slice(3)
    const creates = new Map(server.log.filter((e) => e.kind === 'source.cell.create').map((e) => [e.cellId, e.id]))
    const firstCommit = server.log.find((e) => e.kind === 'target.cell.commit' && e.cellId === piece)!
    expect(firstCommit.parentId).toBe(creates.get(piece)!)
    expect(firstCommit.payload.sourceEventId).toBe('src-c1')
    expect(server.targets.get(piece)!.value).toBe('«¡Sígueme!»')
    expect(server.targets.get('c1')!.value).toBe('Jesús dijo,')
    // No conflict with my own split
    expect(store.conflicts()).toHaveLength(0)
    store.dispose()
  })

  test('#5 the pieces of a timed line get no times of their own (no retime with the whole line’s span)', async () => {
    server = new FakeSync([quoted, { id: 'c2', text: 'Next.' }])
    Object.assign(server.rows.get('c1')!, { startMs: 1000, endMs: 4000 })
    setFetcher(server.fetcher())
    const { store, lineOf } = open(server)
    store.splitAtQuotes(lineOf('c1'))
    const ids = store.chapter(store.line(lineOf('c1'))!.chapterId).lineIds.slice(1, 3)
    expect(ids.map((id) => store.line(id)!.startMs)).toEqual([undefined, undefined])
    await store.syncNow()
    expect(server.log.filter((e) => e.kind === 'cell.retime')).toHaveLength(0)
    store.dispose()
  })

  test('#6 one refused new line: only it is refused; the other new line and the words typed into it reach the server', async () => {
    const { store, t, lineOf } = open(server)
    t.setOnline(false)
    const a = store.insertLine(lineOf('c1'), 'below')
    const b = store.insertLine(lineOf('c3'), 'below')
    store.editTarget(a.lineId!, 'Primera')
    store.editTarget(b.lineId!, 'Segunda')
    const refusedCell = b.lineId!.slice(3)
    server.refuse = (e) => (e.kind === 'source.cell.create' && e.cellId === refusedCell ? { status: 403, reason: 'forbidden' } : undefined)
    t.setOnline(true)
    await store.syncNow()
    const okCell = a.lineId!.slice(3)
    expect(server.rows.has(okCell)).toBe(true)
    expect(server.targets.get(okCell)?.value).toBe('Primera')
    expect(server.rows.has(refusedCell)).toBe(false)
    // The phone's copy of the server has the line that went: a later edit of it is a commit on its words, not a new line
    store.editTarget(a.lineId!, 'Primera línea')
    await store.syncNow()
    expect(server.targets.get(okCell)?.value).toBe('Primera línea')
    store.dispose()
  })

  test('#3 a computer’s new times land while my edit waits: my edit doesn’t send the old times back', async () => {
    Object.assign(server.rows.get('c2')!, { startMs: 1000, endMs: 2000 })
    setFetcher(server.fetcher())
    const { store, t, lineOf } = open(server)
    t.setOnline(false)
    store.editTarget(lineOf('c2'), 'Mis palabras')
    // A computer moves the line; Live brings the rows
    Object.assign(server.rows.get('c2')!, { startMs: 1500, endMs: 2500 })
    store.applyLive('f1', server.cellRows().filter((r) => r.cellId === 'c2'), 'alice')
    t.setOnline(true)
    await store.syncNow()
    expect(server.log.filter((e) => e.kind === 'cell.retime')).toHaveLength(0)
    expect(server.rows.get('c2')).toMatchObject({ startMs: 1500, endMs: 2500 })
    expect(server.targets.get('c2')!.value).toBe('Mis palabras')
    // …and the phone shows the computer's times once mine is sent
    expect(store.line(lineOf('c2'))).toMatchObject({ startMs: 1500, endMs: 2500 })
    store.dispose()
  })

  test('#3 a computer hid the line while my edit waited: my edit doesn’t show it again', async () => {
    const { store, t, lineOf } = open(server)
    t.setOnline(false)
    store.editTarget(lineOf('c2'), 'Mis palabras')
    server.rows.get('c2')!.hidden = true
    server.rows.get('c2')!.metadata = { cellLabel: 'Narrator' }
    store.applyLive('f1', server.cellRows().filter((r) => r.cellId === 'c2'), 'alice')
    t.setOnline(true)
    await store.syncNow()
    expect(server.rows.get('c2')!.hidden).toBe(true)
    expect(server.rows.get('c2')!.metadata.cellLabel).toBe('Narrator')
    expect(server.log.map((e) => e.kind)).toEqual(['target.cell.commit'])
    expect(store.line(lineOf('c2'))).toMatchObject({ isHidden: true, label: 'Narrator' })
    store.dispose()
  })

  test('#3 timing locked: the retime is refused but the words land, and the next edit builds on them', async () => {
    Object.assign(server.rows.get('c2')!, { startMs: 1000, endMs: 2000 })
    server.refuse = (e) => (e.kind === 'cell.retime' ? { status: 403, reason: 'timing locked' } : undefined)
    setFetcher(server.fetcher())
    const { store, lineOf } = open(server)
    const notes: string[] = []
    store.onNotice((n) => notes.push(n))
    // Straight through the store's line (setTimes may be refused on the phone by the lock rule itself)
    store.editTarget(lineOf('c2'), 'Uno')
    ;(store as unknown as { data: { lines: Record<string, { startMs?: number; endMs?: number }> } }).data.lines[lineOf('c2')]!.startMs = 1200
    store.editTarget(lineOf('c2'), 'Uno dos')
    await store.syncNow()
    expect(server.targets.get('c2')!.value).toBe('Uno dos')
    expect(server.rows.get('c2')!.startMs).toBe(1000)
    expect(notes.some((n) => /new times .* wasn’t saved/.test(n))).toBe(true)
    expect(notes.some((n) => /refused your change/.test(n))).toBe(false)
    // The phone shows the server's times again, and the next edit is no conflict
    expect(store.line(lineOf('c2'))!.startMs).toBe(1000)
    store.editTarget(lineOf('c2'), 'Uno dos tres')
    await store.syncNow()
    expect(server.targets.get('c2')!.value).toBe('Uno dos tres')
    expect(store.conflicts()).toHaveLength(0)
    store.dispose()
  })
})

describe('review of the Dec 16 split fixes', () => {
  test('the answer to a split was lost: the next send finds it on the server, with no conflict with my own split', async () => {
    server = new FakeSync([{ id: 'c1', text: 'Jesus said, “Follow me.” And they went.', target: 'Jesús dijo, «Sígueme.» Y fueron.' }, { id: 'c2', text: 'Next.' }])
    const real = server.fetcher()
    let drop = 3
    setFetcher(async (url, init) => {
      const r = await real(url, init)
      // The server applied it, but no answer came back (every retry of this send too)
      if (url.endsWith('/events') && drop > 0) {
        drop -= 1
        return { status: 503, ok: false, text: async () => 'gone', headers: { get: () => null } }
      }
      return r
    })
    const { store, lineOf } = open(server)
    store.splitAtQuotes(lineOf('c1'))
    await store.syncNow()
    await store.syncNow()
    expect(drop).toBe(0)
    expect(store.waitingCount).toBe(0)
    expect(store.conflicts()).toHaveLength(0)
    expect(server.order().slice(0, 3).map((id) => server.targets.get(id)?.value)).toEqual(['Jesús dijo,', '«Sígueme.»', 'Y fueron.'])
    // A later edit of a piece builds on what the split left there
    const piece = store.chapter(store.line(lineOf('c1'))!.chapterId).lineIds[1]!
    store.editTarget(piece, '«¡Sígueme!»')
    await store.syncNow()
    expect(server.targets.get(piece.slice(3))!.value).toBe('«¡Sígueme!»')
    expect(store.conflicts()).toHaveLength(0)
    store.dispose()
  })

  test('the phone’s own lane only: another language’s translation is never taken as this phone’s', () => {
    const { t } = open(server)
    const ownLane = (t as unknown as { ownLane: (b: unknown, l: { laneId: string | null; targetLang: string }[]) => unknown }).ownLane.bind(t)
    const fr = { laneId: 'lane-fr', targetLang: 'fr' }
    expect(ownLane({ laneId: 'lane-es', targetLang: 'es' }, [fr])).toBeUndefined()
    expect(ownLane({ laneId: null, targetLang: '' }, [fr])).toBe(fr)
  })
})
