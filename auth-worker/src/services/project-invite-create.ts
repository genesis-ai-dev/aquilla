// Creating one project invite: the row, the audit entry and the email. Shared
// by the app's invite route (routes/projects.ts) and the Agent API's bridge
// (routes/project-invites-internal.ts, AQU-2966), so an invite an assistant
// sends is the same invite the app sends.

import type { AuthUser, Env } from "../types"
import { auditMembershipChange } from "./admin-audit"
import { sendProjectInviteEmail } from "./email"

/** How long an invite lasts when the sender does not say. */
export const DEFAULT_INVITE_TTL_DAYS = 30

export interface NewProjectInvite {
  projectId: string
  inviter: AuthUser
  /** Already capped by the caller. */
  role: number
  /** ISO timestamp; null = no expiry. */
  expiresAt: string | null
  email: string | null
  /** Serialized `project_invites.scope_lanes`; null = every current lane. */
  scopeLanesJson: string | null
}

/** Insert the invite row and record it. Returns the new link token. */
export async function insertProjectInvite(env: Env, invite: NewProjectInvite): Promise<string> {
  const token = crypto.randomUUID().replace(/-/g, "")
  await env.AQUILLA_PG.prepare(
    `INSERT INTO project_invites
       (token, project_id, role_level, created_by, expires_at, email, scope_lanes)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      token,
      invite.projectId,
      invite.role,
      invite.inviter.id,
      invite.expiresAt,
      invite.email,
      invite.scopeLanesJson,
    )
    .run()
  await auditMembershipChange(env, invite.inviter, {
    action: "project.invite.create",
    where: { scope: "project", projectId: invite.projectId },
    roleBefore: null,
    roleAfter: invite.role,
    email: invite.email,
  })
  return token
}

/** Email the invite link. Throws when the send fails; does nothing without the EMAIL binding. */
export async function emailProjectInvite(
  env: Env,
  invite: { projectId: string; inviter: AuthUser; email: string; token: string },
): Promise<void> {
  const baseUrl = env.BASE_URL || "https://aquilla.app"
  // AQU-471: also resolve the org name so the invite email can read
  // "{inviter} invited you to {project} in {org}". LEFT JOIN so a
  // personal (org-less) project still returns the project row.
  const proj = await env.AQUILLA_PG.prepare(
    `SELECT p.name AS name, o.name AS org_name
       FROM projects p
       LEFT JOIN organizations o ON o.id = p.org_id
      WHERE p.id = ?`,
  )
    .bind(invite.projectId)
    .first<{ name: string; org_name: string | null }>()
  await sendProjectInviteEmail(
    env,
    invite.email,
    `${baseUrl}/join/${invite.token}`,
    proj?.name ?? "a project",
    { invitedBy: invite.inviter.username, orgName: proj?.org_name ?? null },
  )
}
