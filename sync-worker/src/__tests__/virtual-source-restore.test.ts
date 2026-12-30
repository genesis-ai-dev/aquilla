// AQU-2459: undoing a removal in a file whose source lives in an R2 revision
// manifest. Removing a line there cannot delete its row, because the manifest
// would bring the line back, so the row stays as a tombstone. Undo took that
// tombstone for the live line and refused with "there is no removal of this
// cell to undo".
//
// Driven through the same endpoints the editor uses, on both storages.

import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('partyserver', () => ({
  getServerByName: vi.fn().mockResolvedValue({
    fetch: vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 })),
  }),
}))

import { handleCellsReadRequest } from '../events/cells-read-route'
import { handleRevisionsRequest } from '../events/revisions-route'
import { handleEventsWriteRequest } from '../events/route'
import { findRestorableRemoval } from '../events/removed-cell-archive'
import { resetVirtualSourceCacheForTests } from '../../../db/shared/virtual-source-store'
import { makeTestToken } from './helpers/auth'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'

const SECRET = 'virtual-restore-secret'
const P = 'p-virtual-restore'
const F = '018f6b2e-1c2a-7a2e-9a0e-5c0c7a1d2b33'

let t: TestDb
let minted = 0
const eventId = () => `018f6b2e-0000-7000-8000-${String(++minted).padStart(12, '0')}`

function makeBucket() {
  const store = new Map<string, string>()
  return {
    async put(key: string, value: unknown) {
      store.set(key, typeof value === 'string' ? value : await new Response(value as BodyInit).text())
    },
    async get(key: string) {
      const text = store.get(key)
      return text === undefined
        ? null
        : { text: async () => text, arrayBuffer: async () => new TextEncoder().encode(text).buffer }
    },
    async delete() {},
  } as unknown as R2Bucket
}

async function setup(virtual: boolean) {
  resetVirtualSourceCacheForTests()
  t = await makeTestDb({
    projects: [{ id: P, name: 'Restore', created_by: 1 }],
    files: [
      { id: F, project_id: P, name: 'John', event_id: 'ev-file', meta: JSON.stringify({ parserVersion: 'builtin:usfm@1', fileType: 'usfm' }) },
    ],
  })
  await t.db.prepare(`INSERT INTO project_members (project_id, user_id, role_level) VALUES (?, 1, 600)`).bind(P).run()
  await t.db
    .prepare(`INSERT INTO project_settings (project_id, settings) VALUES (?, ?)`)
    .bind(P, JSON.stringify({ cellEditingFloor: 'project_lead' }))
    .run()
  const token = await makeTestToken(SECRET, { projectId: P, fileId: F, userId: 1, role: 600, username: 'lead' })
  const env = { SNAPSHOTS: makeBucket(), AQUILLA_PG: t.db, SYNC_SECRET_KEY: SECRET }
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }

  const imported = await handleRevisionsRequest(
    new Request(`https://x/api/v1/projects/${P}/files/${F}/revisions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        artifactSha256: '1'.repeat(64),
        stamp: 'builtin:usfm@1',
        ...(virtual ? { virtual: true } : {}),
        units: ['In the beginning', 'He was with God', 'All things were made'].map((text, i) => ({
          unitKey: `JHN 1:${i + 1}`, positional: false, text, canonicalRef: `JHN 1:${i + 1}`,
          type: 'verse', sequenceIndex: i, cellId: `v${i + 1}`,
        })),
      }),
    }),
    env,
  )
  expect(imported?.status).toBe(200)

  const source = async () => {
    const res = await handleCellsReadRequest(
      new Request(`https://x/api/v1/projects/${P}/files/${F}/cells?side=source`, { headers }),
      env,
    )
    return ((await res!.json()) as { cells: Array<{ cellId: string; value: string; eventId: string }> }).cells
  }
  const post = async (kind: string, parentId: string | null, payload: unknown, cellId = 'v2') => {
    const id = eventId()
    const res = await handleEventsWriteRequest(
      new Request('https://x/events', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          events: [{ id, schemaVersion: 1, projectId: P, fileId: F, cellId, parentId, kind, payload, clientTs: Date.now() }],
        }),
      }),
      env,
    )
    expect(res!.status).toBe(200)
    const body = (await res!.json()) as { rejected: Array<{ status: number }>; stale?: unknown[] }
    return { id, rejected: body.rejected.map((r) => r.status), stale: body.stale ?? [] }
  }
  const counts = async () => {
    const file = await t.pg.query<{ cell_count: number; filled_count: number }>(
      `SELECT cell_count, filled_count FROM files WHERE id = $1`, [F])
    const progress = await t.pg.query(
      `SELECT scope, section_key, total_count, filled_count FROM file_section_progress
        WHERE file_id = $1 AND scope IN ('file', 'section') ORDER BY scope, section_key, lane_id`, [F])
    return { file: file.rows, progress: progress.rows }
  }
  const target = async () =>
    (await t.pg.query<{ value: string }>(
      `SELECT value FROM cells WHERE file_id = $1 AND cell_id = 'v2' AND side = 'target'`, [F])).rows.map((r) => r.value)
  return { source, post, counts, target }
}

afterEach(async () => {
  await t?.close()
})

describe.each([
  ['row-stored', false],
  ['virtual', true],
] as const)('undoing a removal in a %s file', (_storage, virtual) => {
  it('brings the line back with its translation, in its place, still editable', async () => {
    const f = await setup(virtual)
    const before = await f.source()
    expect(before.map((c) => c.cellId)).toEqual(['v1', 'v2', 'v3'])
    const head = before[1].eventId
    const commit = await f.post('target.cell.commit', head, { value: 'Il était avec Dieu', sourceEventId: head })
    expect(commit.rejected).toEqual([])
    const countsBefore = await f.counts()

    const removal = await f.post('source.cell.delete', head, {})
    expect(removal.rejected).toEqual([])
    expect((await f.source()).map((c) => c.cellId)).toEqual(['v1', 'v3'])
    expect(await f.target()).toEqual([])

    const undo = await f.post('source.cell.restore', null, { deleteEventId: removal.id })
    expect(undo.rejected).toEqual([])
    expect((await f.source()).map((c) => [c.cellId, c.value])).toEqual([
      ['v1', 'In the beginning'], ['v2', 'He was with God'], ['v3', 'All things were made'],
    ])
    expect(await f.target()).toEqual(['Il était avec Dieu'])
    expect(await f.counts()).toEqual(countsBefore)

    // The line's history carries on from the edit it had before the removal.
    const edit = await f.post('source.cell.commit', head, { value: 'He was with God in the beginning' })
    expect(edit.rejected).toEqual([])
    expect(edit.stale).toEqual([])
    expect((await f.source())[1].value).toBe('He was with God in the beginning')
  })

  it('can be removed and undone again', async () => {
    const f = await setup(virtual)
    const head = (await f.source())[1].eventId
    for (let round = 0; round < 2; round++) {
      const removal = await f.post('source.cell.delete', head, {})
      expect((await f.source()).map((c) => c.cellId)).toEqual(['v1', 'v3'])
      expect((await f.post('source.cell.restore', null, { deleteEventId: removal.id })).rejected).toEqual([])
      expect((await f.source()).map((c) => c.cellId)).toEqual(['v1', 'v2', 'v3'])
    }
  })

  it('is refused while the line is there', async () => {
    const f = await setup(virtual)
    const head = (await f.source())[1].eventId
    const removal = await f.post('source.cell.delete', head, {})
    await f.post('source.cell.restore', null, { deleteEventId: removal.id })
    expect((await f.post('source.cell.restore', null, { deleteEventId: removal.id })).rejected).toEqual([422])
  })
})

// A linked project's mirror tombstones a line its upstream removed. That is the
// upstream's decision, so an older removal here must not undo it.
it('leaves a line its upstream removed alone', async () => {
  const f = await setup(false)
  const head = (await f.source())[1].eventId
  const removal = await f.post('source.cell.delete', head, {})
  await t.pg.query(
    `INSERT INTO cells (project_id, file_id, cell_id, side, value, event_id, last_edit_at, tombstoned_at)
     VALUES ($1, $2, 'v2', 'source', '', 'ev-mirror-delete', 1, 1)`, [P, F])
  expect(await findRestorableRemoval(t.db, P, F, 'v2', removal.id)).toBeNull()
})
