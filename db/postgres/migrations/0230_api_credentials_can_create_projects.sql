-- Migration 0230: opt-in autonomous project creation for org-scoped act tokens.
--
-- By default, `CreateProject` via the Agent API is always staged ask-mode so an
-- ordinary org-scoped act token cannot create projects unattended. When an org
-- OWNER explicitly opts a credential in (`can_create_projects = true`), that
-- org-scoped act write credential may commit `CreateProject` inside its scoped
-- org without per-project human approval clicks.
--
-- Safe default: false (every existing and newly minted token keeps ask-mode
-- CreateProject unless an org OWNER deliberately opts in).

ALTER TABLE api_credentials
  ADD COLUMN IF NOT EXISTS can_create_projects BOOLEAN NOT NULL DEFAULT false;
