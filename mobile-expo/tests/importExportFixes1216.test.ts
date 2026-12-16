// Review fixes of Dec 16 (imports, export, project setup): the phone calls the server the way the website does.

import { afterEach, describe, expect, test } from 'bun:test'
import { HttpServer } from '../src/data/httpServer'
import { setFetcher } from '../src/data/net'

const ID = 'http://identity.test'
const SYNC = 'http://sync.test'
type Call = { url: string; method: string; headers: Record<string, string>; body?: string }
/** Answers by URL: the sync token, then whatever `answer` says for the rest. */
function net(answer: (c: Call) => { status?: number; data?: unknown; text?: string } = () => ({})) {
  const calls: Call[] = []
  setFetcher(async (url, init) => {
    const c = { url, method: init.method, headers: init.headers, body: init.body }
    calls.push(c)
    if (url.endsWith('/api/v2/sync-token')) return { status: 200, ok: true, text: async () => JSON.stringify({ token: 'st', expiresIn: 3600 }), headers: { get: () => null } }
    const a = answer(c)
    const status = a.status ?? 200
    return { status, ok: status < 300, text: async () => a.text ?? JSON.stringify(a.data ?? {}), headers: { get: () => null } }
  })
  return calls
}
afterEach(() => setFetcher((url, init) => fetch(url, init) as never))
function server() {
  const s = new HttpServer(ID, SYNC, 'Test')
  s.resume({ account: { id: '1', username: 'ana', email: '', name: 'Ana' }, token: 'jwt', server: ID })
  return s
}

describe('USFM, as uploaded, writes the file’s own translation language (#14)', () => {
  test('the lane goes in ?lane=', async () => {
    const calls = net(() => ({ text: '\\id GEN' }))
    await server().exportSourceFile('p', 'f', { validatedOnly: false, lane: 'quy' })
    const get = calls.find((c) => c.url.includes('/files/f/source'))!
    expect(new URL(get.url).searchParams.get('lane')).toBe('quy')
  })
  test('no lane known: no ?lane= (the default lane, as before)', async () => {
    const calls = net(() => ({ text: '\\id GEN' }))
    await server().exportSourceFile('p', 'f', { validatedOnly: true })
    const get = calls.find((c) => c.url.includes('/files/f/source'))!
    expect(new URL(get.url).searchParams.has('lane')).toBe(false)
  })
})
