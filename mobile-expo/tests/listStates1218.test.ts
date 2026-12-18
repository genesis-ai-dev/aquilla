// Home's lists after being offline (phone-round2 evidence sheet, Dec 18, q308-blank): back online, while the lists
// were being asked for again, Projects stood blank for about 90 s and "Assigned to you" said "didn't load". A round
// cut short by no connection is not a failed load: the next round shows skeletons ('loading'), and only a round that
// reached a failing server makes them 'failed', with the card's plain words instead of the server's own.

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { checkConnection, setFetcher, setProbeUrl, type Fetcher } from '../src/data/net'
import { MemoryStorage } from '../src/data/storage'
import { ServerError } from '../src/data/server'
import { LIST_FAILED_LINE, listFailedLine, SessionStore } from '../src/state/session'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')

type Mode = 'down' | 'hang' | 'broken'

/** A phone's fetch against a server that is unreachable, holding every list request, or failing them with a 500. */
function phoneFetch(net: { mode: Mode }) {
  const held: (() => void)[] = []
  const f: Fetcher = (url) =>
    new Promise((resolve, reject) => {
      const answer = (status: number, body: unknown) => {
        const text = JSON.stringify(body)
        resolve({ status, ok: status >= 200 && status < 300, text: async () => text, headers: { get: () => null } })
      }
      const settle = () => {
        if (net.mode === 'down') return reject(new TypeError('Network request failed'))
        if (url.endsWith('/health')) return answer(200, { ok: true })
        answer(500, { error: 'Internal server error' })
      }
      setTimeout(() => {
        if (net.mode === 'hang' && !url.endsWith('/health')) held.push(settle)
        else settle()
      }, 20)
    })
  setFetcher(f)
  return { release: () => held.splice(0).forEach((go) => go()) }
}

/** Signed in to the dev server for the first time: no list has come from the server yet. */
function newAccount() {
  const storage = new MemoryStorage()
  storage.set(
    'aquilla.session.v1',
    JSON.stringify({
      session: { account: { id: '2', username: 'bob', email: '', name: 'Bob' }, token: 'jwt', server: 'https://id.test', syncBase: 'https://sync.test' },
      orgs: [],
      projects: [],
      listMarks: 1,
    }),
  )
  return storage
}

async function until(ok: () => boolean, ms = 12_000) {
  const end = Date.now() + ms
  while (Date.now() < end && !ok()) await wait(50)
  expect(ok()).toBe(true)
}

describe('Home’s lists after being offline', () => {
  test('offline, then asking again: skeletons, not "didn’t load"; a failing server: the failed card in plain words', async () => {
    setFetcher(async () => ({ status: 200, ok: true, text: async () => '{}', headers: { get: () => null } }))
    setProbeUrl('https://sync.test/health')
    await checkConnection()
    const net = { mode: 'down' as Mode }
    const server = phoneFetch(net)
    const session = new SessionStore(newAccount())

    // Airplane mode: the first round finds no connection
    await session.refresh()
    expect(session.isOnline).toBe(false)
    expect(session.listsState).toBe('offline')
    expect(session.assignmentsState).toBe('offline')
    expect(session.listError).toBeUndefined()

    // Back online, the server slow to answer: the app asks again by itself, and the lists show as loading
    net.mode = 'hang'
    await until(() => session.isOnline && session.isRefreshing)
    expect(session.listsState).toBe('loading')
    expect(session.assignmentsState).toBe('loading')
    expect(session.noticesState).toBe('loading')

    // The server fails: the round ends 'failed', and the card says so in plain words, never the server's own
    net.mode = 'broken'
    server.release()
    await until(() => !session.isRefreshing)
    expect(session.listsState).toBe('failed')
    expect(session.listError).toBe(LIST_FAILED_LINE)
    expect(session.listError).not.toContain('Internal')

    setProbeUrl(undefined)
    setFetcher((url, init) => fetch(url, init) as never)
  }, 30_000)

  test('the card’s line: a server that never answered, or one that failed; no detail from the server', () => {
    expect(listFailedLine(new ServerError('Internal server error', 'failed', 500))).toBe('Something went wrong on the server.')
    expect(listFailedLine(new ServerError('relation "x" does not exist', 'refused', 400))).toBe('Something went wrong on the server.')
    expect(listFailedLine(new Error('boom'))).toBe('Something went wrong on the server.')
    expect(listFailedLine(new ServerError('The server didn’t answer in time.', 'failed'))).toBe('The server didn’t answer in time.')
  })

  test('Home shows the failed card whenever the lists failed online, so Projects is never blank', () => {
    const home = src('app/(tabs)/index.tsx')
    expect(home).toContain("session.canReach && (session.listError || session.listsState === 'failed')")
    expect(home).toContain('session.listError ?? LIST_FAILED_LINE')
  })
})

describe('Assign work draws its form from the first open', () => {
  const sheet = src('components/manage/AssignSheet.tsx')
  test('the form shows while the organization’s floor is still being asked; Assign waits for it', () => {
    expect(sheet).toContain('const showForm = leadRole && (floorLevel === undefined || lead)')
    expect(sheet).not.toContain('Checking who hands out work here')
    expect(sheet).toMatch(/const ready = !!project && lead &&/)
  })
  test('the people and languages are asked alongside the floor, not cached empty before it', () => {
    expect(sheet).toContain('`assign-people:${pid ?? \'\'}:${leadRole ? \'lead\' : \'-\'}`')
    expect(sheet).toContain('pid && leadRole ? session.server.admin.members(pid)')
    expect(sheet).toContain('pid && leadRole ? session.server.manage.lanes(pid)')
  })
})
