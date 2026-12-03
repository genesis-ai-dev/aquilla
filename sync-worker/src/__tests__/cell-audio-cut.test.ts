// AQU-1767 phase 1: cutting a dub take into independent pieces.
//
// Asserted on the ROWS (real Postgres via PGlite), because every rule here is a
// property of what lands — which window each piece covers, which rows stay
// selected, whose votes survive — that a statement-shape test would pass while
// the data came out wrong.
import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { buildEventProjectionStmts, type PersistedEvent } from '../events/event-projection'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'
import { makeTestToken } from './helpers/auth'
import { handleCellAudioReadRequest } from '../events/cell-audio-read-route'
import { AUDIO_CTE_SQL } from '../../../db/shared/audio-progress'
import type { EventKind } from '../events/types'

const P = 'proj-cut'
const F = 'file-a'
const C = 'cell-1'
const SECRET = 'audio-cut-secret'
const SRC_LANE = 'aa00bb11'
const DEFAULT_LANE = 'cc22dd33'

let h: TestDb
let seq = 0

beforeEach(async () => {
  if (!h) {
    h = await makeTestDb({
      lanes: [
        { id: SRC_LANE, project_id: P, role: 'source', name: 'Greek', lang_code: 'el', legacy_tag: null },
        { id: DEFAULT_LANE, project_id: P, role: 'target', name: 'Swahili', lang_code: 'sw', legacy_tag: '' },
      ],
    })
    return
  }
  await h.reset()
  await h.pg.exec(`INSERT INTO lanes (id, project_id, role, name, lang_code, legacy_tag) VALUES
    ('${SRC_LANE}', '${P}', 'source', 'Greek', 'el', NULL),
    ('${DEFAULT_LANE}', '${P}', 'target', 'Swahili', 'sw', '')`)
})

afterAll(async () => {
  await h?.close()
})

async function project<K extends EventKind>(
  kind: K,
  payload: unknown,
  overrides: Partial<PersistedEvent> = {},
): Promise<void> {
  seq += 1
  const event = {
    id: `evt-${seq}`,
    schemaVersion: 1,
    projectId: P,
    fileId: F,
    cellId: C,
    parentId: null,
    kind,
    author: 'sam',
    payload,
    clientTs: 1_000 + seq,
    serverTs: 2_000 + seq,
    serverSeq: seq,
    ...overrides,
  } as PersistedEvent<K>
  const stmts: AquillaStatement[] = []
  buildEventProjectionStmts(h.db, event, stmts)
  await h.db.batch(stmts)
}

async function attach(audioId: string, opts: { role?: 'source' | 'dub'; durationMs?: number | null; slot?: string } = {}) {
  await project('cell.audio.attach', {
    audioId,
    url: `https://r2.invalid/${audioId}`,
    slot: opts.slot ?? 'recording',
    ...(opts.durationMs === null ? {} : { durationMs: opts.durationMs ?? 4_000 }),
    label: 'Take 1',
    ...(opts.role ? { role: opts.role } : {}),
  })
}

interface Row {
  audio_id: string
  url: string
  slot: string
  selected: number
  deleted: number
  trim_start_ms: string | number | null
  trim_end_ms: string | number | null
  validator_count: number
  piece_of: string | null
  label: string | null
  role: string
  lane_id: string | null
}

const rows = async (): Promise<Row[]> =>
  (await h.pg.query<Row>(
    `SELECT audio_id, url, slot, selected, deleted, trim_start_ms, trim_end_ms, validator_count,
            piece_of, label, role, lane_id
       FROM cell_audio ORDER BY audio_id`,
  )).rows

const n = (v: string | number | null): number | null => (v == null ? null : Number(v))

describe('cell.audio.cut', () => {
  it('splits one take into two pieces over the same bytes, both selected, both unvalidated', async () => {
    await attach('take-a')
    await project('cell.audio.validate', { audioId: 'take-a' }, { author: 'rev1' })
    expect((await rows())[0].validator_count).toBe(1)

    await project('cell.audio.cut', { audioId: 'take-a', atMs: 1_500, newAudioId: 'take-b', newLabel: 'Take 1 · 2', firstLabel: 'Take 1 · 1' })

    const [a, b] = await rows()
    expect(a.audio_id).toBe('take-a')
    expect([n(a.trim_start_ms), n(a.trim_end_ms)]).toEqual([null, 1_500])
    expect(a.label).toBe('Take 1 · 1')
    expect(a.piece_of).toBeNull()
    expect(a.validator_count).toBe(0)

    expect(b.audio_id).toBe('take-b')
    expect(b.url).toBe(a.url)
    expect(b.slot).toBe('recording')
    expect([n(b.trim_start_ms), n(b.trim_end_ms)]).toEqual([1_500, null])
    expect(b.piece_of).toBe('take-a')
    expect(b.label).toBe('Take 1 · 2')
    expect(b.lane_id).toBe(a.lane_id)
    expect(b.role).toBe('dub')
    expect([a.selected, b.selected]).toEqual([1, 1])
    expect(b.validator_count).toBe(0)

    const votes = await h.pg.query(`SELECT * FROM cell_audio_validators`)
    expect(votes.rows).toHaveLength(0)
  })

  it('keeps the end of an already-trimmed take on the second piece', async () => {
    await attach('take-a')
    await project('cell.audio.trim', { audioId: 'take-a', trimStartMs: 200, trimEndMs: 3_000 })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 1_000, newAudioId: 'take-b' })
    const [a, b] = await rows()
    expect([n(a.trim_start_ms), n(a.trim_end_ms)]).toEqual([200, 1_000])
    expect([n(b.trim_start_ms), n(b.trim_end_ms)]).toEqual([1_000, 3_000])
    // A second cut of the second piece keeps pointing at the ROOT.
    await project('cell.audio.cut', { audioId: 'take-b', atMs: 2_000, newAudioId: 'take-c' })
    const c = (await rows()).find((r) => r.audio_id === 'take-c')!
    expect(c.piece_of).toBe('take-a')
    expect([n(c.trim_start_ms), n(c.trim_end_ms)]).toEqual([2_000, 3_000])
  })

  it('refuses a cut too close to an edge, on source audio, or with no known end — and changes nothing', async () => {
    await attach('take-a')
    await project('cell.audio.validate', { audioId: 'take-a' }, { author: 'rev1' })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 50, newAudioId: 'x1' })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 3_950, newAudioId: 'x2' })
    let all = await rows()
    expect(all.map((r) => r.audio_id)).toEqual(['take-a'])
    expect(all[0].validator_count).toBe(1)
    expect(n(all[0].trim_end_ms)).toBeNull()

    await attach('src-1', { role: 'source' })
    await project('cell.audio.cut', { audioId: 'src-1', atMs: 1_000, newAudioId: 'x3' })
    await attach('nolen', { durationMs: null })
    await project('cell.audio.cut', { audioId: 'nolen', atMs: 1_000, newAudioId: 'x4' })
    all = await rows()
    expect(all.map((r) => r.audio_id).sort()).toEqual(['nolen', 'src-1', 'take-a'])
  })

  it('is replay-safe: delivering the same cut twice lands on the same rows', async () => {
    await attach('take-a')
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 1_500, newAudioId: 'take-b' }, { id: 'evt-cut' })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 1_500, newAudioId: 'take-b' }, { id: 'evt-cut' })
    const all = await rows()
    expect(all).toHaveLength(2)
    expect(n(all[0].trim_end_ms)).toBe(1_500)
  })

  it('selection is per group: another take deselects both pieces, picking a piece brings back its live siblings', async () => {
    await attach('take-a')
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 1_500, newAudioId: 'take-b' })
    await attach('take-z') // a new recording takes the slot
    let sel = Object.fromEntries((await rows()).map((r) => [r.audio_id, r.selected]))
    expect(sel).toEqual({ 'take-a': 0, 'take-b': 0, 'take-z': 1 })

    await project('cell.audio.select', { audioId: 'take-b', slot: 'recording' })
    sel = Object.fromEntries((await rows()).map((r) => [r.audio_id, r.selected]))
    expect(sel).toEqual({ 'take-a': 1, 'take-b': 1, 'take-z': 0 })

    // A removed piece stays removed when its sibling is picked again.
    await project('cell.audio.remove', { audioId: 'take-b' })
    await project('cell.audio.select', { audioId: 'take-a', slot: 'recording' })
    const b = (await rows()).find((r) => r.audio_id === 'take-b')!
    expect([b.deleted, b.selected]).toEqual([1, 0])
  })

  it("a routine re-attach of one piece never deselects the other", async () => {
    await attach('take-a')
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 1_500, newAudioId: 'take-b' })
    await project('cell.audio.attach', { audioId: 'take-a', url: 'https://r2.invalid/take-a', slot: 'recording' })
    const sel = Object.fromEntries((await rows()).map((r) => [r.audio_id, r.selected]))
    expect(sel).toEqual({ 'take-a': 1, 'take-b': 1 })
  })

  it('progress needs EVERY piece validated: the weakest piece decides', async () => {
    await attach('take-a')
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 1_500, newAudioId: 'take-b' })
    const votes = async () =>
      (await h.pg.query<{ dub_votes: number | null; has_dub: number }>(
        AUDIO_CTE_SQL.replace(/\?/g, (() => { let i = 0; return () => `$${++i}` })()),
        [P, F],
      )).rows[0]
    expect(Number((await votes()).dub_votes)).toBe(0)
    await project('cell.audio.validate', { audioId: 'take-a' }, { author: 'rev1' })
    expect(Number((await votes()).dub_votes)).toBe(0)
    await project('cell.audio.validate', { audioId: 'take-b' }, { author: 'rev1' })
    expect(Number((await votes()).dub_votes)).toBe(1)
  })

  it('the read shape carries pieceOf and points the slot at the earliest piece', async () => {
    await attach('take-a')
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 1_500, newAudioId: 'take-b' })
    const token = await makeTestToken(SECRET, { projectId: P, fileId: F })
    const res = await handleCellAudioReadRequest(
      new Request(`https://sync.invalid/api/v1/projects/${P}/files/${F}/audio-attachments`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      { AQUILLA_PG: h.db, SYNC_SECRET_KEY: SECRET },
    )
    const body = (await res!.json()) as {
      cells: Record<string, { attachments: Record<string, { pieceOf: string | null }>; selectedBySlot: Record<string, string> }>
    }
    const cell = body.cells[C]
    expect(cell.attachments['take-a'].pieceOf).toBeNull()
    expect(cell.attachments['take-b'].pieceOf).toBe('take-a')
    expect(cell.selectedBySlot.recording).toBe('take-a')
  })
})

// Decision 7 (Oct 20, replacing Sam's 2026-10-15 ruling): each piece of a cut
// take is approved and named on its own, and the line is approved once every
// piece on it is. The server already keeps all of that per row; these pin it,
// because the editor now votes and renames one piece at a time.
describe('piece by piece (decision 7)', () => {
  const lineVotes = async (): Promise<number | null> => {
    const row = (await h.pg.query<{ dub_votes: number | null }>(
      AUDIO_CTE_SQL.replace(/\?/g, (() => { let i = 0; return () => `$${++i}` })()),
      [P, F],
    )).rows[0]
    return row?.dub_votes == null ? null : Number(row.dub_votes)
  }
  const field = async (key: 'validator_count' | 'label' | 'deleted') =>
    Object.fromEntries((await rows()).map((r) => [r.audio_id, r[key]]))
  // "Take 1 · 1", "Take 1 · 2", "Take 1 · 3", as the editor names them.
  async function threePieces() {
    await attach('take-a', { durationMs: 6_000 })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 2_000, newAudioId: 'take-b', firstLabel: 'Take 1 · 1', newLabel: 'Take 1 · 2' })
    await project('cell.audio.cut', { audioId: 'take-b', atMs: 4_000, newAudioId: 'take-c', newLabel: 'Take 1 · 3' })
  }

  it('a vote on one piece is that piece\'s alone, and withdrawing it touches no sibling', async () => {
    await threePieces()
    await project('cell.audio.validate', { audioId: 'take-a' }, { author: 'ravi' })
    await project('cell.audio.validate', { audioId: 'take-b' }, { author: 'rita' })
    expect(await field('validator_count')).toEqual({ 'take-a': 1, 'take-b': 1, 'take-c': 0 })
    await project('cell.audio.unvalidate', { audioId: 'take-b' }, { author: 'rita' })
    expect(await field('validator_count')).toEqual({ 'take-a': 1, 'take-b': 0, 'take-c': 0 })
  })

  it('renaming one piece renames only it', async () => {
    await threePieces()
    await project('cell.audio.rename', { audioId: 'take-b', label: 'Chorus' })
    expect(await field('label')).toEqual({ 'take-a': 'Take 1 · 1', 'take-b': 'Chorus', 'take-c': 'Take 1 · 3' })
  })

  it('the line is approved only once every piece is, at the required count', async () => {
    await threePieces()
    for (const author of ['rita', 'ravi']) {
      for (const audioId of ['take-a', 'take-b']) await project('cell.audio.validate', { audioId }, { author })
    }
    expect(await lineVotes()).toBe(0)
    await project('cell.audio.validate', { audioId: 'take-c' }, { author: 'rita' })
    expect(await lineVotes()).toBe(1)
    await project('cell.audio.validate', { audioId: 'take-c' }, { author: 'ravi' })
    expect(await lineVotes()).toBe(2)
  })

  it('deleting the one piece short of approval approves the line; bringing it back brings back its own votes', async () => {
    await threePieces()
    for (const author of ['rita', 'ravi']) {
      for (const audioId of ['take-a', 'take-b']) await project('cell.audio.validate', { audioId }, { author })
    }
    await project('cell.audio.validate', { audioId: 'take-c' }, { author: 'rita' })
    expect(await lineVotes()).toBe(1)
    await project('cell.audio.remove', { audioId: 'take-c' })
    expect(await lineVotes()).toBe(2)
    // Undo of a delete re-selects the piece (take-steps.ts), which un-deletes it.
    await project('cell.audio.select', { audioId: 'take-c', slot: 'recording' })
    expect((await field('deleted'))['take-c']).toBe(0)
    expect(await field('validator_count')).toEqual({ 'take-a': 2, 'take-b': 2, 'take-c': 1 })
    expect(await lineVotes()).toBe(1)
  })

  it('cutting a piece again clears only that piece\'s votes', async () => {
    await threePieces()
    for (const audioId of ['take-a', 'take-b', 'take-c']) await project('cell.audio.validate', { audioId }, { author: 'rita' })
    await project('cell.audio.cut', { audioId: 'take-c', atMs: 5_000, newAudioId: 'take-d', newLabel: 'Take 1 · 4' })
    expect(await field('validator_count')).toEqual({ 'take-a': 1, 'take-b': 1, 'take-c': 0, 'take-d': 0 })
  })

  it('a take never cut is approved and renamed exactly as before', async () => {
    await attach('take-a')
    await project('cell.audio.validate', { audioId: 'take-a' }, { author: 'rita' })
    await project('cell.audio.rename', { audioId: 'take-a', label: 'Best' })
    expect(await field('validator_count')).toEqual({ 'take-a': 1 })
    expect(await field('label')).toEqual({ 'take-a': 'Best' })
    expect(await lineVotes()).toBe(1)
  })
})

// AQU-1767 (Sam, 2026-10-14): "Remove noise" on a split take keeps its cuts —
// the cleaned root is attached, then each other piece naming it.
describe('cell.audio.attach — a piece born into a group', () => {
  const cleaned = (audioId: string, extra: Record<string, unknown> = {}) =>
    project('cell.audio.attach', {
      audioId, url: 'https://r2.invalid/dn-clean', slot: 'recording', durationMs: 4_000, ...extra,
    })

  it('joins the group, and attaching it keeps its siblings selected while the old take is set aside', async () => {
    await attach('take-a')
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 1_500, newAudioId: 'take-b' })
    await cleaned('dn-a', { trimEndMs: 1_500 })
    await cleaned('dn-b', { trimStartMs: 1_500, pieceOf: 'dn-a' })

    const by = Object.fromEntries((await rows()).map((r) => [r.audio_id, r]))
    expect(by['dn-b'].piece_of).toBe('dn-a')
    expect(by['dn-a'].piece_of).toBeNull()
    expect([by['dn-a'].selected, by['dn-b'].selected]).toEqual([1, 1])
    expect([by['take-a'].selected, by['take-b'].selected]).toEqual([0, 0])
    expect([n(by['dn-b'].trim_start_ms), n(by['dn-b'].trim_end_ms)]).toEqual([1_500, null])
  })

  it('never moves an existing take into or out of a group on a re-attach', async () => {
    await attach('take-a')
    await attach('take-z')
    await project('cell.audio.attach', { audioId: 'take-z', url: 'https://r2.invalid/take-z', slot: 'recording', pieceOf: 'take-a' })
    const z = (await rows()).find((r) => r.audio_id === 'take-z')!
    expect(z.piece_of).toBeNull()

    await project('cell.audio.cut', { audioId: 'take-a', atMs: 1_500, newAudioId: 'take-b' })
    await project('cell.audio.attach', { audioId: 'take-b', url: 'https://r2.invalid/take-a', slot: 'recording' })
    const b = (await rows()).find((r) => r.audio_id === 'take-b')!
    expect(b.piece_of).toBe('take-a')
  })

  // A split take is one take, so its pieces are in one language — whatever
  // lane a piece's own event names, as a cut copies its parent's lane.
  it("lands in the lane of the take it is a piece of, not the lane its event names", async () => {
    const SPANISH = 'ee44ff55'
    await h.pg.exec(`INSERT INTO lanes (id, project_id, role, name, lang_code, legacy_tag)
      VALUES ('${SPANISH}', '${P}', 'target', 'Spanish', 'es', 'es')`)
    await cleaned('dn-a', { trimEndMs: 1_500, targetLang: 'es' })
    await cleaned('dn-b', { trimStartMs: 1_500, pieceOf: 'dn-a' }) // names the '' lane
    // Until the take it names has a row, the event's lane is all there is.
    await cleaned('dn-y', { pieceOf: 'dn-x', targetLang: 'es' })

    const by = Object.fromEntries((await rows()).map((r) => [r.audio_id, r]))
    expect(by['dn-a'].lane_id).toBe(SPANISH)
    expect(by['dn-b'].lane_id).toBe(SPANISH)
    expect(by['dn-y'].lane_id).toBe(SPANISH)
  })
})

// AQU-2733 review (Nov 25): the new piece takes the transcript's provenance
// with its words, so a piece whose transcript a person corrected still reads
// as corrected (Transcribe again asks first), and an AI cleanup's mark stays
// on the piece whose words it wrote.
describe('cell.audio.cut keeps what the transcription heard on the new piece', () => {
  it('copies asr_text, asr_model and transcript_ai to the new piece along with timings_json', async () => {
    await attach('take-a')
    await project('cell.audio.attach', {
      audioId: 'take-a', url: 'https://r2.invalid/take-a', slot: 'recording', wordsOnly: true,
      timings: [{ word: 'Namo', t0: 0.1, t1: 0.4, start: 0, end: 4 }],
      asr: { text: 'namo', model: 'omni' },
      transcriptAi: { model: 'cleanup', at: 5, changes: 1 },
    })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 1_500, newAudioId: 'take-b', newLabel: 'Take 1 · 2', firstLabel: 'Take 1 · 1' })
    const got = (await h.pg.query<{ audio_id: string; asr_text: string | null; asr_model: string | null; transcript_ai: string | null; timings_json: string | null }>(
      `SELECT audio_id, asr_text, asr_model, transcript_ai, timings_json FROM cell_audio ORDER BY audio_id`,
    )).rows
    expect(got.map((r) => r.audio_id)).toEqual(['take-a', 'take-b'])
    const [a, b] = got
    expect(b.timings_json).toBe(a.timings_json)
    expect(b.asr_text).toBe('namo')
    expect(b.asr_model).toBe('omni')
    expect(JSON.parse(b.transcript_ai ?? 'null')).toEqual({ model: 'cleanup', at: 5, changes: 1 })
  })
})

// AQU-2494 (review, Nov 9): a cut copied the take's trim, name and places
// to the new piece but not its volume or fades, and left all three on the
// first piece. So the second piece played at the recorded volume and the
// fade-out landed at the cut instead of at the take's end.
describe('a take with a volume change and fades', () => {
  interface Level { audio_id: string; gain_db: string | number | null; fade_in_ms: string | number | null; fade_out_ms: string | number | null }
  const levels = async (): Promise<Record<string, [number | null, number | null, number | null]>> =>
    Object.fromEntries(
      (await h.pg.query<Level>(`SELECT audio_id, gain_db, fade_in_ms, fade_out_ms FROM cell_audio ORDER BY audio_id`)).rows
        .map((r) => [r.audio_id, [n(r.gain_db), n(r.fade_in_ms), n(r.fade_out_ms)]]),
    )

  it('gives both pieces the volume, keeps the fade-in on the first and moves the fade-out to the last', async () => {
    await attach('take-a')
    await project('cell.audio.gain', { audioId: 'take-a', gainDb: 6, fadeInMs: 300, fadeOutMs: 500 })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 2_000, newAudioId: 'take-b' })
    expect(await levels()).toEqual({ 'take-a': [6, 300, null], 'take-b': [6, null, 500] })

    // Cutting the last piece again moves the fade-out on to the new last piece.
    await project('cell.audio.cut', { audioId: 'take-b', atMs: 3_000, newAudioId: 'take-c' })
    expect(await levels()).toEqual({ 'take-a': [6, 300, null], 'take-b': [6, null, null], 'take-c': [6, null, 500] })

    // Cutting the first piece leaves its fade-in at the take's start.
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 1_000, newAudioId: 'take-a2' })
    expect(await levels()).toEqual({ 'take-a': [6, 300, null], 'take-a2': [6, null, null], 'take-b': [6, null, null], 'take-c': [6, null, 500] })
  })

  it('never leaves a fade longer than the piece it sits on', async () => {
    await attach('take-a')
    await project('cell.audio.gain', { audioId: 'take-a', gainDb: null, fadeInMs: 1_500, fadeOutMs: 1_500 })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 3_200, newAudioId: 'take-b' })
    // The last 0.8 s is all the second piece has to fade over.
    expect(await levels()).toEqual({ 'take-a': [null, 1_500, null], 'take-b': [null, null, 800] })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 1_000, newAudioId: 'take-a2' })
    expect((await levels())['take-a']).toEqual([null, 1_000, null])
  })

  it('leaves a take with no volume change or fades as it was, and a refused cut changes no level', async () => {
    await attach('take-a')
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 2_000, newAudioId: 'take-b' })
    expect(await levels()).toEqual({ 'take-a': [null, null, null], 'take-b': [null, null, null] })

    await attach('take-z')
    await project('cell.audio.gain', { audioId: 'take-z', gainDb: -3, fadeInMs: null, fadeOutMs: 400 })
    await project('cell.audio.cut', { audioId: 'take-z', atMs: 50, newAudioId: 'x1' })
    expect((await levels())['take-z']).toEqual([-3, null, 400])
  })

  it('is replay-safe: the same cut delivered twice leaves the same levels', async () => {
    await attach('take-a')
    await project('cell.audio.gain', { audioId: 'take-a', gainDb: 6, fadeInMs: null, fadeOutMs: 500 })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 2_000, newAudioId: 'take-b' }, { id: 'evt-cut-lvl' })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 2_000, newAudioId: 'take-b' }, { id: 'evt-cut-lvl' })
    expect(await levels()).toEqual({ 'take-a': [6, null, null], 'take-b': [6, null, 500] })
  })
})
