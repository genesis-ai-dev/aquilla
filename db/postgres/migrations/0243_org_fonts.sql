-- Migration 0243: the organization font library.
--
-- A publisher uploads its licensed font files once; the paged InDesign preview
-- sets text in them (docs/decisions/0024-idml-pages-are-composed-in-the-browser.md).
-- One row per face. The bytes live in R2 under `org-fonts/<org_id>/<id>` and
-- are read only through auth-worker/src/routes/org-fonts.ts, after an org or
-- project role check — never by a public URL, and never copied into an export.
--
-- `postscript_name` is what a file's own font list names a face by, so it is
-- the identity: uploading the same face again replaces the row's file.
--
-- Idempotent. A database loaded from schema.sql already has the table.

CREATE TABLE IF NOT EXISTS org_fonts (
    id              TEXT PRIMARY KEY,
    org_id          BIGINT NOT NULL,
    postscript_name TEXT NOT NULL,
    family          TEXT NOT NULL,
    style           TEXT NOT NULL,
    r2_key          TEXT NOT NULL,
    content_sha256  TEXT NOT NULL,
    byte_size       BIGINT NOT NULL,
    uploaded_by     BIGINT NOT NULL,
    uploaded_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_org_fonts_org_postscript
    ON org_fonts (org_id, lower(postscript_name));
