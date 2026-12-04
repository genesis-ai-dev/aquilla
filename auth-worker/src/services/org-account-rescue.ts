/**
 * When may a rescue link for an org-created account be handed to a person
 * rather than only mailed? (routes/org-accounts.ts, decision 0022.)
 *
 * A rescue link is the power to sign in as the account. The organization that
 * created the account may hold that power only while the account has nowhere
 * else to be: otherwise its Owner could read another organization's work
 * through it. Both questions here are asked twice, when the link is minted and
 * again when it is redeemed (routes/auth.ts), because a link lives for a day
 * and the account can gain access elsewhere in that time.
 */
import type { Env } from "../types"

/**
 * Any standing the account has that this organization did not give it.
 *
 * Every table that can give an account access is listed, and a Google sign-in
 * with them: a new one must be added here. (API credentials are not: a reset
 * revokes them all.) A project counts
 * as outside unless it is known to belong to this organization, and a failed
 * read counts as outside, so every doubt withholds the link.
 */
export async function hasStandingOutsideOrg(env: Env, userId: number, orgId: number): Promise<boolean> {
  const inThisOrg = "EXISTS (SELECT 1 FROM projects p WHERE p.id = x.project_id AND p.org_id = ?)"
  try {
    const row = await env.AQUILLA_PG.prepare(
      `SELECT 1 FROM organizations WHERE owner_user_id = ? AND id != ?
       UNION ALL
       SELECT 1 FROM org_members WHERE user_id = ? AND org_id != ?
       UNION ALL
       SELECT 1 FROM projects WHERE created_by = ? AND org_id IS DISTINCT FROM ?
       UNION ALL
       SELECT 1 FROM project_members x WHERE x.user_id = ? AND NOT ${inThisOrg}
       UNION ALL
       SELECT 1 FROM project_member_lane_roles x WHERE x.user_id = ? AND NOT ${inThisOrg}
       UNION ALL
       SELECT 1 FROM project_access_links x WHERE x.user_id = ? AND x.revoked_at IS NULL AND NOT ${inThisOrg}
       UNION ALL
       SELECT 1 FROM group_members gm JOIN groups g ON g.id = gm.group_id
        WHERE gm.user_id = ? AND g.org_id != ?
       UNION ALL
       SELECT 1 FROM group_members gm JOIN group_project_grants x ON x.group_id = gm.group_id
        WHERE gm.user_id = ? AND NOT ${inThisOrg}
       UNION ALL
       SELECT 1 FROM provider_identities WHERE user_id = ?
       LIMIT 1`,
    )
      .bind(
        userId, orgId,
        userId, orgId,
        userId, orgId,
        userId, orgId,
        userId, orgId,
        userId, orgId,
        userId, orgId,
        userId, orgId,
        userId,
      )
      .first()
    return !!row
  } catch (err) {
    console.error("[org-accounts] outside-standing read failed; treating the account as having standing elsewhere:", err)
    return true
  }
}

/**
 * At redemption: is this rescue link still one its holder may use? The account
 * must still be a member of the organization that created it and have no
 * standing outside it. The mailed copy and the copy the rescuer holds are the
 * same link, so a refusal ends both; the member then uses "forgot password",
 * which only ever goes to their mailbox.
 */
export async function rescueLinkStillAllowed(env: Env, userId: number): Promise<boolean> {
  try {
    const row = await env.AQUILLA_PG.prepare(
      `SELECT u.created_in_org_id AS org_id FROM users u
        WHERE u.id = ? AND u.created_in_org_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM org_members m WHERE m.user_id = u.id AND m.org_id = u.created_in_org_id)`,
    )
      .bind(userId)
      .first<{ org_id: number }>()
    if (!row) return false
    return !(await hasStandingOutsideOrg(env, userId, Number(row.org_id)))
  } catch (err) {
    console.error("[org-accounts] rescue-link re-check failed; refusing the link:", err)
    return false
  }
}
