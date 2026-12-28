// Offline-for-a-month reconnect scenarios (audit 2026-12-15).
//
// A desktop user downloads a project, goes offline for weeks, and keeps
// editing. Their writes queue in LiveStore's event_queue, each chained on the
// head their local copy knew (src/lib/offline/sync-adapter.ts). Meanwhile
// online colleagues edit, delete and re-source cells. On reconnect the queue
// is POSTed oldest-first in batches of MAX_FLUSH_BATCH (200).
//
// Each scenario drives the real POST /events route against real Postgres and
// asserts two things about the offline user's text:
//   1. what the projection (what everyone sees) ends up holding, and
//   2. that every offline edit is still in `events`, i.e. recoverable from the
//      History drawer's "stale branch" entries — the no-data-loss floor.

import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('partyserver', () => ({
  getServerByName: vi.fn().mockResolvedValue({
    fetch: vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 })),
  }),
}))

import { handleEventsWriteRequest } from '../events/route'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'
import { makeTestToken } from './helpers/auth'

const SECRET = 'test-secret'
const PROJECT = 'proj-offline'
const FILE = 'file-gen'

interface Resp {
  accepted: Array<{ id: string }>
  rejected: Array<{ id: string; status: number; reason: string }>
  stale: Array<{ id: string }>
  staleSource?: Array<{ id: string }>
}

type Ev = {
  id: string
  kind: string
  cellId?: string | null
  parentId: string | null
  payload: Record<string, unknown>
  clientTs?: number
  author?: string
}

let ts = 1_700_000_000_000
async function post(
  t: TestDb,
  events: Ev[],
  opts: { role?: number; userId?: number; username?: string; fileId?: string } = {},
): Promise<{ status: number; body: Resp | null; text: string }> {
  const fileId = opts.fileId ?? FILE
  const token = await makeTestToken(SECRET, {
    projectId: PROJECT,
    fileId,
    role: opts.role ?? 600,
    userId: opts.userId ?? 1,
    username: opts.username ?? 'alice',
  })
  const body = events.map((e) => ({
    id: e.id,
    schemaVersion: 1,
    kind: e.kind,
    projectId: PROJECT,
    fileId,
    cellId: e.cellId ?? null,
    parentId: e.parentId,
    author: e.author ?? opts.username ?? 'alice',
    payload: e.payload,
    clientTs: e.clientTs ?? (ts += 1000),
  }))
  const res = await handleEventsWriteRequest(
    new Request('https://worker/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ events: body }),
    }),
    { AQUILLA_PG: t.db, SYNC_SECRET_KEY: SECRET },
  )
  const text = await res!.text()
  let parsed: Resp | null = null
  try {
    parsed = JSON.parse(text) as Resp
  } catch {
    /* non-JSON */
  }
  return { status: res!.status, body: parsed, text }
}

async function ok(t: TestDb, events: Ev[], opts?: Parameters<typeof post>[2]): Promise<Resp> {
  const r = await post(t, events, opts)
  expect(r.status, r.text).toBe(200)
  expect(r.body!.rejected, r.text).toEqual([])
  return r.body!
}

const srcCreate = (id: string, cellId: string, value: string): Ev => ({
  id, kind: 'source.cell.create', cellId, parentId: null, payload: { cellId, value },
})
const srcCommit = (id: string, cellId: string, parentId: string, value: string): Ev => ({
  id, kind: 'source.cell.commit', cellId, parentId, payload: { value },
})
const tgt = (id: string, cellId: string, parentId: string | null, value: string, extra: Partial<Ev> = {}): Ev => ({
  ...extra, id, kind: 'target.cell.commit', cellId, parentId, payload: { value, ...(extra.payload ?? {}) },
})

async function target(t: TestDb, cellId: string): Promise<{ event_id: string; value: string } | null> {
  const r = await t.pg.query<{ event_id: string; value: string }>(
    `SELECT event_id, value FROM cells WHERE project_id=$1 AND file_id=$2 AND cell_id=$3 AND side='target'`,
    [PROJECT, FILE, cellId],
  )
  return r.rows[0] ?? null
}
async function logged(t: TestDb, ids: string[]): Promise<string[]> {
  const r = await t.pg.query<{ id: string }>(`SELECT id FROM events WHERE id = ANY($1)`, [ids])
  return r.rows.map((x) => x.id).sort()
}

let t: TestDb
beforeEach(async () => {
  t = await makeTestDb({
    files: [{ id: FILE, project_id: PROJECT, name: 'Genesis', event_id: 'evt-file', meta: '{}' }],
  })
  await t.pg.query(`INSERT INTO projects (id, name, created_by) VALUES ($1,'P',1) ON CONFLICT DO NOTHING`, [PROJECT])
  await t.pg.query(
    `INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES ($1,1,600,1),($1,2,600,1) ON CONFLICT DO NOTHING`,
    [PROJECT],
  )
  // Day 0: source imported, one target draft; the offline user downloads here.
  await ok(t, [srcCreate('s1', 'c1', 'In the beginning'), srcCreate('s2', 'c2', 'God created'), srcCreate('s3', 'c3', 'the heavens')])
  await ok(t, [tgt('h1', 'c1', 's1', 'draft 1'), tgt('h2', 'c2', 's2', 'draft 2'), tgt('h3', 'c3', 's3', 'draft 3')])
})

describe('a month offline, then reconnect', () => {
  it('S1 untouched cells: a whole chain of offline edits lands; the last one is current', async () => {
    const r = await ok(t, [
      tgt('o1', 'c1', 'h1', 'week 1'),
      tgt('o2', 'c1', 'o1', 'week 2'),
      tgt('o3', 'c1', 'o2', 'week 4 final'),
    ])
    expect(r.stale).toEqual([])
    expect((await target(t, 'c1'))?.value).toBe('week 4 final')
  })

  it('S2 peer edited the same cell online: every offline edit is stale, but every one is logged', async () => {
    await ok(t, [tgt('p1', 'c1', 'h1', 'peer online edit')], { userId: 2, username: 'bob' })
    const r = await ok(t, [
      tgt('o1', 'c1', 'h1', 'week 1'),
      tgt('o2', 'c1', 'o1', 'week 2'),
      tgt('o3', 'c1', 'o2', 'week 4 final'),
    ])
    expect(r.stale.map((s) => s.id).sort()).toEqual(['o1', 'o2', 'o3'])
    expect((await target(t, 'c1'))?.value).toBe('peer online edit')
    expect(await logged(t, ['o1', 'o2', 'o3'])).toEqual(['o1', 'o2', 'o3'])
  })

  it('S3 queue spans several 200-event batches: chains crossing a batch boundary still land', async () => {
    // 450 edits on 3 cells, interleaved, posted as the adapter would (200/200/50).
    const heads: Record<string, string> = { c1: 'h1', c2: 'h2', c3: 'h3' }
    const all: Ev[] = []
    for (let i = 0; i < 450; i++) {
      const cell = ['c1', 'c2', 'c3'][i % 3]
      const id = `q${String(i).padStart(4, '0')}`
      all.push(tgt(id, cell, heads[cell], `${cell} v${i}`))
      heads[cell] = id
    }
    const stale: string[] = []
    for (let i = 0; i < all.length; i += 200) {
      const r = await ok(t, all.slice(i, i + 200))
      expect(r.rejected).toEqual([])
      stale.push(...r.stale.map((s) => s.id))
    }
    expect(stale).toEqual([])
    expect((await target(t, 'c1'))?.value).toBe('c1 v447')
    expect((await target(t, 'c3'))?.value).toBe('c3 v449')
  })

  it('S4 response lost mid-flush, whole batch resent: no false conflicts, no duplicates', async () => {
    const batch = [tgt('o1', 'c1', 'h1', 'a'), tgt('o2', 'c1', 'o1', 'b'), tgt('o3', 'c2', 'h2', 'c')]
    await ok(t, batch)
    const again = await ok(t, batch)
    expect(again.stale).toEqual([])
    expect(again.rejected).toEqual([])
    expect((await target(t, 'c1'))?.value).toBe('b')
    const n = await t.pg.query<{ n: number }>(`SELECT count(*)::int n FROM events WHERE id IN ('o1','o2','o3')`)
    expect(n.rows[0].n).toBe(3)
  })

  it('S4b partial: first half accepted, resend overlaps with new edits chained on it', async () => {
    await ok(t, [tgt('o1', 'c1', 'h1', 'a')])
    const r = await ok(t, [tgt('o1', 'c1', 'h1', 'a'), tgt('o2', 'c1', 'o1', 'b')])
    expect(r.stale).toEqual([])
    expect((await target(t, 'c1'))?.value).toBe('b')
  })

  it('S5 peer DELETED the source cell online while it was edited offline', async () => {
    await ok(t, [{ id: 'del1', kind: 'source.cell.delete', cellId: 'c2', parentId: 's2', payload: {} }])
    const r = await post(t, [tgt('o1', 'c2', 'h2', 'offline edit to a deleted verse')])
    // Saved, not refused: the text is kept even though its verse is gone.
    // (Known gap: the offline user is not told — nothing shows a target row
    // without a source.)
    expect(r.body!.accepted.map((x) => x.id)).toEqual(['o1'])
    expect(await logged(t, ['o1'])).toEqual(['o1'])
  })

  it('S6 peer deleted the whole FILE online', async () => {
    await ok(t, [{ id: 'fdel', kind: 'file.delete', parentId: null, payload: {} }])
    const r = await post(t, [tgt('o1', 'c1', 'h1', 'edit in a deleted book')])
    // Saved into the deleted book (restorable with it); the user is not told.
    expect(r.body!.accepted.map((x) => x.id)).toEqual(['o1'])
    expect((await target(t, 'c1'))?.value).toBe('edit in a deleted book')
  })

  it('S7 source text corrected online: offline target edit still lands, flagged against the old source', async () => {
    await ok(t, [srcCommit('s1b', 'c1', 's1', 'In the very beginning')])
    const r = await ok(t, [tgt('o1', 'c1', 'h1', 'offline', { payload: { sourceEventId: 's1' } })])
    expect(r.stale).toEqual([])
    expect((await target(t, 'c1'))?.value).toBe('offline')
    expect(r.staleSource).toEqual([{ id: 'o1', currentSourceEventId: 's1b' }])
  })

  it('S8 offline validation of a draft a peer has since replaced', async () => {
    await ok(t, [tgt('p1', 'c3', 'h3', 'peer rewrite')], { userId: 2, username: 'bob' })
    const r = await post(t, [{ id: 'v1', kind: 'cell.validate', cellId: 'c3', parentId: 'h3', payload: { editEventId: 'h3' } }])
    expect(r.body!.accepted.map((x) => x.id)).toEqual(['v1'])
    // Must not endorse the peer's new text the offline user never saw.
    const v = await t.pg.query<{ event_id: string }>(`SELECT event_id FROM cell_validators WHERE project_id=$1 AND cell_id='c3'`, [PROJECT])
    expect(v.rows.map((x) => x.event_id)).toEqual(['h3'])
    const cell = await t.pg.query<{ validated: boolean | null; event_id: string }>(
      `SELECT * FROM cells WHERE project_id=$1 AND file_id=$2 AND cell_id='c3' AND side='target'`, [PROJECT, FILE],
    )
    expect(cell.rows[0].event_id).toBe('p1')
  })

  // The server applies a batch in array order and ignores clientTs. So the
  // CLIENT must send a write after the write it chains on — which is why the
  // queues order by dependency, not by timestamp (src/lib/sync/dependency-order.ts).
  it('S9 a batch is applied in array order: a child sent before its parent is logged stale', async () => {
    const r = await ok(t, [
      tgt('o2', 'c1', 'o1', 'second (latest) edit', { clientTs: 1_000 }),
      tgt('o1', 'c1', 'h1', 'first edit', { clientTs: 5_000 }),
    ])
    expect(r.stale.map((s) => s.id)).toEqual(['o2'])
    expect((await target(t, 'c1'))?.value).toBe('first edit')
  })

  it('S9b the same edits in dependency order, with a clock that ran backwards: the latest text wins', async () => {
    const r = await ok(t, [
      tgt('o1', 'c1', 'h1', 'first edit', { clientTs: 5_000 }),
      tgt('o2', 'c1', 'o1', 'second (latest) edit', { clientTs: 1_000 }),
    ])
    expect(r.stale).toEqual([])
    expect((await target(t, 'c1'))?.value).toBe('second (latest) edit')
  })

  it('S10 offline user was removed from the project while away', async () => {
    await t.pg.query(`DELETE FROM project_members WHERE project_id=$1 AND user_id=1`, [PROJECT])
    const r = await post(t, [tgt('o1', 'c1', 'h1', 'edit after removal')])
    // Per-event 403 → the adapter parks the row as `failed` (Retry/Discard UI), not dropped.
    expect(r.status).toBe(200)
    expect(r.body!.rejected.map((x) => [x.id, x.status])).toEqual([['o1', 403]])
  })

  it('S11 offline user demoted to viewer while away', async () => {
    await t.pg.query(`UPDATE project_members SET role_level=100 WHERE project_id=$1 AND user_id=1`, [PROJECT])
    const r = await post(t, [tgt('o1', 'c1', 'h1', 'edit after demotion')])
    expect(r.body!.rejected.map((x) => [x.id, x.status])).toEqual([['o1', 403]])
  })
})
