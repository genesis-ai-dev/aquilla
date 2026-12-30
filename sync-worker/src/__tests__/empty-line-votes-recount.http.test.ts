// The stored-count correction as `scripts/neon-backfill-progress.ts
// --votes-on-empty-lines` runs it on an ordinary imported file, whose source is
// in R2: written by the revisions route itself, fetched back over HTTP by the
// script's own reader. The stand-in serves the bytes the route stored.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { manifestBucket } from '../../../scripts/lib/manifest-bucket'
import {
  EMPTY_LINE_VOTES_FILES_SQL,
  recountEmptyLineVotes,
  type EmptyLineVotesFile,
} from '../events/empty-line-votes-recount'
import { handleRevisionsRequest } from '../events/revisions-route'
import { makeTestToken } from './helpers/auth'
import { makeTestDb } from './helpers/pg-test-db'

const SECRET = 'recount-secret'
const PROJECT = 'p-recount'
const SCRIPTURE = '018f6b2e-1c2a-7a2e-9a0e-5c0c7a1d2c01'
const DOCX = '018f6b2e-1c2a-7a2e-9a0e-5c0c7a1d2c02'

const objects = new Map<string, string>()
let reads: string[] = []
let server: Server
let bucket: NonNullable<ReturnType<typeof manifestBucket>>

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = decodeURIComponent(req.url ?? '')
    reads.push(`${req.method} ${path}`)
    const signed = req.headers.authorization?.startsWith('AWS4-HMAC-SHA256 Credential=key/')
    const body = objects.get(path)
    if (!signed) res.writeHead(403).end()
    else if (body === undefined) res.writeHead(404).end()
    else res.writeHead(200, { 'Content-Type': 'application/json' }).end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  bucket = manifestBucket({
    AQUILLA_NEON_TARGET: 'local',
    R2_ENDPOINT: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    R2_ACCOUNT_ID: 'account', R2_ACCESS_KEY_ID: 'key', R2_SECRET_ACCESS_KEY: 'secret',
  }, false)!
})
afterAll(() => new Promise((resolve) => server.close(resolve)))
beforeEach(() => { objects.clear(); reads = [] })

/** Import two files the way the app does, then leave the old, wrong counts. */
async function importedFiles() {
  const file = (id: string, name: string) => ({
    id, project_id: PROJECT, name, event_id: `ev-${name}`,
    meta: JSON.stringify({ parserVersion: 'builtin@1', fileType: name }),
  })
  const { db, rows } = await makeTestDb({
    projects: [{ id: PROJECT, name: 'Recount', created_by: 1 }],
    files: [file(SCRIPTURE, 'usfm'), file(DOCX, 'docx')],
    lanes: [
      { id: 'lnsrc000', project_id: PROJECT, role: 'source', name: 'English', legacy_tag: null },
      { id: 'lntgt000', project_id: PROJECT, role: 'target', name: 'French', legacy_tag: '' },
    ],
  })
  await db.prepare(`INSERT INTO project_members (project_id, user_id, role_level) VALUES (?, 1, 600)`).bind(PROJECT).run()
  const SNAPSHOTS = {
    put: async (key: string, value: string) => { objects.set(`/aquilla-snapshots/${key}`, value) },
    get: async () => null,
    delete: async () => {},
  } as unknown as R2Bucket
  for (const [fileId, refs] of [[SCRIPTURE, ['GEN 1:1', 'GEN 1:2', 'GEN 2:1']], [DOCX, [null, null, null]]] as const) {
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId, userId: 1, role: 600, username: 'ryder' })
    const res = await handleRevisionsRequest(
      new Request(`https://x/api/v1/projects/${PROJECT}/files/${fileId}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          artifactSha256: '1'.repeat(64), stamp: 'builtin@1', virtual: true,
          units: refs.map((ref, i) => ({
            unitKey: ref ?? `p${i}`, positional: ref === null, text: `Line “${i}” é`, ...(ref ? { canonicalRef: ref } : {}),
            type: ref ? 'verse' : 'text', sequenceIndex: i, cellId: `${fileId}-${i}`,
          })),
        }),
      }),
      { SNAPSHOTS, AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET },
    )
    expect(res?.status, await res?.clone().text()).toBe(200)
    // One vote on a translated line, one on an empty line.
    await db.prepare(
      `INSERT INTO cells (project_id, file_id, cell_id, side, value, event_id, last_edit_at, lane_id, endorsement_count, validated)
       VALUES (?, ?, ?, 'target', 'Texte', 'e', 1, 'lntgt000', 1, 1), (?, ?, ?, 'target', '', 'e', 1, 'lntgt000', 1, 1)`,
    ).bind(PROJECT, fileId, `${fileId}-0`, PROJECT, fileId, `${fileId}-1`).run()
    await db.prepare(`UPDATE files SET approved_count = 2 WHERE id = ?`).bind(fileId).run()
    await db.prepare(
      `UPDATE file_section_progress SET validator_histogram = '{"1": 2, "0": 1}'::jsonb
        WHERE file_id = ? AND lane_id = 'lntgt000' AND section_key <> 'GEN 2'`,
    ).bind(fileId).run()
  }
  expect(await rows('cells').then((all) => all.filter((c) => c.side === 'source'))).toEqual([])
  const { results: files } = await db.prepare(EMPTY_LINE_VOTES_FILES_SQL).all<EmptyLineVotesFile>()
  const stored = async () => ({
    approved: (await rows<{ id: string; approved_count: number }>('files')).map((f) => [f.id, Number(f.approved_count)]).sort(),
    progress: (await rows<Record<string, unknown>>('file_section_progress'))
      .filter((r) => r.lane_id === 'lntgt000')
      .map((r) => [r.file_id, r.scope, r.section_key, r.validator_histogram]).sort(),
  })
  const run = async (apply: boolean) => {
    const outcomes = []
    for (const f of files) outcomes.push(await recountEmptyLineVotes(db, bucket, f, { apply, now: 5 }))
    return outcomes
  }
  return { files, stored, run }
}

const keyOf = (fileId: string) => [...objects.keys()].find((key) => key.includes(fileId))!

describe('recounting imported files from their stored source', () => {
  it('reports, corrects, then finds nothing, keeping every row and reading each source once a run', async () => {
    const { files, stored, run } = await importedFiles()
    expect(files.map((f) => [f.id, f.source_virtual])).toEqual([[SCRIPTURE, true], [DOCX, true]])
    const wrong = await stored()

    expect(await run(false)).toEqual(['changed', 'changed'])
    expect(await stored()).toEqual(wrong)
    expect(reads).toEqual([`GET ${keyOf(SCRIPTURE)}`, `GET ${keyOf(DOCX)}`])

    expect(await run(true)).toEqual(['changed', 'changed'])
    expect(await stored()).toEqual({
      approved: [[SCRIPTURE, 1], [DOCX, 1]],
      progress: [
        [SCRIPTURE, 'book', 'GEN', { 0: 2, 1: 1 }],
        [SCRIPTURE, 'file', '', { 0: 2, 1: 1 }],
        [SCRIPTURE, 'section', 'GEN 1', { 0: 1, 1: 1 }],
        [SCRIPTURE, 'section', 'GEN 2', { 0: 1 }],
        [DOCX, 'file', '', { 0: 2, 1: 1 }],
      ],
    })
    expect(await run(true)).toEqual(['already-right', 'already-right'])
    expect(reads).toHaveLength(6)
  })

  it.each([
    ['missing', () => undefined, 'source-unavailable'],
    ['cut short', (body: string) => body.slice(0, body.length / 2), 'source-unavailable'],
    ['not a source', () => '{"units":{}}', 'source-unavailable'],
    ['empty', () => '', 'source-unavailable'],
    ["another file's", (body: string) => body.replaceAll(SCRIPTURE, 'other').replaceAll(DOCX, 'other'), 'source-unavailable'],
    ['without its lines', (body: string) => JSON.stringify({ ...JSON.parse(body), units: [] }), 'would-lose-rows'],
  ] as const)('leaves both files alone when the stored source is %s', async (_what, damage, outcome) => {
    const { stored, run } = await importedFiles()
    const before = await stored()
    for (const [key, body] of [...objects]) {
      const next = damage(body)
      if (next === undefined) objects.delete(key)
      else objects.set(key, next)
    }
    expect(await run(true)).toEqual([outcome, outcome])
    expect(await stored()).toEqual(before)
  })
})

describe('the R2_ENDPOINT stand-in', () => {
  const creds = { R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's' }
  const local = 'http://127.0.0.1:9'
  it.each([
    ['production', { ...creds, R2_ENDPOINT: local, AQUILLA_NEON_TARGET: 'production' }, false],
    ['dev', { ...creds, R2_ENDPOINT: local, AQUILLA_NEON_TARGET: 'dev' }, false],
    ['a database nobody named', { ...creds, R2_ENDPOINT: local }, false],
    ['--production', { ...creds, R2_ENDPOINT: local, AQUILLA_NEON_TARGET: 'local' }, true],
    ['another machine', { ...creds, R2_ENDPOINT: 'http://example.com', AQUILLA_NEON_TARGET: 'local' }, false],
  ])('is refused for %s', (_what, env, production) => {
    expect(() => manifestBucket(env, production)).toThrow(/R2_ENDPOINT/)
  })
})
