// Coming back online by itself, and a real refresh (Sam, Dec 12): after the signal returns the app finds the server
// within seconds without a tap; pull to refresh really asks, sends and reads, and ends with the real outcome.

import { afterAll, describe, expect, test } from 'bun:test'
import { HttpServer, HttpSyncTransport } from '../src/data/httpServer'
import { checkConnection, PROBE_DELAYS_MS, setFetcher, setProbeUrl, within, type Fetcher } from '../src/data/net'
import { MemoryStorage } from '../src/data/storage'
import { ProjectStore } from '../src/data/store'
import { SessionStore } from '../src/state/session'
import type { Line, ProjectData } from '../src/data/types'

type Handler = (url: string) => { status: number; body: unknown } | 'drop' | 'hang'

function answer(status: number, body: unknown) {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return { status, ok: status >= 200 && status < 300, text: async () => text, headers: { get: () => null } }
}

function fakeNet(handler: Handler) {
  const calls: string[] = []
  const f: Fetcher = async (url) => {
    calls.push(url)
    const r = handler(url)
    if (r === 'drop') throw new TypeError('Network request failed')
    if (r === 'hang') return new Promise(() => {})
    return answer(r.status, r.body)
  }
  setFetcher(f)
  return calls
}

const LINE = 'f1|GEN 1:1'
const line = (target: string): Line =>
  ({ id: LINE, chapterId: 'c', kind: 'verse', verse: 1, source: 's', target, isAiDraft: false, validations: [], comments: [], commentsResolved: false, history: [], isHidden: false, rev: 1 }) as Line

function project(): ProjectData {
  return {
    id: 'p1',
    name: 'P',
    people: [{ id: 'dev', name: 'dev', role: 'contributor' }],
    files: { f1: { id: 'f1', book: 'Genesis', targetBook: 'Genesis', sourceLanguage: 'en', targetLanguage: 'es', chapterIds: ['c'], sizeBytes: 1 } },
    chapters: { c: { id: 'c', fileId: 'f1', number: 1, title: 'Genesis 1', targetTitle: 'Genesis 1', lineIds: [LINE] } },
    lines: { [LINE]: line('old') },
    otherBibles: [],
    policy: {},
  } as ProjectData
}

function transport() {
  const server = new HttpServer('http://id', 'http://sync', 'Test')
  server.resume({ account: { id: '1', username: 'dev', email: '', name: 'Dev' }, token: 'jwt', server: 'http://id', syncBase: 'http://sync' })
  const storage = new MemoryStorage()
  storage.set(
    'aquilla.serverstate.v1',
    JSON.stringify({
      cells: { [LINE]: { fileId: 'f1', cellId: 'GEN 1:1', target: 'old', targetEventId: 'ev-0', sourceEventId: 's1', targetLang: 'es', laneId: null, validated: false, hidden: false, commentIds: [], commentSigs: {} } },
      cursors: { f1: { seq: 10, epoch: 'e' } },
      files: ['f1'],
      commentsSeen: [],
    }),
  )
  return { storage, t: new HttpSyncTransport(server, 'p1', storage) }
}

/** The sync server: /cells answers with whatever text the server has for the line now. */
function syncServer(state: { down: boolean; text: string; seq: number }): Handler {
  return (url) => {
    if (state.down) return 'drop'
    if (url.endsWith('/health')) return { status: 200, body: { ok: true } }
    if (url.includes('/sync-token')) return { status: 200, body: { token: 'tok', expiresIn: 900 } }
    if (url.endsWith('/events')) return { status: 200, body: { accepted: [], rejected: [], stale: [] } }
    if (url.includes('/cells')) {
      return {
        status: 200,
        body: {
          cells: [{ cellId: 'GEN 1:1', side: 'target', value: state.text, eventId: `ev-${state.seq}`, lastEditAt: 1000 + state.seq, lastEditor: 'alice', targetLang: 'es', serverSeq: state.seq }],
          changedCellIds: ['GEN 1:1'],
          maxServerSeq: state.seq,
          projectEpoch: 'e',
        },
      }
    }
    if (url.includes('/comments')) return { status: 200, body: { comments: [] } }
    return { status: 404, body: 'no' }
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

setProbeUrl('http://sync/health')
afterAll(() => {
  setProbeUrl(undefined)
  setFetcher((url, init) => fetch(url, init) as never)
})

describe('coming back online by itself', () => {
  test('while offline the probe never waits more than 10 s, like the desktop app’s check', () => {
    expect(Math.max(...PROBE_DELAYS_MS)).toBeLessThanOrEqual(10_000)
    expect(PROBE_DELAYS_MS[0]).toBeLessThanOrEqual(1000)
  })

  test('the online state flips back on its own once the server answers, with no tap', async () => {
    const state = { down: true, text: 'old', seq: 10 }
    const calls = fakeNet(syncServer(state))
    const { t, storage } = transport()
    const store = new ProjectStore(project(), 'dev', t, storage)
    await store.syncNow()
    expect(t.isOnline).toBe(false)
    expect(store.status.kind).toBe('offline')
    state.down = false
    const before = calls.length
    // The first probe goes after 1 s; nobody calls anything
    await wait(1600)
    expect(calls.slice(before).some((c) => c.endsWith('/health'))).toBe(true)
    expect(t.isOnline).toBe(true)
    expect(store.status.kind).not.toBe('offline')
    store.dispose()
  }, 10_000)

  test('a request that never settles still ends (counts as no answer)', async () => {
    const started = Date.now()
    await expect(within(new Promise(() => {}), 50)).rejects.toThrow()
    expect(Date.now() - started).toBeLessThan(1000)
    fakeNet(() => 'hang')
    // checkConnection gives up on its own; it doesn't stay "asking" forever
    const asked = checkConnection()
    expect(await Promise.race([asked, wait(9500).then(() => 'stuck')])).toBe(false)
  }, 12_000)
})

describe('a real refresh', () => {
  test('re-fetches from the server, so newer text appears, and says it worked', async () => {
    const state = { down: false, text: 'old', seq: 10 }
    const calls = fakeNet(syncServer(state))
    const { t, storage } = transport()
    const store = new ProjectStore(project(), 'dev', t, storage)
    await store.syncNow()
    // Someone changes the line on a computer
    state.text = 'nuevo texto'
    state.seq = 11
    const before = calls.length
    const r = await store.refreshNow()
    expect(r).toEqual({ ok: true })
    expect(calls.slice(before).some((c) => c.includes('/cells'))).toBe(true)
    expect(store.line(LINE)!.target).toBe('nuevo texto')
    store.dispose()
  })

  test('waits for a round already on the way and then runs a fresh one (never a fake, instant end)', async () => {
    const state = { down: false, text: 'old', seq: 10 }
    const calls = fakeNet(syncServer(state))
    const { t, storage } = transport()
    const store = new ProjectStore(project(), 'dev', t, storage)
    const first = store.syncNow()
    const refreshed = store.refreshNow()
    await first
    const afterFirst = calls.filter((c) => c.includes('/cells')).length
    await refreshed
    expect(calls.filter((c) => c.includes('/cells')).length).toBeGreaterThan(afterFirst)
    store.dispose()
  })

  test('offline, it re-asks the server and reports the failure instead of pretending', async () => {
    const state = { down: true, text: 'old', seq: 10 }
    const calls = fakeNet(syncServer(state))
    const { t, storage } = transport()
    const store = new ProjectStore(project(), 'dev', t, storage)
    expect((await store.refreshNow()).ok).toBe(false)
    expect(t.isOnline).toBe(false)
    // Already offline: a refresh asks the server again rather than trusting the old answer
    const before = calls.length
    expect((await store.refreshNow()).ok).toBe(false)
    expect(calls.slice(before).some((c) => c.endsWith('/health'))).toBe(true)
    // Back on: the same refresh now works and the phone is online again
    state.down = false
    expect(await store.refreshNow()).toEqual({ ok: true })
    expect(t.isOnline).toBe(true)
    store.dispose()
  })

  test('the app’s refresh checks the connection first, then runs the open project’s re-fetch', async () => {
    const session = new SessionStore(new MemoryStorage())
    await session.signIn({ id: 'sample', label: 'Sample' }, 'sam', 'x').catch(() => undefined)
    const store = await session.openProject('sample')
    if (!store) throw new Error('sample did not open')
    let refetched = 0
    const real = store.refreshNow.bind(store)
    store.refreshNow = async () => {
      refetched += 1
      return real()
    }
    // The sample has no server to ask: the project's own refresh still runs
    expect(await session.refreshNow()).toEqual({ ok: true })
    expect(refetched).toBe(1)
    // A signed-in server that doesn't answer: the refresh says so and reads nothing
    setProbeUrl('http://sync/health')
    fakeNet(() => 'drop')
    const r = await session.refreshNow()
    expect(r.ok).toBe(false)
    expect(refetched).toBe(1)
    // "Pretend to be offline" (test builds only) is reported, not hidden behind a spinner
    session.pretendAllowed = true
    session.setPretendOffline(true)
    expect((await session.refreshNow()).ok).toBe(false)
    session.closeProject()
  })
})
