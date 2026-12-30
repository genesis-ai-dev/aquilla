// Record over (the Station): the parts the new version is made of, the new version in place of the old (Undo brings
// the old back), and what the server is told (the website's referenceAudioId + versionChanges, then the removal).

import { afterAll, describe, expect, test } from 'bun:test'
import { recordOverParts } from '../src/data/transcribe'
import { HttpAudioTransport, type AudioHost, type AudioSync } from '../src/data/httpAudio'
import { AudioStore, emptyAudio } from '../src/data/audio'
import { MemoryStorage } from '../src/data/storage'
import { setFetcher, setFileUploader } from '../src/data/net'
import type { ServerCell } from '../src/data/cells'

const LINE = 'f1|GEN 1:1'

describe('the parts', () => {
  test('from the playhead to the end: the kept start, then the new recording', () => {
    expect(recordOverParts({ trim: [0.5, 6] }, 'old.m4a', 'new.aac', 2)).toEqual([
      { source: 'old.m4a', fromSec: 0.5, toSec: 2 },
      { source: 'new.aac', fromSec: 0, toSec: 0 },
    ])
  })
  test('a chosen part: start, new, end; a part already taken out stays out', () => {
    expect(recordOverParts({ trim: [0, 10], cut: [1, 1.5] }, 'old', 'new', 4, 6)).toEqual([
      { source: 'old', fromSec: 0, toSec: 1 },
      { source: 'old', fromSec: 1.5, toSec: 4 },
      { source: 'new', fromSec: 0, toSec: 0 },
      { source: 'old', fromSec: 6, toSec: 10 },
    ])
  })
  test('at the very start: only the new recording', () => {
    expect(recordOverParts({ trim: [0, 5] }, 'old', 'new', 0)).toEqual([{ source: 'new', fromSec: 0, toSec: 0 }])
  })
})

describe('the new version', () => {
  afterAll(() => setFetcher((url, init) => fetch(url, init) as never))

  test('replaces the old one where it played; the server gets the reference, then the removal; Undo brings it back', async () => {
    const sent: Record<string, unknown>[][] = []
    setFileUploader(async () => ({ status: 200, body: '' }))
    const cell: ServerCell = { fileId: 'f1', cellId: 'GEN 1:1', target: '', targetEventId: 'e1', sourceEventId: null, targetLang: 'es', laneId: null, validated: false, hidden: false, commentIds: [] }
    const sync: AudioSync = { isOnline: true, onConnectivityChange: () => () => {}, cellOf: (id) => (id === LINE ? cell : undefined), fileIds: () => ['f1'], lineIdsOf: () => [LINE], sendEvents: async (_f, e) => (sent.push(e), { rejected: [], stale: [] }) }
    const host: AudioHost = { syncBase: 'http://sync', me: 'dev', syncToken: async () => 'tok', cachedSyncToken: () => 'tok', forgetSyncToken: () => {} }
    const storage = new MemoryStorage()
    const store = new AudioStore({ ...emptyAudio(), policy: { selfApprove: false, approvalsNeeded: 1 } }, 'dev', () => 'contributor', new HttpAudioTransport(host, sync, 'p', storage), storage)
    const { take: old } = store.keep(LINE, { file: '/a.m4a', format: 'm4a', durationSec: 5, sizeBytes: 1, peaks: [] }, { name: 'Take 1' })
    await store.sync()
    sent.length = 0
    const made = store.recordOver(old.id, { file: '/over.wav', format: 'wav', durationSec: 6, sizeBytes: 2, peaks: [] }, 'Recorded over 2.00 s to the end on a phone')!
    expect(store.takes(LINE).map((t) => t.id)).toEqual([made.take.id])
    expect(store.playing(LINE)!.id).toBe(made.take.id)
    expect(made.take.name).toBe('Take 1')
    expect(made.take.version).toBe(2)
    await store.sync()
    const kinds = sent.flat().map((e) => e.kind)
    expect(kinds[0]).toBe('cell.audio.attach')
    expect(kinds).toContain('cell.audio.remove')
    const attach = sent.flat()[0] as { payload: Record<string, unknown> }
    expect(attach.payload.referenceAudioId).toBeTruthy()
    expect(attach.payload.versionChanges).toEqual({ kinds: ['deleted', 'inserted'], usedOn: ['GEN 1:1'], over: true })
    made.undo.run()
    expect(store.playing(LINE)!.id).toBe(old.id)
  })
})

describe('review Dec 16 #8: the old version goes only after the new one is taken', () => {
  afterAll(() => setFetcher((url, init) => fetch(url, init) as never))
  const setup = () => {
    const sent: Record<string, unknown>[][] = []
    const cell: ServerCell = { fileId: 'f1', cellId: 'GEN 1:1', target: '', targetEventId: 'e1', sourceEventId: null, targetLang: 'es', laneId: null, validated: false, hidden: false, commentIds: [] }
    const sync: AudioSync = { isOnline: true, onConnectivityChange: () => () => {}, cellOf: (id) => (id === LINE ? cell : undefined), fileIds: () => ['f1'], lineIdsOf: () => [LINE], sendEvents: async (_f, e) => (sent.push(e), { rejected: [], stale: [] }) }
    const host: AudioHost = { syncBase: 'http://sync', me: 'dev', syncToken: async () => 'tok', cachedSyncToken: () => 'tok', forgetSyncToken: () => {} }
    const storage = new MemoryStorage()
    const store = new AudioStore({ ...emptyAudio(), policy: { selfApprove: false, approvalsNeeded: 1 } }, 'dev', () => 'contributor', new HttpAudioTransport(host, sync, 'p', storage), storage)
    return { sent, store }
  }

  test('a refused upload of the new version: no removal is sent, and the old take is back', async () => {
    setFileUploader(async () => ({ status: 200, body: '' }))
    const { sent, store } = setup()
    const { take: old } = store.keep(LINE, { file: '/a.m4a', format: 'm4a', durationSec: 5, sizeBytes: 1, peaks: [] }, { name: 'Take 1' })
    await store.sync()
    sent.length = 0
    setFileUploader(async () => ({ status: 413, body: 'too big' }))
    store.recordOver(old.id, { file: '/over.wav', format: 'wav', durationSec: 6, sizeBytes: 2, peaks: [] }, 'Recorded over')
    await store.sync()
    expect(sent.flat().map((e) => e.kind)).not.toContain('cell.audio.remove')
    expect(store.takes(LINE).map((t) => t.id)).toContain(old.id)
    expect(store.status.waiting).toBe(0)
  })

  test('a taken new version: then the removal goes', async () => {
    setFileUploader(async () => ({ status: 200, body: '' }))
    const { sent, store } = setup()
    const { take: old } = store.keep(LINE, { file: '/a.m4a', format: 'm4a', durationSec: 5, sizeBytes: 1, peaks: [] }, { name: 'Take 1' })
    await store.sync()
    sent.length = 0
    store.recordOver(old.id, { file: '/over.wav', format: 'wav', durationSec: 6, sizeBytes: 2, peaks: [] }, 'Recorded over')
    await store.sync()
    const kinds = sent.map((b) => b.map((e) => e.kind))
    const attachAt = kinds.findIndex((b) => b.includes('cell.audio.attach'))
    const removeAt = kinds.findIndex((b) => b.includes('cell.audio.remove'))
    expect(attachAt).toBeGreaterThanOrEqual(0)
    expect(removeAt).toBeGreaterThan(attachAt)
  })
})

describe('review of the #8 fix', () => {
  afterAll(() => setFetcher((url, init) => fetch(url, init) as never))
  const setup = () => {
    const sent: Record<string, unknown>[][] = []
    const cell: ServerCell = { fileId: 'f1', cellId: 'GEN 1:1', target: '', targetEventId: 'e1', sourceEventId: null, targetLang: 'es', laneId: null, validated: false, hidden: false, commentIds: [] }
    const sync: AudioSync = { isOnline: true, onConnectivityChange: () => () => {}, cellOf: (id) => (id === LINE ? cell : undefined), fileIds: () => ['f1'], lineIdsOf: () => [LINE], sendEvents: async (_f, e) => (sent.push(e), { rejected: [], stale: [] }) }
    const host: AudioHost = { syncBase: 'http://sync', me: 'dev', syncToken: async () => 'tok', cachedSyncToken: () => 'tok', forgetSyncToken: () => {} }
    const storage = new MemoryStorage()
    const store = new AudioStore({ ...emptyAudio(), policy: { selfApprove: false, approvalsNeeded: 1 } }, 'dev', () => 'contributor', new HttpAudioTransport(host, sync, 'p', storage), storage)
    return { sent, store }
  }
  const rec = (file: string) => ({ file, format: 'wav' as const, durationSec: 6, sizeBytes: 2, peaks: [] })

  test('the old take had a change waiting: its removal doesn’t block the new version’s upload', async () => {
    setFileUploader(async () => ({ status: 200, body: '' }))
    const { sent, store } = setup()
    const { take: old } = store.keep(LINE, { file: '/a.m4a', format: 'm4a', durationSec: 5, sizeBytes: 1, peaks: [] }, { name: 'Take 1' })
    await store.sync()
    store.choose(old.id)
    sent.length = 0
    store.recordOver(old.id, rec('/over.wav'), 'Recorded over')
    await store.sync()
    const kinds = sent.flat().map((e) => e.kind)
    expect(kinds).toContain('cell.audio.attach')
    expect(kinds).toContain('cell.audio.remove')
    expect(store.status.waiting).toBe(0)
  })

  test('recorded over twice before sending, the newest refused: the first take is back, nothing removed', async () => {
    setFileUploader(async () => ({ status: 200, body: '' }))
    const { sent, store } = setup()
    const { take: first } = store.keep(LINE, { file: '/a.m4a', format: 'm4a', durationSec: 5, sizeBytes: 1, peaks: [] }, { name: 'Take 1' })
    await store.sync()
    sent.length = 0
    setFileUploader(async () => ({ status: 413, body: 'too big' }))
    const one = store.recordOver(first.id, rec('/over1.wav'), 'Recorded over')!
    store.recordOver(one.take.id, rec('/over2.wav'), 'Recorded over again')
    await store.sync()
    expect(sent.flat().map((e) => e.kind)).not.toContain('cell.audio.remove')
    expect(store.takes(LINE).map((t) => t.id)).toContain(first.id)
  })
})
