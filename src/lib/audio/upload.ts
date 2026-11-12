// Per-cell audio storage backed by sync-worker's R2 bucket.
//
// Audio rides on the same R2 lifecycle as snapshots/tails — admin DELETE
// of a file wipes its audio subdirectory automatically, and per-PR sandbox
// workers stay isolated via R2_KEY_PREFIX without any extra plumbing here.
//
// URL scheme stored on cell attachments stays `frontier-audio://<id>.<ext>`
// for backwards compatibility with existing recordings.

import { syncWorkerHttpOrigin } from "@/lib/sync/sync-worker-url"
// AQU-2086: the id convention lives in db/shared so the Agent API's LinkMedia
// compile step (sync-worker) mints the same cell-seeded ids the recorder does.
import { audioIdSeededWith, buildAudioId } from "../../../db/shared/audio-id"
// Type-only: the implementation is reached by dynamic import below, so
// there is no cycle between the two modules.
import type { MultipartUploadProgress } from "@/lib/audio/multipart-upload"

const AUDIO_URL_SCHEME = "frontier-audio"

/** Cap on a SINGLE-SHOT upload (one PUT body). Mirrors MAX_AUDIO_BYTES in
 *  sync-worker/src/audio.ts (the client can't import worker code) — keep the
 *  two in sync. Anything larger goes through the multipart path instead, so
 *  this is no longer the largest audio object the app accepts — see
 *  MAX_AUDIO_OBJECT_BYTES. It is still the budget `recording-limits.ts`
 *  derives the live-recorder hard stop from, which is a memory limit on
 *  capture rather than an upload one. */
export const MAX_AUDIO_UPLOAD_BYTES = 95 * 1024 * 1024

/** Cap on a complete audio/video object however it is uploaded (AQU-1853).
 *  Objects above MAX_AUDIO_UPLOAD_BYTES are sent as an R2 multipart upload, so
 *  the old 95 MB ceiling no longer applies to a file the user picks. Mirrors
 *  MAX_AUDIO_MULTIPART_BYTES in sync-worker/src/audio-multipart.ts — keep the
 *  two in sync. */
export const MAX_AUDIO_OBJECT_BYTES = 2 * 1024 * 1024 * 1024

export interface AudioUploadResult {
  audioId: string
  ext: string
  /** Logical URL stored on the cell attachment. The scheme prefix tells
   *  readers to resolve via the sync-worker rather than treating it as
   *  a path inside a repo working copy. */
  url: string
  sizeBytes: number
}

export type SyncTokenForFile = (
  projectId: string,
  fileId: string,
) => Promise<string | null>

/**
 * Build a stable audio id in the desktop format:
 *   audio-{cellId}-{timestamp}-{random}
 * Characters in cellId that R2 object names dislike (":" etc.) are normalised.
 * Defined in db/shared/audio-id.ts (see the import above); re-exported here so
 * the SPA's many call sites keep their import path.
 */
export { buildAudioId }

/** Prefix that marks a take produced by on-device noise removal (RNNoise). */
const DENOISED_AUDIO_PREFIX = "dn-"

/**
 * Build the id for a denoised (noise-removed) take: the normal id with a `dn-`
 * marker prefix. Self-describing so a cleaned take is recognisable anywhere it
 * surfaces (no projection/schema change needed). The source take it was derived
 * from is recorded separately via the attachment's `referenceAudioId`.
 */
export function buildDenoisedAudioId(cellId: string): string {
  return `${DENOISED_AUDIO_PREFIX}${buildAudioId(cellId)}`
}

/**
 * SUB-29 (AQU-646): was this audioId seeded with `id` when built? buildAudioId
 * embeds its seed verbatim for uuid ids (the normaliser only touches chars R2
 * dislikes), so provenance is readable back out: the IMPORTED SOURCE CLIP is
 * seeded with the FILE id (import + attach-media flows), while every mic/upload
 * take is seeded with the CELL id. This is the only per-cell O(1) signal that
 * distinguishes them — attachment trims fail in both directions (single-segment
 * imports carry none; cropped takes gain some). Relies on the seed convention
 * above staying stable — change buildAudioId's seeding and this breaks.
 * Defined in db/shared/audio-id.ts; re-exported here.
 */
export { audioIdSeededWith }

/**
 * True when an audioId names a denoised take. Tolerates the stored
 * `<id>.<ext>` form since the marker is on the leading segment.
 */
export function isDenoisedAudioId(audioId: string): boolean {
  return audioId.startsWith(DENOISED_AUDIO_PREFIX)
}

/** Extract the (audioId, ext) marker. Returns null for legacy LFS-pointer paths. */
export function parseFrontierAudioUrl(url: string): { audioId: string; ext: string } | null {
  const prefix = `${AUDIO_URL_SCHEME}://`
  if (!url.startsWith(prefix)) return null
  const raw = url.slice(prefix.length)
  const dot = raw.lastIndexOf(".")
  if (dot <= 0 || dot === raw.length - 1) return null
  return { audioId: raw.slice(0, dot), ext: raw.slice(dot + 1) }
}

export function buildFrontierAudioUrl(audioId: string, ext: string): string {
  return `${AUDIO_URL_SCHEME}://${audioId}.${ext}`
}

/**
 * The HTTP endpoint of ONE object under a file's audio prefix.
 *
 * `objectName` is the R2 object's own filename: `<audioId>.<ext>` for a clip,
 * and that plus a suffix for a sidecar that rides alongside it (AQU-2095's
 * peaks sidecar — see peaks-sidecar.ts). The worker route accepts any
 * `[A-Za-z0-9._-]+` name, so a sidecar needs no endpoint of its own.
 */
export function audioObjectEndpoint(projectId: string, fileId: string, objectName: string): string {
  return (
    `${syncWorkerHttpOrigin()}/audio/` +
    `${encodeURIComponent(projectId)}/` +
    `${encodeURIComponent(fileId)}/` +
    `${encodeURIComponent(objectName)}`
  )
}

function audioEndpoint(projectId: string, fileId: string, audioId: string, ext: string): string {
  return audioObjectEndpoint(projectId, fileId, `${audioId}.${ext}`)
}

export interface UploadCellAudioArgs {
  projectId: string
  fileId: string
  audioId: string
  ext: string
  blob: Blob
  /** Optional immutable provenance record for imported media. Ordinary editor
   * recordings omit this and keep the existing lightweight R2-only path. */
  artifactId?: string
  artifactName?: string
  getSyncToken: SyncTokenForFile
  signal?: AbortSignal
  fetchFn?: typeof fetch
  retryDelaysMs?: readonly number[]
  /** Multipart path only (blobs over MAX_AUDIO_UPLOAD_BYTES): override the
   *  part size the server advertises. Ignored by the single-PUT path. */
  partSizeBytes?: number
  /** Multipart path only: per-part progress, for the upload UI on a large
   *  file. The single-PUT path reports nothing (it is one request). */
  onProgress?: (progress: MultipartUploadProgress) => void
}

const AUDIO_UPLOAD_ATTEMPTS = 3
const AUDIO_UPLOAD_RETRY_DELAYS_MS = [200, 800] as const

function isRetryableAudioUploadStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500
}

export async function uploadCellAudio(args: UploadCellAudioArgs): Promise<AudioUploadResult> {
  const { projectId, fileId, audioId, ext, blob, artifactId, artifactName, getSyncToken } = args
  // AQU-1853: anything that won't fit in one request body goes to R2 as a
  // multipart upload instead of being rejected. Imported dynamically so the
  // common small-clip path doesn't pull the parting/hashing code into its
  // chunk — and so there is no import cycle between the two modules.
  if (blob.size > MAX_AUDIO_UPLOAD_BYTES) {
    const { uploadCellAudioMultipart } = await import("@/lib/audio/multipart-upload")
    return uploadCellAudioMultipart(args)
  }
  let token = await getSyncToken(projectId, fileId)
  if (!token) throw new Error("audio upload: no sync token (not signed in or no project access)")

  const fetchFn = args.fetchFn ?? fetch
  const delays = args.retryDelaysMs ?? AUDIO_UPLOAD_RETRY_DELAYS_MS
  let lastError: Error | null = null
  for (let attempt = 0; attempt < AUDIO_UPLOAD_ATTEMPTS; attempt++) {
    if (args.signal?.aborted) throw new Error("audio upload cancelled")
    let res: Response | null = null
    try {
      res = await fetchFn(audioEndpoint(projectId, fileId, audioId, ext), {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": blob.type || "application/octet-stream",
          ...(artifactId ? { "X-Artifact-Id": artifactId } : {}),
          ...(artifactName ? { "X-Artifact-Name": encodeURIComponent(artifactName) } : {}),
        },
        body: blob,
        signal: args.signal,
      })
    } catch (error) {
      if (args.signal?.aborted) throw new Error("audio upload cancelled")
      lastError = error instanceof Error ? error : new Error(String(error))
    }
    if (res) {
      if (res.ok) {
        return {
          audioId,
          ext,
          url: buildFrontierAudioUrl(audioId, ext),
          sizeBytes: blob.size,
        }
      }
      const text = await res.text().catch(() => "")
      lastError = new Error(`audio upload failed (${res.status}): ${text || res.statusText}`)
      if (res.status === 401 && attempt < AUDIO_UPLOAD_ATTEMPTS - 1) {
        const refreshed = await getSyncToken(projectId, fileId)
        if (refreshed) {
          token = refreshed
          continue
        }
      }
      if (!isRetryableAudioUploadStatus(res.status)) throw lastError
    }
    if (attempt < AUDIO_UPLOAD_ATTEMPTS - 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, delays[attempt] ?? 0))
    }
  }
  throw lastError ?? new Error("audio upload failed")
}

export interface FetchCellAudioArgs {
  projectId: string
  fileId: string
  audioId: string
  ext: string
  getSyncToken: SyncTokenForFile
  /** AQU-2501 (review 2, Nov 9): lets the caller drop a download it no longer needs. */
  signal?: AbortSignal
  /** AQU-2501 (stage 2): told as the bytes arrive — a download still arriving
   *  is not one that has stalled (the hold's patience counts the silence). */
  onBytes?: () => void
}

export interface DeleteCellAudioArgs {
  projectId: string
  fileId: string
  audioId: string
  ext: string
  getSyncToken: SyncTokenForFile
}

/**
 * F8: Delete an uploaded audio blob from sync-worker R2. Used to clean up an
 * orphaned object when the R2 PUT succeeded but the subsequent
 * `emitCellAudioAttach` failed. Non-fatal — a failure here is logged but
 * doesn't re-throw (the user already got the primary error).
 */
export async function deleteCellAudio(args: DeleteCellAudioArgs): Promise<void> {
  const { projectId, fileId, audioId, ext, getSyncToken } = args
  const token = await getSyncToken(projectId, fileId)
  if (!token) return // not signed in — orphan will be cleaned up by a future admin sweep

  await fetch(audioEndpoint(projectId, fileId, audioId, ext), {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  }).catch((e) => {
    console.warn("[audio/delete] orphan cleanup failed:", e)
  })
}

/**
 * Build an authenticated URL an `<audio src>` can stream directly. Media
 * elements can't send Authorization headers, so the sync-token rides in a
 * `?t=` query param (GET-only on the worker side). The endpoint supports
 * Range/206, so playback starts as soon as the browser has buffered enough —
 * no full-download-into-memory wait. Returns null when no sync token is
 * available (anonymous session / no project access).
 */
export async function getCellAudioStreamUrl(args: FetchCellAudioArgs): Promise<string | null> {
  const { projectId, fileId, audioId, ext, getSyncToken } = args
  const token = await getSyncToken(projectId, fileId)
  if (!token) return null
  return `${audioEndpoint(projectId, fileId, audioId, ext)}?t=${encodeURIComponent(token)}`
}

/**
 * AQU-2501 (browser pass, Nov 12): the whole downloads of each take now on
 * their way. One take is downloaded once at a time, whoever asks — playback,
 * the file's warmer, the waveform: on a slow link the same take was asked for
 * three times at once, and arrived three times later than one download would.
 * Each asker hears the bytes arriving, and can drop its own wait; the download
 * itself is dropped only when everyone waiting for it has. (Browser-fix
 * review, finding 2): the bytes are held once — one asker gets them, and only
 * each other asker a copy (a decode may take its buffer).
 */
interface WholeDownload {
  waiters: Set<{ resolve: (bytes: Uint8Array) => void; reject: (e: unknown) => void; onBytes?: () => void }>
  drop: AbortController
}
const wholeOnTheWay = new Map<string, WholeDownload>()

/** Fetch an uploaded audio blob back from sync-worker. Returns the raw
 *  bytes; the caller wraps them in a Blob for the <audio> element. */
export function fetchCellAudio(args: FetchCellAudioArgs): Promise<Uint8Array> {
  const signal = args.signal
  if (signal?.aborted) return Promise.reject(new DOMException("dropped", "AbortError"))
  const key = `${args.projectId}/${args.fileId}/${args.audioId}.${args.ext}`
  let download = wholeOnTheWay.get(key)
  if (!download) {
    const made: WholeDownload = { waiters: new Set(), drop: new AbortController() }
    wholeOnTheWay.set(key, made)
    const done = () => {
      if (wholeOnTheWay.get(key) === made) wholeOnTheWay.delete(key)
      const waiters = [...made.waiters]
      made.waiters.clear()
      return waiters
    }
    fetchCellAudioOnce({ ...args, signal: made.drop.signal, onBytes: () => { for (const w of made.waiters) w.onBytes?.() } }).then(
      (bytes) => {
        const waiters = done()
        // Every copy is made now, before any asker can hand its buffer to a decode.
        const each = waiters.map((_, i) => (i === 0 ? bytes : bytes.slice()))
        waiters.forEach((w, i) => w.resolve(each[i]))
      },
      (e) => { for (const w of done()) w.reject(e) },
    )
    download = made
  }
  const d = download
  return new Promise<Uint8Array>((resolve, reject) => {
    const onAbort = () => {
      if (!d.waiters.delete(waiter)) return
      reject(new DOMException("dropped", "AbortError"))
      if (d.waiters.size > 0) return
      if (wholeOnTheWay.get(key) === d) wholeOnTheWay.delete(key)
      d.drop.abort()
    }
    const waiter = {
      resolve: (bytes: Uint8Array) => { signal?.removeEventListener("abort", onAbort); resolve(bytes) },
      reject: (e: unknown) => { signal?.removeEventListener("abort", onAbort); reject(e) },
      onBytes: args.onBytes,
    }
    d.waiters.add(waiter)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

async function fetchCellAudioOnce(args: FetchCellAudioArgs): Promise<Uint8Array> {
  const { projectId, fileId, audioId, ext, getSyncToken, signal } = args
  const token = await getSyncToken(projectId, fileId)
  if (!token) throw new Error("audio fetch: no sync token (not signed in or no project access)")

  const res = await fetch(audioEndpoint(projectId, fileId, audioId, ext), {
    headers: { Authorization: `Bearer ${token}` },
    ...(signal ? { signal } : {}),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => "")
    // F10: surface 404 as a distinct sentinel so callers can render a
    // "deleted" state instead of a generic error / retry affordance.
    if (res.status === 404) {
      const err = new Error(`audio not found (404): ${text || res.statusText}`) as Error & { status: 404 }
      err.status = 404
      throw err
    }
    throw new Error(`audio fetch failed (${res.status}): ${text || res.statusText}`)
  }
  return readBody(res, args.onBytes)
}

/**
 * A response's bytes. AQU-2501 (stage 2): with `onBytes`, read as they arrive
 * and told each time — a download (or a range read, review finding 2) still
 * arriving is not one that has stalled, and the hold's patience counts only
 * the silence. (Browser-fix review, finding 2): read into one buffer the
 * length the server gives, so a long file is held once — not its chunks and
 * then all of them joined as well. Without a length, or past it, the chunks
 * are kept and joined.
 */
async function readBody(res: Response, onBytes?: () => void): Promise<Uint8Array> {
  const reader = onBytes ? res.body?.getReader() : undefined
  if (!reader) return new Uint8Array(await res.arrayBuffer())
  const told = Number(res.headers.get("Content-Length"))
  let whole: Uint8Array | null = null
  if (Number.isSafeInteger(told) && told > 0) {
    try { whole = new Uint8Array(told) } catch { whole = null }
  }
  let parts: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (whole && total + value.byteLength > whole.byteLength) {
      parts = [whole.subarray(0, total)]
      whole = null
    }
    if (whole) whole.set(value, total)
    else parts.push(value)
    total += value.byteLength
    onBytes!()
  }
  if (whole) return total === whole.byteLength ? whole : whole.slice(0, total)
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.byteLength
  }
  return out
}

/**
 * AQU-2501 (stage 1): bytes [start, end) of an uploaded clip — one window of a
 * long WAV played from memory (memory-windows.ts), so nothing else of it moves.
 * The endpoint serves ranges (206, as `probeCellAudioPresent` uses); one that
 * answers with the whole file (200) is cut here. A range past the end is empty.
 */
export async function fetchCellAudioRange(args: FetchCellAudioArgs & { start: number; end: number }): Promise<Uint8Array> {
  const { projectId, fileId, audioId, ext, getSyncToken, signal, start, end } = args
  if (end <= start) return new Uint8Array(0)
  const token = await getSyncToken(projectId, fileId)
  if (!token) throw new Error("audio fetch: no sync token (not signed in or no project access)")
  const res = await fetch(audioEndpoint(projectId, fileId, audioId, ext), {
    headers: { Authorization: `Bearer ${token}`, Range: `bytes=${start}-${end - 1}` },
    ...(signal ? { signal } : {}),
  })
  if (res.status === 416) return new Uint8Array(0)
  if (!res.ok) {
    const text = await res.text().catch(() => "")
    if (res.status === 404) {
      const err = new Error(`audio not found (404): ${text || res.statusText}`) as Error & { status: 404 }
      err.status = 404
      throw err
    }
    throw new Error(`audio fetch failed (${res.status}): ${text || res.statusText}`)
  }
  const bytes = await readBody(res, args.onBytes)
  if (res.status === 206) return bytes
  // AQU-2501 (stage 1 review, finding 13): the whole file came back (a 200).
  // Cutting it down and asking again for the next window would download the
  // whole file for every window — 690 MB every 8 s for a two-hour WAV — so it
  // is handed back whole, for the caller to keep.
  throw new WholeFileAnswer(bytes)
}

/** A range was asked for and the whole file came back; `bytes` is that file. */
export class WholeFileAnswer extends Error {
  readonly bytes: Uint8Array
  constructor(bytes: Uint8Array) {
    super("audio fetch: a range was answered with the whole file")
    this.name = "WholeFileAnswer"
    this.bytes = bytes
  }
}

export type CellAudioPresence = "present" | "missing" | "unknown"

/**
 * Lightweight existence check for an uploaded clip. Issues a single-byte ranged
 * GET (the endpoint supports Range/206) so it can run on clip selection without
 * pulling the whole object like fetchCellAudio does. Returns:
 *   "missing" — the R2 object is gone (404); retrying can never succeed.
 *   "present" — the object exists (2xx/206).
 *   "unknown" — no token, network error, or any other status; caller should
 *               not draw a conclusion (don't flash a missing badge on a blip).
 */
export async function probeCellAudioPresent(args: FetchCellAudioArgs): Promise<CellAudioPresence> {
  const { projectId, fileId, audioId, ext, getSyncToken } = args
  const token = await getSyncToken(projectId, fileId)
  if (!token) return "unknown"
  try {
    const res = await fetch(audioEndpoint(projectId, fileId, audioId, ext), {
      headers: { Authorization: `Bearer ${token}`, Range: "bytes=0-0" },
    })
    if (res.status === 404) return "missing"
    if (res.ok) return "present" // 200 (Range ignored) or 206 (partial)
    return "unknown"
  } catch {
    return "unknown"
  }
}
