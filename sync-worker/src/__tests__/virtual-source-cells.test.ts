// AQU-2459 Phase B: Pure virtual source cells end-to-end integration tests.
//
// Proves the full contract on real Postgres (PGlite) + R2 manifest store:
//   1. Virtual import writes ZERO `side = 'source'` rows into Postgres `cells`
//      while keeping `files.*_count` and `file_section_progress` (file/section/book)
//      accurate in JS.
//   2. `GET /cells` serves source cells from the R2 manifest with `sourceContentHash`,
//      paired cleanly with sparse Postgres `side = 'target'` rows.
//   3. `POST /events` accepts `target.cell.commit` pinned with `sourceEventId` +
//      `sourceContentHash` against virtual source cells (0 Postgres source rows),
//      updates counters/progress without zeroing them, and `GET /stale-source`
//      flags edits via contentHash and clears staleness automatically on revert.
//   4. Sparse manual source edit materializes ONLY the 1 edited cell and folds
//      back to 0 source rows on the next revision.
//   5. Search (`GET /search`), USFM export (`buildUsfmExportPlan`), by-ref
//      (`GET /cells/by-ref`), section detail (`GET /progress/sections/:key`),
//      and projection rebuild (`POST /admin/rebuild`) all work with 0 source rows.
//   6. Project-level batch artifact binding & batch publish endpoints handle
//      multi-book Paratext projects in 1 request each.

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('partyserver', () => ({
  getServerByName: vi.fn().mockResolvedValue({
    fetch: vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 })),
  }),
}))

import { handleRevisionsRequest } from '../events/revisions-route'
import { handleBulkImportRequest } from '../events/import-route'
import { handleCellsReadRequest } from '../events/cells-read-route'
import { buildVirtualFileProgressStmts } from '../events/virtual-progress'
import { EMPTY_LINE_VOTES_FILES_SQL, recountEmptyLineVotes, type EmptyLineVotesFile } from '../events/empty-line-votes-recount'
import { handleEventsWriteRequest } from '../events/route'
import { handleStaleSourceRequest } from '../events/stale-source-route'
import { handleSearchReadRequest } from '../events/search-route'
import { handleCellsByRefRequest } from '../events/cells-by-ref-route'
import { handleProgressReadRequest } from '../events/progress-read-route'
import { handleRebuildProjectionRequest } from '../events/rebuild'
import { handleSourceUploadRequest } from '../events/source-upload-route'
import { handleImportReconcileRequest } from '../events/import-reconcile-route'
import { handleExternalChangesetsRequest } from '../external/changesets-route'
import { buildUsfmExportPlan } from '../events/usfm-export-plan'
import { mintApiToken } from '../../../db/shared/api-credentials'
import { makeTestDb } from './helpers/pg-test-db'
import { makeTestToken } from './helpers/auth'
import { resetVirtualSourceCacheForTests } from '../../../db/shared/virtual-source-store'
import { ASSIGNMENT_MEMBER_CELLS_SQL } from '../../../db/shared/assignment-member-cells-sql'

const SECRET = 'virtual-test-secret'
const ADMIN = 'virtual-admin-secret'
const PROJECT = 'p-virt'
const FILE_GEN = '018f6b2e-1c2a-7a2e-9a0e-5c0c7a1d2b11'
const FILE_EXO = '018f6b2e-1c2a-7a2e-9a0e-5c0c7a1d2b22'
const SHA_1 = '1'.repeat(64)
const SHA_2 = '2'.repeat(64)
const SHA_3 = '3'.repeat(64)

function makeStubBucket() {
  const store = new Map<string, ArrayBuffer>()
  const toBuffer = async (value: unknown): Promise<ArrayBuffer> => {
    if (value instanceof ReadableStream) return new Response(value).arrayBuffer()
    if (typeof value === 'string') return new TextEncoder().encode(value).buffer as ArrayBuffer
    if (value instanceof Uint8Array) return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer
    return value as ArrayBuffer
  }
  return {
    async put(key: string, value: unknown) {
      const body = await toBuffer(value)
      store.set(key, body)
      return { size: body.byteLength }
    },
    async get(key: string) {
      const obj = store.get(key)
      if (!obj) return null
      return { arrayBuffer: async () => obj, text: async () => new TextDecoder().decode(obj) }
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k)
    },
  } as unknown as R2Bucket
}

const verseUnit = (i: number, ref: string, text: string, type = 'verse') => ({
  unitKey: ref,
  positional: false,
  text,
  canonicalRef: ref,
  type,
  sequenceIndex: i,
})

beforeEach(() => {
  resetVirtualSourceCacheForTests()
})

describe('AQU-2459 Phase B: pure virtual source cells', () => {
  it('writes ZERO source rows to Postgres, serves cells/progress/search/export/by-ref, and handles hash-based staleness + revert + rebuild', async () => {
    const { db, rows } = await makeTestDb({
      projects: [{ id: PROJECT, name: 'Paratext Virtual', created_by: 1 }],
      files: [
        {
          id: FILE_GEN,
          project_id: PROJECT,
          name: 'Genesis',
          event_id: 'ev-file-gen',
          meta: JSON.stringify({ parserVersion: 'builtin:usfm@1', fileType: 'usfm' }),
        },
      ],
    })
    await db
      .prepare(`INSERT INTO project_members (project_id, user_id, role_level) VALUES (?, 1, 600)`)
      .bind(PROJECT)
      .run()
    const bucket = makeStubBucket()
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE_GEN, userId: 1, role: 600, username: 'ryder' })
    const env = {
      SNAPSHOTS: bucket,
      AQUILLA_PG: db,
      SYNC_SECRET_KEY: SECRET,
      ADMIN_SECRET: ADMIN,
    }

    const postRev = (body: unknown) =>
      handleRevisionsRequest(
        new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/revisions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
        }),
        env,
      )

    // 1. Fresh virtual revision 1 (with finalizeFollows=true, followed by /import finalize)
    const rev1Res = await postRev({
      artifactSha256: SHA_1,
      stamp: 'usfm@1',
      virtual: true,
      finalizeFollows: true,
      units: [
        verseUnit(0, 'GEN 1:s1:1', 'The Creation', 'heading'),
        verseUnit(1, 'GEN 1:1', 'In the beginning God created the heavens and the earth.'),
        verseUnit(2, 'GEN 1:2', 'Now the earth was formless and empty.'),
        verseUnit(3, 'GEN 2:1', 'Thus the heavens and the earth were completed.'),
      ],
    })
    expect(rev1Res?.status).toBe(200)

    const finRes = await handleBulkImportRequest(
      new Request('https://x/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ projectId: PROJECT, fileId: FILE_GEN, cells: [], complete: true }),
      }),
      env,
    )
    expect(finRes?.status).toBe(200)

    // ZERO source rows in Postgres `cells`!
    const pgSourceCells = (await rows<{ side: string }>('cells')).filter((c) => c.side === 'source')
    expect(pgSourceCells).toHaveLength(0)

    // File counters & virtual flag set accurately from JS manifest calculation.
    const [fileRow] = await rows<{ source_virtual: boolean; head_revision_n: number; cell_count: number; structural_cell_count: number }>('files')
    expect(fileRow.source_virtual).toBe(true)
    expect(fileRow.head_revision_n).toBe(1)
    expect(fileRow.cell_count).toBe(4)
    expect(fileRow.structural_cell_count).toBe(1)

    // 2. GET /cells reads from manifest in order with sourceContentHash.
    const cellsRes = await handleCellsReadRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/cells?paired=1`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    )
    expect(cellsRes?.status).toBe(200)
    const cellsBody = (await cellsRes!.json()) as {
      cells: Array<{ cellId: string; side: string; canonicalRef: string; value: string; eventId: string; sourceContentHash?: string }>
      total: number
    }
    expect(cellsBody.total).toBe(4)
    expect(cellsBody.cells.map((c) => c.canonicalRef)).toEqual(['GEN 1:s1:1', 'GEN 1:1', 'GEN 1:2', 'GEN 2:1'])
    const v1 = cellsBody.cells[1]
    const v2 = cellsBody.cells[2]
    const v3 = cellsBody.cells[3]
    expect(v1.sourceContentHash).toBeTruthy()
    expect(v2.sourceContentHash).toBeTruthy()

    // 3. Commit targets pinned by sourceEventId + sourceContentHash via POST /events.
    const commitRes = await handleEventsWriteRequest(
      new Request('https://x/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          events: [
            {
              id: '018f6b2e-0000-7000-8000-000000000001',
              schemaVersion: 1,
              projectId: PROJECT,
              fileId: FILE_GEN,
              cellId: v1.cellId,
              parentId: null,
              kind: 'target.cell.commit',
              payload: {
                value: 'Au commencement Dieu créa les cieux et la terre.',
                sourceEventId: v1.eventId,
                sourceContentHash: v1.sourceContentHash,
                targetLang: '',
              },
              clientTs: Date.now(),
            },
            {
              id: '018f6b2e-0000-7000-8000-000000000002',
              schemaVersion: 1,
              projectId: PROJECT,
              fileId: FILE_GEN,
              cellId: v2.cellId,
              parentId: null,
              kind: 'target.cell.commit',
              payload: {
                value: 'La terre était informe et vide.',
                sourceEventId: v2.eventId,
                sourceContentHash: v2.sourceContentHash,
                targetLang: '',
              },
              clientTs: Date.now(),
            },
          ],
        }),
      }),
      env,
    )
    expect(commitRes?.status).toBe(200)
    const commitBody = (await commitRes!.json()) as { accepted: string[]; rejected: unknown[] }
    expect(commitBody.rejected).toEqual([])
    expect(commitBody.accepted).toHaveLength(2)

    // Counters updated cleanly via virtual-progress without zeroing cell_count!
    const [fileAfterCommit] = await rows<{ cell_count: number; filled_count: number }>('files')
    expect(fileAfterCommit.cell_count).toBe(4)
    expect(fileAfterCommit.filled_count).toBe(2)

    // Still ZERO source rows in Postgres!
    expect((await rows<{ side: string }>('cells')).filter((c) => c.side === 'source')).toHaveLength(0)

    // 4. USFM export, Search, By-Ref, and Section Progress Detail all work on virtual file!
    const exportPlan = await buildUsfmExportPlan(db, PROJECT, FILE_GEN, '', {}, bucket)
    expect(exportPlan.overrides.get('GEN 1:1')).toBe('Au commencement Dieu créa les cieux et la terre.')

    const searchRes = await handleSearchReadRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/search?q=formless`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    )
    expect(searchRes?.status).toBe(200)
    const searchBody = (await searchRes!.json()) as { results: Array<{ cellId: string; side: string; pairedValue: string | null }>; total: number }
    expect(searchBody.total).toBe(1)
    expect(searchBody.results[0]).toMatchObject({
      cellId: v2.cellId,
      side: 'source',
      pairedValue: 'La terre était informe et vide.',
    })

    // Target-side search on a virtual file must report each cell's real 1-based
    // visible row position from the manifest (not Postgres's fallback `1`).
    const targetSearchRes = await handleSearchReadRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/search?q=informe&side=target&fileId=${FILE_GEN}`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    )
    expect(targetSearchRes?.status).toBe(200)
    const targetSearchBody = (await targetSearchRes!.json()) as {
      results: Array<{ cellId: string; side: string; position: number | null }>
    }
    expect(targetSearchBody.results).toEqual([
      expect.objectContaining({
        cellId: v2.cellId,
        side: 'target',
        position: 3,
      }),
    ])

    const byRefRes = await handleCellsByRefRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/cells/by-ref?files=${FILE_GEN}&refs=${encodeURIComponent('GEN 1:1')}`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    )
    expect(byRefRes?.status).toBe(200)
    const byRefBody = (await byRefRes!.json()) as { cells: Array<{ side: string; canonicalRef: string }> }
    expect(byRefBody.cells.some((c) => c.side === 'source' && c.canonicalRef === 'GEN 1:1')).toBe(true)

    const sectionRes = await handleProgressReadRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/progress/sections/${encodeURIComponent('GEN 1')}`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    )
    expect(sectionRes?.status).toBe(200)
    const sectionBody = (await sectionRes!.json()) as { verses: Array<{ cellId: string; filled: boolean }> }
    expect(sectionBody.verses.length).toBeGreaterThanOrEqual(2)
    expect(sectionBody.verses.find((v) => v.cellId === v1.cellId)?.filled).toBe(true)

    // 5. Revision 2 edits GEN 1:2, leaves GEN 1:1 unchanged, deletes GEN 2:1.
    const rev2Res = await postRev({
      artifactSha256: SHA_2,
      stamp: 'usfm@1',
      units: [
        verseUnit(0, 'GEN 1:s1:1', 'The Creation', 'heading'),
        verseUnit(1, 'GEN 1:1', 'In the beginning God created the heavens and the earth.'),
        verseUnit(2, 'GEN 1:2', 'Now the earth was completely formless and void.'),
      ],
    })
    expect(rev2Res?.status).toBe(200)
    expect((await rows<{ side: string }>('cells')).filter((c) => c.side === 'source')).toHaveLength(0)

    const stale2Res = await handleStaleSourceRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/stale-source`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    )
    const stale2 = (await stale2Res!.json()) as { staleCellIds: string[]; tombstonedCellIds: string[] }
    expect(stale2.staleCellIds).toEqual([v2.cellId])
    expect(stale2.tombstonedCellIds).toEqual([v3.cellId])

    // 6. Revision 3 REVERTS GEN 1:2 back to original text → automatically fresh via contentHash!
    const rev3Res = await postRev({
      artifactSha256: SHA_3,
      stamp: 'usfm@1',
      units: [
        verseUnit(0, 'GEN 1:s1:1', 'The Creation', 'heading'),
        verseUnit(1, 'GEN 1:1', 'In the beginning God created the heavens and the earth.'),
        verseUnit(2, 'GEN 1:2', 'Now the earth was formless and empty.'),
      ],
    })
    expect(rev3Res?.status).toBe(200)

    const stale3Res = await handleStaleSourceRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/stale-source`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    )
    const stale3 = (await stale3Res!.json()) as { staleCellIds: string[] }
    expect(stale3.staleCellIds).toEqual([])

    // 7. Manual sparse source edit materializes ONLY 1 row in Postgres, visible on GET /cells.
    const editSrcRes = await handleEventsWriteRequest(
      new Request('https://x/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          events: [
            {
              id: '018f6b2e-0000-7000-8000-000000000009',
              schemaVersion: 1,
              projectId: PROJECT,
              fileId: FILE_GEN,
              cellId: v1.cellId,
              parentId: v1.eventId,
              kind: 'source.cell.commit',
              payload: { value: 'In the very beginning God created the heavens and the earth.' },
              clientTs: Date.now(),
            },
          ],
        }),
      }),
      env,
    )
    expect(editSrcRes?.status).toBe(200)
    expect((await rows<{ side: string }>('cells')).filter((c) => c.side === 'source')).toHaveLength(1)

    const cellsAfterEdit = (await (
      await handleCellsReadRequest(
        new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/cells?side=source`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
        env,
      )
    )!.json()) as { cells: Array<{ cellId: string; value: string }> }
    expect(cellsAfterEdit.cells.find((c) => c.cellId === v1.cellId)?.value).toBe(
      'In the very beginning God created the heavens and the earth.',
    )

    // 8. Projection rebuild preserves virtual mode with 0 source rows for revisioned state!
    const rebuildRes = await handleRebuildProjectionRequest(
      new Request(`https://x/admin/projects/${PROJECT}/rebuild-projection`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ADMIN}` },
      }),
      env,
    )
    expect(rebuildRes?.status).toBe(200)
    const [fileAfterRebuild] = await rows<{ source_virtual: boolean; cell_count: number; filled_count: number }>('files')
    expect(fileAfterRebuild.source_virtual).toBe(true)
    expect(fileAfterRebuild.cell_count).toBe(3)
    expect(fileAfterRebuild.filled_count).toBe(2)
  })

  it('cast.assign on a virtual source file writes cast_name onto the line (AQU-2876)', async () => {
    const { db, rows } = await makeTestDb({
      projects: [{ id: PROJECT, name: 'Cast Virtual', created_by: 1 }],
      files: [
        {
          id: FILE_GEN,
          project_id: PROJECT,
          name: 'Episode',
          event_id: 'ev-file-gen',
          meta: JSON.stringify({ parserVersion: 'builtin:vtt@1', fileType: 'vtt' }),
        },
      ],
    })
    await db
      .prepare(`INSERT INTO project_members (project_id, user_id, role_level) VALUES (?, 1, 600)`)
      .bind(PROJECT)
      .run()
    const bucket = makeStubBucket()
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE_GEN, userId: 1, role: 600, username: 'ryder' })
    const env = { SNAPSHOTS: bucket, AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET, ADMIN_SECRET: ADMIN }

    const revRes = await handleRevisionsRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          artifactSha256: SHA_1,
          stamp: 'vtt@1',
          virtual: true,
          finalizeFollows: true,
          units: [
            verseUnit(0, 'c1', 'Hello there.'),
            verseUnit(1, 'c2', 'I cannot sleep.'),
          ],
        }),
      }),
      env,
    )
    expect(revRes?.status).toBe(200)
    const finRes = await handleBulkImportRequest(
      new Request('https://x/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ projectId: PROJECT, fileId: FILE_GEN, cells: [], complete: true }),
      }),
      env,
    )
    expect(finRes?.status).toBe(200)
    expect((await rows<{ side: string }>('cells')).filter((c) => c.side === 'source')).toHaveLength(0)

    const cellsRes = await handleCellsReadRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/cells?side=source`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    )
    const cellsBody = (await cellsRes!.json()) as { cells: Array<{ cellId: string }> }
    const first = cellsBody.cells[0]
    const second = cellsBody.cells[1]

    const assignRes = await handleEventsWriteRequest(
      new Request('https://x/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          events: [
            {
              id: '018f6b2e-0000-7000-8000-000000000c01',
              schemaVersion: 1,
              projectId: PROJECT,
              fileId: FILE_GEN,
              cellId: first.cellId,
              parentId: null,
              kind: 'cast.assign',
              payload: { castName: 'MARY', cameraState: 'on' },
              clientTs: Date.now(),
            },
          ],
        }),
      }),
      env,
    )
    expect(assignRes?.status).toBe(200)
    const assignBody = (await assignRes!.json()) as { accepted: Array<{ id: string }>; rejected: unknown[] }
    expect(assignBody.rejected).toEqual([])
    expect(assignBody.accepted.map((a) => a.id)).toEqual(['018f6b2e-0000-7000-8000-000000000c01'])

    const sourceRows = await rows<{ cell_id: string; side: string; camera_state: string | null; metadata: { cast_name?: string } | null }>('cells')
    const materialized = sourceRows.filter((c) => c.side === 'source')
    expect(materialized.map((c) => c.cell_id)).toEqual([first.cellId])
    expect(materialized[0].camera_state).toBe('on')
    expect(materialized[0].metadata?.cast_name).toBe('MARY')

    const after = (await (
      await handleCellsReadRequest(
        new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/cells?side=source`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
        env,
      )
    )!.json()) as { cells: Array<{ cellId: string; cameraState: string | null; metadata: { cast_name?: string } | null }> }
    expect(after.cells.find((c) => c.cellId === first.cellId)).toMatchObject({
      cameraState: 'on',
      metadata: { cast_name: 'MARY' },
    })
    expect(after.cells.find((c) => c.cellId === second.cellId)?.metadata?.cast_name).toBeUndefined()
  })

  it('batch artifact binding and batch publish handle multi-book Paratext projects in one request each', async () => {
    const { db, rows } = await makeTestDb({
      projects: [{ id: PROJECT, name: 'Paratext Batch', created_by: 1 }],
      // [Pen test 2026-12-14] the token's user is a real member: the write routes re-check it live.
      project_members: [{ project_id: PROJECT, user_id: 1, role_level: 600, granted_by: 1 }],
      files: [
        { id: FILE_GEN, project_id: PROJECT, name: 'Genesis', event_id: 'ev-1', deleted_at: 1000 },
        { id: FILE_EXO, project_id: PROJECT, name: 'Exodus', event_id: 'ev-2', deleted_at: 1000 },
      ],
    })
    const artifactId = '018f6b2e-1c2a-7a2e-9a0e-5c0c7a1d2b99'
    await db
      .prepare(
        `INSERT INTO artifacts (id, project_id, uploaded_by_user_id, name, size_bytes, sha256, r2_key, file_id, kind)
         VALUES (?::uuid, ?, '1', 'paratext.zip', 128, ?, 'k', ?, 'source')`,
      )
      .bind(artifactId, PROJECT, SHA_1, FILE_GEN)
      .run()

    const bucket = makeStubBucket()
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE_GEN, role: 500, username: 'ryder' })
    const env = { SNAPSHOTS: bucket, AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET }

    // 1. Batch bind both books in ONE request.
    const bindRes = await handleSourceUploadRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/source-bindings/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          artifactId,
          bindingRole: 'support',
          profileId: 'builtin:paratext-project',
          profileVersion: '1',
          fidelity: 'preserved-only',
          bindings: [
            { fileId: FILE_GEN, memberPath: '01GEN.SFM' },
            { fileId: FILE_EXO, memberPath: '02EXO.SFM' },
          ],
        }),
      }),
      env,
    )
    expect(bindRes?.status).toBe(200)
    const bindings = await rows<{ file_id: string; member_path: string }>('artifact_bindings')
    expect(bindings.map((b) => [b.file_id, b.member_path]).sort()).toEqual([
      [FILE_GEN, '01GEN.SFM'],
      [FILE_EXO, '02EXO.SFM'],
    ])

    // 2. Batch publish both books in ONE request.
    const pubRes = await handleBulkImportRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/import/publish-batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          files: [
            { fileId: FILE_GEN, publishEventId: '018f6b2e-0000-7000-8000-0000000000a1' },
            { fileId: FILE_EXO, publishEventId: '018f6b2e-0000-7000-8000-0000000000a2' },
          ],
        }),
      }),
      env,
    )
    expect(pubRes?.status).toBe(200)
    const filesAfter = await rows<{ id: string; deleted_at: number | null }>('files')
    expect(filesAfter.every((f) => f.deleted_at === null)).toBe(true)
  })

  it('supports bilingual virtual imports (0 source rows + hash-pinned targets), virtual assignments, tombstones, and reconcile', async () => {
    const { db, rows } = await makeTestDb({
      projects: [{ id: PROJECT, name: 'Bilingual Virtual', created_by: 1 }],
      files: [
        {
          id: FILE_GEN,
          project_id: PROJECT,
          name: 'Genesis',
          event_id: 'ev-file-gen',
          meta: JSON.stringify({ parserVersion: 'builtin:paratext-bilingual@1', fileType: 'usfm' }),
        },
      ],
    })
    await db
      .prepare(`INSERT INTO project_members (project_id, user_id, role_level) VALUES (?, 1, 600)`)
      .bind(PROJECT)
      .run()
    await db
      .prepare(`INSERT INTO project_settings (project_id, settings) VALUES (?, ?)`)
      .bind(PROJECT, JSON.stringify({ cellEditingFloor: 'project_lead' }))
      .run()
    const bucket = makeStubBucket()
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE_GEN, userId: 1, role: 600, username: 'ryder' })
    const env = { SNAPSHOTS: bucket, AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET }

    // 1. Fresh bilingual virtual import: rev 1 preserves caller cellIds, then target-only /import chunk pins hashes.
    const rev1Res = await handleRevisionsRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          artifactSha256: SHA_1,
          stamp: 'builtin:paratext-bilingual@1',
          virtual: true,
          finalizeFollows: true,
          units: [
            { ...verseUnit(0, 'GEN 1:1', 'In the beginning God created the heavens.'), cellId: 'cell-gen-1-1' },
            { ...verseUnit(1, 'GEN 1:2', 'Now the earth was formless.'), cellId: 'cell-gen-1-2' },
            { ...verseUnit(2, 'GEN 2:1', 'Thus the heavens were finished.'), cellId: 'cell-gen-2-1' },
          ],
        }),
      }),
      env,
    )
    expect(rev1Res?.status).toBe(200)
    const rev1Body = (await rev1Res!.json()) as { eventId: string; revisionN: number }
    expect(rev1Body.revisionN).toBe(1)
    expect(rev1Body.eventId).toBeTruthy()

    const targetChunkRes = await handleBulkImportRequest(
      new Request('https://x/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          projectId: PROJECT,
          fileId: FILE_GEN,
          cells: [],
          targets: [
            {
              id: '018f6b2e-0000-7000-8000-0000000000b1',
              cellId: 'cell-gen-1-1',
              parentId: rev1Body.eventId,
              value: 'Au commencement Dieu créa les cieux.',
            },
            {
              id: '018f6b2e-0000-7000-8000-0000000000b2',
              cellId: 'cell-gen-1-2',
              parentId: rev1Body.eventId,
              value: 'La terre était informe.',
            },
          ],
        }),
      }),
      env,
    )
    expect(targetChunkRes?.status).toBe(200)

    const finRes = await handleBulkImportRequest(
      new Request('https://x/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ projectId: PROJECT, fileId: FILE_GEN, cells: [], complete: true }),
      }),
      env,
    )
    expect(finRes?.status).toBe(200)

    // 0 Postgres source rows, 2 target rows with source_content_hash stamped!
    const allPgCells = await rows<{ side: string; cell_id: string; source_content_hash: string | null }>('cells')
    expect(allPgCells.filter((c) => c.side === 'source')).toHaveLength(0)
    const targetRows = allPgCells.filter((c) => c.side === 'target')
    expect(targetRows).toHaveLength(2)
    expect(targetRows.every((r) => typeof r.source_content_hash === 'string' && r.source_content_hash.length > 0)).toBe(true)

    // 2. Virtual assignment (chapter-scoped on GEN 1) resolves into assignment_cells & assignment_member_cells!
    const assignRes = await handleEventsWriteRequest(
      new Request('https://x/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          events: [
            {
              id: '018f6b2e-0000-7000-8000-0000000000c1',
              schemaVersion: 1,
              projectId: PROJECT,
              fileId: FILE_GEN,
              cellId: null,
              parentId: null,
              kind: 'assignment.create',
              payload: {
                assignmentId: 'assign-gen-1',
                assigneeUserId: 1,
                scopeKind: 'chapter',
                scopeLabel: 'GEN 1',
                scope: [{ fileId: FILE_GEN, chapter: 'GEN 1' }],
              },
              clientTs: Date.now(),
            },
          ],
        }),
      }),
      env,
    )
    expect(assignRes?.status).toBe(200)
    const assignBody = (await assignRes!.json()) as { accepted: string[]; rejected: unknown[] }
    expect(assignBody.rejected).toEqual([])
    expect(assignBody.accepted).toHaveLength(1)
    const memberCells = await db
      .prepare(`SELECT cell_id, canonical_ref FROM ${ASSIGNMENT_MEMBER_CELLS_SQL} ac WHERE assignment_id = ? ORDER BY cell_id`)
      .bind('assign-gen-1')
      .all<{ cell_id: string; canonical_ref: string }>()
    expect(memberCells.results.map((r) => r.cell_id)).toEqual(['cell-gen-1-1', 'cell-gen-1-2'])

    // Two votes, one of them on a line with no text: one validated line.
    await db.prepare(`UPDATE cells SET endorsement_count = 1, validated = 1 WHERE file_id = ? AND side = 'target'`).bind(FILE_GEN).run()
    await db.prepare(`UPDATE cells SET value = '' WHERE file_id = ? AND side = 'target' AND cell_id = 'cell-gen-1-2'`).bind(FILE_GEN).run()
    await db.batch((await buildVirtualFileProgressStmts(db, bucket, { projectId: PROJECT, fileId: FILE_GEN, updatedAt: 1 }))!)
    const textVotes = await db
      .prepare(
        `SELECT p.validator_histogram AS histogram, f.approved_count FROM file_section_progress p
           JOIN lanes l ON l.id = p.lane_id AND l.role = 'target' JOIN files f ON f.id = p.file_id
          WHERE p.file_id = ? AND p.scope = 'section' AND p.section_key = 'GEN 1'`,
      )
      .bind(FILE_GEN)
      .first<{ histogram: Record<string, number>; approved_count: number }>()
    expect(textVotes).toEqual({ histogram: { '0': 1, '1': 1 }, approved_count: 1 })

    // The stored-count correction, on a file whose source is not in Postgres.
    const progressRows = async () =>
      (await rows<{ scope: string; section_key: string; lane_id: string; validator_histogram: unknown }>('file_section_progress'))
        .map((r) => `${r.scope}|${r.section_key}|${r.lane_id}|${JSON.stringify(r.validator_histogram)}`).sort()
    const right = await progressRows()
    expect(right.some((r) => r.startsWith('section|GEN 1|'))).toBe(true)
    expect(right.some((r) => r.startsWith('book|GEN|'))).toBe(true)
    // As the old projection left them: both votes counted, everywhere.
    await db.prepare(`UPDATE files SET approved_count = 2 WHERE id = ?`).bind(FILE_GEN).run()
    await db.prepare(
      `UPDATE file_section_progress SET validator_histogram = '{"1": 2}'::jsonb WHERE file_id = ? AND validator_histogram ->> '1' = '1'`,
    ).bind(FILE_GEN).run()
    const wrong = await progressRows()
    expect(wrong).not.toEqual(right)
    const { results: selected } = await db.prepare(EMPTY_LINE_VOTES_FILES_SQL).all<EmptyLineVotesFile>()
    expect(selected).toEqual([{ project_id: PROJECT, id: FILE_GEN, source_virtual: true }])
    const recount = (apply: boolean, readable = true) =>
      recountEmptyLineVotes(db, readable ? bucket : undefined, selected[0], { apply, now: 2 })
    // Its source cannot be read: left alone, never handed to the SQL recount.
    expect(await recount(true, false)).toBe('source-unavailable')
    expect(await progressRows()).toEqual(wrong)
    expect(await recount(false)).toBe('changed')
    expect(await progressRows()).toEqual(wrong)
    expect(await recount(true)).toBe('changed')
    expect(await progressRows()).toEqual(right)
    expect(Number((await rows<{ id: string; approved_count: number }>('files')).find((f) => f.id === FILE_GEN)?.approved_count)).toBe(1)
    expect(await recount(true)).toBe('already-right')
    // A chapter row its source no longer explains is kept, not pruned.
    await db.prepare(
      `INSERT INTO file_section_progress (project_id, file_id, scope, section_key, lane_id, revision, updated_at)
       SELECT project_id, file_id, 'section', 'GEN 99', lane_id, revision, updated_at FROM file_section_progress
        WHERE file_id = ? AND scope = 'file' LIMIT 1`,
    ).bind(FILE_GEN).run()
    const withExtra = await progressRows()
    expect(await recount(true)).toBe('would-lose-rows')
    expect(await progressRows()).toEqual(withExtra)
    await db.prepare(`DELETE FROM file_section_progress WHERE file_id = ? AND section_key = 'GEN 99'`).bind(FILE_GEN).run()

    // 3. Virtual source.cell.delete writes a tombstoned sparse overlay (does NOT resurrect from R2 manifest)
    //    and hides the tombstoned cell from both GET /cells and assignment_member_cells!
    const delRes = await handleEventsWriteRequest(
      new Request('https://x/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          events: [
            {
              id: '018f6b2e-0000-7000-8000-0000000000d1',
              schemaVersion: 1,
              projectId: PROJECT,
              fileId: FILE_GEN,
              cellId: 'cell-gen-1-2',
              parentId: rev1Body.eventId,
              kind: 'source.cell.delete',
              payload: {},
              clientTs: Date.now(),
            },
          ],
        }),
      }),
      env,
    )
    expect(delRes?.status).toBe(200)
    const cellsAfterDelete = (await (
      await handleCellsReadRequest(
        new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/cells?side=source`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
        env,
      )
    )!.json()) as { cells: Array<{ cellId: string }> }
    expect(cellsAfterDelete.cells.map((c) => c.cellId)).toEqual(['cell-gen-1-1', 'cell-gen-2-1'])

    const memberCellsAfterDelete = await db
      .prepare(`SELECT cell_id FROM ${ASSIGNMENT_MEMBER_CELLS_SQL} ac WHERE assignment_id = ? ORDER BY cell_id`)
      .bind('assign-gen-1')
      .all<{ cell_id: string }>()
    expect(memberCellsAfterDelete.results.map((r) => r.cell_id)).toEqual(['cell-gen-1-1'])

    // 4. Reconcile on a virtual file (`reviewChangedSource: true`) reads virtual rows, commits changes cleanly.
    const reconcileRes = await handleImportReconcileRequest(
      new Request('https://x/import/reconcile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          projectId: PROJECT,
          fileId: FILE_GEN,
          file: { id: '018f6b2e-0000-7000-8000-0000000000e1', name: 'Genesis', fileType: 'usfm' },
          reviewChangedSource: true,
          cells: [
            {
              id: '018f6b2e-0000-7000-8000-0000000000e2',
              cellId: 'cell-gen-1-1',
              anchorCellId: null,
              value: 'In the very beginning God created the heavens.',
              canonicalRef: 'GEN 1:1',
              type: 'verse',
              sequenceIndex: 0,
              metadata: { aquillaImport: { unitKey: 'GEN 1:1' } },
            },
            {
              id: '018f6b2e-0000-7000-8000-0000000000e3',
              cellId: 'cell-gen-2-1',
              anchorCellId: 'cell-gen-1-1',
              value: 'Thus the heavens were finished.',
              canonicalRef: 'GEN 2:1',
              type: 'verse',
              sequenceIndex: 1,
              metadata: { aquillaImport: { unitKey: 'GEN 2:1' } },
            },
          ],
          clientTs: Date.now(),
        }),
      }),
      env,
    )
    expect(reconcileRes?.status).toBe(200)
    const reconcileBody = (await reconcileRes!.json()) as { matched: number; changed: number; exact: number; ice: number }
    expect(reconcileBody.matched).toBe(2)
    expect(reconcileBody.exact + reconcileBody.ice).toBe(1)
    const cellsAfterReconcile = (await (
      await handleCellsReadRequest(
        new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/cells?side=source`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
        env,
      )
    )!.json()) as { cells: Array<{ cellId: string; value: string }> }
    expect(cellsAfterReconcile.cells.find((c) => c.cellId === 'cell-gen-1-1')?.value).toBe(
      'In the very beginning God created the heavens.',
    )
    expect(cellsAfterReconcile.cells.find((c) => c.cellId === 'cell-gen-2-1')?.value).toBe(
      'Thus the heavens were finished.',
    )
  })

  it('keeps the head manifest when the assignment refresh fails after the revision has committed', async () => {
    const { db, rows } = await makeTestDb({
      projects: [{ id: PROJECT, name: 'Refresh Failure', created_by: 1 }],
      files: [
        {
          id: FILE_GEN,
          project_id: PROJECT,
          name: 'Genesis',
          event_id: 'ev-file-gen',
          meta: JSON.stringify({ parserVersion: 'builtin:usfm@1', fileType: 'usfm' }),
        },
      ],
    })
    await db
      .prepare(`INSERT INTO project_members (project_id, user_id, role_level) VALUES (?, 1, 600)`)
      .bind(PROJECT)
      .run()
    const bucket = makeStubBucket()
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE_GEN, userId: 1, role: 600, username: 'ryder' })
    const env = { SNAPSHOTS: bucket, AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET }
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
    const postRev = (body: unknown) =>
      handleRevisionsRequest(
        new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/revisions`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        }),
        env,
      )

    expect(
      (
        await postRev({
          artifactSha256: SHA_1,
          stamp: 'usfm@1',
          virtual: true,
          units: [
            { ...verseUnit(0, 'GEN 1:1', 'In the beginning God created the heavens.'), cellId: 'cell-gen-1-1' },
            { ...verseUnit(1, 'GEN 1:2', 'Now the earth was formless.'), cellId: 'cell-gen-1-2' },
          ],
        })
      )?.status,
    ).toBe(200)

    // An active chapter assignment is what makes revision 2 run the refresh.
    const assignRes = await handleEventsWriteRequest(
      new Request('https://x/events', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          events: [
            {
              id: '018f6b2e-0000-7000-8000-0000000000f1',
              schemaVersion: 1,
              projectId: PROJECT,
              fileId: FILE_GEN,
              cellId: null,
              parentId: null,
              kind: 'assignment.create',
              payload: {
                assignmentId: 'assign-gen-1',
                assigneeUserId: 1,
                scopeKind: 'chapter',
                scopeLabel: 'GEN 1',
                scope: [{ fileId: FILE_GEN, chapter: 'GEN 1' }],
              },
              clientTs: Date.now(),
            },
          ],
        }),
      }),
      env,
    )
    expect(((await assignRes!.json()) as { rejected: unknown[] }).rejected).toEqual([])
    const memberCellIds = async () =>
      (
        await db
          .prepare(`SELECT cell_id FROM ${ASSIGNMENT_MEMBER_CELLS_SQL} ac WHERE assignment_id = ? ORDER BY cell_id`)
          .bind('assign-gen-1')
          .all<{ cell_id: string }>()
      ).results.map((r) => r.cell_id)
    expect(await memberCellIds()).toEqual(['cell-gen-1-1', 'cell-gen-1-2'])

    // The database refuses the refresh's writes. The revision's own batch does
    // not touch `assignment_cells`, so it still commits.
    await db
      .prepare(
        `CREATE FUNCTION refuse_assignment_refresh() RETURNS trigger LANGUAGE plpgsql AS $fn$
         BEGIN RAISE EXCEPTION 'assignment refresh refused (test)'; END $fn$`,
      )
      .run()
    await db
      .prepare(
        `CREATE TRIGGER refuse_assignment_refresh BEFORE INSERT ON assignment_cells
         FOR EACH ROW EXECUTE FUNCTION refuse_assignment_refresh()`,
      )
      .run()

    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const rev2Res = await postRev({
      artifactSha256: SHA_2,
      stamp: 'usfm@1',
      units: [
        verseUnit(0, 'GEN 1:1', 'In the beginning God created the heavens.'),
        verseUnit(1, 'GEN 1:2', 'Now the earth was formless and void.'),
      ],
    })
    const refreshFailures = errorLog.mock.calls.filter((call) => String(call[0]).includes('assignment refresh failed'))
    errorLog.mockRestore()

    // The write is reported as the success it is, and the failure is logged.
    expect(rev2Res?.status).toBe(200)
    expect(refreshFailures).toHaveLength(1)

    // Revision 2 is the head, and its manifest (the only copy of that
    // revision's source) is still in R2.
    const [fileRow] = await rows<{ head_revision_n: number }>('files')
    expect(fileRow.head_revision_n).toBe(2)
    const revisionRows = await rows<{ revision_n: number; manifest_r2_key: string }>('file_revisions')
    const headKey = revisionRows.find((r) => Number(r.revision_n) === 2)!.manifest_r2_key
    expect(await bucket.get(headKey)).not.toBeNull()

    // A fresh isolate (empty manifest cache) still reads the file.
    resetVirtualSourceCacheForTests()
    const cellsRes = await handleCellsReadRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/cells?side=source`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    )
    expect(cellsRes?.status).toBe(200)
    const cellsBody = (await cellsRes!.json()) as { cells: Array<{ cellId: string; value: string }> }
    expect(cellsBody.cells.map((c) => c.value)).toEqual([
      'In the beginning God created the heavens.',
      'Now the earth was formless and void.',
    ])

    // The assignment keeps the rows the previous revision gave it.
    expect(await memberCellIds()).toEqual(['cell-gen-1-1', 'cell-gen-1-2'])
  })

  it('a media line with wording is fresh once its translation is saved, and stale once the wording is corrected', async () => {
    const { db } = await makeTestDb({
      projects: [{ id: PROJECT, name: 'Media Virtual', created_by: 1 }],
      files: [
        {
          id: FILE_GEN,
          project_id: PROJECT,
          name: 'clip.mp4',
          event_id: 'ev-file-media',
          meta: JSON.stringify({ parserVersion: 'builtin:media@1', fileType: 'media' }),
        },
      ],
    })
    await db
      .prepare(`INSERT INTO project_members (project_id, user_id, role_level) VALUES (?, 1, 600)`)
      .bind(PROJECT)
      .run()
    const bucket = makeStubBucket()
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE_GEN, userId: 1, role: 600, username: 'ryder' })
    const env = { SNAPSHOTS: bucket, AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET }
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }

    // The shape the media importer sends (src/lib/import.ts): every segment's
    // `text` is the FILE NAME, and what a translator reads is `transcription`.
    const segment = (i: number, transcription?: string) => ({
      unitKey: `cell:seg-${i}`,
      positional: true,
      text: 'clip.mp4',
      medium: 'media',
      startMs: i * 2000,
      endMs: (i + 1) * 2000,
      sequenceIndex: i,
      cellId: `seg-${i}`,
      ...(transcription !== undefined ? { transcription } : {}),
    })
    const rev1Res = await handleRevisionsRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/revisions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          artifactSha256: SHA_1,
          stamp: 'media@1',
          virtual: true,
          finalizeFollows: true,
          units: [segment(0, 'Hello there.'), segment(1, 'How are you?'), segment(2)],
        }),
      }),
      env,
    )
    expect(rev1Res?.status).toBe(200)
    const rev1 = (await rev1Res!.json()) as { eventId: string }

    const postImport = (body: unknown) =>
      handleBulkImportRequest(new Request('https://x/import', { method: 'POST', headers, body: JSON.stringify(body) }), env)
    const postEvents = (events: unknown[]) =>
      handleEventsWriteRequest(new Request('https://x/events', { method: 'POST', headers, body: JSON.stringify({ events }) }), env)
    const sourceCells = async () =>
      (
        (await (
          await handleCellsReadRequest(
            new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/cells?side=source`, {
              headers: { Authorization: `Bearer ${token}` },
            }),
            env,
          )
        )!.json()) as { cells: Array<{ cellId: string; eventId: string; sourceContentHash?: string }> }
      ).cells
    const staleCellIds = async () =>
      (
        (await (
          await handleStaleSourceRequest(
            new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/stale-source`, {
              headers: { Authorization: `Bearer ${token}` },
            }),
            env,
          )
        )!.json()) as { staleCellIds: string[] }
      ).staleCellIds.sort()

    // Writer 1: a target-only import chunk, where the SERVER stamps the pin.
    expect(
      (
        await postImport({
          projectId: PROJECT,
          fileId: FILE_GEN,
          cells: [],
          targets: [
            { id: '018f6b2e-0000-7000-8000-0000000000a1', cellId: 'seg-1', parentId: rev1.eventId, value: 'Comment ça va ?' },
          ],
        })
      )?.status,
    ).toBe(200)
    expect((await postImport({ projectId: PROJECT, fileId: FILE_GEN, cells: [], complete: true }))?.status).toBe(200)

    // Writer 2: the editor, which pins whatever hash GET /cells handed it.
    const read = await sourceCells()
    const commit = (id: string, cellId: string, value: string) => {
      const source = read.find((c) => c.cellId === cellId)!
      return {
        id,
        schemaVersion: 1,
        projectId: PROJECT,
        fileId: FILE_GEN,
        cellId,
        parentId: null,
        kind: 'target.cell.commit',
        payload: { value, sourceEventId: source.eventId, sourceContentHash: source.sourceContentHash, targetLang: '' },
        clientTs: Date.now(),
      }
    }
    const commitRes = await postEvents([
      commit('018f6b2e-0000-7000-8000-0000000000a2', 'seg-0', 'Bonjour.'),
      // seg-2 has no wording, so its pin is the hash of the file name.
      commit('018f6b2e-0000-7000-8000-0000000000a3', 'seg-2', '(musique)'),
    ])
    expect(((await commitRes!.json()) as { rejected: unknown[] }).rejected).toEqual([])

    // Nothing has changed since any of the three were translated.
    expect(await staleCellIds()).toEqual([])

    // Correcting the wording (the editor resends the file name unchanged) is
    // a real source change for that one line (AQU-646), and only that line.
    const seg0 = read.find((c) => c.cellId === 'seg-0')!
    const correction = await postEvents([
      {
        id: '018f6b2e-0000-7000-8000-0000000000a4',
        schemaVersion: 1,
        projectId: PROJECT,
        fileId: FILE_GEN,
        cellId: 'seg-0',
        parentId: seg0.eventId,
        kind: 'source.cell.commit',
        payload: { value: 'clip.mp4', transcription: 'Hello there, friend.' },
        clientTs: Date.now(),
      },
    ])
    expect(((await correction!.json()) as { rejected: unknown[] }).rejected).toEqual([])
    expect(await staleCellIds()).toEqual(['seg-0'])
  })

  it('a character (cast.assign) on a virtual source line is kept, not lost', async () => {
    const { db, pg, rows } = await makeTestDb({
      projects: [{ id: PROJECT, name: 'Virtual cast', created_by: 1 }],
      files: [
        {
          id: FILE_GEN,
          project_id: PROJECT,
          name: 'Episode',
          event_id: 'ev-file-cast',
          meta: JSON.stringify({ parserVersion: 'builtin:helloao@1', fileType: 'helloao' }),
        },
      ],
    })
    await pg.query(`INSERT INTO users (id, username, email, password_hash) VALUES (1, 'ryder', 'ryder@x.com', 'h') ON CONFLICT (id) DO NOTHING`)
    await db.prepare(`INSERT INTO project_members (project_id, user_id, role_level) VALUES (?, 1, 700)`).bind(PROJECT).run()
    const bucket = makeStubBucket()
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE_GEN, userId: 1, role: 700, username: 'ryder' })
    const env = { SNAPSHOTS: bucket, AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET, ADMIN_SECRET: ADMIN, BASE_URL: 'https://aquilla.app' }
    const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
    const rev = await handleRevisionsRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/revisions`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          artifactSha256: SHA_1,
          stamp: 'helloao@1',
          virtual: true,
          finalizeFollows: true,
          units: [verseUnit(0, 'GEN 1:1', 'The lamp went dark.'), verseUnit(1, 'GEN 1:2', 'Third time this week.')],
        }),
      }),
      env,
    )
    expect(rev?.status).toBe(200)
    const fin = await handleBulkImportRequest(
      new Request('https://x/import', { method: 'POST', headers: auth, body: JSON.stringify({ projectId: PROJECT, fileId: FILE_GEN, cells: [], complete: true }) }),
      env,
    )
    expect(fin?.status).toBe(200)
    type Cell = { cellId: string; canonicalRef: string; cameraState?: string | null; metadata?: Record<string, unknown> | null }
    const read = async () => {
      const res = await handleCellsReadRequest(
        new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/cells`, { headers: { Authorization: `Bearer ${token}` } }),
        env,
      )
      return ((await res!.json()) as { cells: Cell[] }).cells
    }
    const [v1, v2] = await read()
    const res = await handleEventsWriteRequest(
      new Request('https://x/events', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          events: [
            {
              id: '018f6b2e-0000-7000-8000-0000000000c1',
              schemaVersion: 1,
              projectId: PROJECT,
              fileId: FILE_GEN,
              cellId: v1!.cellId,
              parentId: null,
              kind: 'cast.assign',
              payload: { castName: 'MARGARET', cameraState: 'on' },
              clientTs: Date.now(),
            },
          ],
        }),
      }),
      env,
    )
    expect(res?.status).toBe(200)
    const after = await read()
    const c1 = after.find((c) => c.cellId === v1!.cellId)!
    expect(c1.metadata?.cast_name).toBe('MARGARET')
    expect(c1.cameraState).toBe('on')
    // Only the touched line is materialized; the other stays virtual and unnamed.
    expect((await rows<{ side: string }>('cells')).filter((r) => r.side === 'source')).toHaveLength(1)
    expect(after.find((c) => c.cellId === v2!.cellId)!.metadata?.cast_name).toBeUndefined()
  })

  it('moving a virtual source line (cell.retime, cell.lane.retime) is kept, not lost', async () => {
    const { db, pg, rows } = await makeTestDb({
      projects: [{ id: PROJECT, name: 'Virtual retime', created_by: 1 }],
      files: [
        {
          id: FILE_GEN,
          project_id: PROJECT,
          name: 'Episode',
          event_id: 'ev-file-retime',
          meta: JSON.stringify({ parserVersion: 'builtin:helloao@1', fileType: 'helloao' }),
        },
      ],
    })
    await pg.query(`INSERT INTO users (id, username, email, password_hash) VALUES (1, 'ryder', 'ryder@x.com', 'h') ON CONFLICT (id) DO NOTHING`)
    await db.prepare(`INSERT INTO project_members (project_id, user_id, role_level) VALUES (?, 1, 700)`).bind(PROJECT).run()
    const bucket = makeStubBucket()
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE_GEN, userId: 1, role: 700, username: 'ryder' })
    const env = { SNAPSHOTS: bucket, AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET, ADMIN_SECRET: ADMIN, BASE_URL: 'https://aquilla.app' }
    const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
    const rev = await handleRevisionsRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/revisions`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          artifactSha256: SHA_1,
          stamp: 'helloao@1',
          virtual: true,
          finalizeFollows: true,
          units: [verseUnit(0, 'GEN 1:1', 'The lamp went dark.'), verseUnit(1, 'GEN 1:2', 'Third time this week.')],
        }),
      }),
      env,
    )
    expect(rev?.status).toBe(200)
    const fin = await handleBulkImportRequest(
      new Request('https://x/import', { method: 'POST', headers: auth, body: JSON.stringify({ projectId: PROJECT, fileId: FILE_GEN, cells: [], complete: true }) }),
      env,
    )
    expect(fin?.status).toBe(200)
    type Cell = { cellId: string; canonicalRef: string; cameraState?: string | null; metadata?: Record<string, unknown> | null }
    const read = async () => {
      const res = await handleCellsReadRequest(
        new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/cells`, { headers: { Authorization: `Bearer ${token}` } }),
        env,
      )
      return ((await res!.json()) as { cells: Cell[] }).cells
    }
    const [v1, v2] = await read()
    const res = await handleEventsWriteRequest(
      new Request('https://x/events', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          events: [
            {
              id: '018f6b2e-0000-7000-8000-0000000000d1',
              schemaVersion: 1,
              projectId: PROJECT,
              fileId: FILE_GEN,
              cellId: v1!.cellId,
              parentId: null,
              kind: 'cell.retime',
              payload: { startMs: 5000, endMs: 7000 },
              clientTs: Date.now(),
            },
            {
              id: '018f6b2e-0000-7000-8000-0000000000d2',
              schemaVersion: 1,
              projectId: PROJECT,
              fileId: FILE_GEN,
              cellId: v2!.cellId,
              parentId: null,
              kind: 'cell.lane.retime',
              payload: { subtitleStartMs: 8000, subtitleEndMs: 9500 },
              clientTs: Date.now(),
            },
          ],
        }),
      }),
      env,
    )
    expect(res?.status).toBe(200)
    expect(((await res!.json()) as { rejected: unknown[] }).rejected).toEqual([])
    const srcRows = (await rows<{ side: string; cell_id: string; start_ms: number | null; end_ms: number | null; metadata: Record<string, unknown> | null }>('cells')).filter((r) => r.side === 'source')
    expect(srcRows).toHaveLength(2)
    const r1 = srcRows.find((r) => r.cell_id === v1!.cellId)!
    expect(Number(r1.start_ms)).toBe(5000)
    expect(Number(r1.end_ms)).toBe(7000)
    const r2 = srcRows.find((r) => r.cell_id === v2!.cellId)!
    expect(Number(r2.metadata?.subtitle_start_ms)).toBe(8000)
    expect(Number(r2.metadata?.subtitle_end_ms)).toBe(9500)
  })

  it('external changesets (SetTranslation, HideCell, drift gate) resolve virtual source cells and stamp sourceContentHash', async () => {
    const { db, pg, rows } = await makeTestDb({
      projects: [{ id: PROJECT, name: 'Virtual MCP', created_by: 1 }],
      files: [
        {
          id: FILE_GEN,
          project_id: PROJECT,
          name: 'Genesis',
          event_id: 'ev-file-gen-mcp',
          meta: JSON.stringify({ parserVersion: 'builtin:helloao@1', fileType: 'helloao' }),
        },
      ],
    })
    await pg.query(
      `INSERT INTO users (id, username, email, password_hash) VALUES (1, 'ryder', 'ryder@x.com', 'h')
       ON CONFLICT (id) DO NOTHING`,
    )
    await db
      .prepare(`INSERT INTO project_members (project_id, user_id, role_level) VALUES (?, 1, 700)`)
      .bind(PROJECT)
      .run()
    // Target lane for SetTranslation (AQU-1615 requires lanes.id).
    const LANE_ID = 'lane-mgh'
    await pg.query(
      `INSERT INTO lanes (id, project_id, role, language, legacy_tag, position)
       VALUES ($1, $2, 'target', 'Makhuwa-Meetto', 'mgh', 0)`,
      [LANE_ID, PROJECT],
    )
    const { token: apiToken, tokenHash, tokenPrefix } = await mintApiToken()
    await pg.query(
      `INSERT INTO api_credentials (id, user_id, name, token_prefix, token_hash, mode, org_id, project_id)
       VALUES ('00000000-0000-0000-0000-000000000901', '1', 'rosetta-mcp', $1, $2, 'act', NULL, $3)`,
      [tokenPrefix, tokenHash, PROJECT],
    )

    const bucket = makeStubBucket()
    const syncToken = await makeTestToken(SECRET, {
      projectId: PROJECT,
      fileId: FILE_GEN,
      userId: 1,
      role: 700,
      username: 'ryder',
    })
    const env = {
      SNAPSHOTS: bucket,
      AQUILLA_PG: db,
      SYNC_SECRET_KEY: SECRET,
      ADMIN_SECRET: ADMIN,
      BASE_URL: 'https://aquilla.app',
    }

    // 1. Publish pure-virtual revision 1 (0 side='source' rows in Postgres).
    const rev1Res = await handleRevisionsRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${syncToken}` },
        body: JSON.stringify({
          artifactSha256: SHA_1,
          stamp: 'helloao@1',
          virtual: true,
          finalizeFollows: true,
          units: [
            verseUnit(0, 'GEN 1:1', 'In the beginning God created the heavens and the earth.'),
            verseUnit(1, 'GEN 1:2', 'Now the earth was formless and void.'),
          ],
        }),
      }),
      env,
    )
    expect(rev1Res?.status).toBe(200)
    const finRes = await handleBulkImportRequest(
      new Request('https://x/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${syncToken}` },
        body: JSON.stringify({ projectId: PROJECT, fileId: FILE_GEN, cells: [], complete: true }),
      }),
      env,
    )
    expect(finRes?.status).toBe(200)

    const cellsRes = await handleCellsReadRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/cells`, {
        headers: { Authorization: `Bearer ${syncToken}` },
      }),
      env,
    )
    const { cells: virtCells } = (await cellsRes!.json()) as {
      cells: Array<{ cellId: string; canonicalRef: string; eventId: string; sourceContentHash?: string }>
    }
    const v1 = virtCells.find((c) => c.canonicalRef === 'GEN 1:1')!
    const v2 = virtCells.find((c) => c.canonicalRef === 'GEN 1:2')!
    expect((await rows<{ side: string }>('cells')).filter((r) => r.side === 'source')).toHaveLength(0)

    const prepareExt = (commands: unknown[]) =>
      handleExternalChangesetsRequest(
        new Request(`https://w/api/v1/external/projects/${PROJECT}/changesets`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ commands }),
        }),
        env,
      )
    const commitExt = (changesetId: string) =>
      handleExternalChangesetsRequest(
        new Request(`https://w/api/v1/external/projects/${PROJECT}/changesets/${changesetId}/commit`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiToken}` },
        }),
        env,
      )

    // 2. Stage & commit SetTranslation against virtual source cells (+ 1 bogus id).
    const prepRes = await prepareExt([
      { kind: 'SetTranslation', fileId: FILE_GEN, cellId: v1.cellId, laneId: LANE_ID, value: 'Ompacero Nlhuku...' },
      { kind: 'SetTranslation', fileId: FILE_GEN, cellId: v2.cellId, laneId: LANE_ID, value: 'Nihiku nne ilapo...' },
      { kind: 'SetTranslation', fileId: FILE_GEN, cellId: 'missing-cell-id', laneId: LANE_ID, value: 'ignored' },
    ])
    expect(prepRes?.status).toBe(200)
    const prepBody = (await prepRes!.json()) as {
      changeset: { id: string }
      summary: { translationsAdded: number; warnings: Array<{ code: string; cellId: string }> }
    }
    expect(prepBody.summary.translationsAdded).toBe(2)
    expect(prepBody.summary.warnings).toEqual([
      expect.objectContaining({ code: 'missing_cell', cellId: 'missing-cell-id' }),
    ])

    const commitRes = await commitExt(prepBody.changeset.id)
    expect(commitRes?.status).toBe(200)
    const commitBody = (await commitRes!.json()) as { receipt: { eventIds: string[] } }
    expect(commitBody.receipt.eventIds).toHaveLength(2)

    // Still 0 Postgres source rows; both target rows landed with source_event_id + source_content_hash!
    const pgCells = await rows<{
      side: string
      cell_id: string
      value: string
      source_event_id: string | null
      source_content_hash: string | null
    }>('cells')
    expect(pgCells.filter((r) => r.side === 'source')).toHaveLength(0)
    const t1 = pgCells.find((r) => r.side === 'target' && r.cell_id === v1.cellId)!
    const t2 = pgCells.find((r) => r.side === 'target' && r.cell_id === v2.cellId)!
    expect(t1.value).toBe('Ompacero Nlhuku...')
    expect(t1.source_event_id).toBe(v1.eventId)
    expect(t1.source_content_hash).toBe(v1.sourceContentHash)
    expect(t2.source_content_hash).toBe(v2.sourceContentHash)

    // 3. Stage a second edit to v1, then publish revision 2 modifying ONLY v1 ->
    //    drift gate rejects staged changeset as plan_stale AND /stale-source flags ONLY v1!
    const stagedBeforeDrift = await prepareExt([
      { kind: 'SetTranslation', fileId: FILE_GEN, cellId: v1.cellId, laneId: LANE_ID, value: 'Before rev2' },
    ])
    expect(stagedBeforeDrift?.status).toBe(200)
    const stagedId = ((await stagedBeforeDrift!.json()) as { changeset: { id: string } }).changeset.id

    const rev2Res = await handleRevisionsRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${syncToken}` },
        body: JSON.stringify({
          artifactSha256: SHA_2,
          stamp: 'helloao@1',
          virtual: true,
          units: [
            verseUnit(0, 'GEN 1:1', 'In the beginning God created the heavens and the earth (revised).'),
            verseUnit(1, 'GEN 1:2', 'Now the earth was formless and void.'),
          ],
        }),
      }),
      env,
    )
    expect(rev2Res?.status).toBe(200)

    const driftCommit = await commitExt(stagedId)
    expect(driftCommit?.status).toBe(409)
    expect(((await driftCommit!.json()) as { error: { code: string } }).error.code).toBe('plan_stale')

    const staleRes = await handleStaleSourceRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${FILE_GEN}/stale-source?targetLang=mgh`, {
        headers: { Authorization: `Bearer ${syncToken}` },
      }),
      env,
    )
    expect(((await staleRes!.json()) as { staleCellIds: string[] }).staleCellIds).toEqual([v1.cellId])

    // 4. HideCell works on a virtual source cell (resolves sourceExists + sourceHidden).
    const hidePrep = await prepareExt([{ kind: 'HideCell', fileId: FILE_GEN, cellId: v2.cellId }])
    expect(hidePrep?.status).toBe(200)
    const hideId = ((await hidePrep!.json()) as { changeset: { id: string } }).changeset.id
    expect((await commitExt(hideId))?.status).toBe(200)

    // Hiding the same virtual cell a second time is rejected as already hidden.
    const hideAgain = await prepareExt([{ kind: 'HideCell', fileId: FILE_GEN, cellId: v2.cellId }])
    expect(hideAgain?.status).toBe(400)
  })
})
