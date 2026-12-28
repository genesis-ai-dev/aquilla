// AQU-2459: SRT export and the Agent API's InsertCell / DeleteCell / SplitCell
// give the same answer whether a file's source cells are rows in `cells` or
// live in its R2 revision manifest. These paths read `cells` directly, so on a
// virtual file (nearly every new upload) an SRT exported no cues, InsertCell
// refused a real `afterCellId`, and the preserved-export-slot guard let a
// structural edit through on an IDML/OOXML file.
//
// Every case runs on both storages against literal expectations: what a caller
// sees must not depend on where the source is kept.

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('partyserver', () => ({
  getServerByName: vi.fn().mockResolvedValue({
    fetch: vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 })),
  }),
}))

import { handleRevisionsRequest } from '../events/revisions-route'
import { handleBulkImportRequest } from '../events/import-route'
import { handleCellsReadRequest } from '../events/cells-read-route'
import { handleEventsWriteRequest } from '../events/route'
import { handleExportSourceRequest } from '../events/export-route'
import { handleStaleSourceRequest } from '../events/stale-source-route'
import { sourceObjectKey } from '../events/source-upload-route'
import { handleExternalChangesetsRequest } from '../external/changesets-route'
import { mintApiToken } from '../../../db/shared/api-credentials'
import { resetVirtualSourceCacheForTests } from '../../../db/shared/virtual-source-store'
import { makeTestDb } from './helpers/pg-test-db'
import { makeTestToken } from './helpers/auth'

const SECRET = 'virtual-structure-secret'
const PROJECT = 'p-parity'
const FILE = '018f6b2e-1c2a-7a2e-9a0e-5c0c7a1d2b33'
const LANE = 'lane-es'

type Storage = 'row-stored' | 'virtual'

function makeBucket() {
  const store = new Map<string, string>()
  return {
    async put(key: string, value: unknown) {
      store.set(key, await new Response(value as BodyInit).text())
      return { size: store.get(key)!.length }
    },
    async get(key: string) {
      const text = store.get(key)
      if (text === undefined) return null
      return { text: async () => text, arrayBuffer: async () => new TextEncoder().encode(text).buffer }
    },
    async delete() {},
    /** Lose every revision manifest, as a failed R2 read would. */
    clear: () => store.clear(),
  }
}

interface Unit {
  cellId: string
  text: string
  canonicalRef?: string
  startMs?: number
  endMs?: number
  metadata?: Record<string, unknown>
}

const PLAIN: Unit[] = [
  { cellId: 'a', text: 'first' },
  { cellId: 'b', text: 'The quick brown fox', canonicalRef: 'GEN 1:2' },
  { cellId: 'c', text: 'third' },
]

const CUES: Unit[] = [
  { cellId: 'c1', text: 'God has a dream.', startMs: 0, endMs: 1500 },
  { cellId: 'c2', text: 'It is for you.', startMs: 1500, endMs: 3000 },
  { cellId: 'c3', text: 'Listen.', startMs: 3000, endMs: 4250 },
]

async function setup(storage: Storage, units: Unit[]) {
  const { db, pg, rows } = await makeTestDb({
    projects: [{ id: PROJECT, name: 'Parity', created_by: 1 }],
    files: [{ id: FILE, project_id: PROJECT, name: 'dream.srt', event_id: 'ev-file' }],
    users: [{ id: 1, username: 'ryder', email: 'r@x.com', password_hash: 'h' }],
    project_members: [{ project_id: PROJECT, user_id: 1, role_level: 700 }],
    lanes: [
      { id: 'lane-src', project_id: PROJECT, role: 'source', name: 'Source', legacy_tag: '' },
      { id: LANE, project_id: PROJECT, role: 'target', name: 'Spanish', legacy_tag: 'es' },
    ],
  })
  const bucket = makeBucket()
  const env = {
    AQUILLA_PG: db,
    SNAPSHOTS: bucket as unknown as R2Bucket,
    SYNC_SECRET_KEY: SECRET,
    BASE_URL: 'https://aquilla.app',
  }
  const { token: apiToken, tokenHash, tokenPrefix } = await mintApiToken()
  await pg.query(
    `INSERT INTO api_credentials (id, user_id, name, token_prefix, token_hash, mode, org_id, project_id)
     VALUES ('00000000-0000-0000-0000-000000000902', '1', 'parity', $1, $2, 'act', NULL, $3)`,
    [tokenPrefix, tokenHash, PROJECT],
  )
  const syncToken = await makeTestToken(SECRET, {
    projectId: PROJECT, fileId: FILE, userId: 1, role: 700, username: 'ryder',
  })
  const post = (url: string, token: string, body?: unknown) =>
    new Request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const get = (url: string) => new Request(url, { headers: { Authorization: `Bearer ${syncToken}` } })
  const fileUrl = `https://x/api/v1/projects/${PROJECT}/files/${FILE}`

  const revision = await handleRevisionsRequest(
    post(`${fileUrl}/revisions`, syncToken, {
      artifactSha256: '1'.repeat(64),
      stamp: 'test@1',
      ...(storage === 'virtual' ? { virtual: true } : {}),
      finalizeFollows: true,
      units: units.map((u, i) => ({ unitKey: u.cellId, positional: false, sequenceIndex: i, type: 'text', ...u })),
    }),
    env,
  )
  expect(revision?.status, await revision?.clone().text()).toBe(200)
  const finalized = await handleBulkImportRequest(
    post('https://x/import', syncToken, { projectId: PROJECT, fileId: FILE, cells: [], complete: true }),
    env,
  )
  expect(finalized?.status).toBe(200)
  // The premise of every case below.
  const stored = (await rows<{ side: string }>('cells')).filter((c) => c.side === 'source')
  expect(stored).toHaveLength(storage === 'virtual' ? 0 : units.length)

  const changesets = `https://w/api/v1/external/projects/${PROJECT}/changesets`
  const prepare = async (command: Record<string, unknown>) => {
    const res = (await handleExternalChangesetsRequest(
      post(changesets, apiToken, { commands: [{ fileId: FILE, ...command }] }),
      env,
    ))!
    const body = (await res.json()) as {
      changeset?: { id: string }
      error?: { code: string; message: string; details?: { reason?: string } }
    }
    return { status: res.status, body }
  }
  const commit = async (id: string) => {
    const res = (await handleExternalChangesetsRequest(post(`${changesets}/${id}/commit`, apiToken), env))!
    return { status: res.status, body: (await res.json()) as { error?: { code: string } } }
  }
  const apply = async (command: Record<string, unknown>) => {
    const staged = await prepare(command)
    expect(staged.status, JSON.stringify(staged.body)).toBe(200)
    const done = await commit(staged.body.changeset!.id)
    expect(done.status, JSON.stringify(done.body)).toBe(200)
  }
  /** What the editor shows, in its order. */
  const readCells = async () => {
    const res = await handleCellsReadRequest(get(`${fileUrl}/cells`), env)
    const { cells } = (await res!.json()) as {
      cells: Array<{ cellId: string; side: string; value: string; eventId: string }>
    }
    return cells
  }
  const source = async () =>
    (await readCells()).filter((c) => c.side === 'source').map((c) => `${c.cellId}: ${c.value}`)
  const targets = async () =>
    (await readCells()).filter((c) => c.side === 'target').map((c) => `${c.cellId}: ${c.value}`).sort()

  let nextEvent = 1
  const emit = async (cellId: string, kind: string, payload: Record<string, unknown>) => {
    const res = await handleEventsWriteRequest(
      post('https://x/events', syncToken, {
        events: [{
          id: `018f6b2e-0000-7000-8000-${String(nextEvent++).padStart(12, '0')}`,
          schemaVersion: 1, projectId: PROJECT, fileId: FILE, cellId, parentId: null, kind, payload,
          clientTs: Date.now(),
        }],
      }),
      env,
    )
    expect(((await res!.json()) as { rejected: unknown[] }).rejected).toEqual([])
  }
  const translate = async (cellId: string, value: string) => {
    const cell = (await readCells()).find((c) => c.side === 'source' && c.cellId === cellId)!
    await emit(cellId, 'target.cell.commit', { value, sourceEventId: cell.eventId, targetLang: 'es', laneId: LANE })
  }

  return { env, bucket, pg, rows, prepare, commit, apply, source, targets, emit, translate, get, fileUrl }
}

beforeEach(() => resetVirtualSourceCacheForTests())

describe.each<Storage>(['row-stored', 'virtual'])('%s source', (storage) => {
  describe('InsertCell', () => {
    it('adds cells in place, including after a cell that was itself inserted', async () => {
      const t = await setup(storage, PLAIN)
      await t.apply({ kind: 'InsertCell', afterCellId: 'a', cellId: 'z', value: 'one' })
      // 'k' sorts before the inserted cell it follows, so order cannot come
      // from the order the database happens to return the added rows in.
      await t.apply({ kind: 'InsertCell', afterCellId: 'z', cellId: 'k', value: 'two' })
      await t.apply({ kind: 'InsertCell', afterCellId: 'a', cellId: 'zz', value: 'zero' })
      await t.apply({ kind: 'InsertCell', cellId: 'head', value: 'top' })
      expect(await t.source()).toEqual([
        'head: top', 'a: first', 'zz: zero', 'z: one', 'k: two', 'b: The quick brown fox', 'c: third',
      ])
      const [file] = await t.rows<{ cell_count: number }>('files')
      expect(file.cell_count).toBe(7)
    })

    it('refuses a missing anchor, a taken id and a canonical ref already in the file', async () => {
      const t = await setup(storage, PLAIN)
      const refused = async (command: Record<string, unknown>, message: RegExp) => {
        const { status, body } = await t.prepare({ kind: 'InsertCell', value: 'x', ...command })
        expect(status).toBe(400)
        expect(body.error?.message).toMatch(message)
      }
      await refused({ afterCellId: 'nope' }, /afterCellId nope does not exist/)
      await refused({ afterCellId: 'a', cellId: 'c' }, /cell c already exists/)
      await refused({ afterCellId: 'a', canonicalRef: 'GEN 1:2' }, /"GEN 1:2" is already used/)
    })

    it('goes stale when another cell takes the position between prepare and commit', async () => {
      const t = await setup(storage, PLAIN)
      const staged = await t.prepare({ kind: 'InsertCell', afterCellId: 'a', cellId: 'late', value: 'late' })
      expect(staged.status).toBe(200)
      await t.apply({ kind: 'InsertCell', afterCellId: 'a', cellId: 'early', value: 'early' })
      const done = await t.commit(staged.body.changeset!.id)
      expect(done.status).toBe(409)
      expect(done.body.error?.code).toBe('plan_stale')
      expect(await t.source()).toEqual(['a: first', 'early: early', 'b: The quick brown fox', 'c: third'])
    })
  })

  it('DeleteCell removes the cell and its translation, and the gap can be filled', async () => {
    const t = await setup(storage, PLAIN)
    await t.translate('b', 'El zorro')
    await t.apply({ kind: 'DeleteCell', cellId: 'b' })
    expect(await t.source()).toEqual(['a: first', 'c: third'])
    expect(await t.targets()).toEqual([])
    expect((await t.prepare({ kind: 'DeleteCell', cellId: 'b' })).status).toBe(400)
    expect((await t.prepare({ kind: 'InsertCell', afterCellId: 'b', value: 'x' })).status).toBe(400)

    await t.apply({ kind: 'InsertCell', afterCellId: 'a', cellId: 'n', value: 'new' })
    expect(await t.source()).toEqual(['a: first', 'n: new', 'c: third'])
    const [file] = await t.rows<{ cell_count: number }>('files')
    expect(file.cell_count).toBe(3)
  })

  it('SplitCell divides the source and its translation, and neither half is stale', async () => {
    const t = await setup(storage, PLAIN)
    await t.translate('b', 'El zorro rapido')
    expect((await t.prepare({ kind: 'SplitCell', cellId: 'b', offset: 99, targets: 'blank' })).status).toBe(400)
    await t.apply({
      kind: 'SplitCell', cellId: 'b', newCellId: 'b2', offset: 10,
      targets: 'divide', targetOffsets: [{ laneId: LANE, offset: 9 }],
    })
    expect(await t.source()).toEqual(['a: first', 'b: The quick ', 'b2: brown fox', 'c: third'])
    expect(await t.targets()).toEqual(['b2: rapido', 'b: El zorro '].sort())
    const stale = await handleStaleSourceRequest(t.get(`${t.fileUrl}/stale-source?targetLang=es`), t.env)
    expect(((await stale!.json()) as { staleCellIds: string[] }).staleCellIds).toEqual([])
  })

  it.each([
    ['an OOXML package block', { aquillaImport: { version: 1, sourceLocator: { kind: 'package-block', index: 1 } } }],
    ['IDML slots', { idml: { version: 2, slotCount: 1 } }],
    ['an IDML locator', { idmlLocator: { story: 'x' } }],
  ])('refuses every structural edit on a file carrying %s', async (_label, metadata) => {
    const t = await setup(storage, PLAIN.map((u) => (u.cellId === 'b' ? { ...u, metadata } : u)))
    for (const command of [
      // No afterCellId: nothing but the guard stands in the way of this one.
      { kind: 'InsertCell', value: 'x' },
      { kind: 'DeleteCell', cellId: 'c' },
      { kind: 'SplitCell', cellId: 'b', offset: 4, targets: 'blank' },
    ]) {
      const { status, body } = await t.prepare(command)
      expect(status, command.kind).toBe(400)
      expect(body.error?.details?.reason, command.kind).toBe('preserved_export_slots')
    }
  })

  it('exports an SRT with every cue, its timing and its translation, minus the hidden ones', async () => {
    const t = await setup(storage, CUES)
    const key = sourceObjectKey({ R2_KEY_PREFIX: '' }, PROJECT, FILE, 'srt')
    await t.bucket.put(key, 'the upload\n')
    await t.pg.query(
      `INSERT INTO file_source_blobs (file_id, project_id, format, raw_source, r2_key, created_at)
       VALUES ($1, $2, 'srt', NULL, $3, 1000)`,
      [FILE, PROJECT, key],
    )
    const exportSrt = async () => {
      const res = await handleExportSourceRequest(t.get(`${t.fileUrl}/source?lane=es`), t.env)
      expect(res!.status).toBe(200)
      return res!.text()
    }
    await t.translate('c1', 'Dios tiene un sueño.')
    expect(await exportSrt()).toBe(
      '1\n00:00:00,000 --> 00:00:01,500\nDios tiene un sueño.\n\n' +
        '2\n00:00:01,500 --> 00:00:03,000\nIt is for you.\n\n' +
        '3\n00:00:03,000 --> 00:00:04,250\nListen.\n',
    )
    await t.emit('c2', 'source.cell.visibility.set', { hidden: true })
    expect(await exportSrt()).toBe(
      '1\n00:00:00,000 --> 00:00:01,500\nDios tiene un sueño.\n\n' +
        '2\n00:00:03,000 --> 00:00:04,250\nListen.\n',
    )
  })
})

it('refuses a structural edit when a virtual file\'s manifest cannot be read, rather than skipping the slot guard', async () => {
  const t = await setup('virtual', PLAIN.map((u) => ({ ...u, metadata: { idmlLocator: { story: 'x' } } })))
  t.bucket.clear()
  resetVirtualSourceCacheForTests()
  const { status, body } = await t.prepare({ kind: 'InsertCell', value: 'x' })
  expect(status).toBeGreaterThanOrEqual(400)
  expect(body.error?.code).toBe('job_failed')
})
