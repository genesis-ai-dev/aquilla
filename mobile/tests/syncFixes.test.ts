// Review fixes on the real server's text sync (httpServer.ts), against a fake network: the pull cursor moves only
// together with what it read, event ids stay the same across retries, and a refused validate doesn't flag the text.

import { afterAll, describe, expect, test } from 'bun:test'
import { HttpServer, HttpSyncTransport } from '../src/data/httpServer'
import { setFetcher, setProbeUrl, type Fetcher } from '../src/data/net'
import { MemoryStorage } from '../src/data/storage'
import type { Line, OutboxEntry } from '../src/data/types'

type Handler = (url: string, init: { method: string; body?: string }) => { status: number; body: unknown } | 'drop'

function answer(status: number, body: unknown) {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return { status, ok: status >= 200 && status < 300, text: async () => text, headers: { get: () => null } }
}

export function fakeNet(handler: Handler) {
  const calls: { url: string; method: string; body?: unknown }[] = []
  const f: Fetcher = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined })
    const r = handler(url, init)
    if (r === 'drop') throw new TypeError('Network request failed')
    if (url.endsWith('/health')) return answer(200, { ok: true })
    return answer(r.status, r.body)
  }
  setFetcher(f)
  return calls
}

const STATE = {
  cells: {
    'f1|GEN 1:1': { fileId: 'f1', cellId: 'GEN 1:1', target: 'old', targetEventId: 'ev-0', sourceEventId: 's1', targetLang: 'es', laneId: null, validated: false, hidden: false, commentIds: [], commentSigs: {} },
  },
  cursors: { f1: { seq: 10, epoch: 'e' } },
  files: ['f1'],
  commentsSeen: [],
}

function transport() {
  const server = new HttpServer('http://id', 'http://sync', 'Test')
  server.resume({ account: { id: '1', username: 'dev', email: '', name: 'Dev' }, token: 'jwt', server: 'http://id', syncBase: 'http://sync' })
  const storage = new MemoryStorage()
  storage.set('aquilla.serverstate.v1', JSON.stringify(STATE))
  return { server, storage, t: new HttpSyncTransport(server, 'p1', storage) }
}

const line = (target: string, validated = false): Line =>
  ({ id: 'f1|GEN 1:1', chapterId: 'c', kind: 'verse', verse: 1, source: 's', target, isAiDraft: false, validations: validated ? [{ by: 'dev', at: 1 }] : [], comments: [], commentsResolved: false, history: [], isHidden: false, rev: 1 }) as Line

setProbeUrl('http://sync/health')
afterAll(() => {
  setProbeUrl(undefined)
  setFetcher((url, init) => fetch(url, init) as never)
})

describe('pull cursor (finding 1)', () => {
  test('a failure after reading others’ changes leaves the cursor where it was, so the next round reads them again', async () => {
    let commentsDrop = true
    fakeNet((url) => {
      if (url.includes('/sync-token')) return { status: 200, body: { token: 'tok', expiresIn: 900 } }
      if (url.includes('/cells?paired=1&since=10')) return { status: 200, body: { cells: [{ cellId: 'GEN 1:1', side: 'target', value: 'alice’s words', eventId: 'ev-alice', lastEditor: 'alice', lastEditAt: 5, validated: false, type: null, canonicalRef: null, sourceEventId: 's1' }], changedCellIds: ['GEN 1:1'], maxServerSeq: 12, projectEpoch: 'e' } }
      if (url.includes('/comments')) return commentsDrop ? 'drop' : { status: 200, body: { comments: [] } }
      // The signal is gone, so the server's /health doesn't answer either (a dropped request alone isn't offline)
      if (url.endsWith('/health') && commentsDrop) return 'drop'
      return { status: 404, body: 'no' }
    })
    const { t, storage } = transport()
    await expect(t.push([])).rejects.toThrow()
    // Nothing read was handed back, so nothing may be marked as read
    const saved = JSON.parse(storage.get('aquilla.serverstate.v1')!)
    expect(saved.cursors.f1.seq).toBe(10)
    expect(t.cellOf('f1|GEN 1:1')!.targetEventId).toBe('ev-0')
    // A later push of mine (an edit) still saves the state: the cursor must not have moved in memory either
    commentsDrop = false
    expect(await t.recheck()).toBe(true)
    const r = await t.push([])
    expect(r.remote.map((x) => x.line.target)).toEqual(['alice’s words'])
    expect(JSON.parse(storage.get('aquilla.serverstate.v1')!).cursors.f1.seq).toBe(12)
  })
})

describe('stable event ids (finding 6)', () => {
  test('the same waiting change retried after a dropped answer carries the same event ids', async () => {
    const posted: { id: string; kind: string }[][] = []
    let drop = true
    fakeNet((url, init) => {
      if (url.includes('/sync-token')) return { status: 200, body: { token: 'tok', expiresIn: 900 } }
      if (url.endsWith('/events')) {
        posted.push(JSON.parse(init.body!).events)
        if (drop) return 'drop'
        return { status: 200, body: { accepted: [], rejected: [], stale: [] } }
      }
      if (url.includes('/cells')) return { status: 200, body: { cells: [], changedCellIds: [], maxServerSeq: 10, projectEpoch: 'e' } }
      if (url.includes('/comments')) return { status: 200, body: { comments: [] } }
      return { status: 404, body: 'no' }
    })
    const { t } = transport()
    const entry: OutboxEntry = { lineId: 'f1|GEN 1:1', line: line('new', true), baseRev: 1, queuedAt: 1_700_000_000_000 }
    await expect(t.push([entry])).rejects.toThrow()
    drop = false
    expect(await t.recheck()).toBe(true)
    await t.push([{ ...entry }])
    const first = posted[0]!.map((e) => e.id)
    const last = posted[posted.length - 1]!.map((e) => e.id)
    expect(first).toHaveLength(2)
    expect(last).toEqual(first)
    for (const id of first) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    // A different change (queued later) gets different ids
    await t.push([{ ...entry, line: line('newer', true), queuedAt: entry.queuedAt + 5 }])
    expect(posted[posted.length - 1]!.map((e) => e.id).some((id) => first.includes(id))).toBe(false)
  })
})

describe('a refused validate (finding 5)', () => {
  test('only the validation is refused: the saved text counts as sent', async () => {
    fakeNet((url, init) => {
      if (url.includes('/sync-token')) return { status: 200, body: { token: 'tok', expiresIn: 900 } }
      if (url.endsWith('/events')) {
        const events = JSON.parse(init.body!).events as { id: string; kind: string }[]
        const v = events.find((e) => e.kind === 'cell.validate')!
        return { status: 200, body: { accepted: events.filter((e) => e !== v).map((e) => ({ id: e.id })), rejected: [{ id: v.id, status: 403, reason: 'self-validation is not allowed on this project' }], stale: [] } }
      }
      if (url.includes('/cells')) return { status: 200, body: { cells: [], changedCellIds: [], maxServerSeq: 10, projectEpoch: 'e' } }
      if (url.includes('/comments')) return { status: 200, body: { comments: [] } }
      return { status: 404, body: 'no' }
    })
    const { t } = transport()
    const r = await t.push([{ lineId: 'f1|GEN 1:1', line: line('new', true), baseRev: 1, queuedAt: 1 }])
    expect(r.refused).toHaveLength(1)
    expect(r.refused![0]!.reason).toMatch(/validat/i)
    expect(r.refused![0]!.textSaved).toBe(true)
    // The server has the new text (and no validation): the next change is measured against that
    expect(t.cellOf('f1|GEN 1:1')!.target).toBe('new')
    expect(t.cellOf('f1|GEN 1:1')!.validated).toBe(false)
  })
})

import { ProjectStore } from '../src/data/store'
import type { ProjectData } from '../src/data/types'

function project(role: 'reviewer' | 'contributor' = 'contributor', policy: ProjectData['policy'] = {}): ProjectData {
  return {
    id: 'p1',
    name: 'P',
    people: [{ id: 'dev', name: 'dev', role }],
    files: { f1: { id: 'f1', book: 'Genesis', targetBook: 'Genesis', sourceLanguage: 'en', targetLanguage: 'es', chapterIds: ['c'], sizeBytes: 1 } },
    chapters: { c: { id: 'c', fileId: 'f1', number: 1, title: 'Genesis 1', targetTitle: 'Genesis 1', lineIds: ['f1|GEN 1:1'] } },
    lines: { 'f1|GEN 1:1': line('old') },
    otherBibles: [],
    policy,
  } as ProjectData
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('back online after a dropped request (finding 2)', () => {
  test('the probe brings the app back on its own, and the waiting change goes', async () => {
    let down = true
    const events: unknown[] = []
    const calls = fakeNet((url) => {
      if (down) return 'drop'
      if (url.includes('/sync-token')) return { status: 200, body: { token: 'tok', expiresIn: 900 } }
      if (url.endsWith('/events')) {
        events.push(url)
        return { status: 200, body: { accepted: [], rejected: [], stale: [] } }
      }
      if (url.includes('/cells')) return { status: 200, body: { cells: [], changedCellIds: [], maxServerSeq: 10, projectEpoch: 'e' } }
      if (url.includes('/comments')) return { status: 200, body: { comments: [] } }
      return { status: 404, body: 'no' }
    })
    const { t, storage } = transport()
    const store = new ProjectStore(project(), 'dev', t, storage)
    store.editTarget('f1|GEN 1:1', 'new words')
    // The send (at 0.7 s) and its own quick retry find nothing
    await wait(1600)
    expect(t.isOnline).toBe(false)
    expect(store.status.kind).not.toBe('failed')
    down = false
    // Nobody pressed anything: the probe (first after 2 s) finds the server and the store sends
    await wait(2500)
    expect(calls.some((c) => c.url.endsWith('/health'))).toBe(true)
    expect(t.isOnline).toBe(true)
    expect(events.length).toBeGreaterThan(0)
    store.dispose()
  }, 10_000)

  test('Retry while offline really asks the server', async () => {
    let down = true
    const calls = fakeNet((url) => {
      if (down) return 'drop'
      if (url.includes('/sync-token')) return { status: 200, body: { token: 'tok', expiresIn: 900 } }
      if (url.endsWith('/events')) return { status: 200, body: { accepted: [], rejected: [], stale: [] } }
      if (url.includes('/cells')) return { status: 200, body: { cells: [], changedCellIds: [], maxServerSeq: 10, projectEpoch: 'e' } }
      if (url.includes('/comments')) return { status: 200, body: { comments: [] } }
      return { status: 404, body: 'no' }
    })
    const { t, storage } = transport()
    const store = new ProjectStore(project(), 'dev', t, storage)
    await store.syncNow()
    expect(t.isOnline).toBe(false)
    down = false
    const before = calls.length
    await store.syncNow()
    expect(calls.slice(before).some((c) => c.url.endsWith('/health'))).toBe(true)
    expect(calls.slice(before).some((c) => c.url.includes('/cells'))).toBe(true)
    expect(t.isOnline).toBe(true)
    store.dispose()
  })
})

describe('a closed project (finding 3)', () => {
  test('never syncs again and never writes over the storage the project opened next owns', async () => {
    const posted: unknown[] = []
    fakeNet((url) => {
      if (url.includes('/sync-token')) return { status: 200, body: { token: 'tok', expiresIn: 900 } }
      if (url.endsWith('/events')) {
        posted.push(url)
        return { status: 200, body: { accepted: [], rejected: [], stale: [] } }
      }
      if (url.includes('/cells')) return { status: 200, body: { cells: [], changedCellIds: [], maxServerSeq: 10, projectEpoch: 'e' } }
      if (url.includes('/comments')) return { status: 200, body: { comments: [] } }
      return { status: 404, body: 'no' }
    })
    const { t, storage } = transport()
    const old = new ProjectStore(project(), 'dev', t, storage)
    t.setOnline(false)
    old.editTarget('f1|GEN 1:1', 'typed before closing')
    old.dispose()
    // The same project opened again: a new store over the same storage, which then changes the line
    const t2 = new HttpSyncTransport(t['server' as never] as HttpServer, 'p1', storage)
    t2.setOnline(false)
    const reopened = new ProjectStore(project(), 'dev', t2, storage)
    expect(reopened.line('f1|GEN 1:1')!.target).toBe('typed before closing')
    reopened.editTarget('f1|GEN 1:1', 'typed after reopening')
    reopened.flush()
    const snapshot = storage.get('aquilla.project.v1')
    // The connection comes back: only the open store may send; the closed one stays silent and writes nothing
    t.setOnline(true)
    await wait(1200)
    expect(storage.get('aquilla.project.v1')).toBe(snapshot)
    expect(reopened.line('f1|GEN 1:1')!.target).toBe('typed after reopening')
    reopened.dispose()
  })
})

describe('a source import cut off (finding 11)', () => {
  test('trying again carries on into the same file with the same ids; a finished import forgets them', async () => {
    let drop = true
    const posted: { fileId: string; id: string }[][] = []
    fakeNet((url, init) => {
      if (url.includes('/sync-token')) return { status: 200, body: { token: 'tok', expiresIn: 900 } }
      if (url.endsWith('/events')) {
        posted.push(JSON.parse(init.body!).events)
        return drop ? 'drop' : { status: 200, body: { accepted: [], rejected: [] } }
      }
      return { status: 404, body: 'no' }
    })
    const { server } = transport()
    const storage = new MemoryStorage()
    const file = { name: 'Mark', bookCode: 'MRK', format: 'usfm' as const, verses: [{ chapter: 1, verse: 1, text: 'a' }, { chapter: 1, verse: 2, text: 'b' }] }
    await expect(server.importSource('p1', file, storage)).rejects.toThrow()
    drop = false
    const r = await server.importSource('p1', file, storage)
    const first = posted[0]!
    const last = posted[posted.length - 1]!
    expect(r.fileId).toBe(first[0]!.fileId)
    expect(last.map((e) => e.id)).toEqual(first.map((e) => e.id))
    const again = await server.importSource('p1', file, storage)
    expect(again.fileId).not.toBe(r.fileId)
  }, 10_000)
})
