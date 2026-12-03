import { requireSettingsProof } from "../lib/account-security"
import { accountMutation } from "../lib/account-mutation"
import { legacyD1Config } from "./auth"
import { hasLegacyIdentityCollision } from "../services/frontier-d1"
import { Hono, type Context } from "hono"
import { zValidator } from "@hono/zod-validator"
import { z } from "zod"
import { bodyLimit } from "hono/body-limit"
import { authMiddleware, type AuthHonoEnv } from "../middleware/auth"
import { verifyPassword } from "../utils/password"
import {
  parseAdminEmails,
  hasActiveElevation,
} from "../middleware/platform-admin"
import { checkDevAccess } from "../services/dev-access"
import {
  countRecentEvents,
  recordAuthEvent,
  userIdentifier,
  EMAIL_CHANGE_DAY_MINUTES,
  EMAIL_CHANGE_MAX_WRONG_CODES_PER_DAY,
  EMAIL_CHANGE_MAX_SENDS_PER_DESTINATION_PER_DAY,
} from "../utils/rate-limit"
import { sha256Hex } from "../../../db/shared/api-credentials"
import { evictUserSessions } from "../lib/session-cache"

function sixDigitCode(): string {
  const values = new Uint32Array(1)
  do { crypto.getRandomValues(values) } while (values[0] >= 4294000000)
  return String(values[0] % 1_000_000).padStart(6, "0")
}

// A keyed digest prevents offline enumeration of the small code space from a DB copy.
// Version the proof so requests issued by the former Google-proof flow cannot
// survive this policy change; they must restart with an Aquilla password.
async function codeHash(secret: string, userId: number, code: string): Promise<string> {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(`email-change:password-v1:${userId}:${code}`))
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("")
}

const routes = new Hono<AuthHonoEnv>()
routes.use(
  "*",
  bodyLimit({ maxSize: 8192 }),
  authMiddleware,
  async (c, next) => {
    c.header("Cache-Control", "no-store")
    await requireSettingsProof(c)
    await next()
  },
)
async function account(c: Context<AuthHonoEnv>) {
  return c.env.AQUILLA_PG.prepare(
    `SELECT id,email,password_hash,session_version,
    EXISTS(SELECT 1 FROM platform_admins WHERE email=LOWER(users.email)) AS admin
    FROM users WHERE id=?`,
  )
    .bind(c.get("user").id)
    .first<{
      id: number
      email: string
      password_hash: string | null
      session_version: number
      admin: boolean
    }>()
}
async function guard(
  c: Context<AuthHonoEnv>,
  old: NonNullable<Awaited<ReturnType<typeof account>>>,
  email: string,
) {
  const legacy = legacyD1Config(c.env)
  if (legacy && await hasLegacyIdentityCollision(legacy,email,email)) return "email_unavailable"
  const bootstrap = parseAdminEmails(c.env)
  if (bootstrap.has(old.email.toLowerCase()) || bootstrap.has(email))
    return "administrator_coordination_required"
  if (old.admin && !(await hasActiveElevation(c)))
    return "admin_verification_required"
  if (
    await c.env.AQUILLA_PG.prepare(
      "SELECT 1 FROM users WHERE (LOWER(email)=? OR LOWER(username)=?) AND id<>?",
    )
      .bind(email, email, old.id)
      .first()
  )
    return "email_unavailable"
  if (
    await c.env.AQUILLA_PG.prepare(
      "SELECT 1 FROM platform_admins WHERE email=?",
    )
      .bind(email)
      .first()
  )
    return "email_unavailable"
  // Database admins retain their grant in the same statement as the email.
  // KV is not transactional with Postgres: never silently migrate or grant access.
  if (!old.admin && !(await checkDevAccess(c.env, email)).allowed)
    return "destination_dev_access_required"
  return null
}
const wrongCodesToday = (db: Parameters<typeof countRecentEvents>[0], userId: number) =>
  countRecentEvents(db, "email_change_confirm", userIdentifier(userId), {
    onlyFailures: true, windowMinutes: EMAIL_CHANGE_DAY_MINUTES,
  })
const requestSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(1024).optional(),
})
routes.post("/request", zValidator("json", requestSchema), async (c) => {
  const old = await account(c)
  if (!old) return c.json({ error: "session_expired" }, 401)
  const key = `email-change:${old.id}`
  if (
    (await countRecentEvents(c.env.AQUILLA_PG, "social_link", key, {
      onlyFailures: false,
    })) >= 5
  )
    return c.json({ error: "rate_limited" }, 429)
  await recordAuthEvent(c.env.AQUILLA_PG, "social_link", key, true)
  const { email, password } = c.req.valid("json")
  if (email === old.email.toLowerCase())
    return c.json({ error: "email_unchanged" }, 400)
  const refusal = await guard(c, old, email)
  if (refusal) return c.json({ error: refusal }, 403)
  if (!old.password_hash) return c.json({ error: "password_required" }, 409)
  if (!password || !(await verifyPassword(password, old.password_hash)).isValid)
    return c.json({ error: "incorrect_password" }, 401)
  if (!c.env.EMAIL) return c.json({ error: "email_delivery_unavailable" }, 503)
  // Day-long caps (utils/rate-limit.ts): no new code once this account has
  // spent its wrong guesses, and a bounded number of mails to one address
  // whichever accounts ask.
  const destination = `email-change:${await sha256Hex(email)}`
  if (
    (await wrongCodesToday(c.env.AQUILLA_PG, old.id)) >= EMAIL_CHANGE_MAX_WRONG_CODES_PER_DAY ||
    (await countRecentEvents(c.env.AQUILLA_PG, "email_change_destination", destination, {
      onlyFailures: false, windowMinutes: EMAIL_CHANGE_DAY_MINUTES,
    })) >= EMAIL_CHANGE_MAX_SENDS_PER_DESTINATION_PER_DAY
  )
    return c.json({ error: "rate_limited" }, 429)
  await recordAuthEvent(c.env.AQUILLA_PG, "email_change_destination", destination, true)
  const token = sixDigitCode()
  const hash = await codeHash(c.env.SECRET_KEY, old.id, token)
  const saved = await c.env.AQUILLA_PG.prepare(
    `INSERT INTO email_change_requests(user_id,old_email,new_email,session_version,token_hash,expires_at)
    SELECT id,email,?,session_version,?,now()+interval '15 minutes' FROM users
    WHERE id=? AND email=? AND session_version=? AND password_hash IS NOT DISTINCT FROM ?
    ON CONFLICT(user_id) DO UPDATE SET old_email=excluded.old_email,new_email=excluded.new_email,
    session_version=excluded.session_version,token_hash=excluded.token_hash,expires_at=excluded.expires_at,confirmation_attempts=0 RETURNING user_id`,
  )
    .bind(
      email,
      hash,
      old.id,
      old.email,
      old.session_version,
      old.password_hash,
    )
    .first()
  if (!saved) return c.json({ error: "restart" }, 409)
  try {
    await c.env.EMAIL.send({
      from: c.env.EMAIL_FROM || "noreply@support.aquilla.app",
      to: [email],
      subject: "Confirm your Aquilla email change",
      text: `Enter this verification code in Aquilla to change your account email: ${token}\nIt expires in 15 minutes. If you did not request this, ignore this email.`,
    })
  } catch {
    await c.env.AQUILLA_PG.prepare(
      "DELETE FROM email_change_requests WHERE user_id=? AND token_hash=?",
    )
      .bind(old.id, hash)
      .run()
    return c.json({ error: "email_delivery_unavailable" }, 503)
  }
  return c.json({ sent: true })
})
routes.post(
  "/confirm",
  zValidator(
    "json",
    z.object({
      token: z
        .string()
        .trim()
        .regex(/^[0-9]{6}$/),
    }),
  ),
  async (c) => {
    const old = await account(c)
    if (!old) return c.json({ error: "session_expired" }, 401)
    if ((await wrongCodesToday(c.env.AQUILLA_PG, old.id)) >= EMAIL_CHANGE_MAX_WRONG_CODES_PER_DAY)
      return c.json({ error: "rate_limited" }, 429)
    const hash = await codeHash(c.env.SECRET_KEY, old.id, c.req.valid("json").token)
    const pending = await c.env.AQUILLA_PG.prepare(
      `UPDATE email_change_requests SET confirmation_attempts=confirmation_attempts+1
       WHERE user_id=? AND expires_at>now() AND confirmation_attempts<5
       RETURNING new_email,token_hash`,
    )
      .bind(old.id)
      .first<{ new_email: string; token_hash: string }>()
    if (!pending || pending.token_hash !== hash) {
      // Only a guess that was actually compared counts toward the day's cap.
      if (pending) await recordAuthEvent(c.env.AQUILLA_PG, "email_change_confirm", userIdentifier(old.id), false)
      return c.json({ error: "invalid_or_expired_code" }, 400)
    }
    const refusal = await guard(c, old, pending.new_email)
    if (refusal) return c.json({ error: refusal }, 403)
    try {
      const changed = await accountMutation(c.env.AQUILLA_PG, old.id, async tx => { await requireSettingsProof(c,tx); return tx.prepare(
        `WITH changed AS (
      UPDATE users u SET email=r.new_email,email_verified_at=now(),email_changed_at=now(),updated_at=now(),
        password_changed_at=now(),session_version=u.session_version+1
      FROM email_change_requests r WHERE u.id=? AND r.user_id=u.id AND r.token_hash=? AND r.expires_at>now()
        AND u.email=r.old_email AND u.session_version=r.session_version AND u.password_hash IS NOT NULL
        AND EXISTS(SELECT 1 FROM platform_admins WHERE email=LOWER(u.email))=?
        AND NOT EXISTS(SELECT 1 FROM platform_admins WHERE email=r.new_email)
        AND NOT EXISTS(SELECT 1 FROM users other WHERE other.id<>u.id AND LOWER(other.username)=r.new_email)
      RETURNING u.id,u.email
    ), grants AS (UPDATE platform_admins SET email=(SELECT email FROM changed)
      WHERE email=LOWER(?) AND EXISTS(SELECT 1 FROM changed) RETURNING email),
    google_links AS (DELETE FROM provider_identities WHERE provider='google' AND user_id IN(SELECT id FROM changed) RETURNING subject),
    google_flows AS (DELETE FROM social_login_flows WHERE EXISTS(SELECT 1 FROM changed)
      AND (LOWER(email)=LOWER(?) OR subject IN(SELECT subject FROM google_links))),
    requests AS (DELETE FROM email_change_requests WHERE user_id IN(SELECT id FROM changed)),
    resets AS (DELETE FROM password_reset_tokens WHERE user_id IN(SELECT id FROM changed)),
    verification AS (DELETE FROM email_verification_tokens WHERE user_id IN(SELECT id FROM changed)),
    elevation AS (DELETE FROM admin_elevations WHERE user_id IN(SELECT id FROM changed)),
    credentials AS (UPDATE api_credentials SET revoked_at=COALESCE(revoked_at,now()) WHERE user_id IN(SELECT id::text FROM changed)),
    device_grants AS (DELETE FROM agent_authorizations WHERE status='approved' AND user_id IN(SELECT id::text FROM changed)),
    oauth_codes AS (DELETE FROM mcp_oauth_codes WHERE status='issued' AND user_id IN(SELECT id::text FROM changed)),
    audit AS (INSERT INTO activity_logs(user_id,activity_type,description) SELECT id,'email_changed','Verified account email change' FROM changed)
    SELECT id FROM changed`,
      )
        .bind(old.id, hash, old.admin, old.email, old.email)
        .first() })
      if (!changed) return c.json({ error: "restart" }, 409)
      evictUserSessions(old.id)
      // [Pen test] Auth & session (2026-11-16): tell the mailbox that just lost
      // the account. The code only ever went to the NEW address, so someone
      // holding a stolen session and password could move the account (and its
      // password recovery) away without the owner hearing of it. Best-effort:
      // the change is already committed, and delivery must not undo or delay it.
      const notice = (async () => {
        try {
          await c.env.EMAIL?.send({
            from: c.env.EMAIL_FROM || "noreply@support.aquilla.app",
            to: [old.email],
            subject: "Your Aquilla account email was changed",
            text: "The email address on your Aquilla account was just changed, and this address no longer signs in to it or receives its password resets.\nIf you made this change, there is nothing to do. If you did not, contact Aquilla support straight away.",
          })
        } catch {
          console.warn("[email-change] old-address notice failed (non-fatal)")
        }
      })()
      try { c.executionCtx.waitUntil(notice) } catch { await notice }
      return c.json({ changed: true, login_required: true })
    } catch (error) {
      if (error instanceof Error && ["settings_verification_required", "fresh_verification_required"].includes(error.message)) throw error
      return c.json({ error: "email_unavailable" }, 409)
    }
  },
)
export default routes
