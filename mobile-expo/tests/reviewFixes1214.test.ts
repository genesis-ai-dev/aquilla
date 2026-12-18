// Fixes from the independent review of the sync layer (Dec 14). Each test failed before its fix.

import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { setFetcher, type Fetcher } from '../src/data/net'
import { KvPersistence, DbPersistence, OUTBOX_JOURNAL_KEY, OUTBOX_KEY, writeStored } from '../src/data/persistence'
import { makeSampleProject, SAMPLE_ME } from '../src/data/sample'
import { SAMPLE_PROJECT_ID } from '../src/data/sampleServer'
import { MemoryStorage } from '../src/data/storage'
import { ProjectStore } from '../src/data/store'
import { SampleTransport } from '../src/data/transport'
import type { OutboxEntry, ProjectData } from '../src/data/types'
import { watchAppState } from '../src/state/lifecycle'
import { SessionStore } from '../src/state/session'
import { LOCAL_DB_WAIT, setLocalDb, setLocalDbOpening } from '../src/sync/projectDb'
import { memoryDb } from './helpers/memoryDb'

const realFetch: Fetcher = (url, init) => fetch(url, init) as never
afterAll(() => setFetcher(realFetch))
afterEach(() => {
  setLocalDb(undefined)
  LOCAL_DB_WAIT.ms = 8000
})

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const entry = (lineId: string, queuedAt: number, target = `words ${queuedAt}`): OutboxEntry => ({ lineId, line: { id: lineId, target } as never, baseRev: 0, queuedAt })

async function sampleSession(storage = new MemoryStorage()) {
  const session = new SessionStore(storage)
  await session.signIn({ id: 'sample', label: 'Sample' }, 'sam', 'x').catch(() => undefined)
  return session
}

/** The sample server opening any project id, each download held until the test lets it go. */
function controlDownloads(session: SessionStore) {
  const gates = new Map<string, () => void>()
  const made: string[] = []
  const server = session.server as unknown as {
    downloadProject: (id: string) => Promise<{ data: ProjectData; meId: string }>
    transportFor: (id: string, data: ProjectData, ...rest: unknown[]) => unknown
  }
  server.downloadProject = (id: string) =>
    new Promise((resolve) => {
      gates.set(id, () => resolve({ data: { ...makeSampleProject(), id, name: id }, meId: SAMPLE_ME }))
    })
  const inner = server.transportFor.bind(server)
  server.transportFor = (id, data, ...rest) => {
    made.push(id)
    return inner(SAMPLE_PROJECT_ID, data, ...rest)
  }
  return { release: (id: string) => gates.get(id)?.(), made }
}

describe('1. one project open at a time', () => {
  test('opening A on a slow network, then B: B stays open and A never makes a second copy', async () => {
    const session = await sampleSession()
    const dl = controlDownloads(session)
    const a = session.openProject('A')
    await wait(10)
    const b = session.openProject('B')
    await wait(10)
    dl.release('B')
    const storeB = await b
    dl.release('A')
    expect(await a).toBeUndefined()
    await wait(10)
    expect(session.project).toBe(storeB)
    expect(session.project?.project.id).toBe('B')
    expect(session.open).toEqual({ kind: 'open', projectId: 'B' })
    expect(dl.made).toEqual(['B'])
    session.closeProject()
  })

  test('two opens of the same project at once share one store', async () => {
    const session = await sampleSession()
    const dl = controlDownloads(session)
    const one = session.openProject('A')
    const two = session.openProject('A')
    await wait(10)
    dl.release('A')
    const [s1, s2] = await Promise.all([one, two])
    expect(s1).toBeDefined()
    expect(s2).toBe(s1)
    expect(dl.made).toEqual(['A'])
    session.closeProject()
  })
})

describe('2. nothing lost when LiveStore opens late', () => {
  test('an outbox left in MMKV is merged into LiveStore’s, line by line, the newest change winning', async () => {
    const local = await memoryDb()
    const db = local.forProject('alice', 'p1')
    const mmkv = new MemoryStorage()
    // LiveStore already holds a waiting change to l1 and l2
    new DbPersistence(db, mmkv, () => 1).saveOutbox([entry('l1', 10), entry('l2', 10)])
    mmkv.remove(OUTBOX_JOURNAL_KEY)
    // An earlier build (or a session where LiveStore was late) left changes in MMKV: a newer l2 and an l3
    writeStored(mmkv, OUTBOX_KEY, [entry('l2', 20), entry('l3', 30)])
    const p = new DbPersistence(db, mmkv, () => 1)
    const out = p.loadOutbox()
    expect(out.map((e) => `${e.lineId}@${e.queuedAt}`).sort()).toEqual(['l1@10', 'l2@20', 'l3@30'])
  })

  test('without LiveStore, the outbox journal a LiveStore session wrote is read', () => {
    const mmkv = new MemoryStorage()
    writeStored(mmkv, OUTBOX_JOURNAL_KEY, [entry('l9', 5)])
    expect(new KvPersistence(mmkv, () => 1).loadOutbox()?.map((e) => e.lineId)).toEqual(['l9'])
  })

  test('changes sent while LiveStore was late are not sent again when it is back', async () => {
    const local = await memoryDb()
    const db = local.forProject('alice', 'p1')
    const mmkv = new MemoryStorage()
    new DbPersistence(db, mmkv, () => 1).saveOutbox([entry('l1', 10)])
    // LiveStore late: this session runs on MMKV, sends l1 (the outbox empties)
    const kv = new KvPersistence(mmkv, () => 1)
    kv.loadOutbox()
    kv.saveOutbox([])
    // LiveStore back at the next start: l1 must not come back
    expect(new DbPersistence(db, mmkv, () => 1).loadOutbox()).toEqual([])
  })

  test('a project kept only in LiveStore is not treated as missing when LiveStore opens after the wait', async () => {
    const storage = new MemoryStorage()
    const local = await memoryDb()
    setLocalDb(local)
    const first = await sampleSession(storage)
    const store = (await first.openProject(SAMPLE_PROJECT_ID))!
    const lineId = Object.values(store.project.lines).find((l) => l.target)!.id
    store.editTarget(lineId, 'kept in LiveStore only')
    store.flush()
    first.closeProject()
    // The next start: LiveStore takes longer than the wait to open
    LOCAL_DB_WAIT.ms = 30
    setLocalDb(undefined)
    setLocalDbOpening(new Promise((r) => setTimeout(() => r(local), 150)))
    // A session saved on "sample" starts signed out since Dec 18 (q326): keep this one as the fixture under another
    // name (no sync address still means the on-phone sample), so the restart resumes it
    const saved = JSON.parse(storage.get('aquilla.session.v1')!) as { session: { server: string } }
    saved.session.server = 'test-fixture'
    storage.set('aquilla.session.v1', JSON.stringify(saved))
    const second = new SessionStore(storage)
    // No signal either: the copy on the phone is the only way it opens
    second.pretendAllowed = true
    second.setPretendOffline(true)
    const again = await second.openProject(SAMPLE_PROJECT_ID)
    expect(again?.line(lineId)?.target).toBe('kept in LiveStore only')
    second.closeProject()
  })
})

describe('4. a refreshed sign-in is kept', () => {
  test('the new token is saved even when the lists then fail', async () => {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
    const now = Math.floor(Date.now() / 1000)
    const old = `${b64({ alg: 'HS256' })}.${b64({ sub: 'sam', iat: now - 600, exp: now + 300 })}.sig`
    const storage = new MemoryStorage()
    storage.set(
      'aquilla.session.v1',
      JSON.stringify({ session: { account: { id: '1', username: 'sam', email: '', name: 'Sam' }, token: old, server: 'http://id.test', syncBase: 'http://sync.test' } }),
    )
    setFetcher(async (url) => {
      if (url.endsWith('/api/v2/auth/refresh')) return { status: 200, ok: true, text: async () => JSON.stringify({ access_token: 'NEW-TOKEN' }), headers: { get: () => null } } as never
      if (url.endsWith('/health')) return { status: 200, ok: true, text: async () => '{"ok":true}', headers: { get: () => null } } as never
      return { status: 500, ok: false, text: async () => 'down', headers: { get: () => null } } as never
    })
    const session = new SessionStore(storage)
    await session.refresh()
    const saved = JSON.parse(storage.get('aquilla.session.v1')!) as { session: { token: string } }
    expect(saved.session.token).toBe('NEW-TOKEN')
    // And the next start uses it
    expect((new SessionStore(storage).server as unknown as { currentToken: string }).currentToken).toBe('NEW-TOKEN')
    setFetcher(realFetch)
  })
})

describe('5. sync requests are never swallowed', () => {
  test('a full sync asked for while Live’s file read runs still happens; requests on the way are joined', async () => {
    const data = makeSampleProject()
    const t = new SampleTransport(data, { latencyMs: 30 })
    const calls: string[] = []
    const push = t.push.bind(t)
    t.push = (e, files) => {
      calls.push(files ? files.join(',') : 'all')
      return push(e, files)
    }
    const s = new ProjectStore(data, SAMPLE_ME, t, new MemoryStorage())
    await s.syncNow()
    await wait(50)
    calls.length = 0
    const a = s.pullFiles(['f1'])
    const b = s.syncNow()
    const c = s.pullFiles(['f2'])
    await Promise.all([a, b, c])
    expect(calls[0]).toBe('f1')
    expect(calls).toContain('all')
    expect(calls.length).toBe(2)
    s.dispose()
  })
})

describe('6. the app going to the background saves first', () => {
  function fakeAppState() {
    let listener: ((s: string) => void) | undefined
    return {
      add: (l: (s: string) => void) => {
        listener = l
        return { remove: () => (listener = undefined) }
      },
      to: (s: string) => listener?.(s),
    }
  }
  function fakeSession() {
    const log: string[] = []
    return {
      log,
      project: { flush: () => log.push('flush') },
      setInBackground: (on: boolean) => log.push(on ? 'bg' : 'fg'),
    }
  }

  test('background (after a moment): saves, then closes Live; inactive (a file picker, a call) does nothing', async () => {
    const app = fakeAppState()
    const s = fakeSession()
    watchAppState(s as never, app.add, 20)
    app.to('inactive')
    await wait(40)
    expect(s.log).toEqual([])
    app.to('background')
    await wait(40)
    expect(s.log).toEqual(['flush', 'bg'])
    app.to('active')
    expect(s.log).toEqual(['flush', 'bg', 'fg'])
  })

  test('a quick trip to the background and back (the share sheet) closes nothing', async () => {
    const app = fakeAppState()
    const s = fakeSession()
    watchAppState(s as never, app.add, 50)
    app.to('background')
    await wait(10)
    app.to('active')
    await wait(80)
    expect(s.log).toEqual(['flush'])
  })
})
