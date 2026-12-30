// Tests for handleEventsWriteRequest (POST /events) under AD-2 / AD-9.

import { describe, it, expect, vi } from 'vitest'

// route.ts imports broadcast.ts → partyserver (cloudflare:* imports).
// Mock partyserver so Node's ESM loader doesn't choke.
vi.mock('partyserver', () => ({
  getServerByName: vi.fn().mockResolvedValue({
    fetch: vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 })),
  }),
}))

import { handleEventsWriteRequest, EVENT_APPLIED_ROWS_MAX_CELLS } from '../events/route'
import { handleCellsReadRequest } from '../events/cells-read-route'
import { handleRebuildProjectionRequest } from '../events/rebuild'
import { makeTestDb } from './helpers/pg-test-db'
import { makeTestToken } from './helpers/auth'
import type { RawEvent } from '../events/types'

const SECRET = 'test-secret'

async function makeToken(overrides: Record<string, unknown> = {}): Promise<string> {
  return makeTestToken(SECRET, {
    projectId: 'proj-a',
    fileId: 'file-x',
    ...overrides,
  } as any)
}

function targetCreate(
  overrides: Partial<RawEvent<'target.cell.create'>> = {},
): RawEvent<'target.cell.create'> {
  return {
    id: 'evt-create-001',
    schemaVersion: 1,
    kind: 'target.cell.create',
    projectId: 'proj-a',
    fileId: 'file-x',
    cellId: 'cell-1',
    parentId: null,
    author: 'alice',
    payload: { cellId: 'cell-1', value: 'hello', valueHtml: '<p>hello</p>' },
    clientTs: 1000,
    ...overrides,
  }
}

function targetCommit(
  overrides: Partial<RawEvent<'target.cell.commit'>> = {},
): RawEvent<'target.cell.commit'> {
  return {
    id: 'evt-commit-001',
    schemaVersion: 1,
    kind: 'target.cell.commit',
    projectId: 'proj-a',
    fileId: 'file-x',
    cellId: 'cell-1',
    parentId: 'evt-create-001',
    author: 'alice',
    payload: { value: 'updated', valueHtml: '<p>updated</p>' },
    clientTs: 2000,
    ...overrides,
  }
}

function sourceCreate(
  overrides: Partial<RawEvent<'source.cell.create'>> = {},
): RawEvent<'source.cell.create'> {
  return {
    id: 'evt-src-create-001',
    schemaVersion: 1,
    kind: 'source.cell.create',
    projectId: 'proj-a',
    fileId: 'file-x',
    cellId: 'cell-1',
    parentId: null,
    author: 'import-bot',
    payload: { cellId: 'cell-1', value: 'source text' },
    clientTs: 0,
    ...overrides,
  }
}

function validate(
  overrides: Partial<RawEvent<'cell.validate'>> = {},
): RawEvent<'cell.validate'> {
  return {
    id: 'evt-validate-001',
    schemaVersion: 1,
    kind: 'cell.validate',
    projectId: 'proj-a',
    fileId: 'file-x',
    cellId: 'cell-1',
    parentId: 'evt-create-001',
    author: 'bob',
    payload: { editEventId: 'evt-create-001' },
    clientTs: 3000,
    ...overrides,
  }
}

function makeEnv(db?: AquillaDb, secret: string | undefined = SECRET) {
  return { AQUILLA_PG: db, SYNC_SECRET_KEY: secret }
}

async function makeRequest(events: unknown[], token?: string): Promise<Request> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`
  return new Request('https://worker/events', {
    method: 'POST',
    headers,
    body: JSON.stringify({ events }),
  })
}

// ── URL / method / env / body ──────────────────────────────────────────

describe('POST /events — wiring', () => {
  it('returns null for non-/events URLs', async () => {
    const req = new Request('https://worker/admin/projects/p1/rebuild-projection', { method: 'POST' })
    expect(await handleEventsWriteRequest(req, makeEnv((await makeTestDb()).db))).toBeNull()
  })

  it('returns 405 for non-POST', async () => {
    const req = new Request('https://worker/events', { method: 'GET' })
    const res = (await handleEventsWriteRequest(req, makeEnv((await makeTestDb()).db)))!
    expect(res.status).toBe(405)
  })

  it('returns 500 when SYNC_SECRET_KEY missing', async () => {
    const req = new Request('https://worker/events', {
      method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' },
    })
    const res = (await handleEventsWriteRequest(req, { AQUILLA_PG: (await makeTestDb()).db, SYNC_SECRET_KEY: undefined }))!
    expect(res.status).toBe(500)
  })

  it('returns 400 for invalid JSON body', async () => {
    const req = new Request('https://worker/events', {
      method: 'POST', body: 'not json', headers: { 'Content-Type': 'text/plain' },
    })
    const res = (await handleEventsWriteRequest(req, makeEnv((await makeTestDb()).db)))!
    expect(res.status).toBe(400)
  })

  it('returns 200 with empty arrays for an empty batch', async () => {
    const token = await makeToken()
    const res = (await handleEventsWriteRequest(await makeRequest([], token), makeEnv((await makeTestDb()).db)))!
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.accepted).toEqual([])
    expect(body.rejected).toEqual([])
  })
})

// ── Author / authorization ─────────────────────────────────────────────

describe('POST /events — authorization', () => {
  it('writes the token username as the events.author (not the client-supplied author)', async () => {
    const token = await makeToken({ username: 'token-alice' })
    const event = targetCreate({ author: 'mallory' })
    const { db, snapshot } = await makeTestDb()
    await handleEventsWriteRequest(await makeRequest([event], token), makeEnv(db))
    const tables = (await snapshot())
    expect(tables.events[0].author).toBe('token-alice')
  })

  it('rejects source.cell.* from a VIEWER token with 403', async () => {
    // The static floor in role-policy.ts is COMMENTER (200), and since
    // 2026-09-09 it is the ONLY server floor on this kind — the project's
    // `cellEditingFloor` tier is enforced at the button instead. A viewer (100)
    // is the rank this still refuses. (This test named a CONTRIBUTOR until the
    // tier came out; a contributor is above the static floor and is now
    // accepted, which the two tests below assert directly.)
    const token = await makeToken({ role: 100 })
    const event = sourceCreate()
    const { db, snapshot } = await makeTestDb()
    const res = (await handleEventsWriteRequest(await makeRequest([event], token), makeEnv(db)))!
    const body = await res.json() as any
    expect(body.rejected).toHaveLength(1)
    expect(body.rejected[0].status).toBe(403)
  })

  it('ACCEPTS source.cell.* from a PROJECT_LEAD token on a project that never opted in', async () => {
    // AQU-1068, reversed on 2026-09-09. This used to assert a 403: the
    // `cellEditingFloor` tier defaulted to "none" and refused every rank at
    // this perimeter. The tier is now a product rule enforced at the button
    // (see authorize.ts), because refusing here also refused audio-cue
    // re-import, DCS upstream import and diarization — all of which emit this
    // kind through the user's own outbox. What is left is the static floor.
    const token = await makeToken({ role: 500 })
    const event = sourceCreate()
    const { db, snapshot } = await makeTestDb()
    const res = (await handleEventsWriteRequest(await makeRequest([event], token), makeEnv(db)))!
    const body = await res.json() as any
    expect(body.accepted).toHaveLength(1)
    expect((await snapshot()).events[0].kind).toBe('source.cell.create')
  })

  it('accepts it with a tier set too — the tier changes nothing at this layer', async () => {
    const token = await makeToken({ role: 500 })
    const event = sourceCreate()
    const { db, snapshot } = await makeTestDb({
      project_settings: [
        { project_id: 'proj-a', settings: JSON.stringify({ cellEditingFloor: 'maintainer' }) },
      ],
    })
    const res = (await handleEventsWriteRequest(await makeRequest([event], token), makeEnv(db)))!
    const body = await res.json() as any
    expect(body.accepted).toHaveLength(1)
    expect((await snapshot()).events[0].kind).toBe('source.cell.create')
  })

  it('rejects target.cell.commit from a COMMENTER token (< CONTRIBUTOR)', async () => {
    const token = await makeToken({ role: 200 })
    const event = targetCommit()
    const { db, snapshot } = await makeTestDb()
    const res = (await handleEventsWriteRequest(await makeRequest([event], token), makeEnv(db)))!
    const body = await res.json() as any
    expect(body.rejected[0].status).toBe(403)
  })
})

// ── Batch isolation ────────────────────────────────────────────────────

describe('POST /events — one malformed event does not take its batch down', () => {
  it('rejects a bad file.track.set per-event (400) and still accepts its co-batched sibling', async () => {
    // file.track.set is the only handler that validates a payload SHAPE, and
    // it used to signal every refusal with a bare throw. Nothing catches
    // between the handler and the worker's fetch handler, so the whole POST
    // 500'd — every other event in the batch lost with it. The client reads
    // 5xx as transient and retries without burning its attempt budget, so the
    // bad event came straight back at the head of the next batch: an outbox
    // wedged forever, for every project the user had open. A per-event 400 in
    // `rejected` is what lets the flusher drop it and move on.
    const token = await makeToken({ role: 600 })
    const { db, snapshot } = await makeTestDb()

    const badTrackSet = {
      id: 'evt-track-bad',
      schemaVersion: 1,
      kind: 'file.track.set',
      projectId: 'proj-a',
      fileId: 'file-x',
      cellId: null,
      parentId: null,
      author: 'alice',
      // An empty patch says nothing and is refused by the handler.
      payload: { trackId: 'source-subtitles', patch: {} },
      clientTs: 1000,
    }
    const good = targetCreate({ id: 'evt-create-good' })

    const res = (await handleEventsWriteRequest(
      // Poison at the HEAD, which is where the client's file-grouped batches
      // would have put it.
      await makeRequest([badTrackSet, good], token),
      makeEnv(db),
    ))!
    expect(res.status).toBe(200)

    const body = (await res.json()) as any
    expect(body.rejected).toHaveLength(1)
    expect(body.rejected[0].id).toBe('evt-track-bad')
    expect(body.rejected[0].status).toBe(400)
    expect(body.accepted.map((a: any) => a.id)).toEqual(['evt-create-good'])

    // The sibling really committed — "accepted" here is not just a label on a
    // batch that never reached Postgres.
    const events = (await snapshot()).events
    expect(events.map((e: any) => e.id)).toEqual(['evt-create-good'])
  })
})

// ── DB-failure error responses never echo raw driver/DB error text ────────

describe('POST /events — DB batch failure responses stay generic', () => {
  it('reports a generic "DB batch failed" reason, never the raw driver error, when the write transaction throws', async () => {
    const token = await makeToken({ role: 600 })
    const { db } = await makeTestDb()
    const failingDb = Object.create(db) as typeof db
    const failBatch = async () => {
      throw new Error('relation "cells" violates constraint fk_cells_project_id_9f21 on column project_id')
    }
    failingDb.batch = failBatch
    failingDb.batchPipelined = failBatch

    const res = (await handleEventsWriteRequest(
      await makeRequest([targetCreate()], token),
      makeEnv(failingDb),
    ))!
    expect(res.status).toBe(200)

    const body = (await res.json()) as any
    expect(body.rejected).toHaveLength(1)
    expect(body.rejected[0].status).toBe(500)
    expect(body.rejected[0].reason).toBe('DB batch failed')
    expect(body.rejected[0].reason).not.toMatch(/relation|constraint|fk_cells/)
  })

  it('AQU-3033: retries transient Postgres 40P01 deadlocks on chunk commit and succeeds', async () => {
    const token = await makeToken({ role: 600 })
    const { db, snapshot } = await makeTestDb()
    const flakyDb = Object.create(db) as typeof db
    let writeAttempts = 0
    const flakyRun: typeof db.batch = async (stmts) => {
      const isEventWrite = stmts.some((s) =>
        String((s as unknown as { _sql?: () => string })._sql?.() ?? '').includes('INSERT INTO events'),
      )
      if (isEventWrite) {
        writeAttempts += 1
        if (writeAttempts === 1) {
          throw Object.assign(new Error('deadlock detected'), { code: '40P01' })
        }
        if (writeAttempts === 2) {
          // Also cover a driver-wrapped error carrying SQLSTATE on `cause`.
          throw new Error('wrapped deadlock', {
            cause: Object.assign(new Error('deadlock detected'), { code: '40P01' }),
          })
        }
      }
      return db.batch(stmts)
    }
    flakyDb.batch = flakyRun
    flakyDb.batchPipelined = flakyRun

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const res = (await handleEventsWriteRequest(
        await makeRequest([targetCreate({ id: 'evt-deadlock-ok' })], token),
        makeEnv(flakyDb),
        undefined,
        { deadlockRetryDelayMs: 0 },
      ))!
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(writeAttempts).toBe(3)
      expect(body.rejected).toEqual([])
      expect(body.accepted).toEqual([{ id: 'evt-deadlock-ok' }])
      expect((await snapshot()).events.map((e: any) => e.id)).toEqual(['evt-deadlock-ok'])
    } finally {
      warn.mockRestore()
    }
  })

  it('AQU-3033: gives up with 500 DB batch failed after exhausting 40P01 retries, and never retries non-40P01 errors', async () => {
    const token = await makeToken({ role: 600 })
    const { db } = await makeTestDb()
    const deadlockingDb = Object.create(db) as typeof db
    let deadlockAttempts = 0
    const alwaysDeadlock = async () => {
      deadlockAttempts += 1
      throw Object.assign(new Error('deadlock detected'), { code: '40P01' })
    }
    deadlockingDb.batch = alwaysDeadlock
    deadlockingDb.batchPipelined = alwaysDeadlock

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = (await handleEventsWriteRequest(
        await makeRequest([targetCreate({ id: 'evt-deadlock-exhausted' })], token),
        makeEnv(deadlockingDb),
        undefined,
        { deadlockRetryDelayMs: 0 },
      ))!
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(deadlockAttempts).toBe(4)
      expect(body.rejected).toEqual([{ id: 'evt-deadlock-exhausted', status: 500, reason: 'DB batch failed' }])

      // Non-40P01 errors must not retry.
      let otherAttempts = 0
      const otherErrDb = Object.create(db) as typeof db
      const failOnce = async () => {
        otherAttempts += 1
        throw Object.assign(new Error('invalid input syntax'), { code: '22P02' })
      }
      otherErrDb.batch = failOnce
      otherErrDb.batchPipelined = failOnce
      const res2 = (await handleEventsWriteRequest(
        await makeRequest([targetCreate({ id: 'evt-non-deadlock' })], token),
        makeEnv(otherErrDb),
        undefined,
        { deadlockRetryDelayMs: 0 },
      ))!
      expect(res2.status).toBe(200)
      expect(otherAttempts).toBe(1)
    } finally {
      warn.mockRestore()
      errSpy.mockRestore()
    }
  })
})

// ── server_seq monotonicity ────────────────────────────────────────────

describe('POST /events — server_seq', () => {
  it('assigns a monotonically increasing server_seq per project', async () => {
    const token = await makeToken()
    const { db, snapshot } = await makeTestDb()
    const events = [
      targetCreate({ id: 'a', cellId: 'cell-1', payload: { cellId: 'cell-1', value: '1' } }),
      targetCreate({ id: 'b', cellId: 'cell-2', payload: { cellId: 'cell-2', value: '2' } }),
      targetCreate({ id: 'c', cellId: 'cell-3', payload: { cellId: 'cell-3', value: '3' } }),
    ]
    await handleEventsWriteRequest(await makeRequest(events, token), makeEnv(db))
    const tables = (await snapshot())
    expect(tables.events).toHaveLength(3)
    const seqs = tables.events.map((e: any) => e.server_seq).sort((a: number, b: number) => a - b)
    expect(seqs).toEqual([1, 2, 3])
  })

  it('two concurrent /events requests for the same project produce strictly distinct seqs', async () => {
    // server_seq is now derived inside each events INSERT via a correlated
    // subquery, so within a single batch each statement picks the next seq
    // from the just-inserted prior row, and concurrent batches serialise at
    // the database primary. The pre-fix code read MAX once per request in JS and
    // pre-computed seqs, which collided on the UNIQUE INDEX
    // idx_events_project_seq under concurrency.
    //
    // The in-memory fake cannot deterministically interleave two route
    // handlers across microtasks the way real Postgres interleaves HTTP requests,
    // so this test mostly documents the contract; the fake additionally
    // enforces the UNIQUE constraint, so any code path that produces a
    // duplicate (project_id, server_seq) trips loudly.
    const token = await makeToken()
    const { db, snapshot } = await makeTestDb()

    const batchA = [
      targetCreate({ id: 'a1', cellId: 'cell-a1', payload: { cellId: 'cell-a1', value: 'a1' } }),
      targetCreate({ id: 'a2', cellId: 'cell-a2', payload: { cellId: 'cell-a2', value: 'a2' } }),
    ]
    const batchB = [
      targetCreate({ id: 'b1', cellId: 'cell-b1', payload: { cellId: 'cell-b1', value: 'b1' } }),
      targetCreate({ id: 'b2', cellId: 'cell-b2', payload: { cellId: 'cell-b2', value: 'b2' } }),
    ]

    await Promise.all([
      handleEventsWriteRequest(await makeRequest(batchA, token), makeEnv(db)),
      handleEventsWriteRequest(await makeRequest(batchB, token), makeEnv(db)),
    ])

    const tables = (await snapshot())
    expect(tables.events).toHaveLength(4)
    const seqs = tables.events.map((e: any) => e.server_seq).sort((a: number, b: number) => a - b)
    expect(new Set(seqs).size).toBe(4)
    expect(seqs).toEqual([1, 2, 3, 4])
  })
})

// ── AD-2 parent-chain rule ─────────────────────────────────────────────

describe('POST /events — AD-2 first-child-of-parent', () => {
  it('cell commits follow first-child-of-parent: a later sibling is logged but does NOT overwrite the projection', async () => {
    const token = await makeToken()
    const { db, snapshot } = await makeTestDb()

    // Genesis create.
    const create = targetCreate({ id: 'evt-create-001' })
    const r0 = await handleEventsWriteRequest(await makeRequest([create], token), makeEnv(db))
    expect((await r0!.json() as any).accepted).toHaveLength(1)

    // Two commits with the SAME parent_id — the Alice/Bob race from the
    // spec, or the equivalent offline-reconnect scenario where the
    // reconnected client's queued commit flushes long after a concurrent
    // online commit has already projected.
    //
    // Per AD-2 (03-data-model.md): the first commit accepted at this
    // parent_id wins the chain slot; the second is durably logged but
    // does NOT advance the projection. It is reported in `stale` so the
    // client outbox can surface "your edit was bumped" and offer a
    // promote-from-history affordance.
    const first = targetCommit({
      id: 'evt-first',
      parentId: 'evt-create-001',
      payload: { value: 'FIRST' },
    })
    const second = targetCommit({
      id: 'evt-second',
      parentId: 'evt-create-001',
      payload: { value: 'SECOND' },
    })

    const r1 = await handleEventsWriteRequest(await makeRequest([first], token), makeEnv(db))
    expect((await r1!.json() as any).accepted).toHaveLength(1)

    let cell = (await snapshot()).cells[0]
    expect(cell.value).toBe('FIRST')
    expect(cell.event_id).toBe('evt-first')

    // Second commit on the same parent: accepted (200, durable in `events`)
    // but flagged stale and projection is unchanged.
    const r2 = await handleEventsWriteRequest(await makeRequest([second], token), makeEnv(db))
    const body2 = await r2!.json() as any
    expect(body2.accepted).toHaveLength(1)
    expect(body2.rejected).toHaveLength(0)
    expect(body2.stale).toHaveLength(1)
    expect(body2.stale[0].id).toBe('evt-second')

    const events = (await snapshot()).events
    // Both events durably persisted.
    expect(events.find((e: any) => e.id === 'evt-first')).toBeDefined()
    expect(events.find((e: any) => e.id === 'evt-second')).toBeDefined()

    cell = (await snapshot()).cells[0]
    // Projection still pinned to the first-child winner.
    expect(cell.value).toBe('FIRST')
    expect(cell.event_id).toBe('evt-first')
  })

  it('idempotent replay: the same event id replayed twice keeps the same chain head', async () => {
    const token = await makeToken()
    const { db, snapshot } = await makeTestDb()

    const create = targetCreate({ id: 'evt-create-001' })
    await handleEventsWriteRequest(await makeRequest([create], token), makeEnv(db))
    await handleEventsWriteRequest(await makeRequest([create], token), makeEnv(db))

    const tables = (await snapshot())
    expect(tables.events).toHaveLength(1)
    expect(tables.cells).toHaveLength(1)
    expect(tables.cells[0].event_id).toBe('evt-create-001')
  })

  for (const sameEvent of [true, false]) {
    it(`overlapping ${sameEvent ? 'retries remain idempotent' : 'different edits retain conflict arbitration'}`, async () => {
      const token = await makeToken()
      const database = await makeTestDb()
      const { db, snapshot } = database
      try {
        await handleEventsWriteRequest(
          await makeRequest([targetCreate()], token), makeEnv(db),
        )
        // Both real requests finish their pre-checks before either writes.
        // PGlite then executes the unchanged production SQL transactions.
        let release!: () => void
        const bothPrepared = new Promise<void>((resolve) => { release = resolve })
        const batch = db.batchPipelined!.bind(db)
        let batches = 0
        vi.spyOn(db, 'batchPipelined').mockImplementation(async (stmts) => {
          if (++batches <= 2) {
            if (batches === 2) release()
            await bothPrepared
          }
          return batch(stmts)
        })
        const first = targetCommit({ id: 'evt-overlap-a' })
        const second = sameEvent ? first : targetCommit({
          id: 'evt-overlap-b', payload: { value: 'competing text' },
        })
        const requests = await Promise.all([
          makeRequest([first], token), makeRequest([second], token),
        ])
        const responses = await Promise.all(requests.map((request) =>
          handleEventsWriteRequest(request, makeEnv(db))))
        const bodies = await Promise.all(responses.map((response) =>
          response!.json() as Promise<{
            accepted: Array<{ id: string }>
            rejected: unknown[]
            stale: Array<{ id: string }>
            applied: Array<{ id: string }>
          }>))
        for (const body of bodies) {
          expect(body.accepted).toHaveLength(1)
          expect(body.rejected).toEqual([])
        }
        const stale = bodies.flatMap((body) => body.stale)
        expect(stale).toHaveLength(sameEvent ? 0 : 1)
        const tables = await snapshot()
        expect(tables.events).toHaveLength(sameEvent ? 2 : 3)
        if (sameEvent) {
          expect(bodies.flatMap((body) => body.applied)).toHaveLength(1)
          expect(tables.cells[0].event_id).toBe(first.id)
        } else {
          expect(tables.cells[0].event_id).not.toBe(stale[0].id)
        }
      } finally {
        await database.close()
      }
    })
  }
})

// ── AQU-538 lane/side-qualified arbitration in the ROUTE pre-check ──────
//
// Regression tests for the PERF-2 batching of the chain-winner pre-check
// (prefetchChainWinners): it originally arbitrated on the UNQUALIFIED
// (cell, parent) slot, so a second lane's first commit — which legitimately
// shares its parent (the source head) with the default lane's first commit —
// was judged a losing sibling and dead-lettered as stale, and the same for a
// source correction arriving after a target commit pinned to the same head.
// The lane invariants were already pinned against isWinningChild
// (target-lang-lanes.test.ts §3), but the route no longer calls it — these
// pin them at the wire, where the "sparkle in a lane says Saved but the cell
// stays empty" bug escaped.

describe('POST /events — lane/side-qualified chain slots (route pre-check)', () => {
  const srcCreate = () =>
    sourceCreate({ id: 'evt-src', payload: { cellId: 'cell-1', value: 'source text' } })

  // These tests are about chain-slot arbitration, not about who may restructure
  // a file — but each seeds a `source.cell.create`, which AQU-1068 gates on the
  // project having opted in. Opt them in so the gate stays out of the way of
  // what they actually assert. The `es` lane has its row, as a registered lane
  // does in production (AQU-1532: a cell write to a lane with no row is a 422).
  // So does the legacy default lane the lane-less commits address: on a project
  // with only tagged lanes a lane-less write is a 422 (AQU-1900), and the
  // PGlite lane-fill trigger that used to mint this row does not run in prod.
  const makeChainDb = () =>
    makeTestDb({
      project_settings: [
        { project_id: 'proj-a', settings: JSON.stringify({ cellEditingFloor: 'project_lead', sourceTextFloor: 'project_lead' }) },
      ],
      lanes: [
        { id: 'deflane01', project_id: 'proj-a', role: 'target', name: null, legacy_tag: '' },
        { id: 'eslane01', project_id: 'proj-a', role: 'target', name: 'Spanish', legacy_tag: 'es' },
      ],
    })

  // snapshot() is the stored column. Writers leave it empty; the lane tag is
  // what these assertions mean by target_lang.
  function cellsByLane(
    tables: Record<string, Array<Record<string, unknown>>>,
  ): Array<Record<string, unknown> & { target_lang: string }> {
    const tag = new Map((tables.lanes ?? []).map((l) => [l.id, (l.legacy_tag as string | null) ?? '']))
    return (tables.cells ?? []).map((c) => ({ ...c, target_lang: tag.get(c.lane_id) ?? '' }))
  }

  it("two lanes' first commits share the source parent and BOTH project (separate requests)", async () => {
    const leadToken = await makeToken({ role: 500 })
    const token = await makeToken()
    const { db, snapshot } = await makeChainDb()

    await handleEventsWriteRequest(await makeRequest([srcCreate()], leadToken), makeEnv(db))

    const defaultLane = targetCommit({
      id: 'evt-default',
      parentId: 'evt-src',
      payload: { value: 'English draft', sourceEventId: 'evt-src' },
    })
    const r1 = await handleEventsWriteRequest(await makeRequest([defaultLane], token), makeEnv(db))
    expect(((await r1!.json()) as any).stale).toHaveLength(0)

    const esLane = targetCommit({
      id: 'evt-es',
      parentId: 'evt-src',
      payload: { value: 'Hola draft', sourceEventId: 'evt-src', targetLang: 'es' },
    })
    const r2 = await handleEventsWriteRequest(await makeRequest([esLane], token), makeEnv(db))
    const body2 = (await r2!.json()) as any
    expect(body2.accepted).toHaveLength(1)
    // THE regression: this was `stale: [evt-es]` and the lane row never landed.
    expect(body2.stale).toHaveLength(0)

    const cells = cellsByLane(await snapshot())
    const targets = cells.filter((c: any) => c.side === 'target')
    expect(targets.map((c: any) => [c.target_lang, c.value]).sort()).toEqual([
      ['', 'English draft'],
      ['es', 'Hola draft'],
    ])
    expect(targets.find((c: any) => c.target_lang === 'es')?.event_id).toBe('evt-es')
  })

  it('a source correction after a target commit on the same parent still projects', async () => {
    // AQU-2647: editing source text defaults to Maintainer.
    const leadToken = await makeToken({ role: 600 })
    const token = await makeToken()
    const { db, snapshot } = await makeChainDb()

    await handleEventsWriteRequest(await makeRequest([srcCreate()], leadToken), makeEnv(db))
    await handleEventsWriteRequest(
      await makeRequest(
        [targetCommit({ id: 'evt-tgt', parentId: 'evt-src', payload: { value: 'draft', sourceEventId: 'evt-src' } })],
        token,
      ),
      makeEnv(db),
    )

    const sourceFix: RawEvent<'source.cell.commit'> = {
      id: 'evt-src-fix',
      schemaVersion: 1,
      kind: 'source.cell.commit',
      projectId: 'proj-a',
      fileId: 'file-x',
      cellId: 'cell-1',
      parentId: 'evt-src',
      author: 'alice',
      payload: { value: 'corrected source' },
      clientTs: 3000,
    }
    const r = await handleEventsWriteRequest(await makeRequest([sourceFix], leadToken), makeEnv(db))
    const body = (await r!.json()) as any
    expect(body.accepted).toHaveLength(1)
    expect(body.stale).toHaveLength(0)

    const cells = (await snapshot()).cells
    const source = cells.find((c: any) => c.side === 'source')
    expect(source?.value).toBe('corrected source')
    expect(source?.event_id).toBe('evt-src-fix')
  })

  it('a broken-period ghost event blocks its slot until a projection rebuild surfaces it and unblocks the chain', async () => {
    // The unqualified-pre-check era (2026-06-10 → fix) dead-lettered lane
    // commits: accepted + logged in `events`, but no projection write and no
    // chain claim. Those ghosts still own their (lane-qualified) slot by the
    // AD-2 first-in-seq rule, so after the fix a NEW commit chaining on the
    // (empty) projection head loses to the ghost every time — the user-facing
    // "draft was outdated ... not saved" loop. The heal is the projection
    // rebuild: replay projects the ghost, the client revalidates to the real
    // lane head, and the next commit chains cleanly.
    const leadToken = await makeToken({ role: 500 })
    const token = await makeToken()
    const { db, snapshot } = await makeChainDb()

    await handleEventsWriteRequest(await makeRequest([srcCreate()], leadToken), makeEnv(db))
    await handleEventsWriteRequest(
      await makeRequest(
        [targetCommit({ id: 'evt-ghost', parentId: 'evt-src', payload: { value: 'ghost draft', targetLang: 'es' } })],
        token,
      ),
      makeEnv(db),
    )
    // Reproduce the broken-period artifact: the event row stays, but its
    // projection row and chain claim never existed.
    await db.prepare(`DELETE FROM cells WHERE lane_id = 'eslane01'`).run()
    await db.prepare(`DELETE FROM chain_claims WHERE parent_key LIKE '%@lane:es'`).run()

    // A fresh commit chains on the projection head (the source event, since
    // the lane looks untranslated) — and loses the slot to the ghost.
    const retry = targetCommit({
      id: 'evt-retry',
      parentId: 'evt-src',
      payload: { value: 'retry draft', targetLang: 'es' },
    })
    const r1 = await handleEventsWriteRequest(await makeRequest([retry], token), makeEnv(db))
    const body1 = (await r1!.json()) as any
    expect(body1.stale.map((s: any) => s.id)).toEqual(['evt-retry'])
    expect(cellsByLane(await snapshot()).find((c) => c.target_lang === 'es')).toBeUndefined()

    // Realistic log noise: an assignment event whose projection is built by
    // handleAssignmentEvent, not buildEventProjectionStmts. The rebuild must
    // SKIP it (regression: it aborted the replay mid-way, stranding the
    // project on a partially rebuilt projection).
    const assignmentEvent = {
      id: 'evt-assign',
      schemaVersion: 1,
      kind: 'assignment.create',
      projectId: 'proj-a',
      fileId: 'file-x',
      cellId: null,
      parentId: null,
      author: 'alice',
      payload: {
        assignmentId: 'as-1',
        scopeKind: 'books',
        scope: [{ fileId: 'file-x' }],
        scopeLabel: 'Sample',
        assigneeUserId: 1,
      },
      clientTs: 4000,
    }
    const rAssign = await handleEventsWriteRequest(
      await makeRequest([assignmentEvent], leadToken),
      makeEnv(db),
    )
    expect(((await rAssign!.json()) as any).accepted).toHaveLength(1)

    // Heal: rebuild replays the log with lane-qualified arbitration and
    // projects the ghost as the lane head.
    const rebuildRes = (await handleRebuildProjectionRequest(
      new Request('https://worker/admin/projects/proj-a/rebuild-projection', {
        method: 'POST',
        headers: { Authorization: `Bearer ${SECRET}` },
      }),
      makeEnv(db) as never,
    ))!
    expect(rebuildRes.status).toBe(200)
    const healed = cellsByLane(await snapshot()).find((c) => c.target_lang === 'es')
    expect(healed?.value).toBe('ghost draft')
    expect(healed?.event_id).toBe('evt-ghost')

    // The chain is unblocked: the client's revalidate now sees evt-ghost as
    // the lane head, and a commit chaining on it applies.
    const next = targetCommit({
      id: 'evt-next',
      parentId: 'evt-ghost',
      payload: { value: 'post-heal draft', targetLang: 'es' },
    })
    const r2 = await handleEventsWriteRequest(await makeRequest([next], token), makeEnv(db))
    expect(((await r2!.json()) as any).stale).toHaveLength(0)
    expect(cellsByLane(await snapshot()).find((c) => c.target_lang === 'es')?.value).toBe('post-heal draft')
  })

  it('a same-lane sibling still loses its slot (AD-2 preserved per lane)', async () => {
    const leadToken = await makeToken({ role: 500 })
    const token = await makeToken()
    const { db, snapshot } = await makeChainDb()

    await handleEventsWriteRequest(await makeRequest([srcCreate()], leadToken), makeEnv(db))
    await handleEventsWriteRequest(
      await makeRequest(
        [targetCommit({ id: 'evt-es-1', parentId: 'evt-src', payload: { value: 'primero', targetLang: 'es' } })],
        token,
      ),
      makeEnv(db),
    )
    const sibling = targetCommit({
      id: 'evt-es-2',
      parentId: 'evt-src',
      payload: { value: 'segundo', targetLang: 'es' },
    })
    const r = await handleEventsWriteRequest(await makeRequest([sibling], token), makeEnv(db))
    const body = (await r!.json()) as any
    expect(body.accepted).toHaveLength(1)
    expect(body.stale).toHaveLength(1)
    expect(body.stale[0].id).toBe('evt-es-2')

    const es = cellsByLane(await snapshot()).find((c) => c.side === 'target' && c.target_lang === 'es')
    expect(es?.value).toBe('primero')
    expect(es?.event_id).toBe('evt-es-1')
  })
})

// ── AD-9 source pin ────────────────────────────────────────────────────

describe('POST /events — AD-9 source_event_id pin', () => {
  it('target.cell.commit writes payload.sourceEventId into cells.source_event_id', async () => {
    const token = await makeToken()
    // The source row the pin names has to be there: a pinned commit whose
    // source row is ABSENT is now refused outright (AQU-1068, below), so a
    // free-floating pin no longer reaches the projection at all.
    const { db, snapshot } = await makeTestDb({
      cells: [
        {
          project_id: 'proj-a',
          file_id: 'file-x',
          cell_id: 'cell-1',
          side: 'source',
          target_lang: '',
          value: 'source text',
          event_id: 'src-pin-99',
        },
      ],
    })

    await handleEventsWriteRequest(
      await makeRequest([targetCreate({ id: 'evt-create-001' })], token),
      makeEnv(db),
    )
    const commit = targetCommit({
      id: 'evt-commit-001',
      parentId: 'evt-create-001',
      payload: {
        value: 'translated',
        valueHtml: '<p>translated</p>',
        sourceEventId: 'src-pin-99',
      },
    })
    await handleEventsWriteRequest(await makeRequest([commit], token), makeEnv(db))

    const cell = (await snapshot()).cells.find((c) => c.side === 'target')!
    expect(cell.source_event_id).toBe('src-pin-99')
  })

  it('target.cell.commit without sourceEventId leaves source_event_id NULL', async () => {
    const token = await makeToken()
    const { db, snapshot } = await makeTestDb()
    await handleEventsWriteRequest(
      await makeRequest([targetCreate({ id: 'evt-create-001' })], token),
      makeEnv(db),
    )
    await handleEventsWriteRequest(
      await makeRequest([targetCommit({ id: 'evt-commit-001' })], token),
      makeEnv(db),
    )
    const cell = (await snapshot()).cells[0]
    expect(cell.source_event_id).toBeNull()
  })
})

// ── AQU-1068: a pinned draft that lands after its cell is gone ─────────

describe('POST /events — target.cell.commit whose source cell was removed', () => {
  // Matthew, on 3G: he asked the AI to draft a cell, deleted a cell while that
  // draft was still generating, and the draft POSTed after the delete landed.
  // The projection's target commit upserts without checking for a source row,
  // so the late draft re-created the cell as a target-only row — which the
  // client appends to the END of the file (joinSourceAndTarget). His
  // translation "jumped to the second last cell", unrecoverably.
  //
  // The cell is IMPORTED — seeded straight into `cells` the way the import
  // route lands one, with no `source.cell.create` in the log. That is the cell
  // AQU-1068 newly lets somebody remove, and the one a translator is drafting
  // against. Removing it needs MAINTAINER rank — the one cell-structure rule
  // authorize.ts still enforces — so the token below carries it. The tier in
  // the seed is inert since 2026-09-09 and kept only to prove it changes
  // nothing.
  const SOURCE_HEAD = 'evt-src-imported'
  const importedCell = () =>
    makeTestDb({
      project_settings: [
        { project_id: 'proj-a', settings: JSON.stringify({ cellEditingFloor: 'maintainer' }) },
      ],
      cells: [
        {
          project_id: 'proj-a',
          file_id: 'file-x',
          cell_id: 'cell-1',
          side: 'source',
          target_lang: '',
          value: 'source text',
          event_id: SOURCE_HEAD,
        },
      ],
    })

  // The PARENTED shape, which is what the in-app remove actually sends
  // (`handleRemoveLine` passes `parentId: plan.eventId`). A parent is what puts
  // a chain gate on the projection, so this is the only shape that exercises
  // the gated cascade — and until the review round that cascade was broken
  // (its gate named a `cells` column inside DELETEs against other tables, which
  // Postgres refuses outright), so a removal 500'd and every test here had to
  // use the parent-less tombstone instead. Keep it parented: a refusal that is
  // only ever proven against a shape no user can produce proves nothing.
  const sourceDelete = (
    overrides: Partial<RawEvent<'source.cell.delete'>> = {},
  ): RawEvent<'source.cell.delete'> => ({
    id: 'evt-src-delete',
    schemaVersion: 1,
    kind: 'source.cell.delete',
    projectId: 'proj-a',
    fileId: 'file-x',
    cellId: 'cell-1',
    parentId: SOURCE_HEAD,
    author: 'alice',
    payload: {},
    clientTs: 4000,
    ...overrides,
  })

  /** The draft that arrives too late. The pin is the source head the client
   *  read off the row when it asked for the translation. */
  const lateDraft = (overrides: Partial<RawEvent<'target.cell.commit'>> = {}) =>
    targetCommit({
      id: 'evt-late-draft',
      parentId: SOURCE_HEAD,
      payload: { value: 'AI translation', sourceEventId: SOURCE_HEAD },
      ...overrides,
    })

  it('refuses the pinned draft with 409 when the delete landed in an EARLIER request', async () => {
    const maintainer = await makeToken({ role: 600 })
    const translator = await makeToken()
    const { db, snapshot } = await importedCell()

    await handleEventsWriteRequest(await makeRequest([sourceDelete()], maintainer), makeEnv(db))
    expect((await snapshot()).cells).toHaveLength(0)

    const res = (await handleEventsWriteRequest(
      await makeRequest([lateDraft()], translator),
      makeEnv(db),
    ))!
    const body = (await res.json()) as any
    expect(body.accepted).toHaveLength(0)
    expect(body.rejected).toHaveLength(1)
    expect(body.rejected[0].id).toBe('evt-late-draft')
    expect(body.rejected[0].status).toBe(409)
    expect(body.rejected[0].reason).toMatch(/no source cell/)
    // THE BUG: this used to be one orphaned target row, rendered at the tail
    // of the file with nothing to undo it.
    expect((await snapshot()).cells).toHaveLength(0)
  })

  it('refuses it too when the delete is EARLIER IN THE SAME BATCH', async () => {
    // One flush can carry both: the head-tracking pass drops the source key
    // from the request's prefetched heads as it walks the delete, so the
    // commit behind it sees the same absence a separate request would.
    const maintainer = await makeToken({ role: 600 })
    const { db, snapshot } = await importedCell()

    const res = (await handleEventsWriteRequest(
      await makeRequest([sourceDelete(), lateDraft()], maintainer),
      makeEnv(db),
    ))!
    const body = (await res.json()) as any
    expect(body.accepted.map((a: any) => a.id)).toEqual(['evt-src-delete'])
    expect(body.rejected).toHaveLength(1)
    expect(body.rejected[0].id).toBe('evt-late-draft')
    expect(body.rejected[0].status).toBe(409)
    expect(body.rejected[0].reason).toMatch(/no source cell/)
    expect((await snapshot()).cells).toHaveLength(0)
  })

  it('still accepts a commit with NO pin and no source row — target-only is a supported shape', async () => {
    // The guard against widening the refusal. Same world as the test above —
    // the source row is gone — and the ONLY difference is the missing
    // `sourceEventId`. Target rows with no source beside them are a shape this
    // codebase counts (progress-projection.ts) and serves (cells-read-route.ts),
    // and a legitimate one carries no pin, so "no source row" alone must never
    // be the predicate.
    const maintainer = await makeToken({ role: 600 })
    const translator = await makeToken()
    const { db, snapshot } = await importedCell()

    await handleEventsWriteRequest(await makeRequest([sourceDelete()], maintainer), makeEnv(db))

    const res = (await handleEventsWriteRequest(
      await makeRequest([lateDraft({ payload: { value: 'target-only draft' } })], translator),
      makeEnv(db),
    ))!
    const body = (await res.json()) as any
    expect(body.rejected).toHaveLength(0)
    expect(body.accepted.map((a: any) => a.id)).toEqual(['evt-late-draft'])

    const cells = (await snapshot()).cells
    expect(cells).toHaveLength(1)
    expect(cells[0].side).toBe('target')
    expect(cells[0].value).toBe('target-only draft')
  })

  it('leaves an ordinary pinned commit on a live cell alone', async () => {
    const translator = await makeToken()
    const { db, snapshot } = await importedCell()

    const res = (await handleEventsWriteRequest(
      await makeRequest([lateDraft()], translator),
      makeEnv(db),
    ))!
    const body = (await res.json()) as any
    expect(body.rejected).toHaveLength(0)
    expect(body.accepted.map((a: any) => a.id)).toEqual(['evt-late-draft'])
    // The pin still matches the source head, so it is not stale either.
    expect(body.staleSource).toHaveLength(0)

    const cells = (await snapshot()).cells
    expect(cells.map((c: any) => c.side).sort()).toEqual(['source', 'target'])
    const target = cells.find((c: any) => c.side === 'target')!
    expect(target.value).toBe('AI translation')
    expect(target.source_event_id).toBe(SOURCE_HEAD)
  })

  // THE BOUNDARY THE REFUSAL SITS ON, and the one nothing pinned.
  //
  // The 409 above and this advisory flag read the SAME `cellHeads` entry, one
  // line apart: absent means the source row is GONE (refuse), different means
  // it has merely MOVED ON (accept, and flag so the client can offer
  // "source changed — please re-confirm"). Nothing in the suite asserted the
  // second half, so folding the two conditions together — an easy edit to
  // make, since they now share a lookup — would have turned every advisory
  // hint into a hard refusal with the whole suite still green. The client
  // treats 409 as permanent and DROPS the event, so that mistake would delete
  // the work of any translator who commits against a source line somebody
  // edited a moment earlier.
  it('a pin that is merely STALE is accepted and flagged, never refused', async () => {
    const translator = await makeToken()
    const { db, snapshot } = await importedCell()

    // The source row advanced after the translator read it.
    await db
      .prepare("UPDATE cells SET event_id = 'evt-src-edited' WHERE side = 'source'")
      .bind()
      .run()

    const res = (await handleEventsWriteRequest(
      await makeRequest([lateDraft()], translator),
      makeEnv(db),
    ))!
    const body = (await res.json()) as any
    expect(body.rejected).toHaveLength(0)
    expect(body.accepted.map((a: any) => a.id)).toEqual(['evt-late-draft'])
    expect(body.staleSource).toEqual([
      { id: 'evt-late-draft', currentSourceEventId: 'evt-src-edited' },
    ])

    // Accepted AND projected — the translator's work is not lost.
    const target = (await snapshot()).cells.find((c: any) => c.side === 'target')!
    expect(target.value).toBe('AI translation')
  })
})

// ── Validation ─────────────────────────────────────────────────────────

describe('POST /events — cell.validate', () => {
  it('marks the cell validated when the validator targets the current chain head', async () => {
    const token = await makeToken({ role: 400 })
    const reviewerToken = await makeToken({ role: 300, username: 'reviewer-bob' })
    const { db, snapshot } = await makeTestDb()
    await handleEventsWriteRequest(
      await makeRequest([targetCreate({ id: 'evt-create-001' })], token),
      makeEnv(db),
    )
    await handleEventsWriteRequest(
      await makeRequest([validate({ payload: { editEventId: 'evt-create-001' } })], reviewerToken),
      makeEnv(db),
    )
    const cell = (await snapshot()).cells[0]
    expect(cell.validated).toBe(1)
  })

  it('validation for a prior edit does NOT mark the cell validated after a new commit', async () => {
    const token = await makeToken({ role: 400 })
    const reviewerToken = await makeToken({ role: 300, username: 'reviewer-bob' })
    const { db, snapshot } = await makeTestDb()

    await handleEventsWriteRequest(
      await makeRequest([targetCreate({ id: 'evt-create-001' })], token),
      makeEnv(db),
    )
    // Validate the create event.
    await handleEventsWriteRequest(
      await makeRequest([validate({ payload: { editEventId: 'evt-create-001' } })], reviewerToken),
      makeEnv(db),
    )
    expect((await snapshot()).cells[0].validated).toBe(1)

    // A new commit advances the chain head — validated should flip to 0.
    await handleEventsWriteRequest(
      await makeRequest([targetCommit({ id: 'evt-commit-new', parentId: 'evt-create-001' })], token),
      makeEnv(db),
    )
    expect((await snapshot()).cells[0].validated).toBe(0)
  })
})

// ── PERF-2: request-scoped query batching ──────────────────────────────

/**
 * Wrap an AquillaDb so every statement EXECUTION outside `batch()` is
 * counted (one execution ≈ one Hyperdrive round-trip in prod). Statements
 * passed to `batch()` are unwrapped back to the shim's own objects because
 * PostgresDb.batch reaches into their internals (`_on`).
 */
function makeCountingDb(db: AquillaDb): { db: AquillaDb; counts: { statements: number; batches: number } } {
  const counts = { statements: 0, batches: 0 }
  const originals = new WeakMap<AquillaStatement, AquillaStatement>()
  const wrapStmt = (stmt: AquillaStatement): AquillaStatement => {
    const wrapped: AquillaStatement = {
      bind: (...args: unknown[]) => wrapStmt(stmt.bind(...args)),
      all: <T,>() => { counts.statements++; return stmt.all<T>() },
      run: <T,>() => { counts.statements++; return stmt.run<T>() },
      first: <T,>(colName?: string) => { counts.statements++; return stmt.first<T>(colName) },
      raw: <T,>() => { counts.statements++; return stmt.raw<T>() },
    }
    originals.set(wrapped, stmt)
    return wrapped
  }
  const counting: AquillaDb = {
    prepare: (query) => wrapStmt(db.prepare(query)),
    batch: <T,>(stmts: AquillaStatement[]) => {
      counts.batches++
      return db.batch<T>(stmts.map((s) => originals.get(s) ?? s))
    },
    exec: (query) => db.exec(query),
    close: () => db.close(),
  }
  return { db: counting, counts }
}

describe('POST /events — PERF-2 batched pre-checks', () => {
  // One request of 3n events exercising every formerly-per-event pre-check:
  // n creates + n pinned commits (idempotency + AD-2 chain pre-check +
  // F5 source-pin) and n validates (project_settings).
  function makeBatch(n: number): RawEvent[] {
    const events: RawEvent[] = []
    for (let i = 0; i < n; i++) {
      const cell = `cell-${i}`
      events.push(
        targetCreate({
          id: `evt-create-${i}`,
          cellId: cell,
          payload: { cellId: cell, value: `v${i}` },
        }),
        targetCommit({
          id: `evt-commit-${i}`,
          cellId: cell,
          parentId: `evt-create-${i}`,
          payload: { value: `w${i}`, valueHtml: `<p>w${i}</p>`, sourceEventId: `pin-${i}` },
        }),
        validate({
          id: `evt-validate-${i}`,
          cellId: cell,
          parentId: `evt-create-${i}`,
          payload: { editEventId: `evt-commit-${i}` },
        }),
      )
    }
    return events
  }

  /** One source row per cell in the batch, whose `event_id` IS the pin the
   *  commit carries. Without them every pinned commit is refused as a draft
   *  for a removed cell (AQU-1068), and with a mismatched id every one comes
   *  back flagged stale — neither of which is what this test is measuring. */
  const sourceRowsFor = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      project_id: 'proj-a',
      file_id: 'file-x',
      cell_id: `cell-${i}`,
      side: 'source',
      target_lang: '',
      value: `s${i}`,
      event_id: `pin-${i}`,
    }))

  async function statementsFor(n: number): Promise<number> {
    const token = await makeToken()
    const { db } = await makeTestDb({ cells: sourceRowsFor(n) })
    // Settings row present so the validate path actually reads settings.
    await db
      .prepare(
        `INSERT INTO project_settings (project_id, settings, version, updated_at)
         VALUES (?, ?, 1, CURRENT_TIMESTAMP)`,
      )
      .bind('proj-a', '{}')
      .run()
    const { db: counting, counts } = makeCountingDb(db)
    const res = await handleEventsWriteRequest(
      await makeRequest(makeBatch(n), token),
      makeEnv(counting),
    )
    const body = (await res!.json()) as any
    expect(body.accepted).toHaveLength(3 * n)
    expect(body.rejected).toHaveLength(0)
    expect(body.stale).toHaveLength(0)
    expect(body.staleSource).toHaveLength(0)
    return counts.statements
  }

  it('pre-check queries do not scale with batch size (one batched read per concern, not per event)', async () => {
    // The WHY: a 100-event outbox flush used to cost ~2N+ serial Hyperdrive
    // round-trips in pre-checks alone (idempotency, isWinningChild, source
    // pin, settings — audit PERF-2). Each concern must now be ONE batched
    // read per request, so the count is identical for 2 and 8 events of the
    // same kind mix. Any reintroduced per-event query fails this.
    const [small, large] = [await statementsFor(2), await statementsFor(8)]
    expect(large).toBe(small)
  }, 120_000)
})

// ── ProjectSync fan-out ────────────────────────────────────────────────

describe('POST /events — ProjectSync event.applied fan-out', () => {
  function makeProjectSyncEnv(db: AquillaDb) {
    const bodies: Array<Record<string, unknown>> = []
    const stubFetch = vi.fn().mockImplementation(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
    const env = {
      ...makeEnv(db),
      ProjectSync: {
        idFromName: vi.fn().mockReturnValue({ id: 'do-id' }),
        get: vi.fn().mockReturnValue({ fetch: stubFetch }),
      } as unknown as DurableObjectNamespace,
    }
    return { env, bodies }
  }

  it('stamps the authenticated username into event.applied as `by` (not the client-supplied author)', async () => {
    // The client suppresses the "changed elsewhere" banner when
    // `by === currentUsername`. `by` must come from the verified JWT claims —
    // trusting the raw event's author field would let a buggy/malicious
    // client spoof someone else's identity to suppress (or trigger) banners.
    const token = await makeToken({ username: 'alice' })
    const { db } = await makeTestDb()
    const { env, bodies } = makeProjectSyncEnv(db)

    const res = await handleEventsWriteRequest(
      await makeRequest([targetCreate({ author: 'mallory' })], token),
      env,
    )
    expect(res?.status).toBe(200)

    const applied = bodies.filter((b) => b.t === 'event.applied')
    expect(applied.length).toBe(1)
    expect(applied[0].cell).toBe('cell-1')
    expect(applied[0].by).toBe('alice')
  })

  it('batches all of a project\'s frames into ONE __broadcast subrequest (PERF-8)', async () => {
    // The WHY: per-event fan-out burned ~1 subrequest per committed event
    // against Cloudflare's 1000-subrequest cap, so a large flush could
    // starve the request of subrequest budget. Multi-event requests must
    // send a single broadcast.batch envelope per project; the DO unpacks it
    // into the same per-event WS frames (see unpackBroadcastBody tests).
    const token = await makeToken({ username: 'alice' })
    const { db } = await makeTestDb()
    const { env, bodies } = makeProjectSyncEnv(db)

    const events = [
      targetCreate({ id: 'e1', cellId: 'c1', payload: { cellId: 'c1', value: '1' } }),
      targetCreate({ id: 'e2', cellId: 'c2', payload: { cellId: 'c2', value: '2' } }),
      targetCreate({ id: 'e3', cellId: 'c3', payload: { cellId: 'c3', value: '3' } }),
    ]
    const res = await handleEventsWriteRequest(await makeRequest(events, token), env)
    expect(res?.status).toBe(200)

    expect(bodies).toHaveLength(1)
    expect(bodies[0].t).toBe('broadcast.batch')
    const messages = bodies[0].messages as Array<Record<string, unknown>>
    expect(messages.map((m) => m.id)).toEqual(['e1', 'e2', 'e3'])
    for (const m of messages) {
      expect(m.t).toBe('event.applied')
      expect(m.by).toBe('alice')
      expect(m.project).toBe('proj-a')
    }
  })

  it("marks Agent API writes with `via: 'external'` so the owner's own client refetches", async () => {
    // The token bridge (external/token-bridge.ts) mints internal sync tokens
    // with src: 'external' for Agent API commits, and `by` is the credential
    // OWNER's username. If that owner has the project open, no outbox write
    // happened in their browser — without this marker, isOwnWriteEcho would
    // swallow the frame and the editor would never show the agent's committed
    // translation until a manual reload.
    const token = await makeToken({ username: 'alice', src: 'external' })
    const { db } = await makeTestDb()
    const { env, bodies } = makeProjectSyncEnv(db)

    const res = await handleEventsWriteRequest(await makeRequest([targetCreate()], token), env)
    expect(res?.status).toBe(200)

    const applied = bodies.filter((b) => b.t === 'event.applied')
    expect(applied.length).toBe(1)
    expect(applied[0].by).toBe('alice')
    expect(applied[0].via).toBe('external')
  })

  it('browser-token role-resolution `src` values do NOT leak a `via` marker', async () => {
    // Regular sync tokens reuse `src` for the role-resolution path (AQU-346:
    // 'override' | 'group' | 'org' | 'creator' | 'platform'). None of those
    // may set `via`, or the own-write echo suppression (and its double-fetch
    // savings) silently regresses for every browser write.
    const token = await makeToken({ username: 'alice', src: 'org' })
    const { db } = await makeTestDb()
    const { env, bodies } = makeProjectSyncEnv(db)

    const res = await handleEventsWriteRequest(await makeRequest([targetCreate()], token), env)
    expect(res?.status).toBe(200)

    const applied = bodies.filter((b) => b.t === 'event.applied')
    expect(applied.length).toBe(1)
    expect('via' in applied[0]).toBe(false)
  })

  // AQU-1837 regression guard. The route used to `await Promise.all(doFanOut)`,
  // so a project DO queueing the __broadcast behind its own work (big presence
  // room, link-sync fold) added that wait to EVERY save in the project — up to
  // the client's 15 s abort. The fan-out is best-effort, and the author's own
  // result already rides `applied[]` in the HTTP response, so it must settle
  // after the response, never in front of it.
  it('responds without waiting for the ProjectSync fan-out, and still delivers it afterwards', async () => {
    const token = await makeToken({ username: 'alice' })
    const { db } = await makeTestDb()

    // A DO whose __broadcast never answers until the test releases it.
    const bodies: Array<Record<string, unknown>> = []
    let releaseBroadcast!: () => void
    const broadcastDelivered = new Promise<void>((resolve) => {
      releaseBroadcast = resolve
    })
    const stubFetch = vi.fn().mockImplementation(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      await broadcastDelivered
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
    const env = {
      ...makeEnv(db),
      ProjectSync: {
        idFromName: vi.fn().mockReturnValue({ id: 'do-id' }),
        get: vi.fn().mockReturnValue({ fetch: stubFetch }),
      } as unknown as DurableObjectNamespace,
    }
    const deferred: Promise<unknown>[] = []
    const ctx = { waitUntil: (p: Promise<unknown>) => void deferred.push(p) }

    // Stall watchdog, not a latency budget: a correct route resolves here in
    // microseconds, and the old awaiting route would never resolve at all.
    let watchdog: ReturnType<typeof setTimeout> | undefined
    const outcome = await Promise.race([
      handleEventsWriteRequest(await makeRequest([targetCreate()], token), env, ctx),
      new Promise<'stalled'>((resolve) => {
        watchdog = setTimeout(() => resolve('stalled'), 10_000)
      }),
    ])
    if (watchdog !== undefined) clearTimeout(watchdog)
    expect(outcome, 'POST /events did not respond while the project DO was busy').not.toBe('stalled')

    const res = outcome as Response
    expect(res.status).toBe(200)

    // The author's own ack is complete without the broadcast (AC 3).
    const body = (await res.json()) as { applied: Array<Record<string, unknown>> }
    expect(body.applied).toHaveLength(1)
    expect(body.applied[0].cell).toBe('cell-1')

    // The fan-out was handed to waitUntil, not dropped (AC 1): the request
    // had already been sent, and it completes once the DO answers.
    expect(bodies).toHaveLength(1)
    expect(deferred).toHaveLength(1)
    releaseBroadcast()
    await Promise.all(deferred)
    expect(stubFetch).toHaveBeenCalledTimes(1)
    expect((await stubFetch.mock.results[0].value).ok).toBe(true)
  })
})

// ── event.applied carries serverSeq + projected rows ───────────────────

describe('POST /events — event.applied carries serverSeq + the cell\'s projected rows', () => {
  // The WHY: every event.applied used to cost the receiving client a
  // GET …/cells?cellIds= round-trip before it could render the change. The
  // server already knows the cell's post-commit projection, so it inlines the
  // rows (byte-identical to the by-ids read — the client stores whichever it
  // received without telling them apart) plus the event's server_seq.
  function makeProjectSyncEnv(db: AquillaDb) {
    const bodies: Array<Record<string, unknown>> = []
    const stubFetch = vi.fn().mockImplementation(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
    const env = {
      ...makeEnv(db),
      ProjectSync: {
        idFromName: vi.fn().mockReturnValue({ id: 'do-id' }),
        get: vi.fn().mockReturnValue({ fetch: stubFetch }),
      } as unknown as DurableObjectNamespace,
    }
    const applied = () =>
      bodies.flatMap((b) =>
        b.t === 'broadcast.batch' ? (b.messages as Array<Record<string, unknown>>) : [b],
      ).filter((m) => m.t === 'event.applied')
    return { env, bodies, applied }
  }

  async function readCellByIds(db: AquillaDb, cellId: string): Promise<unknown[]> {
    const token = await makeTestToken(SECRET, { projectId: 'proj-a', fileId: 'file-x' })
    const res = (await handleCellsReadRequest(
      new Request(`https://w/api/v1/projects/proj-a/files/file-x/cells?cellIds=${cellId}`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      makeEnv(db) as { AQUILLA_PG: AquillaDb; SYNC_SECRET_KEY: string },
    ))!
    expect(res.status).toBe(200)
    return ((await res.json()) as { cells: unknown[] }).cells
  }

  const bySideLane = (rows: unknown[]) =>
    [...(rows as Array<{ side: string; targetLang: string }>)].sort((a, b) =>
      `${a.side}|${a.targetLang}`.localeCompare(`${b.side}|${b.targetLang}`),
    )

  it('a committed target.cell.commit frame carries serverSeq and rows whose target row is the new head', async () => {
    const token = await makeToken({ role: 500, username: 'alice' })
    // AQU-1068: the seed's `source.cell.create` needs the project's opt-in —
    // `cellEditingFloor` defaults to "none", which refuses a lead too.
    const { db, snapshot } = await makeTestDb({
      project_settings: [
        { project_id: 'proj-a', settings: JSON.stringify({ cellEditingFloor: 'project_lead', sourceTextFloor: 'project_lead' }) },
      ],
    })
    // Seed both sides so `rows` has to carry the source row too.
    await handleEventsWriteRequest(
      await makeRequest([sourceCreate(), targetCreate()], token),
      makeEnv(db),
    )
    const { env, applied } = makeProjectSyncEnv(db)

    const res = await handleEventsWriteRequest(await makeRequest([targetCommit()], token), env)
    expect(res?.status).toBe(200)

    const frames = applied()
    expect(frames).toHaveLength(1)
    const frame = frames[0]
    expect(frame.id).toBe('evt-commit-001')

    const stored = (await snapshot()).events.find((e) => e.id === 'evt-commit-001')!
    expect(frame.serverSeq).toBe(Number(stored.server_seq))

    const rows = frame.rows as Array<{ side: string; eventId: string; value: string }>
    expect(rows.map((r) => r.side).sort()).toEqual(['source', 'target'])
    const target = rows.find((r) => r.side === 'target')!
    expect(target.eventId).toBe('evt-commit-001')
    expect(target.value).toBe('updated')

    // Byte-identical to what GET …/cells?cellIds=cell-1 returns for the same cell.
    const viaRead = await readCellByIds(db, 'cell-1')
    expect(JSON.stringify(bySideLane(rows))).toBe(JSON.stringify(bySideLane(viaRead)))
  })

  it('AQU-1780: frame rows leave out idmlMigration.diagnostics, byte-identical to the by-ids read', async () => {
    const token = await makeToken({ role: 500, username: 'alice' })
    const { db } = await makeTestDb({
      project_settings: [
        { project_id: 'proj-a', settings: JSON.stringify({ cellEditingFloor: 'project_lead', sourceTextFloor: 'project_lead' }) },
      ],
    })
    const kept = {
      legacyCodex: { idmlStructure: { storyId: 'u1' } },
      idmlMigration: { version: 2, readiness: 'unsupported-legacy-html' },
    }
    const diagnostics = [{ code: 'UNSUPPORTED_CONSTRUCT', message: 'Paragraph contains only protected IDML tokens' }]
    await handleEventsWriteRequest(
      await makeRequest([
        sourceCreate({
          payload: {
            cellId: 'cell-1',
            value: 'source text',
            metadata: { ...kept, idmlMigration: { ...kept.idmlMigration, diagnostics } },
          },
        }),
        targetCreate(),
      ], token),
      makeEnv(db),
    )
    const { env, applied } = makeProjectSyncEnv(db)

    const res = await handleEventsWriteRequest(await makeRequest([targetCommit()], token), env)
    expect(res?.status).toBe(200)

    const rows = applied()[0].rows as Array<{ side: string; metadata: unknown }>
    expect(rows.find((r) => r.side === 'source')!.metadata).toEqual(kept)
    const viaRead = await readCellByIds(db, 'cell-1')
    expect(JSON.stringify(bySideLane(rows))).toBe(JSON.stringify(bySideLane(viaRead)))
  })

  it('the POST response `applied[]` carries the same frame (serverSeq + rows) as the DO broadcast', async () => {
    // The WHY: the author's own client used to follow its outbox flush with a
    // GET …/cells?cellIds= + GET /cells/audit-stats to confirm the head. The
    // response already knows the projection, so one POST is the whole cost.
    const token = await makeToken({ role: 500, username: 'alice' })
    const { db } = await makeTestDb()
    await handleEventsWriteRequest(
      await makeRequest([sourceCreate(), targetCreate()], token),
      makeEnv(db),
    )
    const { env, applied } = makeProjectSyncEnv(db)

    const res = await handleEventsWriteRequest(await makeRequest([targetCommit()], token), env)
    expect(res?.status).toBe(200)
    const body = (await res!.json()) as { accepted: Array<{ id: string }>; applied: Array<Record<string, unknown>> }
    expect(body.accepted).toEqual([{ id: 'evt-commit-001' }])
    expect(body.applied).toHaveLength(1)
    // Byte-identical to what peers receive over the WS.
    expect(JSON.stringify(body.applied[0])).toBe(JSON.stringify(applied()[0]))
    expect(body.applied[0].t).toBe('event.applied')
    expect(body.applied[0].by).toBe('alice')
    expect(typeof body.applied[0].serverSeq).toBe('number')
    const target = (body.applied[0].rows as Array<{ side: string; eventId: string }>).find((r) => r.side === 'target')!
    expect(target.eventId).toBe('evt-commit-001')
  })

  it('a lane-walled author gets `applied[]` without rows, while the DO still gets the full frame', async () => {
    // AQU-730: `rows` is the cell's text in every lane. The DO drops it per
    // walled socket (stripAppliedRows); the author's HTTP copy drops it here,
    // and the client refetches by ids through the cells route.
    const setup = await makeToken({ role: 600, username: 'alice' })
    const { db } = await makeTestDb()
    await handleEventsWriteRequest(await makeRequest([sourceCreate(), targetCreate()], setup), makeEnv(db))
    const lane = await db
      .prepare("SELECT lane_id FROM cells WHERE project_id = 'proj-a' AND side = 'target' LIMIT 1")
      .first<{ lane_id: string }>()
    const token = await makeToken({
      role: 500,
      username: 'alice',
      laneGrants: [{ lane: lane!.lane_id, level: 500 }],
    })
    const { env, applied } = makeProjectSyncEnv(db)

    const res = await handleEventsWriteRequest(
      await makeRequest([targetCommit()], token),
      { ...env, LANE_READ_WALL: '1' },
    )
    const body = (await res!.json()) as { accepted: Array<{ id: string }>; applied: Array<Record<string, unknown>> }
    expect(body.accepted).toEqual([{ id: 'evt-commit-001' }])
    expect(body.applied).toHaveLength(1)
    expect('rows' in body.applied[0]).toBe(false)
    expect(typeof body.applied[0].serverSeq).toBe('number')
    expect(Array.isArray(applied()[0].rows)).toBe(true)
  })

  it('`applied[]` is returned even when no ProjectSync DO is bound (HTTP-only deployments)', async () => {
    const token = await makeToken({ role: 500, username: 'alice' })
    const { db } = await makeTestDb()
    await handleEventsWriteRequest(await makeRequest([sourceCreate(), targetCreate()], token), makeEnv(db))
    const res = await handleEventsWriteRequest(await makeRequest([targetCommit()], token), makeEnv(db))
    const body = (await res!.json()) as { applied: Array<{ id: string; rows?: unknown[] }> }
    expect(body.applied.map((f) => f.id)).toEqual(['evt-commit-001'])
    expect(Array.isArray(body.applied[0].rows)).toBe(true)
  })

  it('a cell.validate frame carries rows reflecting the flipped validated flag', async () => {
    const token = await makeToken({ role: 400 })
    const reviewerToken = await makeToken({ role: 300, username: 'reviewer-bob' })
    const { db } = await makeTestDb()
    await handleEventsWriteRequest(await makeRequest([targetCreate()], token), makeEnv(db))
    const { env, applied } = makeProjectSyncEnv(db)

    await handleEventsWriteRequest(
      await makeRequest([validate({ payload: { editEventId: 'evt-create-001' } })], reviewerToken),
      env,
    )

    const frames = applied()
    expect(frames).toHaveLength(1)
    expect(typeof frames[0].serverSeq).toBe('number')
    const rows = frames[0].rows as Array<{ side: string; validated: boolean; eventId: string }>
    expect(rows).toHaveLength(1)
    expect(rows[0].validated).toBe(true)
    // Validation does not advance the chain head.
    expect(rows[0].eventId).toBe('evt-create-001')
  })

  it('a chain-slot loser still receives the cell\'s CURRENT rows (the winner\'s head)', async () => {
    // Rows describe the projection, not the losing event — the client must
    // converge on the head, and refetching would have returned the same.
    const token = await makeToken({ role: 400 })
    const { db } = await makeTestDb()
    await handleEventsWriteRequest(await makeRequest([targetCreate()], token), makeEnv(db))
    const { env, applied } = makeProjectSyncEnv(db)

    await handleEventsWriteRequest(
      await makeRequest(
        [
          targetCommit({ id: 'evt-winner', payload: { value: 'first' } }),
          targetCommit({ id: 'evt-loser', payload: { value: 'second' } }),
        ],
        token,
      ),
      env,
    )

    const frames = applied()
    expect(frames.map((f) => f.id)).toEqual(['evt-winner', 'evt-loser'])
    const loserRows = frames[1].rows as Array<{ eventId: string; value: string }>
    expect(loserRows).toHaveLength(1)
    // route.ts docs: `*.cell.commit` projects last-write-wins.
    const viaRead = (await readCellByIds(db, 'cell-1')) as Array<{ eventId: string; value: string }>
    expect(loserRows[0].eventId).toBe(viaRead[0].eventId)
    expect(loserRows[0].value).toBe(viaRead[0].value)
  })

  it('non-cell events keep the legacy frame shape and trigger no cells SELECT', async () => {
    const token = await makeToken({ role: 600 })
    const { db } = await makeTestDb()
    const { env, applied } = makeProjectSyncEnv(db)
    const prepareSpy = vi.spyOn(db, 'prepare')

    const fileCreate = {
      id: 'evt-file-001',
      schemaVersion: 1,
      kind: 'file.create',
      projectId: 'proj-a',
      fileId: 'file-x',
      cellId: null,
      parentId: null,
      author: 'alice',
      payload: { name: 'Genesis', fileType: 'codex' },
      clientTs: 1000,
    }
    const res = await handleEventsWriteRequest(await makeRequest([fileCreate], token), env)
    expect(res?.status).toBe(200)

    const frames = applied()
    expect(frames).toHaveLength(1)
    expect('serverSeq' in frames[0]).toBe(false)
    expect('rows' in frames[0]).toBe(false)
    const rowsSelects = prepareSpy.mock.calls.filter(([sql]) =>
      // Match ONLY the event.applied rows SELECT. Other batched pre-checks
      // (prefetchCellHeads, AQU-1154) also read cells by the same tuple-IN
      // shape; the trailing `, project_id, file_id` column pair is unique to
      // the rows read.
      String(sql).includes(', project_id, file_id FROM cells WHERE (project_id, file_id, cell_id) IN'),
    )
    expect(rowsSelects).toHaveLength(0)
  })

  it('fetches every touched cell\'s rows with ONE query per request', async () => {
    const token = await makeToken({ role: 400 })
    const { db } = await makeTestDb()
    const { env, applied } = makeProjectSyncEnv(db)
    const prepareSpy = vi.spyOn(db, 'prepare')

    const events = ['c1', 'c2', 'c3'].map((c) =>
      targetCreate({ id: `evt-${c}`, cellId: c, payload: { cellId: c, value: `v-${c}` } }),
    )
    await handleEventsWriteRequest(await makeRequest(events, token), env)

    const rowsSelects = prepareSpy.mock.calls.filter(([sql]) =>
      // Match ONLY the event.applied rows SELECT. Other batched pre-checks
      // (prefetchCellHeads, AQU-1154) also read cells by the same tuple-IN
      // shape; the trailing `, project_id, file_id` column pair is unique to
      // the rows read.
      String(sql).includes(', project_id, file_id FROM cells WHERE (project_id, file_id, cell_id) IN'),
    )
    expect(rowsSelects).toHaveLength(1)
    const frames = applied()
    expect(frames).toHaveLength(3)
    for (const f of frames) {
      const rows = f.rows as Array<{ cellId: string; value: string }>
      expect(rows).toHaveLength(1)
      expect(rows[0].cellId).toBe(f.cell)
      expect(rows[0].value).toBe(`v-${f.cell}`)
    }
  })

  it(`omits rows (but keeps serverSeq) when one request touches more than ${EVENT_APPLIED_ROWS_MAX_CELLS} cells`, async () => {
    // Bounds the DO fan-out payload; clients fall back to the by-ids refetch.
    const token = await makeToken({ role: 400 })
    const { db } = await makeTestDb()
    const { env, applied } = makeProjectSyncEnv(db)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const events = Array.from({ length: EVENT_APPLIED_ROWS_MAX_CELLS + 1 }, (_, i) =>
      targetCreate({ id: `evt-bulk-${i}`, cellId: `bulk-${i}`, payload: { cellId: `bulk-${i}`, value: 'x' } }),
    )
    const res = await handleEventsWriteRequest(await makeRequest(events, token), env)
    expect(res?.status).toBe(200)

    const frames = applied()
    expect(frames).toHaveLength(EVENT_APPLIED_ROWS_MAX_CELLS + 1)
    for (const f of frames) {
      expect(typeof f.serverSeq).toBe('number')
      expect('rows' in f).toBe(false)
    }
    const capWarnings = warn.mock.calls.filter(([msg]) => String(msg).includes('event.applied rows omitted'))
    expect(capWarnings).toHaveLength(1)
    warn.mockRestore()
  })
})
