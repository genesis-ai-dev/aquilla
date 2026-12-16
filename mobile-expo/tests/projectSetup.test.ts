// A project's languages and source link from the phone (src/data/projectSetup.ts): the website's identity endpoints.

import { afterEach, describe, expect, test } from 'bun:test'
import { HttpServer } from '../src/data/httpServer'
import { setFetcher } from '../src/data/net'
import { addLane, changeLane, lanes, linkSource, unlinkSource } from '../src/data/projectSetup'

const ID = 'http://identity.test'
type Call = { url: string; method: string; body?: unknown }
function net(status = 200, data: unknown = {}) {
  const calls: Call[] = []
  setFetcher(async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined })
    return { status, ok: status < 300, text: async () => JSON.stringify(data), headers: { get: () => null } }
  })
  return calls
}
afterEach(() => setFetcher((url, init) => fetch(url, init) as never))
function server() {
  const s = new HttpServer(ID, 'http://sync.test', 'Test')
  s.resume({ account: { id: '1', username: 'ana', email: '', name: 'Ana' }, token: 'jwt', server: ID })
  return s
}

describe('languages', () => {
  test('read from the settings answer’s lanes', async () => {
    net(200, { settings: {}, version: 1, lanes: [{ id: 'l1', role: 'target', language: 'Quechua', name: 'Quechua', archivedAt: null }] })
    expect(await lanes(server(), 'p')).toEqual([{ id: 'l1', role: 'target', language: 'Quechua', name: 'Quechua', archived: false }])
  })
  test('change is a PATCH of the lane; the name follows when it was the language', async () => {
    const calls = net()
    await changeLane(server(), 'p', { id: 'l1', role: 'target', language: 'Quechua', name: 'Quechua', archived: false }, 'Aymara')
    expect(calls[0]).toEqual({ url: `${ID}/api/v2/projects/p/lanes/l1`, method: 'PATCH', body: { language: 'Aymara', name: 'Aymara' } })
  })
  test('add is a POST; a duplicate says so in words', async () => {
    const calls = net()
    await addLane(server(), 'p', 'Aymara')
    expect(calls[0]).toEqual({ url: `${ID}/api/v2/projects/p/lanes`, method: 'POST', body: { name: 'Aymara', language: 'Aymara' } })
    net(409, { error: 'duplicate' })
    expect(addLane(server(), 'p', 'Aymara')).rejects.toThrow('already in this project')
  })
})

describe('source link', () => {
  test('a live link to the whole project, reading its source or its translation', async () => {
    const calls = net()
    await linkSource(server(), 'p', 'up', 'target')
    expect(calls[0]).toEqual({ url: `${ID}/api/v2/projects/p/link-source`, method: 'POST', body: { sourceProjectId: 'up', mode: 'live', consumes: 'target' } })
  })
  test('never its own source; unlinking an unlinked project is fine', async () => {
    expect(linkSource(server(), 'p', 'p', 'source')).rejects.toThrow('own source')
    net(409, { error: 'not linked' })
    await unlinkSource(server(), 'p')
  })
})
