// AQU-2733: the recorder's automatic vote keeps its mark through everything
// that moves votes around — a cut and its undo (the votes are archived and
// given back), a projection rebuild from the event log, and an out-of-order
// replay. A mark lost on the way turns the app's vote into a person's
// approval, which silences "words differ" on that take.
import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { buildEventProjectionStmts, type PersistedEvent } from '../events/event-projection'
import { handleRebuildProjectionRequest } from '../events/rebuild'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'

const P = 'proj-uncut'
const F = 'file-a'
const C = 'cell-1'
let h: TestDb
let seq = 0

beforeEach(async () => {
  if (!h) h = await makeTestDb()
  else await h.reset()
  await h.pg.exec(`INSERT INTO lanes (id, project_id, role, name, lang_code, legacy_tag) VALUES
    ('aa00bb11', '${P}', 'source', 'Greek', 'el', NULL),
    ('cc22dd33', '${P}', 'target', 'Swahili', 'sw', '')`)
})
afterAll(async () => { await h?.close() })

async function project(kind: string, payload: unknown, overrides: Partial<PersistedEvent> = {}) {
  seq += 1
  const event = { id: `evt-${seq}`, schemaVersion: 1, projectId: P, fileId: F, cellId: C, parentId: null, kind, author: 'sam', payload,
    clientTs: 1_000 + seq, serverTs: 2_000 + seq, serverSeq: seq, ...overrides } as PersistedEvent
  await h.pg.query(
    `INSERT INTO events (id, schema_version, project_id, file_id, cell_id, kind, author, payload, client_ts, server_ts, parent_id, server_seq)
     VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, $10) ON CONFLICT (id) DO NOTHING`,
    [event.id, event.projectId, event.fileId, event.cellId, event.kind, event.author, JSON.stringify(event.payload), event.clientTs, event.serverTs, event.serverSeq ?? 0],
  )
  const stmts: AquillaStatement[] = []
  buildEventProjectionStmts(h.db, event, stmts)
  await h.db.batch(stmts)
}
const autos = async () => (await h.pg.query<{ audio_id: string; username: string; auto: boolean }>(
  `SELECT audio_id, username, auto FROM cell_audio_validators ORDER BY audio_id, username`)).rows

describe('the automatic vote keeps its mark (AQU-2733)', () => {
  it('cut then uncut gives back the AUTO vote as auto', async () => {
    await project('cell.audio.attach', { audioId: 'take-a', url: 'https://r2.invalid/a', slot: 'recording', durationMs: 6_000 })
    await project('cell.audio.validate', { audioId: 'take-a', auto: true })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 2_000, newAudioId: 'take-b' })
    expect(await autos()).toEqual([])
    await project('cell.audio.uncut', { audioId: 'take-a', pieceAudioId: 'take-b', trimStartMs: null, trimEndMs: null })
    expect(await autos()).toEqual([{ audio_id: 'take-a', username: 'sam', auto: true }])
  })

  it('rebuild keeps auto', async () => {
    await project('cell.audio.attach', { audioId: 'take-a', url: 'https://r2.invalid/a', slot: 'recording', durationMs: 6_000 })
    await project('cell.audio.validate', { audioId: 'take-a', auto: true })
    await project('cell.audio.validate', { audioId: 'take-a' }, { author: 'bo' })
    const res = await handleRebuildProjectionRequest(
      new Request(`https://worker/admin/projects/${P}/rebuild-projection`, { method: 'POST', headers: { Authorization: 'Bearer s' } }),
      { AQUILLA_PG: h.db, SYNC_SECRET_KEY: 's' } as never) as Response
    expect(res.status).toBe(200)
    expect(await autos()).toEqual([
      { audio_id: 'take-a', username: 'bo', auto: false },
      { audio_id: 'take-a', username: 'sam', auto: true },
    ])
  })

  it('an out-of-order (older) replay of the auto vote after a clicked one does not flip it back', async () => {
    await project('cell.audio.attach', { audioId: 'take-a', url: 'https://r2.invalid/a', slot: 'recording', durationMs: 6_000 })
    await project('cell.audio.validate', { audioId: 'take-a' }, { serverTs: 9_000 })
    await project('cell.audio.validate', { audioId: 'take-a', auto: true }, { serverTs: 8_000 })
    expect(await autos()).toEqual([{ audio_id: 'take-a', username: 'sam', auto: false }])
  })

  it('archive written before the column existed restores as a person vote', async () => {
    await project('cell.audio.attach', { audioId: 'take-a', url: 'https://r2.invalid/a', slot: 'recording', durationMs: 6_000 })
    await project('cell.audio.validate', { audioId: 'take-a', auto: true })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 2_000, newAudioId: 'take-b' })
    await h.pg.query(`UPDATE cell_audio_cut_votes SET votes = (SELECT jsonb_agg(v - 'auto') FROM jsonb_array_elements(votes) v)`)
    await project('cell.audio.uncut', { audioId: 'take-a', pieceAudioId: 'take-b', trimStartMs: null, trimEndMs: null })
    expect(await autos()).toEqual([{ audio_id: 'take-a', username: 'sam', auto: false }])
  })
})
