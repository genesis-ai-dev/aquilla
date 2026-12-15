// A recording's waveform, worked out once and kept (Sam, Dec 12: "always the full waveform; draw it once and keep
// it"). The laptop's system, ported for the phone:
//   - the laptop's waveform cache (src/lib/audio/peaks-cache.ts) is MMKV here: one small entry per recording, so
//     scrolling, reopening a screen or restarting the app never decodes a recording twice;
//   - the copy stored next to each recording on the server (src/lib/audio/peaks-sidecar.ts, "AQPK", 320 levels a
//     byte each, about 330 bytes) is read and written in exactly the laptop's format, so a waveform either side
//     works out is drawn by the other without decoding;
//   - the order is the laptop's (src/lib/audio/peaks-loader.ts): what this phone already has, then the recording's
//     file on the phone, then the server's stored copy, and only then the recording itself, streamed and decoded.
// On a weak or metered network the stored copy is a few hundred bytes instead of the whole recording, and with
// Data saver on a metered network the recording itself is never fetched just to draw it.

import type { KeyValueStorage } from './storage'

/** The one count the server's copy is written at (src/lib/audio/peaks-sidecar.ts SIDECAR_BINS). */
export const SIDECAR_BINS = 320
const MAGIC = [0x41, 0x51, 0x50, 0x4b] // "AQPK"
/** The native decoder's own ceiling (Modules/AudioNative Peaks.kt). */
const MAX_BINS = 4000
/** Levels a second worked out from a file this phone decodes itself (the timeline's sharp waveform). */
export const PEAKS_PER_SEC = 20

/**
 * The quietest loudest-point a shape is scaled against: the laptop's floor (src/lib/audio/live-take-shape.ts
 * LIVE_PEAK_FLOOR, the same as data/liveWave.ts). A take whose loudest point is below it is drawn at its true, small
 * height instead of being blown up to full height (a silent take drew as a solid block, Dec 14).
 */
export const PEAK_FLOOR = 0.05

/** Scales a shape so its loudest point reaches the top, as the laptop does, but never by more than 1 / PEAK_FLOOR. */
export function normalizePeaks(peaks: number[]): number[] {
  let max = 0
  for (const v of peaks) if (v > max) max = v
  if (max <= 0 || max >= 0.999) return peaks
  const k = 1 / Math.max(max, PEAK_FLOOR)
  return peaks.map((v) => Math.min(1, v * k))
}

/** How many levels to work out for a recording of this length: at least the shared 320, 20 a second, at most 4000. */
export function binsFor(durationSec: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return SIDECAR_BINS
  return Math.max(SIDECAR_BINS, Math.min(MAX_BINS, Math.round(durationSec * PEAKS_PER_SEC)))
}

/** Fewer levels from more, each the loudest of its group (src/lib/audio/peaks-sidecar.ts peaksAtBins). */
export function peaksAtBins(peaks: ArrayLike<number>, bins: number): number[] | null {
  if (!Number.isInteger(bins) || bins <= 0 || bins > peaks.length) return null
  const out = new Array<number>(bins)
  for (let i = 0; i < bins; i++) {
    const from = Math.floor((i * peaks.length) / bins)
    const to = Math.max(from + 1, Math.floor(((i + 1) * peaks.length) / bins))
    let max = 0
    for (let j = from; j < to; j++) if (peaks[j]! > max) max = peaks[j]!
    out[i] = max
  }
  return out
}

/** The server's stored body (version 2): "AQPK", 2, 0, bins (uint16 LE), length in ms (uint32 LE), a byte a level. */
export function encodePeaks(peaks: ArrayLike<number>, durationMs?: number | null): Uint8Array {
  const bins = peaks.length
  const out = new Uint8Array(12 + bins)
  out.set(MAGIC, 0)
  out[4] = 2
  out[5] = 0
  out[6] = bins & 0xff
  out[7] = (bins >> 8) & 0xff
  const ms = durationMs != null && Number.isFinite(durationMs) && durationMs > 0 ? Math.min(0xffffffff, Math.round(durationMs)) : 0
  out[8] = ms & 0xff
  out[9] = (ms >>> 8) & 0xff
  out[10] = (ms >>> 16) & 0xff
  out[11] = (ms >>> 24) & 0xff
  for (let i = 0; i < bins; i++) {
    const v = peaks[i]!
    out[12 + i] = Math.round((Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0) * 255)
  }
  return out
}

/** A stored body back as levels, or null for anything this version can't read (versions 1 and 2 are read). */
export function decodePeaks(bytes: Uint8Array): { peaks: number[]; durationMs: number | null } | null {
  if (bytes.byteLength < 8) return null
  for (let i = 0; i < MAGIC.length; i++) if (bytes[i] !== MAGIC[i]) return null
  const version = bytes[4]
  if (version !== 1 && version !== 2) return null
  const header = version === 2 ? 12 : 8
  const bins = bytes[6]! | (bytes[7]! << 8)
  if (bins <= 0 || bins > MAX_BINS || bytes.byteLength < header + bins) return null
  const ms = version === 2 ? (bytes[8]! | (bytes[9]! << 8) | (bytes[10]! << 16) | (bytes[11]! << 24)) >>> 0 : 0
  const peaks = new Array<number>(bins)
  for (let i = 0; i < bins; i++) peaks[i] = bytes[header + i]! / 255
  return { peaks, durationMs: ms > 0 ? ms : null }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
export function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0
    s += B64[a >> 2]! + B64[((a & 3) << 4) | (b >> 4)]! + (i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >> 6)]! : '=') + (i + 2 < bytes.length ? B64[c & 63]! : '=')
  }
  return s
}
export function fromBase64(s: string): Uint8Array {
  const clean = s.replace(/=+$/, '')
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let o = 0
  for (let i = 0; i < clean.length; i += 4) {
    const n = [0, 1, 2, 3].map((k) => (i + k < clean.length ? B64.indexOf(clean[i + k]!) : 0))
    const v = (n[0]! << 18) | (n[1]! << 12) | (n[2]! << 6) | n[3]!
    if (o < out.length) out[o++] = (v >> 16) & 0xff
    if (o < out.length) out[o++] = (v >> 8) & 0xff
    if (o < out.length) out[o++] = v & 0xff
  }
  return out
}

/** One recording, as the cache needs to know it. */
export type PeaksClip = {
  /** The file on this phone, when there is one. */
  file?: string
  /** `frontier-audio://<object>` once the server has it. */
  url?: string
  durationSec: number
}

/** The names a recording's waveform is kept under: its server object (shared by every take made from it) and its file. */
export function peaksKeys(clip: PeaksClip): string[] {
  const keys: string[] = []
  if (clip.url?.startsWith('frontier-audio://')) keys.push(`o:${clip.url.slice('frontier-audio://'.length)}`)
  if (clip.file) keys.push(`f:${clip.file.slice(clip.file.lastIndexOf('/') + 1)}`)
  return keys
}

/** Where levels can come from besides this phone's cache; each is optional, and each failure is just "not here". */
export type PeaksSources = {
  /** Decode a file on the phone (or a stream URL) into `bins` levels (native, a few kilobytes at a time). */
  decode?(source: string, bins: number): Promise<number[] | undefined>
  /** The server's stored copy beside the recording. */
  fetchStored?(clip: PeaksClip): Promise<Uint8Array | null>
  /** Store a copy beside the recording for everyone else ('refused' for a viewer; never retried). */
  putStored?(clip: PeaksClip, body: Uint8Array): Promise<'stored' | 'refused' | 'skipped'>
  /** A URL the player could stream the recording from (has a token); undefined when there is none. */
  streamUrl?(clip: PeaksClip): string | undefined
  /** False while Data saver holds downloads back (metered network) or offline: the recording itself is never fetched only to draw it. */
  mayDownload?(): boolean
  /** Whether the server can be asked at all (offline: no). */
  online?(): boolean
}

type Entry = { peaks: number[]; /** 'file' = decoded from the whole recording at full detail; 'stored' = the server's 320. */ from: 'file' | 'stored' }

// v2 (Dec 14): shapes scaled against PEAK_FLOOR; the older ones blew a silent take up to a solid block
const KEY_PREFIX = 'aquilla.peaks.v2.'

/**
 * Waveforms by recording, in memory and on the phone. `get` is synchronous (what a screen draws now); `load` fills
 * in what is missing, once per recording however many screens ask, and calls the listeners when a waveform lands.
 */
export class PeaksCache {
  private memory = new Map<string, Entry>()
  private inFlight = new Map<string, Promise<number[] | undefined>>()
  /** Recordings already tried this session that had nothing to give (no stored copy, can't decode): not asked again until `retry`. */
  private missing = new Set<string>()
  private published = new Set<string>()
  private listeners = new Set<() => void>()
  private revision = 0
  /** How many times a recording was decoded or fetched (tests: worked out once, then read from the cache). */
  readonly counts = { decoded: 0, fetched: 0, published: 0 }

  constructor(
    private storage: KeyValueStorage,
    public sources: PeaksSources = {},
  ) {}

  subscribe = (f: () => void) => {
    this.listeners.add(f)
    return () => {
      this.listeners.delete(f)
    }
  }
  getRevision = () => this.revision

  private emit() {
    this.revision++
    for (const f of this.listeners) f()
  }

  private read(key: string): Entry | undefined {
    const m = this.memory.get(key)
    if (m) return m
    const raw = this.storage.get(KEY_PREFIX + key)
    if (!raw) return undefined
    const from = raw[0] === 'F' ? 'file' : 'stored'
    const decoded = decodePeaks(fromBase64(raw.slice(1)))
    if (!decoded) return undefined
    const e: Entry = { peaks: decoded.peaks, from }
    this.memory.set(key, e)
    return e
  }

  private write(keys: string[], e: Entry) {
    const raw = (e.from === 'file' ? 'F' : 'S') + toBase64(encodePeaks(e.peaks))
    for (const k of keys) {
      this.memory.set(k, e)
      try {
        this.storage.set(KEY_PREFIX + k, raw)
      } catch {
        // a full phone still draws from memory
      }
    }
  }

  /** The best waveform this phone has for the recording right now, or undefined. Never does any work. */
  get(clip: PeaksClip): number[] | undefined {
    for (const k of peaksKeys(clip)) {
      const e = this.read(k)
      if (e) return e.peaks
    }
    return undefined
  }

  /** Keep levels worked out elsewhere (the recorder reads a new take's file as soon as it stops). */
  put(clip: PeaksClip, peaks: number[]) {
    // only a full-detail shape counts as the file's (a handful of live meter levels would stop the real read)
    if (peaks.length === 0 || peaks.length < binsFor(clip.durationSec) * 0.9) return
    const keys = peaksKeys(clip)
    if (keys.length === 0) return
    this.write(keys, { peaks, from: 'file' })
    this.emit()
  }

  /** Forget that a recording had nothing to give (the phone is back online, or Data saver let go). */
  retry() {
    this.missing.clear()
    // the screens ask again for what they show
    this.emit()
  }

  /**
   * The waveform, worked out at most once: this phone's copy; the file on the phone; the server's stored copy; the
   * recording itself (streamed), unless that is not allowed now. A server copy is replaced by the file's sharper
   * one only when the file is already on this phone (that costs no data).
   */
  load(clip: PeaksClip, sources?: PeaksSources): Promise<number[] | undefined> {
    const keys = peaksKeys(clip)
    if (keys.length === 0) return Promise.resolve(undefined)
    const have = keys.map((k) => this.read(k)).find(Boolean)
    if (have && (have.from === 'file' || !clip.file)) return Promise.resolve(have.peaks)
    const key = keys[0]!
    if (this.missing.has(key)) return Promise.resolve(have?.peaks)
    const pending = this.inFlight.get(key)
    if (pending) return pending
    const run = this.work(clip, keys, have, { ...this.sources, ...sources }).finally(() => {
      this.inFlight.delete(key)
    })
    this.inFlight.set(key, run)
    return run
  }

  private async work(clip: PeaksClip, keys: string[], have: Entry | undefined, s: PeaksSources): Promise<number[] | undefined> {
    const bins = binsFor(clip.durationSec)
    // 1. the file on this phone: costs no data
    if (clip.file && s.decode) {
      const raw = await s.decode(clip.file, bins).catch(() => undefined)
      const pk = raw ? normalizePeaks(raw) : undefined
      if (pk && pk.length > 0 && pk.some((v) => v > 0)) {
        this.counts.decoded++
        this.write(keys, { peaks: pk, from: 'file' })
        this.publish(clip, pk, s)
        this.emit()
        return pk
      }
    }
    if (have) {
      // the file couldn't be read: keep the server's copy and don't try again this session
      this.missing.add(keys[0]!)
      return have.peaks
    }
    const online = s.online?.() ?? true
    // 2. the server's stored copy: a few hundred bytes
    if (online && clip.url && s.fetchStored) {
      const body = await s.fetchStored(clip).catch(() => null)
      const got = body ? decodePeaks(body) : null
      if (got) {
        this.counts.fetched++
        this.write(keys, { peaks: got.peaks, from: 'stored' })
        this.emit()
        return got.peaks
      }
    }
    // 3. the recording itself, streamed and decoded, then stored beside it for everyone else
    const url = online && (s.mayDownload?.() ?? true) ? s.streamUrl?.(clip) : undefined
    if (url && s.decode) {
      // at most two recordings download at once, so a screen full of takes never floods a weak connection or the
      // phone's one decoding thread
      await this.slot()
      const raw = await s.decode(url, bins).catch(() => undefined).finally(() => this.release())
      const pk = raw ? normalizePeaks(raw) : undefined
      if (pk && pk.length > 0 && pk.some((v) => v > 0)) {
        this.counts.decoded++
        this.write(keys, { peaks: pk, from: 'file' })
        this.publish(clip, pk, s)
        this.emit()
        return pk
      }
    }
    this.missing.add(keys[0]!)
    return undefined
  }

  private running = 0
  private waiting: (() => void)[] = []
  private slot(): Promise<void> {
    if (this.running < 2) {
      this.running++
      return Promise.resolve()
    }
    return new Promise((go) => this.waiting.push(go))
  }
  private release() {
    const next = this.waiting.shift()
    if (next) next()
    else this.running--
  }

  /** Stores the shape beside the recording at the shared count, once per recording per session; best effort. */
  private publish(clip: PeaksClip, peaks: number[], s: PeaksSources) {
    if (!clip.url?.startsWith('frontier-audio://') || !s.putStored || !(s.online?.() ?? true)) return
    if (this.published.has(clip.url)) return
    const shared = peaksAtBins(peaks, SIDECAR_BINS)
    if (!shared) return
    this.published.add(clip.url)
    void s
      .putStored(clip, encodePeaks(shared, clip.durationSec * 1000))
      .then((r) => {
        if (r === 'stored') this.counts.published++
        // a write never made may be tried again later; a refusal stands for the session
        if (r === 'skipped') this.published.delete(clip.url!)
      })
      .catch(() => this.published.delete(clip.url!))
  }
}

/** The app's one cache (state.tsx gives it the phone's storage and sources); tests make their own. */
let shared: PeaksCache | undefined
export function peaksCache(): PeaksCache {
  if (!shared) {
    const map = new Map<string, string>()
    shared = new PeaksCache({ get: (k) => map.get(k), set: (k, v) => void map.set(k, v), remove: (k) => void map.delete(k) })
  }
  return shared
}
export function setPeaksCache(c: PeaksCache) {
  shared = c
}
