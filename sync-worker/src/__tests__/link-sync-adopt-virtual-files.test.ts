// AQU-2459 / AQU-1679: linking onto a file the project already has, when either
// file keeps its source in an R2 revision manifest.
//
// The join reads both files' lines and pairs them. It read `cells` rows only,
// so a virtual file looked empty: nothing matched, and the upstream arrived as
// a second copy beside the project's own file and its translations.
//
// Both files go through the bulk import, on each pair of storages.

import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('partyserver', () => ({
  getServerByName: vi.fn().mockResolvedValue({
    fetch: vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 })),
  }),
}))

import { mirrorSync, r2RevisionManifestReader } from '../events/link-sync'
import { handleCellsReadRequest } from '../events/cells-read-route'
import { handleRevisionsRequest } from '../events/revisions-route'
import { handleEventsWriteRequest } from '../events/route'
import { resetVirtualSourceCacheForTests } from '../../../db/shared/virtual-source-store'
import { makeTestToken } from './helpers/auth'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'

type Storage = 'row-stored' | 'virtual'
const STORAGES: Storage[] = ['row-stored', 'virtual']
const SECRET = 'adopt-virtual-secret'
const UP = 'p-adopt-up'
const OWN = 'p-adopt-own'
const UP_FILE = '018f6b2e-1c2a-7a2e-9a0e-5c0c7a1d2b44'
const OWN_FILE = '018f6b2e-1c2a-7a2e-9a0e-5c0c7a1d2b55'

const LINES = [
  'The beginning of the gospel',
  'As it is written in the prophets',
  'The voice of one crying in the wilderness',
  'John came baptizing in the desert',
]

let t: TestDb
afterEach(async () => {
  await t?.close()
})

async function setup(storage: { up: Storage; own: Storage }, upstreamLines: readonly string[]) {
  resetVirtualSourceCacheForTests()
  const meta = JSON.stringify({ parserVersion: 'builtin:usfm@1', fileType: 'usfm' })
  t = await makeTestDb({
    projects: [{ id: UP, name: 'Upstream', created_by: 1 }, { id: OWN, name: 'Own', created_by: 1 }],
    files: [
      { id: UP_FILE, project_id: UP, name: 'Mark.usfm', event_id: 'ev-up', meta },
      { id: OWN_FILE, project_id: OWN, name: 'Mark.usfm', event_id: 'ev-own', meta },
    ],
  })
  await t.pg.query(
    `INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES ($1, 1, 700, 1), ($2, 1, 700, 1)`,
    [UP, OWN],
  )
  const store = new Map<string, string>()
  const bucket = {
    async put(key: string, value: unknown) {
      store.set(key, typeof value === 'string' ? value : await new Response(value as BodyInit).text())
    },
    async get(key: string) {
      const text = store.get(key)
      return text === undefined ? null : { text: async () => text }
    },
    async delete() {},
  } as unknown as R2Bucket
  const env = { SNAPSHOTS: bucket, AQUILLA_PG: t.db, SYNC_SECRET_KEY: SECRET }
  const headers = async (projectId: string, fileId: string) => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${await makeTestToken(SECRET, { projectId, fileId, userId: 1, role: 700, username: 'lead' })}`,
  })

  const revise = async (projectId: string, fileId: string, sha: string, how: Storage, texts: readonly string[]) => {
    const res = await handleRevisionsRequest(
      new Request(`https://x/api/v1/projects/${projectId}/files/${fileId}/revisions`, {
        method: 'POST',
        headers: await headers(projectId, fileId),
        body: JSON.stringify({
          artifactSha256: sha.repeat(64),
          stamp: 'builtin:usfm@1',
          ...(how === 'virtual' ? { virtual: true } : {}),
          units: texts.map((text, i) => ({
            unitKey: `MRK 1:${i + 1}`, positional: false, text, canonicalRef: `MRK 1:${i + 1}`, type: 'verse',
            sequenceIndex: i, ...(sha === '1' ? { cellId: `${projectId === UP ? 'up' : 'own'}-${i + 1}` } : {}),
          })),
        }),
      }),
      env,
    )
    expect(res?.status).toBe(200)
  }
  await revise(UP, UP_FILE, '1', storage.up, upstreamLines)
  await revise(OWN, OWN_FILE, '1', storage.own, LINES)

  const source = async () => {
    const res = await handleCellsReadRequest(
      new Request(`https://x/api/v1/projects/${OWN}/files/${OWN_FILE}/cells?side=source`, { headers: await headers(OWN, OWN_FILE) }),
      env,
    )
    return ((await res!.json()) as { cells: Array<{ cellId: string; value: string; eventId: string }> }).cells
  }
  const translate = async (cellId: string, sourceEventId: string) => {
    const res = await handleEventsWriteRequest(
      new Request('https://x/events', {
        method: 'POST',
        headers: await headers(OWN, OWN_FILE),
        body: JSON.stringify({
          events: [{
            id: '018f6b2e-0000-7000-8000-0000000000a1', schemaVersion: 1, projectId: OWN, fileId: OWN_FILE, cellId,
            parentId: sourceEventId, kind: 'target.cell.commit', payload: { value: 'Le commencement', sourceEventId },
            clientTs: Date.now(),
          }],
        }),
      }),
      env,
    )
    expect(res?.status).toBe(200)
  }
  const link = () =>
    t.pg.query(
      `UPDATE projects SET source_project_id = $2, source_link_mode = 'live', source_link_consumes = 'source',
              source_link_gate = 'validated', source_link_cursor = 0, source_link_adopt = $3 WHERE id = $1`,
      [OWN, UP, JSON.stringify({ files: { [UP_FILE]: OWN_FILE }, pending: [UP_FILE] })],
    )
  const sync = () =>
    mirrorSync(t.db, OWN, { readRevisionManifest: r2RevisionManifestReader(bucket), snapshots: bucket })
  const files = async () =>
    (await t.pg.query<{ id: string; cell_count: number; filled_count: number }>(
      `SELECT id, cell_count, filled_count FROM files WHERE project_id = $1 AND deleted_at IS NULL`, [OWN])).rows
  const fileProgress = async () =>
    (await t.pg.query<{ total_count: number; filled_count: number }>(
      `SELECT total_count, SUM(filled_count)::int AS filled_count FROM file_section_progress
        WHERE file_id = $1 AND scope = 'file' GROUP BY total_count`, [OWN_FILE])).rows
  return { revise, source, translate, link, sync, files, fileProgress }
}

describe.each(STORAGES.flatMap((up) => STORAGES.map((own) => ({ up, own }))))(
  'joining a $own file to a $up upstream',
  (storage) => {
    it('takes the upstream text onto the lines the project has, in one file', async () => {
      const f = await setup(storage, [LINES[0], 'As it is written in Isaiah the prophet', LINES[2], LINES[3], 'All Judea went out'])
      const before = await f.source()
      await f.translate('own-1', before[0].eventId)

      await f.link()
      await f.sync()

      const after = await f.source()
      expect(after.map((c) => [c.cellId, c.value])).toEqual([
        ['own-1', LINES[0]],
        ['own-2', 'As it is written in Isaiah the prophet'],
        ['own-3', LINES[2]],
        ['own-4', LINES[3]],
        ['up-5', 'All Judea went out'],
      ])
      // Only the line whose text changed gets a new version, so only its
      // translation would read "source changed".
      expect(after.slice(0, 4).map((c, i) => c.eventId === before[i].eventId)).toEqual([true, false, true, true])
      expect(await f.files()).toEqual([{ id: OWN_FILE, cell_count: 5, filled_count: 1 }])
      expect(await f.fileProgress()).toEqual([expect.objectContaining({ total_count: 5, filled_count: 1 })])
    })

    it('keeps following the upstream on those same lines', async () => {
      const f = await setup(storage, LINES)
      await f.link()
      await f.sync()
      await f.revise(UP, UP_FILE, '2', storage.up, [LINES[0], LINES[1], 'A voice cries out in the desert', LINES[3]])
      await f.sync()
      expect((await f.source()).map((c) => [c.cellId, c.value])).toEqual([
        ['own-1', LINES[0]], ['own-2', LINES[1]], ['own-3', 'A voice cries out in the desert'], ['own-4', LINES[3]],
      ])
      expect(await f.files()).toEqual([expect.objectContaining({ id: OWN_FILE, cell_count: 4 })])
      expect(await f.fileProgress()).toEqual([expect.objectContaining({ total_count: 4 })])
    })
  },
)
