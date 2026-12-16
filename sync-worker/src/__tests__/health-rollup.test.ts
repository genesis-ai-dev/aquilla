// AQU-181: health-rollup route unit tests.
//
// Tests the confidence-based health rollup at the propagate-health level
// (the pure function) and the route's integration with a mock DB/auth.
// We keep these DB-free where possible (propagate-health is pure), and test
// the route at the HTTP boundary with a mock DB for integration coverage.
//
// AQU-190 addition: token auth tests — a properly minted sync-token (aud=sync,
// correct projectId) MUST pass; a raw auth-worker JWT (no aud=sync) MUST be
// rejected with 401. These tests are the sync-worker half of the AQU-190 fix.

import { describe, it, expect } from 'vitest'
import { propagateHealth, type PropNode, type PropEdges } from '../lib/confidence/propagate-health'

// ---------------------------------------------------------------------------
// Confidence-derived health rollup (pure, DB-free)
// ---------------------------------------------------------------------------

describe('confidence-derived health rollup (AQU-181)', () => {
  const OPTS = { perHopDecay: 0.8, maxHops: 4 }

  it('a project of all validated cells has health 100', () => {
    const nodes: PropNode[] = [
      { id: 'A', validated: true },
      { id: 'B', validated: true },
    ]
    const health = propagateHealth(nodes, new Map(), OPTS)
    // health = mean(100, 100) = 100
    const values = Array.from(nodes, (n) => health.get(n.id) ?? 0)
    const mean = Math.round(values.reduce((a, b) => a + b, 0) / values.length)
    expect(mean).toBe(100)
  })

  it('a project of all unvalidated cells with no neighbors has health 0', () => {
    const nodes: PropNode[] = [
      { id: 'X', validated: false },
      { id: 'Y', validated: false },
    ]
    const health = propagateHealth(nodes, new Map(), OPTS)
    const values = Array.from(nodes, (n) => health.get(n.id) ?? 0)
    const mean = values.reduce((a, b) => a + b, 0) / values.length
    expect(mean).toBe(0)
  })

  it('a mixed project: one validated anchor + one direct neighbor gives mean > 0 and < 100', () => {
    // V(validated) ← X(r=1, a=1). health(V)=100, health(X)=80. mean=90.
    const nodes: PropNode[] = [
      { id: 'V', validated: true },
      { id: 'X', validated: false },
    ]
    const edges: PropEdges = new Map([['X', [{ to: 'V', r: 1, a: 1 }]]])
    const health = propagateHealth(nodes, edges, OPTS)
    const values = Array.from(nodes, (n) => health.get(n.id) ?? 0)
    const mean = values.reduce((a, b) => a + b, 0) / values.length
    // 100 + 80 = 180 / 2 = 90
    expect(mean).toBeCloseTo(90)
    expect(mean).toBeGreaterThan(0)
    expect(mean).toBeLessThan(100)
  })

  it('maxHops=1 limits propagation to direct neighbors only', () => {
    // V(validated) ← B ← C. With maxHops=1: B gets 80, C gets 0.
    const nodes: PropNode[] = [
      { id: 'V', validated: true },
      { id: 'B', validated: false },
      { id: 'C', validated: false },
    ]
    const edges: PropEdges = new Map([
      ['B', [{ to: 'V', r: 1, a: 1 }]],
      ['C', [{ to: 'B', r: 1, a: 1 }]],
    ])
    const health = propagateHealth(nodes, edges, { perHopDecay: 0.8, maxHops: 1 })
    expect(health.get('V')).toBe(100)
    expect(health.get('B')).toBeCloseTo(80) // one hop from V
    expect(health.get('C')).toBe(0) // needs 2 hops but capped at 1
  })

  it('maxHops=2 reaches second-hop neighbors', () => {
    const nodes: PropNode[] = [
      { id: 'V', validated: true },
      { id: 'B', validated: false },
      { id: 'C', validated: false },
    ]
    const edges: PropEdges = new Map([
      ['B', [{ to: 'V', r: 1, a: 1 }]],
      ['C', [{ to: 'B', r: 1, a: 1 }]],
    ])
    const health = propagateHealth(nodes, edges, { perHopDecay: 0.8, maxHops: 2 })
    expect(health.get('C')).toBeCloseTo(64) // 0.8 × 0.8 × 100
  })

  it('per-hop decay of 1.0 does not decay (identity propagation)', () => {
    const nodes: PropNode[] = [
      { id: 'V', validated: true },
      { id: 'B', validated: false },
    ]
    const edges: PropEdges = new Map([['B', [{ to: 'V', r: 1, a: 1 }]]])
    const health = propagateHealth(nodes, edges, { perHopDecay: 1.0, maxHops: 4 })
    expect(health.get('B')).toBeCloseTo(100)
  })
})

// ---------------------------------------------------------------------------
// Health rollup route — HTTP integration with a mock DB
// ---------------------------------------------------------------------------

import { handleHealthRollupRequest } from '../events/health-rollup-route'

// Minimal mock for AquillaDb that returns controlled data.
function makeMockDb(rows: {
  files?: Array<{ file_id: string }>
  cellsByFile?: Record<string, Array<{ cell_id: string; source_text: string; target_text: string; validated: number }>>
}): AquillaDb {
  // We stub the chain: db.prepare(sql).bind(...).all() → { results: [...] }
  const stub = {
    prepare: (sql: string) => ({
      bind: (..._args: unknown[]) => ({
        first: async <T>(): Promise<T | null> => null,
        all: async <T>(): Promise<{ results: T[] }> => {
          // File listing query
          if (sql.includes("DISTINCT file_id")) {
            return { results: (rows.files ?? []) as unknown as T[] }
          }
          // Cell listing query for a specific file (scoped by bind args)
          // We can't easily introspect bind args in this mock, so return empty for simplicity.
          // The route-level integration is tested at propagateHealth level above.
          return { results: [] as T[] }
        },
      }),
    }),
  }
  return stub as unknown as AquillaDb
}

// Minimal HMAC-based JWT for testing — we use a mock that accepts any token.
const FAKE_SECRET = 'test-secret'
const FAKE_PROJECT_ID = 'proj-test-123'

// Instead of hitting the real verifyTokenForProject (which needs a real HMAC),
// we test the route's response shape when auth succeeds by mocking at DB level.
// The auth path is already exercised by the existing dispatch/route tests.
// Here we verify the route returns null for non-matching paths and 401 when
// the Authorization header is missing.

describe('handleHealthRollupRequest (AQU-181)', () => {
  it('returns null for non-matching paths', async () => {
    const req = new Request('https://example.com/api/v1/projects/p/cells')
    const env = { AQUILLA_PG: makeMockDb({}), SYNC_SECRET_KEY: FAKE_SECRET }
    const res = await handleHealthRollupRequest(req, env as unknown as Parameters<typeof handleHealthRollupRequest>[1])
    expect(res).toBeNull()
  })

  it('returns null for non-GET methods', async () => {
    const req = new Request(
      `https://example.com/api/v1/projects/${FAKE_PROJECT_ID}/health-rollup`,
      { method: 'POST' },
    )
    const env = { AQUILLA_PG: makeMockDb({}), SYNC_SECRET_KEY: FAKE_SECRET }
    const res = await handleHealthRollupRequest(req, env as unknown as Parameters<typeof handleHealthRollupRequest>[1])
    expect(res).toBeNull()
  })

  it('returns 401 when Authorization header is missing', async () => {
    const req = new Request(
      `https://example.com/api/v1/projects/${FAKE_PROJECT_ID}/health-rollup`,
    )
    const env = { AQUILLA_PG: makeMockDb({}), SYNC_SECRET_KEY: FAKE_SECRET }
    const res = await handleHealthRollupRequest(req, env as unknown as Parameters<typeof handleHealthRollupRequest>[1])
    expect(res).not.toBeNull()
    expect(res!.status).toBe(401)
  })

  it('returns 500 when SYNC_SECRET_KEY is missing', async () => {
    const req = new Request(
      `https://example.com/api/v1/projects/${FAKE_PROJECT_ID}/health-rollup`,
      { headers: { Authorization: 'Bearer fake' } },
    )
    const env = { AQUILLA_PG: makeMockDb({}) }
    const res = await handleHealthRollupRequest(req, env as unknown as Parameters<typeof handleHealthRollupRequest>[1])
    expect(res).not.toBeNull()
    expect(res!.status).toBe(500)
  })

  it('returns 500 when AQUILLA_PG is missing', async () => {
    const req = new Request(
      `https://example.com/api/v1/projects/${FAKE_PROJECT_ID}/health-rollup`,
      { headers: { Authorization: 'Bearer fake' } },
    )
    const env = { SYNC_SECRET_KEY: FAKE_SECRET }
    const res = await handleHealthRollupRequest(req, env as unknown as Parameters<typeof handleHealthRollupRequest>[1])
    expect(res).not.toBeNull()
    expect(res!.status).toBe(500)
  })
})

// ---------------------------------------------------------------------------
// AQU-190: Token auth — sync-token passes, raw auth JWT rejected
// ---------------------------------------------------------------------------
//
// The health-rollup route uses verifyTokenForProject which requires aud=sync
// and the correct projectId. This is the server-side half of the AQU-190 fix:
// a properly minted sync-token must succeed while a raw auth-worker JWT (which
// has no aud=sync claim) is rejected with 401 "wrong audience".

import { makeTestToken } from './helpers/auth'
import { makeTestDb } from './helpers/pg-test-db'
import { sign } from 'hono/jwt'

describe('handleHealthRollupRequest — token auth (AQU-190)', () => {
  it('accepts a valid minted sync-token with aud=sync and correct projectId', async () => {
    const token = await makeTestToken(FAKE_SECRET, {
      projectId: FAKE_PROJECT_ID,
      // fileId is embedded in the token but verifyTokenForProject does NOT check it —
      // any fileId (including the "__project__" sentinel) must pass.
      fileId: '__project__',
      role: 100,
    })
    const req = new Request(
      `https://example.com/api/v1/projects/${FAKE_PROJECT_ID}/health-rollup`,
      { headers: { Authorization: `Bearer ${token}` } },
    )
    const env = { AQUILLA_PG: makeMockDb({}), SYNC_SECRET_KEY: FAKE_SECRET }
    const res = await handleHealthRollupRequest(req, env as unknown as Parameters<typeof handleHealthRollupRequest>[1])
    // 200 (empty project, health=0) — importantly NOT 401 or 403.
    expect(res).not.toBeNull()
    expect(res!.status).toBe(200)
  })

  it('accepts a sync-token with the __project__ sentinel fileId (as useProjectHealth mints)', async () => {
    // This is the exact scenario the AQU-190 fix enables: mint with __project__
    // sentinel fileId, pass to /health-rollup. verifyTokenForProject must accept it.
    const token = await makeTestToken(FAKE_SECRET, {
      projectId: FAKE_PROJECT_ID,
      fileId: '__project__',
      role: 400,
    })
    const req = new Request(
      `https://example.com/api/v1/projects/${FAKE_PROJECT_ID}/health-rollup`,
      { headers: { Authorization: `Bearer ${token}` } },
    )
    const env = { AQUILLA_PG: makeMockDb({}), SYNC_SECRET_KEY: FAKE_SECRET }
    const res = await handleHealthRollupRequest(req, env as unknown as Parameters<typeof handleHealthRollupRequest>[1])
    expect(res!.status).toBe(200)
  })

  it('rejects a raw auth-worker JWT (no aud=sync) with 401', async () => {
    // Simulate a raw auth-worker JWT: signed with a different key (wrong sig) OR
    // lacking aud=sync. We test the aud=sync check by building a token without it.
    const rawAuthClaims = {
      userId: 1,
      username: 'alice',
      sub: 'alice',
      // No aud: 'sync' — this is what the auth-worker issues.
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    }
    const rawAuthJwt = await sign(rawAuthClaims as Record<string, unknown>, FAKE_SECRET, 'HS256')

    const req = new Request(
      `https://example.com/api/v1/projects/${FAKE_PROJECT_ID}/health-rollup`,
      { headers: { Authorization: `Bearer ${rawAuthJwt}` } },
    )
    const env = { AQUILLA_PG: makeMockDb({}), SYNC_SECRET_KEY: FAKE_SECRET }
    const res = await handleHealthRollupRequest(req, env as unknown as Parameters<typeof handleHealthRollupRequest>[1])
    // The route must reject the raw auth JWT — wrong audience.
    expect(res!.status).toBe(401)
  })

  it('rejects a sync-token scoped to the wrong projectId with 403', async () => {
    const token = await makeTestToken(FAKE_SECRET, {
      projectId: 'different-project',
      fileId: 'f1',
      role: 400,
    })
    const req = new Request(
      `https://example.com/api/v1/projects/${FAKE_PROJECT_ID}/health-rollup`,
      { headers: { Authorization: `Bearer ${token}` } },
    )
    const env = { AQUILLA_PG: makeMockDb({}), SYNC_SECRET_KEY: FAKE_SECRET }
    const res = await handleHealthRollupRequest(req, env as unknown as Parameters<typeof handleHealthRollupRequest>[1])
    expect(res!.status).toBe(403)
  })

  it('does not let a hidden lane change the score', async () => {
    const { db } = await makeTestDb({
      lanes: [
        { id: 'deflane1', project_id: FAKE_PROJECT_ID, role: 'target', name: 'Spanish', legacy_tag: '' },
        { id: 'frlane01', project_id: FAKE_PROJECT_ID, role: 'target', name: 'French', legacy_tag: 'fr' },
      ],
      cells: [
        {
          project_id: FAKE_PROJECT_ID, file_id: 'file-gen', cell_id: 'c1',
          side: 'source', value: 'In the beginning', target_lang: '',
          event_id: 'src', last_editor: 'x', last_edit_at: 1, validated: 0, word_count: 3,
        },
        {
          project_id: FAKE_PROJECT_ID, file_id: 'file-gen', cell_id: 'c1',
          side: 'target', value: 'Au commencement', target_lang: 'fr',
          event_id: 'fr', last_editor: 'x', last_edit_at: 2, validated: 1, word_count: 2,
        },
      ],
    })
    const token = await makeTestToken(FAKE_SECRET, {
      projectId: FAKE_PROJECT_ID,
      fileId: '__project__',
      role: 400,
      laneGrants: [{ lane: 'deflane1', level: 400 }],
    })
    const req = new Request(
      `https://example.com/api/v1/projects/${FAKE_PROJECT_ID}/health-rollup`,
      { headers: { Authorization: `Bearer ${token}` } },
    )
    const res = await handleHealthRollupRequest(req, {
      AQUILLA_PG: db,
      SYNC_SECRET_KEY: FAKE_SECRET,
      LANE_READ_WALL: '1',
    })
    expect(res!.status).toBe(200)
    const body = await res!.json() as { projectHealth: number; totalCells: number }
    // French is translated and validated. This caller was granted only the
    // default lane, which has no translation, so the ring stays empty.
    expect(body.totalCells).toBe(0)
    expect(body.projectHealth).toBe(0)
  })

  it('rejects a token with insufficient role (role < 100) with 403', async () => {
    const token = await makeTestToken(FAKE_SECRET, {
      projectId: FAKE_PROJECT_ID,
      fileId: 'f1',
      role: 50, // below viewer threshold
    })
    const req = new Request(
      `https://example.com/api/v1/projects/${FAKE_PROJECT_ID}/health-rollup`,
      { headers: { Authorization: `Bearer ${token}` } },
    )
    const env = { AQUILLA_PG: makeMockDb({}), SYNC_SECRET_KEY: FAKE_SECRET }
    const res = await handleHealthRollupRequest(req, env as unknown as Parameters<typeof handleHealthRollupRequest>[1])
    expect(res!.status).toBe(403)
  })
})
