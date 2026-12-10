-- Migration 0219: accounts an organization creates for its people, and the
-- rescue that goes with them.
--
-- An org Maintainer or Owner can create an account for a team member
-- (POST /api/v2/orgs/:orgId/accounts, auth-worker routes/org-accounts.ts).
-- The account starts with no password: the member sets one from a link mailed
-- to them. `users.created_by_user_id` and `users.created_in_org_id` record who
-- made the account and for which organization. They are what later lets that
-- organization's owner, or the creator, mint a new set-password link for it
-- (POST /api/v2/orgs/:orgId/accounts/:userId/rescue). An account that
-- registered itself has both NULL and can never be rescued this way.
--
-- `password_reset_tokens.origin` says how the link reached its holder:
--   NULL             the public "forgot password" request (mailed)
--   'account_setup'  the first link of an org-created account (mailed only)
--   'rescue'         a rescue link, which the rescuer may also copy
-- Redeeming an 'account_setup' link proves the mailbox, so it also stamps
-- users.email_verified_at. A 'rescue' link may have been handed over outside
-- email, so it proves nothing about the mailbox.
--
-- All three columns are nullable with no default, so adding them rewrites no
-- rows. Apply BEFORE deploying the auth-worker that names them.

ALTER TABLE users ADD COLUMN IF NOT EXISTS created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS created_in_org_id BIGINT;
ALTER TABLE password_reset_tokens ADD COLUMN IF NOT EXISTS origin TEXT;
