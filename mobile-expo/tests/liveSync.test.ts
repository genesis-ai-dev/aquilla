// The rest of Live's promises (Dec 14 meeting): another person's new recording shows without leaving the screen;
// a poll under the socket (2 min while it's open, 30 s while it isn't); the socket closes in the background and
// comes back (with a full sync) in the foreground; others' edits land from the frame itself, ~at once.

import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { AudioStore, emptyAudio, type Take } from '../src/data/audio'
import { LiveConnection } from '../src/data/live'
import { MemoryStorage } from '../src/data/storage'
import type { AudioTransport, RemoteTakes } from '../src/data/transport'
import { POLL_LIVE_MS, POLL_NO_SOCKET_MS, startPolling, type PollClock } from '../src/sync/poll'
import { SessionStore } from '../src/state/session'
import { FakeSync, restoreNet } from './helpers/fakeSync'
import { phone, until, type Phone } from './helpers/phone'

afterAll(restoreNet)

function manualClock() {
  let now = 0
  const timers: { fn: () => void; every: number; next: number }[] = []
  const clock: PollClock = {
    now: () => now,
    setInterval: (fn, ms) => {
      const t = { fn, every: ms, next: now + ms }
      timers.push(t)
      return t
    },
    clearInterval: (id) => {
      const i = timers.indexOf(id as (typeof timers)[number])
      if (i >= 0) timers.splice(i, 1)
    },
  }
  const advance = (ms: number) => {
    const end = now + ms
    for (;;) {
      const t = timers.filter((x) => x.next <= end).sort((a, b) => a.next - b.next)[0]
      if (!t) break
      now = t.next
      t.next += t.every
      t.fn()
    }
    now = end
  }
  return { clock, advance }
}

describe('the poll under Live', () => {
  test('every 2 minutes while the socket is open, every 30 s while it is not, never with no connection', () => {
    const { clock, advance } = manualClock()
    let socket = true
    let online = true
    let rounds = 0
    const stop = startPolling({ socketOpen: () => socket, online: () => online, run: () => void rounds++, clock })
    advance(POLL_LIVE_MS - 10_000)
    expect(rounds).toBe(0)
    advance(10_000)
    expect(rounds).toBe(1)
    advance(POLL_LIVE_MS)
    expect(rounds).toBe(2)
    // The socket drops: within 30 s of the last round, and every 30 s after
    socket = false
    advance(POLL_NO_SOCKET_MS)
    expect(rounds).toBe(3)
    advance(POLL_NO_SOCKET_MS * 2)
    expect(rounds).toBe(5)
    online = false
    advance(POLL_LIVE_MS * 3)
    expect(rounds).toBe(5)
    online = true
    socket = true
    advance(5_000)
    expect(rounds).toBe(6)
    stop()
    advance(POLL_LIVE_MS * 5)
    expect(rounds).toBe(6)
  })
})

describe('background and foreground', () => {
  test('the app going to the background closes the socket; coming back opens it again and syncs once', async () => {
    const opened: { closed: boolean }[] = []
    let syncs = 0
    const live = new LiveConnection({
      syncBase: 'http://sync.test',
      projectId: 'p1',
      username: 'dev',
      token: async () => 'tok',
      freshToken: async () => 'tok',
      isMine: () => false,
      pull: () => {},
      syncNow: () => void syncs++,
      onChange: () => {},
      open: (_url, on) => {
        const s = { closed: false }
        opened.push(s)
        setTimeout(() => !s.closed && on.open(), 1)
        return { send: () => {}, close: () => void (s.closed = true) }
      },
    })
    const session = new SessionStore(new MemoryStorage())
    session.live = live
    live.start()
    await until(() => live.isOpen, 1000, 'open')
    expect(syncs).toBe(1)
    session.setInBackground(true)
    expect(live.isOpen).toBe(false)
    expect(opened[0]!.closed).toBe(true)
    // Nothing reconnects while in the background
    await new Promise((r) => setTimeout(r, 50))
    expect(opened.length).toBe(1)
    session.setInBackground(false)
    await until(() => live.isOpen, 1000, 'open again')
    expect(opened.length).toBe(2)
    expect(syncs).toBe(2)
    live.stop()
  })
})

describe('another person’s new recording', () => {
  const take = (id: string, by: string, lineId: string): Take => ({
    id,
    lineId,
    name: 'Take 1',
    by,
    at: Date.now(),
    url: `https://sync.test/audio/${id}`,
    format: 'wav' as Take['format'],
    durationSec: 3,
    sizeBytes: 1000,
    trim: [0, 3],
    peaks: [],
    approvals: [],
    track: 'main',
    history: [],
  })

  test('appears on my phone as soon as Live says so, without leaving the screen', async () => {
    const server: RemoteTakes = { lineIds: ['f|OBA 1:1'], takes: [], plays: {} }
    const transport: AudioTransport = {
      isOnline: true,
      uploadTake: async () => ({ url: '' }),
      pushTakes: async () => ({ accepted: [] }),
      onConnectivityChange: () => () => {},
      pullTakes: async () => JSON.parse(JSON.stringify(server)) as RemoteTakes,
    }
    const audio = new AudioStore(emptyAudio(), 'dev', () => 'maintainer', transport, new MemoryStorage(), { deleteFile: () => {} })
    let changes = 0
    audio.subscribe(() => void changes++)
    let socket: { message(d: string): void } | undefined
    const live = new LiveConnection({
      syncBase: 'http://sync.test',
      projectId: 'p1',
      username: 'dev',
      token: async () => 'tok',
      freshToken: async () => 'tok',
      isMine: () => false,
      pull: (_files, withAudio) => {
        if (withAudio) void audio.pull()
      },
      syncNow: () => {},
      onChange: () => {},
      open: (_url, on) => {
        socket = on
        setTimeout(() => on.open(), 1)
        return { send: () => {}, close: () => {} }
      },
    })
    live.start()
    await until(() => live.isOpen, 1000, 'open')
    expect(audio.takes('f|OBA 1:1')).toEqual([])
    // Alice records a take on her phone: the server has it, and says so on the socket
    server.takes.push(take('t-alice', 'alice', 'f|OBA 1:1'))
    const sent = Date.now()
    socket!.message(JSON.stringify({ t: 'event.applied', id: 'ev-take', kind: 'cell.audio.attach', project: 'p1', file: 'f', cell: 'OBA 1:1', by: 'alice' }))
    await until(() => audio.takes('f|OBA 1:1').length === 1, 2000, 'the take')
    expect(Date.now() - sent).toBeLessThan(1000)
    expect(audio.takes('f|OBA 1:1')[0]).toMatchObject({ id: 't-alice', by: 'alice' })
    expect(changes).toBeGreaterThan(0)
    live.stop()
  })
})

describe('others’ edits land from the frame itself', () => {
  let open: Phone[] = []
  afterEach(() => {
    for (const p of open) p.close()
    open = []
  })

  test('the rows in event.applied show on the other phone without reading the file again', async () => {
    const fake = new FakeSync('bible-es', 'file-oba', [{ cellId: 'OBA 1:1', source: 'The vision.', target: 'Visión.', by: 'carol' }]).install()
    const dev = phone(fake, 'dev')
    const alice = phone(fake, 'alice')
    open.push(dev, alice)
    await until(() => dev.live.isOpen && alice.live.isOpen, 2000, 'sockets')
    const reads: string[] = []
    const inner = fake.fetcher
    const { setFetcher } = await import('../src/data/net')
    setFetcher(async (url, init) => {
      if (url.includes('/cells') && init.headers.Authorization?.includes('alice')) reads.push(url)
      return inner(url, init)
    })
    dev.store.editTarget('file-oba|OBA 1:1', 'Visión (en vivo).')
    await until(() => alice.store.line('file-oba|OBA 1:1')!.target === 'Visión (en vivo).', 3000, 'live edit')
    expect(alice.store.line('file-oba|OBA 1:1')!.remoteChange?.by).toBe('dev')
    // Alice's phone read no cells to get it: the frame carried them
    expect(reads).toEqual([])
  })
})
