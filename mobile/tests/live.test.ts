// Live (Dec 14): the phone joins the project's WebSocket, as the laptop does, so others' changes show as they happen.

import { describe, expect, test } from 'bun:test'
import { BATCH_MS, FIRST_RETRY_MS, LiveConnection, liveUrl, MAX_RETRY_MS, PING_MS, type Clock, type LiveOptions, type SocketEvents } from '../src/data/live'

/** A clock the test moves by hand. */
function fakeClock(random = 0.5) {
  let now = 1_000_000
  let seq = 0
  const timers = new Map<number, { at: number; fn: () => void; every?: number }>()
  const clock: Clock = {
    setTimeout: (fn, ms) => (timers.set(++seq, { at: now + ms, fn }), seq),
    clearTimeout: (id) => void timers.delete(id as number),
    setInterval: (fn, ms) => (timers.set(++seq, { at: now + ms, fn, every: ms }), seq),
    clearInterval: (id) => void timers.delete(id as number),
    now: () => now,
    random: () => random,
  }
  async function advance(ms: number) {
    const end = now + ms
    for (;;) {
      const next = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!next) break
      const [id, t] = next
      now = t.at
      if (t.every) t.at += t.every
      else timers.delete(id)
      t.fn()
      await flush()
    }
    now = end
    await flush()
  }
  return { clock, advance, timers }
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

type Sock = { url: string; on: SocketEvents; sent: string[]; closed: boolean }

function harness(over: Partial<LiveOptions> = {}, random = 0.5) {
  const { clock, advance, timers } = fakeClock(random)
  const sockets: Sock[] = []
  const pulls: { files: string[]; audio: boolean }[] = []
  let syncs = 0
  let changes = 0
  let tokens = 0
  let fresh = 0
  const mine = new Set<string>()
  const live = new LiveConnection({
    syncBase: 'https://api.dev.aquilla.app/sync',
    projectId: 'p1',
    username: 'dev',
    token: async () => `tok${++tokens}`,
    freshToken: async () => `fresh${++fresh}`,
    isMine: (id) => mine.has(id),
    pull: (files, audio) => pulls.push({ files, audio }),
    syncNow: () => void syncs++,
    onChange: () => void changes++,
    open: (url, on) => {
      const s: Sock = { url, on, sent: [], closed: false }
      sockets.push(s)
      return { send: (d) => void s.sent.push(d), close: () => void (s.closed = true) }
    },
    clock,
    connId: 'phone-test-conn-1',
    ...over,
  })
  const last = () => sockets[sockets.length - 1]!
  const frame = (m: unknown) => last().on.message(JSON.stringify(m))
  return { live, sockets, last, frame, pulls, mine, advance, timers, get syncs() { return syncs }, get changes() { return changes }, get fresh() { return fresh } }
}

async function opened(h: ReturnType<typeof harness>) {
  h.live.start()
  await h.advance(0)
  h.last().on.open()
  await flush()
}

describe('Live: the socket', () => {
  test('connects to the project room with the sync token, my name and a stable connId', async () => {
    const h = harness()
    await opened(h)
    expect(h.last().url).toBe('wss://api.dev.aquilla.app/sync/parties/project-sync/p1?token=tok1&user=dev&connId=phone-test-conn-1')
    expect(h.live.isOpen).toBe(true)
    // Opening runs one full sync (what was missed while closed) and says where I am
    expect(h.syncs).toBe(1)
    expect(h.last().sent.map((s) => JSON.parse(s).t)).toContain('presence.update')
    expect(liveUrl('http://10.0.2.2:9302/', 'p 1', 't', 'a b', 'c')).toBe('ws://10.0.2.2:9302/parties/project-sync/p%201?token=t&user=a%20b&connId=c')
  })

  test('pings every 25 s', async () => {
    const h = harness()
    await opened(h)
    await h.advance(PING_MS)
    h.frame({ t: 'pong' })
    await h.advance(PING_MS)
    expect(h.last().sent.filter((s) => s === '{"t":"ping"}').length).toBe(2)
  })

  test('a socket that stops answering pings is replaced', async () => {
    const h = harness()
    await opened(h)
    await h.advance(PING_MS)
    h.frame({ t: 'pong' })
    await h.advance(PING_MS) // second ping, never answered
    await h.advance(PING_MS) // the third tick finds it dead
    expect(h.sockets[0]!.closed).toBe(true)
    expect(h.live.isOpen).toBe(false)
    await h.advance(FIRST_RETRY_MS)
    expect(h.sockets.length).toBe(2)
  })

  test('reconnects after a close with a jittered wait growing from 5 s to 30 s, and syncs once back', async () => {
    const h = harness({}, 0) // the shortest draw: half the window
    await opened(h)
    const waits: number[] = []
    for (let i = 0; i < 5; i++) {
      const before = h.sockets.length
      h.last().on.close()
      await flush()
      let waited = 0
      while (h.sockets.length === before) {
        await h.advance(250)
        waited += 250
      }
      waits.push(waited)
    }
    expect(waits).toEqual([FIRST_RETRY_MS / 2, 5_000, 10_000, MAX_RETRY_MS / 2, MAX_RETRY_MS / 2])
    // An open socket resets the wait
    h.last().on.open()
    await flush()
    expect(h.syncs).toBe(2)
    h.last().on.close()
    await flush()
    await h.advance(FIRST_RETRY_MS / 2)
    expect(h.sockets.length).toBe(7)
  })

  test('the jitter spreads reconnects over the back half of the window', async () => {
    const h = harness({}, 0.99)
    await opened(h)
    h.last().on.close()
    await flush()
    await h.advance(4_900)
    expect(h.sockets.length).toBe(1)
    await h.advance(100)
    expect(h.sockets.length).toBe(2)
  })

  test('a socket turned away before it opened asks for a fresh token next time', async () => {
    const h = harness()
    h.live.start()
    await h.advance(0)
    h.last().on.close() // the server refused the handshake
    await flush()
    await h.advance(FIRST_RETRY_MS)
    expect(h.last().url).toContain('token=fresh1')
  })

  test('renews the token in band before the server says it runs out', async () => {
    const h = harness()
    await opened(h)
    const now = 1_000_000
    h.frame({ t: 'token.expiry', expiresAt: now + 15 * 60_000 })
    await h.advance(15 * 60_000 - 21_000)
    expect(h.last().sent.some((s) => s.includes('token.refresh'))).toBe(false)
    await h.advance(2_000)
    expect(h.last().sent).toContain(JSON.stringify({ t: 'token.refresh', token: 'fresh1' }))
    expect(h.sockets.length).toBe(1)
  })

  test('the background closes the socket and stops trying; the front opens it again', async () => {
    const h = harness()
    await opened(h)
    h.live.stop()
    expect(h.sockets[0]!.closed).toBe(true)
    expect(h.live.isOpen).toBe(false)
    await h.advance(5 * 60_000)
    expect(h.sockets.length).toBe(1)
    h.live.start()
    await h.advance(0)
    expect(h.sockets.length).toBe(2)
  })

  test('no connection (or pretending): closed, and back at once when it returns', async () => {
    const h = harness()
    await opened(h)
    h.live.setAllowed(false)
    expect(h.sockets[0]!.closed).toBe(true)
    await h.advance(60_000)
    expect(h.sockets.length).toBe(1)
    h.live.setAllowed(true)
    await h.advance(0)
    expect(h.sockets.length).toBe(2)
  })
})

describe('Live: frames → pulls', () => {
  test("someone else's change: one pull of that file after 300 ms, however many changes came", async () => {
    const h = harness()
    await opened(h)
    for (let i = 0; i < 50; i++) h.frame({ t: 'event.applied', id: `e${i}`, kind: 'target.cell.commit', project: 'p1', file: i < 40 ? 'f1' : 'f2', cell: `c${i}`, by: 'anna' })
    await h.advance(BATCH_MS - 1)
    expect(h.pulls).toEqual([])
    await h.advance(1)
    expect(h.pulls).toEqual([{ files: ['f1', 'f2'], audio: false }])
  })

  test("my own change's echo pulls nothing; the same name from another device does", async () => {
    const h = harness()
    await opened(h)
    h.mine.add('mine1')
    h.frame({ t: 'event.applied', id: 'mine1', kind: 'target.cell.commit', project: 'p1', file: 'f1', by: 'dev' })
    await h.advance(BATCH_MS)
    expect(h.pulls).toEqual([])
    h.frame({ t: 'event.applied', id: 'laptop1', kind: 'target.cell.commit', project: 'p1', file: 'f1', by: 'dev' })
    await h.advance(BATCH_MS)
    expect(h.pulls).toEqual([{ files: ['f1'], audio: false }])
  })

  test('a recording change pulls recordings; a change with no file runs a full sync', async () => {
    const h = harness()
    await opened(h)
    h.frame({ t: 'event.applied', id: 'a1', kind: 'cell.audio.attach', project: 'p1', file: 'f1' })
    await h.advance(BATCH_MS)
    expect(h.pulls).toEqual([{ files: ['f1'], audio: true }])
    const before = h.syncs
    h.frame({ t: 'event.applied', id: 'x1', kind: 'file.rename', project: 'p1' })
    await h.advance(BATCH_MS)
    expect(h.syncs).toBe(before + 1)
  })

  test('presence and locks: who is editing which line, never me', async () => {
    const h = harness()
    await opened(h)
    h.frame({ t: 'presence', users: [
      { connId: 'phone-test-conn-1', userId: 'dev', focusedCell: 'c9', ts: 1 },
      { connId: 'web1', userId: 'anna', currentFileId: 'f1', focusedCell: 'c1', ts: 1 },
    ] })
    expect(h.live.editing()).toEqual({ c1: 'anna' })
    expect(h.live.others().map((o) => o.userId)).toEqual(['anna'])
    h.frame({ t: 'presence.tier1', users: [{ connId: 'web1', userId: 'anna', currentFileId: 'f1', focusedCell: 'c2@lane:fr', ts: 2 }] })
    expect(h.live.editing()).toEqual({ c2: 'anna' })
    h.frame({ t: 'lock.claimed', cellId: 'c5', by: { userId: 'ben', ts: 3 } })
    expect(h.live.editing()).toEqual({ c2: 'anna', c5: 'ben' })
    h.frame({ t: 'lock.released', cellId: 'c5', by: { userId: 'ben', ts: 4 } })
    h.frame({ t: 'presence.left', userId: 'anna', connId: 'web1' })
    expect(h.live.editing()).toEqual({})
    // A closed socket forgets them all
    h.frame({ t: 'presence.diff', user: { connId: 'web2', userId: 'cy', focusedCell: 'c3', ts: 5 } })
    h.live.stop()
    expect(h.live.editing()).toEqual({})
  })

  test('the phone says where it is and holds the line its editor has open, again after a reconnect', async () => {
    const h = harness()
    await opened(h)
    h.live.setPresence({ fileId: 'f1', cellId: 'c1' })
    h.live.claim('c1')
    const sent = () => h.last().sent.map((s) => JSON.parse(s))
    expect(sent()).toContainEqual({ t: 'presence.update', currentFileId: 'f1', viewingCell: 'c1' })
    expect(sent()).toContainEqual({ t: 'focus.claim', cellId: 'c1', leaseMs: 30_000 })
    await h.advance(15_000)
    expect(sent()).toContainEqual({ t: 'focus.renew', cellId: 'c1' })
    h.last().on.close()
    await flush()
    await h.advance(FIRST_RETRY_MS)
    h.last().on.open()
    await flush()
    expect(sent()).toContainEqual({ t: 'presence.update', currentFileId: 'f1', viewingCell: 'c1' })
    expect(sent()).toContainEqual({ t: 'focus.claim', cellId: 'c1', leaseMs: 30_000 })
    // My own hold, broadcast back to me, is not "someone else is editing"
    h.frame({ t: 'lock.claimed', cellId: 'c1', by: { userId: 'dev', ts: 9 } })
    expect(h.live.editing()).toEqual({})
    h.live.release()
    expect(sent()).toContainEqual({ t: 'focus.release', cellId: 'c1' })
  })
})

describe('Live: the store reads just the files named', () => {
  test('pullFiles waits for a round on the way, then asks the transport for those files only', async () => {
    const { ProjectStore } = await import('../src/data/store')
    const { MemoryStorage } = await import('../src/data/storage')
    const asked: (string[] | undefined)[] = []
    let release: () => void = () => {}
    const transport = {
      isOnline: true,
      push: (_e: unknown[], only?: string[]) => {
        asked.push(only)
        if (asked.length === 1) return new Promise<{ accepted: Record<string, number>; remote: [] }>((r) => (release = () => r({ accepted: {}, remote: [] })))
        return Promise.resolve({ accepted: {}, remote: [] })
      },
      downloadBible: async () => ({}),
      onConnectivityChange: () => () => {},
    }
    const data = { id: 'p1', name: 'P', people: [], files: {}, chapters: {}, lines: {}, otherBibles: [] }
    const store = new ProjectStore(data as never, 'dev', transport as never, new MemoryStorage())
    const full = store.syncNow()
    const live = store.pullFiles(['f2'])
    await flush()
    expect(asked).toEqual([undefined])
    release()
    await full
    await live
    expect(asked).toEqual([undefined, ['f2']])
    store.setOthersEditing({ c1: 'anna' })
    expect(store.othersEditing).toEqual({ c1: 'anna' })
  })
})
