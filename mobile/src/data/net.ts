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
}

export type Fetcher = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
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

/** Sends a file on the phone as a request body (native/audio.ts on a phone; tests pass their own). Status 0 = no answer. */
export type FileUploader = (url: string, path: string, contentType: string, authorization: string) => Promise<{ status: number; body: string }>
let fileUploader: FileUploader = async () => ({ status: 0, body: 'Sending files isn’t set up here' })
export function setFileUploader(f: FileUploader) {
  fileUploader = f
}

/**
 * PUTs a file from the phone, with the same rules as request(): no answer means offline (and the app hears it), a
 * 401 is 'auth', a 5xx or 429 is 'failed' (worth trying again), anything else is 'refused'.
 */
export async function uploadFileTo(url: string, path: string, contentType: string, token: string): Promise<void> {
  const r = await fileUploader(url, path, contentType, `Bearer ${token}`)
  if (r.status === 0) {
    reached(false)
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
  for (const l of reachListeners) l(ok)
}

export async function request<T>(url: string, o: RequestOptions = {}): Promise<{ status: number; data: T; etag?: string | null }> {
  const method = o.method ?? 'GET'
  const retries = o.retries ?? (method === 'GET' ? 2 : 0)
  const headers: Record<string, string> = { Accept: 'application/json', ...o.headers }
  if (o.token) headers.Authorization = `Bearer ${o.token}`
  let body: string | undefined
  if (o.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(o.body)
  }
  let last: ServerError | undefined
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await pause(600 * 2 ** (attempt - 1))
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined
    const timer = setTimeout(() => controller?.abort(), o.timeoutMs ?? 20_000)
    try {
      const res = await fetcher(url, { method, headers, body, signal: controller?.signal })
      const text = await res.text()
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
      reached(false)
      last = new ServerError('No connection to the server.', 'offline')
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
