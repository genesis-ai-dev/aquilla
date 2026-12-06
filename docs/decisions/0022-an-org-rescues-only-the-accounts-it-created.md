# 0022 — An organization rescues only the accounts it created

*Decided 2026-12-04 by Ryder. Replaces the "leave this decision to Ryder" note
that stood in `auth-worker/src/routes/auth.ts` since AQU-436.*

## Context

Programme managers provision accounts for translators and coordinate their
password resets. Until now they could only invite: the translator had to sign
up alone, and a translator who lost their password and their mailbox had no
way back in. Two things were asked for: an Owner or Maintainer creates the
account for a team member, and the organization can get that member back into
it later.

A link that sets a password is the power to sign in as the account. An
organization has no claim to that power over an account somebody registered
themselves and then joined with, and an account may belong to several
organizations.

## Decision

- An org Maintainer or Owner creates an account with a username, an email and
  an org role below Owner. It has no password. The member is an org member at
  once and is mailed a single-use, 7-day link to choose one. The creator is
  never shown that first link (`auth-worker/src/routes/org-accounts.ts`).
- Both actions take the caller's own membership in the organization. Platform
  admin power does not count, elevated or not.
- The account records who made it and for which organization
  (`users.created_by_user_id`, `users.created_in_org_id`, migration
  `db/postgres/migrations/0219_org_created_accounts.sql`). An account that
  registered itself has neither and is never rescuable.
- Rescue mints a new set-password link for an account whose
  `created_in_org_id` is this organization and which is still a member of it.
  An Owner may rescue any such account; a Maintainer only the ones they
  created; nobody an account at or above their own role, and never a platform
  admin's.
- The rescue link is mailed to the account's address and also returned to the
  rescuer to hand over. It lasts 24 hours, not the first link's 7 days. It is
  returned only while the account has no standing outside the organization:
  an organization it owns or belongs to, a project, language or share-link
  grant, a team, or a Google sign-in, anywhere else
  (`auth-worker/src/services/org-account-rescue.ts`). After that it is mailed
  only, as an ordinary reset link.
- A link the rescuer was shown is checked again when it is used. If the
  account has gained standing elsewhere or left the organization since, the
  link is refused and spent. A failed check counts as a refusal.
- Redeeming the first link marks the address verified, because that link only
  ever travels by mail. Redeeming a rescue link does not.
- Minting a link changes nothing: the current password works until the link is
  used. Every rescue is written to the account's own activity log, naming who
  did it, before the link exists.

## Consequences

- An Owner can take over an account their organization created, for as long as
  it has nowhere else to be. That is the intended trust, and the activity log
  entry and the mailed copy are how the holder finds out.
- A member who joins a second organization with such an account can no longer
  be rescued by hand: only the mailed link remains, which is no more than
  "forgot password" already gives them.
- An Owner can create an account under an address that is not theirs and
  take it with a rescue link before its holder ever opens the mail. That is
  no more than registration already allows: an account's address counts for
  nothing until it is verified (`auth-worker/src/services/user-lookup.ts`),
  and a rescue link never verifies it. The rescuer's copy is kept for
  unverified accounts on purpose: a member whose mail never arrived is the
  case rescue exists for.
- Password reset must keep working on a database migration 0219 has not
  reached, so the reset route reads the link's origin apart from its claim and
  treats a missing `origin` column as "an ordinary link". Any other failed
  read refuses the reset, because the origin decides whether the rescue check
  runs.

## Not covered yet

- Changing the email of an org-created account whose address was mistyped. The
  rescuer can hand over a link, but the account keeps the wrong address.
- Rescuing an account that has an authenticator set: the reset still asks for
  its code, which the rescuer does not have.
- A list of an organization's created accounts outside the People roster, and
  re-sending the first link without minting a rescue link.
- The external Agent API has no command for either action.
