// perf/events-write-path: the single-cell commit hot path through POST /events.
//
// Measured on prod: one `target.cell.commit` cost ~7 standalone queries plus a
// 9–18 statement transaction executed one statement per round-trip, all while
// holding row locks on `cells`/`events` — mean single-row events INSERT 211ms
// (lock waits), hundreds of deadlocks. These tests pin the three structural
// fixes so a refactor cannot quietly reintroduce the shape:
//
//   1. the chunk commit goes through `batchPipelined` when the shim offers it
//      (one flight per statement wave instead of one round-trip per statement);
//   2. the full-file aggregate recomputes (files counters / progress) run in a
//      SECOND batch after the write transaction commits, so the transaction
//      holding the cell row locks stays short — and a recompute failure never
//      un-accepts events that are already committed;
//   3. the authority helpers behind authorize() read project/org settings at
//      most once per request, not once per event.

import { describe, it, expect, vi, afterEach } from 'vitest'

vi.mock('partyserver', () => ({
  getServerByName: vi.fn().mockResolvedValue({
    fetch: vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 })),
  }),
}))

import { handleEventsWriteRequest } from '../events/route'
import { authorize } from '../events/authorize'
import { makeRequestCache } from '../events/request-cache'
import { ROLE } from '../events/role-policy'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'
import { makeTestToken } from './helpers/auth'
import type { RawEvent } from '../events/types'
import { projectSettingsRow } from './helpers/project-settings-db'
import { resetFileCounterRecomputeCoalescerForTests } from '../events/counter-recompute-coalescer'

const SECRET = 'test-secret'
const PROJECT = 'proj-a'
const FILE = 'file-x'

interface EventsResponse {
  accepted: Array<{ id: string }>
  rejected: Array<{ id: string; status: number; reason: string }>
  stale: Array<{ id: string; fileId: string | null; cellId: string | null }>
}

function commit(id: string, parentId: string | null, value: string, cellId = 'cell-1'): RawEvent<'target.cell.commit'> {
  return {
    id,
    schemaVersion: 1,
    kind: 'target.cell.commit',
    projectId: PROJECT,
    fileId: FILE,
    cellId,
    parentId,
    author: 'alice',
    payload: { value },
    clientTs: 1000,
  }
}

function sourceCreate(i: number): RawEvent<'source.cell.create'> {
  return {
    id: `evt-src-${i}`,
    schemaVersion: 1,
    kind: 'source.cell.create',
    projectId: PROJECT,
    fileId: FILE,
    cellId: `cell-${i}`,
    parentId: null,
    author: 'alice',
    payload: { cellId: `cell-${i}`, value: `src ${i}` },
    clientTs: 1000,
  }
}

/**
 * A retime, which is what reads `project_settings` on this path now.
 *
 * These two cases used to drive the memoization proof with
 * `source.cell.create`, whose `cellEditingFloor` lookup was a per-event
 * settings read. That tier stopped being enforced at this perimeter on
 * 2026-09-09 (see authorize.ts), so a create reads no settings at all and
 * would prove nothing. `cell.retime` goes through `resolveTimingLocked`, which
 * uses the same per-request cache, so the property under test is unchanged —
 * only the kind that exercises it moved.
 */
function retime(i: number): RawEvent<'cell.retime'> {
  return {
    id: `evt-retime-${i}`,
    schemaVersion: 1,
    kind: 'cell.retime',
    projectId: PROJECT,
    fileId: FILE,
    cellId: `cell-${i}`,
    parentId: null,
    author: 'alice',
    payload: { startMs: 1000 * i, endMs: 1000 * i + 500 },
    clientTs: 1000,
  } as unknown as RawEvent<'cell.retime'>
}

async function post(db: AquillaDb, events: unknown[], role = ROLE.CONTRIBUTOR): Promise<EventsResponse> {
  const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE, role })
  const req = new Request('https://worker/events', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ events }),
  })
  const res = await handleEventsWriteRequest(req, { AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET })
  expect(res).not.toBeNull()
  expect(res!.status).toBe(200)
  return (await res!.json()) as EventsResponse
}

const sqlOf = (s: AquillaStatement): string => (s as unknown as { _sql(): string })._sql()

/**
 * Wrap a real (PGlite-backed) shim so every batch call is recorded with the
 * SQL texts it carried. `batchPipelined` is exposed only when `pipelined` is
 * set, so a test can also model a shim that lacks it. `failBatch(n)` makes
 * the n-th batch call reject (recompute-failure leg).
 */
function recordingDb(
  t: TestDb,
  opts: { pipelined: boolean; failBatch?: number } = { pipelined: true },
) {
  const batches: Array<{ via: 'batch' | 'batchPipelined'; sql: string[] }> = []
  const record = (via: 'batch' | 'batchPipelined', stmts: AquillaStatement[]) => {
    batches.push({ via, sql: stmts.map(sqlOf) })
    if (opts.failBatch === batches.length) throw new Error('simulated recompute failure')
  }
  const db: AquillaDb = {
    prepare: (q) => t.db.prepare(q),
    exec: (q) => t.db.exec(q),
    close: () => t.db.close(),
    batch: async (stmts) => {
      record('batch', stmts)
      return t.db.batch(stmts)
    },
    ...(opts.pipelined
      ? {
          batchPipelined: async (stmts: AquillaStatement[]) => {
            record('batchPipelined', stmts)
            return t.db.batchPipelined!(stmts)
          },
        }
      : {}),
  }
  return { db, batches }
}

const isWriteTxn = (sql: string[]) => sql.some((s) => s.includes('INSERT INTO events'))
const isCountersRecompute = (s: string) => s.includes('UPDATE files SET cell_count')
const isProgressRecompute = (s: string) => s.includes('INSERT INTO file_section_progress')

let t: TestDb | undefined
afterEach(async () => {
  await t?.close()
  t = undefined
  // AQU-1826: the recompute coalescer keeps isolate-scoped per-file state.
  resetFileCounterRecomputeCoalescerForTests()
})

describe('POST /events — chunk commit is pipelined', () => {
  it('commits the chunk through batchPipelined when the shim offers it, and still flags the in-flight chain loser', async () => {
    const td = (t = await makeTestDb())
    const { db, batches } = recordingDb(td)
    await post(db, [commit('evt-c1', null, 'base')])
    // Two siblings of one parent in ONE request: both pass the prefetched
    // pre-check, one loses inside the transaction. flagChainLosers reads that
    // loser off results[i].meta.changes — so the pipelined result array must
    // keep batch()'s exact index/shape contract or this silently stops firing.
    const r = await post(db, [commit('evt-c2', 'evt-c1', 'alice wins'), commit('evt-c3', 'evt-c1', 'bob loses')])
    expect(r.rejected).toEqual([])
    expect(r.accepted.map((a) => a.id)).toEqual(['evt-c2', 'evt-c3'])
    expect(r.stale).toEqual([{ id: 'evt-c3', fileId: FILE, cellId: 'cell-1' }])

    const writeTxns = batches.filter((b) => isWriteTxn(b.sql))
    expect(writeTxns.length).toBeGreaterThan(0)
    for (const b of writeTxns) expect(b.via).toBe('batchPipelined')
  })

  it('falls back to batch() when the shim has no batchPipelined', async () => {
    const td = (t = await makeTestDb())
    const { db, batches } = recordingDb(td, { pipelined: false })
    const r = await post(db, [commit('evt-c1', null, 'base')])
    expect(r.accepted).toEqual([{ id: 'evt-c1' }])
    expect(batches.filter((b) => isWriteTxn(b.sql)).every((b) => b.via === 'batch')).toBe(true)
  })
})

describe('POST /events — counter recompute runs after the write transaction', () => {
  it('keeps the full-file aggregate scans out of the transaction that holds the cell row locks', async () => {
    const td = (t = await makeTestDb({ files: [{ id: FILE, project_id: PROJECT, name: 'x' }] }))
    const { db, batches } = recordingDb(td)
    await post(db, [commit('evt-c1', null, 'one'), commit('evt-c2', null, 'two', 'cell-2')])

    const [writeTxn, ...rest] = batches
    expect(isWriteTxn(writeTxn.sql)).toBe(true)
    expect(writeTxn.sql.some(isCountersRecompute)).toBe(false)
    expect(writeTxn.sql.some(isProgressRecompute)).toBe(false)

    // Exactly ONE recompute batch for the one file, carrying exactly one
    // files-counters recompute — the once-per-file coalescing, in its own short
    // transaction after the commit.
    const recomputes = rest.filter((b) => b.sql.some(isCountersRecompute))
    expect(recomputes).toHaveLength(1)
    expect(recomputes[0].sql.filter(isCountersRecompute)).toHaveLength(1)
    expect(recomputes[0].sql.some(isProgressRecompute)).toBe(true)

    // And the counters are right by the time the response is built — the
    // recompute is awaited in the request, not fired into waitUntil.
    const files = await td.rows<{ id: string; cell_count: number; filled_count: number }>('files')
    expect(files.map((f) => [f.id, f.cell_count, f.filled_count])).toEqual([[FILE, 2, 2]])
  })

  it('AQU-1261: recomputes a multi-chunk file ONCE, not once per chunk', async () => {
    // BATCH_LIMIT is 100 statements and a source.cell.create costs 3, so 60
    // creates split into two write chunks (33 + 27). The recompute is a
    // full-file aggregate scan, so its answer is a function of the file, not of
    // how many chunks carried the events — running it per chunk scanned the
    // whole file twice for one identical result, with only the second surviving.
    const td = (t = await makeTestDb({ files: [{ id: FILE, project_id: PROJECT, name: 'x' }] }))
    const { db, batches } = recordingDb(td)
    const r = await post(db, Array.from({ length: 60 }, (_, i) => sourceCreate(i)))
    expect(r.rejected).toEqual([])
    expect(r.accepted).toHaveLength(60)

    // Two write transactions, and exactly one recompute batch after them.
    expect(batches.filter((b) => isWriteTxn(b.sql))).toHaveLength(2)
    const recomputes = batches.filter((b) => b.sql.some(isCountersRecompute))
    expect(recomputes).toHaveLength(1)
    expect(recomputes[0].sql.filter(isCountersRecompute)).toHaveLength(1)
    expect(batches.at(-1)).toBe(recomputes[0])

    // One pass, and the totals still cover every chunk's cells.
    const files = await td.rows<{ id: string; cell_count: number }>('files')
    expect(files.map((f) => [f.id, f.cell_count])).toEqual([[FILE, 60]])
  }, 120_000)

  it('AQU-1261: a failed later chunk still recomputes over the durable prefix', async () => {
    // Batch #1 is the first chunk's write transaction; failing batch #2 (the
    // second chunk) leaves that first chunk's creates durably committed. Their
    // counters must still be brought up to date — accepting a durable prefix
    // while `files.cell_count` sat at 0 was the drift this guards. The exact
    // split is a function of BATCH_LIMIT and is deliberately not asserted.
    const td = (t = await makeTestDb({ files: [{ id: FILE, project_id: PROJECT, name: 'x' }] }))
    const { db, batches } = recordingDb(td, { pipelined: true, failBatch: 2 })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const r = await post(db, Array.from({ length: 60 }, (_, i) => sourceCreate(i)))
      // A partial commit: some events landed, the rest were rejected.
      expect(r.accepted.length).toBeGreaterThan(0)
      expect(r.accepted.length).toBeLessThan(60)
      expect(r.accepted.length + r.rejected.length).toBe(60)
      expect(error).toHaveBeenCalledWith('[events] DB batch failed:', expect.anything())

      // The recompute ran after the failure, over exactly what landed.
      const recomputes = batches.filter((b) => b.sql.some(isCountersRecompute))
      expect(recomputes).toHaveLength(1)
      const files = await td.rows<{ id: string; cell_count: number }>('files')
      expect(files.map((f) => [f.id, f.cell_count])).toEqual([[FILE, r.accepted.length]])
    } finally {
      error.mockRestore()
    }
  }, 120_000)

  it('AQU-1826: coalesces CONCURRENT requests on one file instead of one full-file pass each', async () => {
    // Per-request coalescing (AQU-1261) stops at the request boundary, so ten
    // editors each saving one cell in the same file scanned it ten times and
    // queued behind each other on the same projection rows. The pass is now
    // coalesced per FILE across requests: a burst costs at most two passes.
    //
    // Deterministic, with no reliance on machine speed: the first pass is HELD
    // until every later request's write transaction has been observed to
    // commit, at which point each of those requests is one microtask chain away
    // from the coalescer. A single macrotask yield drains those chains before
    // the held pass is released.
    const td = (t = await makeTestDb({ files: [{ id: FILE, project_id: PROJECT, name: 'x' }] }))

    const LATER = 8
    let recomputePasses = 0
    let writeTxnsDone = 0
    let releaseFirstPass: () => void = () => {}
    const firstPassHeld = new Promise<void>((r) => { releaseFirstPass = r })
    let firstPassStarted: () => void = () => {}
    const sawFirstPass = new Promise<void>((r) => { firstPassStarted = r })
    let laterWritesDone: () => void = () => {}
    const sawLaterWrites = new Promise<void>((r) => { laterWritesDone = r })

    const run = async <T = Record<string, unknown>>(stmts: AquillaStatement[]) => {
      const sql = stmts.map(sqlOf)
      if (sql.some(isCountersRecompute)) {
        recomputePasses += 1
        if (recomputePasses === 1) {
          firstPassStarted()
          await firstPassHeld
        }
      }
      const res = await td.db.batchPipelined!<T>(stmts)
      if (isWriteTxn(sql)) {
        writeTxnsDone += 1
        if (writeTxnsDone === LATER + 1) laterWritesDone()
      }
      return res
    }
    const db: AquillaDb = {
      prepare: (q) => td.db.prepare(q),
      exec: (q) => td.db.exec(q),
      close: () => td.db.close(),
      batch: run,
      batchPipelined: run,
    }

    const inflight = [post(db, [commit('evt-a0', null, 'a0', 'cell-a0')])]
    await sawFirstPass
    for (let i = 1; i <= LATER; i += 1) {
      inflight.push(post(db, [commit(`evt-a${i}`, null, `a${i}`, `cell-a${i}`)]))
    }
    await sawLaterWrites
    await new Promise<void>((r) => { setTimeout(r, 0) })
    releaseFirstPass()

    const results = await Promise.all(inflight)
    for (const r of results) expect(r.rejected).toEqual([])

    // The held pass, plus the one that drains everything merged behind it.
    // Emphatically not one per request, which is the shape being removed.
    expect(recomputePasses).toBeLessThanOrEqual(3)
    expect(recomputePasses).toBeLessThan(LATER + 1)

    // And every request is still answered by a pass that started after its own
    // commit, so the counters are exact once the last response is built — no
    // request was served from a read that predates it.
    const files = await td.rows<{ id: string; cell_count: number; filled_count: number }>('files')
    expect(files.map((f) => [f.id, f.cell_count, f.filled_count])).toEqual([[FILE, LATER + 1, LATER + 1]])
    const progress = await td.rows<{ scope: string; total_count: number; filled_count: number }>(
      'file_section_progress',
    )
    for (const row of progress.filter((p) => p.scope === 'file' && p.total_count > 0)) {
      expect(row.filled_count).toBe(0) // target-only cells: no source rows exist
    }
  }, 120_000)

  it('a failed recompute is logged loudly but the committed events stay accepted', async () => {
    const td = (t = await makeTestDb())
    // Batch #1 is the write transaction, batch #2 the recompute.
    const { db } = recordingDb(td, { pipelined: true, failBatch: 2 })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const r = await post(db, [commit('evt-c1', null, 'base')])
      expect(r.accepted).toEqual([{ id: 'evt-c1' }])
      expect(r.rejected).toEqual([])
      // The event really is durable — the failure was only the follow-up.
      const events = await td.rows<{ id: string }>('events')
      expect(events.map((e) => e.id)).toEqual(['evt-c1'])
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('counter recompute failed'),
        expect.anything(),
      )
    } finally {
      error.mockRestore()
    }
  })
})

describe('authorize() — settings reads are memoized per request', () => {
  /** Counting fake: one row each in projects / org_settings / project_settings. */
  function countingDb() {
    const reads = { projects: 0, org_settings: 0, project_settings: 0 }
    const db = {
      prepare(sql: string) {
        return {
          bind() {
            return {
              async first() {
                if (sql.includes('FROM projects')) { reads.projects++; return { org_id: 7 } }
                if (sql.includes('FROM org_settings')) { reads.org_settings++; return { settings: JSON.stringify({ allowSelfAssignment: true }) } }
                // `timingLocked: false` so the retime below PASSES the lock and
                // the read is still made — a locked project would refuse it and
                // the memoization would go untested.
                if (sql.includes('FROM project_settings')) { reads.project_settings++; return projectSettingsRow(sql, JSON.stringify({ timingLocked: false })) }
                return null
              },
              async all() { return { results: [] } },
            }
          },
        }
      },
    } as unknown as AquillaDb
    return { db, reads }
  }

  it('reads projects / org_settings / project_settings once for a whole batch sharing one cache', async () => {
    const { db, reads } = countingDb()
    const cache = makeRequestCache(db)
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE, role: ROLE.CONTRIBUTOR, userId: 42 })
    const selfAssign = {
      id: 'a1', schemaVersion: 1, kind: 'assignment.create', projectId: PROJECT, fileId: FILE,
      parentId: null, author: 'alice', clientTs: 1,
      payload: { assignmentId: 'as-1', assigneeUserId: 42, scope: 'file' },
    } as unknown as RawEvent<'assignment.create'>
    for (let i = 0; i < 3; i++) {
      const a = await authorize(token, { ...selfAssign, id: `a${i}` }, SECRET, db, cache)
      expect(a.ok).toBe(true)
      const s = await authorize(token, sourceCreate(i), SECRET, db, cache)
      expect(s.ok).toBe(true)
      const r = await authorize(token, retime(i), SECRET, db, cache)
      expect(r.ok).toBe(true)
    }
    expect(reads).toEqual({ projects: 1, org_settings: 1, project_settings: 1 })
  })

  it('a source.cell.create reads NO project settings at all', async () => {
    // The tier came out of authorize() on 2026-09-09. This is the assertion
    // that fails if anybody puts a per-event settings lookup back on the
    // structural-cell path — the shape that made a 500-cell import 500 reads.
    const { db, reads } = countingDb()
    const cache = makeRequestCache(db)
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE, role: ROLE.CONTRIBUTOR, userId: 42 })
    for (let i = 0; i < 3; i++) {
      const s = await authorize(token, sourceCreate(i), SECRET, db, cache)
      expect(s.ok).toBe(true)
    }
    expect(reads.project_settings).toBe(0)
  })

  it('settings are read once per request however many source.cell.create events arrive', async () => {
    // The statement count must not scale with the batch. This held via the
    // tier lookup's per-request cache until 2026-09-09; now the creates read
    // no settings at all, which is the stronger version of the same property.
    const statementsFor = async (n: number) => {
      const db = await makeTestDb()
      try {
        await db.db
          .prepare(`INSERT INTO project_settings (project_id, settings, version, updated_at) VALUES (?, ?, 1, CURRENT_TIMESTAMP)`)
          .bind(PROJECT, JSON.stringify({ timingLocked: false }))
          .run()
        let statements = 0
        // Statements handed to batch() are unwrapped back to the shim's own
        // objects (PostgresDb.batch reaches into their internals).
        const originals = new WeakMap<AquillaStatement, AquillaStatement>()
        const wrap = (st: AquillaStatement): AquillaStatement => {
          const w: AquillaStatement = {
            bind: (...a: unknown[]) => wrap(st.bind(...a)),
            all: <T,>() => { statements++; return st.all<T>() },
            run: <T,>() => { statements++; return st.run<T>() },
            first: <T,>(c?: string) => { statements++; return st.first<T>(c) },
            raw: <T,>() => { statements++; return st.raw<T>() },
          }
          originals.set(w, st)
          return w
        }
        const counting: AquillaDb = {
          prepare: (q) => wrap(db.db.prepare(q)),
          batch: (stmts) => db.db.batch(stmts.map((s) => originals.get(s) ?? s)),
          exec: (q) => db.db.exec(q),
          close: async () => {},
        }
        const r = await post(counting, Array.from({ length: n }, (_, i) => sourceCreate(i)))
        expect(r.rejected).toEqual([])
        expect(r.accepted).toHaveLength(n)
        return statements
      } finally {
        await db.close()
      }
    }
    expect(await statementsFor(6)).toBe(await statementsFor(2))
  }, 120_000)
})

describe('POST /events — bulk target.cell.commit coalescing', () => {
  it('commits 50 target.cell.commit events in 1 write transaction with <= 6 SQL statements', async () => {
    const td = (t = await makeTestDb({ files: [{ id: FILE, project_id: PROJECT, name: 'x' }] }))
    const { db, batches } = recordingDb(td)

    const events: RawEvent<'target.cell.commit'>[] = Array.from({ length: 50 }, (_, i) => ({
      id: `0198a123-0000-7000-8000-${String(i + 1).padStart(12, '0')}`,
      schemaVersion: 1,
      kind: 'target.cell.commit',
      projectId: PROJECT,
      fileId: FILE,
      cellId: `cell-${i}`,
      parentId: null,
      author: 'alice',
      payload: {
        value: `translated ${i}`,
        sourceContentHash: `hash-${i}`,
        ...(i === 0
          ? {
              ai_suggestion: true as const,
              ai_draft: {
                model: 'test-model',
                provider: 'test-provider',
                promptVersion: 'v1',
                exampleIds: [],
                generatedAt: 1000,
                mode: 'batch' as const,
                projectState: {
                  sourceLanguage: 'en',
                  targetLanguage: 'mgh',
                  approvedExampleCount: 0,
                },
              },
            }
          : {}),
      },
      clientTs: 1000,
    }))

    const r = await post(db, events)
    expect(r.rejected).toEqual([])
    expect(r.stale).toEqual([])
    expect(r.accepted).toHaveLength(50)

    const writeTxns = batches.filter((b) => isWriteTxn(b.sql))
    expect(writeTxns).toHaveLength(1)
    expect(writeTxns[0].sql.length).toBeLessThanOrEqual(6)

    const cellRows = await td.pg.query<{
      cell_id: string
      value: string
      source_content_hash: string | null
      ai_drafted: number
      ai_draft: unknown
    }>(`SELECT cell_id, value, source_content_hash, ai_drafted, ai_draft FROM cells WHERE side = 'target' ORDER BY cell_id`)
    expect(cellRows.rows).toHaveLength(50)
    const row0 = cellRows.rows.find((row) => row.cell_id === 'cell-0')!
    expect(row0.value).toBe('translated 0')
    expect(row0.source_content_hash).toBe('hash-0')
    expect(row0.ai_drafted).toBe(1)
    expect(row0.ai_draft).toEqual({
      model: 'test-model',
      provider: 'test-provider',
      promptVersion: 'v1',
      exampleIds: [],
      generatedAt: 1000,
      mode: 'batch',
      projectState: {
        sourceLanguage: 'en',
        targetLanguage: 'mgh',
        approvedExampleCount: 0,
      },
    })

    const files = await td.rows<{ id: string; cell_count: number; filled_count: number }>('files')
    expect(files.map((f) => [f.id, f.cell_count, f.filled_count])).toEqual([[FILE, 50, 50]])
  })

  it('preserves head updates, stale branches, same-batch chains, concurrent replays, and contextual_drafts reconciliation', async () => {
    const td = (t = await makeTestDb({
      files: [{ id: FILE, project_id: PROJECT, name: 'x' }],
      cells: [
        {
          project_id: PROJECT,
          file_id: FILE,
          cell_id: 'cell-existing',
          side: 'target',
          value: 'v1',
          event_id: '0198a123-0000-7000-8000-000000000010',
          last_edit_at: 100,
        },
        {
          project_id: PROJECT,
          file_id: FILE,
          cell_id: 'cell-stale',
          side: 'target',
          value: 'current-head',
          event_id: '0198a123-0000-7000-8000-000000000011',
          last_edit_at: 100,
        },
      ],
    }))
    await td.pg.query(
      `INSERT INTO contextual_runs (id, project_id, file_id, status, lane_id)
       VALUES ('run-1', $1, $2, 'done', (SELECT aquilla_test_resolve_target_lane($1, '')))`,
      [PROJECT, FILE],
    )
    await td.pg.query(
      `INSERT INTO contextual_drafts (id, run_id, project_id, file_id, cell_id, text, status, created_at, lane_id)
       VALUES
         ('draft-applied', 'run-1', $1, $2, 'cell-new-1', 'exact draft', 'proposed', to_timestamp(1), (SELECT aquilla_test_resolve_target_lane($1, ''))),
         ('draft-superseded', 'run-1', $1, $2, 'cell-existing', 'old draft', 'proposed', to_timestamp(1), (SELECT aquilla_test_resolve_target_lane($1, '')))`,
      [PROJECT, FILE],
    )

    const replayId = '0198a123-0000-7000-8000-000000000105'
    let injectedReplay = false
    const db: AquillaDb = {
      prepare: (q) => td.db.prepare(q),
      exec: (q) => td.db.exec(q),
      close: () => td.db.close(),
      batch: (stmts) => td.db.batch(stmts),
      batchPipelined: async (stmts) => {
        // Inject a concurrent commit of `replayId` right before the write txn
        // runs so `readExistingEventIds` misses it and the bulk INSERT's
        // `ON CONFLICT (id) DO NOTHING RETURNING id` handles the replay.
        if (!injectedReplay && stmts.some((s) => sqlOf(s).includes('INSERT INTO events'))) {
          injectedReplay = true
          await td.pg.query(
            `INSERT INTO events (id, schema_version, project_id, file_id, cell_id, parent_id, kind, author, payload, client_ts, server_ts, server_seq)
             VALUES ($1, 1, $2, $3, 'cell-replay', NULL, 'target.cell.commit', 'alice', '{"value":"concurrent"}'::text, 1000, 1000, 999999)`,
            [replayId, PROJECT, FILE],
          )
        }
        return td.db.batchPipelined!(stmts)
      },
    }

    const evNew1: RawEvent<'target.cell.commit'> = {
      id: '0198a123-0000-7000-8000-000000000101',
      schemaVersion: 1,
      kind: 'target.cell.commit',
      projectId: PROJECT,
      fileId: FILE,
      cellId: 'cell-new-1',
      parentId: null,
      author: 'alice',
      payload: { value: 'exact draft' },
      clientTs: 1000,
    }
    const evUpdateExisting: RawEvent<'target.cell.commit'> = {
      id: '0198a123-0000-7000-8000-000000000102',
      schemaVersion: 1,
      kind: 'target.cell.commit',
      projectId: PROJECT,
      fileId: FILE,
      cellId: 'cell-existing',
      parentId: '0198a123-0000-7000-8000-000000000010',
      author: 'alice',
      payload: { value: 'v2' },
      clientTs: 1000,
    }
    const evStale: RawEvent<'target.cell.commit'> = {
      id: '0198a123-0000-7000-8000-000000000103',
      schemaVersion: 1,
      kind: 'target.cell.commit',
      projectId: PROJECT,
      fileId: FILE,
      cellId: 'cell-stale',
      parentId: '0198a123-0000-7000-8000-000000000000', // wrong head
      author: 'alice',
      payload: { value: 'should-not-overwrite' },
      clientTs: 1000,
    }
    const evChain1: RawEvent<'target.cell.commit'> = {
      id: '0198a123-0000-7000-8000-000000000104',
      schemaVersion: 1,
      kind: 'target.cell.commit',
      projectId: PROJECT,
      fileId: FILE,
      cellId: 'cell-chain',
      parentId: null,
      author: 'alice',
      payload: { value: 'chain-1' },
      clientTs: 1000,
    }
    const evReplay: RawEvent<'target.cell.commit'> = {
      id: replayId,
      schemaVersion: 1,
      kind: 'target.cell.commit',
      projectId: PROJECT,
      fileId: FILE,
      cellId: 'cell-replay',
      parentId: null,
      author: 'alice',
      payload: { value: 'concurrent' },
      clientTs: 1000,
    }
    const evChain2: RawEvent<'target.cell.commit'> = {
      id: '0198a123-0000-7000-8000-000000000106',
      schemaVersion: 1,
      kind: 'target.cell.commit',
      projectId: PROJECT,
      fileId: FILE,
      cellId: 'cell-chain',
      parentId: evChain1.id,
      author: 'alice',
      payload: { value: 'chain-2' },
      clientTs: 1000,
    }

    const r = await post(db, [evNew1, evUpdateExisting, evStale, evChain1, evReplay, evChain2]) as EventsResponse & {
      applied?: Array<{ id: string }>
    }
    expect(r.rejected).toEqual([])
    expect(r.accepted.map((a) => a.id)).toEqual([
      evNew1.id,
      evUpdateExisting.id,
      evStale.id,
      evChain1.id,
      evReplay.id,
      evChain2.id,
    ])
    expect(r.stale).toEqual([{ id: evStale.id, fileId: FILE, cellId: 'cell-stale' }])
    // Concurrent replay is excluded from `applied[]` and not reported stale.
    expect(r.applied?.some((f) => f.id === evReplay.id)).toBe(false)

    const cells = await td.pg.query<{ cell_id: string; value: string; event_id: string }>(
      `SELECT cell_id, value, event_id FROM cells WHERE side = 'target' ORDER BY cell_id`,
    )
    const byCell = new Map(cells.rows.map((row) => [row.cell_id, row]))
    expect(byCell.get('cell-new-1')?.value).toBe('exact draft')
    expect(byCell.get('cell-existing')?.value).toBe('v2')
    expect(byCell.get('cell-stale')?.value).toBe('current-head')
    expect(byCell.get('cell-chain')?.value).toBe('chain-2')
    expect(byCell.get('cell-chain')?.event_id).toBe(evChain2.id)

    const drafts = await td.pg.query<{ id: string; status: string }>(
      `SELECT id, status FROM contextual_drafts ORDER BY id`,
    )
    expect(drafts.rows).toEqual([
      { id: 'draft-applied', status: 'applied' },
      { id: 'draft-superseded', status: 'superseded' },
    ])

    const runEvents = await td.pg.query<{ id: string; status: string }>(
      `SELECT id, status FROM contextual_run_events ORDER BY id`,
    )
    expect(runEvents.rows).toEqual([
      { id: evNew1.id, status: 'applied' },
      { id: evUpdateExisting.id, status: 'superseded' },
    ])
  })
})
