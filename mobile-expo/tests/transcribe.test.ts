// Transcribe: windows of the take's kept part, the website's request per window, the words written onto the take
// (wordsOnly, never into the translation), a person's own words, and the rules that protect people's work.

import { afterAll, describe, expect, test } from 'bun:test'
import { HttpAudioTransport, transcriptOf, type AudioHost, type AudioSync } from '../src/data/httpAudio'
import { AudioStore, emptyAudio } from '../src/data/audio'
import { MemoryStorage } from '../src/data/storage'
import { setFetcher, setFileUploader } from '../src/data/net'
import { joinWindows, setTranscribeGlue, windowRenders, windowsOf } from '../src/data/transcribe'
import type { ServerCell } from '../src/data/cells'

const LINE = 'f1|GEN 1:1'

describe('windows and words', () => {
  test('the kept part, less a part taken out, in windows of at most 30 s', () => {
    expect(windowsOf({ trim: [0, 70] })).toEqual([{ from: 0, to: 30 }, { from: 30, to: 60 }, { from: 60, to: 70 }])
    expect(windowsOf({ trim: [1, 20], cut: [5, 6] })).toEqual([{ from: 1, to: 5 }, { from: 6, to: 20 }])
  })

  test('each window’s words move to the file’s clock', () => {
    const j = joinWindows([
      { window: { from: 0, to: 30 }, answer: { text: 'In the', chunks: [{ text: 'In', start: 0, end: 0.4 }, { text: 'the', start: 0.4, end: 0.6 }], model: 'whisper' } },
      { window: { from: 30, to: 40 }, answer: { text: 'beginning', chunks: [{ text: 'beginning', start: 1, end: 1.8 }] } },
    ])
    expect(j.text).toBe('In the beginning')
    expect(j.chunks[2]).toEqual({ text: 'beginning', start: 31, end: 31.8 })
    expect(j.model).toBe('whisper')
  })

  test('the server’s attachment reads back as the take’s transcript', () => {
    expect(transcriptOf({ asrText: 'hola', asrModel: 'whisper', transcriptByPerson: true }, [{ word: 'Hola', start: 0, end: 4, t0: 0, t1: 1 }])).toEqual({
      words: 'Hola',
      timings: [{ word: 'Hola', start: 0, end: 4, t0: 0, t1: 1 }],
      heard: 'hola',
      model: 'whisper',
      byPerson: true,
    })
    expect(transcriptOf({}, undefined)).toBeUndefined()
  })
})

describe('against the real server’s shapes', () => {
  afterAll(() => setFetcher((url, init) => fetch(url, init) as never))

  function setup() {
    const sent: Record<string, unknown>[][] = []
    const posts: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[] = []
    const rendered: unknown[] = []
    setFileUploader(async () => ({ status: 200, body: '' }))
    setTranscribeGlue({
      render: async (parts, rate) => {
        rendered.push({ parts, rate })
        return 1
      },
      base64: async () => 'UklGRg==',
      tempDir: () => '/tmp',
      remove: () => {},
    })
    setFetcher((async (url: string, init: { body?: string; headers: Record<string, string> }) => {
      posts.push({ url, body: JSON.parse(init.body ?? '{}'), headers: init.headers })
      const n = posts.length
      return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ text: n === 1 ? 'En el' : 'principio', chunks: n === 1 ? [{ text: 'En', start: 0, end: 0.5 }, { text: 'el', start: 0.5, end: 0.8 }] : [{ text: 'principio', start: 0, end: 1 }], model: 'whisper' }) }
    }) as never)
    const cell: ServerCell = { fileId: 'f1', cellId: 'GEN 1:1', target: '', targetEventId: 'e1', sourceEventId: null, targetLang: 'es', laneId: 'lane-es', validated: false, hidden: false, commentIds: [] }
    const sync: AudioSync = {
      isOnline: true,
      onConnectivityChange: () => () => {},
      cellOf: (id) => (id === LINE ? cell : undefined),
      fileIds: () => ['f1'],
      lineIdsOf: () => [LINE],
      sendEvents: async (_f, events) => {
        sent.push(events)
        return { rejected: [], stale: [] }
      },
    }
    const host: AudioHost = { syncBase: 'http://sync', identityBase: 'http://id', sessionToken: () => 'jwt', me: 'dev', syncToken: async () => 'tok', cachedSyncToken: () => 'tok', forgetSyncToken: () => {} }
    const storage = new MemoryStorage()
    const transport = new HttpAudioTransport(host, sync, 'proj', storage)
    const store = new AudioStore({ ...emptyAudio(), policy: { selfApprove: false, approvalsNeeded: 1 } }, 'dev', () => 'contributor', transport, storage)
    return { store, sent, posts, rendered }
  }

  test('two windows, the JWT to identity, then one attach with the words only', async () => {
    const { store, sent, posts, rendered } = setup()
    const { take } = store.keep(LINE, { file: '/takes/a.m4a', format: 'm4a', durationSec: 40, sizeBytes: 1, peaks: [] }, { trim: [0, 40] })
    await store.sync()
    sent.length = 0
    const r = await store.transcribe(take.id, 'En el principio')
    expect(r).toEqual({ ok: true })
    expect(rendered).toEqual([{ parts: [{ source: '/takes/a.m4a', fromSec: 0, toSec: 30 }], rate: 16000 }, { parts: [{ source: '/takes/a.m4a', fromSec: 30, toSec: 40 }], rate: 16000 }])
    expect(posts[0]!.url).toBe('http://id/api/v1/audio/transcriptions')
    expect(posts[0]!.headers.Authorization).toBe('Bearer jwt')
    expect(posts[0]!.headers['Idempotency-Key']).toBeTruthy()
    expect(posts[0]!.body).toEqual({ projectId: 'proj', input_audio: { data: 'UklGRg==', format: 'wav' }, language: 'es' })
    const attach = sent.flat()[0] as { kind: string; payload: Record<string, unknown> }
    expect(attach.kind).toBe('cell.audio.attach')
    expect(attach.payload).toMatchObject({ wordsOnly: true, slot: 'recording', asr: { text: 'En el principio', model: 'whisper' }, targetLang: 'es', laneId: 'lane-es' })
    expect((attach.payload.timings as { word: string; t0: number }[]).map((w) => [w.word, w.t0])).toEqual([['En', 0], ['el', 0.5], ['principio', 30]])
    expect(attach.payload.byPerson).toBeUndefined()
    expect(store.take(take.id)!.transcript!.words).toBe('En el principio')
  })

  test('a person’s words are theirs; transcribing again asks; an approved take keeps its words', async () => {
    const { store, sent } = setup()
    const { take } = store.keep(LINE, { file: '/takes/a.m4a', format: 'm4a', durationSec: 5, sizeBytes: 1, peaks: [] }, { trim: [0, 5] })
    await store.sync()
    await store.transcribe(take.id, '')
    sent.length = 0
    expect(await store.saveTranscript(take.id, 'En el comienzo')).toEqual({ ok: true })
    expect((sent.flat()[0] as { payload: Record<string, unknown> }).payload).toMatchObject({ byPerson: true, wordsOnly: true })
    const again = await store.transcribe(take.id, '')
    expect(again.ok).toBe(false)
    expect(await store.transcribe(take.id, '', { replacingPerson: true })).toEqual({ ok: true })
  })
})

describe('a sent take is downloaded once for all its windows (review #24)', () => {
  test('a server recording: one copy of the kept span, every window cut from it', () => {
    const windows = windowsOf({ trim: [5, 75] })
    expect(windows.length).toBe(3)
    const r = windowRenders('https://sync/audio/p/f/x?t=tok', windows, '/tmp/whole.wav')
    expect(r.whole).toEqual({ source: 'https://sync/audio/p/f/x?t=tok', fromSec: 5, toSec: 75 })
    expect(r.parts).toEqual([
      { source: '/tmp/whole.wav', fromSec: 0, toSec: 30 },
      { source: '/tmp/whole.wav', fromSec: 30, toSec: 60 },
      { source: '/tmp/whole.wav', fromSec: 60, toSec: 70 },
    ])
    expect(r.parts.every((p) => !p.source.startsWith('http'))).toBe(true)
  })
  test('a file on the phone, or one window, is cut directly', () => {
    expect(windowRenders('/takes/a.m4a', windowsOf({ trim: [0, 70] }), '/tmp/w.wav').whole).toBeUndefined()
    expect(windowRenders('https://x/a', windowsOf({ trim: [0, 20] }), '/tmp/w.wav')).toEqual({ parts: [{ source: 'https://x/a', fromSec: 0, toSec: 20 }] })
  })
})
