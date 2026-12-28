# Operational Security Review — 2026-12-28

_Continues the standing series. Most recent entry: `docs/OPSEC-REVIEW-2026-12-21.md`.
New findings continue the **OPS-n** series at **OPS-66**._

_The routine fired again the same afternoon; rather than re-read these routes,
that run took the injection theme —
`docs/OPSEC-REVIEW-2026-12-28-injection.md` (OPS-68)._

**Scope for this pass: authentication & session management** — the Monday slot.

Two findings fixed, both the same shape: a failure limit that is read before a
slow hash and written after it. Seven more are reported and not changed, each
with the reason.

---

## OPS-66 — Login lockout did not hold against guesses sent together — **FIXED** [FACT]

`POST /api/v2/auth/token` (`auth-worker/src/routes/auth.ts`) counted recent
failures for the typed identifier, the caller's address and the resolved
account, then ran the scrypt compare, then wrote the failure row. Guesses that
arrive together all read the count before any of them has written to it, so
all of them were compared. The eight-failure lockout bounded a caller who sends
one guess at a time and nobody else.

**Reproduced.** Sixteen wrong passwords sent at once against one account: all
sixteen came back `401` (compared). After the fix: eight `401`, eight `429`.
The test is `login lockout holds against guesses sent together` in
`auth-worker/src/__tests__/auth-rate-limit.test.ts`.

**Fix.** Each attempt is charged to a `rate_limit_counters` row before the
hash, with `db/shared/rate-limit.ts::enforceRateLimit` (one upsert, so
concurrent callers serialize on the row), and refunded with the new
`refundRateLimit` when the password is right. The counter therefore holds
failures plus attempts in flight. Per account the limit is the existing eight.
Per address it is forty, twice the failure limit, because the charge also
covers people who are about to succeed and a room signing in together shares
one address. The older failure counts stay in place and are checked first.

**What a user sees:** nothing new. A correct password is never charged, the
limits are the ones already in force, and the limiter fails open like the
counts beside it.

**What this does not do.** The counter is a fixed window, so a caller can spend
eight at the end of one window and eight at the start of the next; the trailing
failure count has caught up by then. It does not change that anyone who knows a
username can keep that account locked with eight bad guesses per window
(reported below).

## OPS-67 — Emailed admin step-up code had the same gap — **FIXED** [FACT on the code, JUDGMENT on reachability]

`verifyEmailProof` in `auth-worker/src/routes/admin.ts` reads the ten-per-window
and twenty-per-day wrong-code counts, runs scrypt over the live codes, and only
then writes the failure. Same order as OPS-66, against a six-digit code, for a
caller already holding a platform-admin session.

**Not reproduced.** In the test harness twenty-five codes sent at once were
handled one after another and the existing cap held at ten. Nothing in the
route serializes requests, so I do not believe that carries over to production,
where each request has its own connection; I could not show it either way.

**Fix.** Every verify attempt is charged to an atomic counter before the
compare, ten per window, the same way `routes/admin-totp.ts` already counts
authenticator attempts. It fails closed. The test
`holds the cap before the failures have been written` removes the failure rows
to stand in for a burst and checks the attempt is still refused; it fails
without the fix.

---

## Reported, not changed

1. **Dev and production share signing keys (V7 / SEC-1, already open).** The
   comment in `auth-worker/wrangler.toml` says so on purpose. Read together
   with two other facts — dev skips the admin step-up
   (`auth-worker/src/middleware/platform-admin.ts`) and dev's database is a
   copy of production — a sync token minted on dev for a platform admin would
   verify on production's sync-worker without the step-up production requires.
   **[JUDGMENT: inferred from the code, not tested, and it depends on the
   secrets still being equal.]** The fix is separate keys per environment or an
   environment claim in both tokens, which is a deploy change with a migration
   window. Needs a person.
2. **The account authenticator is not asked for at sign-in.** `/auth/token` and
   the linked-Google exchange never call `securityFactor`; the factor gates
   settings, password reset, Google linking and admin. A password alone yields
   a session that can mint an Agent API token. Asking at sign-in is new
   friction and a product decision.
3. **Unmigrated legacy accounts answer differently at login.** A duplicate
   identifier returns `409` and an unsupported hash `503` before any password
   check (`auth-worker/src/services/legacy-user-migration.ts`), and a wrong
   password on a legacy account costs one hash more than an unknown user.
   After OPS-66 these paths are at least charged to the address counter.
4. **Thirty bad Agent API tokens from one address refuse valid ones too**
   (`db/shared/api-credentials.ts`). On shared egress one broken client can
   lock out the rest for the window.
5. **Some agent credentials never expire.** Device-flow tokens are inserted
   with no expiry (`auth-worker/src/routes/agent-connect.ts`) and a personal
   token defaults to none (`auth-worker/src/routes/credentials.ts`). MCP OAuth
   tokens get ninety days.
6. **An un-elevated platform admin can revoke any user's token**
   (`auth-worker/src/routes/credentials.ts` uses `isPlatformAdmin`, not the
   elevation check). Low: it only takes access away.
7. **Throttles key on the raw address.** No IPv6 /64 grouping, so an IPv6
   caller can rotate addresses under every per-address limit; the per-account
   limits are what hold.

Checked and found sound this pass: Google sign-in (state, nonce, PKCE, audience
and issuer pinned), reset and verification tokens (hashed, single use), JWT
verification (algorithm pinned, missing secret rejects), every shared-secret
comparison between workers (constant time, unset secret refuses), and the
local-only seed and reset routes (404 unless `WRANGLER_LOCAL`).
