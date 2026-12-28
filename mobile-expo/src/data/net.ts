// Requests for weak networks: every call has a time limit, reads are retried with a growing pause, and every failure
// becomes a ServerError that says whether to wait (offline), sign in again (auth) or give up (refused). Nothing here
// throws a raw network error at a screen.

import { ServerError } from './server'

export type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  token?: string
  body?: unknown
  /** Milliseconds before a request counts as failed. Phones on weak networks need room; the default is 20 s. */
  timeoutMs?: number
  /** Extra tries after a failure with no answer or a 5xx (reads default to 2, writes to 0). */
  retries?: number
  headers?: Record<string, string>
  /** A body sent as it is (a file's bytes or text), instead of `body` as JSON. */
  rawBody?: string | Uint8Array
}

export type Fetcher = (url: string, init: { method: string; headers: Record<string, string>; body?: string | Uint8Array; signal?: AbortSignal }) => Promise<{
  status: number
  ok: boolean
  text(): Promise<string>
  headers: { get(name: string): string | null }
}>

let fetcher: Fetcher = (url, init) => (globalThis as unknown as { fetch: Fetcher }).fetch(url, init)

/** Tests swap the network for a fake. */
export function setFetcher(f: Fetcher) {
  fetcher = f
}

/** Sends a file on the phone as a request body (native/audio.ts on a phone; tests pass their own). Status 0 = no answer, -1 = no such file on the phone. */
export type FileUploader = (url: string, path: string, contentType: string, authorization: string) => Promise<{ status: number; body: string }>
let fileUploader: FileUploader = async () => ({ status: 0, body: 'Sending files isn’t set up here' })
export function setFileUploader(f: FileUploader) {
  fileUploader = f
}

/** Sends part of a file on the phone (bytes offset … offset + length) as a request body: a multipart upload's part. */
export type FilePartUploader = (o: { url: string; method: 'PUT'; path: string; offset: number; length: number; contentType: string; authorization: string }) => Promise<{ status: number; body: string }>
let filePartUploader: FilePartUploader | undefined
/** A file's size on the phone (native); tests and the sample have none, and the take's recorded size is used. */
let fileSizer: ((path: string) => number) | undefined
export function setFileSizer(f: ((path: string) => number) | undefined) {
  fileSizer = f
}
export function fileSizeOf(path: string): number | undefined {
  try {
    const n = fileSizer?.(path)
    return typeof n === 'number' && n > 0 ? n : undefined
  } catch {
    return undefined
  }
}
export function setFilePartUploader(f: FilePartUploader | undefined) {
  filePartUploader = f
}
/** Whether this phone can send a file in parts (the native module has it). */
export function canUploadParts() {
  return !!filePartUploader
}

/** PUTs one part of a file; same rules as uploadFileTo. Resolves to the server's answer (its JSON, when it is). */
export async function uploadFilePartTo(url: string, path: string, offset: number, length: number, contentType: string, token: string): Promise<unknown> {
  if (!filePartUploader) throw new ServerError('Sending a file in parts isn’t set up here.', 'refused', 0)
  const r = await filePartUploader({ url, method: 'PUT', path, offset, length, contentType, authorization: `Bearer ${token}` })
  await answerOf(r)
  try {
    return JSON.parse(r.body)
  } catch {
    return r.body
  }
}

/**
 * PUTs a file from the phone, with the same rules as request(): no answer means offline (and the app hears it), a
 * 401 is 'auth', a 5xx or 429 is 'failed' (worth trying again), anything else is 'refused'.
 */
export async function uploadFileTo(url: string, path: string, contentType: string, token: string): Promise<void> {
  const r = await fileUploader(url, path, contentType, `Bearer ${token}`)
  return answerOf(r)
}

/** A native upload's answer as the app's rules: -1 = the file isn't on the phone (refused, not offline). */
async function answerOf(r: { status: number; body: string }): Promise<void> {
  if (r.status < 0) throw new ServerError(r.body || 'The recording’s file is missing on this phone.', 'refused', 0)
  if (r.status === 0) {
    await noAnswer()
    if (isOnlineNow()) throw new ServerError('The server didn’t answer in time.', 'failed')
    throw new ServerError('No connection to the server.', 'offline')
  }
  reached(true)
  if (r.status >= 200 && r.status < 300) return
  const message = r.body.slice(0, 200) || `The server answered ${r.status}.`
  if (r.status === 401) throw new ServerError(message, 'auth', 401)
  if (r.status >= 500 || r.status === 429 || r.status === 408) throw new ServerError(message, 'failed', r.status)
  throw new ServerError(message, 'refused', r.status)
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Listeners hear whether the last request reached a server (the app's online/offline signal). */
const reachListeners = new Set<(reached: boolean) => void>()
export function onReach(l: (reached: boolean) => void) {
  reachListeners.add(l)
  return () => {
    reachListeners.delete(l)
  }
}
function reached(ok: boolean) {
  if (ok) stopProbing()
  else startProbing()
  for (const l of [...reachListeners]) l(ok)
}

/**
 * A request got no answer (the network failed, or it ran out of time). That alone doesn't make the phone offline: a
 * slow or broken route on a server that is otherwise up used to flip the app offline, and the probe's /health then
 * flipped it straight back, so the offline strip flickered while a project opened (Sam, Dec 14, on the dev server).
 * Offline is only when the server's /health doesn't answer either. With no /health to ask (the sample, tests that set
 * none) the failed request is the only sign there is.
 */
async function noAnswer(): Promise<void> {
  if (!probeUrl) {
    reached(false)
    return
  }
  // Already offline: the probe is asking on its own schedule; asking again here would only push its next try back
  if (!lastReach) return
  await checkConnection()
}

// ---- Reachability: once a request finds no server, a small probe asks again on its own with a growing wait, so one
// dropped request never leaves the app offline until a restart (nothing else asks while the app thinks it's offline).

/**
 * Waits between probes while offline: quick at first, then every 10 s for as long as it takes, like the desktop app's
 * own check (src-tauri/src/connectivity.rs asks every 10 s). It used to grow to once a minute, so after a few
 * minutes offline the app could still say Offline for up to a minute after the signal came back (Sam, Dec 12).
 */
export const PROBE_DELAYS_MS = [1000, 2000, 4000, 8000, 10000]
/** A probe that hasn't answered by then counts as no answer, even if the request itself never settles. */
export const PROBE_TIMEOUT_MS = 8000

/**
 * Settles with the request or rejects after `ms`, whichever comes first. The request is also aborted, but a phone's
 * network stack can leave a request hanging after the signal drops; this never waits on it.
 */
export function within<T>(work: Promise<T>, ms: number, controller?: AbortController): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller?.abort()
      reject(new Error('No answer in time'))
    }, ms)
    ;(timer as { unref?: () => void }).unref?.()
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

let lastReach = true
onReach((ok) => {
  lastReach = ok
})
/** Whether the last word from the network was that the server answers. */
function isOnlineNow() {
  return lastReach
}

/** Whether the probe is set up (a signed-in server; the sample has none). */
export function canProbe() {
  return probeUrl !== undefined
}
let probeUrl: string | undefined
let probeTimer: ReturnType<typeof setTimeout> | undefined
let probeAttempt = 0
let probing: Promise<boolean> | undefined

/** Where the probe asks (the sync worker's /health); unset = no probing (the sample has no server). */
export function setProbeUrl(url: string | undefined) {
  const changed = url !== probeUrl
  probeUrl = url
  if (!url) stopProbing()
  // Another server: "no answer" was about the last one. Without this, signing in to the sample (no /health to ask)
  // after a server went unreachable stayed offline for good
  if (changed && !lastReach) reached(true)
}

function stopProbing() {
  if (probeTimer !== undefined) clearTimeout(probeTimer)
  probeTimer = undefined
  probeAttempt = 0
}

function startProbing() {
  if (probeTimer !== undefined || !probeUrl) return
  const delay = PROBE_DELAYS_MS[Math.min(probeAttempt, PROBE_DELAYS_MS.length - 1)]!
  probeAttempt += 1
  probeTimer = setTimeout(() => {
    probeTimer = undefined
    void checkConnection()
  }, delay)
  ;(probeTimer as { unref?: () => void }).unref?.()
}

/**
 * Asks the server once, now (Retry, and the probe's own rounds). Any answer at all, even an error status, means the
 * server is reachable; no answer keeps the probe going. Resolves to whether it answered.
 */
export function checkConnection(): Promise<boolean> {
  if (!probeUrl) return Promise.resolve(false)
  if (probing) return probing
  const url = probeUrl
  probing = (async () => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined
    try {
      // Ask for a fresh answer: a cached /health must never say the server is there
      await within(fetcher(url, { method: 'GET', headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' }, signal: controller?.signal }), PROBE_TIMEOUT_MS, controller)
      reached(true)
      return true
    } catch {
      if (probeTimer !== undefined) clearTimeout(probeTimer)
      probeTimer = undefined
      reached(false)
      return false
    } finally {
      probing = undefined
    }
  })()
  return probing
}

/**
 * The Live chip's Ping: how long the sync server's /health takes to answer now, in ms; undefined with no server (the
 * sample) or no answer. A real answer also counts as being back online.
 */
export async function measurePing(): Promise<number | undefined> {
  if (!probeUrl) return undefined
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined
  const started = Date.now()
  try {
    await within(fetcher(probeUrl, { method: 'GET', headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' }, signal: controller?.signal }), PROBE_TIMEOUT_MS, controller)
    reached(true)
    return Date.now() - started
  } catch {
    reached(false)
    return undefined
  }
}

export async function request<T>(url: string, o: RequestOptions = {}): Promise<{ status: number; data: T; etag?: string | null }> {
  const method = o.method ?? 'GET'
  const retries = o.retries ?? (method === 'GET' ? 2 : 0)
  const headers: Record<string, string> = { Accept: 'application/json', ...o.headers }
  if (o.token) headers.Authorization = `Bearer ${o.token}`
  let body: string | Uint8Array | undefined
  if (o.rawBody !== undefined) body = o.rawBody
  else if (o.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(o.body)
  }
  let last: ServerError | undefined
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await pause(600 * 2 ** (attempt - 1))
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined
    const limit = o.timeoutMs ?? 20_000
    const timer = setTimeout(() => controller?.abort(), limit)
    try {
      const res = await within(fetcher(url, { method, headers, body, signal: controller?.signal }), limit, controller)
      const text = await within(res.text(), limit, controller)
      clearTimeout(timer)
      reached(true)
      if (res.status === 304) return { status: 304, data: undefined as T, etag: res.headers.get('etag') }
      let data: unknown = undefined
      try {
        data = text ? JSON.parse(text) : undefined
      } catch {
        data = text
      }
      if (res.ok) return { status: res.status, data: data as T, etag: res.headers.get('etag') }
      const message = messageOf(data) ?? `The server answered ${res.status}.`
      if (res.status === 401) throw new ServerError(message, 'auth', 401)
      if (res.status >= 500 || res.status === 429) {
        last = new ServerError(message, 'failed', res.status)
        continue
      }
      throw new ServerError(message, 'refused', res.status)
    } catch (e) {
      clearTimeout(timer)
      if (e instanceof ServerError) {
        if (e.kind === 'failed') {
          last = e
          continue
        }
        throw e
      }
      // No answer: offline only if the server's /health doesn't answer either. When it does, this one request is
      // slow or broken (worth another try), not the connection.
      await noAnswer()
      last = isOnlineNow() ? new ServerError('The server didn’t answer in time.', 'failed') : new ServerError('No connection to the server.', 'offline')
    }
  }
  throw last ?? new ServerError('No connection to the server.', 'offline')
}

function messageOf(data: unknown): string | undefined {
  if (typeof data === 'string') return data.slice(0, 200) || undefined
  if (data && typeof data === 'object') {
    const d = data as { error?: unknown; detail?: unknown; message?: unknown }
    for (const v of [d.error, d.detail, d.message]) if (typeof v === 'string') return v
  }
  return undefined
}

/** Reads a JWT's claims without checking it (the server checks; the phone only needs iat/exp). */
export function jwtClaims(token: string): { iat?: number; exp?: number; sub?: string; uid?: string } {
  try {
    const part = token.split('.')[1] ?? ''
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(decodeBase64(b64)) as { iat?: number; exp?: number }
  } catch {
    return {}
  }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
function decodeBase64(s: string): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const ch of s.replace(/=+$/, '')) {
    const i = B64.indexOf(ch)
    if (i < 0) continue
    value = (value << 6) | i
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out += String.fromCharCode((value >> bits) & 0xff)
    }
  }
  try {
    return decodeURIComponent(escape(out))
  } catch {
    return out
  }
}

/** A UUIDv7 for event ids (client-made, so a retried send is recognised and never applied twice). */
export function uuidv7(now: number = Date.now()): string {
  const hex = (n: number, len: number) => n.toString(16).padStart(len, '0')
  const rand = (len: number) => Array.from({ length: len }, () => Math.floor(Math.random() * 16).toString(16)).join('')
  const ms = hex(now, 12)
  return `${ms.slice(0, 8)}-${ms.slice(8, 12)}-7${rand(3)}-${(8 + Math.floor(Math.random() * 4)).toString(16)}${rand(3)}-${rand(12)}`
}

/** A 53-bit string hash (cyrb53), for stable ids. */
export function hash53(str: string, seed: number): number {
  let h1 = 0xdeadbeef ^ seed
  let h2 = 0x41c6ce57 ^ seed
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}

/**
 * A UUIDv7 that is the same every time for the same time and seed: a waiting change keeps its event ids across
 * every retry round (the seed names the change and the event), so a send whose answer was lost is recognised by the
 * server as the same events, never applied twice. A different change has a different seed, so different ids.
 */
export function stableId(ms: number, seed: string): string {
  const a = hash53(seed, 1).toString(16).padStart(14, '0')
  const b = hash53(seed, 2).toString(16).padStart(14, '0')
  const t = Math.max(0, Math.floor(ms)).toString(16).padStart(12, '0').slice(-12)
  const variant = (8 + (parseInt(a.slice(-1), 16) % 4)).toString(16)
  return `${t.slice(0, 8)}-${t.slice(8, 12)}-7${a.slice(0, 3)}-${variant}${a.slice(3, 6)}-${b.slice(0, 12)}`
}
