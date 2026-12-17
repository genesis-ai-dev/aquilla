// Waveforms (bun test): worked out once and read from the phone's cache after (Sam, Dec 12), the laptop's stored
// format byte for byte, and the weak-network order: the server's stored copy before the recording itself.

import { describe, expect, test } from 'bun:test'
import { binsFor, decodePeaks, encodePeaks, fromBase64, PeaksCache, peaksAtBins, peaksKeys, SIDECAR_BINS, toBase64, type PeaksSources } from '../src/data/peaks'
import { MemoryStorage } from '../src/data/storage'

const levels = (n: number, seed = 1) => Array.from({ length: n }, (_, i) => Math.abs(Math.sin(i * 0.37 + seed)) * 0.9)

function sources(o: Partial<PeaksSources> & { stored?: Uint8Array | null } = {}) {
  const calls = { decode: [] as string[], fetch: 0, put: [] as Uint8Array[] }
  const s: PeaksSources = {
    decode: async (source, bins) => {
      calls.decode.push(source)
      return levels(bins)
    },
    fetchStored: async () => {
      calls.fetch++
      return o.stored ?? null
    },
    putStored: async (_clip, body) => {
      calls.put.push(body)
      return 'stored'
    },
    streamUrl: (clip) => (clip.url ? `https://sync.example/audio/p/f/${clip.url.slice(17)}?t=x` : undefined),
    ...o,
  }
  return { s, calls }
}

describe('the stored format (the laptop sidecar, "AQPK" version 2)', () => {
  test('encodes the header and one byte a level, and reads it back', () => {
    const body = encodePeaks([0, 0.5, 1], 4061)
    expect(Array.from(body.slice(0, 8))).toEqual([0x41, 0x51, 0x50, 0x4b, 2, 0, 3, 0])
    // length in ms, little-endian
    expect(body[8]! | (body[9]! << 8)).toBe(4061)
    expect(Array.from(body.slice(12))).toEqual([0, 128, 255])
    const back = decodePeaks(body)!
    expect(back.durationMs).toBe(4061)
    expect(back.peaks.map((v) => Math.round(v * 255))).toEqual([0, 128, 255])
  })

  test('reads a version 1 body and refuses anything else', () => {
    const v1 = new Uint8Array([0x41, 0x51, 0x50, 0x4b, 1, 0, 2, 0, 10, 20])
    expect(decodePeaks(v1)!.peaks.length).toBe(2)
    expect(decodePeaks(v1)!.durationMs).toBeNull()
    expect(decodePeaks(new Uint8Array([1, 2, 3, 4, 2, 0, 1, 0, 0, 0, 0, 0, 9]))).toBeNull()
    expect(decodePeaks(new Uint8Array([0x41, 0x51, 0x50, 0x4b, 2, 0, 50, 0, 0, 0, 0, 0, 9]))).toBeNull() // truncated
  })

  test('narrows to fewer levels by the loudest of each group', () => {
    expect(peaksAtBins([0.1, 0.9, 0.2, 0.3], 2)).toEqual([0.9, 0.3])
    expect(peaksAtBins([0.1], 2)).toBeNull()
  })

  test('base64 round trip', () => {
    for (const n of [0, 1, 2, 3, 4, 331, 332]) {
      const bytes = new Uint8Array(Array.from({ length: n }, (_, i) => (i * 37) & 255))
      expect(Array.from(fromBase64(toBase64(bytes)))).toEqual(Array.from(bytes))
    }
  })

  test('a long recording gets 20 levels a second, at least 320, at most 4000', () => {
    expect(binsFor(4)).toBe(SIDECAR_BINS)
    expect(binsFor(60)).toBe(1200)
    expect(binsFor(3600)).toBe(4000)
  })
})

describe('worked out once, read from the cache after', () => {
  test('a take on this phone is decoded once; every later ask is the cache, also after a restart', async () => {
    const storage = new MemoryStorage()
    const { s, calls } = sources()
    const cache = new PeaksCache(storage, s)
    const clip = { file: '/rec/rec-abc.wav', durationSec: 5 }
    expect(cache.get(clip)).toBeUndefined()
    const [a, b] = await Promise.all([cache.load(clip), cache.load(clip)]) // two screens at once: one decode
    expect(a).toEqual(b)
    expect(calls.decode).toEqual(['/rec/rec-abc.wav'])
    await cache.load(clip)
    expect(cache.get(clip)?.length).toBe(SIDECAR_BINS)
    expect(calls.decode.length).toBe(1)
    // the app restarts: a new cache on the same storage draws without decoding
    const { s: s2, calls: calls2 } = sources()
    const again = new PeaksCache(storage, s2)
    expect(again.get(clip)?.length).toBe(SIDECAR_BINS)
    await again.load(clip)
    expect(calls2.decode.length).toBe(0)
  })

  test('a take only the server has: its stored copy, never the recording', async () => {
    const stored = encodePeaks(levels(SIDECAR_BINS, 3), 4061)
    const { s, calls } = sources({ stored })
    const cache = new PeaksCache(new MemoryStorage(), s)
    const clip = { url: 'frontier-audio://audio-1-x.wav', durationSec: 4.061 }
    const got = await cache.load(clip)
    expect(got?.length).toBe(SIDECAR_BINS)
    expect(calls.fetch).toBe(1)
    expect(calls.decode).toEqual([])
    await cache.load(clip)
    expect(calls.fetch).toBe(1)
  })

  test('no stored copy: the recording is streamed and decoded once, and its shape stored for everyone else', async () => {
    const { s, calls } = sources({ stored: null })
    const cache = new PeaksCache(new MemoryStorage(), s)
    const clip = { url: 'frontier-audio://audio-2-y.m4a', durationSec: 30 }
    const got = await cache.load(clip)
    expect(got?.length).toBe(600)
    expect(calls.decode).toEqual(['https://sync.example/audio/p/f/audio-2-y.m4a?t=x'])
    await new Promise((r) => setTimeout(r, 5))
    expect(calls.put.length).toBe(1)
    expect(decodePeaks(calls.put[0]!)!.peaks.length).toBe(SIDECAR_BINS)
    expect(decodePeaks(calls.put[0]!)!.durationMs).toBe(30000)
    await cache.load(clip)
    expect(calls.decode.length).toBe(1)
  })

  test('Data saver (or offline): the recording is never fetched only to draw it, and it is not asked again', async () => {
    const { s, calls } = sources({ stored: null, mayDownload: () => false })
    const cache = new PeaksCache(new MemoryStorage(), s)
    const clip = { url: 'frontier-audio://audio-3-z.m4a', durationSec: 8 }
    expect(await cache.load(clip)).toBeUndefined()
    expect(calls.decode).toEqual([])
    await cache.load(clip)
    expect(calls.fetch).toBe(1)
    // back online / data allowed: retry asks again
    cache.retry()
    cache.sources = { ...s, mayDownload: () => true }
    expect((await cache.load(clip))?.length).toBe(SIDECAR_BINS)
  })

  test('a server copy is replaced by the sharper one from the file once the file is on the phone', async () => {
    const storage = new MemoryStorage()
    const { s, calls } = sources({ stored: encodePeaks(levels(SIDECAR_BINS), 60000) })
    const cache = new PeaksCache(storage, s)
    const url = 'frontier-audio://audio-4-w.wav'
    await cache.load({ url, durationSec: 60 })
    expect(cache.get({ url, durationSec: 60 })?.length).toBe(SIDECAR_BINS)
    await cache.load({ url, file: '/rec/w.wav', durationSec: 60 })
    expect(calls.decode).toEqual(['/rec/w.wav'])
    expect(cache.get({ url, durationSec: 60 })?.length).toBe(1200)
  })

  test('kept under both the server object and the file, so a sent take finds what was worked out before sending', async () => {
    const { s, calls } = sources()
    const cache = new PeaksCache(new MemoryStorage(), s)
    cache.put({ file: '/rec/rec-k.wav', durationSec: 3 }, levels(320))
    expect(peaksKeys({ file: '/rec/rec-k.wav', url: 'frontier-audio://audio-k.wav', durationSec: 3 })).toEqual(['o:audio-k.wav', 'f:rec-k.wav'])
    expect(cache.get({ file: '/rec/rec-k.wav', url: 'frontier-audio://audio-k.wav', durationSec: 3 })?.length).toBe(320)
    await cache.load({ file: '/rec/rec-k.wav', url: 'frontier-audio://audio-k.wav', durationSec: 3 })
    expect(calls.decode.length).toBe(0)
  })
})

describe('the audio store draws from the cache', () => {
  test('waveform() gives the take’s small levels first, then the full one once worked out, and redraws', async () => {
    const { AudioStore, emptyAudio } = await import('../src/data/audio')
    const { makeSampleProject } = await import('../src/data/sample')
    const { SampleAudioTransport, SampleTransport } = await import('../src/data/transport')
    const { setPeaksCache } = await import('../src/data/peaks')
    const { s, calls } = sources()
    setPeaksCache(new PeaksCache(new MemoryStorage(), s))
    const connection = new SampleTransport(makeSampleProject(1_000_000), { latencyMs: 1 })
    const store = new AudioStore(emptyAudio(), 'alice', () => 'maintainer', new SampleAudioTransport(connection, { latencyMs: 1 }), new MemoryStorage())
    const { take } = store.keep('ps1.5', { file: '/takes/full.wav', format: 'wav', durationSec: 6, sizeBytes: 1, peaks: [0.2, 0.4] })
    let redraws = 0
    store.subscribe(() => redraws++)
    expect(store.waveform(take)).toEqual([0.2, 0.4])
    await new Promise((r) => setTimeout(r, 5))
    expect(store.waveform(take).length).toBe(SIDECAR_BINS)
    expect(redraws).toBeGreaterThan(0)
    store.waveform(take)
    expect(calls.decode).toEqual(['/takes/full.wav'])
    store.dispose()
  })
})

describe('waveform heights', () => {
  test('a decoded shape is scaled so its loudest point reaches the top, as on the laptop', async () => {
    const { normalizePeaks } = await import('../src/data/peaks')
    expect(normalizePeaks([0.1, 0.25, 0.5])).toEqual([0.2, 0.5, 1])
    expect(normalizePeaks([0, 0])).toEqual([0, 0])
    // A silent take (room noise only) stays flat: scaled against the floor, never up to full height
    const silent = normalizePeaks([0.002, 0.004, 0.003, 0.001])
    expect(Math.max(...silent)).toBeLessThan(0.1)
    expect(silent[1]).toBeCloseTo(0.08, 5)
    // Just above the floor still reaches the top
    expect(Math.max(...normalizePeaks([0.03, 0.06]))).toBe(1)
  })
})
