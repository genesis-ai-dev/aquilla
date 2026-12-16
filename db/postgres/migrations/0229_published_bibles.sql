-- Prototype: one translated file served publicly in the Free Use Bible API
-- format, so Seed Bible can open it. Rows are credentials (the token is the
-- public address) and confer no project membership. The route is off unless
-- PUBLISHED_BIBLES_ENABLED is "true" (sync-worker/src/published/route.ts).
CREATE TABLE IF NOT EXISTS published_bibles (
  token TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL,
  lane_id TEXT NOT NULL,
  created_by BIGINT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  -- Where a reader opens it: the first chapter that had translated verses.
  start_book TEXT NOT NULL,
  start_chapter INTEGER NOT NULL,
  created_at BIGINT NOT NULL,
  revoked_at BIGINT
);
CREATE INDEX IF NOT EXISTS published_bibles_project ON published_bibles(project_id);
