-- 0207_cell_audio_volume_line.sql — AQU-2668: a take's volume becomes a line,
-- like Pro Tools' clip-gain line or REAPER's take envelope (Sam, Nov 19).
--
--   cell_audio.gain_points_json   the line: JSON points [{"atMs":…,"db":…}],
--                                 whole ms on the take's RECORDING clock (the
--                                 trim's clock), strictly increasing, each
--                                 at most +6 dB, or "db": null for silence
--                                 (−∞; JSON has no −Infinity), at most 500;
--                                 straight in dB between points (to a −80 dB
--                                 floor next to silence). NULL = no
--                                 line: the take plays flat at gain_db, as
--                                 every take before this does. With a line,
--                                 gain_db holds its average: what an older
--                                 copy of the app (which ignores the line)
--                                 plays.
--                                 Written by cell.audio.gain (a payload with no
--                                 gainPoints keeps it, so an older client's
--                                 edit never wipes it) and split by
--                                 cell.audio.cut.
--   cell_audio_cut_votes.gain_points_json
--                                 the line kept with a cut's archive, so
--                                 undoing the cut gives the take its line back
--                                 (0204's rule for the volume and fades).
--
-- The recording never changes. Evening out (0206) is its own stage before the
-- line and never writes it. No backfill: every take plays as it did.
-- Idempotent; a database loaded from schema.sql already has the columns.

ALTER TABLE cell_audio ADD COLUMN IF NOT EXISTS gain_points_json TEXT;
ALTER TABLE cell_audio_cut_votes ADD COLUMN IF NOT EXISTS gain_points_json TEXT;
