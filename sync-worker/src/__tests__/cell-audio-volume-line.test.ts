// AQU-2668 (Sam, Nov 19): a take's volume is a LINE of points (time on the
// take's recording, dB), stored on the take (cell_audio.gain_points_json,
// migration 0207) through the take's volume event, `cell.audio.gain`.
//
//   - No points = the take's flat volume (gain_db), exactly as before.
//   - Old clients send no `gainPoints`: their volume and fade edits keep the
//     line, and they read the take back without it.
//   - The server checks every line: sorted, on the recording, within the
//     volume's limits, at most LINE_MAX_POINTS.
//   - A cut splits the line (the client sends each piece's half); a cut from
//     an older client gives the new piece the take's whole line, which plays
//     the same because the points are on the recording's clock.
//   - Undoing a cut gives the take back the line it had before.
//
// Asserted on the ROWS and on the read route (real Postgres via PGlite).
import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { buildEventProjectionStmts, type PersistedEvent } from '../events/event-projection'
import { makeTestDb, type TestDb } from './helpers/pg-test-db'
import { makeTestToken } from './helpers/auth'
import { handleCellAudioReadRequest } from '../events/cell-audio-read-route'
import { LINE_MAX_POINTS, lineProblem } from '../events/volume-line'
import type { EventKind } from '../events/types'

const P = 'proj-line'
const F = 'file-a'
const C = 'cell-1'
const SECRET = 'audio-line-secret'
const SRC_LANE = 'aa00bb11'
const DEFAULT_LANE = 'cc22dd33'

let h: TestDb
let seq = 0

async function seedLanes() {
  await h.pg.exec(`INSERT INTO lanes (id, project_id, role, name, lang_code, legacy_tag) VALUES
    ('${SRC_LANE}', '${P}', 'source', 'English', 'en', NULL),
    ('${DEFAULT_LANE}', '${P}', 'target', 'Arabic', 'ar', '')`)
}

beforeEach(async () => {
  if (!h) {
    h = await makeTestDb()
    await seedLanes()
    return
  }
  await h.reset()
  await seedLanes()
})

afterAll(async () => {
  await h?.close()
})

function event<K extends EventKind>(kind: K, payload: unknown): PersistedEvent<K> {
  seq += 1
  return {
    id: `evt-${seq}`, schemaVersion: 1, projectId: P, fileId: F, cellId: C, parentId: null,
    kind, author: 'sam', payload, clientTs: 1_000 + seq, serverTs: 2_000 + seq, serverSeq: seq,
  } as PersistedEvent<K>
}

async function project<K extends EventKind>(kind: K, payload: unknown): Promise<void> {
  const e = event(kind, payload)
  // The event's row in the log, as the live route writes it first (an undo of
  // a cut asks the log which cut made the piece).
  await h.pg.query(
    `INSERT INTO events (id, schema_version, project_id, file_id, cell_id, kind, author, payload, client_ts, server_ts, parent_id, server_seq)
     VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, $10) ON CONFLICT (id) DO NOTHING`,
    [e.id, e.projectId, e.fileId, e.cellId, e.kind, e.author, JSON.stringify(e.payload), e.clientTs, e.serverTs, e.serverSeq ?? 0],
  )
  const stmts: AquillaStatement[] = []
  buildEventProjectionStmts(h.db, e, stmts)
  await h.db.batch(stmts)
}

type Pt = { atMs: number; db: number | null }
const line = (...p: [number, number | null][]): Pt[] => p.map(([atMs, db]) => ({ atMs, db }))
const attach = (audioId: string) =>
  project('cell.audio.attach', { audioId, url: `https://r2.invalid/${audioId}`, slot: 'recording', durationMs: 6_000, label: 'Take 1' })
const gain = (audioId: string, extra: Record<string, unknown> = {}) =>
  project('cell.audio.gain', { audioId, gainDb: null, fadeInMs: null, fadeOutMs: null, ...extra })

async function stored(audioId: string): Promise<{ points: Pt[] | null; gain: number | null; fadeIn: number | null }> {
  const r = (await h.pg.query<Record<string, unknown>>(
    `SELECT gain_points_json, gain_db, fade_in_ms FROM cell_audio WHERE audio_id = $1`, [audioId],
  )).rows[0]
  return {
    points: r.gain_points_json == null ? null : JSON.parse(String(r.gain_points_json)),
    gain: r.gain_db == null ? null : Number(r.gain_db),
    fadeIn: r.fade_in_ms == null ? null : Number(r.fade_in_ms),
  }
}

async function read(): Promise<Record<string, { gainPoints?: Pt[]; gainDb?: number }>> {
  const token = await makeTestToken(SECRET, { projectId: P, fileId: F })
  const res = await handleCellAudioReadRequest(
    new Request(`https://sync.invalid/api/v1/projects/${P}/files/${F}/audio-attachments`, { headers: { Authorization: `Bearer ${token}` } }),
    { AQUILLA_PG: h.db, SYNC_SECRET_KEY: SECRET },
  )
  const body = (await res!.json()) as { cells: Record<string, { attachments: Record<string, { gainPoints?: Pt[]; gainDb?: number }> }> }
  return body.cells[C].attachments
}

describe('a take\'s volume line (cell.audio.gain)', () => {
  const shape = line([500, 0], [1_500, -6], [3_000, 2])

  it('is stored on the take with its average as the flat volume, and every device reads it back', async () => {
    await attach('take-a')
    await gain('take-a', { gainDb: -1.5, gainPoints: shape })
    expect(await stored('take-a')).toEqual({ points: shape, gain: -1.5, fadeIn: null })
    expect((await read())['take-a']).toMatchObject({ gainPoints: shape, gainDb: -1.5 })
  })

  it('no points is no line: the take reads back with its flat volume alone', async () => {
    await attach('take-a')
    await gain('take-a', { gainDb: -3 })
    expect(await stored('take-a')).toMatchObject({ points: null, gain: -3 })
    expect((await read())['take-a'].gainPoints).toBeUndefined()
  })

  it('an older client\'s edit (no gainPoints) keeps the line; null clears it', async () => {
    await attach('take-a')
    await gain('take-a', { gainDb: -1.5, gainPoints: shape })
    await gain('take-a', { gainDb: -1.5, fadeInMs: 200 })
    expect(await stored('take-a')).toEqual({ points: shape, gain: -1.5, fadeIn: 200 })
    await gain('take-a', { gainDb: -1.5, fadeInMs: 200, gainPoints: null })
    expect(await stored('take-a')).toEqual({ points: null, gain: -1.5, fadeIn: 200 })
    // An empty list is no line too.
    await gain('take-a', { gainDb: -1.5, gainPoints: shape })
    await gain('take-a', { gainDb: -1.5, gainPoints: [] })
    expect((await stored('take-a')).points).toBeNull()
  })

  it('refuses a line that is unsorted, out of the limits, too long or not numbers', () => {
    const stmts: AquillaStatement[] = []
    const bad = [
      line([500, 0], [400, 0]),
      line([500, 0], [500, -1]),
      line([0, 24.5]),
      [{ atMs: 0, db: Number.NEGATIVE_INFINITY }],
      [{ atMs: 0, db: '-inf' }],
      line([-5, 0]),
      [{ atMs: 1.5555, db: 0 }],
      [{ atMs: 1, db: '0' }],
      'loud',
      Array.from({ length: LINE_MAX_POINTS + 1 }, (_, i) => ({ atMs: i, db: 0 })),
    ]
    for (const gainPoints of bad) {
      expect(() => buildEventProjectionStmts(h.db, event('cell.audio.gain', { audioId: 'a', gainDb: null, fadeInMs: null, fadeOutMs: null, gainPoints }), stmts)).toThrow(/malformed/)
    }
    expect(lineProblem(shape)).toBeNull()
    // Sam, Nov 19 / Nov 30: from +24 down to −∞; silence is stored as `db: null`.
    expect(lineProblem([{ atMs: 0, db: null }, { atMs: 10, db: -60 }, { atMs: 20, db: 24 }])).toBeNull()
  })

  it('stores a bent segment (its curve and shape on its first point) and reads it back the same (Sam, Nov 30)', async () => {
    await attach('take-a')
    const bent = [{ atMs: 0, db: -6, curve: 0.5 }, { atMs: 500, db: 0, curve: -0.25, shape: 's' }, { atMs: 1_000, db: -3 }]
    await gain('take-a', { gainDb: -3, gainPoints: bent })
    expect((await stored('take-a')).points).toEqual(bent)
    expect((await read())['take-a']).toMatchObject({ gainPoints: bent })
    const stmts: AquillaStatement[] = []
    expect(() => buildEventProjectionStmts(h.db, event('cell.audio.gain', { audioId: 'a', gainDb: null, fadeInMs: null, fadeOutMs: null, gainPoints: [{ atMs: 0, db: 0, curve: 2 }] }), stmts)).toThrow(/malformed/)
  })

  it('stores a point at +20 dB and reads it back the same (Sam, Nov 30)', async () => {
    await attach('take-a')
    await gain('take-a', { gainDb: 6, gainPoints: line([0, 0], [500, 20]) })
    expect((await stored('take-a')).points).toEqual(line([0, 0], [500, 20]))
    expect((await read())['take-a']).toMatchObject({ gainPoints: line([0, 0], [500, 20]) })
  })

  it('stores silence as null and reads it back the same', async () => {
    await attach('take-a')
    const hush = [{ atMs: 0, db: 0 }, { atMs: 500, db: null }, { atMs: 1_000, db: null }, { atMs: 1_500, db: -80 }]
    await gain('take-a', { gainDb: -12, gainPoints: hush })
    expect((await stored('take-a')).points).toEqual(hush)
    expect((await read())['take-a'].gainPoints).toEqual(hush)
  })

  // Sam, Nov 19 (sample-level zoom): a point's time is kept to the microsecond,
  // through the app, the server and a rebuild.
  it('keeps a point at 1234.567 ms exactly, through the read and a rebuild', async () => {
    const precise = [{ atMs: 0, db: 0 }, { atMs: 1234.567, db: -6 }]
    const events = [
      event('cell.audio.attach', { audioId: 'take-a', url: 'https://r2.invalid/take-a', slot: 'recording', durationMs: 6_000, label: 'Take 1' }),
      event('cell.audio.gain', { audioId: 'take-a', gainDb: -3, fadeInMs: null, fadeOutMs: null, gainPoints: precise }),
    ]
    for (const e of events) {
      const stmts: AquillaStatement[] = []
      buildEventProjectionStmts(h.db, e, stmts)
      await h.db.batch(stmts)
    }
    expect((await stored('take-a')).points).toEqual(precise)
    expect((await read())['take-a'].gainPoints).toEqual(precise)
    await h.reset()
    await seedLanes()
    for (const e of events) {
      const stmts: AquillaStatement[] = []
      buildEventProjectionStmts(h.db, e, stmts, { rebuild: true })
      await h.db.batch(stmts)
    }
    expect((await stored('take-a')).points).toEqual(precise)
  })

  it('refuses a time past the ceiling (24 h) as malformed, never overflowing', () => {
    const stmts: AquillaStatement[] = []
    expect(() => buildEventProjectionStmts(h.db, event('cell.audio.gain', { audioId: 'a', gainDb: null, fadeInMs: null, fadeOutMs: null, gainPoints: [{ atMs: 1e21, db: 0 }] }), stmts)).toThrow(/malformed/)
  })

  // Review S4: a bad line never wipes the take's other settings. A line past
  // the end of the recording is dropped alone; the volume and fades land.
  it('drops only a line past the end of the take\'s recording: the volume and fades still land', async () => {
    await attach('take-a')
    await gain('take-a', { gainDb: -3, gainPoints: shape })
    await gain('take-a', { gainDb: 0, fadeInMs: 100, gainPoints: line([0, 0], [6_000.001, -3]) })
    expect(await stored('take-a')).toEqual({ points: shape, gain: 0, fadeIn: 100 })
    // Its last ms is still inside.
    await gain('take-a', { gainDb: 0, gainPoints: line([0, 0], [6_000, -3]) })
    expect((await stored('take-a')).points).toEqual(line([0, 0], [6_000, -3]))
  })
})

describe('a cut splits the line', () => {
  const shape = line([0, 0], [1_000, -6], [3_000, 0])
  const first = line([0, 0], [1_000, -6], [2_000, -3])
  const second = line([2_000, -3], [3_000, 0])

  it('stores each piece\'s half, with the point at the cut on both', async () => {
    await attach('take-a')
    await gain('take-a', { gainDb: -2.5, gainPoints: shape })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 2_000, newAudioId: 'take-b', firstGainPoints: first, secondGainPoints: second, splitFromGainPoints: shape })
    expect((await stored('take-a')).points).toEqual(first)
    expect((await stored('take-b')).points).toEqual(second)
  })

  // Review (Nov 30): a take with fades AND a line — AQU-2494's fade rule and
  // the line's halves share the cut's statements, their binds interleaved.
  it('with fades too: each piece its half of the line, the volume on both, fade-in first, fade-out second', async () => {
    await attach('take-a')
    await gain('take-a', { gainDb: -2.5, fadeInMs: 300, fadeOutMs: 500, gainPoints: shape })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 2_000, newAudioId: 'take-b', firstGainPoints: first, secondGainPoints: second, splitFromGainPoints: shape })
    const rows = (await h.pg.query<Record<string, unknown>>(
      `SELECT audio_id, gain_db, fade_in_ms, fade_out_ms, gain_points_json FROM cell_audio WHERE audio_id IN ('take-a', 'take-b') ORDER BY audio_id`,
    )).rows.map((r) => ({ id: r.audio_id, gain: r.gain_db == null ? null : Number(r.gain_db), fin: r.fade_in_ms == null ? null : Number(r.fade_in_ms), fout: r.fade_out_ms == null ? null : Number(r.fade_out_ms), pts: JSON.parse(String(r.gain_points_json)) }))
    expect(rows[0]).toMatchObject({ id: 'take-a', fin: 300, fout: null, pts: first })
    expect(rows[1]).toMatchObject({ id: 'take-b', fin: null, fout: 500, pts: second })
    expect(rows[1].gain).toBe(rows[0].gain)
  })

  it('a cut from an older client gives the new piece the take\'s whole line', async () => {
    await attach('take-a')
    await gain('take-a', { gainDb: -2.5, gainPoints: shape })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 2_000, newAudioId: 'take-b' })
    expect((await stored('take-a')).points).toEqual(shape)
    expect((await stored('take-b')).points).toEqual(shape)
  })

  // Review N2: the halves were split from the line the cutter had. A
  // colleague's newer line, landed in between, is never overwritten: both
  // pieces keep it whole (on the recording's clock it plays the same).
  it('never overwrites a colleague\'s newer line: both pieces keep it whole', async () => {
    await attach('take-a')
    await gain('take-a', { gainDb: -2.5, gainPoints: shape })
    const theirs = line([0, -9], [3_000, -9])
    await gain('take-a', { gainDb: -9, gainPoints: theirs })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 2_000, newAudioId: 'take-b', firstGainPoints: first, secondGainPoints: second, splitFromGainPoints: shape })
    expect((await stored('take-a')).points).toEqual(theirs)
    expect((await stored('take-b')).points).toEqual(theirs)
  })

  it('refuses halves that don\'t say which line they were split from', () => {
    const stmts: AquillaStatement[] = []
    expect(() => buildEventProjectionStmts(h.db, event('cell.audio.cut', { audioId: 'a', atMs: 2_000, newAudioId: 'b', firstGainPoints: first, secondGainPoints: second }), stmts)).toThrow(/malformed/)
  })

  it('refuses a malformed half', () => {
    const stmts: AquillaStatement[] = []
    expect(() => buildEventProjectionStmts(h.db, event('cell.audio.cut', { audioId: 'a', atMs: 2_000, newAudioId: 'b', firstGainPoints: line([5, 0], [1, 0]) }), stmts)).toThrow(/malformed/)
  })

  it('a refused cut changes neither line', async () => {
    await attach('take-a')
    await gain('take-a', { gainDb: -2.5, gainPoints: shape })
    // 50 ms from the start: inside CUT_MIN_PIECE_MS, refused.
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 50, newAudioId: 'take-b', firstGainPoints: line([0, 0], [50, 0]), secondGainPoints: line([50, 0]), splitFromGainPoints: shape })
    expect((await stored('take-a')).points).toEqual(shape)
  })

  it('undoing the cut gives the take back its whole line', async () => {
    await attach('take-a')
    await gain('take-a', { gainDb: -2.5, gainPoints: shape })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 2_000, newAudioId: 'take-b', firstGainPoints: first, secondGainPoints: second, splitFromGainPoints: shape })
    await project('cell.audio.uncut', { audioId: 'take-a', pieceAudioId: 'take-b', trimStartMs: null, trimEndMs: null })
    expect((await stored('take-a')).points).toEqual(shape)
  })

  it('a Redo after the joined take\'s line was changed is refused', async () => {
    await attach('take-a')
    await gain('take-a', { gainDb: -2.5, gainPoints: shape })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 2_000, newAudioId: 'take-b', firstGainPoints: first, secondGainPoints: second, splitFromGainPoints: shape })
    await project('cell.audio.uncut', { audioId: 'take-a', pieceAudioId: 'take-b', trimStartMs: null, trimEndMs: null })
    const changed = line([0, -3], [3_000, -3])
    await gain('take-a', { gainDb: -2.5, gainPoints: changed })
    await project('cell.audio.cut', { audioId: 'take-a', atMs: 2_000, newAudioId: 'take-b', firstGainPoints: first, secondGainPoints: second, splitFromGainPoints: shape })
    const b = (await h.pg.query<{ deleted: number }>(`SELECT deleted FROM cell_audio WHERE audio_id = 'take-b'`)).rows[0]
    expect(b.deleted).toBe(1)
    expect((await stored('take-a')).points).toEqual(changed)
  })
})
