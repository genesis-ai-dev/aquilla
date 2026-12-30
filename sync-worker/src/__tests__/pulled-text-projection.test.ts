// COMEANDSEE slice 2 (board 80 I): `cells.pulled_text`, what a Dub's
// "Pull linked text" put on a line (migration 0221).
//
// WHY: the app tells "the subtitle changed since the pull" (record ≠ the
// subtitles' text now) from "you edited it" (line ≠ record) by this one
// column. The rule must hold in ALL THREE target-commit paths — the single
// per-event projection (rebuild, replays), the bilingual-import bulk upsert,
// and the gated bulk statement `POST /events` batches use:
//   1. a commit carrying `pulled_from` → pulled_text = pulled_from.text
//   2. a commit whose value is empty after trim → pulled_text = NULL
//   3. any other commit (a person's edit) → pulled_text unchanged
// Plus the read: the cells read returns `pulledText` on target rows that have
// one, and omits it otherwise.

import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import {
  buildBulkGatedTargetCellCommitStmt,
  buildBulkTargetCellCommitStmt,
  buildEventProjectionStmts,
  type PersistedEvent,
} from '../events/event-projection'
import { buildChainClaimStmt, eventQualifiedParentKey } from '../events/chain-claims'
import { CELL_ROW_COLUMNS, mapCellRow, type CellRowRaw } from '../events/cell-row-serialize'
import type { EventKind } from '../events/types'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'

const PROJECT = 'proj-pulled'
const FILE = 'file-dub'
const SUBS = 'file-subs'

let seq = 0
function ev(partial: Partial<PersistedEvent> & { kind: EventKind }): PersistedEvent {
  seq += 1
  return {
    id: partial.id ?? `e${seq}`,
    schemaVersion: 1,
    projectId: PROJECT,
    fileId: FILE,
    cellId: partial.cellId ?? 'cell-1',
    parentId: null,
    author: 'alice',
    payload: {},
    clientTs: 1000 + seq,
    serverTs: 1000 + seq,
    serverSeq: seq,
    ...partial,
  }
}

let t: TestDb
beforeEach(async () => {
  if (t) await t.close()
  t = await makeTestDb()
  await t.pg.query(
    `INSERT INTO lanes (id, project_id, role, name, lang_code, legacy_tag) VALUES
       ('lane-src', $1, 'source', 'Source', NULL, NULL),
       ('lane-ar', $1, 'target', 'Arabic', 'ar', 'ar')`,
    [PROJECT],
  )
})
afterAll(async () => {
  if (t) await t.close()
})

async function project(events: PersistedEvent[]): Promise<void> {
  const stmts: AquillaStatement[] = []
  for (const e of events) buildEventProjectionStmts(t.db, e, stmts, { deferFileCounters: true })
  for (const s of stmts) await s.run()
}

/** One commit through the gated bulk path, the way `POST /events` sends it. */
async function projectGated(events: PersistedEvent<'target.cell.commit'>[]): Promise<void> {
  const items = events.map((event) => ({
    event,
    chainGate: {
      projectId: event.projectId,
      fileId: event.fileId!,
      cellId: event.cellId!,
      parentKey: eventQualifiedParentKey(event.parentId, event.kind, event.payload),
    },
  }))
  for (const { event, chainGate } of items) await buildChainClaimStmt(t.db, chainGate, event.id).run()
  await buildBulkGatedTargetCellCommitStmt(t.db, items).all()
}

async function pulledOf(cellId = 'cell-1'): Promise<{ value: string; pulled_text: string | null } | undefined> {
  const r = await t.pg.query<{ value: string; pulled_text: string | null }>(
    `SELECT value, pulled_text FROM cells WHERE project_id = $1 AND file_id = $2 AND cell_id = $3 AND side = 'target'`,
    [PROJECT, FILE, cellId],
  )
  return r.rows[0]
}

const source = (cellId = 'cell-1') =>
  ev({ kind: 'source.cell.create', id: `src-${cellId}`, cellId, payload: { cellId, value: 'Whoa, whoa!' } })
const commit = (id: string, parentId: string, payload: Record<string, unknown>, cellId = 'cell-1') =>
  ev({ kind: 'target.cell.commit', id, cellId, parentId, payload: { targetLang: 'ar', ...payload } }) as PersistedEvent<'target.cell.commit'>
const PULLED = { fileId: SUBS, text: 'متّى.' }

describe('pulled_text — single per-event projection', () => {
  it('a pull records, an edit keeps, an empty commit clears, a re-pull records again', async () => {
    await project([source(), commit('t1', 'src-cell-1', { value: 'متّى.', pulled_from: PULLED })])
    expect(await pulledOf()).toEqual({ value: 'متّى.', pulled_text: 'متّى.' })

    await project([commit('t2', 't1', { value: 'متّى!' })])
    expect(await pulledOf()).toEqual({ value: 'متّى!', pulled_text: 'متّى.' })

    await project([commit('t3', 't2', { value: '   ' })])
    expect(await pulledOf()).toEqual({ value: '   ', pulled_text: null })

    await project([commit('t4', 't3', { value: 'يا متّى.', pulled_from: { fileId: SUBS, text: 'يا متّى.' } })])
    expect(await pulledOf()).toEqual({ value: 'يا متّى.', pulled_text: 'يا متّى.' })
  })

  it('an ordinary commit on a never-pulled line leaves it NULL', async () => {
    await project([source(), commit('t1', 'src-cell-1', { value: 'typed' })])
    expect((await pulledOf())?.pulled_text).toBeNull()
  })

  it('a pull of an empty value records nothing (empty wins)', async () => {
    await project([source(), commit('t1', 'src-cell-1', { value: '', pulled_from: PULLED })])
    expect((await pulledOf())?.pulled_text).toBeNull()
  })
})

describe('pulled_text — bilingual-import bulk upsert', () => {
  it('records on insert and follows the same rule on conflict', async () => {
    await project([source('c1'), source('c2')])
    await buildBulkTargetCellCommitStmt(t.db, [
      commit('b1', 'src-c1', { value: 'متّى.', pulled_from: PULLED }, 'c1'),
      commit('b2', 'src-c2', { value: 'typed' }, 'c2'),
    ]).run()
    expect((await pulledOf('c1'))?.pulled_text).toBe('متّى.')
    expect((await pulledOf('c2'))?.pulled_text).toBeNull()

    await buildBulkTargetCellCommitStmt(t.db, [commit('b3', 'b1', { value: 'edited' }, 'c1')]).run()
    expect((await pulledOf('c1'))?.pulled_text).toBe('متّى.')

    await buildBulkTargetCellCommitStmt(t.db, [commit('b4', 'b3', { value: '' }, 'c1')]).run()
    expect((await pulledOf('c1'))?.pulled_text).toBeNull()
  })
})

describe('pulled_text — gated bulk path (POST /events batches)', () => {
  it('a pull records (insert), an edit keeps, Undo clears, Redo records (update)', async () => {
    await project([source()])
    await projectGated([commit('g1', 'src-cell-1', { value: 'متّى.', pulled_from: PULLED })])
    expect(await pulledOf()).toEqual({ value: 'متّى.', pulled_text: 'متّى.' })

    await projectGated([commit('g2', 'g1', { value: 'متّى!' })])
    expect(await pulledOf()).toEqual({ value: 'متّى!', pulled_text: 'متّى.' })

    await projectGated([commit('g3', 'g2', { value: '' })])
    expect(await pulledOf()).toEqual({ value: '', pulled_text: null })

    await projectGated([commit('g4', 'g3', { value: 'متّى.', pulled_from: PULLED })])
    expect(await pulledOf()).toEqual({ value: 'متّى.', pulled_text: 'متّى.' })
  })
})

describe('pulledText on the wire', () => {
  it('is present on a pulled target row and omitted everywhere else', async () => {
    await project([
      source('c1'),
      source('c2'),
      commit('t1', 'src-c1', { value: 'متّى.', pulled_from: PULLED }, 'c1'),
      commit('t2', 'src-c2', { value: 'typed' }, 'c2'),
    ])
    const rows = await t.db
      .prepare(`SELECT ${CELL_ROW_COLUMNS} FROM cells WHERE project_id = ? AND file_id = ? ORDER BY cell_id, side`)
      .bind(PROJECT, FILE)
      .all<CellRowRaw>()
    const out = rows.results.map(mapCellRow)
    const pulled = out.find((r) => r.cellId === 'c1' && r.side === 'target')
    expect(pulled?.pulledText).toBe('متّى.')
    for (const r of out.filter((r) => r !== pulled)) expect('pulledText' in r).toBe(false)
  })
})
