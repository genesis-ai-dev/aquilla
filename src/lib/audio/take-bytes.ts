// AQU-2835: a take's stored bytes, the one way — this device's cache first,
// then the network, then into the cache for next time. Even out, transcription,
// Join and the Station all read a take through here, so a take recorded or
// heard a moment ago is never downloaded again, and a slow hotspot gets the
// same limits everywhere:
//   - the download gives up only when NOTHING arrives for `stallMs` (20 s), so
//     a 17 MB WAV at 1 Mbit/s is not cut off while it is still coming;
//   - a dropped connection is tried again after it comes back;
//   - an optional byte range (the server honours Range): just a section of a
//     long recording, without downloading the rest.
// The fallback, when the server ignores the range (a 200): the whole recording,
// refused past `maxBytes` so a phone never pulls an hour of audio for a line.

import { audioCacheGet, audioCachePut } from "./bytes-cache"
import { WHOLE_TAKE_LIMITS, audioEndpoint, fetchCellAudio, type SyncTokenForFile } from "./upload"
import { readCapped } from "./read-capped"
import { fetchWithTimeout, type FetchTimeoutOptions } from "@/lib/sync/fetch-timeout"

/** Give up when no bytes arrive for this long. */
export const TAKE_STALL_MS = WHOLE_TAKE_LIMITS.stallMs
/** A backstop on one download, answer included. */
export const TAKE_TOTAL_MS = WHOLE_TAKE_LIMITS.totalMs
/** Waits before trying a dropped download again. */
const RETRY_DELAYS_MS = WHOLE_TAKE_LIMITS.retryDelaysMs
/** The most a range read may pull when the server sends everything instead. */
export const RANGE_FALLBACK_MAX_BYTES = 150 * 1024 * 1024

export interface TakeBytesArgs {
  projectId: string
  /** The file that owns the clip. */
  fileId: string
  audioId: string
  ext: string
  getSyncToken: SyncTokenForFile
  /** Cancel. */
  signal?: AbortSignal
  /** Keep what was downloaded in the device cache. Default true. */
  store?: boolean
  /** Refuse a download bigger than this. */
  maxBytes?: number
  stallMs?: number
  /** Tests: the network. */
  fetchFn?: typeof fetch
  /** AQU-2837: a whole download's bytes so far, of its size when known. */
  onProgress?: (received: number, total: number | null) => void
}

export { TakeTooLargeError } from "./read-capped"

/** A stall limit, a backstop, and a retry once a dropped link is back. */
function limits(args: TakeBytesArgs): FetchTimeoutOptions {
  return {
    stallMs: args.stallMs ?? TAKE_STALL_MS,
    totalMs: TAKE_TOTAL_MS,
    retryDelaysMs: RETRY_DELAYS_MS,
    ...(args.fetchFn ? { fetchFn: args.fetchFn } : {}),
  }
}

/** A range request (whole reads go through fetchCellAudio). */
async function request(args: TakeBytesArgs, range: { start: number; end: number }): Promise<Response> {
  const token = await args.getSyncToken(args.projectId, args.fileId)
  if (!token) throw new Error("audio fetch: no sync token (not signed in or no project access)")
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
  headers.Range = `bytes=${range.start}-${Math.max(range.start, range.end - 1)}`
  const res = await fetchWithTimeout(
    audioEndpoint(args.projectId, args.fileId, args.audioId, args.ext),
    { headers, ...(args.signal ? { signal: args.signal } : {}) },
    limits(args),
  )
  if (!res.ok) {
    const text = await res.text().catch(() => "")
    // As fetchCellAudio: a 404 is its own state ("deleted"), never retried.
    if (res.status === 404) {
      const err = new Error(`audio not found (404): ${text || res.statusText}`) as Error & { status: 404 }
      err.status = 404
      throw err
    }
    throw new Error(`audio fetch failed (${res.status}): ${text || res.statusText}`)
  }
  return res
}

/** The whole recording: the cache, else the network (stored for next time). */
export async function getTakeBytes(args: TakeBytesArgs): Promise<Uint8Array> {
  const local = await audioCacheGet(args.audioId, args.ext)
  if (local) return local
  const bytes = await fetchCellAudio({
    projectId: args.projectId,
    fileId: args.fileId,
    audioId: args.audioId,
    ext: args.ext,
    getSyncToken: args.getSyncToken,
    // The download's own limits are WHOLE_TAKE_LIMITS; only a caller's own
    // stall limit or network (tests) needs a request of its own.
    ...(args.fetchFn || args.stallMs != null ? { fetchFn: (url: string, init: RequestInit) => fetchWithTimeout(url, init, limits(args)) } : {}),
    ...(args.signal ? { signal: args.signal } : {}),
    ...(args.maxBytes != null ? { maxBytes: args.maxBytes } : {}),
    ...(args.onProgress ? { onProgress: args.onProgress } : {}),
  })
  if (args.store !== false) void audioCachePut(args.audioId, args.ext, bytes)
  return bytes
}

export interface TakeRange {
  bytes: Uint8Array
  /** Where `bytes` starts in the recording. */
  start: number
  /** The recording's size, when known. */
  total: number | null
  /** `bytes` is the whole recording (it was on this device, or the server
   *  sent all of it). */
  whole: boolean
}

/** "bytes 0-65535/57000000" → its start and the total (null = "*"). */
export function parseContentRange(header: string | null): { start: number; total: number | null } | null {
  const m = header?.match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i)
  if (!m) return null
  return { start: Number(m[1]), total: m[3] === "*" ? null : Number(m[3]) }
}

/**
 * Bytes [start, end) of a recording. On this device: the whole recording
 * (`whole`), already in memory. Over the network: just that range. The
 * fallback, when the server sends everything (200): the whole recording,
 * up to `maxBytes` (default 150 MB), stored for next time.
 */
export async function getTakeRange(args: TakeBytesArgs & { start: number; end: number }): Promise<TakeRange> {
  const local = await audioCacheGet(args.audioId, args.ext)
  if (local) return { bytes: local, start: 0, total: local.byteLength, whole: true }
  const res = await request(args, { start: args.start, end: args.end })
  if (res.status === 206) {
    const bytes = await readCapped(res, Math.max(0, args.end - args.start) + 1024)
    const cr = parseContentRange(res.headers.get("Content-Range"))
    return { bytes, start: cr?.start ?? args.start, total: cr?.total ?? null, whole: false }
  }
  // The server ignored the range: this is the whole recording.
  const bytes = await readCapped(res, args.maxBytes ?? RANGE_FALLBACK_MAX_BYTES)
  if (args.store !== false) void audioCachePut(args.audioId, args.ext, bytes)
  return { bytes, start: 0, total: bytes.byteLength, whole: true }
}
