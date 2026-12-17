// A project's languages and source link from the phone (src/data/projectSetup.ts): the website's identity endpoints.

import { afterEach, describe, expect, test } from 'bun:test'
import { HttpServer } from '../src/data/httpServer'
import { setFetcher } from '../src/data/net'
import { addLane, changeLane, grantCandidates, lanes, linkableLanes, linkSource, unlinkSource } from '../src/data/projectSetup'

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
    expect(calls[0]).toEqual({ url: `${ID}/api/v2/projects/p/lanes`, method: 'POST', body: { name: 'Aymara', language: 'Aymara', delivers: 'text' } })
    net(409, { error: 'duplicate' })
    expect(addLane(server(), 'p', 'Aymara')).rejects.toThrow('already in this project')
  })
})

describe('a new language: what it delivers and who else gets it (#17)', () => {
  test('sends the chosen delivers and the ticked people and teams', async () => {
    const calls = net()
    await addLane(server(), 'p', 'Aymara', { delivers: 'text_and_audio', grants: { userIds: [7], teamIds: [] } })
    expect(calls[0]!.body).toEqual({ name: 'Aymara', language: 'Aymara', delivers: 'text_and_audio', grants: { userIds: [7], teamIds: [] } })
  })
  test('nobody ticked sends no grants (only Maintainers and up get it, as on the website)', async () => {
    const calls = net()
    await addLane(server(), 'p', 'Aymara', { delivers: 'audio', grants: { userIds: [], teamIds: [] } })
    expect(calls[0]!.body).toEqual({ name: 'Aymara', language: 'Aymara', delivers: 'audio' })
  })
  test('candidates come from the grant-candidates read; a refused read offers nobody', async () => {
    const calls = net(200, { people: [{ userId: 7, username: 'bo', displayName: null }], teams: [{ groupId: 3, name: 'Readers' }] })
    expect(await grantCandidates(server(), 'p')).toEqual({ people: [{ userId: 7, username: 'bo', displayName: null }], teams: [{ groupId: 3, name: 'Readers' }] })
    expect(calls[0]!.url).toBe(`${ID}/api/v2/projects/p/lanes/grant-candidates`)
    net(403, { error: 'no' })
    expect(await grantCandidates(server(), 'p')).toEqual({ people: [], teams: [] })
  })
})

describe('source link', () => {
  test('linking its translation names the lane (#18)', async () => {
    const calls = net()
    await linkSource(server(), 'p', 'up', 'target', 'lane-2')
    expect(calls[0]!.body).toEqual({ sourceProjectId: 'up', mode: 'live', consumes: 'target', laneId: 'lane-2' })
  })
  test('the lanes a link may follow: its active translation languages', async () => {
    net(200, { lanes: [
      { id: 's', role: 'source', language: 'English' },
      { id: 'a', role: 'target', language: 'Quechua' },
      { id: 'b', role: 'target', language: 'Aymara', archivedAt: '2026-01-01' },
      { id: 'c', role: 'target', language: 'Spanish' },
    ] })
    expect((await linkableLanes(server(), 'up')).map((l) => l.id)).toEqual(['a', 'c'])
  })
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
