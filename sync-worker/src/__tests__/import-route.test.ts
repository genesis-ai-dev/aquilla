// Tests for handleBulkImportRequest (POST /import).
//
// Focus: the per-project server_seq assignment is race-safe across concurrent
// requests for the same project. The original implementation read
// MAX(server_seq)+1 in JS before building any INSERT statements, so two
// concurrent imports both saw the same MAX and both tried to insert events
// with the same server_seq — colliding on the UNIQUE INDEX
// idx_events_project_seq and cascading into FK errors on the cells projection
// (cells.event_id REFERENCES events(id), so a silently-IGNOREd events row
// orphans the cells write). Per repro: scripts/usfm-e2e-batch.ts at
// CONCURRENCY=4 failed 56/276; at CONCURRENCY=1 it passed 276/276.
//
// AQU-135 regression: after the D1→Postgres migration the import path must
// actually land cells in the `cells` projection table (not just the events
// table). The DB write-path uses Postgres syntax throughout (ON CONFLICT,
// extract(epoch from now()), $1 placeholders via the shim) — these tests
// run on PGlite (real Postgres engine) to guard against SQLite-ism regressions.

import { describe, it, expect } from 'vitest'

import { handleBulkImportRequest } from '../events/import-route'
import { __resetLinkNotifyStateForTests } from '../events/link-notify'
import { makeTestDb, DRIVER_MAX_BIND_PARAMS } from './helpers/pg-test-db'
import { makeTestToken } from './helpers/auth'
import { MAX_IMPORT_REQUEST_BODY_BYTES } from '../../../shared/import-contract'
import { EVENT_INSERT_BULK_ROWS } from '../events/event-insert'

const SECRET = 'test-secret'
const PROJECT_ID = 'proj-race'
const FILE_ID = 'file-race'

async function leadToken(): Promise<string> {
  return makeTestToken(SECRET, {
    projectId: PROJECT_ID,
    fileId: FILE_ID,
    role: 500, // PROJECT_LEAD — import requires lead+
  })
}

function makeEnv(db: AquillaDb) {
  return { AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET }
}

interface ImportRequestOptions {
  /** Distinct prefix so two concurrent batches don't collide on cell ids. */
  idPrefix: string
  cellCount: number
  /** When true, the first chunk also emits a file.create event. */
  includeFile?: boolean
}

async function makeImportRequest(
  token: string,
  opts: ImportRequestOptions,
): Promise<Request> {
  const cells = Array.from({ length: opts.cellCount }, (_, i) => ({
    id: `${opts.idPrefix}-evt-${i}`,
    cellId: `${opts.idPrefix}-cell-${i}`,
    value: `${opts.idPrefix} verse ${i}`,
  }))
  const body: Record<string, unknown> = {
    projectId: PROJECT_ID,
    fileId: FILE_ID,
    cells,
  }
  if (opts.includeFile) {
    body.file = {
      id: `${opts.idPrefix}-file-evt`,
      name: `${opts.idPrefix}.usfm`,
      fileType: 'usfm',
    }
  }
  return new Request('https://worker/import', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  })
}

async function makeCompletionRequest(token: string): Promise<Request> {
  return new Request('https://worker/import', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      projectId: PROJECT_ID,
      fileId: FILE_ID,
      cells: [],
      complete: true,
    }),
  })
}

describe('POST /import — server_seq is race-safe', () => {
  it('keeps a bilingual import hidden until an explicit idempotent publish', async () => {
    const token = await leadToken()
    const { db, rows } = await makeTestDb()
    const sourceEventId = 'source-genesis-1'
    const first = new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        file: { id: 'file-genesis-1', name: 'pairs.xlf', fileType: 'xliff' },
        stageEventId: 'file-stage-1',
        cells: [{ id: sourceEventId, cellId: 'unit-1', value: 'Hello' }],
        targets: [{
          id: 'target-genesis-1',
          cellId: 'unit-1',
          parentId: sourceEventId,
          value: 'Bonjour',
          valueHtml: '<p>Bonjour</p>',
          targetLang: 'fr-CA',
        }],
      }),
    })
    expect((await handleBulkImportRequest(first, makeEnv(db)))?.status).toBe(200)
    expect((await rows<any>('files'))[0].deleted_at).not.toBeNull()
    expect((await rows<any>('cells')).map((cell) => [cell.side, cell.target_lang, cell.value]))
      .toEqual(expect.arrayContaining([
        ['source', '', 'Hello'],
        ['target', 'fr-CA', 'Bonjour'],
      ]))
    expect((await rows<any>('cells')).find((cell) => cell.side === 'target')?.value_html)
      .toBe('<p>Bonjour</p>')

    const publish = new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        cells: [],
        complete: true,
        publishEventId: 'file-publish-1',
      }),
    })
    const publishRetry = publish.clone()
    expect((await handleBulkImportRequest(publish, makeEnv(db)))?.status).toBe(200)
    expect((await rows<any>('files'))[0].deleted_at).toBeNull()
    expect((await rows<any>('events')).filter((event) => event.id === 'file-publish-1')).toHaveLength(1)

    // A dropped publish response is safe to retry with the same event id.
    expect((await handleBulkImportRequest(publishRetry, makeEnv(db)))?.status).toBe(200)
    expect((await rows<any>('events')).filter((event) => event.id === 'file-publish-1')).toHaveLength(1)
  })

  it('persists media attachments and reveals the file in one final transaction', async () => {
    const token = await leadToken()
    const { db, rows } = await makeTestDb()
    const first = new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        file: { id: 'file-media-1', name: 'recording.wav', fileType: 'audio' },
        stageEventId: 'file-media-stage-1',
        cells: [{ id: 'source-media-1', cellId: 'media-cell-1', value: 'recording.wav', medium: 'media' }],
      }),
    })
    expect((await handleBulkImportRequest(first, makeEnv(db)))?.status).toBe(200)
    expect((await rows<any>('files'))[0].deleted_at).not.toBeNull()
    await db.prepare(
      `INSERT INTO artifacts (
         id, project_id, uploaded_by_user_id, credential_id, name, content_type,
         size_bytes, sha256, r2_key, file_id, kind, audio_id, metadata
       ) VALUES (?::uuid, ?, '1', NULL, 'recording.wav', 'audio/wav', 3, ?, ?, ?, 'audio', 'audio-1.wav', '{}'::jsonb)`,
    ).bind(
      '01900000-0000-7000-8000-000000000101',
      PROJECT_ID,
      'a'.repeat(64),
      'projects/project-race/files/file-race/audio/audio-1.wav',
      FILE_ID,
    ).run()

    const publish = new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        cells: [],
        complete: true,
        publishEventId: 'file-media-publish-1',
        video: {
          id: 'media-video-1',
          coreMediaUrl: 'frontier-audio://audio-1.wav',
        },
        attachments: [{
          id: 'media-attach-1',
          cellId: 'media-cell-1',
          audioId: 'audio-1.wav',
          url: 'frontier-audio://audio-1.wav',
          slot: 'recording',
          mimeType: 'audio/wav',
          durationMs: 1200,
          trimStartMs: 0,
          trimEndMs: 1200,
          transcription: 'The supplied wording.',
        }],
      }),
    })
    const retry = publish.clone()
    const publishResponse = await handleBulkImportRequest(publish, makeEnv(db))
    expect({ status: publishResponse?.status, body: await publishResponse?.clone().text() }).toEqual({
      status: 200,
      body: JSON.stringify({ accepted: 0, fileId: FILE_ID }),
    })
    expect((await rows<any>('files'))[0].deleted_at).toBeNull()
    expect((await rows<any>('cells')).find(cell => cell.target_lang === ''))
      .toMatchObject({ transcription: 'The supplied wording.' })
    expect(JSON.parse((await rows<any>('files'))[0].meta).coreMediaUrl).toBe(
      'frontier-audio://audio-1.wav',
    )
    expect(await rows('cell_audio')).toHaveLength(1)
    expect((await rows<any>('cell_audio'))[0]).toMatchObject({
      cell_id: 'media-cell-1',
      audio_id: 'audio-1.wav',
      selected: 1,
      // No role on the attachment: the shared programme clip, on the source
      // lane (AQU-1594).
      role: 'source',
    })

    expect((await handleBulkImportRequest(retry, makeEnv(db)))?.status).toBe(200)
    expect(await rows('cell_audio')).toHaveLength(1)
    expect((await rows<any>('events')).filter((event) => event.id === 'media-attach-1')).toHaveLength(1)
    expect((await rows<any>('events')).filter((event) =>
      event.id === 'media-video-1' && event.kind === 'file.video.set',
    )).toHaveLength(1)
  })

  it('does not reveal staged media when the attachment has no matching artifact', async () => {
    const token = await leadToken()
    const { db, rows } = await makeTestDb()
    expect((await handleBulkImportRequest(new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        file: { id: 'file-media-2', name: 'recording.wav', fileType: 'audio' },
        stageEventId: 'file-media-stage-2',
        cells: [{ id: 'source-media-2', cellId: 'media-cell-2', value: 'recording.wav', medium: 'media' }],
      }),
    }), makeEnv(db)))?.status).toBe(200)

    const response = await handleBulkImportRequest(new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        cells: [],
        complete: true,
        publishEventId: 'file-media-publish-2',
        attachments: [{
          id: 'media-attach-2',
          cellId: 'media-cell-2',
          audioId: 'missing.wav',
          url: 'frontier-audio://missing.wav',
          slot: 'recording',
        }],
      }),
    }), makeEnv(db))

    expect(response?.status).toBe(409)
    expect((await rows<any>('files'))[0].deleted_at).not.toBeNull()
    expect(await rows('cell_audio')).toHaveLength(0)
  })

  it.each([
    { timings: [{ word: 'bad', t0: 2, t1: 1, start: 0, end: 3 }] },
    { transcription: 42 },
    { slot: 'generatedVoice', transcription: 'Source wording' },
    // AQU-1565 follow-up: only the two roles the projection knows.
    { role: 'narration' },
  ])('rejects malformed media metadata %j before revealing the staged file', async invalidMetadata => {
    const token = await leadToken()
    const { db, rows } = await makeTestDb()
    expect((await handleBulkImportRequest(new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        file: { id: 'file-media-3', name: 'recording.wav', fileType: 'audio' },
        stageEventId: 'file-media-stage-3',
        cells: [{ id: 'source-media-3', cellId: 'media-cell-3', value: 'recording.wav', medium: 'media' }],
      }),
    }), makeEnv(db)))?.status).toBe(200)

    const response = await handleBulkImportRequest(new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        cells: [],
        complete: true,
        publishEventId: 'file-media-publish-3',
        attachments: [{
          id: 'media-attach-3',
          cellId: 'media-cell-3',
          audioId: 'audio-3.wav',
          url: 'frontier-audio://audio-3.wav',
          slot: 'recording',
          ...invalidMetadata,
        }],
      }),
    }), makeEnv(db))

    expect(response?.status).toBe(400)
    expect(await response?.text()).toBe('invalid media attachment')
    expect((await rows<any>('files'))[0].deleted_at).not.toBeNull()
    expect(await rows('cell_audio')).toHaveLength(0)
  })

  it("stores an attachment marked role source as the file's source audio (AQU-1565)", async () => {
    const token = await leadToken()
    const { db, rows } = await makeTestDb()
    expect((await handleBulkImportRequest(new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        file: { id: 'file-media-4', name: 'recording.wav', fileType: 'audio' },
        stageEventId: 'file-media-stage-4',
        cells: [{ id: 'source-media-4', cellId: 'media-cell-4', value: 'recording.wav', medium: 'media' }],
      }),
    }), makeEnv(db)))?.status).toBe(200)
    await db.prepare(
      `INSERT INTO artifacts (
         id, project_id, uploaded_by_user_id, credential_id, name, content_type,
         size_bytes, sha256, r2_key, file_id, kind, audio_id, metadata
       ) VALUES (?::uuid, ?, '1', NULL, 'recording.wav', 'audio/wav', 3, ?, ?, ?, 'audio', 'audio-4.wav', '{}'::jsonb)`,
    ).bind(
      '01900000-0000-7000-8000-000000000104',
      PROJECT_ID,
      'c'.repeat(64),
      'projects/project-race/files/file-race/audio/audio-4.wav',
      FILE_ID,
    ).run()

    const response = await handleBulkImportRequest(new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        cells: [],
        complete: true,
        publishEventId: 'file-media-publish-4',
        attachments: [{
          id: 'media-attach-4',
          cellId: 'media-cell-4',
          audioId: 'audio-4.wav',
          url: 'frontier-audio://audio-4.wav',
          slot: 'recording',
          role: 'source',
        }],
      }),
    }), makeEnv(db))

    expect(response?.status).toBe(200)
    expect((await rows<any>('cell_audio'))[0]).toMatchObject({ cell_id: 'media-cell-4', role: 'source' })
    // The event log carries it too, so a projection rebuild agrees.
    const event = (await rows<any>('events')).find((e) => e.id === 'media-attach-4')
    expect(JSON.parse(event.payload).role).toBe('source')
  })

  it('rejects a bulk target that is not paired to a source parent in the same chunk', async () => {
    const token = await leadToken()
    const { db, rows } = await makeTestDb()
    const request = new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        cells: [{ id: 'source-1', cellId: 'cell-1', value: 'Source' }],
        targets: [{ id: 'target-1', cellId: 'cell-1', parentId: 'foreign-parent', value: 'Target' }],
      }),
    })
    expect((await handleBulkImportRequest(request, makeEnv(db)))?.status).toBe(400)
    expect(await rows('events')).toHaveLength(0)
    expect(await rows('cells')).toHaveLength(0)
  })

  it('defers derived rollups until one idempotent completion request', async () => {
    const token = await leadToken()
    const { db, rows } = await makeTestDb()

    const first = await makeImportRequest(token, {
      idPrefix: 'A',
      cellCount: 3,
      includeFile: true,
    })
    const second = await makeImportRequest(token, {
      idPrefix: 'B',
      cellCount: 2,
    })
    expect((await handleBulkImportRequest(first, makeEnv(db)))?.status).toBe(200)
    expect((await handleBulkImportRequest(second, makeEnv(db)))?.status).toBe(200)

    // Data chunks are the hot path: they write events/cells only and perform
    // no growing full-file scans or progress rewrites.
    expect(await rows('file_section_progress')).toHaveLength(0)
    expect((await rows<any>('files'))[0].cell_count).toBe(0)
    const eventCountBeforeCompletion = (await rows('events')).length

    const response = await handleBulkImportRequest(
      await makeCompletionRequest(token),
      makeEnv(db),
    )

    expect(response?.status).toBe(200)
    expect(await response?.json()).toEqual({ accepted: 0, fileId: FILE_ID })
    expect(await rows('events')).toHaveLength(eventCountBeforeCompletion)
    expect((await rows<any>('files'))[0].cell_count).toBe(5)
    // Source cells only: no target lane, so completion writes only the source
    // lane's row (AQU-1599) and mints no blank target lane (AQU-1594).
    const lanes = await rows<{ id: string; role: string }>('lanes')
    expect(lanes.map((lane) => lane.role)).toEqual(['source'])
    expect((await rows<{ lane_id: string }>('file_section_progress')).map((r) => r.lane_id))
      .toEqual(lanes.map((lane) => lane.id))

    // A dropped response can make the browser retry finalization. Repeating it
    // must not emit events or duplicate/corrupt the derived rows.
    const retry = await handleBulkImportRequest(
      await makeCompletionRequest(token),
      makeEnv(db),
    )
    expect(retry?.status).toBe(200)
    expect(await rows('events')).toHaveLength(eventCountBeforeCompletion)
    expect(await rows('file_section_progress')).toHaveLength(1)
    expect((await rows<any>('files'))[0].cell_count).toBe(5)
  })

  it('two concurrent imports for the same project produce strictly distinct server_seqs', async () => {
    const token = await leadToken()
    const { db, snapshot } = await makeTestDb()

    const reqA = await makeImportRequest(token, {
      idPrefix: 'A',
      cellCount: 5,
      includeFile: true,
    })
    const reqB = await makeImportRequest(token, {
      idPrefix: 'B',
      cellCount: 5,
    })

    // Fire concurrently. The original bug: both handlers read MAX(server_seq)
    // before either commits, so both compute the same starting seq and write
    // duplicate seqs into the events table.
    const [resA, resB] = await Promise.all([
      handleBulkImportRequest(reqA, makeEnv(db)),
      handleBulkImportRequest(reqB, makeEnv(db)),
    ])

    expect(resA?.status).toBe(200)
    expect(resB?.status).toBe(200)

    const events = (await snapshot()).events
    // 6 from A (1 file.create + 5 cells) + 5 from B = 11.
    expect(events).toHaveLength(11)

    const projectEvents = events.filter(
      (e: any) => e.project_id === PROJECT_ID,
    )
    expect(projectEvents.length).toBe(11)
    const seqs = projectEvents
      .map((e: any) => e.server_seq)
      .sort((a: number, b: number) => a - b)
    // Force the failure to surface actual seq values during RED phase.
    expect({ seqs, distinct: new Set(seqs).size }).toEqual({
      seqs,
      distinct: seqs.length,
    })
  })

  it('sequential imports keep server_seq monotonically increasing per project', async () => {
    const token = await leadToken()
    const { db, snapshot } = await makeTestDb()

    const reqA = await makeImportRequest(token, {
      idPrefix: 'A',
      cellCount: 3,
      includeFile: true,
    })
    await handleBulkImportRequest(reqA, makeEnv(db))

    const reqB = await makeImportRequest(token, {
      idPrefix: 'B',
      cellCount: 2,
    })
    await handleBulkImportRequest(reqB, makeEnv(db))

    const events = (await snapshot()).events
    const seqsAsc = events
      .map((e: any) => e.server_seq)
      .sort((x: number, y: number) => x - y)
    // 4 from A (file.create + 3 cells) + 2 from B = 6 events with seqs 1..6.
    expect(seqsAsc).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('replaying the same import is idempotent and does not bump server_seq', async () => {
    const token = await leadToken()
    const { db, snapshot } = await makeTestDb()

    const req1 = await makeImportRequest(token, {
      idPrefix: 'X',
      cellCount: 2,
      includeFile: true,
    })
    await handleBulkImportRequest(req1, makeEnv(db))

    // Same body, fresh Request (body streams can't be re-read).
    const req2 = await makeImportRequest(token, {
      idPrefix: 'X',
      cellCount: 2,
      includeFile: true,
    })
    await handleBulkImportRequest(req2, makeEnv(db))

    const events = (await snapshot()).events
    // First import: 1 file.create + 2 cells = 3 events.
    // Replay is OR IGNOREd (same UUIDs) — still 3 events with seqs 1..3.
    expect(events).toHaveLength(3)
    const seqsAsc = events
      .map((e: any) => e.server_seq)
      .sort((x: number, y: number) => x - y)
    expect(seqsAsc).toEqual([1, 2, 3])
  })
})

// AQU-135: after D1→Postgres migration, cells must actually land in the
// projection table, not just the events log. Progress advances past 0% only
// when the server confirms accepted > 0; the response "accepted" count must
// match the actual rows in `cells`. This verifies the full write path on
// PGlite (real Postgres engine) — an SQLite-ism in the SQL would fail here.
describe('POST /import — cells land in Postgres projection (AQU-135)', () => {
  it('file.create → files row created; source.cell.create → cells rows created', async () => {
    const token = await leadToken()
    const { db, rows } = await makeTestDb()

    const CELL_COUNT = 5
    const req = await makeImportRequest(token, {
      idPrefix: 'bible',
      cellCount: CELL_COUNT,
      includeFile: true,
    })
    const res = await handleBulkImportRequest(req, makeEnv(db))
    expect(res?.status).toBe(200)
    const body = await res?.json() as { accepted: number; fileId: string }
    // Server reports accepted = cell count (not counting file.create).
    expect(body.accepted).toBe(CELL_COUNT)

    // AQU-135 guard: cells must exist in the projection table.
    // On SQLite-ism bugs (e.g. wrong ON CONFLICT syntax, bad placeholders)
    // the DB write fails and this assertion would catch it.
    const cellRows = await rows('cells')
    expect(cellRows).toHaveLength(CELL_COUNT)
    // All cells are source-side with the correct file_id.
    expect(cellRows.every((c: any) => c.side === 'source')).toBe(true)
    expect(cellRows.every((c: any) => c.file_id === FILE_ID)).toBe(true)

    // The explicit completion marker performs the one authoritative rollup
    // after every data chunk has landed.
    const completion = await handleBulkImportRequest(
      await makeCompletionRequest(token),
      makeEnv(db),
    )
    expect(completion?.status).toBe(200)

    // files row must exist with accurate cell_count after finalization.
    const fileRows = await rows('files')
    expect(fileRows).toHaveLength(1)
    expect(fileRows[0]).toMatchObject({
      id: FILE_ID,
      project_id: PROJECT_ID,
      cell_count: CELL_COUNT,
    })
  })

  it('large import (>BATCH_LIMIT cells) fully lands on Postgres', async () => {
    // BATCH_LIMIT = 100; each cell produces 2 stmts (event + cells INSERT);
    // file.create adds 2 more; the deferred counter recompute adds 1 trailing stmt.
    // A batch of 60 cells = 2 + 120 + 1 = 123 stmts, spanning 2 db.batch() calls.
    // Guards that multi-batch imports don't stall at 0% (AQU-135).
    const token = await leadToken()
    const { db, rows } = await makeTestDb()

    const CELL_COUNT = 60
    const req = await makeImportRequest(token, {
      idPrefix: 'bulk',
      cellCount: CELL_COUNT,
      includeFile: true,
    })
    const res = await handleBulkImportRequest(req, makeEnv(db))
    expect(res?.status).toBe(200)
    const body = await res?.json() as { accepted: number }
    expect(body.accepted).toBe(CELL_COUNT)

    const cellRows = await rows('cells')
    expect(cellRows).toHaveLength(CELL_COUNT)
  })

  it('creates project lanes and stamps cells.lane_id without the test filler (local /__dev__ seed shape)', async () => {
    // Production and `pnpm dev` do not install aquilla_test_fill_lane_id.
    // Without ensureProjectLanes, the lane_id subquery is NULL and Postgres
    // rejects the cells INSERT — the UI error is HTTP 500 "DB batch failed".
    const token = await leadToken()
    const { db, rows, pg } = await makeTestDb()
    await pg.query(`SELECT set_config('aquilla.test_lane_fill', 'off', false)`)

    const req = await makeImportRequest(token, {
      idPrefix: 'nolanes',
      cellCount: 2,
      includeFile: true,
    })
    const res = await handleBulkImportRequest(req, makeEnv(db))
    expect(res?.status).toBe(200)
    expect(await res?.json()).toMatchObject({ accepted: 2 })

    // Source cells only and no target language on the file, so the only lane
    // is the source lane: no blank target lane is invented (AQU-1594).
    const lanes = await rows<{ id: string; role: string; legacy_tag: string | null }>('lanes')
    expect(lanes.map((lane) => [lane.role, lane.legacy_tag])).toEqual([['source', null]])
    const cells = await rows<{ lane_id: string | null }>('cells')
    expect(cells).toHaveLength(2)
    expect(cells.map((c) => c.lane_id)).toEqual([lanes[0].id, lanes[0].id])
  })

  it('leaves a project that already has lanes alone, whatever the file names as its languages', async () => {
    // The '' bridge is how most projects hold their default lane. Asking for
    // lanes again from the file's target language would add a "Spanish" lane
    // beside it on every import into such a project.
    const token = await leadToken()
    const { db, rows, pg } = await makeTestDb()
    await pg.query(
      `INSERT INTO lanes (id, project_id, role, language, legacy_tag, position) VALUES
        ('5e5e5e01', $1, 'source', 'English', NULL, 0),
        ('5e5e5e02', $1, 'target', 'Spanish', '', 1)`,
      [PROJECT_ID],
    )

    const req = new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        file: {
          id: 'haslanes-file-evt',
          name: 'haslanes.usfm',
          fileType: 'usfm',
          sourceLanguage: 'English',
          targetLanguage: 'Spanish',
        },
        cells: [{ id: 'haslanes-evt-0', cellId: 'haslanes-cell-0', value: 'In the beginning' }],
      }),
    })
    expect((await handleBulkImportRequest(req, makeEnv(db)))?.status).toBe(200)

    const lanes = await rows<{ id: string }>('lanes')
    expect(lanes.map((lane) => lane.id).sort()).toEqual(['5e5e5e01', '5e5e5e02'])
  })

  it('cells projection carries derived columns (word_count, content_hash) like the dispatcher', async () => {
    const token = await leadToken()
    const { db, rows } = await makeTestDb()

    const body = {
      projectId: PROJECT_ID,
      fileId: FILE_ID,
      file: { id: 'f-evt', name: 'GEN.usfm', fileType: 'usfm' },
      cells: [
        {
          id: 'evt-1',
          cellId: 'GEN 1:1',
          value: 'In the beginning God created',
          canonicalRef: 'GEN 1:1',
          type: 'verse',
        },
      ],
    }
    const req = new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    })
    const res = await handleBulkImportRequest(req, makeEnv(db))
    expect(res?.status).toBe(200)

    const cellRows = await rows('cells')
    expect(cellRows).toHaveLength(1)
    expect(cellRows[0]).toMatchObject({
      cell_id: 'GEN 1:1',
      side: 'source',
      value: 'In the beginning God created',
      canonical_ref: 'GEN 1:1',
      type: 'verse',
      event_id: 'evt-1',
      validated: 0,
      word_count: 5,
      // djb2 of the value — must match event-projection.ts contentHash.
      content_hash: cellRows[0].content_hash,
    })
    expect(typeof cellRows[0].content_hash).toBe('string')
    expect((cellRows[0] as any).content_hash).toHaveLength(8)
  })

  it('carries file and per-cell import provenance through the bulk route', async () => {
    // Regression: the bulk import route builds its own source.cell.create
    // payloads from body.cells. It must forward `metadata` to the projection,
    // or per-row attachments (OBS frame images) silently vanish even though the
    // single-event dispatcher persists them. Found via live OBS import QA.
    const token = await leadToken()
    const { db, rows } = await makeTestDb()

    const attachments = [
      { type: 'image', url: 'https://cdn.door43.org/obs/jpg/360px/obs-en-01-01.jpg', alt: 'OBS Image' },
    ]
    const importManifest = {
      version: 1,
      profileId: 'builtin:obs',
      profileVersion: '1',
      deterministic: true,
      fidelity: 'content-only',
      unitCount: 1,
      warningCounts: {},
    }
    const unitProvenance = {
      version: 1,
      profileId: 'builtin:obs',
      profileVersion: '1',
      unitKey: 'sequence:OBS 1:1',
      kind: 'segment',
      displayLabel: '1',
      address: { scheme: 'sequence', index: 1 },
      sourceLocator: { kind: 'sequence', index: 1 },
      physicalOrder: 0,
      fidelity: 'content-only',
    }
    const body = {
      projectId: PROJECT_ID,
      fileId: FILE_ID,
      file: {
        id: 'f-obs',
        name: 'Open Bible Stories',
        fileType: 'obs',
        role: 'source',
        kind: 'story',
        importFormat: 'json',
        parserVersion: 'builtin:obs@1',
        importManifest,
      },
      cells: [
        {
          id: 'obs-evt-1',
          cellId: 'OBS 1:1',
          value: 'This is how God made everything in the beginning.',
          canonicalRef: 'OBS 1:1',
          type: 'text',
          metadata: { attachments, aquillaImport: unitProvenance },
        },
      ],
    }
    const req = new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    })
    const res = await handleBulkImportRequest(req, makeEnv(db))
    expect(res?.status).toBe(200)

    const cellRows = await rows('cells')
    expect(cellRows).toHaveLength(1)
    const meta = cellRows[0].metadata
    // Postgres JSONB may surface as an object or a JSON string depending on driver.
    const parsed = typeof meta === 'string' ? JSON.parse(meta) : meta
    expect(parsed).toEqual({ attachments, aquillaImport: unitProvenance })

    const fileRows = await rows('files')
    const fileMeta = typeof fileRows[0].meta === 'string'
      ? JSON.parse(fileRows[0].meta)
      : fileRows[0].meta
    expect(fileMeta.aquillaImport).toEqual(importManifest)
    expect(fileRows[0]).toMatchObject({ role: 'source', kind: 'story' })
    expect(fileMeta).toMatchObject({ importFormat: 'json', parserVersion: 'builtin:obs@1' })
  })

  it('persists corpusMarker on files.meta so sidebar folders survive reload', async () => {
    const token = await leadToken()
    const { db, rows } = await makeTestDb()
    const req = new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        file: {
          id: 'f-thb',
          name: 'Genesis',
          fileType: 'idml',
          parserVersion: 'builtin:biblica-treasure-hunt@1',
          corpusMarker: 'Treasure Hunt Bible',
        },
        cells: [{ id: 'thb-evt-1', cellId: 'note-1', value: 'A fact about Genesis.' }],
      }),
    })
    const res = await handleBulkImportRequest(req, makeEnv(db))
    expect(res?.status).toBe(200)
    const fileRows = await rows('files')
    const fileMeta = typeof fileRows[0].meta === 'string'
      ? JSON.parse(fileRows[0].meta)
      : fileRows[0].meta
    expect(fileMeta.corpusMarker).toBe('Treasure Hunt Bible')
    expect(fileMeta.parserVersion).toBe('builtin:biblica-treasure-hunt@1')
  })

  it('duplicate cellIds within one chunk dedupe last-wins (multi-row ON CONFLICT safety)', async () => {
    // Postgres rejects a multi-row INSERT … ON CONFLICT DO UPDATE that touches
    // the same row twice; the bulk builder dedupes by cellId keeping the LAST
    // occurrence, matching what sequential per-row upserts produced.
    const token = await leadToken()
    const { db, rows } = await makeTestDb()

    const body = {
      projectId: PROJECT_ID,
      fileId: FILE_ID,
      file: { id: 'f-evt', name: 'GEN.usfm', fileType: 'usfm' },
      cells: [
        { id: 'evt-a', cellId: 'GEN 1:1', value: 'first version' },
        { id: 'evt-b', cellId: 'GEN 1:1', value: 'second version' },
      ],
    }
    const req = new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    })
    const res = await handleBulkImportRequest(req, makeEnv(db))
    expect(res?.status).toBe(200)

    // Both events land in the log; the cells projection keeps the last write.
    const events = (await rows('events')).filter((e: any) => e.kind === 'source.cell.create')
    expect(events).toHaveLength(2)
    const cellRows = await rows('cells')
    expect(cellRows).toHaveLength(1)
    expect(cellRows[0]).toMatchObject({ cell_id: 'GEN 1:1', value: 'second version', event_id: 'evt-b' })
  })

  it('imports larger than one bulk statement (>1000 rows) keep seqs contiguous', async () => {
    // BULK_ROWS = 1000: 1001 cells + file.create spans two multi-row event
    // INSERTs — guards the seqBase + chunkOffset + rowOffset math.
    const token = await leadToken()
    const { db, rows } = await makeTestDb()

    const CELL_COUNT = 1001
    const req = await makeImportRequest(token, {
      idPrefix: 'big',
      cellCount: CELL_COUNT,
      includeFile: true,
    })
    const res = await handleBulkImportRequest(req, makeEnv(db))
    expect(res?.status).toBe(200)

    const events = await rows('events')
    expect(events).toHaveLength(CELL_COUNT + 1)
    const seqs = events.map((e: any) => Number(e.server_seq)).sort((a: number, b: number) => a - b)
    expect(seqs[0]).toBe(1)
    expect(seqs[seqs.length - 1]).toBe(CELL_COUNT + 1)
    expect(new Set(seqs).size).toBe(CELL_COUNT + 1)

    const cellRows = await rows('cells')
    expect(cellRows).toHaveLength(CELL_COUNT)
  })

  it('a silence-split media import past 10,000 segments finalizes, bounded (AQU-1861)', async () => {
    // Two separate ceilings used to fail this import at its very last step,
    // after every byte was uploaded and every cell written:
    //   1. a flat `> 10_000 attachments` rejection (400), and
    //   2. the finalize's SINGLE events INSERT — 12 bound values per row, so
    //      past ~5,461 attachments postgres.js refused to send the statement
    //      at all (MAX_PARAMETERS_EXCEEDED), which the old cap sat above.
    // A long recording split by silence detection routinely produces more
    // segments than this, so the whole import died at finalize.
    const SEGMENTS = 12_000
    const token = await leadToken()
    let widestEventsInsert = 0
    let widestBind = 0
    const { db, rows } = await makeTestDb({}, {
      onStatement: (sql, params) => {
        widestBind = Math.max(widestBind, params.length)
        if (/INSERT INTO events\b/.test(sql)) {
          widestEventsInsert = Math.max(widestEventsInsert, params.length)
        }
      },
    })

    // The segment cells, staged (invisible) until the finalize reveals them.
    for (let offset = 0; offset < SEGMENTS; offset += 4_000) {
      const chunk = Array.from({ length: Math.min(4_000, SEGMENTS - offset) }, (_, i) => ({
        id: `seg-evt-${offset + i}`,
        cellId: `seg-cell-${offset + i}`,
        value: `segment ${offset + i}`,
        medium: 'media',
      }))
      const body: Record<string, unknown> = { projectId: PROJECT_ID, fileId: FILE_ID, cells: chunk }
      if (offset === 0) {
        body.file = { id: 'seg-file-evt', name: 'long-recording.wav', fileType: 'audio' }
        body.stageEventId = 'seg-file-stage'
      }
      expect((await handleBulkImportRequest(new Request('https://worker/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      }), makeEnv(db)))?.status).toBe(200)
    }
    expect((await rows<any>('files'))[0].deleted_at).not.toBeNull()

    // The one uploaded clip every segment's window points into.
    await db.prepare(
      `INSERT INTO artifacts (
         id, project_id, uploaded_by_user_id, credential_id, name, content_type,
         size_bytes, sha256, r2_key, file_id, kind, audio_id, metadata
       ) VALUES (?::uuid, ?, '1', NULL, 'long-recording.wav', 'audio/wav', 3, ?, ?, ?, 'audio', 'long.wav', '{}'::jsonb)`,
    ).bind(
      '01900000-0000-7000-8000-000000000861',
      PROJECT_ID,
      'b'.repeat(64),
      'projects/proj-race/files/file-race/audio/long.wav',
      FILE_ID,
    ).run()

    widestEventsInsert = 0
    widestBind = 0
    const publish = await handleBulkImportRequest(new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        cells: [],
        complete: true,
        publishEventId: 'seg-file-publish',
        attachments: Array.from({ length: SEGMENTS }, (_, i) => ({
          id: `seg-attach-${i}`,
          cellId: `seg-cell-${i}`,
          audioId: 'long.wav',
          url: 'frontier-audio://long.wav',
          slot: 'recording',
          role: 'source',
          mimeType: 'audio/wav',
          trimStartMs: i * 1_000,
          trimEndMs: (i + 1) * 1_000,
        })),
      }),
    }), makeEnv(db))

    expect(publish?.status).toBe(200)
    // The file is live and EVERY segment carries its clip window — the import
    // finalized whole, not partially.
    expect((await rows<any>('files'))[0].deleted_at).toBeNull()
    expect(await rows('cell_audio')).toHaveLength(SEGMENTS)
    expect((await rows<any>('events')).filter((event) => event.kind === 'cell.audio.attach'))
      .toHaveLength(SEGMENTS)

    // And it got there in statements whose bind count does not grow with the
    // segment count — the fix is more statements, not wider ones.
    expect(widestEventsInsert).toBe(EVENT_INSERT_BULK_ROWS * 12)
    expect(widestBind).toBeLessThanOrEqual(DRIVER_MAX_BIND_PARAMS)
  }, 240_000)

  it('rawSource side-car lands in file_source_blobs on Postgres', async () => {
    const token = await leadToken()
    const { db, rows } = await makeTestDb()

    const rawSource = '\\id GEN\n\\c 1\n\\v 1 In the beginning...'
    const body = {
      projectId: PROJECT_ID,
      fileId: FILE_ID,
      file: { id: 'file-evt-1', name: 'GEN.usfm', fileType: 'usfm' },
      cells: [{ id: 'cell-evt-1', cellId: 'cell-1', value: 'In the beginning...' }],
      rawSource,
      rawSourceFormat: 'usfm',
    }
    const req = new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    })
    const res = await handleBulkImportRequest(req, makeEnv(db))
    expect(res?.status).toBe(200)

    const blobRows = await rows('file_source_blobs')
    expect(blobRows).toHaveLength(1)
    expect(blobRows[0]).toMatchObject({ file_id: FILE_ID, format: 'usfm', raw_source: rawSource })
  })
})

// [Pen test] Input validation & injection attacks — bulk import previously
// accepted an unbounded `cells[]` array and unbounded per-field string/JSON
// sizes, letting a single authenticated request fan out into an oversized
// batch write against the shared single-writer DB, or persist arbitrarily
// large blobs into a `cells` row every collaborator re-fetches.
describe('POST /import — request-size and field-type limits', () => {
  it('rejects a cells[] array over the per-request cap', async () => {
    const token = await leadToken()
    const { db } = await makeTestDb()

    const cells = Array.from({ length: 5001 }, (_, i) => ({
      id: `oversize-evt-${i}`,
      cellId: `oversize-cell-${i}`,
      value: 'x',
    }))
    const req = new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ projectId: PROJECT_ID, fileId: FILE_ID, cells }),
    })
    const res = await handleBulkImportRequest(req, makeEnv(db))
    expect(res?.status).toBe(413)
  })

  it('rejects an oversized rawSource', async () => {
    const token = await leadToken()
    const { db } = await makeTestDb()

    const req = new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        file: { id: 'file-evt-big', name: 'GEN.usfm', fileType: 'usfm' },
        cells: [],
        rawSource: 'x'.repeat(51 * 1024 * 1024),
        rawSourceFormat: 'usfm',
      }),
    })
    const res = await handleBulkImportRequest(req, makeEnv(db))
    expect(res?.status).toBe(413)
  })

  it('rejects a cell.value that is not a string', async () => {
    const token = await leadToken()
    const { db } = await makeTestDb()

    const req = new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        cells: [{ id: 'evt-1', cellId: 'cell-1', value: { not: 'a string' } }],
      }),
    })
    const res = await handleBulkImportRequest(req, makeEnv(db))
    expect(res?.status).toBe(400)
  })

  it('rejects an oversized cell.value', async () => {
    const token = await leadToken()
    const { db } = await makeTestDb()

    const req = new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        cells: [{ id: 'evt-1', cellId: 'cell-1', value: 'x'.repeat(257 * 1024) }],
      }),
    })
    const res = await handleBulkImportRequest(req, makeEnv(db))
    expect(res?.status).toBe(413)
  })

  it('rejects a non-object cell.metadata', async () => {
    const token = await leadToken()
    const { db } = await makeTestDb()

    const req = new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        fileId: FILE_ID,
        cells: [{ id: 'evt-1', cellId: 'cell-1', value: 'ok', metadata: ['not', 'an', 'object'] }],
      }),
    })
    const res = await handleBulkImportRequest(req, makeEnv(db))
    expect(res?.status).toBe(400)
  })

  it('still accepts a well-formed request under all limits', async () => {
    const token = await leadToken()
    const { db, rows } = await makeTestDb()

    const req = await makeImportRequest(token, { idPrefix: 'ok', cellCount: 3, includeFile: true })
    const res = await handleBulkImportRequest(req, makeEnv(db))
    expect(res?.status).toBe(200)
    expect(await rows('cells')).toHaveLength(3)
  })
})

// AQU-744: staged imports (AQU-635) create the file tombstoned and reveal it
// only at finalize — so the finalize that applies file.restore must broadcast
// fileCreated: true, or a client whose file list was fetched during the staged
// window never refetches and the imported file stays invisible until a hard
// reload. The first chunk's create-time frame fires while the row is still
// hidden, so it cannot carry the reveal.
describe('POST /import — ProjectSync inventory notifications (AQU-744)', () => {
  interface ProgressFrame { t: string; project: string; file: string; fileCreated: boolean }

  function makeNotifyEnv(db: AquillaDb) {
    const frames: ProgressFrame[] = []
    const waits: Promise<unknown>[] = []
    const env = {
      AQUILLA_PG: db,
      SYNC_SECRET_KEY: SECRET,
      ProjectSync: {
        idFromName: (name: string) => name,
        get: () => ({
          fetch: async (_url: string, init?: { body?: BodyInit }) => {
            frames.push(JSON.parse(String(init?.body)) as ProgressFrame)
            return new Response('ok')
          },
        }),
      } as unknown as DurableObjectNamespace,
    }
    const ctx = {
      waitUntil: (p: Promise<unknown>) => { waits.push(p) },
      passThroughOnException: () => {},
    } as ExecutionContext
    const settled = async () => { await Promise.all(waits) }
    return { env, ctx, frames, settled }
  }

  async function send(body: Record<string, unknown>, token: string, env: object, ctx: ExecutionContext) {
    const req = new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    })
    return handleBulkImportRequest(req, env, ctx)
  }

  it('signals inventory change on the reveal finalize, and never on intermediate chunks', async () => {
    const token = await leadToken()
    const { db } = await makeTestDb()
    const { env, ctx, frames, settled } = makeNotifyEnv(db)

    // First chunk: file.create + stage tombstone.
    expect((await send({
      projectId: PROJECT_ID,
      fileId: FILE_ID,
      file: { id: 'file-evt-1', name: 'staged.usfm', fileType: 'usfm' },
      stageEventId: 'stage-evt-1',
      cells: [{ id: 'evt-a', cellId: 'cell-a', value: 'alpha' }],
    }, token, env, ctx))?.status).toBe(200)

    // Intermediate chunk: cells only — must stay silent.
    expect((await send({
      projectId: PROJECT_ID,
      fileId: FILE_ID,
      cells: [{ id: 'evt-b', cellId: 'cell-b', value: 'beta' }],
    }, token, env, ctx))?.status).toBe(200)

    // Reveal finalize: applies file.restore — must signal an inventory change.
    expect((await send({
      projectId: PROJECT_ID,
      fileId: FILE_ID,
      cells: [],
      complete: true,
      publishEventId: 'publish-evt-1',
    }, token, env, ctx))?.status).toBe(200)

    await settled()
    expect(frames).toEqual([
      { t: 'file.progress.updated', project: PROJECT_ID, file: FILE_ID, fileCreated: true },
      { t: 'file.progress.updated', project: PROJECT_ID, file: FILE_ID, fileCreated: true },
    ])
  })

  it('a finalize without a reveal stays a progress-only frame', async () => {
    const token = await leadToken()
    const { db } = await makeTestDb()
    const { env, ctx, frames, settled } = makeNotifyEnv(db)

    expect((await send({
      projectId: PROJECT_ID,
      fileId: FILE_ID,
      file: { id: 'file-evt-2', name: 'plain.usfm', fileType: 'usfm' },
      cells: [{ id: 'evt-c', cellId: 'cell-c', value: 'gamma' }],
    }, token, env, ctx))?.status).toBe(200)

    expect((await send({
      projectId: PROJECT_ID,
      fileId: FILE_ID,
      cells: [],
      complete: true,
    }, token, env, ctx))?.status).toBe(200)

    await settled()
    expect(frames.map((frame) => frame.fileCreated)).toEqual([true, false])
  })

  it('notifies live downstreams with link.upstream-changed on finalize, never on staged chunk 0', async () => {
    __resetLinkNotifyStateForTests()
    const token = await leadToken()
    const { db } = await makeTestDb()
    // Seed a live downstream linked to PROJECT_ID.
    await db
      .prepare(
        `INSERT INTO projects (id, name, created_by, source_project_id, source_link_mode, source_link_consumes, source_link_cursor)
         VALUES ('proj-down', 'Downstream', 1, ?, 'live', 'source', 0)`,
      )
      .bind(PROJECT_ID)
      .run()
    const { env, ctx, frames, settled } = makeNotifyEnv(db)

    // Staged chunk 0 must NOT notify live downstreams yet (file is still hidden).
    expect((await send({
      projectId: PROJECT_ID,
      fileId: FILE_ID,
      file: { id: 'file-evt-link-1', name: 'mod2.idml', fileType: 'idml' },
      stageEventId: 'stage-evt-link-1',
      cells: [{ id: 'evt-link-a', cellId: 'cell-a', value: 'alpha' }],
    }, token, env, ctx))?.status).toBe(200)
    await settled()
    expect(frames.filter((f) => f.t === 'link.upstream-changed')).toHaveLength(0)

    // Finalize reveal notifies the live downstream with filesChanged: true.
    expect((await send({
      projectId: PROJECT_ID,
      fileId: FILE_ID,
      cells: [],
      complete: true,
      publishEventId: 'publish-evt-link-1',
    }, token, env, ctx))?.status).toBe(200)
    await settled()
    const linkFrames = frames.filter((f) => f.t === 'link.upstream-changed')
    expect(linkFrames).toHaveLength(1)
    expect(linkFrames[0]).toMatchObject({
      t: 'link.upstream-changed',
      project: 'proj-down',
      upstream: PROJECT_ID,
      fileIds: [FILE_ID],
      filesChanged: true,
    })
  })
})

// AQU-1858: the route used to call request.json() before it looked at the
// Authorization header or any size limit, so an unauthenticated caller could
// make a Worker isolate materialize ~90 MB of JSON — evicting every other
// request sharing that isolate — for a request that was always going to be
// refused. Auth, the role floor and the body ceiling now all run first.
//
// The streaming cap itself (a chunked body with no declared length) is
// covered at its own boundary in shared/http-body-limit.test.ts; these tests
// prove the route routes through that gate, and that it does so before
// reading.
describe('POST /import — gated before the body is read (AQU-1858)', () => {
  /** A body stream that records whether anything was ever pulled from it. */
  function unreadableBody(): { body: ReadableStream<Uint8Array>; pulled: () => boolean } {
    let pulled = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled = true
        controller.enqueue(new TextEncoder().encode('{}'))
        controller.close()
      },
    }, new CountQueuingStrategy({ highWaterMark: 0 }))
    return { body, pulled: () => pulled }
  }

  function streamingRequest(
    body: ReadableStream<Uint8Array>,
    headers: Record<string, string>,
  ): Request {
    return new Request('https://worker/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
      // Node/workerd both require this for a streamed request body.
      duplex: 'half',
    } as RequestInit)
  }

  it('rejects a missing token with 401 without touching the body', async () => {
    const { db } = await makeTestDb()
    const { body, pulled } = unreadableBody()

    const res = await handleBulkImportRequest(streamingRequest(body, {}), makeEnv(db))

    expect(res?.status).toBe(401)
    expect(pulled()).toBe(false)
  })

  it('rejects a too-low role with 403 without touching the body', async () => {
    const { db } = await makeTestDb()
    const contributor = await makeTestToken(SECRET, {
      projectId: PROJECT_ID,
      fileId: FILE_ID,
      role: 400, // contributor — below PROJECT_LEAD
    })
    const { body, pulled } = unreadableBody()

    const res = await handleBulkImportRequest(
      streamingRequest(body, { Authorization: `Bearer ${contributor}` }),
      makeEnv(db),
    )

    expect(res?.status).toBe(403)
    expect(pulled()).toBe(false)
  })

  it('rejects an oversize Content-Length with 413 without touching the body', async () => {
    const { db } = await makeTestDb()
    const token = await leadToken()
    const { body, pulled } = unreadableBody()

    const res = await handleBulkImportRequest(
      streamingRequest(body, {
        Authorization: `Bearer ${token}`,
        'content-length': String(MAX_IMPORT_REQUEST_BODY_BYTES + 1),
      }),
      makeEnv(db),
    )

    expect(res?.status).toBe(413)
    expect(await res?.json()).toMatchObject({ maxBytes: MAX_IMPORT_REQUEST_BODY_BYTES })
    expect(pulled()).toBe(false)
  })

  it('still accepts a normal bulk import at a legitimate size', async () => {
    const { db } = await makeTestDb()
    const token = await leadToken()

    const res = await handleBulkImportRequest(
      await makeImportRequest(token, { idPrefix: 'gated', cellCount: 3, includeFile: true }),
      makeEnv(db),
    )

    expect(res?.status).toBe(200)
    expect(await res?.json()).toEqual({ accepted: 3, fileId: FILE_ID })
  })

  it('rejects a token scoped to another file with 403', async () => {
    const { db } = await makeTestDb()
    const otherFile = await makeTestToken(SECRET, {
      projectId: PROJECT_ID,
      fileId: 'some-other-file',
      role: 500,
    })

    const res = await handleBulkImportRequest(
      await makeImportRequest(otherFile, { idPrefix: 'scoped', cellCount: 1 }),
      makeEnv(db),
    )

    expect(res?.status).toBe(403)
    expect(await res?.text()).toBe('token scoped to different file')
  })
})
