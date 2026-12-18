// Direct-to-R2 multipart upload for large audio / video objects (AQU-1853).
//
// The single-shot `PUT /audio/...` path sends the whole file as one request
// body, which the Worker buffers and hashes in the isolate — so it is capped at
// MAX_AUDIO_UPLOAD_BYTES (95 MB, under the 100 MB Workers request limit) and
// feature-length or 1080p media is simply rejected.
//
// This uploader splits the blob into parts and sends one part per request into
// an R2 multipart upload, so neither side ever holds more than a single part:
//
//   1. POST   ?multipart=create    -> uploadId (+ the server's part size)
//   2. PUT    ?multipart=part      -> one { partNumber, etag } per part
//   3. POST   ?multipart=complete  -> R2 assembles the object; artifact rows land
//   (   DELETE ?multipart=abort    -> on a fatal error, so no parts dangle )
//
// Resume: each part is retried on its own with backoff, and parts already
// acknowledged are never re-sent. A network drop mid-upload therefore resumes
// at the part that failed rather than restarting the whole transfer.
//
// The object's SHA-256 is hashed incrementally while the parts are read (see
// `@/lib/hash/sha256-stream`) and sent on `complete`, because a Worker cannot
// hash a multi-gigabyte object without re-reading it. It is computed only when
// an `artifactId` is supplied — that is the only case the server needs it for
// (the `artifacts.sha256` column), and hashing in JS is not free.
//
// AQU-2837, for a film on a slow hotspot or an old iPad:
//   - progress: bytes sent (the part in flight included), the speed over the
//     last 20 s, and the time left, for the import's progress line;
//   - a dropped connection PAUSES the upload ("Waiting for connection…") for
//     as long as it takes, instead of giving up after a minute and deleting
//     every uploaded part. Cancel still stops it (and deletes the parts);
//   - picking the same file again for the same file in the project resumes
//     (upload-resume.ts): only the parts still missing are sent;
//   - each part is hashed in a Worker (part-hasher.ts) while it uploads, so
//     the page never freezes for it; on the page where there is no Worker.

import { createPartHasher, type PartHasher } from "@/lib/hash/part-hasher"
import { browserOffline, waitForOnline } from "@/lib/net/online"
import { UploadMeter } from "@/lib/net/upload-meter"
import { isNetworkFailureMessage } from "@/lib/net/online"
import { syncWorkerHttpOrigin } from "@/lib/sync/sync-worker-url"
import { timeoutSignal } from "@/lib/sync/timeout-signal"
import type { AudioUploadResult, SyncTokenForFile } from "@/lib/audio/upload"
// `upload.ts` reaches this module through a dynamic import, so this direction
// is the only static edge — no import cycle.
import { MAX_AUDIO_OBJECT_BYTES, buildFrontierAudioUrl } from "@/lib/audio/upload"
import {
  idbUploadResumeStore,
  pickedFileIdentity,
  resumableRecord,
  uploadResumeKey,
  type UploadResumeRecord,
  type UploadResumeStore,
} from "@/lib/audio/upload-resume"

/** Fallback part size when the server does not advertise one. Mirrors
 *  AUDIO_UPLOAD_PART_BYTES in sync-worker/src/audio-multipart.ts. */
export const AUDIO_MULTIPART_PART_BYTES = 16 * 1024 * 1024

/** R2's hard limit on parts per multipart upload. Mirrors MAX_AUDIO_PARTS in
 *  sync-worker/src/audio-multipart.ts. */
export const MAX_AUDIO_PARTS = 10_000

// Budget sized against the acceptance criterion "interrupt the network for
// 30 s, restore it, and the upload resumes": the backoff alone spans ~31 s, and
// `waitForOnline` usually makes the wait end the moment the connection is
// actually back rather than on the next scheduled retry.
const PART_ATTEMPTS = 6
const PART_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 16000] as const

/** Cap on how long a single retry will sit waiting for the network to return. */
const MAX_OFFLINE_WAIT_MS = 60_000

/** AQU-2837: quick tries after the connection drops, before the upload says
 *  it is waiting for the connection (and waits for as long as it takes). */
export const QUICK_NETWORK_TRIES = 3
/** While waiting with the browser saying it is online (a hotspot with no
 *  internet behind it), try again this often. */
export const CONNECTION_POLL_MS = 15_000
/** Failed tries in a row, each with the browser saying it is online, before
 *  the upload gives up (about five minutes of tries at the poll above). A
 *  server error without CORS headers, or a file that changed on disk, fails
 *  the same way as a dropped connection, and must not wait forever. Tries
 *  while the browser says it is offline are not counted. */
export const MAX_ONLINE_NETWORK_TRIES = 20
/** How long the clean-up request (abort) may take: it is awaited before an
 *  upload's error is shown, so a dead link must not hold that up. */
const ABORT_REQUEST_MS = 10_000
/** A part's upload gives up when no bytes move for this long. */
export const PART_STALL_MS = 60_000
export const PART_TOTAL_MS = 60 * 60_000
/** create, complete and abort: small requests. */
export const PHASE_TOTAL_MS = 120_000

// `waitForOnline` lives in src/lib/net/online.ts (AQU-2836), shared with
// every job that pauses offline instead of failing.

export interface MultipartUploadProgress {
  /** Bytes in acknowledged parts. */
  uploadedBytes: number
  totalBytes: number
  /** 1-based index of the part just acknowledged (or in flight). */
  partNumber: number
  partCount: number
  /** AQU-2837: bytes sent so far, the part in flight included. */
  sentBytes: number
  /** Over the last 20 s; null while there is too little to say. */
  bytesPerSec: number | null
  secondsLeft: number | null
  /** The connection is gone: paused until it is back (or Cancel). */
  waiting: boolean
  /** Bytes an earlier upload of this file had already sent. */
  resumedBytes: number
}

export interface UploadCellAudioMultipartArgs {
  projectId: string
  fileId: string
  audioId: string
  ext: string
  blob: Blob
  artifactId?: string
  artifactName?: string
  getSyncToken: SyncTokenForFile
  signal?: AbortSignal
  fetchFn?: typeof fetch
  retryDelaysMs?: readonly number[]
  /** Override the part size (tests, and a client that knows better). */
  partSizeBytes?: number
  onProgress?: (progress: MultipartUploadProgress) => void
  /**
   * AQU-2837: sends one request. The app hands in one with a stall limit that
   * reports a part's bytes as they go (part-request.ts, on the request
   * helper); kept out of this module, which build scripts reach without a DOM.
   * Default: `fetchFn` as it is.
   */
  request?: MultipartRequest
  /** AQU-2837: where an unfinished upload is kept; null keeps nothing. */
  resumeStore?: UploadResumeStore | null
  /** AQU-2837: what this upload is part of; kept with the record, and only
   *  an upload with the same tag carries on from it. */
  resumeTag?: string
  /** Tests: the hasher (default: a Worker, else the page). */
  makeHasher?: () => PartHasher
  /** Tests: the wait while the connection is gone. */
  waitForConnection?: (signal: AbortSignal | undefined) => Promise<void>
  /** Tests: the clock for the speed. */
  now?: () => number
}

/** One multipart request: `part` is a part's upload, which may report the
 *  bytes it has sent through `onSent`. */
export type MultipartRequest = (
  url: string,
  init: RequestInit,
  opts: { part: boolean; onSent?: (sent: number) => void; fetchFn?: typeof fetch },
) => Promise<Response>

/** The connection, not the server, failed this request. */
function isConnectionFailure(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  return err instanceof TypeError || err.name === "TimeoutError" || err.name === "RequestTimeoutError" || isNetworkFailureMessage(err.message)
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500
}

function multipartEndpoint(
  projectId: string,
  fileId: string,
  audioId: string,
  ext: string,
  params: Record<string, string>,
): string {
  const objectName = `${audioId}.${ext}`
  const query = new URLSearchParams(params).toString()
  return (
    `${syncWorkerHttpOrigin()}/audio/`
    + `${encodeURIComponent(projectId)}/`
    + `${encodeURIComponent(fileId)}/`
    + `${encodeURIComponent(objectName)}?${query}`
  )
}

/** The server no longer knows a kept upload: drop it and start over. */
class StaleUploadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "StaleUploadError"
  }
}

function abortableSleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener("abort", done, { once: true })
  })
}

/** Until the connection looks back: the browser's "online", or a while. */
async function defaultWaitForConnection(signal: AbortSignal | undefined): Promise<void> {
  if (browserOffline()) await waitForOnline(signal, 24 * 60 * 60_000)
  else await abortableSleep(CONNECTION_POLL_MS, signal)
}

/**
 * Upload `blob` to the cell/file's audio object using R2 multipart upload.
 *
 * Resolves with the same shape as `uploadCellAudio` so callers can treat the
 * two paths interchangeably. On a fatal failure, or Cancel, the multipart
 * upload is aborted before the error is rethrown, so no partial parts are
 * left behind. AQU-2837: a resumed upload may finish under the name an
 * earlier pick of the same file gave it, so callers use the result's
 * `audioId`, not their own.
 */
export async function uploadCellAudioMultipart(
  args: UploadCellAudioMultipartArgs,
): Promise<AudioUploadResult> {
  try {
    return await uploadOnce(args, true)
  } catch (error) {
    if (!(error instanceof StaleUploadError)) throw error
    // A kept upload the server no longer has: once more, from the start.
    return uploadOnce(args, false)
  }
}

async function uploadOnce(
  args: UploadCellAudioMultipartArgs,
  mayResume: boolean,
): Promise<AudioUploadResult> {
  const { projectId, fileId, ext, blob, artifactId, artifactName, getSyncToken } = args
  if (blob.size === 0) throw new Error("audio upload: file is empty")
  if (blob.size > MAX_AUDIO_OBJECT_BYTES) {
    // A backstop: every way in refuses such a file first, in the person's
    // language (media-limit.ts). This module also runs in Node scripts, which
    // can't load the app's translations, so it says the same sentence in
    // English (import map D#20: one way to say it).
    const gb = MAX_AUDIO_OBJECT_BYTES / (1024 * 1024 * 1024)
    const name = artifactName ?? (blob instanceof File ? blob.name : `${args.audioId}.${ext}`)
    throw new Error(`${name} is larger than ${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB, so it can't be imported. Save a smaller copy and import that.`)
  }

  const delays = args.retryDelaysMs ?? PART_RETRY_DELAYS_MS
  const waitForConnection = args.waitForConnection ?? defaultWaitForConnection
  const now = args.now ?? (() => Date.now())
  let token = await getSyncToken(projectId, fileId)
  if (!token) {
    throw new Error("audio upload: no sync token (not signed in or no project access)")
  }

  const throwIfCancelled = () => {
    if (args.signal?.aborted) throw new Error("audio upload cancelled")
  }

  // --- what an earlier pick of this file left (AQU-2837) ---
  const store = args.resumeStore === undefined ? idbUploadResumeStore : args.resumeStore
  const picked = pickedFileIdentity(blob)
  const resumeKey = store && picked ? uploadResumeKey(projectId, picked) : null
  let kept: UploadResumeRecord | null = null
  if (store && resumeKey) {
    const found = await store.get(resumeKey)
    // Its parts are under the project file it was going into: only an
    // upload into that same file carries on (an import reuses it).
    const same = found?.fileId === fileId ? found : null
    kept = mayResume ? resumableRecord(same, now(), blob.size, ext, args.resumeTag) : null
    if (found && !kept) await store.delete(resumeKey)
  }
  const audioId = kept?.audioId ?? args.audioId

  // --- progress ---
  const meter = new UploadMeter()
  let waiting = false
  let uploadedBytes = 0
  let inFlight = 0
  let partNumberNow = 0
  let partCount = 0
  let resumedBytes = 0
  // Never shown going back: a part sent again after a drop counts from where
  // it was, and the bar holds still until it passes that point.
  let shownSent = 0
  const report = () => {
    shownSent = Math.max(shownSent, uploadedBytes + inFlight)
    const sentBytes = shownSent
    meter.note(sentBytes, now())
    args.onProgress?.({
      uploadedBytes,
      totalBytes: blob.size,
      partNumber: partNumberNow,
      partCount,
      sentBytes,
      bytesPerSec: waiting ? null : meter.bytesPerSec(),
      secondsLeft: waiting ? null : meter.secondsLeft(blob.size),
      waiting,
      resumedBytes,
    })
  }
  const setWaiting = (on: boolean) => {
    if (waiting === on) return
    waiting = on
    if (on) meter.reset()
    report()
  }

  // In the app, requests go through the one request helper (part-request.ts
  // on fetch-timeout.ts): a part's upload gives up only when no bytes move
  // for a minute, and reports the bytes it has sent on the way.
  const request = (url: string, init: RequestInit, part: boolean): Promise<Response> =>
    args.request
      ? args.request(url, init, {
          part,
          ...(part ? { onSent: (sent: number) => { inFlight = sent; report() } } : {}),
          ...(args.fetchFn ? { fetchFn: args.fetchFn } : {}),
        })
      : (args.fetchFn ?? fetch)(url, init)

  /**
   * One phase request, with retry on transient failures and a single
   * token refresh on 401. Returns the Response; non-retryable failures throw.
   * AQU-2837: a dropped connection is never one of the tries. After a few
   * quick ones the upload waits for the connection, for as long as it takes.
   */
  const send = async (
    url: string,
    init: RequestInit,
    what: string,
    part = false,
  ): Promise<Response> => {
    let lastError: Error | null = null
    let networkTries = 0
    let onlineFailures = 0
    // A request of this phase went out and its answer never came (or was a
    // busy server's): the server may have done it.
    let sentBefore = false
    for (let attempt = 0; attempt < PART_ATTEMPTS; ) {
      throwIfCancelled()
      let res: Response | null = null
      try {
        res = await request(url, {
          ...init,
          headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` },
          ...(args.signal ? { signal: args.signal } : {}),
        }, part)
      } catch (error) {
        throwIfCancelled()
        lastError = error instanceof Error ? error : new Error(String(error))
        if (!isConnectionFailure(error)) throw lastError
        sentBefore = true
        // The connection, not the server: the part is sent again, and the
        // upload is not given up for it while the browser says it is offline.
        // With the browser saying it is online, it gives up after a while.
        inFlight = 0
        // The browser says it is offline: say so at once and wait for it to
        // be back (no quick tries, which only waited unseen).
        if (browserOffline()) {
          setWaiting(true)
          await waitForConnection(args.signal)
          continue
        }
        networkTries += 1
        onlineFailures += 1
        if (onlineFailures >= MAX_ONLINE_NETWORK_TRIES) {
          setWaiting(false)
          throw lastError
        }
        if (networkTries < QUICK_NETWORK_TRIES) {
          await waitForOnline(args.signal, MAX_OFFLINE_WAIT_MS)
          throwIfCancelled()
          await abortableSleep(delays[networkTries - 1] ?? 0, args.signal)
        } else {
          setWaiting(true)
          await waitForConnection(args.signal)
        }
        continue
      }
      setWaiting(false)
      networkTries = 0
      if (res.ok) return res
      inFlight = 0
      const text = await res.text().catch(() => "")
      lastError = new Error(`${what} failed (${res.status}): ${text || res.statusText}`)
      attempt += 1
      // The server joined the parts, but its answer was lost (a dropped link,
      // or the time limit): asked again, it finds the file already stored.
      // So did an earlier pick of this file whose page closed as it finished.
      if (res.status === 409 && what === "multipart complete" && (sentBefore || kept) && /already stored/i.test(text)) {
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } })
      }
      if (isRetryableStatus(res.status)) sentBefore = true
      // A kept upload the server no longer knows (R2 cleared it).
      if (res.status === 409 && kept && (part || what === "multipart complete")) throw new StaleUploadError(lastError.message)
      if (res.status === 401 && attempt < PART_ATTEMPTS) {
        const refreshed = await getSyncToken(projectId, fileId)
        if (refreshed) {
          token = refreshed
          continue
        }
      }
      if (!isRetryableStatus(res.status)) throw lastError
      if (attempt < PART_ATTEMPTS) {
        throwIfCancelled()
        await abortableSleep(delays[attempt - 1] ?? 0, args.signal)
      }
    }
    throw lastError ?? new Error(`${what} failed`)
  }

  // --- 1. create (or carry on with the kept upload) ---
  let uploadId: string
  let partSize: number
  if (kept) {
    uploadId = kept.uploadId
    partSize = kept.partSize
  } else {
    const createRes = await send(
      multipartEndpoint(projectId, fileId, audioId, ext, { multipart: "create" }),
      {
        method: "POST",
        headers: {
          "X-Upload-Content-Type": blob.type || "application/octet-stream",
          "X-Upload-Total-Bytes": String(blob.size),
        },
      },
      "multipart create",
    )
    const created = (await createRes.json()) as { uploadId?: string; partSizeBytes?: number }
    if (!created.uploadId) throw new Error("multipart create returned no uploadId")
    uploadId = created.uploadId
    partSize = Math.max(
      1,
      args.partSizeBytes ?? created.partSizeBytes ?? AUDIO_MULTIPART_PART_BYTES,
    )
  }
  partCount = Math.ceil(blob.size / partSize)
  // R2 allows at most 10 000 parts. With the advertised part size this is
  // unreachable (2 GB / 16 MB = 128), but a bad override must fail here with a
  // clear message rather than as a rejected part 10 001 half-way through.
  if (partCount > MAX_AUDIO_PARTS) {
    throw new Error(
      `audio upload: ${partCount} parts exceeds the ${MAX_AUDIO_PARTS}-part limit `
      + `(part size ${partSize} bytes is too small for a ${blob.size}-byte file)`,
    )
  }

  const record: UploadResumeRecord | null = store && resumeKey && picked
    ? {
        key: resumeKey, projectId, fileId, audioId, ext, uploadId, partSize,
        parts: kept ? [...kept.parts] : [],
        name: picked.name, size: picked.size, lastModified: picked.lastModified, savedAt: now(),
        ...(args.resumeTag !== undefined ? { tag: args.resumeTag } : {}),
      }
    : null
  // Saved in order, one at a time; a failed save only costs the resume.
  let saving: Promise<void> = Promise.resolve()
  const save = () => {
    if (!record || !store) return
    const snapshot = { ...record, parts: [...record.parts], savedAt: now() }
    saving = saving.then(() => store.put(snapshot)).catch(() => {})
  }
  const forget = async () => {
    await saving
    if (store && resumeKey) await store.delete(resumeKey).catch(() => {})
  }
  if (!kept) save()

  const abort = async () => {
    await (args.fetchFn ?? fetch)(
      multipartEndpoint(projectId, fileId, audioId, ext, { multipart: "abort", uploadId }),
      { method: "DELETE", headers: { Authorization: `Bearer ${token}` }, signal: timeoutSignal(ABORT_REQUEST_MS) },
    ).catch(() => {})
  }

  const hasher = artifactId ? (args.makeHasher ?? createPartHasher)() : null
  try {
    // --- 2. parts ---
    const parts: { partNumber: number; etag: string }[] = kept ? [...kept.parts] : []
    // A kept upload's parts are already there: hashed again here (the file
    // is on this device), never sent again.
    for (const p of parts) {
      const start = (p.partNumber - 1) * partSize
      const slice = blob.slice(start, Math.min(start + partSize, blob.size))
      uploadedBytes += slice.size
      if (hasher) await hasher.add(slice)
    }
    resumedBytes = uploadedBytes
    partNumberNow = parts.length
    if (resumedBytes > 0) report()
    // Each part is hashed while it uploads; the next waits for the hash
    // before it starts, so one part is held at a time.
    let hashing: Promise<void> = Promise.resolve()
    for (let index = parts.length; index < partCount; index++) {
      throwIfCancelled()
      const start = index * partSize
      const slice = blob.slice(start, Math.min(start + partSize, blob.size))
      const partNumber = index + 1
      await hashing
      if (hasher) {
        hashing = hasher.add(slice)
        hashing.catch(() => {})
      }
      partNumberNow = partNumber
      inFlight = 0
      const res = await send(
        multipartEndpoint(projectId, fileId, audioId, ext, {
          multipart: "part",
          uploadId,
          partNumber: String(partNumber),
        }),
        {
          method: "PUT",
          headers: { "Content-Type": "application/octet-stream" },
          body: slice,
        },
        `multipart part ${partNumber}`,
        true,
      )
      const acked = (await res.json()) as { partNumber?: number; etag?: string }
      if (!acked.etag) throw new Error(`multipart part ${partNumber} returned no etag`)
      parts.push({ partNumber: acked.partNumber ?? partNumber, etag: acked.etag })
      inFlight = 0
      uploadedBytes += slice.size
      if (record) {
        record.parts = [...parts]
        save()
      }
      report()
    }
    await hashing

    // --- 3. complete ---
    const sha256 = hasher ? await hasher.digestHex() : null
    await send(
      multipartEndpoint(projectId, fileId, audioId, ext, { multipart: "complete", uploadId }),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          parts,
          sizeBytes: blob.size,
          ...(sha256 ? { sha256 } : {}),
          ...(artifactId ? { artifactId } : {}),
          ...(artifactName ? { artifactName } : {}),
        }),
      },
      "multipart complete",
    )
    await forget()
  } catch (error) {
    // A kept upload the server forgot: nothing of it to abort.
    if (!(error instanceof StaleUploadError)) await abort()
    await forget()
    throw error
  } finally {
    hasher?.dispose()
  }

  return {
    audioId,
    ext,
    url: buildFrontierAudioUrl(audioId, ext),
    sizeBytes: blob.size,
  }
}
