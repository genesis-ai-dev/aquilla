// "Offline: your work is saved on this phone" with full signal (Sam, Dec 14, public build 263481329 on the dev
// server). The likely cause was "Pretend to be offline", one row under Data saver on You, turned on by a mis-tap:
// it lasts across restarts and its strip looked exactly like real offline. Builds for other people no longer have
// the switch, and drop a stored "on" at start; test builds show it in its own strip with Turn off. Also proved here:
// a cold start whose first requests fail still comes back online by itself, and Home's lists refresh then.

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { PRETEND_OFFLINE_KEY, SessionStore } from '../src/state/session'
import { PRETEND_OFFLINE_SWITCH } from '../src/state/testBuild'
import { checkConnection, setFetcher, setProbeUrl, type Fetcher } from '../src/data/net'
import { MemoryStorage } from '../src/data/storage'

const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * A phone's fetch, as React Native's behaves: while there is no network it fails after a moment with
 * "Network request failed"; it honours the abort signal; with network it answers like the dev server.
 */
function phoneFetch(isUp: () => boolean) {
  const calls: { url: string; up: boolean }[] = []
  const f: Fetcher = (url, init) =>
    new Promise((resolve, reject) => {
      const up = isUp()
      calls.push({ url, up })
      const onAbort = () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
      if (init.signal?.aborted) return onAbort()
      init.signal?.addEventListener('abort', onAbort)
      setTimeout(() => {
        init.signal?.removeEventListener('abort', onAbort)
        if (!up) return reject(new TypeError('Network request failed'))
        const [status, body] = devServer(url)
        const text = JSON.stringify(body)
        resolve({ status, ok: status >= 200 && status < 300, text: async () => text, headers: { get: () => null } })
      }, 30)
    })
  setFetcher(f)
  return calls
}

function devServer(url: string): [number, unknown] {
  if (url.endsWith('/health')) return [200, { ok: true }]
  if (url.includes('/api/v2/orgs')) return [200, { orgs: [{ id: 7, name: 'Aquilla Demo', role: { level: 3, name: 'admin' } }] }]
  if (url.includes('/api/v2/projects')) return [200, { projects: [] }]
  return [404, { error: 'not here' }]
}

/** A phone that was signed in to the dev server, with lists last read 19 minutes ago. */
function storedSession() {
  const storage = new MemoryStorage()
  storage.set(
    'aquilla.session.v1',
    JSON.stringify({
      session: { account: { id: '1', username: 'sam', email: '', name: 'Sam' }, token: 'jwt', server: 'https://id.test', syncBase: 'https://sync.test' },
      orgs: [{ id: '7', name: 'Aquilla Demo', role: 'admin' }],
      orgId: '7',
      listsAt: Date.now() - 19 * 60_000,
    }),
  )
  return storage
}

/** The network module keeps its state between tests: start each from "the last request reached the server". */
async function freshNetwork() {
  setFetcher(async () => ({ status: 200, ok: true, text: async () => '{}', headers: { get: () => null } }))
  setProbeUrl('https://sync.test/health')
  await checkConnection()
}

describe('Pretend to be offline: only in test builds', () => {
  test('the committed build has no switch: it can’t be turned on, and a stored “on” is dropped at start', async () => {
    expect(PRETEND_OFFLINE_SWITCH).toBe(false)
    await freshNetwork()
    const storage = storedSession()
    // An older build (263481329) left it on
    storage.set(PRETEND_OFFLINE_KEY, '1')
    const session = new SessionStore(storage)
    expect(session.pretendAllowed).toBe(false)
    session.restorePretendOffline()
    expect(session.pretendOffline).toBe(false)
    expect(storage.get(PRETEND_OFFLINE_KEY)).toBeUndefined()
    expect(session.canReach).toBe(true)
    // Nothing in the app can turn it on in this build
    session.setPretendOffline(true)
    expect(session.pretendOffline).toBe(false)
    expect(session.canReach).toBe(true)
  })

  test('a test build keeps it across a restart, and turning it off goes back online', async () => {
    await freshNetwork()
    const storage = storedSession()
    storage.set(PRETEND_OFFLINE_KEY, '1')
    const session = new SessionStore(storage)
    session.pretendAllowed = true
    session.restorePretendOffline()
    expect(session.pretendOffline).toBe(true)
    expect(session.canReach).toBe(false)
    phoneFetch(() => true)
    session.setPretendOffline(false)
    expect(session.canReach).toBe(true)
    await wait(300)
  })

  // Reads the NitroUI screens' source; comes back when that screen is ported to Expo (stage 2).
  test.todo('both switches show only when the build allows them', () => {
    const tabs = src('screens/frame/TabsScreen.tsx')
    expect(tabs).toContain("session.pretendAllowed ? row('cloud-off', 'Pretend to be offline'")
    const prefs = src('screens/settings/PreferencesScreen.tsx')
    expect(prefs).toMatch(/session\.pretendAllowed\s*\?\s*\[\{ label: 'Pretend there is no signal'/)
    const state = src('app/state.tsx')
    expect(state).toContain('session.restorePretendOffline()')
    expect(state).not.toContain("storage.get(PRETEND_OFFLINE_KEY) === '1'")
  })

  // Reads the NitroUI screens' source; comes back when that screen is ported to Expo (stage 2).
  test.todo('its strip is its own: not the amber offline strip, says so, and a tap turns it off', () => {
    const frame = src('ui/frame.tsx')
    const strip = frame.slice(frame.indexOf('export function OfflineStrip'), frame.indexOf('export function Page'))
    const pretend = strip.slice(strip.indexOf('if (session.pretendOffline)'), strip.indexOf('if (session.canReach)'))
    expect(pretend).toContain('onPress={() => session.setPretendOffline(false)}')
    expect(pretend).toContain('PRETEND_STRIP_WORDS')
    expect(pretend).not.toContain('amber')
    expect(frame).toContain("['Pretending to be offline ·', 'Turn off']")
    // The pretend strip comes before the real one, so pretending never shows the real offline words
    expect(strip.indexOf('if (session.pretendOffline)')).toBeLessThan(strip.indexOf('Offline: your work is saved on this phone'))
  })
})

describe('a cold start whose first requests fail', () => {
  test('comes back online by itself once /health answers, and Home’s lists refresh then without a tap', async () => {
    await freshNetwork()
    // The phone's network isn't there yet for the first 4 s (just unlocked, the radio waking): every request,
    // /health too, fails
    const started = Date.now()
    const calls = phoneFetch(() => Date.now() - started > 4000)
    const session = new SessionStore(storedSession())
    session.restorePretendOffline()
    const before = session.listsAt!
    // What createApp does at start while signed in
    await session.refresh()
    expect(calls.some((c) => !c.up && c.url.endsWith('/health'))).toBe(true)
    expect(session.isOnline).toBe(false)
    expect(session.listsAt).toBe(before)
    // Nobody taps anything: the probe finds the server, and the lists are read again
    const until = Date.now() + 12_000
    while (Date.now() < until && !(session.isOnline && session.listsAt! > before)) await wait(100)
    expect(session.isOnline).toBe(true)
    expect(session.canReach).toBe(true)
    expect(session.listsAt!).toBeGreaterThan(before)
    expect(calls.some((c) => c.up && c.url.includes('/api/v2/orgs'))).toBe(true)
    // Settled: nothing keeps it offline afterwards
    await wait(200)
    expect(session.isOnline).toBe(true)
  }, 20_000)

  test('a refresh still running when the connection returns ends with fresh lists', async () => {
    await freshNetwork()
    let up = false
    phoneFetch(() => up)
    const session = new SessionStore(storedSession())
    const before = session.listsAt!
    // Offline first
    await session.refresh()
    expect(session.isOnline).toBe(false)
    // A refresh that is still failing when the network returns
    up = false
    const round = session.refresh()
    await wait(10)
    up = true
    await round
    const until = Date.now() + 12_000
    while (Date.now() < until && !(session.isOnline && session.listsAt! > before && !session.isRefreshing)) await wait(100)
    expect(session.isOnline).toBe(true)
    expect(session.listsAt!).toBeGreaterThan(before)
  }, 20_000)
})
