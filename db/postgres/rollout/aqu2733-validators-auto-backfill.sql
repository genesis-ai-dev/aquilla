-- aqu2733-validators-auto-backfill.sql — AQU-2733 rollout: mark the recorder
-- votes the app cast before migration 0217 shipped as automatic.
--
-- Deliberately NOT a migration. It is a one-time data fix (an UPDATE over
-- existing rows), not a schema change, so the automatic migration step does
-- not run it and the migration gate's additive list does not cover it.
-- Someone with database access runs it once per environment, AFTER 0217 is
-- applied and the sync worker that writes `auto` has deployed (otherwise votes
-- cast in between by the old worker are missed). Dry run first (below), look
-- at the count, then run the UPDATE:
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/postgres/rollout/aqu2733-validators-auto-backfill.sql
--
-- A fresh recording gets its recorder's approval from the app (AQU-490,
-- AudioRecordingModal). From 0217 on the app says so on the vote
-- (`cell.audio.validate` payload `auto: true`, kept in
-- `cell_audio_validators.auto`) and the transcript check ("N words differ")
-- leaves it out. Every vote stored before that reads `auto = false`, so on
-- every take recorded before this release the app's own vote still counts as
-- a person's approval and silences the check. Those are the recordings the
-- Patani Malay team reported (Jade, Nov 23). Sam chose to fix them too
-- (Work Review question 115, Nov 27).
--
-- Which votes: a row is the app's when its own logged events say so, all of:
--   * the voter is the take's recorder (`cell_audio.created_by`);
--   * the take's FIRST attach by the recorder with its current recording
--     (`url`) is a recording: it carries none of the keys a non-recording
--     attach carries (`wordsOnly`, `timings`, `transcription`, `asr`,
--     `transcriptAi`: a transcript save or a cut piece's words; `voiceId`: a
--     generated or changed voice; `referenceAudioId`, `versionChanges`: a
--     Station version or a denoise; `pieceOf`: a cut piece), and it is not
--     programme audio (`role` 'source');
--   * the event that cast the standing vote (`cell.audio.validate`, same
--     line, same take, same author, `server_ts` = the row's `decided_ts`)
--     carries no `auto` key (a client that has the key already said which)
--     and names no `surface` other than 'recorder' (a batch or selection
--     approve that does name one is a person's),
--     and was made 0-1000 ms after that first attach on the recorder's own
--     device clock (`client_ts`). The app's vote follows its recording by a
--     few milliseconds (2-10 ms measured on dev's recorder, Nov 27); a click
--     needs far longer. Both stamps come from one device, so a take recorded
--     offline and sent later still matches; the server clock is not used.
-- A person approving their own take on purpose needs the app's vote taken
-- off first, which deletes the row, so the vote standing after it is their
-- later click and is left as a person's. Anybody else's vote is left alone.
--
-- Residual risk, accepted: an uploaded file's attach looks like a recording,
-- so its uploader approving it within 1 s of the upload would be marked.
-- That needs a click inside a second of the upload landing.
--
-- Left alone: `decided_ts`, `lane_id` and every other column (this corrects
-- what a vote is, it is nobody's new vote); rows already marked.
--
-- Accepted gaps, as in 0213:
--   * The event log is not rewritten. A full projection rebuild
--     (`rebuild-projection?fullReplay=1`) of an affected project replays the
--     old votes, which carry no marker, and they count as a person's again.
--     Rebuilds are rare; that is accepted rather than writing events from a
--     migration.
--   * Votes a cut archived before this release (`cell_audio_cut_votes.votes`)
--     are not rewritten; an Undo or Redo of such a cut puts back an unmarked
--     vote, which counts as a person's.
--
-- Cost: one indexed look-up of the line's events (idx_events_parent_lookup)
-- per vote whose voter recorded the take; payloads are read as JSON only for
-- attach and validate events. One statement: if any of those payloads were
-- not JSON it would stop with nothing changed.
--
-- Dry run (read-only): run the WITH ... SELECT below on its own, ending at
-- `SELECT * FROM marked;` (or `SELECT count(*) FROM marked;`).
--
-- Idempotent: a second run finds every matching row already marked.

WITH candidates AS (
  SELECT cav.project_id, cav.file_id, cav.cell_id, cav.audio_id, cav.username, cav.decided_ts, a.url
    FROM cell_audio_validators AS cav
    JOIN cell_audio AS a
      ON a.project_id = cav.project_id AND a.file_id = cav.file_id
     AND a.cell_id = cav.cell_id AND a.audio_id = cav.audio_id
   WHERE cav.auto = false
     AND cav.username = a.created_by
),
firsts AS (
  -- the take's first attach by the recorder with its current recording
  SELECT c.*, f.client_ts AS attach_ts, f.p AS attach
    FROM candidates AS c
   CROSS JOIN LATERAL (
         SELECT e.client_ts, j.p
           FROM events AS e
          CROSS JOIN LATERAL (SELECT CASE WHEN e.kind = 'cell.audio.attach' THEN e.payload::jsonb END AS p) AS j
          WHERE e.project_id = c.project_id
            AND e.file_id = c.file_id
            AND e.cell_id = c.cell_id
            AND e.kind = 'cell.audio.attach'
            AND e.author = c.username
            AND j.p ->> 'audioId' = c.audio_id
            AND j.p ->> 'url' = c.url
          ORDER BY e.client_ts, e.server_seq
          LIMIT 1
       ) AS f
),
marked AS (
  SELECT f.project_id, f.file_id, f.cell_id, f.audio_id, f.username
    FROM firsts AS f
   WHERE NOT (jsonb_strip_nulls(f.attach) ?| ARRAY['wordsOnly', 'timings', 'transcription', 'asr', 'transcriptAi',
                                                   'voiceId', 'referenceAudioId', 'versionChanges', 'pieceOf'])
     AND COALESCE(f.attach ->> 'role', 'dub') <> 'source'
     AND EXISTS (
           -- the event that cast the standing vote, made just after that attach
           SELECT 1
             FROM events AS v
            CROSS JOIN LATERAL (SELECT CASE WHEN v.kind = 'cell.audio.validate' THEN v.payload::jsonb END AS p) AS j
            WHERE v.project_id = f.project_id
              AND v.file_id = f.file_id
              AND v.cell_id = f.cell_id
              AND v.kind = 'cell.audio.validate'
              AND v.author = f.username
              AND v.server_ts = f.decided_ts
              AND j.p ->> 'audioId' = f.audio_id
              AND NOT (j.p ? 'auto')
              -- a vote that names where it came from must name the recorder
              AND COALESCE(j.p ->> 'surface', 'recorder') = 'recorder'
              AND v.client_ts - f.attach_ts BETWEEN 0 AND 1000
         )
)
UPDATE cell_audio_validators AS cav
   SET auto = true
  FROM marked AS m
 WHERE cav.project_id = m.project_id
   AND cav.file_id = m.file_id
   AND cav.cell_id = m.cell_id
   AND cav.audio_id = m.audio_id
   AND cav.username = m.username
   AND cav.auto = false;
