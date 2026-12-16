-- Migration 0230: Org-level source files tree and project subscriptions.
--
-- Organization-owned folders and files live in `org_file_nodes`; projects
-- receive files via `org_file_project_uses` (direct row or inherited from an
-- ancestor folder). Connected external folder metadata (`source_provider`,
-- `source_external_id`, `source_status`, `save_back`) is modeled up front so
-- subsequent sync slices can attach directly without reshaping the tree.
--
-- Idempotent. A database loaded from schema.sql already has both tables.

CREATE TABLE IF NOT EXISTS org_file_nodes (
    id                 TEXT PRIMARY KEY,
    org_id             BIGINT NOT NULL,
    parent_id          TEXT,
    kind               TEXT NOT NULL CHECK (kind IN ('folder', 'file')),
    name               TEXT NOT NULL,
    source_provider    TEXT CHECK (
        source_provider IS NULL OR
        source_provider IN ('google_drive', 'dropbox', 'box', 'local_folder')
    ),
    source_external_id TEXT,
    source_status      TEXT NOT NULL DEFAULT 'connected' CHECK (source_status IN ('connected', 'lost')),
    save_back          BOOLEAN NOT NULL DEFAULT TRUE,
    admins_only        BOOLEAN NOT NULL DEFAULT FALSE,
    r2_key             TEXT,
    byte_size          BIGINT,
    content_sha256     TEXT,
    mime_type          TEXT,
    created_by         BIGINT NOT NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at         TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_org_file_nodes_org_parent
    ON org_file_nodes (org_id, parent_id)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_org_file_nodes_org_active
    ON org_file_nodes (org_id, updated_at DESC)
    WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS org_file_project_uses (
    node_id    TEXT NOT NULL,
    project_id TEXT NOT NULL,
    org_id     BIGINT NOT NULL,
    added_by   BIGINT NOT NULL,
    added_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (node_id, project_id)
);

CREATE INDEX IF NOT EXISTS idx_org_file_project_uses_org
    ON org_file_project_uses (org_id, node_id);

CREATE INDEX IF NOT EXISTS idx_org_file_project_uses_project
    ON org_file_project_uses (project_id);
