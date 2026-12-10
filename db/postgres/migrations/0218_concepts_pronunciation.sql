-- Migration 0218: concepts.pronunciation, how to say a terminology concept's
-- source term.
--
-- Voice actors recording a script meet Greek and Hebrew terms and ask how to
-- say them. A concept can now carry a phonetic spelling, a recorded clip, or
-- both: `{"phonetic": "eks-uh-JEE-sis", "audioId": "<uuid>.wav"}`. The clip's
-- bytes are in R2 under the project's `term-audio/` folder (sync-worker
-- term-pronunciation.ts); this column holds only the object's name.
--
-- Written by the term.create / term.update projection (event-projection.ts),
-- read by the concepts read route. NULL, and the `{}` a clear writes, mean
-- none. Nullable with no default, so adding it rewrites no rows.
--
-- Apply BEFORE deploying the sync-worker that writes it: the term.create
-- INSERT names this column.

ALTER TABLE concepts ADD COLUMN IF NOT EXISTS pronunciation JSONB;
