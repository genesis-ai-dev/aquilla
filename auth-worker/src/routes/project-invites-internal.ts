// Server-to-server project invite for the external Agent API (AQU-2966).
//
//   POST /api/v2/internal/projects/:projectId/invites  { email, role }
//     → { status: "invited" | "already_pending", emailed, expiresAt }
//
// The connector's InviteMember takes an email address. When no account has
// proven it owns that address, the person gets the same emailed invite the app
// sends. The invite row, its audit entry and the email template live in this
// worker, so sync-worker bridges the commit here (same shared-secret pattern as
// knowledge-internal.ts) instead of building a second sender.
//
// Authorization: SYNC_SECRET_KEY proves the caller is sync-worker.
// `x-acting-user-id` names who the invite is from and grants nothing: the role
// is resolved live, at MAINTAINER, the floor of every Agent API membership
// command.
//
// The link token is never returned: it is a credential for the invitee, and the
// assistant has no use for it.

import { Hono } from "hono"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import { z } from "zod"
import type { AuthHonoEnv } from "../middleware/auth"
import { LINK_ROLE_CAP, ROLE, type AuthUser } from "../types"
import { isLinkRoleLevel } from "../services/project-permissions"
import { secureCompare } from "../utils/secure-compare"
import { resolveProjectRoleShared } from "../../../db/shared/project-roles"
import { findPendingProjectInvite } from "../../../db/shared/pending-invites"
import {
  DEFAULT_INVITE_TTL_DAYS,
  emailProjectInvite,
  insertProjectInvite,
} from "../services/project-invite-create"

const projectInvitesInternal = new Hono<AuthHonoEnv>()

const bodySchema = z.object({ email: z.string().email().max(254), role: z.number().int() })

projectInvitesInternal.post("/projects/:projectId/invites", async (c) => {
  const refuse = (code: string, message: string, status: ContentfulStatusCode) =>
    c.json({ error: { code, message } }, status)

  const authHeader = c.req.header("Authorization")
  if (!c.env.SYNC_SECRET_KEY || !secureCompare(authHeader ?? "", `Bearer ${c.env.SYNC_SECRET_KEY}`)) {
    return refuse("permission_denied", "unauthorized", 401)
  }
  const projectId = c.req.param("projectId")
  const actingUserId = c.req.header("x-acting-user-id")?.trim()
  if (!actingUserId) return refuse("validation_failed", "x-acting-user-id header is required", 400)

  const parsed = bodySchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return refuse("validation_failed", "a valid email and role are required", 400)
  const { email, role } = parsed.data
  // The app lowers a role above the cap. Here a person approved a named role,
  // so a role an invite cannot carry is refused instead.
  if (!isLinkRoleLevel(role)) {
    return refuse("validation_failed", `an emailed invite can grant at most role ${LINK_ROLE_CAP}`, 400)
  }

  const db = c.env.AQUILLA_PG
  const callerRole = await resolveProjectRoleShared(db, { id: actingUserId }, projectId)
  if (!callerRole || callerRole.level < ROLE.MAINTAINER) {
    return refuse("permission_denied", "project role >= maintainer required to invite people", 403)
  }
  const inviter = await db
    .prepare("SELECT * FROM users WHERE id = ?")
    .bind(actingUserId)
    .first<AuthUser>()
  if (!inviter) return refuse("permission_denied", "unknown acting user", 403)

  // A retried commit must not send the same person a second email.
  const pending = await findPendingProjectInvite(db, projectId, email)
  if (pending) {
    return c.json({ status: "already_pending", emailed: false, expiresAt: pending.expiresAt })
  }

  const expiresAt = new Date(Date.now() + DEFAULT_INVITE_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const token = await insertProjectInvite(c.env, {
    projectId,
    inviter,
    role,
    expiresAt,
    email,
    // Every current language, like the app's "all languages" choice.
    scopeLanesJson: null,
  })

  // Awaited, unlike the app route: the assistant reports whether the email
  // went out, and the invite stands either way.
  let emailed = Boolean(c.env.EMAIL)
  try {
    await emailProjectInvite(c.env, { projectId, inviter, email, token })
  } catch (err) {
    emailed = false
    console.warn("[invites] invite email failed:", err)
  }
  return c.json({ status: "invited", emailed, expiresAt })
})

export default projectInvitesInternal
