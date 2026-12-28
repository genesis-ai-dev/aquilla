// Opening a project on the deployed dev server (Sam, Dec 14): the page sat on "Downloading to this phone… / Getting
// the file list" with no files, and the offline strip flickered on and off. The phone read every line of every file
// before showing any, and every request that ran out of time flipped the app offline until /health flipped it back.
// Now the file list shows as soon as the server sends it, each file's lines come after (a tapped file first), and a
// request with no answer counts as offline only when the server's /health doesn't answer either.

import { afterAll, describe, expect, test } from 'bun:test'
import { SessionStore } from '../src/state/session'
import { setFetcher, setProbeUrl, onReach, request, type Fetcher } from '../src/data/net'
import { MemoryStorage } from '../src/data/storage'
import { ProjectStore } from '../src/data/store'
import { ServerError } from '../src/data/server'

type Reply = { status: number; body: unknown } | 'drop' | 'hang'

function answer(status: number, body: unknown) {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return { status, ok: status >= 200 && status < 300, text: async () => text, headers: { get: () => null } }
}

function fakeNet(handler: (url: string, method: string) => Reply) {
  const calls: string[] = []
  const f: Fetcher = async (url, init) => {
    calls.push(`${init.method} ${url}`)
    const r = handler(url, init.method)
    if (r === 'drop') throw new TypeError('Network request failed')
    if (r === 'hang') return new Promise(() => {})
    return answer(r.status, r.body)
  }
  setFetcher(f)
  return calls
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

// A dev-server project as its routes answer today (sync-worker/src/events/files-read-route.ts and
// cells-read-route.ts on origin/dev): two files; the second one's cells never come.
const PROJECT = '500-kp8ztoxelle7o'
const wireFile = (fileId: string, name: string) => ({
  fileId,
  projectId: PROJECT,
  name,
  fileType: 'codex',
  role: null,
  kind: null,
  anchorFileId: null,
  eventId: `ev-${fileId}`,
  declaredSourceLanguage: 'en',
  declaredTargetLanguage: 'es',
  cellCount: 2,
  approvedCount: 0,
  filledCount: 1,
  aiDraftedCount: 0,
  audioCount: 0,
  audioValidatedCount: 0,
  lastEditAt: 1_765_000_000_000,
  deletedAt: null,
})
const cell = (cellId: string, side: 'source' | 'target', value: string, i: number) => ({
  cellId,
  side,
  value,
  type: 'text',
  canonicalRef: cellId,
  eventId: `${side}-${cellId}`,
  sourceEventId: null,
  lastEditor: 'joel',
  lastEditAt: 1_765_000_000_000 + i,
  validated: false,
  sequenceIndex: i,
  targetLang: 'es',
  laneId: null,
})

function devServer(o: { cellsOfB: 'hang' | 'ok'; health?: 'ok' | 'drop'; listing?: 'ok' | 'hang' }) {
  return (url: string, method: string): Reply => {
    if (url.endsWith('/health')) return o.health === 'drop' ? 'drop' : { status: 200, body: { ok: true, name: 'aquilla-sync-worker' } }
    if (url.endsWith('/auth/token') && method === 'POST') return { status: 200, body: { access_token: 'jwt' } }
    if (url.endsWith('/auth/me')) return { status: 200, body: { id: 7, username: 'sam', email: 's@x' } }
    if (url.endsWith('/sync-token')) return { status: 200, body: { token: 'tok', expiresIn: 900 } }
    if (url.endsWith(`/api/v2/projects/${PROJECT}`)) return { status: 200, body: { id: PROJECT, name: '500-kp8ztoxelle7o', orgId: 1, archivedAt: null, role: { level: 500, name: 'owner' } } }
    if (url.includes(`/api/v2/projects/${PROJECT}/members`)) return { status: 403, body: { error: 'forbidden' } }
    if (url.includes(`/api/v2/projects/${PROJECT}/settings`)) return { status: 200, body: { settings: {}, version: 1 } }
    if (url.includes(`/api/v1/projects/${PROJECT}/files?`)) {
      if (o.listing === 'hang') return 'hang'
      return { status: 200, body: { files: [wireFile('fa', 'Mark.codex'), wireFile('fb', 'Luke.codex')], nextCursor: null } }
    }
    if (url.includes('/files/fa/cells')) {
      return { status: 200, body: { cells: [cell('MRK 1:1', 'source', 'The beginning', 1), cell('MRK 1:1', 'target', 'El principio', 1), cell('MRK 1:2', 'source', 'As it is written', 2)], nextCursor: null, maxServerSeq: 40, projectEpoch: 'e1' } }
    }
    if (url.includes('/files/fb/cells')) {
      if (o.cellsOfB === 'hang') return 'hang'
      return { status: 200, body: { cells: [cell('LUK 1:1', 'source', 'Many have undertaken', 1)], nextCursor: null, maxServerSeq: 41, projectEpoch: 'e1' } }
    }
    if (url.includes('/comments')) return { status: 200, body: { comments: [], nextCursor: null } }
    if (url.endsWith('/events')) return { status: 200, body: { accepted: [], rejected: [], stale: [] } }
    // Lists and everything else the app asks for on sign-in: empty answers
    if (url.includes('/projects') || url.includes('/organizations') || url.includes('/orgs')) return { status: 200, body: { projects: [], organizations: [] } }
    return { status: 404, body: 'not found' }
  }
}

async function signedIn() {
  const session = new SessionStore(new MemoryStorage())
  await session.signIn({ id: 'dev', label: 'Dev', identity: 'http://id', sync: 'http://sync' }, 'sam', 'pw')
  return session
}

const realLimit = ProjectStore.FILE_LOAD_LIMIT_MS
const realOpen = SessionStore.OPEN_LIMIT_MS
afterAll(() => {
  ProjectStore.FILE_LOAD_LIMIT_MS = realLimit
  SessionStore.OPEN_LIMIT_MS = realOpen
  setProbeUrl(undefined)
  setFetcher((url, init) => fetch(url, init) as never)
})

describe('opening a project on the dev server', () => {
  test('the file list shows as soon as the server sends it, even while a file’s lines never come', async () => {
    fakeNet(devServer({ cellsOfB: 'hang' }))
    ProjectStore.FILE_LOAD_LIMIT_MS = 400
    const session = await signedIn()
    const store = await session.openProject(PROJECT)
    expect(store).toBeDefined()
    expect(session.open.kind).toBe('open')
    // Both files are listed straight away, by name
    expect(Object.values(store!.project.files).map((f) => f.book).sort()).toEqual(['Luke', 'Mark'])
    // Mark's lines come in on their own; Luke's never answer and fail with a plain reason, without holding Mark up
    for (let i = 0; i < 40 && store!.fileState('fa').kind !== 'ready'; i++) await wait(25)
    expect(store!.fileState('fa').kind).toBe('ready')
    expect(store!.project.files.fa!.chapterIds.length).toBeGreaterThan(0)
    const line = store!.line('fa|MRK 1:1')
    expect(line?.source).toBe('The beginning')
    expect(line?.target).toBe('El principio')
    for (let i = 0; i < 80 && store!.fileState('fb').kind !== 'failed'; i++) await wait(25)
    const fb = store!.fileState('fb')
    expect(fb.kind).toBe('failed')
    if (fb.kind === 'failed') expect(fb.message).toContain('in time')
    session.closeProject()
  }, 15_000)

  test('a tapped file reads its lines ahead of the rest, then opens', async () => {
    const calls = fakeNet(devServer({ cellsOfB: 'ok' }))
    const session = await signedIn()
    const store = (await session.openProject(PROJECT))!
    const r = await store.loadFile('fb')
    expect(r).toEqual({ ok: true })
    expect(store.fileState('fb').kind).toBe('ready')
    expect(store.line('fb|LUK 1:1')?.source).toBe('Many have undertaken')
    expect(calls.some((c) => c.includes('/files/fb/cells?paired=1'))).toBe(true)
    // Both files now sync: their lines are in the server copy the next round reads from
    for (let i = 0; i < 40 && store.pendingFiles().length; i++) await wait(25)
    expect(store.pendingFiles()).toEqual([])
    session.closeProject()
  })

  test('a file list that never comes ends in a plain error with Try again, never an endless spinner', async () => {
    fakeNet(devServer({ cellsOfB: 'ok', listing: 'hang' }))
    SessionStore.OPEN_LIMIT_MS = 300
    const session = await signedIn()
    const started = Date.now()
    const store = await session.openProject(PROJECT)
    SessionStore.OPEN_LIMIT_MS = realOpen
    expect(store).toBeUndefined()
    expect(Date.now() - started).toBeLessThan(5000)
    expect(session.open.kind).toBe('failed')
    if (session.open.kind === 'failed') {
      expect(session.open.message).toContain('in time')
      expect(session.open.isOffline).toBe(false)
    }
    // The server is up (its /health answers): the app is not offline because one route was slow
    expect(session.canReach).toBe(true)
    // Try again, with the listing back: it opens
    fakeNet(devServer({ cellsOfB: 'ok' }))
    expect(await session.openProject(PROJECT)).toBeDefined()
    session.closeProject()
  }, 10_000)
})

describe('offline means the server is gone, not one failed request', () => {
  test('a request with no answer while /health answers is not offline, and the strip never flips', async () => {
    setProbeUrl('http://sync/health')
    fakeNet((url) => (url.endsWith('/health') ? { status: 200, body: { ok: true } } : 'drop'))
    const heard: boolean[] = []
    const off = onReach((ok) => heard.push(ok))
    const e = await request('http://sync/api/v1/projects/p/files', { retries: 0 }).catch((x) => x)
    off()
    expect(e).toBeInstanceOf(ServerError)
    expect((e as ServerError).kind).toBe('failed')
    expect(heard.includes(false)).toBe(false)
  })

  test('refusals and server errors (4xx, 5xx, a wrong route) never count as offline', async () => {
    setProbeUrl('http://sync/health')
    for (const status of [400, 403, 404, 500]) {
      fakeNet(() => ({ status, body: { error: 'no' } }))
      const heard: boolean[] = []
      const off = onReach((ok) => heard.push(ok))
      await request('http://sync/api/v1/nowhere', { retries: 0 }).catch(() => undefined)
      off()
      expect(heard.includes(false)).toBe(false)
    }
  })

  test('no answer and no /health either: that is offline', async () => {
    setProbeUrl('http://sync/health')
    fakeNet(() => 'drop')
    const heard: boolean[] = []
    const off = onReach((ok) => heard.push(ok))
    const e = await request('http://sync/api/v1/projects/p/files', { retries: 0 }).catch((x) => x)
    off()
    expect((e as ServerError).kind).toBe('offline')
    expect(heard.includes(false)).toBe(true)
    // Back on, so the next tests start online
    fakeNet(() => ({ status: 200, body: { ok: true } }))
    await request('http://sync/health')
  })

  test('opening a project whose cells keep timing out never flickers the app offline while /health answers', async () => {
    fakeNet(devServer({ cellsOfB: 'hang' }))
    ProjectStore.FILE_LOAD_LIMIT_MS = 300
    const session = await signedIn()
    let flips = 0
    const unsub = session.subscribe(() => {
      if (!session.canReach) flips += 1
    })
    const store = (await session.openProject(PROJECT))!
    for (let i = 0; i < 60 && store.fileState('fb').kind !== 'failed'; i++) await wait(25)
    unsub()
    expect(flips).toBe(0)
    expect(session.canReach).toBe(true)
    session.closeProject()
  }, 10_000)
})
