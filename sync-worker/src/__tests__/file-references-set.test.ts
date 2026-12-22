// A file's added references (file.references.set): the other files of its
// project it shows beside its own lines as read-only rows. The whole list in
// files.meta.references, written by the live handler and by the rebuild
// (buildEventProjectionStmts) through one SQL builder, and read back on the
// files route.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { authorize } from '../events/authorize'
import { dispatchEvent } from '../events/dispatch'
import { buildEventProjectionStmts, isChainMutatingKind, type PersistedEvent } from '../events/event-projection'
import { handleFilesReadRequest } from '../events/files-read-route'
import { REQUIRED_ROLE } from '../events/role-policy'
import type { RawEvent } from '../events/types'
import { makeTestToken } from './helpers/auth'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'

const SECRET = 'file-references-secret'
const P = 'proj-refs'
let t: TestDb

beforeAll(async () => {
  t = await makeTestDb({
    files: [
      { id: 'dub', project_id: P, role: 'source' },
      { id: 'subs', project_id: P, role: 'source' },
      { id: 'script', project_id: P, role: 'source' },
    ],
  })
})
afterAll(async () => { await t?.pg.close() })
beforeEach(async () => {
  await t.pg.query(`UPDATE files SET meta = '{}' WHERE project_id = '${P}'`)
})

const token = (role = 500) => makeTestToken(SECRET, { projectId: P, fileId: 'dub', role, username: 'alice', userId: 1 })

async function referencesOf(fileId: string): Promise<string[] | undefined> {
  const res = await handleFilesReadRequest(
    new Request(`https://worker/api/v1/projects/${P}/files/${fileId}`, { headers: { Authorization: `Bearer ${await token(100)}` } }),
    { AQUILLA_PG: t.db, SYNC_SECRET_KEY: SECRET },
  )
  return ((await res?.json()) as { file?: { references?: string[] } }).file?.references
}

let seq = 0
function raw(references: unknown): RawEvent<'file.references.set'> {
  seq += 1
  return {
    id: `evt-00000000-0000-7000-0000-${String(seq).padStart(12, '0')}`,
    schemaVersion: 1, kind: 'file.references.set', projectId: P, fileId: 'dub', parentId: null,
    author: 'alice', payload: { references }, clientTs: seq,
  } as unknown as RawEvent<'file.references.set'>
}

/** The live path: authorize, dispatch, run what it writes. */
async function send(references: unknown, role = 500) {
  const authed = await authorize(await token(role), raw(references), SECRET)
  if (!authed.ok) return { ok: false as const }
  const out = dispatchEvent(t.db, authed.event, 1, { serverSeq: seq } as Parameters<typeof dispatchEvent>[3])
  if (!out.ok) return { ok: false as const }
  for (const st of out.result.stmts) await st.run()
  return { ok: true as const }
}

/** The rebuild path: the same event as stored, through the projection. */
async function replay(references: unknown) {
  const ev = raw(references)
  const stmts: Parameters<typeof buildEventProjectionStmts>[2] = []
  buildEventProjectionStmts(t.db, { ...ev, cellId: null, serverTs: ev.clientTs } as unknown as PersistedEvent, stmts)
  for (const st of stmts) await st.run()
}

describe('file.references.set', () => {
  it('is a project lead write and touches no cell chain', () => {
    expect(REQUIRED_ROLE['file.references.set']).toBe(500)
    expect(isChainMutatingKind('file.references.set')).toBe(false)
  })

  it('adds, adds another, and removes, read back on the files route', async () => {
    expect(await referencesOf('dub')).toEqual([])
    await send(['subs'])
    expect(await referencesOf('dub')).toEqual(['subs'])
    await send(['subs', 'script'])
    expect(await referencesOf('dub')).toEqual(['subs', 'script'])
    await send(['script'])
    expect(await referencesOf('dub')).toEqual(['script'])
    await send([])
    expect(await referencesOf('dub')).toEqual([])
    const [row] = await t.pg.query<{ meta: string | null }>(`SELECT meta FROM files WHERE id = 'dub'`).then((r) => r.rows)
    expect(JSON.parse(row.meta ?? '{}')).not.toHaveProperty('references')
  })

  it('keeps the file\'s other settings', async () => {
    await t.pg.query(`UPDATE files SET meta = '{"timingMode":"audioFirst"}' WHERE id = 'dub'`)
    await send(['subs'])
    const [row] = await t.pg.query<{ meta: string }>(`SELECT meta FROM files WHERE id = 'dub'`).then((r) => r.rows)
    expect(JSON.parse(row.meta)).toEqual({ timingMode: 'audioFirst', references: ['subs'] })
  })

  it('replays to the same list the live path wrote', async () => {
    await replay(['subs'])
    await replay(['subs', 'script'])
    expect(await referencesOf('dub')).toEqual(['subs', 'script'])
    await replay([])
    expect(await referencesOf('dub')).toEqual([])
  })

  it('the rebuild never throws on a bad list: it keeps the file ids it can', async () => {
    await replay(['subs', 'subs', 'dub', 7, null, 'script'])
    expect(await referencesOf('dub')).toEqual(['subs', 'script'])
    await replay('not a list')
    expect(await referencesOf('dub')).toEqual([])
  })

  it('refuses a file referring to itself, a list that is not ids, and a role below project lead', async () => {
    await expect(send(['dub'])).rejects.toThrow(/itself/)
    await expect(send([7])).rejects.toThrow(/list of file ids/)
    expect((await send(['subs'], 400)).ok).toBe(false)
    expect(await referencesOf('dub')).toEqual([])
  })
})
