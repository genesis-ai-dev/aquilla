import { URL } from 'node:url'
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { handleEventsWriteRequest } from '../events/route'
import { makeTestDb } from './helpers/pg-test-db'
import { makeTestToken } from './helpers/auth'

vi.mock('partyserver', () => ({
  getServerByName: vi.fn().mockResolvedValue({
    fetch: vi.fn().mockResolvedValue(new Response('{}')),
  }),
}))

const secret = 'desktop-replay-test'
const scope = { projectId: 'proj1', fileId: 'file1', username: 'translator@example.test' }
const dir = new URL('../../../src/lib/offline/__fixtures__/', import.meta.url)
const samples = readdirSync(dir).filter(name => /^eventlog-gen\d+\.json$/.test(name))
const generation = (name: string) => {
  const file = new URL(name, dir)
  const data = JSON.parse(readFileSync(file, 'utf8'))
  const row = data.events.find((event: { args: { id?: string } }) => event.args.id === 'q2').args
  return { id: row.id, schemaVersion: row.schemaVersion, projectId: row.projectId,
    fileId: row.fileId, cellId: row.cellId, kind: row.kind, parentId: row.parentId,
    author: row.author, clientTs: Date.parse(row.clientTs), payload: row.payload }
}

async function service() {
  const { db, snapshot } = await makeTestDb()
  const token = await makeTestToken(secret, scope)
  const send = async (event: unknown, auth = token) => {
    const request = new Request('https://worker/events', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth },
      body: JSON.stringify({ events: [event] }),
    })
    const response = await handleEventsWriteRequest(request, { AQUILLA_PG: db, SYNC_SECRET_KEY: secret })
    if (!response) throw new Error('events route missing')
    return { status: response.status, body: await response.json() as { accepted?: { id: string }[] } }
  }
  return { send, snapshot }
}

describe('historical desktop edits on migrated Postgres', () => {
  it.each(samples)('preserves the supported wire fields and applies a retry once for %s', async name => {
    const { send, snapshot } = await service()
    const row = generation(name)
    // The fixture generator used synthetic text/html. Released v0.2.0–v0.2.5
    // writers declare value/valueHtml. Model that shape only in this test.
    const event = { ...row, payload: { value: row.payload.text, valueHtml: row.payload.html } }
    const first = await send(event)
    expect(first.body.accepted).toContainEqual(expect.objectContaining({ id: row.id }))
    const retry = await send(event)
    expect(retry.body.accepted).toContainEqual(expect.objectContaining({ id: row.id }))
    const tables = await snapshot()
    expect(tables.events).toHaveLength(1)
    expect(tables.cells).toHaveLength(1)
    expect(tables.cells[0]).toMatchObject({
      event_id: row.id, value: row.payload.text, project_id: row.projectId, file_id: row.fileId, cell_id: row.cellId,
    })
  })

  it('does not apply an edit under an unrelated project token', async () => {
    const { send, snapshot } = await service()
    const row = generation('eventlog-gen7.json')
    const wrong = await makeTestToken(secret, { ...scope, projectId: 'another' })
    const result = await send({ ...row, payload: { value: row.payload.text } }, wrong)
    expect(result.body.accepted ?? []).toHaveLength(0)
    expect((await snapshot()).events).toHaveLength(0)
  })
})
