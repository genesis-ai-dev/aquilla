// The real server's audio transport (httpAudio.ts) against fakes: the file goes up first with the file's own token,
// then the take as cell.audio.* events in the website's shapes; later changes send only what changed; others' takes
// come back from audio-attachments; a dropped connection leaves everything waiting.

import { afterAll, describe, expect, test } from 'bun:test'
import { HttpAudioTransport, type AudioHost, type AudioSync } from '../src/data/httpAudio'
import { AudioStore, emptyAudio } from '../src/data/audio'
import { MemoryStorage } from '../src/data/storage'
import { setFetcher, setFileUploader } from '../src/data/net'
import type { ServerCell } from '../src/data/cells'

const LINE = 'f1|GEN 1:1'
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))

function setup() {
  const uploads: { url: string; path: string; type: string; auth: string }[] = []
  const sent: Record<string, unknown>[][] = []
  let online = true
  let uploadAnswers: number[] = []
  setFileUploader(async (url, path, type, auth) => {
    const status = uploadAnswers.shift() ?? 200
    if (status === 0) return { status: 0, body: 'dropped' }
    uploads.push({ url, path, type, auth })
    return { status, body: '' }
  })
  const listeners = new Set<(on: boolean) => void>()
  const cell: ServerCell = { fileId: 'f1', cellId: 'GEN 1:1', target: '', targetEventId: 'e1', sourceEventId: null, targetLang: 'es', laneId: 'lane-es', validated: false, hidden: false, commentIds: [] }
  const sync: AudioSync = {
    get isOnline() {
      return online
    },
    onConnectivityChange: (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    cellOf: (id) => (id === LINE || id === 'f1|GEN 1:2' ? { ...cell, cellId: id.split('|')[1]! } : undefined),
    fileIds: () => ['f1'],
    lineIdsOf: () => [LINE, 'f1|GEN 1:2'],
    sendEvents: async (_fileId, events) => {
      sent.push(events)
      return { rejected: [], stale: [] }
    },
  }
  const host: AudioHost = {
    syncBase: 'http://sync',
    me: 'dev',
    syncToken: async (_p, f) => `tok-${f}`,
    cachedSyncToken: (_p, f) => `tok-${f}`,
    forgetSyncToken: () => {},
  }
  const storage = new MemoryStorage()
  const transport = new HttpAudioTransport(host, sync, 'proj', storage)
  const store = new AudioStore({ ...emptyAudio(), policy: { selfApprove: true, approvalsNeeded: 1 } }, 'dev', () => 'contributor', transport, storage)
  const setOnline = (on: boolean) => {
    online = on
    for (const l of listeners) l(on)
  }
  return { store, transport, uploads, sent, setOnline, failUploads: (...s: number[]) => (uploadAnswers = s) }
}

const rec = { file: '/takes/a.m4a', format: 'm4a' as const, durationSec: 4, sizeBytes: 30_000, peaks: [0.2, 0.6] }

describe('sending a take to the real server', () => {
  // The fakes are process-wide: give the next test files the real network back
  afterAll(() => setFetcher((url, init) => fetch(url, init) as never))

  test('the file goes up with the file’s token, then attach and my approval, in the website’s shapes', async () => {
    const { store, uploads, sent } = setup()
    const { take } = store.keep(LINE, rec, { trim: [0.5, 4] })
    await store.sync()
    expect(uploads).toHaveLength(1)
    expect(uploads[0]!.url).toMatch(/^http:\/\/sync\/audio\/proj\/f1\/audio-GEN_1_1-\d+-[a-z0-9]+\.m4a$/)
    expect(uploads[0]!.auth).toBe('Bearer tok-f1')
    expect(uploads[0]!.type).toBe('audio/mp4')
    const kinds = sent.flat().map((e) => e.kind)
    expect(kinds).toEqual(['cell.audio.attach', 'cell.audio.validate'])
    const attach = sent[0]![0] as { cellId: string; author: string; payload: Record<string, unknown> }
    expect(attach.cellId).toBe('GEN 1:1')
    expect(attach.author).toBe('dev')
    expect(attach.payload.slot).toBe('recording')
    expect(attach.payload.url).toBe(store.take(take.id)!.url)
    expect(String(attach.payload.url)).toStartWith('frontier-audio://audio-GEN_1_1-')
    expect(attach.payload.trimStartMs).toBe(500)
    expect(attach.payload.trimEndMs).toBeUndefined()
    expect(attach.payload.durationMs).toBe(4000)
    expect(attach.payload.laneId).toBe('lane-es')
    expect(store.sendState(take.id)).toBe('sent')
  })

  test('later changes send only what changed; deleting sends a removal', async () => {
    const { store, sent } = setup()
    const { take } = store.keep(LINE, rec)
    await store.sync()
    sent.length = 0
    store.rename(take.id, 'Best one')
    await store.sync()
    expect(sent.flat().map((e) => e.kind)).toEqual(['cell.audio.rename'])
    sent.length = 0
    store.setTrim(take.id, [1, 3])
    await store.sync()
    // A trim clears approvals: trim, then my approval taken back
    expect(sent.flat().map((e) => e.kind)).toEqual(['cell.audio.trim', 'cell.audio.unvalidate'])
    sent.length = 0
    store.remove(take.id)
    await store.sync()
    expect(sent.flat().map((e) => e.kind)).toEqual(['cell.audio.remove'])
  })

  test('no connection mid-upload: nothing is lost, and it goes when the connection is back', async () => {
    const { store, uploads, sent, failUploads, setOnline } = setup()
    failUploads(0)
    const { take } = store.keep(LINE, rec)
    await store.sync()
    expect(uploads).toHaveLength(0)
    expect(store.sendState(take.id)).toBe('phone')
    setOnline(false)
    setOnline(true)
    await tick(60)
    await store.sync()
    expect(uploads).toHaveLength(1)
    expect(sent.flat()[0]!.kind).toBe('cell.audio.attach')
    expect(store.sendState(take.id)).toBe('sent')
  })

  test('others’ takes come in from audio-attachments, play through the audio route, and my approval goes out', async () => {
    const { store, sent } = setup()
    setFetcher(async (url) => {
      expect(url).toBe('http://sync/api/v1/projects/proj/files/f1/audio-attachments?lane=es')
      const body = {
        cells: {
          'GEN 1:2': {
            attachments: {
              'audio-GEN_1_2-1765300000000-abc.m4a': { audioId: 'audio-GEN_1_2-1765300000000-abc.m4a', url: 'frontier-audio://audio-GEN_1_2-1765300000000-abc.m4a', slot: 'recording', mimeType: 'audio/mp4', durationMs: 3000, label: 'Take 1', trimStartMs: null, trimEndMs: null, validators: [], recordedBy: 'alice', role: 'dub' },
            },
            selectedBySlot: { recording: 'audio-GEN_1_2-1765300000000-abc.m4a' },
            selectedAudioId: 'audio-GEN_1_2-1765300000000-abc.m4a',
          },
        },
      }
      return { status: 200, ok: true, text: async () => JSON.stringify(body), headers: { get: () => null } }
    })
    await store.pull()
    const theirs = store.playing('f1|GEN 1:2')!
    expect(theirs.by).toBe('alice')
    expect(theirs.durationSec).toBe(3)
    expect(theirs.at).toBe(1765300000000)
    expect(store.source(theirs)).toBe('http://sync/audio/proj/f1/audio-GEN_1_2-1765300000000-abc.m4a?t=tok-f1')
    store.setApproved(theirs.id, true)
    await store.sync()
    const ev = sent.flat()
    expect(ev.map((e) => e.kind)).toEqual(['cell.audio.validate'])
    expect((ev[0]!.payload as { audioId: string }).audioId).toBe('audio-GEN_1_2-1765300000000-abc.m4a')
  })
})
