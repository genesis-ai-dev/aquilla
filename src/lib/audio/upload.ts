// Per-cell audio storage backed by sync-worker's R2 bucket.
//
// Audio rides on the same R2 lifecycle as snapshots/tails — admin DELETE
// of a file wipes its audio subdirectory automatically, and per-PR sandbox
// workers stay isolated via R2_KEY_PREFIX without any extra plumbing here.
//
// URL scheme stored on cell attachments stays `frontier-audio://<id>.<ext>`
// for backwards compatibility with existing recordings.

import { protectDesktopWork } from "@/lib/offline/update-work"
import { HOLD_PATIENCE_MS } from "./hold-rules"
import { syncWorkerHttpOrigin } from "@/lib/sync/sync-worker-url"
import { TakeTooLargeError } from "./read-capped"
import { fetchWithTimeout, isNetworkFailure, waitForOnline, type FetchTimeoutOptions } from "@/lib/sync/fetch-timeout"
// AQU-2086: the id convention lives in db/shared so the Agent API's LinkMedia
// compile step (sync-worker) mints the same cell-seeded ids the recorder does.
import { audioIdSeededWith, buildAudioId } from "../../../db/shared/audio-id"
// Type-only: the implementation is reached by dynamic import below, so
// there is no cycle between the two modules.
import type { MultipartRequest, MultipartUploadProgress } from "@/lib/audio/multipart-upload"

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

export function audioEndpoint(projectId: string, fileId: string, audioId: string, ext: string): string {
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
  /** Multipart path only (AQU-2837): the request with a stall limit and
   *  byte progress (part-request.ts). */
  request?: MultipartRequest
  /** Multipart path only (AQU-2837): see `UploadCellAudioMultipartArgs.resumeTag`. */
  resumeTag?: string
}

const AUDIO_UPLOAD_ATTEMPTS = 3
const AUDIO_UPLOAD_RETRY_DELAYS_MS = [200, 800] as const

function isRetryableAudioUploadStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500
}

export const uploadCellAudio = protectDesktopWork(async function uploadCellAudio(args: UploadCellAudioArgs): Promise<AudioUploadResult> {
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
        // AQU-2836: no Save data measure here. A plain fetch has no upload
        // progress, so its time includes the server's work; a `fetchFn` that
        // goes through fetchWithTimeout (Station Save) is measured there.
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
})

export interface FetchCellAudioArgs {
  projectId: string
  fileId: string
  audioId: string
  ext: string
  getSyncToken: SyncTokenForFile
  /** AQU-2501 (review 2, Nov 9): lets the caller drop a download it no longer
   *  needs. AQU-2664: stops the download (Cancel, a timeout). */
  signal?: AbortSignal
  /** AQU-2501 (stage 2): told as the bytes arrive — a download still arriving
   *  is not one that has stalled (the hold's patience counts the silence). */
  onBytes?: () => void
  /** AQU-2501 (browser re-check, D): a failure of this take's last download
   *  is the answer, without asking again — for the warmer, the waveform and
   *  playback fetching ahead; a line opening, an export, a save ask afresh. */
  orLastFailure?: boolean
  /** AQU-2835: refuse a recording bigger than this. */
  maxBytes?: number
  /** The request. Default: `fetchWithTimeout` under WHOLE_TAKE_LIMITS. */
  fetchFn?: (url: string, init: RequestInit) => Promise<Response>
  /** AQU-2837: bytes received so far, of the declared size. */
  onProgress?: (received: number, total: number | null) => void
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
 *
 * (Browser re-check, Nov 12, C): ONE STREAM PER TAKE. A window read of a take
 * whose whole download is on its way reads from that download: what has come
 * is taken from it; for the rest the download stands aside (its request let
 * go, its bytes kept), the window is read on its own, its bytes join the
 * download where they follow on, and the download carries on from where its
 * bytes stop. So two reads of one take never share the link, and no byte is
 * read twice while the windows follow on (a window read ahead of it, after a
 * seek, is read on its own and read again by the download in its turn). That
 * holds because playback reads one window of a take at a time: a second
 * window read while one joins reads on its own, beside it.
 *
 * (D): a download that failed is the failure for those who ask after it in
 * the background (`orLastFailure`: the warmer, the waveform, playback fetching
 * ahead) — as a download that came is shared — until someone asks afresh (a
 * line opening, an export) and it comes. (Re-check review, finding 2): and
 * forgotten when playback forgets its own failed reads — at every Stop and
 * jump (`forgetTakeFailures`) — and when the browser is back online: one rule,
 * "a failed read is asked again when its line opens, or after a jump or
 * Stop". No access token is not a failed download: it is never remembered.
 */
interface WholeWaiter {
  resolve: (bytes: Uint8Array) => void
  reject: (e: unknown) => void
  onBytes?: () => void
  /** AQU-2835: this asker refuses a recording bigger than this. */
  maxBytes?: number
  /** AQU-2837: bytes received so far, of the declared size. */
  onProgress?: (received: number, total: number | null) => void
}
interface WholeDownload {
  waiters: Set<WholeWaiter>
  drop: AbortController
  /** The file's bytes so far, [0, got), in a buffer the length the server gave;
   *  null until it answers, or when it gives no length (then nothing joins it). */
  buf: Uint8Array | null
  got: number
  /** Window reads of this take on their way: while any is, it stands aside. */
  aside: number
  /** A window read whose bytes are joining it now (one at a time). */
  joining: boolean
  /** Its request now out, let go when it stands aside. */
  request: AbortController | null
  /** Wakes it when the last window read is done. */
  wake: (() => void) | null
}
const wholeOnTheWay = new Map<string, WholeDownload>()
const wholeFailed = new Map<string, unknown>()

/** Forget every remembered failed download: a Stop, a jump, or the network back. */
export function forgetTakeFailures(): void {
  wholeFailed.clear()
}
// (This module is also built where there is no window: the page's own global.
// One listener for the page's life — the one a hot reload made before is let go.)
{
  const page = globalThis as { addEventListener?: (type: string, fn: () => void) => void; removeEventListener?: (type: string, fn: () => void) => void; __aqTakesOnline?: () => void }
  if (page.__aqTakesOnline) page.removeEventListener?.("online", page.__aqTakesOnline)
  page.__aqTakesOnline = forgetTakeFailures
  page.addEventListener?.("online", forgetTakeFailures)
}

/** No access token for a take's file: nothing was asked of the store, so it is not remembered as its failure. */
class NoAudioToken extends Error {
  constructor() { super("audio fetch: no sync token (not signed in or no project access)") }
}

/** @internal — forget every download on its way and every failure (tests). */
export function __resetTakeDownloadsForTests(): void {
  for (const d of wholeOnTheWay.values()) d.drop.abort()
  wholeOnTheWay.clear()
  wholeFailed.clear()
}

const takeKey = (a: { projectId: string; fileId: string; audioId: string; ext: string }): string =>
  `${a.projectId}/${a.fileId}/${a.audioId}.${a.ext}`

/** AQU-2835: every whole-take download — whoever starts it, and so whoever
 *  joins it — gives up only when NOTHING arrives for 20 s (a 17 MB WAV at
 *  1 Mbit/s is not cut off while it is still coming), has a 15-minute
 *  backstop, and is tried again after a dropped connection comes back. */
export const WHOLE_TAKE_LIMITS = {
  stallMs: 20_000,
  totalMs: 15 * 60_000,
  retryDelaysMs: [1_000, 4_000],
} as const satisfies FetchTimeoutOptions

const wholeTakeFetch = (url: string, init: RequestInit): Promise<Response> => fetchWithTimeout(url, init, WHOLE_TAKE_LIMITS)

/** A whole-take download that drops or stalls part-way (or whose body ends
 *  short of its length) carries on from its last byte this many times in a
 *  row without a byte arriving, before it fails. */
const WHOLE_TAKE_RESUMES = 3

/** Fetch an uploaded audio blob back from sync-worker. Returns the raw
 *  bytes; the caller wraps them in a Blob for the <audio> element. */
export function fetchCellAudio(args: FetchCellAudioArgs): Promise<Uint8Array> {
  const signal = args.signal
  if (signal?.aborted) return Promise.reject(new DOMException("dropped", "AbortError"))
  const key = takeKey(args)
  let download = wholeOnTheWay.get(key)
  if (!download) {
    if (args.orLastFailure && wholeFailed.has(key)) return Promise.reject(wholeFailed.get(key))
    const made: WholeDownload = { waiters: new Set(), drop: new AbortController(), buf: null, got: 0, aside: 0, joining: false, request: null, wake: null }
    wholeOnTheWay.set(key, made)
    const done = () => {
      if (wholeOnTheWay.get(key) === made) wholeOnTheWay.delete(key)
      const waiters = [...made.waiters]
      made.waiters.clear()
      return waiters
    }
    runWhole(made, args).then(
      (bytes) => {
        wholeFailed.delete(key)
        const waiters = done()
        // Every copy is made now, before any asker can hand its buffer to a decode.
        const each = waiters.map((_, i) => (i === 0 ? bytes : bytes.slice()))
        waiters.forEach((w, i) => w.resolve(each[i]))
      },
      (e) => {
        if (!made.drop.signal.aborted && !(e instanceof NoAudioToken)) wholeFailed.set(key, e)
        for (const w of done()) w.reject(e)
      },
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
    const waiter: WholeWaiter = {
      resolve: (bytes) => { signal?.removeEventListener("abort", onAbort); resolve(bytes) },
      reject: (e) => { signal?.removeEventListener("abort", onAbort); reject(e) },
      onBytes: args.onBytes,
      ...(args.maxBytes != null ? { maxBytes: args.maxBytes } : {}),
      ...(args.onProgress ? { onProgress: args.onProgress } : {}),
    }
    d.waiters.add(waiter)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

/** A failed answer's error: a 404 is its own sentinel (F10: the "deleted" state). */
async function audioFetchError(res: Response): Promise<Error> {
  const text = await res.text().catch(() => "")
  if (res.status === 404) {
    const err = new Error(`audio not found (404): ${text || res.statusText}`) as Error & { status: 404 }
    err.status = 404
    return err
  }
  return new Error(`audio fetch failed (${res.status}): ${text || res.statusText}`)
}

/** Room in `d` for bytes up to `n`: a body that runs past the length it was
 *  told is kept, in a bigger buffer. */
function wholeRoom(d: WholeDownload, n: number): Uint8Array {
  const buf = d.buf!
  if (n <= buf.length) return buf
  const bigger = new Uint8Array(Math.max(n, buf.length * 2))
  bigger.set(buf.subarray(0, d.got))
  d.buf = bigger
  return bigger
}

/** Each chunk of a response as it comes. */
async function eachChunk(res: Response, take: (chunk: Uint8Array) => void): Promise<void> {
  const reader = res.body?.getReader()
  if (!reader) {
    take(new Uint8Array(await res.arrayBuffer()))
    return
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    take(value)
  }
}

/** The whole download: from the first byte, or (having stood aside) from
 *  where its bytes stop, until every byte has come. */
async function runWhole(d: WholeDownload, args: FetchCellAudioArgs): Promise<Uint8Array> {
  const { projectId, fileId, audioId, ext, getSyncToken } = args
  let told: number | null = null
  // AQU-2835: an asker with a size limit is refused once the download is
  // known to pass it (its declared length, or the bytes so far); the download
  // is dropped only when no one is left waiting for it.
  const refuseOversize = (declared: number | null) => {
    for (const w of [...d.waiters]) {
      if (w.maxBytes == null) continue
      if (d.got > w.maxBytes || (declared != null && declared > w.maxBytes)) {
        d.waiters.delete(w)
        w.reject(new TakeTooLargeError(w.maxBytes))
      }
    }
    if (d.waiters.size === 0) d.drop.abort()
  }
  const tell = () => {
    refuseOversize(told)
    for (const w of d.waiters) {
      w.onBytes?.()
      w.onProgress?.(d.got, told)
    }
  }
  let parts: Uint8Array[] | null = null
  // Carrying on after a drop part-way: tries in a row with no byte gained.
  let resumes = 0
  let gotAtResume = -1
  const mayResume = (): boolean => {
    if (d.drop.signal.aborted || !d.buf || parts || told == null || d.got >= told) return false
    if (d.got > gotAtResume) resumes = 0
    gotAtResume = d.got
    resumes += 1
    return resumes <= WHOLE_TAKE_RESUMES
  }
  const resumeWait = async () => {
    await waitForOnline(d.drop.signal, 60_000).catch(() => {})
    await new Promise<void>((r) => setTimeout(r, WHOLE_TAKE_LIMITS.retryDelaysMs[Math.min(resumes, WHOLE_TAKE_LIMITS.retryDelaysMs.length) - 1] ?? 1_000))
  }
  for (;;) {
    if (d.aside > 0) {
      // (Re-check review, finding 5): its stop-listener goes with the wait.
      let onDrop: (() => void) | null = null
      await new Promise<void>((resume) => {
        d.wake = resume
        onDrop = () => resume()
        d.drop.signal.addEventListener("abort", onDrop, { once: true })
      })
      d.drop.signal.removeEventListener("abort", onDrop!)
      d.wake = null
    }
    if (d.drop.signal.aborted) throw new DOMException("dropped", "AbortError")
    if (d.buf && told != null && d.got >= told) return d.got === d.buf.length ? d.buf : d.buf.slice(0, d.got)
    const token = await getSyncToken(projectId, fileId)
    if (!token) throw new NoAudioToken()
    if (d.aside > 0) continue
    const request = new AbortController()
    const onDrop = () => request.abort()
    d.drop.signal.addEventListener("abort", onDrop, { once: true })
    d.request = request
    try {
      const from = d.buf ? d.got : 0
      // AQU-2835: the stall limit and retry are the download's own
      // (WHOLE_TAKE_LIMITS), so every asker that joins it has them too.
      const res = await (args.fetchFn ?? wholeTakeFetch)(audioEndpoint(projectId, fileId, audioId, ext), {
        headers: { Authorization: `Bearer ${token}`, ...(from > 0 ? { Range: `bytes=${from}-` } : {}) },
        signal: request.signal,
      })
      if (!res.ok) throw await audioFetchError(res)
      let at = from
      if (res.status !== 206) {
        // The file from its first byte, its length told (the worker always
        // tells it); with none, its chunks are kept and joined, and no window
        // read can join it.
        at = 0
        d.got = 0
        const n = Number(res.headers.get("Content-Length"))
        told = Number.isSafeInteger(n) && n > 0 ? n : null
        // Refused on its declared length BEFORE room is made for it (as
        // readCapped): an asker's limit never costs a buffer that size.
        refuseOversize(told)
        if (d.drop.signal.aborted) throw new DOMException("dropped", "AbortError")
        if (told != null && d.buf?.length !== told) {
          try { d.buf = new Uint8Array(told) } catch { d.buf = null; told = null }
        }
        if (told == null) { d.buf = null; parts = [] }
      }
      await eachChunk(res, (chunk) => {
        if (parts) parts.push(chunk)
        else wholeRoom(d, at + chunk.byteLength).set(chunk, at)
        at += chunk.byteLength
        if (at > d.got) d.got = at
        tell()
      })
      if (parts) {
        const out = new Uint8Array(d.got)
        let i = 0
        for (const p of parts) { out.set(p, i); i += p.byteLength }
        return out
      }
      // Ended short of its length: carried on from its last byte; when that
      // brings nothing more, what came is all there is.
      if (told != null && d.got < told && mayResume()) {
        await resumeWait()
        continue
      }
      return d.got === d.buf!.length ? d.buf! : d.buf!.slice(0, d.got)
    } catch (e) {
      // Stood aside for a window read: it carries on when that is read.
      if (request.signal.aborted && !d.drop.signal.aborted) continue
      // Dropped or stalled part-way: carried on from its last byte (the
      // request's own retries cover only a failure before the answer).
      if (isNetworkFailure(e) && mayResume()) {
        await resumeWait()
        continue
      }
      throw e
    } finally {
      d.drop.signal.removeEventListener("abort", onDrop)
      if (d.request === request) d.request = null
    }
  }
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
 * (Browser re-check, C): read from the take's whole download when one is on
 * its way (`rangeFromWhole`).
 */
export async function fetchCellAudioRange(args: FetchCellAudioArgs & { start: number; end: number }): Promise<Uint8Array> {
  if (args.end <= args.start) return new Uint8Array(0)
  const d = wholeOnTheWay.get(takeKey(args))
  if (d?.buf && !d.drop.signal.aborted) return rangeFromWhole(d, args)
  return rangeAlone(args, args.start, args.end)
}

/** A window of a take whose whole download is on its way: what has come is
 *  taken from it; for the rest it stands aside, and the window's bytes join
 *  it where they follow on (never lost, if the window is let go part way). */
async function rangeFromWhole(d: WholeDownload, args: FetchCellAudioArgs & { start: number; end: number }): Promise<Uint8Array> {
  const end = Math.min(args.end, d.buf!.length)
  if (args.start >= end) return new Uint8Array(0)
  if (end <= d.got) {
    args.onBytes?.()
    return d.buf!.slice(args.start, end)
  }
  d.aside++
  d.request?.abort()
  // (Re-check review, finding 4): it stands aside only while the window read
  // makes progress — no bytes for the hold's one patience and the download
  // carries on beside it (an export or a save waiting on it is not held up by
  // a read that stalls without failing; while paused nothing else frees it).
  let aside = true
  const standBack = () => {
    if (!aside) return
    aside = false
    d.aside--
    if (d.aside === 0) d.wake?.()
  }
  let stalled = setTimeout(standBack, HOLD_PATIENCE_MS)
  const onBytes = () => {
    clearTimeout(stalled)
    if (aside) stalled = setTimeout(standBack, HOLD_PATIENCE_MS)
    args.onBytes?.()
  }
  try {
    if (args.start > d.got || d.joining) return await rangeAlone({ ...args, onBytes }, args.start, end)
    d.joining = true
    try {
      const token = await args.getSyncToken(args.projectId, args.fileId)
      if (!token) throw new Error("audio fetch: no sync token (not signed in or no project access)")
      // (Finding 5): the download's bytes may have reached the window's end
      // meanwhile; asked from past its end, the range would read the whole file.
      if (d.got >= end) return d.buf!.slice(args.start, end)
      const from = d.got
      const res = await fetch(audioEndpoint(args.projectId, args.fileId, args.audioId, args.ext), {
        headers: { Authorization: `Bearer ${token}`, Range: `bytes=${from}-${end - 1}` },
        ...(args.signal ? { signal: args.signal } : {}),
      })
      if (!res.ok) throw await audioFetchError(res)
      let at = res.status === 206 ? from : 0
      await eachChunk(res, (chunk) => {
        wholeRoom(d, at + chunk.byteLength).set(chunk, at)
        at += chunk.byteLength
        if (at > d.got) d.got = at
        onBytes()
        for (const w of d.waiters) w.onBytes?.()
      })
    } finally {
      d.joining = false
    }
    return d.buf!.slice(args.start, Math.min(end, d.got))
  } finally {
    clearTimeout(stalled)
    standBack()
  }
}

/** A range read on its own. */
async function rangeAlone(args: FetchCellAudioArgs, start: number, end: number): Promise<Uint8Array> {
  const { projectId, fileId, audioId, ext, getSyncToken, signal } = args
  const token = await getSyncToken(projectId, fileId)
  if (!token) throw new Error("audio fetch: no sync token (not signed in or no project access)")
  const res = await fetch(audioEndpoint(projectId, fileId, audioId, ext), {
    headers: { Authorization: `Bearer ${token}`, Range: `bytes=${start}-${end - 1}` },
    ...(signal ? { signal } : {}),
  })
  if (res.status === 416) return new Uint8Array(0)
  if (!res.ok) throw await audioFetchError(res)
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
