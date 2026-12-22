// AQU-2492 (review, Nov 9; Sam's call the same day): undoing a cut keeps the
// approvals. His words: "I would like an approved cut to still be undoable.
// We just need to remember the approval for if the cut is redone (not
// manually, but with a redo button)."
//
// A cut keeps the take's id on its first piece, and a vote is keyed by take
// id, so the take's approvals and its first piece's approvals cannot both
// live in `cell_audio_validators`. The cut used to DELETE the take's votes,
// and undoing it gave nothing back. Now each swap ARCHIVES the votes it takes
// off the piece, here, keyed by the event that took them:
//
//   - `cell.audio.cut` archives the take's votes as kind 'whole';
//   - `cell.audio.uncut` (the Undo) archives the first piece's votes as kind
//     'first', and puts the newest 'whole' archive of that cut back;
//   - the Redo (`cell.audio.cut` naming the removed piece again) archives the
//     take's votes as 'whole' again, and puts the newest 'first' archive back.
//
// The cut's second piece needs nothing here: an undo soft-deletes it, and a
// removed take keeps its votes, so they are live again when the Redo brings
// it back — the same way undoing a take's deletion does.
//
// THE SAME RULES AS `removed_cell_archive` (removed-cell-archive.ts). Only
// rows that really were in `cell_audio_validators` are archived, by the
// projection itself, and a restore re-inserts them exactly — the voter's own
// username, the time they voted, the lane. No client sends a vote here.
// Written ONCE (ON CONFLICT DO NOTHING), and ONLY by the live write: a
// projection rebuild replays these events against today's state, and the live
// copy is the truth (AQU-2492 review, finding 12: a rebuild writes no archive,
// so a cut made before this worker, which archived nothing, gives nothing
// back on Undo — never today's votes as the take's from before). A restore
// reads the newest archive written BEFORE its own event (by `server_seq`), so
// a rebuild picks the same archive the live write did. And a vote is pinned to
// the audio it was given to: an archive comes back only while the take still
// plays the same recording (AQU-1571: a take whose audio was swapped loses its
// votes).
//
// AQU-2492 (review, Nov 9), finding 7: the take's volume and fades (AQU-2327)
// are kept with the same rows, read off the take BEFORE the cut changes
// anything on it. AQU-2494 splits them over the pieces (the fade-out moves to
// the second piece), so the first piece's level is not the take's: the Undo
// gives the whole take back the level it had before the cut
// ({@link cutLevelRestoreStmt}), and a Redo is refused once the joined take's
// level has changed since ({@link CUT_LEVEL_UNCHANGED_SQL}).
// AQU-2668: the take's volume line (`gain_points_json`) is part of its level
// here: kept, given back and compared with the other three.

import type { AquillaDb, AquillaStatement } from '../../../db/shim/postgres'

/** What the archive is of: the take before the cut, or its first piece when the cut was undone. */
export type CutVoteKind = 'whole' | 'first'

interface ArchivingEvent {
  id: string
  projectId: string
  fileId: string
  cellId: string
  serverTs: number
  /** Set on a replay (rebuild); a live write reads it off its own events row. */
  serverSeq?: number
}

/** The event's place in the log: its seq, read off its events row on a live write. Two binds. */
const EVENT_SEQ_SQL = `COALESCE(?::bigint, (SELECT e.server_seq FROM events e WHERE e.id = ?))`
const eventSeqBinds = (event: ArchivingEvent) => [event.serverSeq ?? null, event.id]

/**
 * AQU-2492 (review, Nov 9), finding 16: an undo of a cut names a real cut.
 * `pieceId` must be the second half of a cut OF `audioId` that the log holds
 * (a `cell.audio.cut` on this line, written before this event, naming exactly
 * these two), and both must still be one take's pieces: the take live, the
 * piece in its group, on the same track and in the same language (`lane_id`;
 * the event's own tag is not trusted for a dub, AQU-1978). Any other pair —
 * a piece of a later cut of the second half, a piece of another take, a piece
 * put in the group by hand — changes nothing at all.
 *
 * The piece may have been removed since (by anyone): it is still that cut's.
 * An SQL condition, `AND`-joined; binds from {@link recordedCutPairBinds}.
 */
export const RECORDED_CUT_PAIR_SQL = `EXISTS (SELECT 1 FROM cell_audio t
    JOIN cell_audio b ON b.project_id = t.project_id AND b.file_id = t.file_id AND b.cell_id = t.cell_id
   WHERE t.project_id = ? AND t.file_id = ? AND t.cell_id = ? AND t.audio_id = ?
     AND t.deleted = 0 AND t.role = 'dub'
     AND b.audio_id = ? AND b.role = 'dub'
     AND b.piece_of = COALESCE(t.piece_of, t.audio_id)
     AND b.slot IS NOT DISTINCT FROM t.slot
     AND b.lane_id IS NOT DISTINCT FROM t.lane_id
     AND EXISTS (SELECT 1 FROM events c
                  WHERE c.project_id = t.project_id AND c.file_id = t.file_id AND c.cell_id = t.cell_id
                    AND c.kind = 'cell.audio.cut'
                    AND c.payload::jsonb->>'audioId' = t.audio_id
                    AND c.payload::jsonb->>'newAudioId' = b.audio_id
                    AND c.server_seq < ${EVENT_SEQ_SQL}))`

export function recordedCutPairBinds(event: ArchivingEvent, audioId: string, pieceId: string): unknown[] {
  return [event.projectId, event.fileId, event.cellId, audioId, pieceId, ...eventSeqBinds(event)]
}

/**
 * Archive the live votes on `audioId` (the piece the cut was made in) under
 * this event, as `kind`, with the audio they were given to. Runs only when
 * `gate` holds (an SQL condition, `AND`-joined).
 */
export function cutVoteArchiveStmt(
  db: AquillaDb,
  event: ArchivingEvent,
  opts: { pieceId: string; audioId: string; kind: CutVoteKind; gate: string; gateBinds: readonly unknown[] },
): AquillaStatement {
  return db
    .prepare(
      `INSERT INTO cell_audio_cut_votes
         (event_id, project_id, file_id, cell_id, piece_id, audio_id, kind, url, votes, archived_seq, archived_ts,
          gain_db, fade_in_ms, fade_out_ms, gain_points_json)
       SELECT ?, a.project_id, a.file_id, a.cell_id, ?, a.audio_id, ?, a.url,
              COALESCE((SELECT jsonb_agg(to_jsonb(v)) FROM cell_audio_validators v
                         WHERE v.project_id = a.project_id AND v.file_id = a.file_id
                           AND v.cell_id = a.cell_id AND v.audio_id = a.audio_id), '[]'::jsonb),
              ${EVENT_SEQ_SQL}, ?,
              a.gain_db, a.fade_in_ms, a.fade_out_ms, a.gain_points_json
         FROM cell_audio a
        WHERE a.project_id = ? AND a.file_id = ? AND a.cell_id = ? AND a.audio_id = ?
          AND ${opts.gate}
       ON CONFLICT (event_id) DO NOTHING`,
    )
    .bind(
      event.id,
      opts.pieceId,
      opts.kind,
      ...eventSeqBinds(event),
      event.serverTs,
      event.projectId,
      event.fileId,
      event.cellId,
      opts.audioId,
      ...opts.gateBinds,
    )
}

/**
 * The newest `kind` archive of the cut named by `pieceId` in `audioId`,
 * written before this event — the one a restore reads. A row source (`FROM`).
 * Binds from {@link newestArchiveBinds}.
 */
const NEWEST_ARCHIVE_SQL = `(SELECT x.* FROM cell_audio_cut_votes x
    WHERE x.project_id = ? AND x.file_id = ? AND x.cell_id = ?
      AND x.piece_id = ? AND x.audio_id = ? AND x.kind = ?
      AND COALESCE(x.archived_seq < ${EVENT_SEQ_SQL}, x.archived_ts < ?)
    ORDER BY x.archived_seq DESC NULLS LAST, x.archived_ts DESC, x.event_id DESC
    LIMIT 1)`
const newestArchiveBinds = (event: ArchivingEvent, pieceId: string, audioId: string, kind: CutVoteKind) => [
  event.projectId, event.fileId, event.cellId, pieceId, audioId, kind, ...eventSeqBinds(event), event.serverTs,
]

/**
 * Finding 7: give `audioId` back the volume and fades of the newest `kind`
 * archive of this cut written before this event — only while the take still
 * plays the audio the archive was of, and only when `gate` holds. No archive
 * (a cut made before this worker kept none) leaves the level alone.
 */
export function cutLevelRestoreStmt(
  db: AquillaDb,
  event: ArchivingEvent,
  opts: { pieceId: string; audioId: string; kind: CutVoteKind; gate: string; gateBinds: readonly unknown[] },
): AquillaStatement {
  return db
    .prepare(
      `UPDATE cell_audio a
          SET gain_db = arch.gain_db, fade_in_ms = arch.fade_in_ms, fade_out_ms = arch.fade_out_ms,
              gain_points_json = arch.gain_points_json
         FROM ${NEWEST_ARCHIVE_SQL} arch
        WHERE a.project_id = ? AND a.file_id = ? AND a.cell_id = ? AND a.audio_id = ?
          AND a.url IS NOT DISTINCT FROM arch.url
          AND ${opts.gate}`,
    )
    .bind(
      ...newestArchiveBinds(event, opts.pieceId, opts.audioId, opts.kind),
      event.projectId,
      event.fileId,
      event.cellId,
      opts.audioId,
      ...opts.gateBinds,
    )
}

/**
 * Finding 7: the take `a` (an alias in scope) still has the volume and fades
 * the Undo gave it back — the newest 'whole' archive of the cut named by the
 * piece `b` (an alias in scope), written before this event. True when there
 * is no such archive. An SQL condition; binds from {@link cutLevelUnchangedBinds}.
 */
export const CUT_LEVEL_UNCHANGED_SQL = `COALESCE((SELECT x.gain_db IS NOT DISTINCT FROM a.gain_db
        AND x.fade_in_ms IS NOT DISTINCT FROM a.fade_in_ms
        AND x.fade_out_ms IS NOT DISTINCT FROM a.fade_out_ms
        AND x.gain_points_json IS NOT DISTINCT FROM a.gain_points_json
      FROM cell_audio_cut_votes x
     WHERE x.project_id = a.project_id AND x.file_id = a.file_id AND x.cell_id = a.cell_id
       AND x.piece_id = b.audio_id AND x.audio_id = a.audio_id AND x.kind = 'whole'
       AND COALESCE(x.archived_seq < ${EVENT_SEQ_SQL}, x.archived_ts < ?)
     ORDER BY x.archived_seq DESC NULLS LAST, x.archived_ts DESC, x.event_id DESC
     LIMIT 1), TRUE)`

export function cutLevelUnchangedBinds(event: ArchivingEvent): unknown[] {
  return [...eventSeqBinds(event), event.serverTs]
}

/**
 * Put back on `audioId` the votes of the newest `kind` archive of this cut
 * (named by `pieceId`) written before this event — only while the take still
 * plays the audio they were given to, and only when `gate` holds. A vote the
 * take has again already is left as it is.
 */
export function cutVoteRestoreStmt(
  db: AquillaDb,
  event: ArchivingEvent,
  opts: { pieceId: string; audioId: string; kind: CutVoteKind; gate: string; gateBinds: readonly unknown[] },
): AquillaStatement {
  return db
    .prepare(
      // AQU-2733: an archive written before `auto` existed has no such key;
      // that vote is a person's.
      `INSERT INTO cell_audio_validators (project_id, file_id, cell_id, audio_id, username, decided_ts, lane_id, auto)
       SELECT r.project_id, r.file_id, r.cell_id, r.audio_id, r.username, r.decided_ts, r.lane_id, COALESCE(r.auto, false)
         FROM ${NEWEST_ARCHIVE_SQL} arch
         JOIN cell_audio a
           ON a.project_id = ? AND a.file_id = ? AND a.cell_id = ? AND a.audio_id = ?
          AND a.url IS NOT DISTINCT FROM arch.url
        CROSS JOIN LATERAL jsonb_populate_recordset(NULL::cell_audio_validators, arch.votes) AS r
        WHERE r.project_id = a.project_id AND r.file_id = a.file_id AND r.cell_id = a.cell_id
          AND r.audio_id = a.audio_id
          AND ${opts.gate}
       ON CONFLICT (project_id, file_id, cell_id, audio_id, username) DO NOTHING`,
    )
    .bind(
      ...newestArchiveBinds(event, opts.pieceId, opts.audioId, opts.kind),
      event.projectId,
      event.fileId,
      event.cellId,
      opts.audioId,
      ...opts.gateBinds,
    )
}
