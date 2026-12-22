-- Migration 0232: Org-level file versioning and archiving.
--
-- Tracks historical uploads of each org file node (`org_file_versions`) with
-- uploader attribution and a precomputed text diff summary, plus archive/restore
-- state (`archived_at`), `current_version_number`, and `updated_by` on
-- `org_file_nodes`.
--
-- Idempotent. A database loaded from schema.sql already has these columns/table.

ALTER TABLE org_file_nodes
    ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

ALTER TABLE org_file_nodes
    ADD COLUMN IF NOT EXISTS current_version_number INTEGER NOT NULL DEFAULT 1;

ALTER TABLE org_file_nodes
    ADD COLUMN IF NOT EXISTS updated_by BIGINT;

CREATE INDEX IF NOT EXISTS idx_org_file_nodes_org_archived
    ON org_file_nodes (org_id, archived_at DESC)
    WHERE deleted_at IS NULL AND archived_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS org_file_versions (
    id             TEXT PRIMARY KEY,
    node_id        TEXT NOT NULL,
    org_id         BIGINT NOT NULL,
    version_number INTEGER NOT NULL CHECK (version_number >= 1),
    name           TEXT NOT NULL,
    r2_key         TEXT NOT NULL,
    byte_size      BIGINT NOT NULL,
    content_sha256 TEXT NOT NULL,
    mime_type      TEXT,
    uploaded_by    BIGINT NOT NULL,
    uploaded_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    diff_summary   JSONB,
    UNIQUE (node_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_org_file_versions_node
    ON org_file_versions (org_id, node_id, version_number DESC);

INSERT INTO org_file_versions (
    id,
    node_id,
    org_id,
    version_number,
    name,
    r2_key,
    byte_size,
    content_sha256,
    mime_type,
    uploaded_by,
    uploaded_at
)
SELECT
    id || ':v1',
    id,
    org_id,
    1,
    name,
    r2_key,
    COALESCE(byte_size, 0),
    COALESCE(content_sha256, ''),
    mime_type,
    created_by,
    created_at
FROM org_file_nodes
WHERE kind = 'file'
  AND r2_key IS NOT NULL
  AND deleted_at IS NULL
ON CONFLICT (node_id, version_number) DO NOTHING;
