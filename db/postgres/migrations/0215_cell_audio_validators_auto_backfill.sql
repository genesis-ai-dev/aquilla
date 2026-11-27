-- 0215: the recorder votes the app cast before 0214 shipped are marked as
-- automatic (AQU-2733). One-time data fix.
--
-- A fresh recording gets its recorder's approval from the app (AQU-490,
-- AudioRecordingModal). From 0214 on the app says so on the vote
-- (`cell.audio.validate` payload `auto: true`, kept in
-- `cell_audio_validators.auto`) and the transcript check ("N words differ")
-- leaves it out. Every vote stored before that reads `auto = false`, so on
-- every take recorded before this release the app's own vote still counts as
-- a person's approval and silences the check. Those are the recordings the
-- Patani Malay team reported (Jade, Nov 23). Sam chose to fix them too
-- (Work Review question 115, Nov 27).
--
-- Which votes: a row is the app's when its standing vote's logged event says
-- so, all of:
--   * the voter is the take's recorder (`cell_audio.created_by`);
--   * the event that cast the standing vote (`cell.audio.validate`, same
--     line, same take, same author, `server_ts` = the row's `decided_ts`)
--     carries no `auto` key: a client that has the key already said which;
--   * that event was made within 5 s, on the recorder's own device clock
--     (`client_ts`), of the take's FIRST attach by the recorder with the
--     take's current recording (`url`). The app's vote follows by
--     milliseconds. Both stamps come from one device, so a take recorded
--     offline and sent later still matches; the server clock is not used;
--   * that first attach is a recording, not a piece of a cut (`pieceOf`) and
--     not programme audio (`role` 'source').
-- A person approving their own take on purpose needs the app's vote taken
-- off first, which deletes the row, so the vote standing after it is their
-- later click and is left as a person's. Anybody else's vote is left alone.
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
-- Dry run (read-only): the same rows as a SELECT —
--   SELECT cav.project_id, cav.file_id, cav.cell_id, cav.audio_id, cav.username
--     FROM cell_audio_validators cav
--     JOIN cell_audio a ON a.project_id = cav.project_id AND a.file_id = cav.file_id
--                      AND a.cell_id = cav.cell_id AND a.audio_id = cav.audio_id
--    WHERE cav.auto = false AND cav.username = a.created_by
--      AND EXISTS (<the vote/attach condition below, unchanged>);
--   Count first: replace the column list with COUNT(*).
--
-- Idempotent: a second run finds every matching row already marked.

UPDATE cell_audio_validators AS cav
   SET auto = true
  FROM cell_audio AS a
 WHERE a.project_id = cav.project_id
   AND a.file_id = cav.file_id
   AND a.cell_id = cav.cell_id
   AND a.audio_id = cav.audio_id
   AND cav.auto = false
   AND cav.username = a.created_by
   AND EXISTS (
         -- the event that cast the standing vote
         SELECT 1
           FROM events AS v
          WHERE v.project_id = cav.project_id
            AND v.file_id = cav.file_id
            AND v.cell_id = cav.cell_id
            AND v.kind = 'cell.audio.validate'
            AND v.author = cav.username
            AND v.server_ts = cav.decided_ts
            AND v.payload::jsonb ->> 'audioId' = cav.audio_id
            AND NOT (v.payload::jsonb ? 'auto')
            -- within 5 s of the take's first attach, on the same device clock
            AND ABS(v.client_ts - (
                  SELECT MIN(e.client_ts)
                    FROM events AS e
                   WHERE e.project_id = cav.project_id
                     AND e.file_id = cav.file_id
                     AND e.cell_id = cav.cell_id
                     AND e.kind = 'cell.audio.attach'
                     AND e.author = cav.username
                     AND e.payload::jsonb ->> 'audioId' = cav.audio_id
                     AND e.payload::jsonb ->> 'url' = a.url
                 )) <= 5000
            -- and that first attach is a recording
            AND NOT EXISTS (
                  SELECT 1
                    FROM events AS f
                   WHERE f.project_id = cav.project_id
                     AND f.file_id = cav.file_id
                     AND f.cell_id = cav.cell_id
                     AND f.kind = 'cell.audio.attach'
                     AND f.author = cav.username
                     AND f.payload::jsonb ->> 'audioId' = cav.audio_id
                     AND f.payload::jsonb ->> 'url' = a.url
                     AND f.client_ts <= v.client_ts
                     AND (f.payload::jsonb ? 'pieceOf' OR f.payload::jsonb ->> 'role' = 'source')
                 )
       );
