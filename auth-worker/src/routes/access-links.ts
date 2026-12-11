// AQU-626: authenticated per-user deep links + PIN (fresh-browser / diode-zone
// flow).
//
// Mounted at /api/v2/access-links in src/index.ts. Three routes:
//
//   POST /api/v2/access-links              mint a per-user link + PIN (authed,
//                                          project_lead+ on the target project)
//   POST /api/v2/access-links/:token/redeem   PUBLIC — verify PIN, mint a JWT for
//                                          the bound account, return it
//   POST /api/v2/access-links/:token/revoke   authed — soft-kill a link
//
// Design (decided on AQU-626, "simple, robust, effective, maintained"):
//   * A link binds ONE pre-provisioned account to ONE project. It does not
//     create users — the programme manager provisions translator accounts
//     out-of-band (see auth.ts "Come and See" note) and mints a link per user.
//   * The PIN is the only credential; it is scrypt-hashed exactly like a
//     password (reusing utils/password.ts), never stored in plaintext.
//   * Every redemption failure — unknown token, revoked, expired, locked, or
//     wrong PIN — returns ONE indistinguishable 401. A wrong PIN behaves like a
//     dead link: no oracle to enumerate tokens or confirm PIN correctness.
//   * failed_attempts + locked_until throttle online guessing; with scrypt this
//     makes a short numeric PIN infeasible to brute-force.
//   * The link is REUSABLE — no single-use stamp — so re-opening it after a
//     browser wipe works identically (acceptance criterion 3). revoked_at
//     soft-kills a leaked link.
//   * The bound account's project membership is ensured AT MINT (max-wins,
//     capped at contributor) so redemption is pure authentication and the
//     workspace's normal sync-token path grants read/write on arrival.

import { Hono } from "hono"
import { zValidator } from "@hono/zod-validator"
import { z } from "zod"
import { authMiddleware, type AuthHonoEnv } from "../middleware/auth"
import { projectElevationDenial } from "../services/elevation-gate"
import { auditMembershipChange } from "../services/admin-audit"
import { JWTService } from "../auth/jwt"
import {
  INVITE_MIN_ROLE,
  LINK_ROLE_CAP,
  ROLE,
  type Env,
  type ProjectAccessLinkRow,
} from "../types"
import { resolveProjectRole, isLinkRoleLevel } from "../services/project-permissions"
import { isPlatformAdminEmail } from "../middleware/platform-admin"
import { hashPasswordWerkzeugScrypt, verifyPasswordWerkzeugScrypt } from "../utils/password"
import {
  ACCESS_LINK_REDEEM_MAX_PER_IP,
  countRecentEvents,
  ipIdentifier,
  recordAuthEvent,
} from "../utils/rate-limit"

const accessLinks = new Hono<AuthHonoEnv>()

// AQU-2686: the whole feature sits behind ACCESS_LINKS_ENABLED, off in every
// deployed environment until we know whether it is still needed (AQU-2363) and
// AQU-2592's fix has landed. Registered before the routes, so it runs ahead of
// auth, validation and every DB read: a switched-off feature answers the same
// 404 to everyone and touches nothing. The redeem page shows its usual
// "invalid or expired" copy for any non-2xx, so no client change is needed.
export const ACCESS_LINKS_DISABLED = { error: "PIN access links are switched off." } as const

export function accessLinksEnabled(env: { ACCESS_LINKS_ENABLED?: string }): boolean {
  return env.ACCESS_LINKS_ENABLED === "true"
}

accessLinks.use("*", async (c, next) => {
  if (!accessLinksEnabled(c.env)) {
    c.header("Cache-Control", "no-store")
    return c.json(ACCESS_LINKS_DISABLED, 404)
  }
  await next()
})

// 90-day default lifetime. Longer than the 30-day invite TTL because a diode
// deployment is a standing arrangement, not a one-off join; still bounded so a
// forgotten link eventually dies. Override with `expiresAt` at mint time.
const DEFAULT_LINK_TTL_MS = 90 * 24 * 60 * 60 * 1000

// Online-guessing throttle. After MAX_FAILED_ATTEMPTS wrong PINs the link locks
// for LOCKOUT_MS and redeems as dead until the window passes. A correct PIN
// resets the counter.
const MAX_FAILED_ATTEMPTS = 5
const LOCKOUT_MS = 15 * 60 * 1000
// [Pen test] Auth & session mgmt (2026-10-26): failed_attempts is only reset on
// success, so once past MAX_FAILED_ATTEMPTS every post-lockout wrong guess
// re-locked immediately -- an endless ~96 guesses/day, enough to exhaust a
// 4-digit PIN inside the 90-day TTL. At this lifetime failure count the link
// is revoked outright; the project lead re-mints (a legitimate holder with the
// right PIN never gets near this).
const MAX_LIFETIME_FAILED_ATTEMPTS = 50

// One error for every failure path so a wrong PIN is indistinguishable from a
// dead link (no token/PIN oracle).
const DEAD_LINK = { error: "This link is invalid or has expired." } as const

function clampLinkRole(level: number): number {
  let n = level
  if (n > LINK_ROLE_CAP) n = LINK_ROLE_CAP
  if (n < ROLE.VIEWER) n = ROLE.VIEWER
  if (!isLinkRoleLevel(n)) n = LINK_ROLE_CAP
  return n
}

/**
 * True when the bound account has gained access outside the link's own
 * project/org since mint. Looser than the mint check on purpose: a translator
 * added to a sibling project in the SAME org keeps a working link (no UX
 * regression); membership in another org, or in a project of another org /
 * no org, kills it.
 */
async function hasDivergedFootprint(
  db: Env["AQUILLA_PG"],
  userId: number,
  projectId: string,
): Promise<boolean> {
  const proj = await db
    .prepare("SELECT org_id FROM projects WHERE id = ?")
    .bind(projectId)
    .first<{ org_id: number | null }>()
  const orgId = proj?.org_id ?? null
  const row =
    orgId === null
      ? await db
          .prepare(
            `SELECT 1 FROM project_members WHERE user_id = ? AND project_id != ?
             UNION ALL
             SELECT 1 FROM org_members WHERE user_id = ?`,
          )
          .bind(userId, projectId, userId)
          .first()
      : await db
          .prepare(
            `SELECT 1 FROM project_members pm
               JOIN projects p ON p.id = pm.project_id
              WHERE pm.user_id = ? AND pm.project_id != ?
                AND p.org_id IS DISTINCT FROM ?
             UNION ALL
             SELECT 1 FROM org_members WHERE user_id = ? AND org_id != ?`,
          )
          .bind(userId, projectId, orgId, userId, orgId)
          .first()
  return !!row
}

/**
 * [Pen test] Auth & session (2026-11-16): standing the membership tables do
 * not show. Redeeming a link is a full sign-in as the bound account, and the
 * footprint checks only read `project_members` and `org_members` — so an
 * account with power but no membership row passed as "fresh", and any user
 * could mint a link for it from their own project and sign in as it.
 *
 * A platform admin is the sharpest case (identity is by email; no membership
 * row is needed or usual), and it kills a link at redeem too. The rest apply
 * at mint: an account that has created another project, sits in a team, holds a live API
 * credential, or signs in with Google is somebody's working account, not a
 * translator provisioned for this link.
 */
async function isPlatformAdminAccount(env: Env, userId: number): Promise<boolean> {
  const row = await env.AQUILLA_PG.prepare("SELECT email FROM users WHERE id = ?")
    .bind(userId)
    .first<{ email: string | null }>()
  return !!row?.email && (await isPlatformAdminEmail(env, row.email))
}

async function hasStandingOutsideMemberships(
  env: Env,
  userId: number,
  projectId: string,
): Promise<boolean> {
  if (await isPlatformAdminAccount(env, userId)) return true
  const row = await env.AQUILLA_PG.prepare(
    `SELECT 1 FROM projects WHERE created_by = ? AND id != ?
     UNION ALL
     SELECT 1 FROM group_members WHERE user_id = ?
     UNION ALL
     SELECT 1 FROM api_credentials WHERE user_id = ? AND revoked_at IS NULL`,
  )
    .bind(userId, projectId, userId, String(userId))
    .first()
  if (row) return true
  try {
    return !!(await env.AQUILLA_PG.prepare(
      "SELECT 1 FROM provider_identities WHERE user_id = ?",
    )
      .bind(userId)
      .first())
  } catch {
    // The Google-login migration has not reached this database (see
    // lib/google-login-schema.ts), so no account here signs in with Google.
    return false
  }
}

// ──────────────────────────────────────────────────────────────────────────
// POST /api/v2/access-links — mint a per-user link + PIN.
//
// Body: { projectId, userId, pin, roleLevel?, expiresAt? }
// Caller must hold project_lead+ on the project. The target user must already
// exist (accounts are provisioned out-of-band). Membership is ensured here so
// redemption is pure auth.
// ──────────────────────────────────────────────────────────────────────────

const createSchema = z.object({
  projectId: z.string().min(1).max(256),
  userId: z.number().int().positive(),
  // Numeric PIN, 4–12 digits. Kept simple and typeable on a phone; brute-force
  // resistance comes from scrypt + lockout, not PIN length.
  pin: z.string().regex(/^\d{4,12}$/, "PIN must be 4–12 digits"),
  roleLevel: z.number().int().min(100).max(700).optional(),
  expiresAt: z.string().datetime().optional(),
})

accessLinks.post("/", authMiddleware, zValidator("json", createSchema), async (c) => {
  const caller = c.get("user")
  const { projectId, userId, pin, roleLevel, expiresAt: expiresAtInput } = c.req.valid("json")

  // Permission: same bar as minting a share-link invite.
  const resolved = await resolveProjectRole(c.env, caller, projectId)
  if (!resolved) {
    return c.json({ error: `project not found: ${projectId}` }, 404)
  }
  if (resolved.level < INVITE_MIN_ROLE) {
    return c.json({ error: "role >= project_lead required to mint an access link" }, 403)
  }
  const unelevated = await projectElevationDenial(c, resolved)
  if (unelevated) return unelevated

  // Target account must exist — this flow never creates users.
  const targetUser = await c.env.AQUILLA_PG.prepare(
    "SELECT id, username FROM users WHERE id = ?",
  )
    .bind(userId)
    .first<{ id: number; username: string }>()
  if (!targetUser) {
    return c.json({ error: "target user not found" }, 404)
  }

  // [Pen test] Authorization & access control (2026-09-08): redemption below
  // mints a full, unscoped login session for the bound account — not merely
  // project access. Until now `userId` was trusted at face value, so any
  // project_lead+ caller (trivially every user, via their own personal
  // project) could target an arbitrary numeric userId platform-wide and
  // immediately redeem a real login as that account: full cross-tenant
  // account takeover, IDOR on `userId`. This route's own design comment says
  // a link binds a "pre-provisioned" account — enforce that: the target must
  // not already have a footprint outside this project/org. A genuinely fresh
  // translator account (the intended flow) always clears this; an
  // established account with memberships elsewhere never does.
  const projectOrg = await c.env.AQUILLA_PG.prepare("SELECT org_id FROM projects WHERE id = ?")
    .bind(projectId)
    .first<{ org_id: number | null }>()
  const orgId = projectOrg?.org_id ?? null
  const foreignFootprint =
    orgId === null
      ? await c.env.AQUILLA_PG.prepare(
          `SELECT 1 FROM project_members WHERE user_id = ? AND project_id != ?
           UNION ALL
           SELECT 1 FROM org_members WHERE user_id = ?`,
        )
          .bind(userId, projectId, userId)
          .first()
      : await c.env.AQUILLA_PG.prepare(
          `SELECT 1 FROM project_members WHERE user_id = ? AND project_id != ?
           UNION ALL
           SELECT 1 FROM org_members WHERE user_id = ? AND org_id != ?`,
        )
          .bind(userId, projectId, userId, orgId)
          .first()
  if (foreignFootprint || (await hasStandingOutsideMemberships(c.env, userId, projectId))) {
    return c.json(
      { error: "target user already has access elsewhere on the platform" },
      403,
    )
  }

  const grantedRole = clampLinkRole(roleLevel ?? ROLE.CONTRIBUTOR)

  // Ensure the bound account can actually read/write the project on arrival:
  // upsert membership max-wins (never demote an existing higher grant).
  const existingMember = await c.env.AQUILLA_PG.prepare(
    "SELECT role_level FROM project_members WHERE project_id = ? AND user_id = ?",
  )
    .bind(projectId, userId)
    .first<{ role_level: number }>()
  if (existingMember) {
    if (grantedRole > existingMember.role_level) {
      await c.env.AQUILLA_PG.prepare(
        `UPDATE project_members
            SET role_level = ?, granted_by = ?, granted_at = CURRENT_TIMESTAMP
          WHERE project_id = ? AND user_id = ?`,
      )
        .bind(grantedRole, caller.id, projectId, userId)
        .run()
    }
  } else {
    await c.env.AQUILLA_PG.prepare(
      `INSERT INTO project_members (project_id, user_id, role_level, granted_by)
       VALUES (?, ?, ?, ?)`,
    )
      .bind(projectId, userId, grantedRole, caller.id)
      .run()
  }

  const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "")
  const pinHash = await hashPasswordWerkzeugScrypt(pin)
  const expiresAt = expiresAtInput ?? new Date(Date.now() + DEFAULT_LINK_TTL_MS).toISOString()

  try {
    await c.env.AQUILLA_PG.prepare(
      `INSERT INTO project_access_links
         (token, project_id, user_id, pin_hash, role_level, created_by, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(token, projectId, userId, pinHash, grantedRole, caller.id, expiresAt)
      .run()
  } catch (err) {
    console.error("[access-links] mint failed:", err)
    return c.json({ error: "Failed to create access link" }, 500)
  }
  await auditMembershipChange(c.env, caller, {
    action: "project.access_link.create",
    where: { scope: "project", projectId },
    target: { id: targetUser.id, username: targetUser.username },
    roleBefore: null,
    roleAfter: grantedRole,
  })

  return c.json({
    token,
    projectId,
    userId,
    role: grantedRole,
    expiresAt,
  })
})

// ──────────────────────────────────────────────────────────────────────────
// POST /api/v2/access-links/:token/redeem — PUBLIC.
//
// Body: { pin }. On success mints a JWT for the bound account and returns it
// plus the target project so the fresh browser can land straight in. Every
// failure returns the same 401 DEAD_LINK body (no token/PIN oracle).
// ──────────────────────────────────────────────────────────────────────────

const redeemSchema = z.object({
  pin: z.string().min(1).max(64),
})

accessLinks.post("/:token/redeem", zValidator("json", redeemSchema), async (c) => {
  // Redemption is unauthenticated (the link + PIN IS the auth) and its 401 is
  // heuristically cacheable — never let a browser cache a dead-link verdict.
  c.header("Cache-Control", "no-store")

  if (!c.env.SECRET_KEY || !c.env.ALGORITHM) {
    return c.json({ error: "Authentication is not configured" }, 503)
  }

  const token = c.req.param("token")
  const { pin } = c.req.valid("json")
  const ipIdent = ipIdentifier(c.req.header("CF-Connecting-IP") || "unknown")

  // Per-IP throttle, in addition to the per-token lockout below — checked
  // before touching the DB for the token lookup so a throttled caller can't
  // keep using this endpoint as a token/PIN oracle. See the [Pen test]
  // comment on ACCESS_LINK_REDEEM_MAX_PER_IP for why this exists.
  const ipFailures = await countRecentEvents(c.env.AQUILLA_PG, "access_link_redeem", ipIdent, {
    onlyFailures: true,
  })
  if (ipFailures >= ACCESS_LINK_REDEEM_MAX_PER_IP) {
    return c.json({ error: "Too many attempts. Please try again later." }, 429)
  }

  const link = await c.env.AQUILLA_PG.prepare(
    `SELECT token, project_id, user_id, pin_hash, role_level, created_by,
            created_at, expires_at, revoked_at, failed_attempts, locked_until,
            last_used_at
       FROM project_access_links WHERE token = ?`,
  )
    .bind(token)
    .first<ProjectAccessLinkRow>()

  // Unknown / revoked / expired / locked all collapse to the same dead-link
  // response — no branch is observable to the caller.
  const now = new Date()
  if (!link) {
    await recordAuthEvent(c.env.AQUILLA_PG, "access_link_redeem", ipIdent, false)
    return c.json(DEAD_LINK, 401)
  }
  if (link.revoked_at) {
    await recordAuthEvent(c.env.AQUILLA_PG, "access_link_redeem", ipIdent, false)
    return c.json(DEAD_LINK, 401)
  }
  if (link.expires_at && new Date(link.expires_at) < now) {
    await recordAuthEvent(c.env.AQUILLA_PG, "access_link_redeem", ipIdent, false)
    return c.json(DEAD_LINK, 401)
  }
  if (link.locked_until && new Date(link.locked_until) > now) {
    await recordAuthEvent(c.env.AQUILLA_PG, "access_link_redeem", ipIdent, false)
    return c.json(DEAD_LINK, 401)
  }

  // [Pen test] Auth & session (2026-12-07): charge the guess BEFORE checking
  // it, in one statement that also re-reads the lock. The lock above is judged
  // from the row read at the top of the request, and the failure used to be
  // counted only after the slow hash, so guesses sent together were all
  // compared: the counter was exact (2026-07-27) but the five-guess lock held
  // nothing back. Redeeming mints a full session for the bound account, so the
  // lock is the only thing between a short PIN and that account. Same shape as
  // the checking-link join (sync-worker/src/checking/route.ts). A correct PIN
  // clears the charge below, as it always cleared the count.
  let charged = false
  try {
    charged = !!(await c.env.AQUILLA_PG.prepare(
      `UPDATE project_access_links
          SET failed_attempts = failed_attempts + 1,
              locked_until = CASE
                WHEN failed_attempts + 1 >= ? THEN ?
                ELSE locked_until
              END
        WHERE token = ? AND revoked_at IS NULL
          AND (locked_until IS NULL OR locked_until <= now())
        RETURNING token`,
    )
      .bind(MAX_FAILED_ATTEMPTS, new Date(Date.now() + LOCKOUT_MS).toISOString(), token)
      .first())
  } catch (err) {
    // An uncharged guess is not compared: fail closed.
    console.error("[access-links] attempt charge failed:", err)
  }

  let pinOk = false
  if (charged) {
    try {
      pinOk = await verifyPasswordWerkzeugScrypt(pin, link.pin_hash)
    } catch (err) {
      // A corrupt stored hash is an ops problem, not a caller-visible one.
      console.error("[access-links] PIN verify failed:", err)
      pinOk = false
    }
  }

  if (!pinOk) {
    // Lifetime cap: a wrong guess that brings the count to the cap kills the
    // link. Kept out of the charge so a correct PIN never revokes its own link.
    if (charged) {
      try {
        await c.env.AQUILLA_PG.prepare(
          `UPDATE project_access_links SET revoked_at = CURRENT_TIMESTAMP
            WHERE token = ? AND revoked_at IS NULL AND failed_attempts >= ?`,
        )
          .bind(token, MAX_LIFETIME_FAILED_ATTEMPTS)
          .run()
      } catch (err) {
        console.error("[access-links] lifetime cap check failed:", err)
      }
    }
    await recordAuthEvent(c.env.AQUILLA_PG, "access_link_redeem", ipIdent, false)
    return c.json(DEAD_LINK, 401)
  }

  // Success: clear the throttle, stamp last use, mint a session for the bound
  // account. The account's username is the JWT `sub`; the workspace's normal
  // sync-token path re-resolves its project role on arrival.
  const boundUser = await c.env.AQUILLA_PG.prepare(
    "SELECT username FROM users WHERE id = ?",
  )
    .bind(link.user_id)
    .first<{ username: string }>()
  if (!boundUser) {
    // Bound account was deleted after mint — the link is dead.
    await recordAuthEvent(c.env.AQUILLA_PG, "access_link_redeem", ipIdent, false)
    return c.json(DEAD_LINK, 401)
  }

  // [Pen test] Authorization & access control (2026-10-20): the mint-time
  // footprint check only holds while the account stays a pure translator
  // account. Redemption mints a FULL login session, so a link outliving the
  // account's "fresh" status (up to 90 days) let whoever holds the PIN —
  // typically the minting project lead — sign in as a user who has since
  // joined other orgs/projects. Re-check at redeem; a diverged account's link
  // is dead (indistinguishable from any other dead link).
  // Becoming a platform admin diverges too, and writes no membership row.
  if (
    (await hasDivergedFootprint(c.env.AQUILLA_PG, link.user_id, link.project_id)) ||
    (await isPlatformAdminAccount(c.env, link.user_id))
  ) {
    await recordAuthEvent(c.env.AQUILLA_PG, "access_link_redeem", ipIdent, false)
    return c.json(DEAD_LINK, 401)
  }
  await recordAuthEvent(c.env.AQUILLA_PG, "access_link_redeem", ipIdent, true)

  try {
    await c.env.AQUILLA_PG.prepare(
      `UPDATE project_access_links
          SET failed_attempts = 0, locked_until = NULL, last_used_at = CURRENT_TIMESTAMP
        WHERE token = ?`,
    )
      .bind(token)
      .run()
  } catch (err) {
    console.error("[access-links] last-use stamp failed:", err)
  }

  const jwtService = new JWTService(c.env)
  const accessToken = await jwtService.createAccessToken(boundUser.username, undefined, link.user_id)
  return c.json({
    access_token: accessToken,
    token_type: "bearer",
    username: boundUser.username,
    project_id: link.project_id,
  })
})

// ──────────────────────────────────────────────────────────────────────────
// POST /api/v2/access-links/:token/revoke — authed, project_lead+ on the
// link's project. Soft-kills a leaked link.
// ──────────────────────────────────────────────────────────────────────────

accessLinks.post("/:token/revoke", authMiddleware, async (c) => {
  const caller = c.get("user")
  const token = c.req.param("token")

  const link = await c.env.AQUILLA_PG.prepare(
    "SELECT project_id, user_id, role_level, revoked_at FROM project_access_links WHERE token = ?",
  )
    .bind(token)
    .first<{ project_id: string; user_id: number; role_level: number; revoked_at: string | null }>()
  if (!link) {
    return c.json({ error: "Access link not found" }, 404)
  }

  const resolved = await resolveProjectRole(c.env, caller, link.project_id)
  if (!resolved || resolved.level < INVITE_MIN_ROLE) {
    return c.json({ error: "role >= project_lead required to revoke an access link" }, 403)
  }
  const unelevated = await projectElevationDenial(c, resolved)
  if (unelevated) return unelevated

  if (!link.revoked_at) {
    await c.env.AQUILLA_PG.prepare(
      "UPDATE project_access_links SET revoked_at = CURRENT_TIMESTAMP WHERE token = ?",
    )
      .bind(token)
      .run()
    await auditMembershipChange(c.env, caller, {
      action: "project.access_link.revoke",
      where: { scope: "project", projectId: link.project_id },
      target: { id: Number(link.user_id) },
      roleBefore: Number(link.role_level),
      roleAfter: null,
    })
  }

  return c.json({ token, revoked: true })
})

export default accessLinks
