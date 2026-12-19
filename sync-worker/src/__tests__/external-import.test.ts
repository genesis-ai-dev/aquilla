// Tests for the Agent API artifact upload + PlanImport pipeline (AQU-533 W2-B).
//
// Covers:
//   - artifact upload round-trips bytes + sha256; oversize rejected
//   - inspect detects usfm vs json
//   - PlanImport prepare summary (files_created / source_cells_added +
//     duplicate-name warning)
//   - PlanImport commit by a PROJECT_LEAD credential creates the file + source
//     cells (projection asserted) with server-stamped provenance
//   - a CONTRIBUTOR credential is permission_denied at commit (source.* needs
//     PROJECT_LEAD 500, enforced by the /events perimeter)
//   - the referenced artifact is linked to the created file after commit
//   - >5000 cells → validation_failed
//   - the changeset digest is stable for identical plans

import { describe, it, expect, beforeEach, vi } from 'vitest'

// commit.ts → events/route.ts → broadcast.ts → partyserver (cloudflare:*).
vi.mock('partyserver', () => ({
  getServerByName: vi.fn().mockResolvedValue({
    fetch: vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 })),
  }),
}))

import {
  handleExternalArtifactsRequest,
  INSPECT_SNIFF_BYTES,
  MAX_ARTIFACT_BYTES,
} from '../external/artifacts-route'
import { handleExternalChangesetsRequest } from '../external/changesets-route'
import { handleExternalReadRequest } from '../external/read-routes'
import { handleEventsWriteRequest } from '../events/route'
import { handleExportSourceRequest } from '../events/export-route'
import { mintApiToken } from '../../../db/shared/api-credentials'
import { ensureProjectLanes } from '../../../db/shared/lanes'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'
import { bumpRateLimit, userRateLimitIdentifier } from '../../../db/shared/rate-limit'
import { makeTestToken } from './helpers/auth'
import type { RawEvent } from '../events/types'

const PROJECT = 'proj-a'
const CRED_LEAD = '00000000-0000-0000-0000-0000000000a1'
const CRED_CONTRIB = '00000000-0000-0000-0000-0000000000a2'

interface StoredObject {
  key: string
  body: ArrayBuffer
  httpMetadata?: { contentType?: string }
}

function makeStubBucket() {
  const store = new Map<string, StoredObject>()
  const getRanges: Array<{ offset: number; length: number } | undefined> = []
  return {
    async get(key: string, options?: { range?: { offset: number; length: number } }) {
      getRanges.push(options?.range)
      const obj = store.get(key)
      if (!obj) return null
      const body = options?.range
        ? obj.body.slice(options.range.offset, options.range.offset + options.range.length)
        : obj.body
      return {
        arrayBuffer: async () => body,
        text: async () => new TextDecoder().decode(body),
        httpMetadata: obj.httpMetadata,
      }
    },
    async put(
      key: string,
      value: ArrayBuffer | Uint8Array | string,
      opts?: { httpMetadata?: { contentType?: string } },
    ) {
      const body =
        typeof value === 'string'
          ? new TextEncoder().encode(value).buffer
          : value instanceof Uint8Array
            ? value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
            : value
      store.set(key, { key, body: body as ArrayBuffer, httpMetadata: opts?.httpMetadata })
    },
    async delete(keys: string | string[]) {
      const list = Array.isArray(keys) ? keys : [keys]
      for (const k of list) store.delete(k)
    },
    _size() {
      return store.size
    },
    _allKeys() {
      return Array.from(store.keys())
    },
    _getRanges() {
      return getRanges
    },
  }
}

const SECRET = 'test-secret'
function makeEnv(db: AquillaDb, bucket: ReturnType<typeof makeStubBucket>) {
  return {
    AQUILLA_PG: db,
    SYNC_SECRET_KEY: SECRET,
    BASE_URL: 'https://aquilla.app',
    SNAPSHOTS: bucket as unknown as R2Bucket,
  }
}

interface CredSpec {
  credentialId: string
  userId: number
  username: string
  mode?: 'ask' | 'act'
}

async function credToken(tdb: TestDb, spec: CredSpec): Promise<string> {
  await tdb.pg.query(
    `INSERT INTO users (id, username, email, password_hash) VALUES ($1, $2, $3, 'h')
     ON CONFLICT (id) DO NOTHING`,
    [spec.userId, spec.username, `${spec.username}@x.com`],
  )
  const { token, tokenHash, tokenPrefix } = await mintApiToken()
  await tdb.pg.query(
    `INSERT INTO api_credentials (id, user_id, name, token_prefix, token_hash, mode, org_id, project_id)
     VALUES ($1, $2, 'test', $3, $4, $5, NULL, $6)`,
    [spec.credentialId, String(spec.userId), tokenPrefix, tokenHash, spec.mode ?? 'act', PROJECT],
  )
  return token
}

async function seedProject(extra: Parameters<typeof makeTestDb>[0] = {}): Promise<TestDb> {
  return makeTestDb({
    projects: [{ id: PROJECT, name: 'P', created_by: 99, org_id: null }],
    project_members: [
      { project_id: PROJECT, user_id: 1, role_level: 500 }, // lead
      { project_id: PROJECT, user_id: 2, role_level: 400 }, // contributor
    ],
    ...extra,
  })
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
}

// ── artifact routing helpers ─────────────────────────────────────────────────

function uploadReq(token: string, name: string, body: BodyInit, contentType?: string): Request {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'x-artifact-name': name,
  }
  if (contentType) headers['content-type'] = contentType
  return new Request(`https://w/api/v1/external/projects/${PROJECT}/artifacts`, {
    method: 'POST',
    headers,
    body,
  })
}

function getReq(token: string, path: string): Request {
  return new Request(`https://w/api/v1/external/projects/${PROJECT}/artifacts${path}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  })
}

function fakeZipMemberInventory(names: string[]): Uint8Array {
  const encoder = new TextEncoder()
  const chunks = names.map((name) => {
    const encoded = encoder.encode(name)
    const chunk = new Uint8Array(30 + encoded.length)
    chunk.set([0x50, 0x4b, 0x03, 0x04], 0)
    chunk[26] = encoded.length & 0xff
    chunk[27] = encoded.length >> 8
    chunk.set(encoded, 30)
    return chunk
  })
  const size = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

function prepareReq(token: string, command: unknown): Request {
  return new Request(`https://w/api/v1/external/projects/${PROJECT}/changesets`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ commands: [command] }),
  })
}

function commitReq(token: string, id: string, agentMeta?: unknown): Request {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
  if (agentMeta !== undefined) headers['x-agent-meta'] = JSON.stringify(agentMeta)
  return new Request(`https://w/api/v1/external/projects/${PROJECT}/changesets/${id}/commit`, {
    method: 'POST',
    headers,
  })
}

let tdb: TestDb
let bucket: ReturnType<typeof makeStubBucket>
let env: ReturnType<typeof makeEnv>

// ── artifact upload / inspect ────────────────────────────────────────────────

describe('artifacts — upload + retrieval', () => {
  beforeEach(async () => {
    tdb = await seedProject()
    bucket = makeStubBucket()
    env = makeEnv(tdb.db, bucket)
  })

  it('uploads bytes, stores metadata, and round-trips content + sha256', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const bytes = new TextEncoder().encode('\\id GEN\n\\c 1\n\\v 1 In the beginning')
    const expectedSha = await sha256Hex(bytes)

    const res = (await handleExternalArtifactsRequest(uploadReq(token, 'Genesis.usfm', bytes, 'text/plain'), env))!
    expect(res.status).toBe(200)
    const body = (await res.json()) as { artifactId: string; sha256: string; sizeBytes: number }
    expect(body.sha256).toBe(expectedSha)
    expect(body.sizeBytes).toBe(bytes.byteLength)

    // Metadata row landed.
    const rows = await tdb.rows<{ id: string; name: string; sha256: string; r2_key: string; file_id: string | null }>('artifacts')
    expect(rows).toHaveLength(1)
    expect(rows[0].name).toBe('Genesis.usfm')
    expect(rows[0].sha256).toBe(expectedSha)
    expect(rows[0].file_id).toBeNull()

    // Content round-trips byte-for-byte.
    const contentRes = (await handleExternalArtifactsRequest(getReq(token, `/${body.artifactId}/content`), env))!
    expect(contentRes.status).toBe(200)
    const roundTrip = new Uint8Array(await contentRes.arrayBuffer())
    expect(await sha256Hex(roundTrip)).toBe(expectedSha)

    // Metadata endpoint.
    const metaRes = (await handleExternalArtifactsRequest(getReq(token, `/${body.artifactId}`), env))!
    const meta = (await metaRes.json()) as { artifact: { name: string; sizeBytes: number } }
    expect(meta.artifact.name).toBe('Genesis.usfm')
    expect(meta.artifact.sizeBytes).toBe(bytes.byteLength)
  })

  // [Pen test] API security & data exposure (2026-08-27): meta/content/inspect
  // had no throttle at all — only upload did.
  it('throttles a credential that floods artifact content', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const bytes = new TextEncoder().encode('hello')
    const uploadRes = (await handleExternalArtifactsRequest(uploadReq(token, 'a.txt', bytes), env))!
    const { artifactId } = (await uploadRes.json()) as { artifactId: string }

    // AQU-1843: the artifact budgets belong to the credential's OWNER now.
    await bumpRateLimit(tdb.db, 'external_artifact_content', userRateLimitIdentifier(1), 120)
    const res = (await handleExternalArtifactsRequest(getReq(token, `/${artifactId}/content`), env))!
    expect(res.status).toBe(429)
    const body = (await res.json()) as { error: { code: string } }
    expect(body.error.code).toBe('rate_limited')
  })

  it('throttles a credential that floods artifact meta/inspect', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const bytes = new TextEncoder().encode('hello')
    const uploadRes = (await handleExternalArtifactsRequest(uploadReq(token, 'a.txt', bytes), env))!
    const { artifactId } = (await uploadRes.json()) as { artifactId: string }

    await bumpRateLimit(tdb.db, 'external_artifact_meta', userRateLimitIdentifier(1), 300)
    const metaRes = (await handleExternalArtifactsRequest(getReq(token, `/${artifactId}`), env))!
    expect(metaRes.status).toBe(429)
    const inspectRes = (await handleExternalArtifactsRequest(getReq(token, `/${artifactId}/inspect`), env))!
    expect(inspectRes.status).toBe(429)
  })

  it('does not throttle a fresh credential on meta/content/inspect', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const bytes = new TextEncoder().encode('hello')
    const uploadRes = (await handleExternalArtifactsRequest(uploadReq(token, 'a.txt', bytes), env))!
    const { artifactId } = (await uploadRes.json()) as { artifactId: string }

    for (const path of [`/${artifactId}`, `/${artifactId}/content`, `/${artifactId}/inspect`]) {
      const res = (await handleExternalArtifactsRequest(getReq(token, path), env))!
      expect(res.status).toBe(200)
    }
  })

  it('rejects an oversize upload with validation_failed (exposing the limit) and stores nothing', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const big = new Uint8Array(MAX_ARTIFACT_BYTES + 1)
    const res = (await handleExternalArtifactsRequest(uploadReq(token, 'big.bin', big), env))!
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: { code: string; details: { maxBytes: number } } }
    expect(body.error.code).toBe('validation_failed')
    expect(body.error.details.maxBytes).toBe(MAX_ARTIFACT_BYTES)
    expect(bucket._size()).toBe(0)
    expect(await tdb.rows('artifacts')).toHaveLength(0)
  })

  it('rejects a declared oversize upload before buffering or writing it', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const req = uploadReq(token, 'huge.bin', new Uint8Array([1]))
    req.headers.set('content-length', String(MAX_ARTIFACT_BYTES + 1))

    const res = (await handleExternalArtifactsRequest(req, env))!

    expect(res.status).toBe(400)
    expect(bucket._size()).toBe(0)
    expect(await tdb.rows('artifacts')).toHaveLength(0)
  })

  it('requires the x-artifact-name header', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const req = new Request(`https://w/api/v1/external/projects/${PROJECT}/artifacts`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: new Uint8Array([1, 2, 3]),
    })
    const res = (await handleExternalArtifactsRequest(req, env))!
    expect(res.status).toBe(400)
    expect((await res.json() as { error: { code: string } }).error.code).toBe('validation_failed')
  })

  it('detects usfm vs json on inspect', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })

    const usfm = new TextEncoder().encode('\\id GEN EN\n\\c 1\n\\v 1 hello')
    const up1 = (await handleExternalArtifactsRequest(uploadReq(token, 'a.usfm', usfm), env))!
    const id1 = ((await up1.json()) as { artifactId: string }).artifactId
    const insp1 = (await handleExternalArtifactsRequest(getReq(token, `/${id1}/inspect`), env))!
    const d1 = (await insp1.json()) as { detectedFormat: string; details: { lineCount: number; byteCount: number } }
    expect(d1.detectedFormat).toBe('usfm')
    expect(d1.details.byteCount).toBe(usfm.byteLength)
    expect(d1.details.lineCount).toBe(3)

    const json = new TextEncoder().encode(JSON.stringify([{ ref: 'GEN 1:1', text: 'hi' }, { ref: 'GEN 1:2', text: 'yo' }]))
    const up2 = (await handleExternalArtifactsRequest(uploadReq(token, 'b.json', json, 'application/json'), env))!
    const id2 = ((await up2.json()) as { artifactId: string }).artifactId
    const insp2 = (await handleExternalArtifactsRequest(getReq(token, `/${id2}/inspect`), env))!
    const d2 = (await insp2.json()) as { detectedFormat: string; details: { jsonShape: string; length: number } }
    expect(d2.detectedFormat).toBe('json')
    expect(d2.details.jsonShape).toBe('array')
    expect(d2.details.length).toBe(2)

    const artifacts = await tdb.rows<{ id: string; metadata: unknown }>('artifacts')
    const inspected = artifacts.find((artifact) => artifact.id === id2)
    const metadata = typeof inspected?.metadata === 'string'
      ? JSON.parse(inspected.metadata)
      : inspected?.metadata
    expect(metadata.inspection.detectedFormat).toBe('json')
    expect(bucket._getRanges()).toContainEqual({ offset: 0, length: INSPECT_SNIFF_BYTES })
  })

  it('classifies a Paratext ZIP from its member inventory without inflating it', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const zip = fakeZipMemberInventory(['Settings.xml', '01GENproject.SFM', '02EXOproject.SFM'])
    const upload = (await handleExternalArtifactsRequest(uploadReq(token, 'project.zip', zip, 'application/zip'), env))!
    const artifactId = ((await upload.json()) as { artifactId: string }).artifactId

    const response = (await handleExternalArtifactsRequest(getReq(token, `/${artifactId}/inspect`), env))!
    const inspection = (await response.json()) as {
      detectedFormat: string
      details: { confidence: number; scriptureMemberCount: number; scriptureMembers: string[] }
    }
    expect(inspection.detectedFormat).toBe('paratext-project')
    expect(inspection.details.confidence).toBeGreaterThan(0.95)
    expect(inspection.details.scriptureMemberCount).toBe(2)
    expect(inspection.details.scriptureMembers).toEqual(['01GENproject.SFM', '02EXOproject.SFM'])
  })
})

// ── PlanImport prepare ───────────────────────────────────────────────────────

describe('PlanImport — prepare', () => {
  it('computes a files_created / source_cells_added summary', async () => {
    tdb = await seedProject()
    bucket = makeStubBucket()
    env = makeEnv(tdb.db, bucket)
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })

    const res = (await handleExternalChangesetsRequest(
      prepareReq(token, {
        kind: 'PlanImport',
        fileName: 'Genesis.usfm',
        fileType: 'usfm',
        sourceLanguage: 'grc',
        cells: [
          { id: 'c1', content: 'In the beginning', canonicalRef: 'GEN 1:1' },
          { content: 'And the earth', canonicalRef: 'GEN 1:2' },
        ],
      }),
      env,
    ))!
    expect(res.status).toBe(200)
    const body = (await res.json()) as { summary: { filesCreated: number; sourceCellsAdded: number; warnings: unknown[] }; digest: string }
    expect(body.summary.filesCreated).toBe(1)
    expect(body.summary.sourceCellsAdded).toBe(2)
    expect(body.summary.warnings).toHaveLength(0)
    expect(body.digest).toMatch(/^[0-9a-f]{64}$/)
  })

  it('warns (does not error) when a same-named active file already exists', async () => {
    tdb = await seedProject({
      files: [{ id: 'file-dup', project_id: PROJECT, name: 'Dup.usfm' }],
    })
    bucket = makeStubBucket()
    env = makeEnv(tdb.db, bucket)
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })

    const res = (await handleExternalChangesetsRequest(
      prepareReq(token, {
        kind: 'PlanImport',
        fileName: 'Dup.usfm',
        fileType: 'usfm',
        cells: [{ content: 'x' }],
      }),
      env,
    ))!
    expect(res.status).toBe(200)
    const body = (await res.json()) as { summary: { warnings: { code: string; fileId: string }[] } }
    const dup = body.summary.warnings.filter((w) => w.code === 'duplicate_file')
    expect(dup).toHaveLength(1)
    expect(dup[0].fileId).toBe('file-dup')
  })

  it('rejects a plan over the cell cap with validation_failed', async () => {
    tdb = await seedProject()
    bucket = makeStubBucket()
    env = makeEnv(tdb.db, bucket)
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })

    const cells = Array.from({ length: 5001 }, (_, i) => ({ content: `c${i}` }))
    const res = (await handleExternalChangesetsRequest(
      prepareReq(token, { kind: 'PlanImport', fileName: 'Big.usfm', fileType: 'usfm', cells }),
      env,
    ))!
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: { code: string; details: { maxCells: number } } }
    expect(body.error.code).toBe('validation_failed')
    expect(body.error.details.maxCells).toBe(5000)
  })

  it('produces a stable digest for identical plans', async () => {
    tdb = await seedProject()
    bucket = makeStubBucket()
    env = makeEnv(tdb.db, bucket)
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const command = {
      kind: 'PlanImport',
      fileName: 'Genesis.usfm',
      fileType: 'usfm',
      cells: [{ id: 'c1', content: 'a' }, { id: 'c2', content: 'b' }],
    }
    const r1 = (await handleExternalChangesetsRequest(prepareReq(token, command), env))!
    const r2 = (await handleExternalChangesetsRequest(prepareReq(token, command), env))!
    const d1 = ((await r1.json()) as { digest: string }).digest
    const d2 = ((await r2.json()) as { digest: string }).digest
    expect(d1).toBe(d2)
  })

  it('rejects native fidelity without an inspected artifact and verified built-in profile', async () => {
    tdb = await seedProject()
    bucket = makeStubBucket()
    env = makeEnv(tdb.db, bucket)
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const command = {
      kind: 'PlanImport',
      fileName: 'Genesis.usfm',
      fileType: 'usfm',
      manifest: {
        version: 1,
        profileId: 'builtin:usfm-lossless',
        profileVersion: '1',
        deterministic: true,
        fidelity: 'native',
      },
      cells: [{ content: 'In the beginning', type: 'verse', canonicalRef: 'GEN 1:1' }],
    }

    const withoutArtifact = (await handleExternalChangesetsRequest(prepareReq(token, command), env))!
    expect(withoutArtifact.status).toBe(400)

    const upload = (await handleExternalArtifactsRequest(
      uploadReq(token, 'Genesis.usfm', new TextEncoder().encode('\\id GEN\n\\c 1\n\\v 1 In the beginning')),
      env,
    ))!
    const artifactId = ((await upload.json()) as { artifactId: string }).artifactId
    const beforeInspection = (await handleExternalChangesetsRequest(
      prepareReq(token, { ...command, artifactId }),
      env,
    ))!
    expect(beforeInspection.status).toBe(400)

    await handleExternalArtifactsRequest(getReq(token, `/${artifactId}/inspect`), env)
    const verified = (await handleExternalChangesetsRequest(
      prepareReq(token, { ...command, artifactId }),
      env,
    ))!
    expect(verified.status).toBe(200)
  })
})

// ── PlanImport commit ────────────────────────────────────────────────────────

describe('PlanImport — commit', () => {
  beforeEach(async () => {
    tdb = await seedProject()
    bucket = makeStubBucket()
    env = makeEnv(tdb.db, bucket)
  })

  it('a PROJECT_LEAD credential creates the file + source cells with provenance stamped', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const prepRes = (await handleExternalChangesetsRequest(
      prepareReq(token, {
        kind: 'PlanImport',
        fileName: 'Genesis.usfm',
        fileType: 'usfm',
        cells: [
          { id: 'gen-1-1', content: 'In the beginning', canonicalRef: 'GEN 1:1', section: 'ch1' },
          { id: 'gen-1-2', content: 'And the earth', canonicalRef: 'GEN 1:2' },
        ],
      }),
      env,
    ))!
    const prep = (await prepRes.json()) as { changeset: { id: string } }

    const res = (await handleExternalChangesetsRequest(commitReq(token, prep.changeset.id, { model: 'claude' }), env))!
    expect(res.status).toBe(200)
    const commit = (await res.json()) as { receipt: { appliedCount: number; fileId: string; eventIds: string[] } }
    expect(commit.receipt.appliedCount).toBe(5) // create + hide + 2 cells + reveal
    const fileId = commit.receipt.fileId
    expect(fileId).toBeTruthy()

    // File projection.
    const files = await tdb.rows<{ id: string; name: string; deleted_at: number | null }>('files')
    expect(files.find((f) => f.id === fileId)?.name).toBe('Genesis.usfm')
    expect(files.find((f) => f.id === fileId)?.deleted_at).toBeNull()

    // Source cell projection.
    const cells = await tdb.rows<{ side: string; value: string; cell_id: string; file_id: string }>('cells')
    const source = cells.filter((c) => c.side === 'source' && c.file_id === fileId)
    expect(source).toHaveLength(2)
    expect(source.map((c) => c.value).sort()).toEqual(['And the earth', 'In the beginning'])

    // Provenance stamped on the file + cell events.
    const events = await tdb.rows<{ kind: string; provenance: unknown }>('events')
    expect(events).toHaveLength(5)
    for (const e of events) {
      const prov = typeof e.provenance === 'string' ? JSON.parse(e.provenance) : e.provenance
      expect(prov).not.toBeNull()
      expect(prov.origin).toBe('agent')
      expect(prov.channel).toBe('rest')
      expect(prov.changeset_id).toBe(prep.changeset.id)
      expect(prov.human_authority).toEqual({ user_id: '1', credential_id: CRED_LEAD })
      expect(prov.agent).toEqual({ model: 'claude' })
    }

    // Changeset committed with a receipt.
    const cs = await tdb.rows<{ status: string; receipt: unknown }>('changesets')
    expect(cs[0].status).toBe('committed')
  })

  it('a CONTRIBUTOR credential is permission_denied at prepare (PlanImport needs PROJECT_LEAD)', async () => {
    const token = await credToken(tdb, { credentialId: CRED_CONTRIB, userId: 2, username: 'contrib' })
    // PlanImport compiles to file.create / source.cell.create (PROJECT_LEAD 500).
    // A contributor (400) is now denied at PREPARE — staging a plan it could
    // never commit is pointless and leaks the effect summary, so the gate moved
    // to prepare rather than only firing at the /events perimeter on commit.
    const prepRes = (await handleExternalChangesetsRequest(
      prepareReq(token, { kind: 'PlanImport', fileName: 'Nope.usfm', fileType: 'usfm', cells: [{ content: 'x' }] }),
      env,
    ))!
    expect(prepRes.status).toBe(403)
    const prep = (await prepRes.json()) as { error: { code: string }; changeset?: unknown }
    expect(prep.error.code).toBe('permission_denied')
    expect(prep.changeset).toBeUndefined()

    // Nothing staged, nothing landed.
    expect(await tdb.rows('changesets')).toHaveLength(0)
    const files = await tdb.rows('files')
    expect(files).toHaveLength(0)
    const created = (await tdb.rows<{ kind: string }>('events')).filter(
      (e) => e.kind === 'file.create' || e.kind === 'source.cell.create',
    )
    expect(created).toHaveLength(0)
  })

  it('binds a normalized artifact manifest and writes explicit target lanes', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })

    // Upload an artifact first.
    const bytes = new TextEncoder().encode('\\id GEN\n\\v 1 x')
    const up = (await handleExternalArtifactsRequest(uploadReq(token, 'Genesis.usfm', bytes), env))!
    const artifactId = ((await up.json()) as { artifactId: string }).artifactId
    await tdb.pg.query(
      `INSERT INTO project_settings (project_id, settings, version)
       VALUES ($1, $2::jsonb, 1)`,
      [PROJECT, JSON.stringify({ targetLanes: ['fr', 'arq'] })],
    )
    await ensureProjectLanes(tdb.db, PROJECT, { languages: { extraTargets: ['fr', 'arq'] } })
    const laneRows = await tdb.pg.query<{ id: string; legacy_tag: string }>(
      `SELECT id, legacy_tag FROM lanes WHERE project_id = $1 AND role = 'target'`,
      [PROJECT],
    )
    const laneIdFor = (tag: string) => {
      const row = laneRows.rows.find((lane) => lane.legacy_tag === tag)
      if (!row) throw new Error(`missing lane ${tag}`)
      return row.id
    }

    const prepRes = (await handleExternalChangesetsRequest(
      prepareReq(token, {
        kind: 'PlanImport',
        fileName: 'Genesis.usfm',
        fileType: 'usfm',
        artifactId,
        manifest: {
          version: 1,
          profileId: 'agent:custom-scripture',
          profileVersion: '2026-07-20',
          deterministic: false,
          fidelity: 'content-only',
          memberPath: '01GENproject.SFM',
          warningCounts: {},
          recipe: {
            version: 1,
            name: 'Custom tagged Scripture',
            inputFormat: 'custom-sfm',
            id: 'ai-verse-prefix',
            strategy: 'records',
            config: { versePrefix: '@v' },
            proposedBy: 'ai',
          },
        },
        cells: [{
          content: 'In the beginning',
          canonicalRef: 'GEN 1:1',
          type: 'verse',
          unitKey: 'scripture:GEN 1:1',
          displayLabel: '1',
          address: { scheme: 'scripture', book: 'GEN', chapter: 1, verse: '1' },
          sourceLocator: { kind: 'recipe', recipeId: 'ai-verse-prefix', record: 3 },
          variants: [
            { laneId: laneIdFor('fr'), languageTag: 'fr', content: 'Au commencement' },
            { laneId: laneIdFor('arq'), languageTag: 'arq', content: 'فالبداية' },
          ],
        }],
      }),
      env,
    ))!
    const prep = (await prepRes.json()) as { summary: { artifactLinked: string }; changeset: { id: string } }
    expect(prep.summary.artifactLinked).toBe(artifactId)

    const res = (await handleExternalChangesetsRequest(commitReq(token, prep.changeset.id), env))!
    const commit = (await res.json()) as { receipt: { fileId: string } }

    const artifact = await tdb.rows<{ id: string; file_id: string | null }>('artifacts')
    expect(artifact[0].file_id).toBe(commit.receipt.fileId)

    const bindings = await tdb.rows<{
      artifact_id: string
      file_id: string
      member_path: string
      profile_id: string
      fidelity: string
      recipe: unknown
    }>('artifact_bindings')
    expect(bindings).toHaveLength(1)
    expect(bindings[0]).toMatchObject({
      artifact_id: artifactId,
      file_id: commit.receipt.fileId,
      member_path: '01GENproject.SFM',
      profile_id: 'agent:custom-scripture',
      fidelity: 'content-only',
    })
    const recipe = typeof bindings[0].recipe === 'string' ? JSON.parse(bindings[0].recipe) : bindings[0].recipe
    expect(recipe).toMatchObject({ strategy: 'records', config: { versePrefix: '@v' } })

    const cells = await tdb.rows<{
      side: string
      target_lang: string
      value: string
      metadata: unknown
    }>('cells')
    const source = cells.find((cell) => cell.side === 'source')!
    const sourceMeta = typeof source.metadata === 'string' ? JSON.parse(source.metadata) : source.metadata
    expect(sourceMeta.aquillaImport).toMatchObject({
      unitKey: 'scripture:GEN 1:1',
      kind: 'verse',
      displayLabel: '1',
    })
    expect(cells.filter((cell) => cell.side === 'target').map((cell) => cell.target_lang).sort())
      .toEqual(['arq', 'fr'])

    const files = await tdb.rows<{ id: string; meta: unknown }>('files')
    const file = files.find((row) => row.id === commit.receipt.fileId)!
    const fileMeta = typeof file.meta === 'string' ? JSON.parse(file.meta) : file.meta
    expect(fileMeta.aquillaImport).toMatchObject({
      profileId: 'agent:custom-scripture',
      unitCount: 1,
      recipe: { strategy: 'records' },
    })
  })

  it('rejects target variants for lanes the workspace cannot select', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const response = (await handleExternalChangesetsRequest(
      prepareReq(token, {
        kind: 'PlanImport',
        fileName: 'pairs.xlf',
        fileType: 'xliff',
        targetLanguage: 'fr',
        cells: [{ content: 'Hello', variants: [{ laneId: 'de', languageTag: 'de', content: 'Hallo' }] }],
      }),
      env,
    ))!
    expect(response.status).toBe(400)
    expect(JSON.stringify(await response.json())).toMatch(/lane does not exist/)
    expect(await tdb.rows('changesets')).toHaveLength(0)
  })

  it('treats an omitted or blank variant laneId as a missing id, not a language', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    await tdb.pg.query(
      `INSERT INTO lanes (id, project_id, role, language, legacy_tag, position)
       VALUES ('lane-fr', $1, 'target', 'fr', 'fr', 1)`,
      [PROJECT],
    )
    for (const laneId of ['', undefined] as const) {
      const response = (await handleExternalChangesetsRequest(
        prepareReq(token, {
          kind: 'PlanImport',
          fileName: 'pairs.csv',
          fileType: 'csv',
          cells: [{
            content: 'Hello world',
            variants: [{ ...(laneId !== undefined ? { laneId } : {}), content: 'Bonjour monde' }],
          }],
        }),
        env,
      ))!
      expect(response.status).toBe(400)
      const body = (await response.json()) as { error: { message: string } }
      expect(body.error.message).toContain('GET /api/v1/external')
      expect(body.error.message).not.toContain('lane does not exist')
    }
    expect(await tdb.rows('changesets')).toHaveLength(0)
  })

  it('rejects a PlanImport whose artifactId does not exist in the project', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const res = (await handleExternalChangesetsRequest(
      prepareReq(token, {
        kind: 'PlanImport',
        fileName: 'X.usfm',
        fileType: 'usfm',
        artifactId: 'does-not-exist',
        cells: [{ content: 'x' }],
      }),
      env,
    ))!
    expect(res.status).toBe(400)
    expect((await res.json() as { error: { code: string } }).error.code).toBe('validation_failed')
  })

  // AQU-1120: the Agent API wrote the artifact + binding but never the
  // `file_source_blobs` side-car the export route resolves original bytes
  // through, so an agent-imported file 404'd on export.
  it('writes the file_source_blobs side-car so an agent-imported file exports', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const original = '\\id GEN\n\\c 1\n\\v 1 In the beginning\n'
    const up = (await handleExternalArtifactsRequest(
      uploadReq(token, 'Genesis.usfm', new TextEncoder().encode(original)),
      env,
    ))!
    const artifactId = ((await up.json()) as { artifactId: string }).artifactId

    const prepRes = (await handleExternalChangesetsRequest(
      prepareReq(token, {
        kind: 'PlanImport',
        fileName: 'Genesis.usfm',
        fileType: 'usfm',
        artifactId,
        cells: [{ content: 'In the beginning', canonicalRef: 'GEN 1:1', type: 'verse' }],
      }),
      env,
    ))!
    const prep = (await prepRes.json()) as { changeset: { id: string } }
    const commitRes = (await handleExternalChangesetsRequest(commitReq(token, prep.changeset.id), env))!
    const commit = (await commitRes.json()) as { receipt: { fileId: string } }
    const fileId = commit.receipt.fileId

    // The side-car points at the artifact's existing R2 object — no byte copy.
    const artifacts = await tdb.rows<{ id: string; r2_key: string; size_bytes: number | string }>('artifacts')
    const blobs = await tdb.rows<{
      file_id: string
      project_id: string
      format: string
      raw_source: string | null
      r2_key: string | null
      size_bytes: number | string | null
    }>('file_source_blobs')
    expect(blobs).toHaveLength(1)
    expect(blobs[0]).toMatchObject({
      file_id: fileId,
      project_id: PROJECT,
      format: 'usfm',
      raw_source: null,
      r2_key: artifacts[0].r2_key,
    })
    expect(Number(blobs[0].size_bytes)).toBe(new TextEncoder().encode(original).byteLength)

    // End of the regression: export now serves the round-tripped source instead
    // of 404 "no source blob recorded for this file".
    const exportToken = await makeTestToken(SECRET, { projectId: PROJECT, fileId, role: 600 })
    const exportRes = (await handleExportSourceRequest(
      new Request(`https://w/api/v1/projects/${PROJECT}/files/${fileId}/source`, {
        headers: { Authorization: `Bearer ${exportToken}` },
      }),
      env,
    ))!
    expect(exportRes.status).toBe(200)
    expect(await exportRes.text()).toContain('\\v 1 ')
  })

  it('records an unknown fileType as custom-original so the original bytes still export', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const original = 'unit-1\nunit-2\n'
    const up = (await handleExternalArtifactsRequest(
      uploadReq(token, 'notes.weird', new TextEncoder().encode(original)),
      env,
    ))!
    const artifactId = ((await up.json()) as { artifactId: string }).artifactId

    const prepRes = (await handleExternalChangesetsRequest(
      prepareReq(token, {
        kind: 'PlanImport',
        fileName: 'notes.weird',
        fileType: 'weird-in-house-format',
        artifactId,
        cells: [{ content: 'unit-1' }],
      }),
      env,
    ))!
    const prep = (await prepRes.json()) as { changeset: { id: string } }
    const commitRes = (await handleExternalChangesetsRequest(commitReq(token, prep.changeset.id), env))!
    const { receipt } = (await commitRes.json()) as { receipt: { fileId: string } }

    const blobs = await tdb.rows<{ format: string }>('file_source_blobs')
    expect(blobs).toHaveLength(1)
    expect(blobs[0].format).toBe('custom-original')

    const exportToken = await makeTestToken(SECRET, {
      projectId: PROJECT,
      fileId: receipt.fileId,
      role: 600,
    })
    const exportRes = (await handleExportSourceRequest(
      new Request(`https://w/api/v1/projects/${PROJECT}/files/${receipt.fileId}/source`, {
        headers: { Authorization: `Bearer ${exportToken}` },
      }),
      env,
    ))!
    expect(exportRes.status).toBe(200)
    expect(exportRes.headers.get('X-Export-Mode')).toBe('raw-original')
    expect(await exportRes.text()).toBe(original)
  })

  it('leaves no side-car when the plan links no source artifact', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const prepRes = (await handleExternalChangesetsRequest(
      prepareReq(token, {
        kind: 'PlanImport',
        fileName: 'NoArtifact.usfm',
        fileType: 'usfm',
        cells: [{ content: 'x' }],
      }),
      env,
    ))!
    const prep = (await prepRes.json()) as { changeset: { id: string } }
    const commitRes = (await handleExternalChangesetsRequest(commitReq(token, prep.changeset.id), env))!
    expect(commitRes.status).toBe(200)
    expect(await tdb.rows('file_source_blobs')).toHaveLength(0)
  })
})

// ── PlanImport commit replay: crash-retry idempotency (W1-B §4/§9) ───────────
// The flagship idempotency test: a multi-chunk PlanImport crashes mid-commit
// after a PARTIAL apply, then retries. Pre-W1-B, commit minted the file id +
// event ids at commit time, so a retry produced a DUPLICATE file and duplicate
// source cells. Now those ids are minted at prepare and stored; the retry
// re-posts identical ids that the /events idempotency layer (INSERT OR IGNORE
// on event id) dedupes.

describe('PlanImport — commit replay (crash-retry idempotency)', () => {
  it('a mid-commit crash retry of a multi-chunk PlanImport produces zero duplicate events/files', async () => {
    tdb = await seedProject()
    bucket = makeStubBucket()
    env = makeEnv(tdb.db, bucket)
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })

    // 150 cells → create + hide + 150 source cells + reveal = 153 events,
    // spanning multiple PLAN_IMPORT_CHUNK (100) posts on commit.
    const cells = Array.from({ length: 150 }, (_, i) => ({ content: `c${i}` }))
    const prepRes = (await handleExternalChangesetsRequest(
      prepareReq(token, { kind: 'PlanImport', fileName: 'Big.usfm', fileType: 'usfm', cells }),
      env,
    ))!
    const prep = (await prepRes.json()) as { changeset: { id: string } }
    const csId = prep.changeset.id

    // Read the prepare-time id ledger — the crash simulation replays a slice of
    // it, and the retry must converge on exactly these ids.
    const storedRow = (await tdb.rows<{ id: string; summary: unknown }>('changesets')).find(
      (c) => c.id === csId,
    )!
    const summary =
      typeof storedRow.summary === 'string' ? JSON.parse(storedRow.summary) : storedRow.summary
    const planned = summary.plannedIds.planImport as {
      fileId: string
      fileEventId: string
      hideEventId: string
      cells: { cellId: string; eventId: string }[]
    }

    // Simulate a partial apply (worker evicted mid-commit): apply file.create +
    // the first 80 source cells using the EXACT stored ids, through the same
    // /events perimeter commit uses, chained by anchorCellId. Then leave the
    // changeset in the transient 'committing' state.
    const leadTok = await makeTestToken(SECRET, {
      projectId: PROJECT,
      fileId: planned.fileId,
      userId: 1,
      username: 'lead',
      role: 500,
      // What mintInternalSyncToken actually stamps on the external path. The
      // simulation needs it: AQU-1068 gates source.cell.* on the project's
      // cellEditingFloor and exempts this surface by exactly this claim.
      src: 'external',
    })
    const fileEvent: RawEvent<'file.create'> = {
      id: planned.fileEventId,
      schemaVersion: 1,
      kind: 'file.create',
      projectId: PROJECT,
      fileId: planned.fileId,
      parentId: null,
      author: 'lead',
      payload: { name: 'Big.usfm', fileType: 'usfm' },
      clientTs: 1,
    }
    const hideEvent: RawEvent<'file.delete'> = {
      id: planned.hideEventId,
      schemaVersion: 1,
      kind: 'file.delete',
      projectId: PROJECT,
      fileId: planned.fileId,
      parentId: null,
      author: 'lead',
      payload: {},
      clientTs: 1,
    }
    const partialCells: RawEvent<'source.cell.create'>[] = []
    let prev: string | null = null
    for (let i = 0; i < 80; i++) {
      const pc = planned.cells[i]
      partialCells.push({
        id: pc.eventId,
        schemaVersion: 1,
        kind: 'source.cell.create',
        projectId: PROJECT,
        fileId: planned.fileId,
        cellId: pc.cellId,
        parentId: null,
        author: 'lead',
        payload: { cellId: pc.cellId, anchorCellId: prev, value: `c${i}` },
        clientTs: 1,
      })
      prev = pc.cellId
    }
    const partial: RawEvent[] = [fileEvent, hideEvent, ...partialCells]
    const partialRes = await handleEventsWriteRequest(
      new Request('https://w/events', {
        method: 'POST',
        headers: { Authorization: `Bearer ${leadTok}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ events: partial }),
      }),
      env,
    )
    const partialBody = (await partialRes!.json()) as { accepted: unknown[] }
    expect(partialBody.accepted).toHaveLength(82) // file + hide + 80 cells landed

    const hiddenFile = await tdb.db
      .prepare(`SELECT deleted_at FROM files WHERE id = ? AND project_id = ?`)
      .bind(planned.fileId, PROJECT)
      .first<{ deleted_at: number | null }>()
    expect(hiddenFile?.deleted_at).not.toBeNull()

    await tdb.db
      .prepare(`UPDATE changesets SET status = 'committing' WHERE id = ?`)
      .bind(csId)
      .run()

    // Retry the commit: re-posts create + hide + all cells; the 82 already
    // applied dedupe by id, the remaining cells apply, then reveal publishes.
    const res = (await handleExternalChangesetsRequest(commitReq(token, csId), env))!
    expect(res.status).toBe(200)
    const commit = (await res.json()) as { receipt: { appliedCount: number; fileId: string } }
    expect(commit.receipt.fileId).toBe(planned.fileId) // stored id, not a fresh mint
    expect(commit.receipt.appliedCount).toBe(153)

    // Exactly one file — NOT a duplicate from a re-minted file id (the old bug).
    const files = await tdb.rows<{ id: string; deleted_at: number | null }>('files')
    expect(files).toHaveLength(1)
    expect(files[0].id).toBe(planned.fileId)
    expect(files[0].deleted_at).toBeNull()

    // All 150 source cells, no duplicates.
    const sourceCells = (await tdb.rows<{ side: string; file_id: string }>('cells')).filter(
      (c) => c.side === 'source' && c.file_id === planned.fileId,
    )
    expect(sourceCells).toHaveLength(150)

    // Create + 150 source cells remain unique; hide/reveal are also unique.
    const createEvents = (await tdb.rows<{ kind: string }>('events')).filter(
      (e) => e.kind === 'file.create' || e.kind === 'source.cell.create',
    )
    expect(createEvents).toHaveLength(151)
    expect(await tdb.rows('events')).toHaveLength(153)

    // Single changeset row, converged to committed.
    const cs = await tdb.rows<{ status: string }>('changesets')
    expect(cs).toHaveLength(1)
    expect(cs[0].status).toBe('committed')
  })
})

describe('PlanImport — virtual source cells (AQU-2459 Phase B)', () => {
  beforeEach(async () => {
    tdb = await seedProject()
    await ensureProjectLanes(tdb.db, PROJECT, { languages: { source: 'eng', target: 'mgh' } })
    bucket = makeStubBucket()
    env = makeEnv(tdb.db, bucket)
  })

  it('commits virtual PlanImport with zero Postgres source rows, R2 manifest, readback, and externalAiDraft translation', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const usfmBytes = new TextEncoder().encode('\\id GEN\n\\c 1\n\\v 1 In the beginning\n\\v 2 And the earth')
    const up = (await handleExternalArtifactsRequest(uploadReq(token, '01_GEN.usfm', usfmBytes), env))!
    const artifactId = ((await up.json()) as { artifactId: string }).artifactId

    const prepRes = (await handleExternalChangesetsRequest(
      prepareReq(token, {
        kind: 'PlanImport',
        fileName: 'GEN',
        fileType: 'usfm',
        artifactId,
        virtual: true,
        cells: [
          { id: 'gen-1-1', content: 'In the beginning', canonicalRef: 'GEN 1:1', type: 'verse' },
          { id: 'gen-1-2', content: 'And the earth', canonicalRef: 'GEN 1:2', type: 'verse' },
        ],
      }),
      env,
    ))!
    expect(prepRes.status).toBe(200)
    const prep = (await prepRes.json()) as { changeset: { id: string } }

    const commitRes = (await handleExternalChangesetsRequest(
      commitReq(token, prep.changeset.id, { model: 'project-rosetta' }),
      env,
    ))!
    expect(commitRes.status).toBe(200)
    const commit = (await commitRes.json()) as { receipt: { appliedCount: number; fileId: string } }
    const fileId = commit.receipt.fileId
    expect(commit.receipt.appliedCount).toBe(4) // file.create + file.delete + file.revision + file.restore

    // File is marked source_virtual = true with head_revision_n = 1 and visible.
    const files = await tdb.rows<{ id: string; source_virtual: boolean; head_revision_n: number; deleted_at: number | null }>('files')
    const createdFile = files.find((f) => f.id === fileId)
    expect(createdFile?.source_virtual).toBe(true)
    expect(createdFile?.head_revision_n).toBe(1)
    expect(createdFile?.deleted_at).toBeNull()

    // Zero Postgres source rows written!
    const sourceRows = (await tdb.rows<{ side: string; file_id: string }>('cells')).filter(
      (c) => c.side === 'source' && c.file_id === fileId,
    )
    expect(sourceRows).toHaveLength(0)

    // Zero source.cell.create events; provenance stamped on file.revision too.
    const events = await tdb.rows<{ kind: string; provenance: unknown }>('events')
    expect(events.filter((e) => e.kind === 'source.cell.create')).toHaveLength(0)
    const revEvent = events.find((e) => e.kind === 'file.revision')
    expect(revEvent).toBeTruthy()
    const revProv = typeof revEvent?.provenance === 'string' ? JSON.parse(revEvent.provenance) : revEvent?.provenance
    expect(revProv?.changeset_id).toBe(prep.changeset.id)

    const laneRow = await tdb.db
      .prepare(`SELECT id FROM lanes WHERE project_id = ? AND role = 'target' LIMIT 1`)
      .bind(PROJECT)
      .first<{ id: string }>()

    // External read surface hydrates virtual source cells transparently.
    const readRes = (await handleExternalReadRequest(
      new Request(`https://sync.test/api/v1/external/projects/${PROJECT}/files/${fileId}/cells?lane=${encodeURIComponent(laneRow!.id)}`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    ))!
    expect(readRes.status).toBe(200)
    const readBody = (await readRes.json()) as { data: Array<{ side: string; cellId: string; value: string; canonicalRef?: string }> }
    const virtualSources = readBody.data.filter((c) => c.side === 'source')
    expect(virtualSources).toHaveLength(2)
    expect(virtualSources.map((c) => c.cellId)).toEqual(['gen-1-1', 'gen-1-2'])

    // Translate a virtual cell with externalAiDraft -> ai_drafted = 1 + source_content_hash pinned.
    const setPrepRes = (await handleExternalChangesetsRequest(
      prepareReq(token, {
        kind: 'SetTranslation',
        fileId,
        cellId: 'gen-1-1',
        laneId: laneRow!.id,
        value: 'Uchokholhoni',
        externalAiDraft: { model: 'Qwen3-4B (Project Rosetta)', provider: 'project-rosetta' },
      }),
      env,
    ))!
    expect(setPrepRes.status).toBe(200)
    const setPrep = (await setPrepRes.json()) as { changeset: { id: string } }
    const setCommitRes = (await handleExternalChangesetsRequest(commitReq(token, setPrep.changeset.id), env))!
    expect(setCommitRes.status).toBe(200)

    const targets = (await tdb.rows<{ side: string; cell_id: string; value: string; ai_drafted: number; source_content_hash: string | null }>('cells')).filter(
      (c) => c.side === 'target' && c.cell_id === 'gen-1-1',
    )
    expect(targets).toHaveLength(1)
    expect(targets[0].value).toBe('Uchokholhoni')
    expect(targets[0].ai_drafted).toBe(1)
    expect(targets[0].source_content_hash).toBeTruthy()
  })

  it('artifact parse route forwards virtual: true into PlanImport and commits with zero source rows', async () => {
    const token = await credToken(tdb, { credentialId: CRED_LEAD, userId: 1, username: 'lead' })
    const usfmBytes = new TextEncoder().encode('\\id RUT\n\\c 1\n\\v 1 In the days when the judges ruled\n')
    const up = (await handleExternalArtifactsRequest(uploadReq(token, '08_RUT.usfm', usfmBytes), env))!
    const artifactId = ((await up.json()) as { artifactId: string }).artifactId

    const parseRes = (await handleExternalArtifactsRequest(
      new Request(`https://sync.test/api/v1/external/projects/${PROJECT}/artifacts/${artifactId}/parse`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stage: true,
          fileType: 'usfm',
          fileName: 'RUT',
          sourceLanguage: 'eng',
          targetLanguage: 'mgh',
          excludeFrontMatter: true,
          virtual: true,
        }),
      }),
      env,
    ))!
    expect(parseRes.status).toBe(200)
    const staged = (await parseRes.json()) as { changeset: { id: string } }

    const commitRes = (await handleExternalChangesetsRequest(commitReq(token, staged.changeset.id), env))!
    expect(commitRes.status).toBe(200)
    const { receipt } = (await commitRes.json()) as { receipt: { fileId: string } }
    const fileRow = await tdb.db
      .prepare(`SELECT source_virtual, head_revision_n FROM files WHERE id = ? AND project_id = ?`)
      .bind(receipt.fileId, PROJECT)
      .first<{ source_virtual: boolean; head_revision_n: number }>()
    expect(fileRow?.source_virtual).toBe(true)
    expect(fileRow?.head_revision_n).toBe(1)
    const srcRows = (await tdb.rows<{ side: string; file_id: string }>('cells')).filter(
      (c) => c.side === 'source' && c.file_id === receipt.fileId,
    )
    expect(srcRows).toHaveLength(0)
  })
})
