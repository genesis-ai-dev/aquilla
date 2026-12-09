// AQU-2844: what redeeming a project invite writes — shared by both accept
// routes (routes/invites.ts and routes/projects.ts).
//
// People & access sends one invite per place, so a person given two languages
// of one project holds two invites for that project. The accept routes used to
// apply an invite's lanes only when it CREATED the membership: the second
// invite was stamped used, answered 200, and granted nothing. An invite is the
// inviter's decision to give that access, so a first redemption by someone who
// is already a member now ADDS what the invite names, provided the invite's
// role is at least the role they already hold. It never takes anything
// away: a member who reaches every lane stays that way and a lane row is
// never lowered.
//
// Two invites for one project can also be redeemed at the same moment (two
// tabs, a double click on two mails). The read-then-write below runs under a
// per-(project, user) advisory lock in one transaction where the handle
// offers one, so the second redeemer sees the first one's membership instead
// of racing its INSERT and having its lanes wiped by the first one's reset.

import { ROLE } from "../types"
import type { Env } from "../types"
import { planLaneGrants } from "../../../src/lib/lanes/grant-backfill"
import { NO_LANE_SCOPE, grantsNoLaneScopes } from "../../../src/lib/lanes/no-lane-access"
import { laneScopeIdsForStorage } from "../../../src/lib/lanes/scope-ids"
import { loadTargetLaneIdentities } from "../../../db/shared/lane-visibility"
import { applyInviteLaneScopes } from "./invite-scopes"

export interface InviteRedemption {
  projectId: string
  userId: number
  /** The role the invite carries. */
  inviteRole: number
  /** The inviter: recorded as who granted the membership and its lanes. */
  createdBy: number
  /** Parsed `project_invites.scope_lanes`; empty = every current lane. */
  scopeLanes: readonly string[]
  /**
   * False when the same user re-opens a link they already redeemed. That is a
   * no-op success while they are still a member: it must not restore a role
   * or a lane the owner has since taken away ([Pen test 2026-10-06]).
   */
  firstRedemption: boolean
}

/** Grant (or refresh) the membership an invite stands for; returns the role held afterwards. */
export async function grantInviteMembership(env: Env, input: InviteRedemption): Promise<number> {
  const pg = env.AQUILLA_PG
  if (!pg.transaction) return writeInviteMembership(env, input)
  return pg.transaction(async (tx) => {
    await tx
      .prepare("SELECT pg_advisory_xact_lock(hashtext(?))")
      .bind(`invite-accept:${input.projectId}:${input.userId}`)
      .first()
    return writeInviteMembership({ ...env, AQUILLA_PG: tx }, input)
  })
}

async function writeInviteMembership(env: Env, input: InviteRedemption): Promise<number> {
  const { projectId, userId, inviteRole, createdBy, scopeLanes, firstRedemption } = input
  const existing = await env.AQUILLA_PG.prepare(
    "SELECT role_level FROM project_members WHERE project_id = ? AND user_id = ?",
  )
    .bind(projectId, userId)
    .first<{ role_level: number }>()

  if (!existing) {
    await env.AQUILLA_PG.prepare(
      `INSERT INTO project_members (project_id, user_id, role_level, granted_by)
       VALUES (?, ?, ?, ?)`,
    )
      .bind(projectId, userId, inviteRole, createdBy)
      .run()
    // AQU-528 / AQU-1808: a NEW membership starts from exactly the invite's lanes.
    await applyInviteLaneScopes(env, projectId, userId, scopeLanes, createdBy, inviteRole)
    return inviteRole
  }

  const held = Number(existing.role_level)
  const finalRole = firstRedemption ? Math.max(held, inviteRole) : held
  await env.AQUILLA_PG.prepare(
    `UPDATE project_members
        SET role_level = ?, granted_by = ?, granted_at = CURRENT_TIMESTAMP
      WHERE project_id = ? AND user_id = ?`,
  )
    .bind(finalRole, createdBy, projectId, userId)
    .run()
  // A member's role on a lane is the higher of their project role and the lane
  // row, so a lane added here is held at the member's role. An invite below
  // that role would therefore hand out more than it offered (a viewer invite
  // giving a contributor write access to new lanes): it adds no lanes.
  if (firstRedemption && inviteRole >= held) {
    await addInviteLanesToMember(env, projectId, userId, scopeLanes, createdBy, finalRole, inviteRole)
  }
  return finalRole
}

/**
 * Add an invite's lanes to someone who is already a member.
 *
 * - Maintainer and above reach every lane through the role: nothing to write.
 * - A "no lanes" invite adds nothing.
 * - An every-lane invite lifts the member's lane limit and grants each current
 *   lane. A project lead keeps a snapshot instead (as on a fresh join), now
 *   covering every current lane.
 * - A named-lane invite grants those lanes. Only a member who is limited to
 *   some lanes gets scope rows for them: writing one for a member with no
 *   limit would turn "every lane" into "these lanes".
 */
async function addInviteLanesToMember(
  env: Env,
  projectId: string,
  userId: number,
  lanes: readonly string[],
  createdBy: number,
  memberRole: number,
  inviteRole: number,
): Promise<void> {
  if (memberRole >= ROLE.MAINTAINER || inviteRole < ROLE.VIEWER) return
  if (grantsNoLaneScopes(lanes)) return

  const db = env.AQUILLA_PG
  const identities = await loadTargetLaneIdentities(db, projectId)
  const everyLane = lanes.length === 0
  const laneIds = everyLane
    ? identities.map((lane) => lane.id)
    : laneScopeIdsForStorage(lanes, identities).laneIds
  // Nothing on this project matches (a sibling project's lanes on a
  // multi-project link, or a lane deleted since): leave the member as they are.
  if (!everyLane && laneIds.length === 0) return

  const limited = await db
    .prepare(
      "SELECT 1 AS ok FROM project_member_scopes WHERE project_id = ? AND user_id = ? AND kind = 'lane' LIMIT 1",
    )
    .bind(projectId, userId)
    .first<{ ok: number }>()
  if (limited) {
    if (everyLane && memberRole < ROLE.PROJECT_LEAD) {
      await db
        .prepare("DELETE FROM project_member_scopes WHERE project_id = ? AND user_id = ? AND kind = 'lane'")
        .bind(projectId, userId)
        .run()
    } else {
      // The member now holds a lane, so the "no lanes" marker no longer applies.
      await db
        .prepare(
          "DELETE FROM project_member_scopes WHERE project_id = ? AND user_id = ? AND kind = 'lane' AND value = ?",
        )
        .bind(projectId, userId, NO_LANE_SCOPE)
        .run()
      const now = Date.now()
      for (const laneId of laneIds) {
        await db
          .prepare(
            `INSERT INTO project_member_scopes
               (project_id, user_id, kind, value, created_by, created_at)
             VALUES (?, ?, 'lane', ?, ?, ?)
             ON CONFLICT (project_id, user_id, kind, value) DO NOTHING`,
          )
          .bind(projectId, userId, laneId, String(createdBy), now)
          .run()
      }
    }
  }

  // The lane rows carry the INVITE's role, not the member's: a project lead
  // redeeming a contributor invite for another lane does not become its lead.
  const plan = planLaneGrants({ roleLevel: inviteRole, laneScopes: laneIds, lanes: identities })
  for (const grant of plan.grants) {
    await db
      .prepare(
        `INSERT INTO project_member_lane_roles
           (project_id, user_id, lane, role_level, granted_by)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (project_id, user_id, lane)
         DO UPDATE SET role_level = GREATEST(project_member_lane_roles.role_level, excluded.role_level),
                       team_group_id = NULL`,
      )
      .bind(projectId, userId, grant.laneId, grant.level, createdBy)
      .run()
  }
}
