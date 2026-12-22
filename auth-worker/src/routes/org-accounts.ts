/**
 * Accounts an organization creates for its own people, and their rescue.
 *
 *   POST /api/v2/orgs/:orgId/accounts
 *     An org Maintainer or Owner creates an account for a team member:
 *     username, email and org role. The account has NO password. The member is
 *     an org member at once, and is mailed a single-use link to choose a
 *     password. Nobody, the creator included, ever holds a password for it.
 *
 *   GET  /api/v2/orgs/:orgId/accounts
 *     The accounts this organization created that the caller may rescue.
 *
 *   POST /api/v2/orgs/:orgId/accounts/:userId/rescue
 *     Mints a new set-password link for one of those accounts, for a member
 *     who can no longer get in. The link is mailed to the account's address,
 *     and returned to the rescuer to hand over when the mailbox is the thing
 *     that was lost.
 *
 * Why rescue is tied to `users.created_in_org_id` and not to org membership:
 * a rescue link is the power to sign in as the account. An org's authority
 * over an account it made for someone is the product decision here (Ryder,
 * 2026-12-04; this replaces the SWARM-TODO in routes/auth.ts). It has no such
 * authority over an account somebody registered themselves and later joined
 * the org with, so those are never rescuable. The same reasoning withholds
 * the copyable link (the mailed one still goes out) once an org-created
 * account has standing outside this org (services/org-account-rescue.ts).
 * Otherwise this org's owner could read another organization's work through
 * it. The same question is asked again when a rescue link is redeemed.
 */
import { Hono, type Context } from "hono"
import { zValidator } from "@hono/zod-validator"
import { z } from "zod"
import { sha256Hex } from "../../../db/shared/api-credentials"
import { accountMutation } from "../lib/account-mutation"
import { authMiddleware, type AuthHonoEnv } from "../middleware/auth"
import { isPlatformAdminEmail, parseAdminEmails } from "../middleware/platform-admin"
import { auditMembershipChange } from "../services/admin-audit"
import { checkDevAccess } from "../services/dev-access"
import { sendAccountLinkEmail } from "../services/email"
import { hasLegacyIdentityCollision } from "../services/frontier-d1"
import { hasStandingOutsideOrg } from "../services/org-account-rescue"
import { getOrgMemberRole } from "../services/org-permissions"
import { ROLE, type Env } from "../types"
import { countRecentEvents, recordAuthEvent, userIdentifier } from "../utils/rate-limit"
import { isAcceptableUsername, legacyD1Config } from "./auth"

/** How long each link lasts. The first link arrives unasked, often to someone
 *  offline, and only ever by mail, so it gets a week. A rescue link is also
 *  shown to the rescuer, so it gets the 24 hours of a self-requested reset. */
export const ACCOUNT_LINK_TTL_MS = {
  account_setup: 7 * 24 * 60 * 60 * 1000,
  rescue: 24 * 60 * 60 * 1000,
} as const
const CREATE_MAX_PER_HOUR = 50
const RESCUE_MAX_PER_ACCOUNT_PER_HOUR = 5
const HOUR = { onlyFailures: false, windowMinutes: 60 } as const

/**
 * The caller's own org_members role, when it is Maintainer or above. Platform
 * admin power does not count here, elevated or not: these routes create
 * identities and hand out the means to sign in as them, and the external
 * Agent API already rules that platform admin "confers no cross-tenant
 * governance authority" (sync-worker org-members-engine.ts). An operator who
 * needs this in an organization is added to it like anyone else.
 */
async function maintainerRole(c: Context<AuthHonoEnv>, orgId: number): Promise<number | Response> {
  const role = (await getOrgMemberRole(c.env, orgId, c.get("user").id)) ?? 0
  if (role >= ROLE.MAINTAINER) return role
  return c.json({ error: "org role >= maintainer required", code: "forbidden" }, 403)
}

const orgAccounts = new Hono<AuthHonoEnv>()

const createBody = z.object({
  username: z.string().min(3).max(50).refine(isAcceptableUsername, {
    message: "Username contains invisible or control characters",
  }),
  email: z.string().email(),
  // Never Owner: an organization is not handed over through a created account.
  // Every caller is at least a Maintainer, so no role here is above the caller's.
  role: z.number().int().min(ROLE.VIEWER).max(ROLE.MAINTAINER).refine((n) => n % 100 === 0, {
    message: "role must be a canonical role level",
  }),
})

function parseOrgId(c: Context<AuthHonoEnv>): number | null {
  const orgId = Number(c.req.param("orgId"))
  return Number.isSafeInteger(orgId) && orgId > 0 ? orgId : null
}

/**
 * Would creating this username/email collide with, or impersonate, an
 * identity that already exists or is reserved? The same refusals as
 * POST /auth/register, which this must not be a way around.
 */
async function identityRefusal(
  env: Env,
  username: string,
  email: string,
): Promise<"taken" | "dev_access" | "unavailable" | null> {
  const u = username.trim().toLowerCase()
  const e = email.trim().toLowerCase()
  if (env.ENVIRONMENT !== "production") {
    const reserved = parseAdminEmails(env)
    if (reserved.has(e) || reserved.has(u)) return "taken"
  }
  const admin = await env.AQUILLA_PG.prepare(
    "SELECT 1 AS ok FROM platform_admins WHERE email = ? OR email = ?",
  )
    .bind(e, u)
    .first<{ ok: number }>()
  if (admin) return "taken"
  if (!(await checkDevAccess(env, email)).allowed) return "dev_access"
  // Username and email are cross-checked, as at sign-up: login resolves a
  // username before an email, so a username equal to someone's email would
  // shadow that person's login.
  const existing = await env.AQUILLA_PG.prepare(
    "SELECT id FROM users WHERE LOWER(username) IN (?, ?) OR LOWER(email) IN (?, ?)",
  )
    .bind(u, e, u, e)
    .first<{ id: number }>()
  if (existing) return "taken"
  try {
    const d1 = legacyD1Config(env)
    if (d1 && (await hasLegacyIdentityCollision(d1, username, email))) return "taken"
  } catch {
    // Fail closed, as sign-up does: the legacy reservation source is down.
    return "unavailable"
  }
  return null
}

function accountLink(env: Env, token: string, username: string, setup: boolean) {
  const base = env.BASE_URL || "https://aquilla.app"
  return `${base}/reset-password?token=${token}&username=${encodeURIComponent(username)}`
    + (setup ? "&setup=1" : "")
}

async function orgName(env: Env, orgId: number): Promise<string | null> {
  const row = await env.AQUILLA_PG.prepare("SELECT name FROM organizations WHERE id = ?")
    .bind(orgId)
    .first<{ name: string | null }>()
  return row ? (row.name ?? "your organization") : null
}

orgAccounts.post("/:orgId/accounts", authMiddleware, zValidator("json", createBody), async (c) => {
  const caller = c.get("user")
  const orgId = parseOrgId(c)
  if (orgId == null) return c.json({ error: "invalid orgId" }, 400)
  const callerRole = await maintainerRole(c, orgId)
  if (typeof callerRole !== "number") return callerRole
  const name = await orgName(c.env, orgId)
  if (name == null) return c.json({ error: "organization not found" }, 404)

  const body = c.req.valid("json")
  const username = body.username
  const email = body.email.trim()

  const limitKey = userIdentifier(caller.id)
  if ((await countRecentEvents(c.env.AQUILLA_PG, "org_account_create", limitKey, HOUR)) >= CREATE_MAX_PER_HOUR) {
    return c.json({ error: "Too many accounts created. Please try again later.", code: "rate_limited" }, 429)
  }
  await recordAuthEvent(c.env.AQUILLA_PG, "org_account_create", limitKey, true)

  const refusal = await identityRefusal(c.env, username, email)
  if (refusal === "taken") {
    return c.json({ error: "An account with this username or email already exists", code: "account_exists" }, 409)
  }
  if (refusal === "dev_access") {
    return c.json({ error: "This email is not on the access list for this environment", code: "dev_access_restricted" }, 403)
  }
  if (refusal === "unavailable") {
    return c.json({ error: "Account creation is temporarily unavailable", code: "unavailable" }, 503)
  }

  // A failure to save the initial link must leave account creation retryable.
  const token = crypto.randomUUID()
  const hash = await sha256Hex(token)
  let created: { id: number } | null
  try {
    created = await c.env.AQUILLA_PG.prepare(
      `WITH account AS (
         INSERT INTO users (username, email, password_hash, created_by_user_id, created_in_org_id)
         VALUES (?, ?, NULL, ?, ?) RETURNING id, email
       ), membership AS (
         INSERT INTO org_members (org_id, user_id, role_level, granted_by)
         SELECT ?, id, ?, ? FROM account
       ), setup AS (
         INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, email_at_issue, origin)
         SELECT id, ?, now() + ?::int * interval '1 millisecond', email, 'account_setup' FROM account
       ) SELECT id FROM account`,
    )
      .bind(username, email, caller.id, orgId, orgId, body.role, caller.id, hash, ACCOUNT_LINK_TTL_MS.account_setup)
      .first<{ id: number }>()
  } catch (err) {
    const message = String(err instanceof Error ? err.message : err)
    // The unique indexes are the real guard against a concurrent twin.
    if (message.includes("duplicate key")) {
      return c.json({ error: "An account with this username or email already exists", code: "account_exists" }, 409)
    }
    // A database the migrations have not reached: 0199 lets an account have
    // no password, 0219 adds the creator columns. Say "unavailable", as the
    // Google sign-up does for the same reason, rather than a bare 500.
    if (message.includes("password_hash") || message.includes("created_by_user_id") || message.includes("created_in_org_id")) {
      console.error("[org-accounts] schema not ready for org-created accounts (migrations 0199, 0219):", message)
      return c.json({ error: "Account creation is temporarily unavailable", code: "unavailable" }, 503)
    }
    throw err
  }
  if (!created) throw new Error("account insert returned no row")

  const link = accountLink(c.env, token, username, true)
  const emailSent = await sendAccountLinkEmail(c.env, "setup", email, link, {
    orgName: name, actor: caller.username, username,
  })
  await c.env.AQUILLA_PG.prepare(
    "INSERT INTO activity_logs (user_id, activity_type, description) VALUES (?, 'register', ?)",
  )
    .bind(created.id, `Account created by ${caller.username} for ${name}`)
    .run()
    .catch((err: unknown) => console.warn("[org-accounts] activity log failed (non-fatal):", err))
  await auditMembershipChange(c.env, caller, {
    action: "org.member.add",
    where: { scope: "org", orgId },
    target: { id: created.id, username },
    roleBefore: null,
    roleAfter: body.role,
  })

  // The link itself is not returned: the first link reaches the member by
  // mail only, which is what lets redeeming it count as verifying the address.
  // When the mail did not go out, the caller rescues the account for a link.
  return c.json({ userId: created.id, username, email, role: body.role, emailSent }, 201)
})

interface CreatedAccountRow {
  id: number
  username: string
  email: string
  created_by_user_id: number | null
  has_password: boolean
  role_level: number
}

/** The org-created accounts, still members here, that this caller may rescue. */
async function rescuableAccounts(
  c: Context<AuthHonoEnv>,
  orgId: number,
  onlyUserId?: number,
): Promise<{ callerRole: number; rows: CreatedAccountRow[] } | Response> {
  const caller = c.get("user")
  const callerRole = await maintainerRole(c, orgId)
  if (typeof callerRole !== "number") return callerRole
  let results: CreatedAccountRow[]
  try {
    ({ results } = await c.env.AQUILLA_PG.prepare(
      `SELECT u.id, u.username, u.email, u.created_by_user_id,
              (u.password_hash IS NOT NULL) AS has_password, m.role_level
         FROM users u JOIN org_members m ON m.user_id = u.id AND m.org_id = ?
        WHERE u.created_in_org_id = ? AND (?::bigint IS NULL OR u.id = ?::bigint)
        ORDER BY LOWER(u.username)`,
    )
      .bind(orgId, orgId, onlyUserId ?? null, onlyUserId ?? null)
      .all<CreatedAccountRow>())
  } catch (err) {
    const message = String(err instanceof Error ? err.message : err)
    // A database migration 0219 has not reached has no org-created accounts
    // to list or rescue. Say "unavailable", as account creation does there,
    // rather than a bare 500 on a page that loads this for every Maintainer.
    if (message.includes("created_by_user_id") || message.includes("created_in_org_id")) {
      console.error("[org-accounts] schema not ready for org-created accounts (migration 0219):", message)
      return c.json({ error: "Account rescue is temporarily unavailable", code: "unavailable" }, 503)
    }
    throw err
  }
  // An Owner rescues any account the org created; a Maintainer only the ones
  // they created themselves. Either way never a peer or a superior: an account
  // later promoted to the caller's own level is out of the caller's reach.
  const rows = results.filter((row) =>
    Number(row.id) !== caller.id
    && Number(row.role_level) < callerRole
    && (callerRole >= ROLE.OWNER || Number(row.created_by_user_id) === caller.id))
  return { callerRole, rows }
}

orgAccounts.get("/:orgId/accounts", authMiddleware, async (c) => {
  const orgId = parseOrgId(c)
  if (orgId == null) return c.json({ error: "invalid orgId" }, 400)
  const found = await rescuableAccounts(c, orgId)
  if (found instanceof Response) return found
  return c.json({
    accounts: found.rows.map((row) => ({
      userId: String(row.id),
      username: row.username,
      passwordSet: Boolean(row.has_password),
    })),
  })
})

orgAccounts.post("/:orgId/accounts/:userId/rescue", authMiddleware, async (c) => {
  const caller = c.get("user")
  const orgId = parseOrgId(c)
  if (orgId == null) return c.json({ error: "invalid orgId" }, 400)
  const rawUserId = c.req.param("userId") ?? ""
  // One answer for every miss, so the route says nothing about accounts the
  // caller may not rescue (including whether they exist).
  const denied = () => c.json({ error: "this account cannot be rescued from this organization", code: "not_rescuable" }, 403)
  if (!/^\d{1,18}$/.test(rawUserId)) return denied()
  const found = await rescuableAccounts(c, orgId, Number(rawUserId))
  if (found instanceof Response) return found
  const target = found.rows[0]
  if (!target) return denied()
  if (await isPlatformAdminEmail(c.env, target.email)) return denied()
  const name = await orgName(c.env, orgId)
  if (name == null) return denied()

  const limitKey = userIdentifier(target.id)
  if ((await countRecentEvents(c.env.AQUILLA_PG, "org_account_rescue", limitKey, HOUR)) >= RESCUE_MAX_PER_ACCOUNT_PER_HOUR) {
    return c.json({ error: "Too many rescue links for this account. Please try again later.", code: "rate_limited" }, 429)
  }
  await recordAuthEvent(c.env.AQUILLA_PG, "org_account_rescue", limitKey, true)

  const account = { id: Number(target.id), username: target.username, email: target.email }
  // Asked before the link is minted. A link the rescuer is shown is marked
  // 'rescue' and is checked again when it is used. A link that is only mailed
  // is an ordinary reset link: it reaches nobody but the mailbox, so it must
  // keep working for the holder.
  const outside = await hasStandingOutsideOrg(c.env, account.id, orgId)
  const token = crypto.randomUUID()
  const hash = await sha256Hex(token)
  const issued = await accountMutation(c.env.AQUILLA_PG, account.id, async tx => {
    const current = await tx.prepare(
      "SELECT id FROM users WHERE id = ? AND email = ? AND username = ? AND NOT password_login_disabled",
    ).bind(account.id, account.email, account.username).first()
    if (!current) return false
    // Keep the required activity record and replacement link atomic.
    await tx.prepare(
      "INSERT INTO activity_logs (user_id, activity_type, description) VALUES (?, 'password_reset_requested', ?)",
    ).bind(account.id, `Set-password link created by ${caller.username} (${name})`).run()
    await tx.prepare("DELETE FROM password_reset_tokens WHERE user_id = ?").bind(account.id).run()
    await tx.prepare(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, email_at_issue, origin)
       VALUES (?, ?, now() + ?::int * interval '1 millisecond', ?, ?)`,
    ).bind(account.id, hash, ACCOUNT_LINK_TTL_MS.rescue, account.email, outside ? null : "rescue").run()
    return true
  })
  if (!issued) return denied()
  const link = accountLink(c.env, token, account.username, false)
  const emailSent = await sendAccountLinkEmail(c.env, "rescue", target.email, link, {
    orgName: name, actor: caller.username, username: target.username,
  })
  c.header("Cache-Control", "no-store")
  return c.json({
    username: target.username,
    emailSent,
    link: outside ? null : link,
    linkWithheld: outside ? "outside_access" : null,
  })
})

export default orgAccounts
