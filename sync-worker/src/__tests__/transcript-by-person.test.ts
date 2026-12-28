// AQU-2733 review (Nov 27): whose words a take's transcript is.
//
// "Corrected transcript" and "Transcribe again asks before replacing" used to
// work it out by comparing the transcript with what ASR heard after the
// device's learned word fixes. Those fixes are learned FROM corrections and
// kept per device, so a person's one-word correction taught a rule and the
// very take they corrected then read as untouched: Transcribe again replaced
// their words without asking. The save now says so on the wire (`byPerson`)
// and the projection keeps it in `cell_audio.transcript_by_person`.
//
// Every attach that writes words decides it: a person's save true, a new
// transcription or an AI cleanup false. An attach with no words (a trim, a
// duration heal) leaves it. NULL is a transcript written before this shipped;
// the app falls back to the old comparison for those.
import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import type { AquillaStatement } from '../../../db/shim/postgres'
import { buildEventProjectionStmts, type PersistedEvent } from '../events/event-projection'
import { handleCellAudioReadRequest } from '../events/cell-audio-read-route'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'
import { makeTestToken } from './helpers/auth'

const P = 'proj-by-person'
const F = 'file-a'
const C = 'cell-1'
const SECRET = 'by-person-secret'
const URL_A = 'https://r2.invalid/a'
const WORDS = [{ word: 'namo', t0: 0, t1: 1, start: 0, end: 4 }]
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

async function project(kind: string, payload: unknown) {
  seq += 1
  const event = { id: `evt-${seq}`, schemaVersion: 1, projectId: P, fileId: F, cellId: C, parentId: null, kind, author: 'sam', payload,
    clientTs: 1_000 + seq, serverTs: 2_000 + seq, serverSeq: seq } as PersistedEvent
  await h.pg.query(
    `INSERT INTO events (id, schema_version, project_id, file_id, cell_id, kind, author, payload, client_ts, server_ts, parent_id, server_seq)
     VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, $10)`,
    [event.id, P, F, C, kind, 'sam', JSON.stringify(payload), event.clientTs, event.serverTs, seq],
  )
  const stmts: AquillaStatement[] = []
  buildEventProjectionStmts(h.db, event, stmts)
  await h.db.batch(stmts)
}

const byPerson = async (audioId = 'take-a') =>
  (await h.pg.query<{ v: boolean | null }>(`SELECT transcript_by_person AS v FROM cell_audio WHERE audio_id = $1`, [audioId])).rows[0]?.v

async function read() {
  const token = await makeTestToken(SECRET, { projectId: P, fileId: F })
  const res = (await handleCellAudioReadRequest(
    new Request(`https://w/api/v1/projects/${P}/files/${F}/audio-attachments`, { headers: { Authorization: `Bearer ${token}` } }),
    { AQUILLA_PG: h.db, SYNC_SECRET_KEY: SECRET },
  ))!
  expect(res.status).toBe(200)
  const body = (await res.json()) as { cells: Record<string, { attachments: Record<string, { transcriptByPerson?: boolean }> }> }
  return body.cells[C].attachments
}

describe('whose words a transcript is (AQU-2733)', () => {
  it('a recording has no words yet; the transcription is the machine\'s; a person\'s save is theirs; a trim leaves it', async () => {
    await project('cell.audio.attach', { audioId: 'take-a', url: URL_A, slot: 'recording', durationMs: 6_000 })
    expect(await byPerson()).toBeNull()
    await project('cell.audio.attach', { audioId: 'take-a', url: URL_A, slot: 'recording', timings: WORDS, asr: { text: 'namo', model: 'm' }, wordsOnly: true })
    expect(await byPerson()).toBe(false)
    await project('cell.audio.attach', { audioId: 'take-a', url: URL_A, slot: 'recording', timings: WORDS, wordsOnly: true, byPerson: true })
    expect(await byPerson()).toBe(true)
    // A trim persists through an attach with no words: still the person's.
    await project('cell.audio.attach', { audioId: 'take-a', url: URL_A, slot: 'recording', trimStartMs: 100 })
    expect(await byPerson()).toBe(true)
    // The read says so.
    expect((await read())['take-a'].transcriptByPerson).toBe(true)
    // A new transcription replaces the person's words: the machine's again.
    await project('cell.audio.attach', { audioId: 'take-a', url: URL_A, slot: 'recording', timings: WORDS, asr: { text: 'namo', model: 'm' }, wordsOnly: true })
    expect(await byPerson()).toBe(false)
    expect((await read())['take-a'].transcriptByPerson).toBe(false)
  })

  it('an AI cleanup is not a person\'s words', async () => {
    await project('cell.audio.attach', { audioId: 'take-a', url: URL_A, slot: 'recording', durationMs: 6_000, timings: WORDS, byPerson: true })
    await project('cell.audio.attach', { audioId: 'take-a', url: URL_A, slot: 'recording', timings: WORDS, wordsOnly: true, transcriptAi: { model: 'x', at: 1, changes: 1 } })
    expect(await byPerson()).toBe(false)
  })

  it('a transcript written before this shipped reads as unknown, and the read leaves the field out', async () => {
    await project('cell.audio.attach', { audioId: 'take-a', url: URL_A, slot: 'recording', durationMs: 6_000 })
    expect((await read())['take-a']).not.toHaveProperty('transcriptByPerson')
  })

  it('a cut\'s new piece keeps whose words they are', async () => {
    await project('cell.audio.attach', { audioId: 'take-a', url: URL_A, slot: 'recording', durationMs: 6_000 })
    await project('cell.audio.attach', { audioId: 'take-a', url: URL_A, slot: 'recording', timings: WORDS, wordsOnly: true, byPerson: true })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 2_000, newAudioId: 'take-b' })
    expect(await byPerson('take-b')).toBe(true)
  })
})
