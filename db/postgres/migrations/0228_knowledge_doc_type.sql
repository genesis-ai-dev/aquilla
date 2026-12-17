-- 0228_knowledge_doc_type.sql — AQU-2968: what kind of document this is.
--
-- The connector adds knowledge documents with a title and a type, so a style
-- guide can be told apart from a reference translation in the list.
--
-- Nullable with no default, so this is a metadata-only change (no table
-- rewrite, no long lock). NULL is a document uploaded without a type, which is
-- every document uploaded in the app and every one that predates this.
-- Idempotent; a database loaded from schema.sql already has the column.
--
-- Deploy order: apply before the auth worker that writes and reads the column.

ALTER TABLE knowledge_docs ADD COLUMN IF NOT EXISTS doc_type TEXT
  CHECK (doc_type IN ('style_guide', 'reference_translation', 'glossary', 'other'));
