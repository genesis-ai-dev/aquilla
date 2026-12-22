// A file's recorded timebase correction (file.timebase.set, Sam Dec 11): the
// 24-against-23.976 fix, kept at files.meta.aquillaImport.audioVtt.timebase
// where "Import an audio VTT" records it, written by the live handler and the
// rebuild through one SQL builder, and read back on the files route.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { authorize } from '../events/authorize'
import { dispatchEvent } from '../events/dispatch'
import { buildEventProjectionStmts, isChainMutatingKind, type PersistedEvent } from '../events/event-projection'
import { handleFilesReadRequest } from '../events/files-read-route'
import { REQUIRED_ROLE } from '../events/role-policy'
import { isLockedTimingEvent } from '../events/timing-authority'
import type { RawEvent } from '../events/types'
import { makeTestToken } from './helpers/auth'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'

const SECRET = 'file-timebase-secret'
const P = 'proj-timebase'
const TB = { fromFps: '24', toFps: '23.976', scale: 1.001 }
let t: TestDb

beforeAll(async () => {
  t = await makeTestDb({ files: [{ id: 'dub', project_id: P, role: 'source' }] })
})
afterAll(async () => { await t?.pg.close() })
beforeEach(async () => {
  await t.pg.query(`UPDATE files SET meta = '{}' WHERE project_id = '${P}'`)
})

const token = (role = 400) => makeTestToken(SECRET, { projectId: P, fileId: 'dub', role, username: 'alice', userId: 1 })

async function timebaseOf(): Promise<unknown> {
  const res = await handleFilesReadRequest(
    new Request(`https://worker/api/v1/projects/${P}/files/dub`, { headers: { Authorization: `Bearer ${await token(100)}` } }),
    { AQUILLA_PG: t.db, SYNC_SECRET_KEY: SECRET },
  )
  return ((await res?.json()) as { file?: { audioVttTimebase?: unknown } }).file?.audioVttTimebase
}

async function metaOf(): Promise<Record<string, unknown>> {
  const [row] = await t.pg.query<{ meta: string | null }>(`SELECT meta FROM files WHERE id = 'dub'`).then((r) => r.rows)
  return JSON.parse(row.meta ?? '{}')
}

let seq = 0
function raw(timebase: unknown): RawEvent<'file.timebase.set'> {
  seq += 1
  return {
    id: `evt-00000000-0000-7000-0000-${String(seq).padStart(12, '0')}`,
    schemaVersion: 1, kind: 'file.timebase.set', projectId: P, fileId: 'dub', parentId: null,
    author: 'alice', payload: { timebase }, clientTs: seq,
  } as unknown as RawEvent<'file.timebase.set'>
}

async function send(timebase: unknown, role = 400) {
  const authed = await authorize(await token(role), raw(timebase), SECRET)
  if (!authed.ok) return { ok: false as const }
  const out = dispatchEvent(t.db, authed.event, 1, { serverSeq: seq } as Parameters<typeof dispatchEvent>[3])
  if (!out.ok) return { ok: false as const }
  for (const st of out.result.stmts) await st.run()
  return { ok: true as const }
}

async function replay(timebase: unknown) {
  const ev = raw(timebase)
  const stmts: Parameters<typeof buildEventProjectionStmts>[2] = []
  buildEventProjectionStmts(t.db, { ...ev, cellId: null, serverTs: ev.clientTs } as unknown as PersistedEvent, stmts)
  for (const st of stmts) await st.run()
}

describe('file.timebase.set', () => {
  it('has the floor of a line retime, rises with the timing lock, and touches no chain', () => {
    expect(REQUIRED_ROLE['file.timebase.set']).toBe(REQUIRED_ROLE['cell.retime'])
    expect(isLockedTimingEvent('file.timebase.set', { timebase: TB })).toBe(true)
    expect(isChainMutatingKind('file.timebase.set')).toBe(false)
  })

  it('records the correction where the import does, keeps the rest of the record, and removes it', async () => {
    await t.pg.query(`UPDATE files SET meta = '{"timingMode":"dubbing","aquillaImport":{"version":1,"audioVtt":{"cueCount":548}}}' WHERE id = 'dub'`)
    expect(await timebaseOf()).toBeNull()
    expect((await send(TB)).ok).toBe(true)
    expect(await timebaseOf()).toEqual(TB)
    expect(await metaOf()).toEqual({
      timingMode: 'dubbing',
      aquillaImport: { version: 1, audioVtt: { cueCount: 548, timebase: TB } },
    })
    expect((await send(null)).ok).toBe(true)
    expect(await timebaseOf()).toBeNull()
    expect(await metaOf()).toEqual({ timingMode: 'dubbing', aquillaImport: { version: 1, audioVtt: { cueCount: 548 } } })
  })

  it('starts the record on a file that has none', async () => {
    await send({ scale: 1.001 })
    expect(await metaOf()).toEqual({ aquillaImport: { audioVtt: { timebase: { scale: 1.001 } } } })
  })

  it('starts afresh on meta that is not an object', async () => {
    await t.pg.query(`UPDATE files SET meta = 'null' WHERE id = 'dub'`)
    await send(null)
    expect(await metaOf()).toEqual({})
    await t.pg.query(`UPDATE files SET meta = '[]' WHERE id = 'dub'`)
    await send(TB)
    expect(await metaOf()).toEqual({ aquillaImport: { audioVtt: { timebase: TB } } })
  })

  it('replays to what the live path wrote, and never throws on a bad value', async () => {
    await replay(TB)
    expect(await timebaseOf()).toEqual(TB)
    await replay({ scale: 'fast' })
    expect(await timebaseOf()).toBeNull()
  })

  it('refuses a bad scale and a role that may not move line times', async () => {
    await expect(send({ scale: -1 })).rejects.toThrow(/positive scale/)
    expect((await send(TB, 100)).ok).toBe(false)
    expect(await timebaseOf()).toBeNull()
  })
})
