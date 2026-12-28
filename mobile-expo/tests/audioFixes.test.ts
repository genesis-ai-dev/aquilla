// Review fixes on takes and the real server (httpAudio.ts, audio.ts): refused takes stay visible (finding 4), ids
// stay the same across retries (finding 6), long takes go up in resumable parts and a refusal stops the retries
// (finding 7).

import { afterAll, describe, expect, test } from 'bun:test'
import { HttpAudioTransport, type AudioHost, type AudioSync } from '../src/data/httpAudio'
import { AudioStore, emptyAudio } from '../src/data/audio'
import { MemoryStorage } from '../src/data/storage'
import { setFetcher, setFilePartUploader, setFileUploader, setFileSizer } from '../src/data/net'
import type { ServerCell } from '../src/data/cells'

const LINE = 'f1|GEN 1:1'
const MB = 1024 * 1024

type Ans = { status: number; body: string }
function setup(opts: { events?: (events: Record<string, unknown>[]) => { rejected: { id: string; status: number; reason: string }[]; stale: { id: string }[] } | 'drop' } = {}) {
  const puts: string[] = []
  const parts: { url: string; offset: number; length: number }[] = []
  const posts: { url: string; body?: unknown }[] = []
  const sent: Record<string, unknown>[][] = []
  let putAnswers: Ans[] = []
  let partAnswers: Ans[] = []
  setFileUploader(async (url) => {
    puts.push(url)
    return putAnswers.shift() ?? { status: 200, body: '' }
  })
  setFilePartUploader(async ({ url, offset, length }) => {
    const a = partAnswers.shift() ?? { status: 200, body: JSON.stringify({ partNumber: 0, etag: `etag-${offset}` }) }
    if (a.status === 200) parts.push({ url, offset, length })
    return a
  })
  setFetcher(async (url, init) => {
    posts.push({ url, body: init.body ? JSON.parse(init.body) : undefined })
    const body = url.includes('multipart=create') ? { uploadId: 'up-1', partSizeBytes: 16 * MB } : { ok: true }
    return { status: 200, ok: true, text: async () => JSON.stringify(body), headers: { get: () => null } }
  })
  let online = true
  const cell: ServerCell = { fileId: 'f1', cellId: 'GEN 1:1', target: '', targetEventId: 'e1', sourceEventId: null, targetLang: 'es', laneId: null, validated: false, hidden: false, commentIds: [] }
  const sync: AudioSync = {
    get isOnline() {
      return online
    },
    onConnectivityChange: () => () => {},
    cellOf: (id) => (id === LINE ? cell : undefined),
    fileIds: () => ['f1'],
    lineIdsOf: () => [LINE],
    sendEvents: async (_f, events) => {
      sent.push(events)
      const r = opts.events?.(events) ?? { rejected: [], stale: [] }
      if (r === 'drop') {
        online = false
        throw Object.assign(new Error('No connection to the server.'), { kind: 'offline' })
      }
      return r
    },
  }
  const host: AudioHost = { syncBase: 'http://sync', me: 'dev', syncToken: async () => 'tok', cachedSyncToken: () => 'tok', forgetSyncToken: () => {} }
  const storage = new MemoryStorage()
  const transport = new HttpAudioTransport(host, sync, 'proj', storage)
  const store = new AudioStore({ ...emptyAudio(), policy: { selfApprove: false, approvalsNeeded: 1 } }, 'dev', () => 'contributor', transport, storage)
  return {
    store,
    transport,
    puts,
    parts,
    posts,
    sent,
    setOnline: (on: boolean) => (online = on),
    answerPuts: (...a: Ans[]) => (putAnswers = a),
    answerParts: (...a: Ans[]) => (partAnswers = a),
  }
}

const rec = (sizeBytes = 30_000) => ({ file: '/takes/a.m4a', format: 'm4a' as const, durationSec: 4, sizeBytes, peaks: [0.2] })

afterAll(() => {
  setFilePartUploader(undefined)
  setFileSizer(undefined)
  setFetcher((url, init) => fetch(url, init) as never)
})

describe('a refused take (finding 4)', () => {
  test('stays on the phone with why, through later reads of the server’s takes, and can be sent again', async () => {
    let refuse = true
    const { store, transport } = setup({ events: (events) => ({ rejected: refuse ? events.map((e) => ({ id: e.id as string, status: 403, reason: 'insufficient role' })) : [], stale: [] }) })
    const { take } = store.keep(LINE, rec())
    await store.sync()
    expect(store.take(take.id)?.refused).toMatch(/role/)
    expect(store.sendState(take.id)).toBe('refused')
    // The next read of the server (which doesn't have it) must not drop it
    store.applyRemote({ lineIds: [LINE], takes: [], plays: {} })
    expect(store.take(take.id)).toBeDefined()
    expect(store.take(take.id)?.refused).toBeDefined()
    // Send again: the rule changed
    refuse = false
    store.sendAgain(take.id)
    await store.sync()
    expect(store.take(take.id)?.refused).toBeUndefined()
    expect(store.sendState(take.id)).toBe('sent')
    expect(transport.audioIdOf(take.id)).toBeDefined()
  })
})

describe('the same ids on every retry (finding 6)', () => {
  test('a take’s file keeps its name, and its events their ids, across retry rounds', async () => {
    let drop = true
    const s = setup({ events: () => (drop ? 'drop' : { rejected: [], stale: [] }) })
    const { take } = s.store.keep(LINE, rec())
    await s.store.sync()
    s.setOnline(true)
    drop = false
    await s.store.sync()
    expect(s.sent).toHaveLength(2)
    expect(s.sent[1]!.map((e) => e.id)).toEqual(s.sent[0]!.map((e) => e.id))
    // Upload again for the same take (a dropped answer): the same name
    const again = await s.transport.uploadTake({ ...take, id: 'other' }, '/takes/a.m4a')
    const first = await s.transport.uploadTake(take, '/takes/a.m4a')
    expect(first.url).not.toBe(again.url)
    expect(s.puts[0]).toBe(s.puts[s.puts.length - 1])
  })

  test('“already stored under this id” counts as sent', async () => {
    const s = setup()
    s.answerPuts({ status: 409, body: 'audio already stored under this id' })
    const { take } = s.store.keep(LINE, rec())
    await s.store.sync()
    expect(s.store.sendState(take.id)).toBe('sent')
  })
})

describe('long takes (finding 7)', () => {
  test('go up in parts, and a dropped part carries on from that part', async () => {
    const s = setup()
    s.answerParts({ status: 200, body: JSON.stringify({ etag: 'a' }) }, { status: 0, body: 'dropped' })
    const { take } = s.store.keep(LINE, rec(40 * MB))
    await s.store.sync()
    expect(s.puts).toHaveLength(0)
    expect(s.parts.map((p) => p.offset)).toEqual([0])
    expect(s.store.sendState(take.id)).toBe('phone')
    s.setOnline(true)
    await s.store.sync()
    // Part 1 was never sent again; parts 2 and 3 went, then complete with all three
    expect(s.parts.map((p) => p.offset)).toEqual([0, 16 * MB, 32 * MB])
    expect(s.parts[2]!.length).toBe(8 * MB)
    const creates = s.posts.filter((p) => p.url.includes('multipart=create'))
    expect(creates).toHaveLength(1)
    const complete = s.posts.find((p) => p.url.includes('multipart=complete'))!
    expect((complete.body as { parts: unknown[] }).parts).toHaveLength(3)
    expect(s.store.sendState(take.id)).toBe('sent')
  })

  test('too big or missing on the phone: no endless retries, the take says why', async () => {
    const s = setup()
    setFilePartUploader(undefined)
    s.answerPuts({ status: 413, body: '{"error":"audio too large"}' })
    const { take } = s.store.keep(LINE, rec(120 * MB))
    await s.store.sync()
    expect(s.store.status.waiting).toBe(0)
    expect(s.store.take(take.id)?.refused).toMatch(/too big/)
    const s2 = setup()
    s2.answerPuts({ status: -1, body: 'The recording’s file is missing on this phone' })
    const t2 = s2.store.keep(LINE, rec()).take
    await s2.store.sync()
    expect(s2.store.take(t2.id)?.refused).toMatch(/missing/)
    expect(s2.transport.isOnline).toBe(true)
  })
})

describe('a long playback outliving its token (finding 10)', () => {
  test('the stream comes back with a new token for the same file', async () => {
    let n = 0
    const forgot: string[] = []
    const host: AudioHost = { syncBase: 'http://sync', me: 'dev', syncToken: async () => `tok${++n}`, cachedSyncToken: () => 'tok0', forgetSyncToken: (_p, f) => void forgot.push(f) }
    const sync = { isOnline: true, onConnectivityChange: () => () => {}, cellOf: () => undefined, fileIds: () => [], lineIdsOf: () => [], sendEvents: async () => ({ rejected: [], stale: [] }) } as AudioSync
    const t = new HttpAudioTransport(host, sync, 'proj', new MemoryStorage())
    const url = t.playable({ id: 'x', lineId: 'f 1|GEN 1:1', url: 'frontier-audio://audio-a.m4a' } as never)!
    expect(url).toBe('http://sync/audio/proj/f%201/audio-a.m4a?t=tok0')
    expect(await t.refreshPlayable(url)).toBe('http://sync/audio/proj/f%201/audio-a.m4a?t=tok1')
    expect(forgot).toEqual(['f 1'])
    expect(await t.refreshPlayable('file:///takes/a.m4a')).toBeUndefined()
  })
})

import { SessionStore } from '../src/state/session'

describe('a recording the app didn’t live to finish (finding 8)', () => {
  test('comes back unapproved on its line when its project opens, once', async () => {
    const storage = new MemoryStorage()
    const session = new SessionStore(storage)
    await session.signIn({ id: 'sample', label: 'Sample' }, 'sam', 'x').catch(() => undefined)
    const store = await session.openProject('sample')
    if (!store) throw new Error('sample did not open')
    const lineId = store.chapter(store.file(Object.keys(store.project.files)[0]!).chapterIds[0]!).lineIds[1]!
    session.recordingStarted('/takes/rec-1.wav', lineId)
    session.closeProject()
    // The app is killed; at the next launch the native recorder reports the file
    const left = [{ path: '/takes/rec-1.wav', format: 'wav' as const, startedAt: 1_700_000_000_000, sizeBytes: 44 + 96_000 * 3 }]
    session.collectOrphans(() => left[0], () => left.shift())
    await session.openProject('sample')
    const take = session.audio!.takes(lineId).find((t) => t.file === '/takes/rec-1.wav')!
    expect(take.name).toBe('Recovered take')
    expect(take.approvals).toEqual([])
    expect(take.durationSec).toBeCloseTo(3, 1)
    expect(session.recovered).toBe(1)
    session.closeProject()
    await session.openProject('sample')
    expect(session.audio!.takes(lineId).filter((t) => t.file === '/takes/rec-1.wav')).toHaveLength(1)
  })
})
