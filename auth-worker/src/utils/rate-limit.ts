// [Pen test] Auth & session mgmt (2026-07-20): throttling for the two
// unauthenticated auth endpoints that had none — POST /api/v2/auth/token
// (credential stuffing / password guessing) and POST
// /api/v2/auth/password-reset/request (email bombing a victim's inbox).
//
// Backed by auth_rate_limit_events (migration 0066) rather than a Cloudflare
// KV/DO binding: no new infra binding to provision across four wrangler
// environments, and the counts only need to be roughly right (a sliding
// window over a handful of minutes), which a plain indexed COUNT(*) handles
// fine at this traffic level. Revisit with a Durable Object or Cloudflare
// Rate Limiting rule if login volume ever makes the DB round-trip a problem.
//
// These throttles deliberately did NOT move to the atomic counter AQU-1843 gave
// the shared limiter (db/shared/rate-limit.ts): they count FAILURES only, which
// needs the per-attempt rows this log keeps, and none of them spends money, so
// a near-miss under concurrency costs an extra password guess rather than an
// extra vendor call. Their rows are now pruned on the cron (see
// pruneAuthRateLimitEvents below) instead of opportunistically.

const WINDOW_MINUTES = 15

// Failed logins allowed per identifier (lowercased username/email) and per
// IP inside the window before POST /token starts rejecting with 429. Wide
// enough that a real user fat-fingering their password repeatedly never
// hits it; tight enough to blunt automated guessing.
export const LOGIN_MAX_FAILURES_PER_IDENTIFIER = 8
export const LOGIN_MAX_FAILURES_PER_IP = 20

// [Pen test] Auth & session (2026-12-28). The failure counts above are read
// before the password hash and written after it, so guesses sent together all
// read the same count and were all compared: the lockout bounded a patient
// attacker and nothing else. POST /token now also charges each attempt to a
// `rate_limit_counters` row (db/shared/rate-limit.ts, one atomic upsert)
// BEFORE the hash and refunds it when the password is right, so the counter
// holds failures plus attempts in flight. Per account the limit is the same
// eight. Per address it is doubled, because the charge also covers people who
// are about to succeed and a room signing in together shares one address.
export const LOGIN_GUESS_KIND = "login_guess"
export const LOGIN_MAX_GUESSES_IN_FLIGHT_PER_IP = LOGIN_MAX_FAILURES_PER_IP * 2

// Reset-request emails allowed per target address inside the window before
// POST /password-reset/request stops actually sending (it still returns the
// same 200 either way — see routes/auth.ts — so the throttle itself isn't
// observable to a caller probing for it).
export const RESET_REQUEST_MAX_PER_IDENTIFIER = 3

// Public "book a call" contact-form submissions allowed per IP inside the
// window before POST /api/v2/contact/book-call rejects with 429 — the endpoint
// is unauthenticated and sends email, so without this it's an inbox-bombing
// primitive (see routes/contact.ts).
export const CONTACT_MAX_PER_IP = 5

// In-app feedback sends per authenticated user inside the window
// (routes/feedback.ts). The endpoint requires a session, so this is inbox
// protection rather than an anti-bot control: high enough that a user filing
// several reports during a bad session is never blocked, low enough that a
// stuck retry loop or a compromised account can't bomb CONTACT_EMAIL.
export const FEEDBACK_MAX_PER_USER = 10

// [Pen test] Auth & session mgmt (2026-07-27): POST /api/v2/admin/elevation/verify
// had no attempt limiting at all — a caller already holding a valid (e.g.
// stolen) platform-admin JWT could brute-force the 6-digit step-up code with
// unlimited guesses inside its 10-minute lifetime. Scoped per-user (only an
// ADMIN_EMAILS-allowlisted account can reach this route in the first place),
// counting failures only so a legitimate admin retyping a code never locks
// themselves out.
export const ADMIN_ELEVATION_VERIFY_MAX_FAILURES = 10
// [Pen test] Auth & session (2026-12-28): the same count-then-record gap as
// login, against a six-digit code. Every verify attempt is now also charged to
// an atomic counter before the code is compared (as routes/admin-totp.ts
// always did for the authenticator), same ten per window.
export const ADMIN_ELEVATION_VERIFY_ATTEMPT_KIND = "admin_elevation_verify_attempt"

// [Pen test] Auth & session mgmt (2026-07-27): POST /api/v2/auth/register had
// no throttle at all — scriptable account-creation flooding and, combined
// with the 409 "User already exists" response, a fast email/username
// enumeration oracle. Scoped per-IP rather than per-identifier (the whole
// point of the abuse is trying many identifiers), wide enough that a shared
// office/campus IP signing up several real accounts never trips it.
export const REGISTER_MAX_PER_IP = 15

// [Pen test] Auth & session mgmt (2026-08-10): POST /password-reset/verify
// and /password-reset/reset were the only two auth endpoints with no attempt
// limiting at all (every sibling in this file — login, register, reset
// *request*, admin elevation verify — already has one). The 122-bit UUIDv4
// token makes brute force infeasible regardless, but this closes the gap for
// consistency and as defense-in-depth against a future weaker token format.
// Scoped per-username, counting failures only, so a legitimate user retrying
// a stale/mistyped link a few times never gets locked out.
// (2026-12-07: the lock refuses WRONG links only. A username is not a secret,
// so a lock that also refused the right link let anyone keep an account's
// owner from resetting its password; see routes/auth.ts refuseResetAttempt.)
export const PASSWORD_RESET_ATTEMPT_MAX_FAILURES = 10

// [Pen test] API security & data exposure (2026-08-13): POST /api/v2/credentials
// (PAT minting) had no attempt limiting, unlike every other credential-issuing
// route in this file. An authenticated caller (e.g. one riding a stolen but
// still-live session JWT) could mint unbounded long-lived API tokens as a
// persistence mechanism, or simply flood api_credentials. Scoped per-user
// (unlike register/contact, minting requires an authenticated session already
// tied to a user id) and counts every attempt, not just failures — there's no
// "wrong password" state here, just successful mints. Wide enough that a real
// user provisioning several tokens for different tools in one sitting never
// hits it.
export const CREDENTIAL_MINT_MAX_PER_USER = 10

// [Pen test] Auth & session mgmt (2026-08-31): POST /api/v2/access-links/:token/redeem
// is the only credential-verification endpoint in this file with no per-IP
// throttle — every sibling (login, admin elevation, password reset) pairs its
// per-resource lockout with an IP-scoped one so a caller can't dodge a
// single-token/single-identifier lockout by spreading guesses across many
// leaked tokens or many stolen-but-locked links from one source. The 128-bit
// token makes guessing a *token* infeasible regardless; this closes the gap
// for a caller who already holds several real tokens (e.g. a leaked
// distribution list) and is guessing PINs across them. Counts every terminal
// outcome (unknown/revoked/expired/locked/wrong-PIN alike), not just wrong
// PINs, so token-enumeration attempts count too. Wide enough that a real user
// mistyping a PIN a couple of times, or several teammates redeeming distinct
// links from a shared office/campus IP, never trips it.
export const ACCESS_LINK_REDEEM_MAX_PER_IP = 30

// AQU-2636: POST /api/v2/auth/me/resend-verification mints a fresh
// email-verification link and mails it. The route is authenticated and always
// sends to the caller's OWN stored address, so this is inbox protection (and a
// bound on token churn), not an anti-enumeration control — a signed-in user
// leaning on the button cannot bomb their own mailbox, and a compromised
// session cannot use it as a mail relay. Counts every send, not just failures:
// there is no failure state here, just mails that went out. Three inside the
// 15-minute window is enough for a real user whose first mail landed in spam.
export const VERIFY_RESEND_MAX_PER_USER = 3

export type RateLimitKind =
  | "social_login"
  | "social_link"
  | "login"
  | "password_reset_request"
  | "password_reset_attempt"
  | "contact"
  | "admin_elevation_verify"
  | "register"
  | "credential_mint"
  | "agent_authorize"
  | "agent_code"
  | "agent_decision"
  | "mcp_oauth_request"
  | "mcp_oauth_decision"
  | "access_link_redeem"
  | "feedback"
  | "tool_web_fetch"
  | "email_verification_resend"
  | "email_change_confirm"
  | "email_change_destination"
  | "org_account_create"
  | "org_account_rescue"
  | "second_factor_code"

// [Pen test] Auth & session (2026-11-30). The email-change code is six digits
// and each request allows five guesses, but a new request reset the guesses
// and five requests fit in a window: 25 guesses per 15 minutes, for as long as
// the caller liked, toward a VERIFIED address they do not hold. These two caps
// are over 24 hours (the events table keeps a day), so they bound the long run
// rather than the burst.
//  - wrong codes per account: three full rounds of five, which someone
//    mistyping their own code does not reach;
//  - change emails per destination address, across all accounts: also what
//    stops the route being used to flood a stranger's inbox.
export const EMAIL_CHANGE_DAY_MINUTES = 24 * 60
export const EMAIL_CHANGE_MAX_WRONG_CODES_PER_DAY = 15
export const EMAIL_CHANGE_MAX_SENDS_PER_DESTINATION_PER_DAY = 6

// [Pen test] Auth & session (2026-12-07). The six-digit second factors had a
// burst limit and nothing behind it. The authenticator gates (account settings
// in lib/account-security.ts, platform-admin step-up in routes/admin-totp.ts)
// allow ten attempts per five minutes and accept three time steps, so a
// session that is not its owner's could try 2,880 codes a day at 3 in a
// million each: about 0.9% a day, better than even over the 90 days a session
// can live. The emailed admin code (routes/admin.ts) allowed 960 a day. A
// day-long count of WRONG codes bounds the long run: twenty a day is under one
// chance in ten thousand, and nobody reading codes off their own phone gets
// twenty wrong. Recovery codes are 128-bit and are not counted or refused, so
// the owner of a spent account still has a way in.
export const SECOND_FACTOR_DAY_MINUTES = 24 * 60
export const SECOND_FACTOR_MAX_WRONG_CODES_PER_DAY = 20

/** One bucket per gate and account: the three gates guard different things. */
export function secondFactorIdentifier(
  gate: "account" | "admin-totp" | "admin-email",
  scope: string,
  userId: string | number,
): string {
  return `factor:${gate}:${scope}:${userId}`
}

/** True once the account has spent the day's wrong codes at this gate. */
export async function secondFactorGuessesSpent(db: AquillaDb, identifier: string): Promise<boolean> {
  const wrong = await countRecentEvents(db, "second_factor_code", identifier, {
    onlyFailures: true, windowMinutes: SECOND_FACTOR_DAY_MINUTES,
  })
  return wrong >= SECOND_FACTOR_MAX_WRONG_CODES_PER_DAY
}

export function recordWrongSecondFactorCode(db: AquillaDb, identifier: string): Promise<void> {
  return recordAuthEvent(db, "second_factor_code", identifier, false)
}

/**
 * Keep `auth_rate_limit_events` bounded.
 *
 * AQU-1843: this used to fire on a random 2% of calls, because there was no
 * scheduled job to hang it off. There is one now — the auth-worker 5-minute
 * cron (index.ts `scheduled`) — so the DELETE runs there instead of on an
 * unlucky user's login, the same move `pruneExpiredRevokedTokens` made.
 * Non-throwing: hygiene must never fail the cron.
 */
export async function pruneAuthRateLimitEvents(db: AquillaDb): Promise<void> {
  try {
    await db
      .prepare("DELETE FROM auth_rate_limit_events WHERE created_at < now() - interval '1 day'")
      .bind()
      .run()
  } catch (err) {
    console.warn("[rate-limit] prune failed (non-fatal):", err)
  }
}

function scopedIdentifier(prefix: "user" | "ip", value: string): string {
  return `${prefix}:${value.trim().toLowerCase()}`
}

export function loginIdentifier(usernameOrEmail: string): string {
  return scopedIdentifier("user", usernameOrEmail)
}

export function ipIdentifier(ip: string): string {
  return scopedIdentifier("ip", ip)
}

export function userIdentifier(userId: string | number): string {
  return scopedIdentifier("user", String(userId))
}

/** Best-effort: a logging failure must never block the auth flow it's throttling. */
export async function recordAuthEvent(
  db: AquillaDb,
  kind: RateLimitKind,
  identifier: string,
  success: boolean,
): Promise<void> {
  try {
    await db
      .prepare(
        "INSERT INTO auth_rate_limit_events (kind, identifier, success) VALUES (?, ?, ?)",
      )
      .bind(kind, identifier, success ? 1 : 0)
      .run()
  } catch (err) {
    console.warn("[rate-limit] record failed (non-fatal):", err)
  }
}

/**
 * Count events in the trailing window. `onlyFailures` narrows to
 * success=0 rows — used for login lockout, where successful attempts
 * shouldn't count against the caller. Reset-request throttling counts every
 * request regardless of outcome (there's no failure state to distinguish).
 */
export async function countRecentEvents(
  db: AquillaDb,
  kind: RateLimitKind,
  identifier: string,
  opts: { onlyFailures: boolean; windowMinutes?: number },
): Promise<number> {
  // An integer of minutes, at most the day the prune keeps (see
  // pruneAuthRateLimitEvents). Interpolated, so never caller-supplied text.
  const minutes = Math.min(24 * 60, Math.max(1, Math.trunc(opts.windowMinutes ?? WINDOW_MINUTES)))
  try {
    const row = await db
      .prepare(
        `SELECT COUNT(*)::int AS n FROM auth_rate_limit_events
         WHERE kind = ? AND identifier = ?
           AND created_at > now() - interval '${minutes} minutes'
           ${opts.onlyFailures ? "AND success = 0" : ""}`,
      )
      .bind(kind, identifier)
      .first<{ n: number }>()
    return row?.n ?? 0
  } catch (err) {
    // Fail open: a throttling-infrastructure error must not lock everyone out.
    console.warn("[rate-limit] count failed, failing open:", err)
    return 0
  }
}
