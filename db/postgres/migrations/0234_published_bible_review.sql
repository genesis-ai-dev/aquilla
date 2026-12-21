-- AQU-3003. NULL selection follows the project. Preserve every legacy scope.
ALTER TABLE published_bibles ALTER COLUMN file_id DROP NOT NULL;
ALTER TABLE published_bibles ADD COLUMN IF NOT EXISTS selection JSONB;
ALTER TABLE published_bibles ADD COLUMN IF NOT EXISTS annotation_key TEXT;
UPDATE published_bibles SET selection = jsonb_build_array(file_id)
  WHERE file_id IS NOT NULL AND selection IS NULL;

-- Cache only the table of contents. Text stays in the live projection.
CREATE TABLE IF NOT EXISTS published_book_index (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  lane_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  books JSONB NOT NULL,
  PRIMARY KEY (project_id, lane_id, file_id)
);

-- One increment per chapter response. Store the exact set of verse numbers
-- returned so a newly translated verse never inherits earlier loads.
CREATE TABLE IF NOT EXISTS published_chapter_loads (
  token TEXT NOT NULL REFERENCES published_bibles(token) ON DELETE CASCADE,
  book TEXT NOT NULL,
  chapter INTEGER NOT NULL,
  verses TEXT NOT NULL,
  loads BIGINT NOT NULL DEFAULT 1,
  PRIMARY KEY (token, book, chapter, verses)
);
