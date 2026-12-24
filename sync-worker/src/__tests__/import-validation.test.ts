// AQU-2997: an import of an existing translation validates it as it lands.
//
// Covered through the real routes against Postgres:
//   POST /import  — a fresh bilingual import (`validateTargets`)
//   POST /events  — imports that fill an existing file from the outbox
//                   (`validatedOnImport` on each target.cell.commit)
// and the rules the ticket asked to be decided: empty text, the role floor,
// the named-validator list, "allow self-validation", a validation count
// above one, a commit that lost its chain slot, later edits, and a rebuild.

import { describe, it, expect, vi } from 'vitest'

vi.mock('partyserver', () => ({
  getServerByName: vi.fn().mockResolvedValue({
    fetch: vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 })),
  }),
}))

import { handleEventsWriteRequest } from '../events/route'
import { handleBulkImportRequest } from '../events/import-route'
import { handleRebuildProjectionRequest } from '../events/rebuild'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'
import { makeTestToken } from './helpers/auth'

const SECRET = 'test-secret'
const PROJECT_ID = 'proj-iv'
const FILE_ID = 'file-iv'

type Db = TestDb['db']

const token = (role: number, username: string): Promise<string> =>
  makeTestToken(SECRET, { projectId: PROJECT_ID, fileId: FILE_ID, role, username })

const env = (db: Db) => ({ AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET })

function post(url: string, body: unknown, bearer: string): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body),
  })
}

interface ImportOptions {
  /** Target text per verse; `null` leaves that verse with no translation. */
  targets: ReadonlyArray<string | null>
  validateTargets?: boolean
  role?: number
  username?: string
}

/** A fresh bilingual import: one source cell per entry, plus its translation. */
async function importBook(db: Db, opts: ImportOptions): Promise<void> {
  const bearer = await token(opts.role ?? 500, opts.username ?? 'lead')
  const cells = opts.targets.map((_, i) => ({ id: `src-${i}`, cellId: `v${i}`, value: `Source ${i}` }))
  const targets = opts.targets.flatMap((value, i) =>
    value === null ? [] : [{ id: `tgt-${i}`, cellId: `v${i}`, parentId: `src-${i}`, value }],
  )
  const res = await handleBulkImportRequest(
    post('https://worker/import', {
      projectId: PROJECT_ID,
      fileId: FILE_ID,
      file: { id: 'file-evt', name: 'MAT.usfm', fileType: 'usfm' },
      cells,
      targets,
      ...(opts.validateTargets === undefined ? {} : { validateTargets: opts.validateTargets }),
    }, bearer),
    env(db),
  )
  expect(res?.status).toBe(200)
}

async function setSettings(db: Db, settings: Record<string, unknown>): Promise<void> {
  await db
    .prepare(
      `INSERT INTO project_settings (project_id, settings, version, updated_at)
       VALUES (?, ?, 1, CURRENT_TIMESTAMP)
       ON CONFLICT (project_id) DO UPDATE SET settings = excluded.settings`,
    )
    .bind(PROJECT_ID, JSON.stringify(settings))
    .run()
}

interface TargetRow { cell_id: string; validated: number; endorsement_count: number; event_id: string }

async function targetRows(db: Db): Promise<TargetRow[]> {
  const { results } = await db
    .prepare(
      `SELECT cell_id, validated, endorsement_count, event_id FROM cells
        WHERE project_id = ? AND side = 'target' ORDER BY cell_id`,
    )
    .bind(PROJECT_ID)
    .all<TargetRow>()
  return results.map((row) => ({
    ...row,
    validated: Number(row.validated),
    endorsement_count: Number(row.endorsement_count),
  }))
}

async function validators(db: Db): Promise<Array<{ cell_id: string; username: string; event_id: string }>> {
  const { results } = await db
    .prepare(
      `SELECT cell_id, username, event_id FROM cell_validators
        WHERE project_id = ? ORDER BY cell_id, username`,
    )
    .bind(PROJECT_ID)
    .all<{ cell_id: string; username: string; event_id: string }>()
  return results
}

async function eventsOfKind(db: Db, kind: string): Promise<Array<{ id: string; payload: string }>> {
  const { results } = await db
    .prepare(`SELECT id, payload FROM events WHERE project_id = ? AND kind = ? ORDER BY id`)
    .bind(PROJECT_ID, kind)
    .all<{ id: string; payload: string }>()
  return results
}

function commit(id: string, cellId: string, parentId: string, value: string, flagged = true) {
  return {
    id,
    schemaVersion: 1,
    kind: 'target.cell.commit',
    projectId: PROJECT_ID,
    fileId: FILE_ID,
    cellId,
    parentId,
    author: 'ignored-the-token-decides',
    payload: { value, sourceEventId: parentId, ...(flagged ? { validatedOnImport: true } : {}) },
    clientTs: 1,
  }
}

async function postEvents(
  db: Db,
  events: unknown[],
  role = 400,
  username = 'carla',
): Promise<{ accepted: Array<{ id: string }>; rejected: unknown[]; stale?: Array<{ id: string }> }> {
  const res = await handleEventsWriteRequest(
    post('https://worker/events', { events }, await token(role, username)),
    env(db),
  )
  expect(res?.status).toBe(200)
  return (await res!.json()) as { accepted: Array<{ id: string }>; rejected: unknown[]; stale?: Array<{ id: string }> }
}

describe('POST /import — a fresh import validates the translation it brings', () => {
  it('validates every translated verse once, by the importer, with no cell.validate events', async () => {
    const { db } = await makeTestDb()
    await importBook(db, { targets: ['Uno', 'Dos', 'Tres'], validateTargets: true })

    expect(await targetRows(db)).toEqual([
      { cell_id: 'v0', validated: 1, endorsement_count: 1, event_id: 'tgt-0' },
      { cell_id: 'v1', validated: 1, endorsement_count: 1, event_id: 'tgt-1' },
      { cell_id: 'v2', validated: 1, endorsement_count: 1, event_id: 'tgt-2' },
    ])
    expect(await validators(db)).toEqual([
      { cell_id: 'v0', username: 'lead', event_id: 'tgt-0' },
      { cell_id: 'v1', username: 'lead', event_id: 'tgt-1' },
      { cell_id: 'v2', username: 'lead', event_id: 'tgt-2' },
    ])
    // The validation rides on the commit; nothing else was queued for it.
    expect(await eventsOfKind(db, 'cell.validate')).toEqual([])
    const stored = await eventsOfKind(db, 'target.cell.commit')
    expect(stored.map((event) => JSON.parse(event.payload).validatedOnImport)).toEqual([true, true, true])
  })

  it('leaves the text unvalidated when the import does not ask', async () => {
    const { db } = await makeTestDb()
    await importBook(db, { targets: ['Uno', 'Dos'] })

    expect((await targetRows(db)).map((row) => row.validated)).toEqual([0, 0])
    expect(await validators(db)).toEqual([])
    const stored = await eventsOfKind(db, 'target.cell.commit')
    expect(stored.every((event) => !('validatedOnImport' in JSON.parse(event.payload)))).toBe(true)
  })

  it('never validates an empty translation, and leaves an untranslated verse alone', async () => {
    const { db } = await makeTestDb()
    await importBook(db, { targets: ['Uno', '   ', null], validateTargets: true })

    expect(await targetRows(db)).toEqual([
      { cell_id: 'v0', validated: 1, endorsement_count: 1, event_id: 'tgt-0' },
      { cell_id: 'v1', validated: 0, endorsement_count: 0, event_id: 'tgt-1' },
    ])
    expect((await validators(db)).map((row) => row.cell_id)).toEqual(['v0'])
  })

  it('imports unvalidated when the importer is below the project validation role', async () => {
    const { db } = await makeTestDb()
    await setSettings(db, { validationRoleFloor: 'maintainer' })
    await importBook(db, { targets: ['Uno'], validateTargets: true, role: 500 })

    expect(await targetRows(db)).toEqual([
      { cell_id: 'v0', validated: 0, endorsement_count: 0, event_id: 'tgt-0' },
    ])
    expect(await validators(db)).toEqual([])
    // The refused flag is not stored, so a rebuild cannot honour it later.
    const [stored] = await eventsOfKind(db, 'target.cell.commit')
    expect('validatedOnImport' in JSON.parse(stored!.payload)).toBe(false)
  })

  it('validates when the importer meets the project validation role', async () => {
    const { db } = await makeTestDb()
    await setSettings(db, { validationRoleFloor: 'maintainer' })
    await importBook(db, { targets: ['Uno'], validateTargets: true, role: 600, username: 'maint' })

    expect(await validators(db)).toEqual([{ cell_id: 'v0', username: 'maint', event_id: 'tgt-0' }])
  })

  it('imports unvalidated when the importer is not a named validator', async () => {
    const { db } = await makeTestDb()
    await setSettings(db, { validationNamedUsers: ['rosa'] })
    await importBook(db, { targets: ['Uno'], validateTargets: true })

    expect((await targetRows(db)).map((row) => row.validated)).toEqual([0])
    expect(await validators(db)).toEqual([])
  })

  it('validates for a named validator', async () => {
    const { db } = await makeTestDb()
    await setSettings(db, { validationNamedUsers: ['rosa'] })
    await importBook(db, { targets: ['Uno'], validateTargets: true, username: 'rosa' })

    expect(await validators(db)).toEqual([{ cell_id: 'v0', username: 'rosa', event_id: 'tgt-0' }])
  })

  it('still validates when the project forbids validating your own change', async () => {
    const { db } = await makeTestDb()
    await setSettings(db, { allowSelfValidation: false })
    await importBook(db, { targets: ['Uno'], validateTargets: true })

    expect(await targetRows(db)).toEqual([
      { cell_id: 'v0', validated: 1, endorsement_count: 1, event_id: 'tgt-0' },
    ])
  })

  it('counts as one validation where the project asks for two', async () => {
    const { db } = await makeTestDb()
    await setSettings(db, { validationCount: 2 })
    await importBook(db, { targets: ['Uno'], validateTargets: true })

    expect(await targetRows(db)).toEqual([
      { cell_id: 'v0', validated: 0, endorsement_count: 1, event_id: 'tgt-0' },
    ])

    // A second person's ordinary validation completes it.
    const body = await postEvents(db, [{
      id: 'val-rosa',
      schemaVersion: 1,
      kind: 'cell.validate',
      projectId: PROJECT_ID,
      fileId: FILE_ID,
      cellId: 'v0',
      parentId: null,
      author: 'rosa',
      payload: { editEventId: 'tgt-0' },
      clientTs: 2,
    }], 400, 'rosa')
    expect(body.rejected).toEqual([])
    expect(await targetRows(db)).toEqual([
      { cell_id: 'v0', validated: 1, endorsement_count: 2, event_id: 'tgt-0' },
    ])
  })
})

describe('POST /events — an import into an existing file validates what it commits', () => {
  it('validates a batch of flagged commits in the request that saves them', async () => {
    const { db } = await makeTestDb()
    await importBook(db, { targets: [null, null, null] })

    const body = await postEvents(db, [
      commit('imp-0', 'v0', 'src-0', 'Uno'),
      commit('imp-1', 'v1', 'src-1', 'Dos'),
      commit('imp-2', 'v2', 'src-2', 'Tres'),
    ])
    expect(body.rejected).toEqual([])
    expect(body.accepted).toHaveLength(3)

    expect(await targetRows(db)).toEqual([
      { cell_id: 'v0', validated: 1, endorsement_count: 1, event_id: 'imp-0' },
      { cell_id: 'v1', validated: 1, endorsement_count: 1, event_id: 'imp-1' },
      { cell_id: 'v2', validated: 1, endorsement_count: 1, event_id: 'imp-2' },
    ])
    expect((await validators(db)).map((row) => row.username)).toEqual(['carla', 'carla', 'carla'])
    expect(await eventsOfKind(db, 'cell.validate')).toEqual([])
  })

  it('validates a single flagged commit', async () => {
    const { db } = await makeTestDb()
    await importBook(db, { targets: [null] })

    await postEvents(db, [commit('imp-0', 'v0', 'src-0', 'Uno')])
    expect(await targetRows(db)).toEqual([
      { cell_id: 'v0', validated: 1, endorsement_count: 1, event_id: 'imp-0' },
    ])
  })

  it('saves the text unvalidated and drops the flag when the importer may not validate', async () => {
    const { db } = await makeTestDb()
    await importBook(db, { targets: [null, null] })
    await setSettings(db, { validationRoleFloor: 'project_lead' })

    const body = await postEvents(db, [
      commit('imp-0', 'v0', 'src-0', 'Uno'),
      commit('imp-1', 'v1', 'src-1', 'Dos'),
    ])
    // The translation is still saved: only the validation is refused.
    expect(body.rejected).toEqual([])
    expect(await targetRows(db)).toEqual([
      { cell_id: 'v0', validated: 0, endorsement_count: 0, event_id: 'imp-0' },
      { cell_id: 'v1', validated: 0, endorsement_count: 0, event_id: 'imp-1' },
    ])
    expect(await validators(db)).toEqual([])
    const stored = await eventsOfKind(db, 'target.cell.commit')
    expect(stored.every((event) => !('validatedOnImport' in JSON.parse(event.payload)))).toBe(true)
  })

  // [Pen test 2026-12-24] A staged agent proposal is applied verbatim by the
  // person who approves it, and its payload is the model's. One that added the
  // flag would land as AI text the approver had already validated.
  it('refuses the flag on an AI proposal: the text saves, unvalidated, for a lead too', async () => {
    const { db } = await makeTestDb()
    await importBook(db, { targets: [null, null, null] })
    const ai = (id: string, cellId: string, marks: Record<string, unknown>) => {
      const event = commit(id, cellId, `src-${cellId.slice(1)}`, 'Borrador')
      return { ...event, payload: { ...event.payload, ...marks } }
    }

    // A batch (the bulk statements) and a single commit (the per-event path).
    const batch = await postEvents(db, [
      ai('ai-0', 'v0', { ai_suggestion: true, agent_run_id: 'run-1' }),
      ai('ai-1', 'v1', { agent_run_id: 'run-1' }),
    ], 500, 'lead')
    const single = await postEvents(db, [ai('ai-2', 'v2', { ai_suggestion: true })], 500, 'lead')
    expect(batch.rejected).toEqual([])
    expect(single.rejected).toEqual([])

    expect(await targetRows(db)).toEqual([
      { cell_id: 'v0', validated: 0, endorsement_count: 0, event_id: 'ai-0' },
      { cell_id: 'v1', validated: 0, endorsement_count: 0, event_id: 'ai-1' },
      { cell_id: 'v2', validated: 0, endorsement_count: 0, event_id: 'ai-2' },
    ])
    expect(await validators(db)).toEqual([])
    // Dropped before the event is stored, so a rebuild cannot replay it.
    const stored = await eventsOfKind(db, 'target.cell.commit')
    expect(stored.filter((event) => event.id.startsWith('ai-'))).toHaveLength(3)
    expect(stored.every((event) => !('validatedOnImport' in JSON.parse(event.payload)))).toBe(true)
  })

  it('still validates an unmarked import beside a refused AI proposal in one batch', async () => {
    const { db } = await makeTestDb()
    await importBook(db, { targets: [null, null] })
    const proposal = commit('ai-0', 'v0', 'src-0', 'Borrador')

    await postEvents(db, [
      { ...proposal, payload: { ...proposal.payload, ai_suggestion: true, agent_run_id: 'run-1' } },
      commit('imp-1', 'v1', 'src-1', 'Dos'),
    ])
    expect(await targetRows(db)).toEqual([
      { cell_id: 'v0', validated: 0, endorsement_count: 0, event_id: 'ai-0' },
      { cell_id: 'v1', validated: 1, endorsement_count: 1, event_id: 'imp-1' },
    ])
  })

  it('is exempt from the self-validation rule, which still binds an ordinary validation', async () => {
    const { db } = await makeTestDb()
    await importBook(db, { targets: [null, null] })
    await setSettings(db, { allowSelfValidation: false })

    await postEvents(db, [commit('imp-0', 'v0', 'src-0', 'Uno')])
    expect((await targetRows(db))[0]).toEqual(
      { cell_id: 'v0', validated: 1, endorsement_count: 1, event_id: 'imp-0' },
    )

    // Typed text, then the same person's own vote: refused as before.
    const body = await postEvents(db, [
      commit('typed-1', 'v1', 'src-1', 'Dos', false),
      {
        id: 'val-self',
        schemaVersion: 1,
        kind: 'cell.validate',
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        cellId: 'v1',
        parentId: null,
        author: 'carla',
        payload: { editEventId: 'typed-1' },
        clientTs: 2,
      },
    ])
    expect(body.rejected).toHaveLength(1)
    expect((await targetRows(db))[1]).toEqual(
      { cell_id: 'v1', validated: 0, endorsement_count: 0, event_id: 'typed-1' },
    )
  })

  it('validates nothing for a commit that lost its place to newer text', async () => {
    const { db } = await makeTestDb()
    await importBook(db, { targets: [null] })
    await postEvents(db, [commit('typed-0', 'v0', 'src-0', 'Typed first', false)], 400, 'rosa')

    // The import was prepared against the empty cell and arrives late.
    const body = await postEvents(db, [commit('imp-0', 'v0', 'src-0', 'Imported')])
    expect(body.stale?.map((entry) => entry.id)).toEqual(['imp-0'])
    expect(await targetRows(db)).toEqual([
      { cell_id: 'v0', validated: 0, endorsement_count: 0, event_id: 'typed-0' },
    ])
    expect(await validators(db)).toEqual([])
  })

  it('drops the validation when the text is edited afterwards', async () => {
    const { db } = await makeTestDb()
    await importBook(db, { targets: [null] })
    await postEvents(db, [commit('imp-0', 'v0', 'src-0', 'Uno')])

    await postEvents(db, [commit('edit-0', 'v0', 'imp-0', 'Uno, revised', false)], 400, 'rosa')
    expect(await targetRows(db)).toEqual([
      { cell_id: 'v0', validated: 0, endorsement_count: 0, event_id: 'edit-0' },
    ])
  })

  it('validates again when a second import replaces validated text', async () => {
    const { db } = await makeTestDb()
    await importBook(db, { targets: [null] })
    await postEvents(db, [commit('imp-0', 'v0', 'src-0', 'Uno')])

    await postEvents(db, [commit('imp-1', 'v0', 'imp-0', 'Uno, second edition')])
    expect(await targetRows(db)).toEqual([
      { cell_id: 'v0', validated: 1, endorsement_count: 1, event_id: 'imp-1' },
    ])
    expect(await validators(db)).toEqual([{ cell_id: 'v0', username: 'carla', event_id: 'imp-1' }])
  })

  it('lets the importer take the validation back', async () => {
    const { db } = await makeTestDb()
    await importBook(db, { targets: [null] })
    await postEvents(db, [commit('imp-0', 'v0', 'src-0', 'Uno')])

    const body = await postEvents(db, [{
      id: 'unval-0',
      schemaVersion: 1,
      kind: 'cell.unvalidate',
      projectId: PROJECT_ID,
      fileId: FILE_ID,
      cellId: 'v0',
      parentId: null,
      author: 'carla',
      payload: { editEventId: 'imp-0' },
      clientTs: 3,
    }])
    expect(body.rejected).toEqual([])
    expect(await targetRows(db)).toEqual([
      { cell_id: 'v0', validated: 0, endorsement_count: 0, event_id: 'imp-0' },
    ])
  })
})

describe('rebuild — the import validation is replayed from the event log', () => {
  it('restores validated imports and keeps a later un-validation', async () => {
    const { db } = await makeTestDb()
    await importBook(db, { targets: ['Uno', 'Dos'], validateTargets: true })
    await postEvents(db, [{
      id: 'unval-1',
      schemaVersion: 1,
      kind: 'cell.unvalidate',
      projectId: PROJECT_ID,
      fileId: FILE_ID,
      cellId: 'v1',
      parentId: null,
      author: 'lead',
      payload: { editEventId: 'tgt-1' },
      clientTs: 3,
    }], 500, 'lead')
    const before = await targetRows(db)
    expect(before.map((row) => row.validated)).toEqual([1, 0])

    const res = await handleRebuildProjectionRequest(
      new Request(`https://worker/admin/projects/${PROJECT_ID}/rebuild-projection`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${SECRET}` },
      }),
      env(db) as never,
    )
    expect((res as Response).status).toBe(200)

    expect(await targetRows(db)).toEqual(before)
    expect(await validators(db)).toEqual([{ cell_id: 'v0', username: 'lead', event_id: 'tgt-0' }])
  })
})
