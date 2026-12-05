import { noteUploadSpeed } from "@/lib/net/upload-speed"
import { isNetworkFailureMessage, waitForOnline } from "@/lib/net/online"

// RES-6: hard request timeouts for sync-worker HTTP calls. A hung connection
// must not strand the caller until the browser's multi-minute socket timeout.
//
// `AbortSignal.timeout` is missing on older WebKit/engines. The read path
// (cells-read.ts) always feature-detected it, but the write path
// (outbox-flush.ts) once called it unconditionally — on engines without it
// every flush threw BEFORE the fetch, permanently bricking writes that the
// read path happily served. Both paths share this guard so they can never
// diverge again. `undefined` means "no timeout": callers degrade to the
// browser's own socket timeout rather than losing the request entirely.
// (AQU-2836: main.tsx now polyfills it; this guard stays for code that runs
// before or without that, such as a worker.)
export function timeoutSignal(ms: number): AbortSignal | undefined {
  return typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined
}


// ── AQU-2836: the app's one request helper ──────────────────────────────────
//
// `fetchWithTimeout` (re-exported from frontier/orgs.ts, where it began) is the
// one way to make a request that must not hang. Called with a number it is what
// it always was: a fixed limit until the answer starts. Called with options it
// also does what a weak link needs:
//   - `stallMs`: give up only when NOTHING moves for that long (upload bytes
//     sent, or answer bytes received), so a big file on a slow hotspot is not
//     cut off at a fixed time while it is still going;
//   - `totalMs`: a cap on the whole request, answer included;
//   - `retryDelaysMs`: for a request that is safe to send twice, try again
//     after these waits on a dropped connection, a timeout or a busy server
//     (502/503/504/408/429), waiting first for the browser to be back online;
//   - an upload (a body with `stallMs`) is sent with progress (XHR), so its
//     stall clock runs on bytes sent. The fallback, where XHR is missing, is
//     plain fetch under `totalMs`.

/** Default limit, as frontier/orgs.ts always had it. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000

export interface FetchTimeoutOptions {
  /** Cap on the whole request, ms. Default 15 s; with `stallMs`, the answer's body counts too. */
  totalMs?: number
  /** Give up when no bytes move for this long, ms. */
  stallMs?: number
  /** Safe to send again: the waits before each retry, ms. */
  retryDelaysMs?: readonly number[]
  /** Bytes of the body sent so far (uploads with `stallMs`). */
  onUploadProgress?: (sent: number, total: number) => void
  /** Tests: the network. */
  fetchFn?: typeof fetch
  /** Tests: whether to send bodies with progress. Default: when XHR exists. */
  useXhr?: boolean
}

/** A request that ran out of time. `kind` says which limit it met. */
export class RequestTimeoutError extends Error {
  readonly kind: "stall" | "total"
  readonly ms: number
  constructor(kind: "stall" | "total", ms: number) {
    super(
      kind === "stall"
        ? `The connection stalled: nothing moved for ${Math.round(ms / 1000)}s`
        : `Request timed out after ${ms / 1000}s — server may be unreachable`,
    )
    this.name = "RequestTimeoutError"
    this.kind = kind
    this.ms = ms
  }
}

const RETRYABLE_STATUS = new Set([408, 429, 502, 503, 504])
/** Longest a retry waits for the browser to report it is back online. */
const MAX_OFFLINE_WAIT_MS = 60_000

function abortError(): Error {
  try {
    return new DOMException("The operation was aborted.", "AbortError")
  } catch {
    const e = new Error("The operation was aborted.")
    e.name = "AbortError"
    return e
  }
}

const isAbort = (err: unknown) => err instanceof Error && err.name === "AbortError"

export { waitForOnline }

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError())
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

function bodySize(body: BodyInit | null | undefined): number {
  if (body == null) return 0
  if (typeof body === "string") return body.length
  if (typeof Blob !== "undefined" && body instanceof Blob) return body.size
  if (body instanceof ArrayBuffer) return body.byteLength
  if (ArrayBuffer.isView(body)) return body.byteLength
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    let n = 0
    body.forEach((v) => {
      n += typeof v === "string" ? v.length : v.size
    })
    return n
  }
  return 0
}

function parseHeaders(raw: string): Headers {
  const headers = new Headers()
  for (const line of raw.trim().split(/[\r\n]+/)) {
    const at = line.indexOf(":")
    if (at > 0) {
      try {
        headers.append(line.slice(0, at).trim(), line.slice(at + 1).trim())
      } catch {
        // a header the Headers class refuses: skip it
      }
    }
  }
  return headers
}

/** Send with XHR so upload progress can keep the stall clock alive. */
function xhrFetch(
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  onMove: () => void,
  onUploadProgress?: (sent: number, total: number) => void,
  onUploadMoved?: (sent: number) => void,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open(init.method ?? "GET", url)
    xhr.responseType = "blob"
    new Headers(init.headers).forEach((value, key) => xhr.setRequestHeader(key, value))
    xhr.upload.onprogress = (e) => {
      onMove()
      onUploadMoved?.(e.loaded)
      onUploadProgress?.(e.loaded, e.total)
    }
    // The body has gone; the server's own work starts here.
    xhr.upload.onload = (e) => onUploadMoved?.(e.loaded)
    xhr.onprogress = onMove
    xhr.onload = () => {
      // Response refuses a body with these statuses.
      const nullBody = xhr.status === 204 || xhr.status === 205 || xhr.status === 304
      resolve(
        new Response(nullBody ? null : (xhr.response as Blob), {
          status: xhr.status,
          statusText: xhr.statusText,
          headers: parseHeaders(xhr.getAllResponseHeaders()),
        }),
      )
    }
    xhr.onerror = () => reject(new TypeError("Network request failed"))
    xhr.onabort = () => reject(abortError())
    if (signal.aborted) {
      reject(abortError())
      return
    }
    signal.addEventListener("abort", () => xhr.abort(), { once: true })
    xhr.send((init.body ?? null) as XMLHttpRequestBodyInit | null)
  })
}

/** The answer's body, re-streamed so each chunk keeps the stall clock alive.
 *  When `signal` aborts (a limit ran out, or the caller's Cancel), the body
 *  errors at once with `failure()`, even where the network layer would not. */
function watchBody(
  res: Response,
  signal: AbortSignal,
  onMove: () => void,
  done: () => void,
  failure: () => Error | null,
): Response {
  const body = res.body
  if (!body) {
    done()
    return res
  }
  const reader = body.getReader()
  let out: ReadableStreamDefaultController<Uint8Array> | null = null
  let finished = false
  const finish = () => {
    finished = true
    signal.removeEventListener("abort", onAbort)
    done()
  }
  const onAbort = () => {
    if (finished) return
    finish()
    out?.error(failure() ?? abortError())
    reader.cancel().catch(() => {})
  }
  signal.addEventListener("abort", onAbort)
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      out = controller
    },
    async pull(controller) {
      try {
        const { done: end, value } = await reader.read()
        if (finished) return
        if (end) {
          finish()
          controller.close()
          return
        }
        onMove()
        controller.enqueue(value)
      } catch (err) {
        if (finished) return
        finish()
        controller.error(failure() ?? err)
      }
    },
    cancel(reason) {
      finish()
      return reader.cancel(reason)
    },
    // Pulled only when read: no chunk is held here ahead of its reader (a
    // whole take is read into one buffer as it comes, upload.ts).
  }, { highWaterMark: 0 })
  return new Response(stream, { status: res.status, statusText: res.statusText, headers: res.headers })
}

async function attempt(url: string, init: RequestInit, opts: FetchTimeoutOptions): Promise<Response> {
  const totalMs = opts.totalMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  const stallMs = opts.stallMs
  const callerSignal = init.signal ?? undefined
  if (callerSignal?.aborted) throw abortError()
  const controller = new AbortController()
  let reason: "stall" | "total" | null = null
  const expire = (why: "stall" | "total") => {
    if (!reason) reason = why
    controller.abort()
  }
  const totalTimer = setTimeout(() => expire("total"), totalMs)
  let stallTimer: ReturnType<typeof setTimeout> | null = null
  const onMove = () => {
    if (stallMs == null || reason) return
    if (stallTimer) clearTimeout(stallTimer)
    stallTimer = setTimeout(() => expire("stall"), stallMs)
  }
  const onCallerAbort = () => controller.abort()
  callerSignal?.addEventListener("abort", onCallerAbort)
  let settled = false
  const done = () => {
    if (settled) return
    settled = true
    clearTimeout(totalTimer)
    if (stallTimer) clearTimeout(stallTimer)
    callerSignal?.removeEventListener("abort", onCallerAbort)
  }
  const failure = () =>
    callerSignal?.aborted ? abortError() : reason ? new RequestTimeoutError(reason, reason === "stall" ? stallMs! : totalMs) : null

  const sent = bodySize(init.body)
  const xhrAvailable = typeof XMLHttpRequest !== "undefined"
  const viaXhr = stallMs != null && init.body != null && !opts.fetchFn && (opts.useXhr ?? xhrAvailable)
  onMove()
  const startedAt = Date.now()
  // AQU-2836: when the upload's last byte went, by its progress events. The
  // link is timed on the upload alone: the wait for the server's answer is the
  // server's work, and a slow server on a good link is not a slow link.
  let uploaded: { bytes: number; at: number } | null = null
  const onUploadMoved = (bytes: number) => {
    if (bytes > 0) uploaded = { bytes, at: Date.now() }
  }
  try {
    const res = viaXhr
      ? await xhrFetch(url, init, controller.signal, onMove, opts.onUploadProgress, onUploadMoved)
      : await (opts.fetchFn ?? fetch)(url, { ...init, signal: controller.signal })
    // A big upload is a measure of the link, for Save data. Without progress
    // events (plain fetch) there is no upload-only time, so nothing is noted.
    const up = uploaded as { bytes: number; at: number } | null
    if (sent > 0 && res.ok && up) noteUploadSpeed(up.bytes, up.at - startedAt)
    if (stallMs == null || viaXhr) {
      // A plain limit covers the wait for the answer to start, as it always did.
      done()
      return res
    }
    onMove()
    return watchBody(res, controller.signal, onMove, done, failure)
  } catch (err) {
    done()
    if (isAbort(err) || (err instanceof Error && err.name === "TimeoutError")) {
      const f = failure()
      if (f) throw f
    }
    throw err
  }
}

/**
 * fetch with limits, converting the AbortError into a clear "request timed
 * out" error (`RequestTimeoutError`) the UI can show. A caller's own abort
 * still throws an AbortError. `opts` as a number is the old fixed limit.
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  opts: number | FetchTimeoutOptions = DEFAULT_REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const o: FetchTimeoutOptions = typeof opts === "number" ? { totalMs: opts } : opts
  const delays = o.retryDelaysMs ?? []
  const callerSignal = init.signal ?? undefined
  for (let i = 0; ; i += 1) {
    const last = i >= delays.length
    try {
      const res = await attempt(url, init, o)
      if (last || !RETRYABLE_STATUS.has(res.status)) return res
      // A busy server: drop this answer and ask again.
      await res.body?.cancel().catch(() => {})
    } catch (err) {
      if (last || callerSignal?.aborted || isAbort(err)) throw err
      // A dropped connection: wait for it to come back before the next try.
      await waitForOnline(callerSignal, MAX_OFFLINE_WAIT_MS)
    }
    await sleep(delays[i]!, callerSignal)
  }
}

/** True for an error that means the network, not the server, failed. */
export function isNetworkFailure(err: unknown): boolean {
  if (err instanceof RequestTimeoutError) return true
  if (!(err instanceof Error)) return false
  if (err.name === "TimeoutError") return true
  return err instanceof TypeError || isNetworkFailureMessage(err.message)
}
