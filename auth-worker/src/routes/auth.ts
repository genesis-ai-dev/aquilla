import { accountMutation } from "../lib/account-mutation"
import { requireSettingsProof, deployment, securityFactor, consumeFactor, noteWrongFactorCode, securityAttempt } from "../lib/account-security"
import { ANALYTICS_CONSENT_KEY, ANALYTICS_DISCLOSURE_VERSION, parseAnalyticsDecision } from "../../../shared/analytics-consent"
// Auth routes ported from frontier-server/cloudflare/src/routes/auth.ts.
//
// All routes are mounted under `/api/v2/auth/*` by src/index.ts so the
// frontend can target aquilla-identity by flipping VITE_AUTH_BASE without
// touching the rest of the request shape.
//
// Neon is authoritative. AQU-713 adds a one-way, read-only bridge for a legacy
// identity only when no case-insensitive Neon identity exists.

import { Hono, type Context } from "hono"
import { zValidator } from "@hono/zod-validator"
import { z } from "zod"
import type {
  AuthHonoEnv,
} from "../middleware/auth"
import { authMiddleware } from "../middleware/auth"
import { JWTService, SessionInvalidatedError, isPastHalfLife } from "../auth/jwt"
import { sendPasswordResetConfirmation, sendPasswordResetEmail, sendVerificationEmail, sendWelcomeEmail } from "../services/email"
import {
  absorbPasswordVerificationCost,
  hashPasswordWerkzeugScrypt,
  verifyPassword,
} from "../utils/password"
// Same SHA-256 primitive the Agent-API PATs are stored under
// (db/shared/api-credentials.ts). Reused deliberately: password-reset and
// email-verification tokens are bearer credentials of the same kind and had
// no reason to be the only ones kept in plaintext at rest.
import { sha256Hex } from "../../../db/shared/api-credentials"
import { enforceRateLimit, refundRateLimit } from "../../../db/shared/rate-limit"
import { passwordResetReturnTo } from "../../../shared/password-reset-return-to"
import {
  countRecentEvents,
  ipIdentifier,
  loginIdentifier,
  LOGIN_GUESS_KIND,
  LOGIN_MAX_FAILURES_PER_IDENTIFIER,
  LOGIN_MAX_FAILURES_PER_IP,
  LOGIN_MAX_GUESSES_IN_FLIGHT_PER_IP,
  PASSWORD_RESET_ATTEMPT_MAX_FAILURES,
  recordAuthEvent,
  REGISTER_MAX_PER_IP,
  RESET_REQUEST_MAX_PER_IDENTIFIER,
  userIdentifier,
  VERIFY_RESEND_MAX_PER_USER,
} from "../utils/rate-limit"
import { revokeSessionFamily, revokeToken } from "../utils/token-revocation"
import { parseAdminEmails } from "../middleware/platform-admin"
import {
  checkDevAccess,
  DEV_ACCESS_RESTRICTED,
  devAccessRestrictedMessage,
} from "../services/dev-access"
import { evictUserSessions } from "../lib/session-cache"
import { withPostResponseDb } from "../lib/post-response-db"
import { rescueLinkStillAllowed } from "../services/org-account-rescue"
import {
  LegacyUserMigrationError,
  migrateLegacyUserCandidate,
  migrateLegacyUserForLogin,
  verifyLegacyUserForLogin,
  type LegacyMigrationRuntime,
} from "../services/legacy-user-migration"
import {
  hasLegacyIdentityCollision,
  type FrontierD1Config,
} from "../services/frontier-d1"

/** Append to activity_logs. Best-effort: a logging failure is swallowed so it
 *  never fails the caller's request; awaited (not fire-and-forget) so the
 *  audit trail is durable rather than racing an early Worker termination. */
async function logActivity(
  db: AquillaDb,
  userId: number,
  activityType: string,
  description: string,
): Promise<void> {
  try {
    await db
      .prepare(
        "INSERT INTO activity_logs (user_id, activity_type, description) VALUES (?, ?, ?)",
      )
      .bind(userId, activityType, description)
      .run()
  } catch (err) {
    console.warn("[activity-log] insert failed (non-fatal):", err)
  }
}

/** CF-Connecting-IP is set by Cloudflare at the edge and not client-settable. */
function clientIp(c: { req: { header(name: string): string | undefined } }): string {
  return c.req.header("CF-Connecting-IP") || "unknown"
}

const auth = new Hono<AuthHonoEnv>()

const MAX_PASSWORD_LENGTH = 1024

// [Pen test] Auth & session mgmt (2026-11-09): usernames were free-form, so a
// new account could carry zero-width / bidi-override / control characters.
// Those render identically to a real collaborator's name in presence, @mentions
// and "<inviter> invited you" emails (and `LOWER()` uniqueness treats "admin"
// and "admin\u200b" as different accounts). Reject Unicode control/format/
// separator code points other than the plain space and surrounding whitespace
// — ordinary names (including non-Latin scripts and inner spaces) are untouched,
// and the signup form already trims.
const INVISIBLE_USERNAME_CHARS = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/u
export function isAcceptableUsername(value: string): boolean {
  return value === value.trim() && !INVISIBLE_USERNAME_CHARS.test(value)
}

const registerSchema = z.object({
  username: z.string().min(3).max(50).refine(isAcceptableUsername, {
    message: "Username contains invisible or control characters",
  }),
  email: z.string().email(),
  // Upper bound caps scrypt/bcrypt CPU cost from absurdly long inputs.
  password: z.string().min(8).max(MAX_PASSWORD_LENGTH),
})

const loginSchema = z.object({
  // Can be username or email.
  username: z.string().max(320),
  password: z.string().max(MAX_PASSWORD_LENGTH),
  // Opt-in web handshake: establish valid D1 credentials before telling the
  // browser that the continuation will contact GitLab. Other API clients keep
  // the original one-request login behavior.
  migration_handshake: z.boolean().optional(),
  continue_migration: z.boolean().optional(),
})

const passwordResetRequestSchema = z.object({
  email: z.string().email(),
  return_to: z.string().max(512).optional(),
})

const passwordResetSchema = z.object({
  token: z.string(),
  username: z.string(),
  new_password: z.string().min(8).max(MAX_PASSWORD_LENGTH),
  factor_code: z.string().max(64).optional(),
  recovery: z.boolean().optional(),
})

const verifyResetTokenSchema = z.object({
  token: z.string(),
  username: z.string(),
})

interface ExistingUserCheck {
  id: number
}

interface ResetTokenRow {
  expires_at: string
}

export function legacyD1Config(
  env: AuthHonoEnv["Bindings"],
): FrontierD1Config | null {
  if (String(env.LEGACY_USER_MIGRATION_ENABLED).toLowerCase() !== "true") {
    return null
  }
  const accountId = env.FRONTIER_D1_ACCOUNT_ID?.trim()
  const databaseId = env.FRONTIER_D1_DATABASE_ID?.trim()
  const apiToken = env.FRONTIER_D1_API_TOKEN?.trim()
  if (!accountId || !databaseId || !apiToken) {
    throw new LegacyUserMigrationError(
      "dependency",
      "legacy identity protection is enabled but D1 is not fully configured",
    )
  }
  return {
    accountId,
    databaseId,
    apiToken,
    apiBaseUrl: env.FRONTIER_D1_API_BASE_URL?.trim() || undefined,
  }
}

export function legacyMigrationRuntime(env: AuthHonoEnv["Bindings"]): LegacyMigrationRuntime | null {
  const d1 = legacyD1Config(env)
  if (!d1) return null

  const gitlabUrl = env.GITLAB_URL?.trim().replace(/\/+$/, "")
  const gitlabToken = env.GITLAB_ADMIN_TOKEN?.trim()
  if (!gitlabUrl || !gitlabToken) {
    throw new LegacyUserMigrationError(
      "dependency",
      "legacy user migration is enabled but GitLab is not fully configured",
    )
  }
  return {
    d1,
    gitlab: { gitlabUrl, gitlabToken, accessToken: "" },
  }
}

/** AQU-2469: the sign-in / sign-up answer for an account dev does not admit.
 *  `detail` as well as `error`, because the SPA's sign-up path reads `detail`. */
export function devAccessRefusal(
  c: Context<AuthHonoEnv>,
  reason: "not_listed" | "unavailable",
): Response {
  if (reason === "unavailable") {
    const message = "Unable to check dev access right now. Please retry."
    return c.json({ error: message, detail: message, code: DEV_ACCESS_RESTRICTED }, 503)
  }
  return c.json(
    { error: devAccessRestrictedMessage(c.env), detail: devAccessRestrictedMessage(c.env), code: DEV_ACCESS_RESTRICTED },
    403,
  )
}

auth.post("/register", zValidator("json", registerSchema), async (c) => {
  const { username, email, password } = c.req.valid("json")

  try {
    if (!c.env.SECRET_KEY || !c.env.ALGORITHM) {
      return c.json(
        {
          detail:
            "Authentication is not configured (missing SECRET_KEY/ALGORITHM for JWT signing)",
          error: "Registration failed",
        },
        503,
      )
    }

    // [Pen test] Auth & session mgmt (2026-07-27): unthrottled, so a scripted
    // caller could flood account creation or use the 409 "User already
    // exists" response as a fast per-IP enumeration oracle across many
    // guessed emails/usernames. Recorded regardless of outcome (like
    // password-reset-request) and checked before the DB uniqueness lookup.
    const ipIdent = ipIdentifier(clientIp(c))
    const recentRegistrations = await countRecentEvents(
      c.env.AQUILLA_PG,
      "register",
      ipIdent,
      { onlyFailures: false },
    )
    if (recentRegistrations >= REGISTER_MAX_PER_IP) {
      return c.json(
        { detail: "Too many registration attempts. Please try again later.", error: "Too many attempts" },
        429,
      )
    }
    await recordAuthEvent(c.env.AQUILLA_PG, "register", ipIdent, true)

    // [Pen test] Infra (2026-10-16): on non-production deploys (PR previews)
    // the ADMIN_EMAILS bootstrap names a fixture account, and the admin
    // step-up code is returned inline (`devCode`). If that fixture row is
    // missing (e.g. after the nightly dev-branch restore) anyone could
    // self-register the address and become platform admin. Refuse to mint
    // public accounts for allowlisted addresses; same 409 shape as a duplicate.
    if (c.env.ENVIRONMENT !== "production") {
      const reserved = parseAdminEmails(c.env)
      if (reserved.has(email.trim().toLowerCase()) || reserved.has(username.trim().toLowerCase())) {
        return c.json({ detail: "User already exists", error: "Registration failed" }, 409)
      }
    }

    // [Pen test] Auth & session (2026-11-16): the same refusal for the
    // `platform_admins` TABLE, in every environment. Admin identity is by
    // email, a row may be added before its owner signs up
    // (docs/DEPLOYMENT-ENVIRONMENTS.md), and this route proves nothing about
    // who holds the mailbox — so whoever registered a pre-provisioned address
    // first became that platform admin. The emailed step-up code was the only
    // thing in the way, and it is off on dev (AQU-2470), where the access list
    // below also waves every admin email through (AQU-2469). The owner signs
    // up with Google, which proves the mailbox, or is added to the table after
    // registering. Read directly rather than through isPlatformAdminEmail,
    // which answers "not an admin" when the read fails: here a failed read
    // must refuse (it throws into the 500 below), not admit.
    const adminIdentity = await c.env.AQUILLA_PG.prepare(
      "SELECT 1 AS ok FROM platform_admins WHERE email = LOWER(?) OR email = LOWER(?)",
    )
      .bind(email.trim(), username.trim())
      .first<{ ok: number }>()
    if (adminIdentity) {
      return c.json({ detail: "User already exists", error: "Registration failed" }, 409)
    }

    // AQU-2469: on dev, only listed emails may create an account. Without
    // this the account would be created and then refused on its first request.
    const devAccess = await checkDevAccess(c.env, email)
    if (!devAccess.allowed) {
      return devAccessRefusal(c, devAccess.reason)
    }

    // Uniqueness is case-insensitive (AQU-340): reject `ryan` when `Ryan`
    // already exists so we never mint case-twin accounts that then collide in
    // lookups/@mentions/audit trails. The row still stores the exact casing the
    // user typed (see INSERT below) — case-insensitive functionally, but the
    // chosen casing is preserved for display. Email is likewise compared
    // case-insensitively (it is the closest sibling identifier).
    const existingUser = await c.env.AQUILLA_PG.prepare(
      // [Pen test] Also reject a username equal to someone's email (and an
      // email equal to someone's username): login resolves username before
      // email, so a username of "victim@example.com" would shadow the
      // victim's email login (DoS / identity confusion).
      "SELECT id FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?) OR LOWER(email) = LOWER(?) OR LOWER(username) = LOWER(?)",
    )
      .bind(username, email, username, email)
      .first<ExistingUserCheck>()
    if (existingUser) {
      return c.json(
        { detail: "User already exists", error: "User already exists" },
        409,
      )
    }

    // AQU-713: while the one-way identity bridge is enabled, D1 remains the
    // authority for legacy identity reservations. Reject either a legacy
    // username or legacy email before hashing or inserting anything into the
    // Neon users table. The response deliberately matches the Neon duplicate
    // response so callers cannot distinguish which datastore owns the identity.
    try {
      const d1 = legacyD1Config(c.env)
      if (d1 && await hasLegacyIdentityCollision(d1, username, email)) {
        return c.json(
          { detail: "User already exists", error: "User already exists" },
          409,
        )
      }
    } catch {
      // Fail closed: creating an identity while the legacy reservation source
      // is unavailable could permanently shadow a user awaiting JIT migration.
      // Keep logs free of submitted identifiers, credentials, and raw errors.
      console.error(
        "[legacy-user-migration] registration identity check unavailable",
      )
      return c.json(
        {
          detail: "Registration is temporarily unavailable. Please try again.",
          error: "Registration temporarily unavailable",
        },
        503,
      )
    }

    const passwordHash = await hashPasswordWerkzeugScrypt(password)

    const result = await c.env.AQUILLA_PG.prepare(
      `INSERT INTO users (username, email, password_hash)
       VALUES (?, ?, ?) RETURNING id`,
    )
      .bind(username, email, passwordHash)
      .first<{ id: number }>()
    if (!result) {
      throw new Error("Failed to create user in database")
    }

    // Mint a soft email-verification token and fold the verify link into the
    // welcome email. Best-effort: a failure here must never break registration.
    let verifyUrl: string | undefined
    try {
      const created = await c.env.AQUILLA_PG.prepare(
        "SELECT id FROM users WHERE username = ?",
      )
        .bind(username)
        .first<{ id: number }>()
      if (created) {
        verifyUrl = await mintVerificationLink(
          c.env.AQUILLA_PG,
          created.id,
          c.env.BASE_URL || "https://aquilla.app",
          { replaceExisting: false },
        )
        await logActivity(c.env.AQUILLA_PG, created.id, "register", "Account created")
      }
    } catch (err) {
      console.warn("[verify] failed to mint verification token:", err)
    }

    // Best-effort welcome email (now carrying the verify link). sendWelcomeEmail
    // no-ops without the EMAIL binding and swallows its own errors, so this can
    // never fail or delay registration. waitUntil keeps a slow send off the
    // response path in prod; the test harness has no ExecutionContext (the
    // getter throws), so we let the promise settle on its own there.
    const welcomePromise = sendWelcomeEmail(c.env, email, username, verifyUrl)
    try {
      c.executionCtx.waitUntil(welcomePromise)
    } catch {
      void welcomePromise
    }

    const jwtService = new JWTService(c.env)
    const accessToken = await jwtService.createAccessToken(username, undefined, result.id)
    return c.json({
      access_token: accessToken,
      token_type: "bearer",
    })
  } catch (error) {
    console.error("Registration error:", error)
    const msg = error instanceof Error ? error.message : String(error)

    if (
      msg.includes("UNIQUE constraint failed: users.username") ||
      msg.includes("UNIQUE constraint failed: users.email") ||
      msg.includes("duplicate key value violates unique constraint") ||
      msg.includes("User already exists")
    ) {
      return c.json(
        { detail: "User already exists", error: "User already exists" },
        409,
      )
    }
    // SEC-11: this branch used to echo `msg` verbatim, in every environment.
    // Any internal failure whose message merely CONTAINED "409" — a Postgres
    // error string, an upstream URL, a constraint name — was reflected to an
    // unauthenticated caller. The status code is the useful part; the text is
    // already in the log line above.
    if (msg.includes("409")) {
      return c.json(
        { detail: "User already exists", error: "User already exists" },
        409,
      )
    }

    return c.json(
      { detail: "Registration failed", error: "Registration failed" },
      500,
    )
  }
})

// Login. Supports both JSON and form-encoded bodies so OAuth2-shaped clients
// keep working — matches the legacy frontier-server.
auth.post("/token", async (c) => {
  const contentType = c.req.header("content-type") || ""
  let body: {
    username?: string
    password?: string
    migration_handshake?: boolean
    continue_migration?: boolean
  } = {}

  try {
    if (contentType.includes("application/json")) {
      body = (await c.req.json()) as typeof body
    } else if (
      contentType.includes("application/x-www-form-urlencoded") ||
      contentType.includes("multipart/form-data")
    ) {
      const parsed = await c.req.parseBody()
      body = {
        username:
          typeof parsed.username === "string" ? parsed.username : undefined,
        password:
          typeof parsed.password === "string" ? parsed.password : undefined,
      }
    } else {
      body = (await c.req.json()) as typeof body
    }
  } catch {
    // Validation below returns 400 on missing fields.
  }

  const validated = loginSchema.safeParse(body)
  if (!validated.success) {
    return c.json({ error: "Invalid request body" }, 400)
  }
  const {
    username,
    password,
    migration_handshake: migrationHandshake,
    continue_migration: continueMigration,
  } = validated.data
  const identifier = loginIdentifier(username)
  const ipIdent = ipIdentifier(clientIp(c))

  try {
    if (!c.env.SECRET_KEY || !c.env.ALGORITHM) {
      return c.json(
        {
          error:
            "Authentication is not configured (missing SECRET_KEY/ALGORITHM for JWT signing)",
        },
        503,
      )
    }

    // [Pen test] Auth & session mgmt (2026-07-20): neither this endpoint nor
    // /register nor /password-reset/request had any attempt limiting —
    // credential stuffing / password guessing could run unthrottled. Check
    // BEFORE touching the DB for the user lookup so a locked-out caller can't
    // still use this endpoint as a username-enumeration oracle via timing.
    const [identifierFailures, ipFailures] = await Promise.all([
      countRecentEvents(c.env.AQUILLA_PG, "login", identifier, { onlyFailures: true }),
      countRecentEvents(c.env.AQUILLA_PG, "login", ipIdent, { onlyFailures: true }),
    ])
    if (
      identifierFailures >= LOGIN_MAX_FAILURES_PER_IDENTIFIER ||
      ipFailures >= LOGIN_MAX_FAILURES_PER_IP
    ) {
      return c.json(
        { error: "Too many login attempts. Please try again later." },
        429,
      )
    }

    // [Pen test] Auth & session (2026-12-28): the counts above are read here
    // and the failure is written only after the password hash, so guesses sent
    // together all saw the same count and were all compared. Charge the
    // attempt first, in one atomic statement, and refund it on success (see
    // LOGIN_GUESS_KIND). Fails open like the counts above: a limiter outage
    // must not lock everyone out of signing in.
    const guessCharges: string[] = []
    const chargeGuess = async (ident: string, limit: number): Promise<boolean> => {
      const decision = await enforceRateLimit(c.env.AQUILLA_PG, {
        kind: LOGIN_GUESS_KIND,
        identifier: ident,
        limit,
        failMode: "open",
      })
      if (!decision.degraded) guessCharges.push(ident)
      return decision.allowed
    }
    if (!(await chargeGuess(ipIdent, LOGIN_MAX_GUESSES_IN_FLIGHT_PER_IP))) {
      return c.json(
        { error: "Too many login attempts. Please try again later." },
        429,
      )
    }

    const jwtService = new JWTService(c.env)
    let user = await jwtService.getUserByUsername(username)
    if (!user) {
      user = await jwtService.getUserByEmail(username)
    }
    let passwordAlreadyVerified = false
    if (!user) {
      try {
        const runtime = legacyMigrationRuntime(c.env)
        if (runtime) {
          const source = migrationHandshake
            ? await verifyLegacyUserForLogin(username, password, runtime)
            : null
          if (source && source.gitlab_user_id == null) {
            throw new LegacyUserMigrationError(
              "unresolved-access",
              "legacy user has no GitLab identity",
            )
          }
          if (source && !continueMigration) {
            return c.json({ status: "migration_required" }, 202)
          }
          const migrated = migrationHandshake
            ? source
              ? await migrateLegacyUserCandidate(
                  c.env.AQUILLA_PG,
                  source,
                  runtime,
                  "jit",
                )
              : null
            : await migrateLegacyUserForLogin(
                c.env.AQUILLA_PG,
                username,
                password,
                runtime,
              )
          if (migrated) {
            user = await jwtService.getUserByUsername(migrated.username)
            if (!user) {
              throw new LegacyUserMigrationError(
                "dependency",
                "migrated Neon identity could not be loaded",
              )
            }
            // Only a row created by this exact request can reuse the password
            // verification performed against the byte-identical copied hash.
            // A concurrent/idempotent result is re-verified against Neon below.
            passwordAlreadyVerified = migrated.created
          }
        }
      } catch (error) {
        if (error instanceof LegacyUserMigrationError) {
          console.error("[legacy-user-migration] login migration failed", {
            code: error.code,
            reason: error.message,
          })
          if (error.code === "conflict") {
            return c.json(
              { error: "Account migration requires support" },
              409,
            )
          }
          return c.json(
            { error: "Account migration is temporarily unavailable. Please try again." },
            503,
          )
        }
        throw error
      }
    }
    if (!user) {
      // [Pen test] Auth & session mgmt (2026-08-24): without this, the
      // no-such-account branch skipped the scrypt derivation the
      // account-exists branch always pays, making response time a reliable
      // enumeration oracle (the per-IP throttle caps the rate but not the
      // signal — each probe uses a different identifier, so the
      // per-identifier throttle never engages). See
      // utils/password.ts absorbPasswordVerificationCost.
      await absorbPasswordVerificationCost(password)
      await Promise.all([
        recordAuthEvent(c.env.AQUILLA_PG, "login", identifier, false),
        recordAuthEvent(c.env.AQUILLA_PG, "login", ipIdent, false),
      ])
      return c.json({ error: "Incorrect username/email or password" }, 401)
    }

    // [Pen test] Auth & session mgmt (2026-11-02): the per-identifier lockout
    // above keys on whatever string the caller typed, and login resolves a
    // username OR an email (case-insensitively) to the same account — so one
    // account has at least two lockout buckets, and alternating between its
    // username and its email doubled the guesses per window (more with
    // surrounding whitespace variants the DB lookup tolerates). Also count
    // failures against the resolved account id, which the typed string cannot
    // vary. Same threshold, no new friction for a real user.
    const accountIdent = `acct:${user.id}`
    if (
      !passwordAlreadyVerified &&
      ((await countRecentEvents(c.env.AQUILLA_PG, "login", accountIdent, { onlyFailures: true })) >=
        LOGIN_MAX_FAILURES_PER_IDENTIFIER ||
        !(await chargeGuess(accountIdent, LOGIN_MAX_FAILURES_PER_IDENTIFIER)))
    ) {
      return c.json({ error: "Too many login attempts. Please try again later." }, 429)
    }

    let isValidPassword = passwordAlreadyVerified
    try {
      const result = passwordAlreadyVerified
        ? { isValid: true, shouldRehashToWerkzeugScrypt: false }
        : await verifyPassword(password, user.password_hash)
      isValidPassword = result.isValid
      if (!passwordAlreadyVerified && result.isValid && result.shouldRehashToWerkzeugScrypt) {
        try {
          const newHash = await hashPasswordWerkzeugScrypt(password)
          await c.env.AQUILLA_PG.prepare(
            "UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND password_hash = ?",
          )
            .bind(newHash, user.id, user.password_hash)
            .run()
          user.password_hash = newHash
        } catch (rehashError) {
          console.error("Failed to rehash password to scrypt:", rehashError)
        }
      }
    } catch (e) {
      console.error("Password verification failed:", e)
      isValidPassword = false
    }
    if (!isValidPassword) {
      await Promise.all([
        recordAuthEvent(c.env.AQUILLA_PG, "login", identifier, false),
        recordAuthEvent(c.env.AQUILLA_PG, "login", ipIdent, false),
        recordAuthEvent(c.env.AQUILLA_PG, "login", accountIdent, false),
        logActivity(c.env.AQUILLA_PG, user.id, "login_failed", "Incorrect password"),
      ])
      return c.json({ error: "Incorrect username/email or password" }, 401)
    }

    // AQU-2469: on dev, refuse a correct password from an account that is
    // neither a platform admin nor on the dev access list. Checked only after
    // the password, so the answer never tells a stranger who is on the list.
    // resolveSession enforces the same rule on every later request.
    const devAccess = await checkDevAccess(c.env, user.email)
    if (!devAccess.allowed) {
      return devAccessRefusal(c, devAccess.reason)
    }

    await Promise.all([
      recordAuthEvent(c.env.AQUILLA_PG, "login", identifier, true),
      recordAuthEvent(c.env.AQUILLA_PG, "login", ipIdent, true),
      logActivity(c.env.AQUILLA_PG, user.id, "login", "Signed in"),
      // The password was right: this attempt was not a guess.
      ...guessCharges.map((ident) => refundRateLimit(c.env.AQUILLA_PG, LOGIN_GUESS_KIND, ident)),
    ])

    const accessToken = await jwtService.createAccessToken(user.username, undefined, user.id, user.session_version ?? 0)
    return c.json({
      access_token: accessToken,
      token_type: "bearer",
    })
  } catch (error) {
    if (error instanceof SessionInvalidatedError) return c.json({ error: "Session invalidated. Please log in again." }, 401)
    console.error("Login error:", error)
    return c.json({ error: "Login failed" }, 500)
  }
})

auth.get("/me", authMiddleware, async (c) => {
  const user = c.get("user")
  return c.json({
    id: user.id,
    username: user.username,
    email: user.email,
    display_name: user.display_name ?? null,
    preferences: user.preferences,
  })
})

// AQU-995: sliding session refresh.
//
// Access tokens are minted with a fixed lifetime (ACCESS_TOKEN_EXPIRE_MINUTES,
// 30 days) and until now there was no way to extend one — every session died
// on a silent timer regardless of how actively it was being used. That dumped
// translators mid-edit and left stale tabs retry-looping against a dead token,
// which is the bulk of the chronic 401 volume in the identity logs.
//
// Re-minting only past the token's half-life gives the behaviour we actually
// want out of a fixed lifetime: an active client rolls its credential forward
// indefinitely, an idle one still ages out on the full clock.
//
// This runs behind authMiddleware, so it is always authenticated by a *valid*
// token — signature, expiry, the logout denylist and the password-change floor
// have all already been enforced. That is exactly the set of checks a re-mint
// must not bypass, which is why refresh is a plain authenticated endpoint
// rather than a separate refresh-token grant.
//
// The caller's previous token is deliberately NOT revoked. Requests already in
// flight still carry it, and denylisting it would 401 them for no reason — the
// straggler-401 problem AQU-884 had to fix on the client side. It lapses on
// its own schedule instead.
auth.post("/refresh", authMiddleware, async (c) => {
  const user = c.get("user")
  const payload = c.get("tokenPayload")
  const jwtService = new JWTService(c.env)
  const now = Math.floor(Date.now() / 1000)

  // Below the half-life there is nothing to mint. Echo the caller's own token
  // back rather than erroring: it keeps the client on one store-what-you-get
  // path, and makes an over-eager caller cheap instead of a failure.
  if (!isPastHalfLife(payload, now)) {
    const current = jwtService.extractTokenFromHeader(
      c.req.header("Authorization") ?? null,
    )
    if (current) {
      return c.json({
        access_token: current,
        token_type: "bearer",
        refreshed: false,
        expires_at: payload.exp,
      })
    }
  }

  // user.username (not payload.sub) is the canonical record — sub may differ in
  // case, since login resolves the user case-insensitively.
  try {
    const { token, payload: minted } = await jwtService.createAccessTokenWithPayload(
      user.username,
      typeof payload.sst === "number" ? payload.sst : payload.iat,
      typeof payload.sid === "string" ? payload.sid : undefined,
      user.id,
      user.session_version ?? 0,
    )
    return c.json({
      access_token: token,
      token_type: "bearer",
      refreshed: true,
      expires_at: minted.exp,
    })
  } catch (error) {
    if (error instanceof SessionInvalidatedError) return c.json({ error: "Session invalidated. Please log in again." }, 401)
    throw error
  }
})

// [Pen test] Auth & session mgmt (2026-08-03): there was previously no
// server-side logout at all — the frontend only deleted the token locally
// (session-store.ts clearSession), so a stolen/leaked access token kept
// authenticating for up to its full 30-day lifetime after the user logged
// out. This denylists the caller's own token by `jti`; see
// utils/token-revocation.ts and migration 0073. Tokens minted before this
// change carry no `jti` and can't be individually revoked — logging out
// with one is still a no-op locally, same as before.
auth.post("/logout", authMiddleware, async (c) => {
  const user = c.get("user")
  const payload = c.get("tokenPayload")

  if (payload.jti) {
    try {
      await revokeToken(c.env.AQUILLA_PG, payload.jti, user.id, payload.exp)
      // Also kill earlier tokens in the same refresh chain: refresh leaves the
      // previous token valid, so a copy of it would otherwise outlive logout.
      if (typeof payload.sid === "string") {
        const sessionStart = typeof payload.sst === "number" ? payload.sst : payload.iat
        const maxAgeDays = parseInt(c.env.MAX_SESSION_AGE_DAYS || "90", 10)
        await revokeSessionFamily(
          c.env.AQUILLA_PG, payload.sid, user.id, sessionStart + maxAgeDays * 86400,
        )
      }
    } catch (err) {
      console.error("[auth] logout revoke failed:", err)
      return c.json({ error: "Failed to log out" }, 500)
    }
  }

  return c.json({ success: true })
})

// AQU-436: Self-update gate for the authenticated user.
//
// USERNAME is intentionally immutable for self-service users. Come and See
// (the translation-programme manager) centrally tracks translator usernames
// and coordinates password resets; a translator changing their own username
// would silently break that tracking. The gate is enforced here rather than
// at the DB layer so the error message is user-facing and precise.
//
// CONFIGURABLE GATE — org setting key `usernameChangeMinRole`:
//   Unset (or null)  → nobody can self-change their username (the default and
//                       the correct production posture for managed programmes).
//   Set to a role level (e.g. 700) → only org members with that effective org
//                       role or above may change their own username. Follow the
//                       exportMinRole pattern in org-settings.ts if you need to
//                       implement this path.
//
// PASSWORD changes are NOT offered here — see the note below.
//
// An org-managed reset exists for accounts the organization itself created:
// POST /api/v2/orgs/:orgId/accounts/:userId/rescue (routes/org-accounts.ts)
// mints a set-password link for the org's Owner, or for the Maintainer who
// created the account. Accounts people registered themselves have only the
// self-serve email flow below.

/** AQU-2259: the longest display name PATCH /auth/me accepts, after trimming. */
const DISPLAY_NAME_MAX_LENGTH = 80

const patchMeSchema = z.object({
  // Only safe, non-identity fields may be updated by the user themselves.
  // Username and password fields are explicitly rejected below even if they
  // somehow pass schema validation, to make the policy unmistakable.
  preferences: z.record(z.string(), z.unknown()).optional(),
  // AQU-2259: the name shown for this person (onboarding's "What should we
  // call you?"). Checked in the handler: trimmed, at most
  // DISPLAY_NAME_MAX_LENGTH, no control characters; empty clears it, so
  // COALESCE(display_name, username) readers fall back to the username.
  display_name: z.string().max(1000).optional(),
  // Explicitly reject identity-change fields so a client sending them gets
  // a clear 403 rather than a silent no-op.
  username: z.string().optional(),
  password: z.string().optional(),
  new_password: z.string().optional(),
})

auth.patch("/me", authMiddleware, zValidator("json", patchMeSchema), async (c) => {
  const body = c.req.valid("json")
  const user = c.get("user")

  // AQU-436: block username self-change unconditionally.
  // Configurable override via org setting `usernameChangeMinRole` is
  // documented above but not implemented — the default (block) is correct
  // for all current managed translation programmes.
  if (body.username !== undefined) {
    return c.json(
      {
        error:
          "Username cannot be changed by the user. Contact your programme manager to update credentials.",
      },
      403,
    )
  }

  // AQU-436: password self-change is not offered here.
  // Use POST /api/v2/auth/password-reset/request (email-token flow).
  // See the note above for the org-managed reset path.
  if (body.password !== undefined || body.new_password !== undefined) {
    return c.json(
      {
        error:
          "Password cannot be changed here. Use the password-reset email link, or contact your programme manager.",
      },
      403,
    )
  }

  // AQU-2259: the display name. Validated before anything is written, so a
  // refused name never half-applies a request that also carries preferences.
  let displayName: string | null | undefined
  if (body.display_name !== undefined) {
    const trimmed = body.display_name.trim()
    if (trimmed.length > DISPLAY_NAME_MAX_LENGTH) {
      return c.json({ error: `display_name must be at most ${DISPLAY_NAME_MAX_LENGTH} characters` }, 400)
    }
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
      return c.json({ error: "display_name must not contain control characters" }, 400)
    }
    displayName = trimmed === "" ? null : trimmed
  }

  // Safe updates: preferences and the display name.
  if (displayName !== undefined) {
    await c.env.AQUILLA_PG.prepare(
      "UPDATE users SET display_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    )
      .bind(displayName, user.id)
      .run()
    evictUserSessions(user.id)
  }
  if (body.preferences !== undefined) {
    if (Object.hasOwn(body.preferences, ANALYTICS_CONSENT_KEY)) return c.json({ error: "use the analytics-consent endpoint" }, 400)
    const preferencesJson = JSON.stringify(body.preferences)
    // [Pen test] Auth & session mgmt (2026-11-02): this replace-style write had
    // no size bound, unlike PATCH /auth/me/preferences. The blob is read back
    // by `SELECT * FROM users` on every session hydration, so an oversized one
    // (own account, or a stolen token) slows every authenticated request for
    // that user and bloats the per-isolate session cache. Same 256 KB ceiling.
    if (new TextEncoder().encode(preferencesJson).length > PREFERENCES_STORED_MAX_BYTES) {
      return c.json({ error: "preferences too large" }, 413)
    }
    await c.env.AQUILLA_PG.prepare(
      `UPDATE users SET preferences = (?::text::jsonb || CASE
        WHEN NOT pg_input_is_valid(preferences, 'jsonb') THEN '{}'::jsonb
        WHEN jsonb_typeof(preferences::jsonb) <> 'object' THEN '{}'::jsonb
        WHEN jsonb_exists(preferences::jsonb, 'privacy.analytics.v1') THEN jsonb_build_object('privacy.analytics.v1', preferences::jsonb -> 'privacy.analytics.v1')
        ELSE '{}'::jsonb END)::text, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    )
      .bind(preferencesJson, user.id)
      .run()
    evictUserSessions(user.id)
  }

  // Re-fetch to return the canonical record.
  const updated = await c.env.AQUILLA_PG.prepare(
    "SELECT id, username, email, preferences, display_name FROM users WHERE id = ?",
  )
    .bind(user.id)
    .first<{ id: number; username: string; email: string; preferences: string; display_name: string | null }>()

  if (!updated) return c.json({ error: "user not found" }, 404)

  let preferences: Record<string, unknown> = {}
  try {
    preferences = JSON.parse(updated.preferences) as Record<string, unknown>
  } catch {
    preferences = {}
  }

  return c.json({
    id: updated.id,
    username: updated.username,
    email: updated.email,
    preferences,
    display_name: updated.display_name ?? null,
  })
})

// AQU-2264: a person's preferences, merged rather than replaced.
//
// PATCH /auth/me above REPLACES the whole `users.preferences` blob, so every
// caller had to read it, change one key and send it all back — and two
// devices, or two features, doing that at once lose one of the writes. Here a
// caller sends only the keys it is changing, and one UPDATE merges them into
// the row as it stands at that moment, so writers that touch different keys
// never undo each other. (PATCH /auth/me keeps replacing for older clients.)
//
//   set          — written over whatever is stored.
//   setIfAbsent  — written only for keys the person has none of yet: the
//                  first device's values become theirs, and later devices
//                  take those instead of offering their own.
//
// GET /auth/me/preferences reads the row itself. GET /auth/me answers from the
// isolate's session cache, which can be up to 30 s behind a write made through
// another isolate — too stale for a second device opening the recorder.

/** Most keys one request may write. */
const PREFERENCES_PATCH_MAX_KEYS = 64
/** Longest key name. */
const PREFERENCES_KEY_MAX_LENGTH = 100
/** Most bytes of JSON one request may write. */
const PREFERENCES_PATCH_MAX_BYTES = 16 * 1024
/** A record already this large takes no more writes. */
const PREFERENCES_STORED_MAX_BYTES = 256 * 1024

const preferenceEntriesSchema = z.record(
  z.string().min(1).max(PREFERENCES_KEY_MAX_LENGTH),
  z.unknown(),
)
const patchPreferencesSchema = z.object({
  set: preferenceEntriesSchema.optional(),
  setIfAbsent: preferenceEntriesSchema.optional(),
}).strict()

/** The stored text as an object; anything that is not a JSON object reads as {}. */
function parseStoredPreferences(text: string | null | undefined): Record<string, unknown> {
  if (!text) return {}
  try {
    const parsed = JSON.parse(text) as unknown
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

auth.get("/me/preferences", authMiddleware, async (c) => {
  const user = c.get("user")
  const row = await c.env.AQUILLA_PG.prepare("SELECT preferences FROM users WHERE id = ?")
    .bind(user.id)
    .first<{ preferences: string }>()
  if (!row) return c.json({ error: "user not found" }, 404)
  return c.json({ preferences: parseStoredPreferences(row.preferences) })
})

auth.patch(
  "/me/preferences",
  authMiddleware,
  zValidator("json", patchPreferencesSchema),
  async (c) => {
    const { set = {}, setIfAbsent = {} } = c.req.valid("json")
    if (Object.hasOwn(set, ANALYTICS_CONSENT_KEY) || Object.hasOwn(setIfAbsent, ANALYTICS_CONSENT_KEY)) return c.json({ error: "use the analytics-consent endpoint" }, 400)
    const keyCount = Object.keys(set).length + Object.keys(setIfAbsent).length
    if (keyCount === 0) return c.json({ error: "nothing to save" }, 400)
    if (keyCount > PREFERENCES_PATCH_MAX_KEYS) {
      return c.json({ error: `at most ${PREFERENCES_PATCH_MAX_KEYS} preferences per request` }, 400)
    }
    const setJson = JSON.stringify(set)
    const absentJson = JSON.stringify(setIfAbsent)
    if (new TextEncoder().encode(setJson + absentJson).length > PREFERENCES_PATCH_MAX_BYTES) {
      return c.json({ error: "preferences too large" }, 413)
    }

    const user = c.get("user")
    // One statement, so the merge reads the row as it is when the write
    // lands — a write from another device in between is kept, not undone.
    // `absent || stored || set`: stored keys beat setIfAbsent, set beats both.
    // The nested CASE (evaluation order is guaranteed only inside CASE) turns a
    // record that is not a JSON object into {} rather than failing the write.
    const row = await c.env.AQUILLA_PG.prepare(
      `UPDATE users
          SET preferences = (
                ?::text::jsonb
                || CASE
                     WHEN NOT pg_input_is_valid(preferences, 'jsonb') THEN '{}'::jsonb
                     WHEN jsonb_typeof(preferences::jsonb) <> 'object' THEN '{}'::jsonb
                     ELSE preferences::jsonb
                   END
                || ?::text::jsonb
              )::text,
              updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND length(preferences) <= ?
        RETURNING preferences`,
    )
      .bind(absentJson, setJson, user.id, PREFERENCES_STORED_MAX_BYTES)
      .first<{ preferences: string }>()
    if (!row) return c.json({ error: "preferences are full" }, 413)
    // The session cache holds the row, preferences included.
    evictUserSessions(user.id)
    return c.json({ preferences: parseStoredPreferences(row.preferences) })
  },
)

// AQU-2381: only the authenticated user owns this preference. Never accept an
// account id from the client. Server timestamps and revisions record confirmation.
const analyticsChoiceSchema = z.object({
  allowed: z.boolean(),
  disclosureVersion: z.literal(ANALYTICS_DISCLOSURE_VERSION),
  source: z.enum(["signup", "settings"]),
  expectedRevision: z.string().nullable(),
}).strict()

// AQU-2534: historical proof can only associate local data with this already
// authenticated account. It never issues a token or enables expired sessions.
auth.post("/me/local-data-owner", authMiddleware, zValidator("json", z.object({ previousToken: z.string().min(1).max(8192) }).strict()), async c => {
  c.header("Cache-Control", "no-store")
  return c.json({ sameAccount: await new JWTService(c.env).ownsHistoricalToken(c.req.valid("json").previousToken, c.get("user")) })
})

auth.get("/me/analytics-consent", authMiddleware, async (c) => {
  const user = c.get("user")
  const row = await c.env.AQUILLA_PG.prepare("SELECT preferences FROM users WHERE id = ?")
    .bind(user.id).first<{ preferences: string }>()
  if (!row) return c.json({ error: "user not found" }, 404)
  c.header("Cache-Control", "no-store")
  return c.json({ accountId: String(user.id), decision: parseAnalyticsDecision(parseStoredPreferences(row.preferences)[ANALYTICS_CONSENT_KEY]) })
})

auth.put("/me/analytics-consent", authMiddleware, zValidator("json", analyticsChoiceSchema), async (c) => {
  const user = c.get("user")
  const choice = c.req.valid("json")
  const decision = {
    allowed: choice.allowed, disclosureVersion: ANALYTICS_DISCLOSURE_VERSION,
    source: choice.source, decidedAt: new Date().toISOString(), revision: crypto.randomUUID(),
  }
  // Retry unrelated preference writes, but never overwrite a newer consent
  // decision. Every attempt compares both the consent revision and full blob.
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await c.env.AQUILLA_PG.prepare("SELECT preferences FROM users WHERE id = ?")
      .bind(user.id).first<{ preferences: string }>()
    if (!row) return c.json({ error: "user not found" }, 404)
    const stored = parseStoredPreferences(row.preferences)
    const current = parseAnalyticsDecision(stored[ANALYTICS_CONSENT_KEY])
    if ((current?.revision ?? null) !== choice.expectedRevision) return c.json({ error: "choice changed; reload before confirming" }, 409)
    const nextPreferences = JSON.stringify({ ...stored, [ANALYTICS_CONSENT_KEY]: decision })
    if (new TextEncoder().encode(nextPreferences).length > PREFERENCES_STORED_MAX_BYTES) return c.json({ error: "preferences are full" }, 413)
    const updated = await c.env.AQUILLA_PG.prepare(
      "UPDATE users SET preferences = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND preferences = ? RETURNING id",
    ).bind(nextPreferences, user.id, row.preferences).first<{ id: number }>()
    if (!updated) continue
    evictUserSessions(user.id)
    c.header("Cache-Control", "no-store")
    return c.json({ accountId: String(user.id), decision })
  }
  return c.json({ error: "preferences changed; reload before confirming" }, 409)
})

/** How long a verification link stays usable. Registration and the
 *  resend button in account settings both mint on this window (AQU-2636). */
const VERIFICATION_TTL_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Mint a fresh email-verification link for one account and return its URL.
 *
 * `replaceExisting` deletes any earlier unused link for the same user first,
 * so the newest link is the only one that verifies — the same single-use
 * discipline /verify-email already applies when it spends one. The resend
 * route needs that; registration does not (a brand-new row has no tokens), and
 * the signup path keeps doing exactly the one write it always did.
 *
 * [Pen test] Auth & session mgmt (2026-08-24): stored as a SHA-256 digest,
 * same as the reset token. This one is lower-value (it marks an address
 * verified, it doesn't take over the account) but it lived in plaintext next
 * to the reset token for the same reason, and the fix is identical.
 * (2026-09-07, OPS-31: the plaintext `token` column is gone — migration 0081 —
 * so there is no longer a NULL to write.) The plaintext exists only inside
 * the emailed link; nothing logs it and no response carries it.
 */
async function mintVerificationLink(
  db: AquillaDb,
  userId: number,
  baseUrl: string,
  { replaceExisting }: { replaceExisting: boolean },
): Promise<string> {
  const token = crypto.randomUUID().replace(/-/g, "")
  const expiresAt = new Date(Date.now() + VERIFICATION_TTL_MS).toISOString()
  if (replaceExisting) {
    await db
      .prepare("DELETE FROM email_verification_tokens WHERE user_id = ?")
      .bind(userId)
      .run()
  }
  await db
    .prepare(
      `INSERT INTO email_verification_tokens (user_id, token_hash, expires_at)
       VALUES (?, ?, ?)`,
    )
    .bind(userId, await sha256Hex(token), expiresAt)
    .run()
  return `${baseUrl}/verify-email?token=${token}`
}

const verifyEmailSchema = z.object({ token: z.string().min(8) })

// POST /api/v2/auth/verify-email — public; the token is the authorization.
// Soft verification: stamps users.email_verified_at. The token is single-use
// (deleted on success), so a second click returns 404 ("already used").
auth.post("/verify-email", zValidator("json", verifyEmailSchema), async (c) => {
  const { token } = c.req.valid("json")
  // [Pen test] Auth & session mgmt (2026-09-07, OPS-31): digest-only lookup.
  // The pre-0080 plaintext fallback arm was removed once the 7-day rollover
  // window had elapsed; migration 0081 then dropped the column it read.
  const tokenHash = await sha256Hex(token)
  const row = await c.env.AQUILLA_PG.prepare(
    `SELECT user_id, expires_at FROM email_verification_tokens
     WHERE token_hash = ?`,
  )
    .bind(tokenHash)
    .first<{ user_id: number; expires_at: string }>()
  if (!row) {
    return c.json({ error: "Invalid or already-used verification link" }, 404)
  }
  if (new Date(row.expires_at) < new Date()) {
    await c.env.AQUILLA_PG.prepare(
      `DELETE FROM email_verification_tokens
       WHERE token_hash = ?`,
    )
      .bind(tokenHash)
      .run()
    return c.json({ error: "Verification link expired" }, 410)
  }
  await c.env.AQUILLA_PG.prepare(
    "UPDATE users SET email_verified_at = CURRENT_TIMESTAMP WHERE id = ?",
  )
    .bind(row.user_id)
    .run()
  // Clear all of this user's verification tokens — single-use + cleanup.
  await c.env.AQUILLA_PG.prepare(
    "DELETE FROM email_verification_tokens WHERE user_id = ?",
  )
    .bind(row.user_id)
    .run()
  return c.json({ verified: true })
})

/**
 * POST /api/v2/auth/me/resend-verification — AQU-2636.
 *
 * Mails the signed-in account a fresh verification link. Before this, the only
 * verification link an account ever got was the one in its welcome mail, which
 * expires in 7 days; since AQU-2634 an unverified address stops resolving in
 * Add members (AQU-2576) and in email-bound invites (AQU-1579), so an older
 * account had a requirement it could not satisfy.
 *
 * The link goes only to the address already stored on the account — the caller
 * passes no body, so this cannot be pointed at a third party's mailbox, and a
 * signed-out visitor cannot reach it at all (authMiddleware). Minting replaces
 * any earlier unused link. Unlike the public password-reset request, which
 * answers identically whatever happened so it can't be used to enumerate
 * addresses, this route has nothing to hide from its own authenticated owner:
 * it says plainly when the address is already verified or the limit is hit.
 */
auth.post("/me/resend-verification", authMiddleware, async (c) => {
  c.header("Cache-Control", "no-store")
  const row = await c.env.AQUILLA_PG.prepare(
    "SELECT id, email, email_verified_at FROM users WHERE id = ?",
  )
    .bind(c.get("user").id)
    .first<{ id: number; email: string; email_verified_at: string | null }>()
  if (!row) return c.json({ error: "session_expired" }, 401)
  if (row.email_verified_at) return c.json({ error: "already_verified" }, 409)

  const key = userIdentifier(row.id)
  const recent = await countRecentEvents(
    c.env.AQUILLA_PG,
    "email_verification_resend",
    key,
    { onlyFailures: false },
  )
  if (recent >= VERIFY_RESEND_MAX_PER_USER) {
    return c.json({ error: "rate_limited" }, 429)
  }
  // Check the binding before spending a slot or invalidating the account's
  // existing link: on a stack with no EMAIL binding (local/e2e) nothing could
  // be delivered, and silently replacing a live link would be worse than
  // refusing.
  if (!c.env.EMAIL) return c.json({ error: "email_delivery_unavailable" }, 503)
  await recordAuthEvent(c.env.AQUILLA_PG, "email_verification_resend", key, true)

  const verifyUrl = await mintVerificationLink(
    c.env.AQUILLA_PG,
    row.id,
    c.env.BASE_URL || "https://aquilla.app",
    { replaceExisting: true },
  )
  if (!(await sendVerificationEmail(c.env, row.email, verifyUrl))) {
    return c.json({ error: "email_delivery_unavailable" }, 503)
  }
  return c.json({ sent: true, email: row.email })
})

interface ActivityLogRow {
  timestamp: string
  activity_type: string | null
  description: string | null
  activity_metadata: string | null
}

auth.get("/activity-log", authMiddleware, async (c) => {
  const user = c.get("user")
  try {
    const logs = await c.env.AQUILLA_PG.prepare(
      `SELECT timestamp, activity_type, description, activity_metadata
       FROM activity_logs
       WHERE user_id = ?
       ORDER BY timestamp DESC
       LIMIT 100`,
    )
      .bind(user.id)
      .all<ActivityLogRow>()
    return c.json(
      logs.results.map((log) => ({
        timestamp: log.timestamp,
        activity_type: log.activity_type,
        description: log.description,
        metadata: log.activity_metadata
          ? safeParseJson(log.activity_metadata)
          : null,
      })),
    )
  } catch (error) {
    console.error("Activity log error:", error)
    return c.json([])
  }
})

function safeParseJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

auth.post("/password-reset/request", zValidator("json", passwordResetRequestSchema), async c => {
  const { email, return_to } = c.req.valid("json")
  return deliverPasswordReset(c, email, return_to)
})

// Settings never accepts a destination email from the client. Resolve the
// selected authenticated account afresh, rather than trusting a JWT email claim.
auth.post("/me/password-reset/request", authMiddleware, async c => {
  await requireSettingsProof(c)
  const user = await c.env.AQUILLA_PG.prepare("SELECT email FROM users WHERE id=?")
    .bind(c.get("user").id).first<{ email: string }>()
  if (!user) return c.json({ error: "Unauthorized" }, 401)
  return deliverPasswordReset(c, user.email, "/preferences/login-methods")
})

async function deliverPasswordReset(c: Context<AuthHonoEnv>, email: string, return_to?: string) {
    // The one response every outcome below returns. Whether the address is
    // registered, whether it was throttled, and whether the token mint or the
    // send failed must all be indistinguishable from here — see the
    // per-branch notes below.
    const genericResponse = { message: "Password reset link sent to your email" }
    let user: { id: number; session_version: number; email: string; requested_at: string }
    try {
      // [Pen test] Auth & session mgmt (2026-07-20): this endpoint had no
      // limit on how many reset emails could be triggered for one address —
      // an easy way to spam a victim's inbox. Check + record BEFORE the user
      // lookup and always record the same way regardless of whether the
      // address is registered, so a prober can't distinguish "throttled" from
      // "not registered" from timing/behavior — the response is identical
      // either way (see the two `!user || throttled` branches below).
      const identifier = loginIdentifier(email)
      const recentRequests = await countRecentEvents(
        c.env.AQUILLA_PG,
        "password_reset_request",
        identifier,
        { onlyFailures: false },
      )
      const throttled = recentRequests >= RESET_REQUEST_MAX_PER_IDENTIFIER
      await recordAuthEvent(c.env.AQUILLA_PG, "password_reset_request", identifier, true)

      // AQU-751: match the user case-insensitively, exactly as login
      // (jwt.getUserByEmail) and registration (the dedup check) already do —
      // all three canonicalize email with LOWER(). A plain `email = ?` here
      // silently missed any account whose stored casing differed from what the
      // requester typed (common for Codex-migrated accounts, whose casing came
      // from the migration source), returning the generic 200 without ever
      // minting a token or sending the reset email.
      const found = await c.env.AQUILLA_PG.prepare(
        "SELECT id, session_version, email, statement_timestamp()::text AS requested_at FROM users WHERE LOWER(email) = LOWER(?) AND NOT password_login_disabled",
      )
        .bind(email)
        .first<{ id: number; session_version: number; email: string; requested_at: string }>()
      if (!found || throttled) {
        // Don't disclose whether the email is registered, and don't disclose
        // that the request was throttled either — same message either way.
        return c.json(genericResponse)
      }
      user = found
    } catch (error) {
      // [Pen test] Auth & session mgmt (2026-08-24): this catch used to wrap
      // the whole handler AND echo the raw error text back
      // (`Failed to send reset email: ${err.message}`) — the same
      // reflect-internals bug SEC-11 fixed in /register, and, because the
      // registered-only work below lived inside it, also the enumeration
      // oracle the 2026-07-20 pass thought it had closed for send failures
      // only. It now covers just the throttle count and the user lookup,
      // which run identically for registered and unregistered addresses, and
      // returns a fixed string.
      console.error("Password reset request error (pre-lookup):", error)
      return c.json({ error: "Failed to send reset email" }, 500)
    }

    // Everything below runs ONLY for a registered address, so a failure here
    // must not change the response — otherwise the failure itself is the
    // oracle. The cost of that choice: a caller whose token mint or send
    // genuinely failed is told a link is coming when it isn't. Deliberate —
    // the log line is loud, retrying is cheap, and the threat model
    // (docs/OPSEC.md §2, D3 identity linkage) puts "is this person a user of
    // this product" above a rare misleading success message.
    //
    // [Pen test] Auth & session mgmt (2026-11-02): the work below (two DB
    // writes plus an outbound email send) is the *slow* path, and it used to
    // be awaited before responding, while an unregistered or throttled
    // address returned right after the lookup. Identical bodies, but a
    // response-time gap of hundreds of ms — a reliable "is this email
    // registered" oracle. It now runs after the response is sent
    // (executionCtx.waitUntil), so both paths answer in the same time.
    //
    // Post-response work must own its Postgres connection. index.ts closes
    // the request-scoped AQUILLA_PG shim in its `finally` the moment the
    // Response returns, so when this block first moved off the response its
    // writes landed on a dead connection (`write CONNECTION_ENDED`): no token
    // was minted, no mail went out, and "Forgot password" silently did
    // nothing (caught by e2e/specs/projects/share-invite.smoke.spec.ts,
    // 2026-11-02). withPostResponseDb opens its own handle from
    // PG_CONNECTION_STRING and releases it once the work settles; without one
    // (tests, which run this inline) it uses AQUILLA_PG, which the harness
    // keeps alive.
    const deliverResetEmail = async (): Promise<void> => {
      try {
        await withPostResponseDb(c.env, async (db) => {
          // [Pen test] Auth & session mgmt (2026-08-24): the token is stored as a
          // SHA-256 digest, never in plaintext. Anyone holding a read-only copy
          // of this table (a snapshot, a replica, a support query, a backup)
          // previously held a 24-hour account-takeover credential for every
          // pending reset.
          const token = crypto.randomUUID()
          const tokenHash = await sha256Hex(token)
          const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000)
          // [Pen test] Auth & session mgmt (2026-10-12): a fresh request supersedes
          // earlier links, so a stale/leaked older email can't be redeemed.
          // Replace links atomically. A failed insert must leave the previous
          // recovery link usable. Release the account lock before sending.
          const issued = await accountMutation(db, user.id, async tx => {
            // This deferred request may predate a change of email or login
            // method. Leave any newer recovery link intact in that case.
            const current = await tx.prepare(
              `SELECT username FROM users WHERE id = ? AND email = ? AND session_version = ? AND NOT password_login_disabled
                 AND NOT EXISTS (SELECT 1 FROM password_reset_tokens
                   WHERE user_id = users.id AND created_at >= ?::timestamptz)`,
            ).bind(user.id, user.email, user.session_version, user.requested_at).first<{ username: string }>()
            if (!current) return null
            await tx.prepare("DELETE FROM password_reset_tokens WHERE user_id = ?").bind(user.id).run()
            await tx.prepare(
              `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, email_at_issue, created_at)
               VALUES (?, ?, ?, ?, ?::timestamptz)`,
            ).bind(user.id, tokenHash, expiresAt.toISOString(), user.email, user.requested_at).run()
            return current
          })
          if (!issued) return

          const encodedUsername = encodeURIComponent(issued.username)
          const baseUrl = c.env.BASE_URL || "https://aquilla.app"
          const returnTo = passwordResetReturnTo(return_to)
          const resetUrl = `${baseUrl}/reset-password?token=${token}&username=${encodedUsername}`
            + (returnTo ? `&returnTo=${encodeURIComponent(returnTo)}` : "")
          // [Pen test] Auth & session mgmt (2026-07-20): a delivery failure here
          // used to fall through to the catch below and return a 500 with an
          // error message — distinguishable from the generic 200 an unregistered
          // address gets, i.e. a secondary user-enumeration oracle (observable
          // whenever the email provider hiccups). The token is already minted and
          // usable via the emailed link regardless of whether the SEND itself
          // succeeds, so a delivery failure shouldn't change the response.
          let accepted = false
          try {
            // Send to the address of record (user.email), not the requester-typed
            // casing, so the mail always targets the account's canonical email.
            await sendPasswordResetEmail(c.env, user.email, resetUrl)
            accepted = true
          } catch (err) {
            console.warn("[password-reset] email send failed (non-fatal):", err)
          }
          await logActivity(db, user.id, "password_reset_requested", accepted ? "Password reset email sent" : "Password reset email delivery unconfirmed")
        })
      } catch (error) {
        console.error("Password reset request error (post-lookup, response unchanged):", error)
      }
    }
    try {
      c.executionCtx.waitUntil(deliverResetEmail())
    } catch {
      // No execution context (unit tests call app.request directly): run inline.
      await deliverResetEmail()
    }

    return c.json(genericResponse)
}

/**
 * Answer a reset attempt whose link did not check out.
 *
 * [Pen test] Auth & session (2026-12-07). The attempt throttle is keyed on the
 * username, which is not a secret (collaborators see it), and it used to be
 * checked before the link was looked at. Ten junk tokens every fifteen minutes
 * therefore kept an account's real reset link answering 429 for as long as
 * someone cared to send them: whoever held a stolen password could stop the
 * owner resetting it. The lock now refuses only a link that is wrong. The
 * token is 122 random bits, so a caller presenting the right one is not
 * guessing, and wrong ones are still refused once the count is spent.
 */
async function refuseResetAttempt(
  c: Context<AuthHonoEnv>,
  identifier: string,
  locked: boolean,
  error: string,
): Promise<Response> {
  if (locked) return c.json({ error: "Too many attempts. Please try again later." }, 429)
  await recordAuthEvent(c.env.AQUILLA_PG, "password_reset_attempt", identifier, false)
  return c.json({ error }, 400)
}

auth.post(
  "/password-reset/verify",
  zValidator("json", verifyResetTokenSchema),
  async (c) => {
    const { token, username } = c.req.valid("json")
    try {
      // [Pen test] Auth & session mgmt (2026-08-10): the only reset-flow
      // endpoint with no attempt limiting — the 122-bit token makes brute
      // force infeasible in isolation, but every sibling endpoint in this
      // file throttles unauthenticated attempts, so this closes the gap.
      // Scoped per-username and checked before the DB lookup, same pattern
      // as /token above.
      const identifier = loginIdentifier(username)
      const recentFailures = await countRecentEvents(
        c.env.AQUILLA_PG,
        "password_reset_attempt",
        identifier,
        { onlyFailures: true },
      )
      // Read before the lookup, applied only to a link that fails it: see
      // refuseResetAttempt.
      const locked = recentFailures >= PASSWORD_RESET_ATTEMPT_MAX_FAILURES

      const user = await c.env.AQUILLA_PG.prepare(
        "SELECT id FROM users WHERE username = ?",
      )
        .bind(username)
        .first<{ id: number }>()
      if (!user) return refuseResetAttempt(c, identifier, locked, "Invalid token")

      // [Pen test] Auth & session mgmt (2026-08-24): match on the SHA-256
      // digest, never on stored plaintext. The pre-0080 `token_hash IS NULL`
      // rollover arm was dropped on 2026-09-07 (OPS-31) once the 24-hour
      // window had long elapsed; migration 0081 dropped the column it read.
      const resetToken = await c.env.AQUILLA_PG.prepare(
        // Older databases without the origin column default to a normal reset.
        `SELECT expires_at, to_jsonb(password_reset_tokens)->>'origin' AS origin,
           EXISTS (SELECT 1 FROM api_credentials c WHERE c.user_id = password_reset_tokens.user_id::text
             AND c.revoked_at IS NULL AND (c.expires_at IS NULL OR c.expires_at > now())) AS has_active_tokens
         FROM password_reset_tokens
         WHERE user_id = ?
           AND token_hash = ? AND EXISTS (
             SELECT 1 FROM users u WHERE u.id=password_reset_tokens.user_id AND NOT u.password_login_disabled
             AND (password_reset_tokens.email_at_issue=u.email OR
               (password_reset_tokens.email_at_issue IS NULL AND u.email_changed_at IS NULL))
           )`,
      )
        .bind(user.id, await sha256Hex(token))
        .first<ResetTokenRow & { origin: string | null; has_active_tokens: boolean }>()
      if (!resetToken) return refuseResetAttempt(c, identifier, locked, "Invalid token")

      const expiresAt = new Date(resetToken.expires_at)
      if (expiresAt < new Date()) {
        await c.env.AQUILLA_PG.prepare(
          "DELETE FROM password_reset_tokens WHERE user_id = ? AND token_hash = ?",
        )
          .bind(user.id, await sha256Hex(token))
          .run()
        return refuseResetAttempt(c, identifier, locked, "Token expired")
      }
      await recordAuthEvent(c.env.AQUILLA_PG, "password_reset_attempt", identifier, true)
      const setup = resetToken.origin === "account_setup"
      return c.json({
        message: "Token is valid", setup,
        ...(setup ? { hasActiveTokens: resetToken.has_active_tokens } : {}),
      })
    } catch (error) {
      console.error("Token verification error:", error)
      return c.json({ error: "Verification temporarily unavailable" }, 503)
    }
  },
)

auth.post(
  "/password-reset/reset",
  zValidator("json", passwordResetSchema),
  async (c) => {
    const { token, username, new_password, factor_code, recovery } = c.req.valid("json")
    try {
      // [Pen test] Auth & session mgmt (2026-08-10): same throttle as
      // /password-reset/verify — this is the endpoint that actually spends
      // a token, so it's the more valuable one to rate-limit.
      const identifier = loginIdentifier(username)
      const recentFailures = await countRecentEvents(
        c.env.AQUILLA_PG,
        "password_reset_attempt",
        identifier,
        { onlyFailures: true },
      )
      // Read before the lookup, applied only to a link that fails it: see
      // refuseResetAttempt.
      const locked = recentFailures >= PASSWORD_RESET_ATTEMPT_MAX_FAILURES

      const user = await c.env.AQUILLA_PG.prepare(
        "SELECT id FROM users WHERE username = ?",
      )
        .bind(username)
        .first<{ id: number }>()
      if (!user) return refuseResetAttempt(c, identifier, locked, "Invalid token")

      // [Pen test] Auth & session mgmt (2026-08-24): match on the SHA-256
      // digest, never on stored plaintext. The pre-0080 `token_hash IS NULL`
      // rollover arm was dropped on 2026-09-07 (OPS-31) once the 24-hour
      // window had long elapsed; migration 0081 dropped the column it read.
      const resetToken = await c.env.AQUILLA_PG.prepare(
        `SELECT expires_at FROM password_reset_tokens
         WHERE user_id = ?
           AND token_hash = ? AND EXISTS (
             SELECT 1 FROM users u WHERE u.id=password_reset_tokens.user_id AND NOT u.password_login_disabled
             AND (password_reset_tokens.email_at_issue=u.email OR
               (password_reset_tokens.email_at_issue IS NULL AND u.email_changed_at IS NULL))
           )`,
      )
        .bind(user.id, await sha256Hex(token))
        .first<ResetTokenRow>()
      if (!resetToken) return refuseResetAttempt(c, identifier, locked, "Invalid token")
      const expiresAt = new Date(resetToken.expires_at)
      if (expiresAt < new Date()) {
        await c.env.AQUILLA_PG.prepare(
          "DELETE FROM password_reset_tokens WHERE user_id = ? AND token_hash = ?",
        )
          .bind(user.id, await sha256Hex(token))
          .run()
        return refuseResetAttempt(c, identifier, locked, "Token expired")
      }
      await recordAuthEvent(c.env.AQUILLA_PG, "password_reset_attempt", identifier, true)

      if ((await securityFactor(c.env.AQUILLA_PG,user.id,deployment(c)))?.enabled) {
        const recoveryUser=await c.env.AQUILLA_PG.prepare("SELECT * FROM users WHERE id=?").bind(user.id).first<import("../types").AuthUser>()
        if(!recoveryUser) return c.json({error:"Invalid token"},400)
        c.set("user",recoveryUser)
        await securityAttempt(c)
      }
      // Links minted for an org-created account (routes/org-accounts.ts) carry
      // an origin. Read apart from the claim below so a database that
      // migration 0219 has not reached still resets passwords: there the
      // column is missing and no link of either kind can exist. Any other
      // failed read refuses the reset, because the origin decides whether the
      // rescue check below runs.
      let linkOrigin: string | null = null
      try {
        linkOrigin = (await c.env.AQUILLA_PG.prepare(
          "SELECT origin FROM password_reset_tokens WHERE user_id = ? AND token_hash = ?",
        )
          .bind(user.id, await sha256Hex(token))
          .first<{ origin: string | null }>())?.origin ?? null
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        if (!/column "?origin"? does not exist/i.test(message)) {
          console.error("[password-reset] link origin read failed; refusing the reset:", err)
          return c.json({ error: "Password reset is temporarily unavailable. Please try again." }, 503)
        }
      }
      // A rescue link was also shown to the person who asked for it. It stays
      // usable only while the account is still that organization's alone:
      // asked again here because the account may have gained access elsewhere
      // since the link was minted.
      if (linkOrigin === "rescue" && !(await rescueLinkStillAllowed(c.env, user.id))) {
        await c.env.AQUILLA_PG.prepare("DELETE FROM password_reset_tokens WHERE user_id = ? AND token_hash = ?")
          .bind(user.id, await sha256Hex(token)).run()
        return c.json({ error: "This link can no longer be used. Request a new one from the sign-in page." }, 400)
      }
      // The first link is only ever mailed, so redeeming it proves the mailbox.
      const setupLink = linkOrigin === "account_setup"
      const passwordHash = await hashPasswordWerkzeugScrypt(new_password)
      // AQU-2536: claim once and commit all recovery effects together. A
      // competing request waits on the same token rows, then claims nothing.
      // Failure in any CTE rolls back the password, generation and token claim.
      const changed = await accountMutation(c.env.AQUILLA_PG,user.id,async db=>{
        const valid=await db.prepare(`SELECT 1 FROM password_reset_tokens p JOIN users u ON u.id=p.user_id WHERE p.user_id=? AND p.token_hash=? AND p.expires_at>now() AND NOT u.password_login_disabled AND (p.email_at_issue=u.email OR (p.email_at_issue IS NULL AND u.email_changed_at IS NULL))`).bind(user.id,await sha256Hex(token)).first()
        if(!valid) return null
        const factor=await securityFactor(db,user.id,deployment(c))
        if(factor?.enabled){
          if(!factor_code) throw new Error("settings_verification_required")
          // Token possession authorizes only this recovery identity, never a session.
          const recoveryUser=await db.prepare("SELECT * FROM users WHERE id=?").bind(user.id).first<import("../types").AuthUser>()
          if(!recoveryUser) throw new Error("invalid_code")
          c.set("user",recoveryUser)
          await consumeFactor(c,db,factor_code,!!recovery,false)
        }
        return db.prepare(`WITH claimed AS (
        DELETE FROM password_reset_tokens
        WHERE user_id=? AND EXISTS (
          SELECT 1 FROM password_reset_tokens proof
          WHERE proof.user_id=? AND proof.token_hash=? AND proof.expires_at>now()
          AND EXISTS(SELECT 1 FROM users u WHERE u.id=proof.user_id AND NOT u.password_login_disabled
            AND (proof.email_at_issue=u.email OR (proof.email_at_issue IS NULL AND u.email_changed_at IS NULL)))
        ) RETURNING user_id
      ), changed AS (
        UPDATE users SET password_hash=?, updated_at=now(),
          email_verified_at=CASE WHEN ? THEN COALESCE(email_verified_at,now()) ELSE email_verified_at END,
          password_changed_at=now(), session_version=session_version+1
        WHERE id IN (SELECT user_id FROM claimed) RETURNING id, email
      ), revoked AS (
        UPDATE api_credentials SET revoked_at=now()
        WHERE user_id IN (SELECT id::text FROM changed) AND revoked_at IS NULL
        RETURNING expires_at
      ), device_grants AS (
        -- A grant approved before the reset would mint a credential after it.
        DELETE FROM agent_authorizations
        WHERE status='approved' AND user_id IN (SELECT id::text FROM changed)
      ), oauth_codes AS (
        DELETE FROM mcp_oauth_codes
        WHERE status='issued' AND user_id IN (SELECT id::text FROM changed)
      ), logged AS (
        INSERT INTO activity_logs(user_id,activity_type,description)
        SELECT id,'password_reset_completed','Password changed via reset link' FROM changed
      ) SELECT id, email, EXISTS (
        SELECT 1 FROM revoked WHERE expires_at IS NULL OR expires_at > now()
      ) AS tokens_revoked FROM changed`)
        .bind(user.id, user.id, await sha256Hex(token), passwordHash, setupLink)
        .first<{ id: number; email: string | null; tokens_revoked: boolean }>()
      })
      if (!changed) return c.json({ error: "Invalid or expired token" }, 400)
      evictUserSessions(user.id)
      if ((!setupLink || changed.tokens_revoked) && changed.email) {
        const delivery = sendPasswordResetConfirmation(c.env, changed.email)
        try {
          c.executionCtx.waitUntil(delivery)
        } catch {
          // Direct requests in tests have no execution context.
          await delivery
        }
      }

      return c.json({
        message: "Password reset successful",
        ...(setupLink ? { tokensRevoked: changed.tokens_revoked } : {}),
      })
    } catch (error) {
      // A wrong authenticator code counts toward the day's cap, here as in settings.
      await noteWrongFactorCode(c, error)
      if(error instanceof Error && ["settings_verification_required","invalid_code","rate_limited"].includes(error.message)) return c.json({error:error.message},403)
      console.error("Password reset error:", error)
      return c.json({ error: "Failed to reset password" }, 500)
    }
  },
)

export default auth
