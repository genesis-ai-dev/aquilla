-- 0227_cell_audio_voice_model.sql — AQU-2698: the model that made a take.
--
-- A generated take was labelled with the model its voice uses NOW, so choosing
-- another model relabelled every take already made. The client now sends the
-- model on the take's `cell.audio.attach` (`voiceModel`), and the projection
-- keeps it here: the take's own record of what spoke it (text to speech) or
-- changed its voice (speech to speech). ElevenLabs takes only, for now.
--
-- Nullable with no default, so this is a metadata-only change (no table
-- rewrite, no long lock). NULL is a recording, another engine's take, or a
-- take made before this ships; the app then shows no model for it.
-- Idempotent; a database loaded from schema.sql already has the column.
--
-- Deploy order: apply before the sync worker that writes and reads the column.

ALTER TABLE cell_audio ADD COLUMN IF NOT EXISTS voice_model TEXT;
