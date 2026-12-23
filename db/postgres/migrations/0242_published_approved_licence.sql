-- A published link can be limited to approved verses and can carry a licence.
-- FALSE and NULL ("not stated") leave every existing link as it was.
ALTER TABLE published_bibles ADD COLUMN IF NOT EXISTS approved_only BOOLEAN NOT NULL DEFAULT FALSE;
-- A key from src/lib/published/licences.ts, or NULL when none was stated.
ALTER TABLE published_bibles ADD COLUMN IF NOT EXISTS license TEXT;

-- published_book_index for links limited to approved verses. A separate table,
-- because the worker already running still upserts on that table's primary key.
CREATE TABLE IF NOT EXISTS published_approved_book_index (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  lane_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  books JSONB NOT NULL,
  PRIMARY KEY (project_id, lane_id, file_id)
);
