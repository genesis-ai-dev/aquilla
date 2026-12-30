// Organization-permission helpers for the codex-web identity/project backend.

import { mediaDefaultsFromOrgSettings } from "../../../db/shared/media-setting-defaults"
import { isSourceTextTier } from "../../../db/shared/source-text-floor"
import { subscriptionGrantsTermbaseRead } from "../../../db/shared/termbase-subscription"
import type { Env, AuthUser } from "../types"
import { langquestStateByProject, type ProjectLangQuestState } from "../lib/langquest/connections"
import { ORG_WIDE_ACCESS_FLOOR, resolveProjectRole, resolveProjectRoles } from "./project-permissions"
import { isPlatformAdminEmail } from "../middleware/platform-admin"
import { planUnitCountsSql, aoeTodayIso } from "../../../db/shared/plan-units"
import {
  inAudioCountedFileSetSql,
  inAudioCountedFileSql,
  inCountedFileSql,
  inCountedFileSetSql,
  uncountedAudioFilesCteSql,
  uncountedFilesCteSql,
  countedFileSql,
  notHiddenFileSql,
} from "../../../db/shared/counted-files"
import { orgPathContribution } from "../../../db/shared/project-roles"
import { takeSoundsOnItsTrackSql } from "../../../db/shared/audio-progress"
import { laneDisplayNameSql } from "../../../db/shared/lanes"
import {
  loadLaneGrantsForProjects,
  loadTargetLaneIdentitiesForProjects,
} from "../../../db/shared/lane-visibility"
import {
  READ_WALL_MAINTAINER,
  laneReadWallEnabled,
  legacyTagsForVisibleLanes,
  portfolioTextFromVisibleLanes,
  visibleLaneTags,
} from "../../../src/lib/lanes/read-wall"
import {
  emptyPortfolioAggregate,
  laneCountedByFile,
  portfolioMeasure,
  summarizePortfoliosByOrg,
  type LaneFileCounted,
  type OrgPortfolioAggregate,
  type PortfolioAggregate,
} from "../../../src/lib/frontier/portfolio-metrics"
import { effectiveThresholdSql } from "../../../db/shared/validation-threshold"
import {
  bothApprovedFromHistogram,
  effectiveDelivers,
  fileOwnDeliversSql,
  laneCountsAudio,
  parseLaneDelivers,
  type LaneDelivers,
  type LaneMeasure,
  type LaneTallies,
} from "../../../src/lib/lanes/lane-delivers"
import {
  loadOrgProjectVisibilityOverrides,
  loadProjectVisibilityOverride,
  loadProjectVisibilityOverrides,
  parseProjectVisibilityFloor,
  stricterProjectFloor,
  VISIBILITY_FLOOR_KEYS,
  type ProjectVisibilityOverrides,
  type VisibilityFloorKey,
} from "../../../db/shared/visibility-floors"
import {
  loadOrgProjectImportFloors,
  stricterProjectImportFloor,
} from "../../../db/shared/import-floor"

/** Map numeric role level to a human-readable name. Used for secondarySources. */
function roleNameForLevel(level: number): string {
  if (level >= 700) return "owner"
  if (level >= 500) return "project_lead"
  if (level >= 300) return "maintainer"
  if (level >= 200) return "contributor"
  return "viewer"
}

export interface UserOrg {
  id: number
  name: string | null
  /** 700 — caller is always owner of their personal org. */
  role: number
}

/**
 * Find the user's personal org without creating one. Prefers billing_scope
 * 'personal'; falls back to an owned org with billing_scope NULL (legacy
 * personal workspaces predate the column and were never backfilled). A
 * 'team' org is never personal.
 */
export async function findPersonalOrg(
  env: Env,
  userId: number,
): Promise<{ id: number; name: string | null } | null> {
  return env.AQUILLA_PG.prepare(
    `SELECT id, name FROM organizations
      WHERE owner_user_id = ? AND (billing_scope = 'personal' OR billing_scope IS NULL)
      ORDER BY (billing_scope = 'personal') DESC NULLS LAST, id ASC
      LIMIT 1`,
  )
    .bind(userId)
    .first<{ id: number; name: string | null }>()
}

/**
 * Return the user's personal organization, creating one if absent. Call it
 * only where the person CHOSE a personal workspace (POST /orgs/personal, a
 * personal project): a read never creates one (AQU-2259).
 * Owning a team org does not count: only billing_scope 'personal' matches.
 * Personal orgs are created without a Stripe customer. The caller becomes
 * a role-700 owner.
 */
export async function getOrCreateUserOrg(
  env: Env,
  user: AuthUser,
): Promise<UserOrg> {
  const existing = await findPersonalOrg(env, user.id)

  if (existing) {
    return { id: existing.id, name: existing.name, role: 700 }
  }

  const name = `${user.username}'s workspace`
  const inserted = await env.AQUILLA_PG.prepare(
    `INSERT INTO organizations (name, owner_user_id, billing_scope)
     VALUES (?, ?, 'personal')
     ON CONFLICT (owner_user_id) WHERE billing_scope = 'personal'
     DO UPDATE SET billing_scope = EXCLUDED.billing_scope RETURNING id`,
  )
    .bind(name, user.id)
    .first<{ id: number }>()
  if (!inserted) throw new Error("failed to insert organization row")

  await env.AQUILLA_PG.prepare(
    `INSERT INTO org_members (org_id, user_id, role_level, granted_by)
     VALUES (?, ?, 700, ?)
     ON CONFLICT(org_id, user_id) DO NOTHING`,
  )
    .bind(inserted.id, user.id, user.id)
    .run()

  return { id: inserted.id, name, role: 700 }
}

export async function createOrgForUser(env: Env, user: AuthUser, name: string): Promise<{ id: number; name: string }> {
  const inserted = await env.AQUILLA_PG.prepare(
    "INSERT INTO organizations (name, owner_user_id, billing_scope) VALUES (?, ?, 'team') RETURNING id",
  ).bind(name, user.id).first<{ id: number }>()
  if (!inserted) throw new Error("failed to insert organization")
  await env.AQUILLA_PG.prepare(
    "INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES (?, ?, 700, ?) ON CONFLICT(org_id, user_id) DO NOTHING",
  ).bind(inserted.id, user.id, user.id).run()
  return { id: inserted.id, name }
}

export async function renameOrg(env: Env, orgId: number, name: string): Promise<void> {
  await env.AQUILLA_PG.prepare(
    "UPDATE organizations SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
  ).bind(name, orgId).run()
}

export type DeleteOrganizationResult =
  | { ok: true }
  | { ok: false; reason: "has_projects"; projectCount: number }

/**
 * Hard-delete an organization and the rows that belong only to it.
 *
 * AQU-1108 decisions, taken from the ticket's acceptance tests:
 * - Any project row (including archived) blocks the delete. There is no
 *   hard-delete for projects, so cascading them would orphan or destroy
 *   translation data. `projects.org_id` is never left pointing at a missing org.
 * - Members, teams, invites, org-scoped PATs, device grants, integrations,
 *   billing, and usage rows are removed in the same transaction.
 * - The personal workspace may be deleted. Nothing recreates it until the
 *   person chooses one again (POST /orgs/personal, a personal project).
 *
 * Caller authorization stays in the route: membership role >= owner, with no
 * platform-admin elevation.
 */
export async function deleteOrganization(
  env: Env,
  orgId: number,
): Promise<DeleteOrganizationResult> {
  const db = env.AQUILLA_PG
  if (!db.transaction) throw new Error("Deleting an organization requires Postgres transactions")
  return db.transaction(async (tx) => {
    const counted = await tx.prepare(
      "SELECT COUNT(*) AS n FROM projects WHERE org_id = ?",
    ).bind(orgId).first<{ n: number | string }>()
    const projectCount = Number(counted?.n ?? 0)
    if (projectCount > 0) return { ok: false, reason: "has_projects", projectCount }

    const orgText = String(orgId)
    // Child tables first. Some of these FKs cascade and some do not; deleting
    // explicitly keeps the same result on a database whose FKs were omitted.
    const byOrgId = [
      "DELETE FROM workspace_plan_change_reviews WHERE org_id = ?",
      "DELETE FROM workspace_subscription_state WHERE org_id = ?",
      "DELETE FROM workspace_usage_requests WHERE org_id = ?",
      "DELETE FROM workspace_checkout_attempts WHERE org_id = ?",
      "DELETE FROM workspace_plan_entitlements WHERE org_id = ?",
      "DELETE FROM billing_price_cohorts WHERE org_id = ?",
      "DELETE FROM org_billing_events WHERE org_id = ?",
      "DELETE FROM org_word_usage_daily WHERE org_id = ?",
      "DELETE FROM org_credit_usage_daily WHERE org_id = ?",
      "DELETE FROM tts_usage_daily WHERE org_id = ?",
      "DELETE FROM org_billing WHERE org_id = ?",
      "DELETE FROM rule_applicability WHERE rule_id IN (SELECT id FROM style_rules WHERE org_id = ?)",
      "DELETE FROM style_rules WHERE org_id = ?",
      "DELETE FROM knowledge_docs WHERE org_id = ?",
      "DELETE FROM org_invites WHERE org_id = ?",
      "DELETE FROM org_settings WHERE org_id = ?",
      "DELETE FROM group_members WHERE group_id IN (SELECT id FROM groups WHERE org_id = ?)",
      "DELETE FROM group_project_grants WHERE group_id IN (SELECT id FROM groups WHERE org_id = ?)",
      "DELETE FROM groups WHERE org_id = ?",
      "DELETE FROM org_members WHERE org_id = ?",
    ]
    for (const sql of byOrgId) {
      await tx.prepare(sql).bind(orgId).run()
    }
    const byOrgText = [
      `DELETE FROM integration_item_links WHERE link_id IN (
         SELECT l.id FROM integration_links l
         JOIN integration_connections c ON c.id = l.connection_id
         WHERE c.org_id = ?
       )`,
      `DELETE FROM integration_links WHERE connection_id IN (
         SELECT id FROM integration_connections WHERE org_id = ?
       )`,
      "DELETE FROM integration_connections WHERE org_id = ?",
      "DELETE FROM api_credentials WHERE org_id = ?",
      "DELETE FROM agent_authorizations WHERE org_id = ?",
    ]
    for (const sql of byOrgText) {
      await tx.prepare(sql).bind(orgText).run()
    }
    await tx.prepare("DELETE FROM organizations WHERE id = ?").bind(orgId).run()
    return { ok: true }
  })
}

export interface UserOrgSummary {
  id: number
  name: string | null
  role: number
}

/**
 * Every org the user belongs to: owned orgs (role 700) unioned with
 * org_members rows (role per row). Owner wins on conflict. Empty for an
 * account with no organization: this is a read, and since AQU-2259 a read
 * never creates one.
 */
export async function listUserOrgs(env: Env, user: AuthUser): Promise<UserOrgSummary[]> {
  const byId = new Map<number, UserOrgSummary>()

  const owned = await env.AQUILLA_PG.prepare(
    "SELECT id, name FROM organizations WHERE owner_user_id = ?",
  ).bind(user.id).all<{ id: number; name: string | null }>()
  for (const o of owned.results ?? []) {
    byId.set(o.id, { id: o.id, name: o.name, role: 700 })
  }

  const memberships = await env.AQUILLA_PG.prepare(
    `SELECT o.id AS id, o.name AS name, om.role_level AS role_level
       FROM org_members om
       JOIN organizations o ON o.id = om.org_id
      WHERE om.user_id = ?`,
  ).bind(user.id).all<{ id: number; name: string | null; role_level: number }>()
  for (const m of memberships.results ?? []) {
    const existing = byId.get(m.id)
    if (!existing || m.role_level > existing.role) {
      byId.set(m.id, { id: m.id, name: m.name, role: m.role_level })
    }
  }

  // AQU-2259: no auto-create. An account with no organization lists none;
  // listing is a read, and a read never creates anything (see GET /orgs/me).

  return Array.from(byId.values()).sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""))
}

/** First page of the org-switcher catalog (platform-admin append). */
export const ORG_DIRECTORY_DEFAULT_LIMIT = 40
export const ORG_DIRECTORY_MAX_LIMIT = 100

export function encodeOrgDirectoryCursor(id: number, name: string | null): string {
  return `${id}:${encodeURIComponent(name ?? "")}`
}

export function decodeOrgDirectoryCursor(raw: string): { id: number; name: string } | null {
  const sep = raw.indexOf(":")
  if (sep < 0) return null
  const id = Number(raw.slice(0, sep))
  if (!Number.isInteger(id) || id < 1) return null
  try {
    return { id, name: decodeURIComponent(raw.slice(sep + 1)) }
  } catch {
    return null
  }
}

export function clampOrgDirectoryLimit(raw: string | undefined): number {
  const n = raw == null || raw === "" ? ORG_DIRECTORY_DEFAULT_LIMIT : Number(raw)
  if (!Number.isFinite(n)) return ORG_DIRECTORY_DEFAULT_LIMIT
  return Math.min(ORG_DIRECTORY_MAX_LIMIT, Math.max(1, Math.floor(n)))
}

/** Same page size as the org switcher — project tables and pickers share it. */
export const clampProjectDirectoryLimit = clampOrgDirectoryLimit

/** Same page size as the org switcher / project tables. */
export const clampTeamDirectoryLimit = clampOrgDirectoryLimit
export const encodeTeamDirectoryCursor = encodeOrgDirectoryCursor
export const decodeTeamDirectoryCursor = decodeOrgDirectoryCursor

export function encodeProjectDirectoryCursor(id: string, name: string): string {
  return `${encodeURIComponent(id)}:${encodeURIComponent(name)}`
}

export function decodeProjectDirectoryCursor(raw: string): { id: string; name: string } | null {
  const sep = raw.indexOf(":")
  if (sep < 0) return null
  try {
    const id = decodeURIComponent(raw.slice(0, sep))
    const name = decodeURIComponent(raw.slice(sep + 1))
    if (!id) return null
    return { id, name }
  } catch {
    return null
  }
}

/**
 * One page of orgs the caller does not already reach via membership or a
 * project grant. Used by GET /orgs?limit= for the switcher's infinite list —
 * never by the unparameterized memberships fetch (session boot).
 */
export async function listPlatformAdminOrgsPage(
  env: Env,
  opts: {
    excludeIds: ReadonlySet<number>
    /** Lowercased substring; empty string matches all names. */
    q: string
    limit: number
    cursor: { id: number; name: string } | null
  },
): Promise<{ orgs: Array<{ id: number; name: string | null }>; nextCursor: string | null }> {
  const binds: unknown[] = []
  const where: string[] = []

  if (opts.q) {
    where.push("strpos(lower(coalesce(name, '')), ?) > 0")
    binds.push(opts.q)
  }

  const exclude = [...opts.excludeIds]
  if (exclude.length > 0) {
    where.push(`id NOT IN (${exclude.map(() => "?").join(", ")})`)
    binds.push(...exclude)
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""
  const normalizedName = "lower(coalesce(name, ''))"
  const rankSql = opts.q
    ? `CASE WHEN ${normalizedName} = ? THEN 0 WHEN strpos(${normalizedName}, ?) = 1 THEN 1 ELSE 2 END`
    : "0"
  if (opts.q) binds.unshift(opts.q, opts.q)

  let afterCursor = ""
  if (opts.cursor) {
    const name = opts.cursor.name.toLowerCase()
    const rank = !opts.q || name === opts.q ? 0 : name.startsWith(opts.q) ? 1 : 2
    afterCursor = "WHERE (match_rank, sort_name, id) > (?, ?, ?)"
    binds.push(rank, name, opts.cursor.id)
  }
  binds.push(opts.limit + 1)

  const rows = await env.AQUILLA_PG.prepare(
    `SELECT id, name FROM (
       SELECT id, name, ${rankSql} AS match_rank, ${normalizedName} AS sort_name
       FROM organizations ${whereSql}
     ) ranked
      ${afterCursor}
      ORDER BY match_rank, sort_name, id
      LIMIT ?`,
  )
    .bind(...binds)
    .all<{ id: number; name: string | null }>()

  const list = rows.results ?? []
  const hasMore = list.length > opts.limit
  const page = hasMore ? list.slice(0, opts.limit) : list
  const last = page[page.length - 1]
  return {
    orgs: page,
    nextCursor: hasMore && last ? encodeOrgDirectoryCursor(last.id, last.name) : null,
  }
}

/**
 * Orgs the caller can reach via a project-level grant (direct or group) —
 * including orgs they also belong to. GET /orgs uses this to keep
 * those orgs off the platform-admin append, so a real guest grant surfaces as
 * Guest in the org picker instead of Admin.
 */
export async function listProjectGrantOrgIds(env: Env, userId: number): Promise<Set<number>> {
  const rows = await env.AQUILLA_PG.prepare(
    `SELECT DISTINCT p.org_id AS id
       FROM projects p
      WHERE p.org_id IS NOT NULL
        AND (
          EXISTS (
            SELECT 1 FROM project_members pm
             WHERE pm.project_id = p.id AND pm.user_id = ?
          )
          OR EXISTS (
            SELECT 1 FROM group_project_grants gpg
            JOIN group_members gm ON gm.group_id = gpg.group_id
            WHERE gpg.project_id = p.id AND gm.user_id = ?
          )
        )`,
  )
    .bind(userId, userId)
    .all<{ id: number }>()
  return new Set((rows.results ?? []).map((r) => r.id))
}

/** Return the role_level of (org_id, user_id) or null if no row. */
export async function getOrgMemberRole(
  env: Env,
  orgId: number,
  userId: number,
): Promise<number | null> {
  const row = await env.AQUILLA_PG.prepare(
    "SELECT role_level FROM org_members WHERE org_id = ? AND user_id = ?",
  )
    .bind(orgId, userId)
    .first<{ role_level: number }>()
  return row?.role_level ?? null
}

/**
 * Caller-side org guard: the caller's effective role on an org. Platform
 * operators (ADMIN_EMAILS) resolve as owner (700) on every org — the
 * org-side twin of the "platform" path in resolveProjectRole. Route guards
 * checking the CALLER must use this; keep raw getOrgMemberRole for
 * target-user lookups (e.g. "is the invitee an org member?"), where
 * platform-admin status must not leak in.
 */
export async function getEffectiveOrgRole(
  env: Env,
  orgId: number,
  user: AuthUser,
): Promise<number | null> {
  const membership = await getOrgMemberRole(env, orgId, user.id)
  if (await isPlatformAdminEmail(env, user.email)) {
    return Math.max(membership ?? 0, 700)
  }
  return membership
}

export interface OrgMemberWithUser {
  userId: number
  username: string
  email: string | null
  roleLevel: number
  /** ISO timestamp of last project-context activity, or NULL. */
  lastActiveAt: string | null
}

/** All org members joined to users for display. */
export async function listOrgMembersWithUsers(
  env: Env,
  orgId: number,
): Promise<OrgMemberWithUser[]> {
  const result = await env.AQUILLA_PG.prepare(
    `SELECT om.user_id AS user_id, u.username AS username, u.email AS email,
            om.role_level AS role_level, om.last_active_at AS last_active_at
     FROM org_members om
     INNER JOIN users u ON u.id = om.user_id
     WHERE om.org_id = ?
     ORDER BY om.role_level DESC, u.username ASC`,
  )
    .bind(orgId)
    .all<{
      user_id: number
      username: string
      email: string | null
      role_level: number
      last_active_at: string | null
    }>()

  return (result.results ?? []).map((r) => ({
    userId: r.user_id,
    username: r.username,
    email: r.email ?? null,
    roleLevel: r.role_level,
    lastActiveAt: r.last_active_at,
  }))
}

export const ORG_ACTIVITY_DEBOUNCE_MS = 5 * 60 * 1000
/** Isolate-local "(orgId:userId) → last bump ms". */
const orgActivityBumpedAt = new Map<string, number>()

/** Test hook: forget every isolate-local bump timestamp. */
export function clearOrgActivityDebounce(): void {
  orgActivityBumpedAt.clear()
}

/**
 * Bump org_members.last_active_at for (userId, orgId), debounced to once per
 * 5 minutes per pair. Fire-and-forget: a failed write doesn't fail the
 * caller's actual request.
 */
export async function bumpOrgActivity(
  env: Env,
  userId: number,
  orgId: number | null,
): Promise<void> {
  if (orgId == null) return
  // Perf (2026-09): the WHERE clause below only debounced the ROW; the UPDATE
  // statement itself still ran on every /orgs/me. Skip the statement entirely
  // when this isolate bumped the pair within the window. Another isolate may
  // still issue a no-op UPDATE — the WHERE clause remains the row guard.
  const key = `${orgId}:${userId}`
  const now = Date.now()
  const last = orgActivityBumpedAt.get(key)
  if (last != null && now - last < ORG_ACTIVITY_DEBOUNCE_MS) return
  orgActivityBumpedAt.set(key, now)
  try {
    // One round-trip: bump the org row AND record "this user used the app
    // today" for retention (user_activity_days, see migration 0090). The CTE
    // keeps the day insert independent of the UPDATE's WHERE, so a user whose
    // row another isolate bumped seconds ago still gets today's activity day.
    await env.AQUILLA_PG.prepare(
      `WITH bump AS (
         UPDATE org_members
            SET last_active_at = CURRENT_TIMESTAMP
          WHERE org_id = ? AND user_id = ?
            AND (last_active_at IS NULL
                 OR last_active_at < now() - interval '5 minutes')
       )
       INSERT INTO user_activity_days (user_id, day)
       VALUES (?, (now() AT TIME ZONE 'UTC')::date)
       ON CONFLICT DO NOTHING`,
    )
      .bind(orgId, userId, userId)
      .run()
  } catch (err) {
    console.warn("bumpOrgActivity failed (non-fatal):", err)
  }
}

export interface PendingOrgInvite {
  token: string
  projectId: string
  projectName: string
  roleLevel: number
  createdByUserId: number
  createdByUsername: string
  createdAt: string
  expiresAt: string | null
  /** Recipient email for targeted invites; null for open links. */
  email: string | null
}

/** Unredeemed, unexpired project_invites for projects in this org. */
export async function listPendingInvitesInOrg(
  env: Env,
  orgId: number,
): Promise<PendingOrgInvite[]> {
  const result = await env.AQUILLA_PG.prepare(
    `SELECT pi.token AS token,
            pi.project_id AS project_id,
            p.name AS project_name,
            pi.role_level AS role_level,
            pi.created_by AS created_by_user_id,
            cu.username AS created_by_username,
            pi.created_at AS created_at,
            pi.expires_at AS expires_at,
            pi.email AS email
       FROM project_invites pi
       INNER JOIN projects p ON p.id = pi.project_id
       INNER JOIN users cu ON cu.id = pi.created_by
      WHERE p.org_id = ?
        AND pi.used_by IS NULL
        AND (pi.expires_at IS NULL OR pi.expires_at > CURRENT_TIMESTAMP)
      ORDER BY pi.created_at DESC`,
  )
    .bind(orgId)
    .all<{
      token: string
      project_id: string
      project_name: string
      role_level: number
      created_by_user_id: number
      created_by_username: string
      created_at: string
      expires_at: string | null
      email: string | null
    }>()

  return (result.results ?? []).map((r) => ({
    token: r.token,
    projectId: r.project_id,
    projectName: r.project_name,
    roleLevel: r.role_level,
    createdByUserId: r.created_by_user_id,
    createdByUsername: r.created_by_username,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    email: r.email,
  }))
}

export interface SecondarySrc {
  source: "override" | "group" | "org" | "creator"
  level: number
  name: string
}

export interface EffectiveMember {
  userId: number
  username: string
  /** Account email when known; null only if the users row has none. */
  email: string | null
  roleLevel: number
  /** Path that produced the user's max-wins role (AD-12). */
  source: "override" | "group" | "org" | "creator"
  /**
   * Every contributing path whose level > 0 EXCEPT the winning one.
   * Populated by listEffectiveProjectMembers; empty array when the user has
   * access through only one path.
   */
  secondarySources: SecondarySrc[]
}

/**
 * Effective members for a project — per AD-12, max-wins across direct +
 * group + org. A user gets one row, attributed to whichever path
 * produced the highest role_level. Ties resolve by declaration order
 * (override > group > org) so an explicit project grant gets
 * attribution credit when it ties with an inherited grant.
 *
 * Per spec 02-foundations.md AD-12 "Required ops surfaces (members UI)":
 * the per-path breakdown is "non-negotiable in v1". That richer surface
 * lands in the members-panel work (Pass C); this function returns just the
 * max-wins row to keep the existing members endpoint coherent for now.
 */
export async function listEffectiveProjectMembers(
  env: Env,
  projectId: string,
  orgId: number | null,
  _createdBy: number,
): Promise<EffectiveMember[]> {
  // Each path is fetched separately and merged via max-wins so attribution
  // is exact (a JOIN-based approach would lose per-user attribution).
  const direct = await env.AQUILLA_PG.prepare(
    `SELECT pm.user_id AS user_id, u.username AS username, u.email AS email, pm.role_level AS role_level
     FROM project_members pm
     INNER JOIN users u ON u.id = pm.user_id
     WHERE pm.project_id = ?`,
  )
    .bind(projectId)
    .all<{ user_id: number; username: string; email: string | null; role_level: number }>()

  // Collect ALL per-path contributions keyed by userId, then derive the
  // winner and secondarySources in a second pass.
  type PathEntry = { source: EffectiveMember["source"]; level: number; priority: number }
  const allPaths = new Map<number, { username: string; email: string | null; paths: PathEntry[] }>()

  const record = (
    userId: number,
    username: string,
    email: string | null,
    source: EffectiveMember["source"],
    level: number,
  ): void => {
    const existing = allPaths.get(userId)
    if (!existing) {
      allPaths.set(userId, { username, email, paths: [] })
    } else if (!existing.email && email) {
      existing.email = email
    }
    allPaths.get(userId)!.paths.push({ source, level, priority: SOURCE_PRIORITY[source] })
  }

  for (const r of direct.results ?? []) {
    record(r.user_id, r.username, r.email, "override", r.role_level)
  }

  // AD-12: surface every user who reaches the project via a group attached
  // to it. MAX-aggregate across group memberships gives the user's best
  // group-level grant; the per-group breakdown is a Pass C concern.
  const groupRows = await env.AQUILLA_PG.prepare(
    `SELECT gm.user_id AS user_id,
            u.username AS username,
            u.email AS email,
            MAX(gpg.role_level) AS role_level
       FROM group_project_grants gpg
       JOIN group_members gm ON gm.group_id = gpg.group_id
       JOIN users u          ON u.id = gm.user_id
      WHERE gpg.project_id = ?
      GROUP BY gm.user_id, u.username, u.email`,
  )
    .bind(projectId)
    .all<{ user_id: number; username: string; email: string | null; role_level: number | null }>()

  for (const r of groupRows.results ?? []) {
    if (r.role_level == null) continue
    record(r.user_id, r.username, r.email, "group", r.role_level)
  }

  if (orgId != null) {
    const orgMembers = await env.AQUILLA_PG.prepare(
      `SELECT om.user_id AS user_id, u.username AS username, u.email AS email, om.role_level AS role_level
       FROM org_members om
       INNER JOIN users u ON u.id = om.user_id
       WHERE om.org_id = ?`,
    )
      .bind(orgId)
      .all<{ user_id: number; username: string; email: string | null; role_level: number }>()

    // Direct and group paths are already recorded above, so `allPaths` tells
    // us which other paths each org member holds on THIS project — exactly
    // what orgPathContribution needs (AQU-435 floor + AQU-1274 no silent
    // demotion). Same rule as the resolver, so this roster can't disagree
    // with what enforcement does.
    for (const r of orgMembers.results ?? []) {
      const existing = allPaths.get(r.user_id)?.paths ?? []
      const level = orgPathContribution({
        orgLevel: r.role_level,
        hasDirectGrant: existing.some((p) => p.source === "override"),
        hasGroupGrant: existing.some((p) => p.source === "group"),
      })
      if (level == null) continue
      record(r.user_id, r.username, r.email, "org", level)
    }
  }

  // Derive winner + secondarySources for each user.
  const results: EffectiveMember[] = []
  for (const [userId, { username, email, paths }] of allPaths) {
    // Sort paths: highest level first, ties broken by priority (higher wins).
    paths.sort((a, b) => b.level - a.level || b.priority - a.priority)
    const winner = paths[0]
    const secondary: SecondarySrc[] = paths
      .slice(1)
      .filter((p) => p.level > 0)
      .map((p) => ({ source: p.source, level: p.level, name: roleNameForLevel(p.level) }))
    results.push({
      userId,
      username,
      email,
      roleLevel: winner.level,
      source: winner.source,
      secondarySources: secondary,
    })
  }

  return results.sort(
    (a, b) => b.roleLevel - a.roleLevel || a.username.localeCompare(b.username),
  )
}

const SOURCE_PRIORITY: Record<EffectiveMember["source"], number> = {
  override: 4,
  group: 3,
  org: 2,
  creator: 1,
}

type PathEntry = { source: EffectiveMember["source"]; level: number; priority: number }

/**
 * Given every per-path contribution for the users on one project, derive each
 * user's max-wins row (winner + secondarySources), sorted for display. Shared
 * by listEffectiveProjectMembers and listEffectiveMembersForOrg so both agree
 * on attribution semantics.
 */
function deriveEffectiveMembers(
  allPaths: Map<number, { username: string; email?: string | null; paths: PathEntry[] }>,
): EffectiveMember[] {
  const results: EffectiveMember[] = []
  for (const [userId, { username, email = null, paths }] of allPaths) {
    paths.sort((a, b) => b.level - a.level || b.priority - a.priority)
    const winner = paths[0]
    const secondary: SecondarySrc[] = paths
      .slice(1)
      .filter((p) => p.level > 0)
      .map((p) => ({ source: p.source, level: p.level, name: roleNameForLevel(p.level) }))
    results.push({
      userId,
      username,
      email,
      roleLevel: winner.level,
      source: winner.source,
      secondarySources: secondary,
    })
  }
  return results.sort(
    (a, b) => b.roleLevel - a.roleLevel || a.username.localeCompare(b.username),
  )
}

export interface ProjectEffectiveMembers {
  projectId: string
  /** projects.created_by. History only — not a grant path (AQU-2357). */
  createdBy: number | null
  members: EffectiveMember[]
}

/**
 * Batched membership-matrix resolver (AQU-218). Computes effective members for
 * EVERY non-archived project the viewer can access in `orgId`, in a small
 * constant number of queries regardless of project count — replacing the
 * client's per-project /:projectId/members fan-out that flooded the connection
 * pool (~4 queries × N projects). org_members is fetched ONCE here, not once
 * per project; direct/group/creator paths are resolved set-based with IN().
 *
 * Result is per-project max-wins rows identical to listEffectiveProjectMembers
 * for each project, so the matrix renders unchanged.
 */
export async function listEffectiveMembersForOrg(
  env: Env,
  orgId: number,
  viewerId: number,
): Promise<ProjectEffectiveMembers[]> {
  // 1. The viewer's accessible non-archived projects in this org. Mirrors the
  //    access predicate of GET /api/v2/projects so the matrix columns match.
  const accessible = await env.AQUILLA_PG.prepare(
    `SELECT p.id AS id, p.created_by AS created_by
       FROM projects p
       LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?
       LEFT JOIN org_members om     ON om.org_id = p.org_id AND om.user_id = ?
       LEFT JOIN (
         SELECT gpg.project_id, MAX(gpg.role_level) AS max_grant
           FROM group_project_grants gpg
           JOIN group_members gm ON gm.group_id = gpg.group_id
          WHERE gm.user_id = ?
          GROUP BY gpg.project_id
       ) gg ON gg.project_id = p.id
      WHERE p.org_id = ? AND p.archived_at IS NULL
        AND (
          pm.user_id = ?
          OR gg.max_grant IS NOT NULL
          OR (om.user_id = ? AND om.role_level >= ${ORG_WIDE_ACCESS_FLOOR})
        )`,
  )
    .bind(viewerId, viewerId, viewerId, orgId, viewerId, viewerId)
    .all<{ id: string; created_by: number }>()

  const projects = accessible.results ?? []
  if (projects.length === 0) return []

  const projectIds = projects.map((p) => p.id)
  const placeholders = projectIds.map(() => "?").join(", ")

  // 2. org_members — fetched ONCE for the whole matrix (the old hot path that
  //    re-ran this per project). Applies as the "org" path to every project,
  //    since all accessible projects here belong to orgId.
  const orgMembers = await env.AQUILLA_PG.prepare(
    `SELECT om.user_id AS user_id, u.username AS username, om.role_level AS role_level
       FROM org_members om
       INNER JOIN users u ON u.id = om.user_id
      WHERE om.org_id = ?`,
  )
    .bind(orgId)
    .all<{ user_id: number; username: string; role_level: number }>()

  // 3. Direct project_members across all accessible projects, in one query.
  const direct = await env.AQUILLA_PG.prepare(
    `SELECT pm.project_id AS project_id, pm.user_id AS user_id,
            u.username AS username, pm.role_level AS role_level
       FROM project_members pm
       INNER JOIN users u ON u.id = pm.user_id
      WHERE pm.project_id IN (${placeholders})`,
  )
    .bind(...projectIds)
    .all<{ project_id: string; user_id: number; username: string; role_level: number }>()

  // 4. Group grants across all accessible projects, MAX-aggregated per
  //    (project, user) just like the per-project resolver.
  const groups = await env.AQUILLA_PG.prepare(
    `SELECT gpg.project_id AS project_id, gm.user_id AS user_id,
            u.username AS username, MAX(gpg.role_level) AS role_level
       FROM group_project_grants gpg
       JOIN group_members gm ON gm.group_id = gpg.group_id
       JOIN users u          ON u.id = gm.user_id
      WHERE gpg.project_id IN (${placeholders})
      GROUP BY gpg.project_id, gm.user_id, u.username`,
  )
    .bind(...projectIds)
    .all<{ project_id: string; user_id: number; username: string; role_level: number | null }>()

  const pathsByProject = new Map<string, Map<number, { username: string; paths: PathEntry[] }>>()
  const ensure = (projectId: string): Map<number, { username: string; paths: PathEntry[] }> => {
    let m = pathsByProject.get(projectId)
    if (!m) {
      m = new Map()
      pathsByProject.set(projectId, m)
    }
    return m
  }
  const record = (
    projectId: string,
    userId: number,
    username: string,
    source: EffectiveMember["source"],
    level: number,
  ): void => {
    const m = ensure(projectId)
    if (!m.has(userId)) m.set(userId, { username, paths: [] })
    m.get(userId)!.paths.push({ source, level, priority: SOURCE_PRIORITY[source] })
  }

  for (const r of direct.results ?? []) {
    record(r.project_id, r.user_id, r.username, "override", r.role_level)
  }
  for (const r of groups.results ?? []) {
    if (r.role_level == null) continue
    record(r.project_id, r.user_id, r.username, "group", r.role_level)
  }
  // Org path on every accessible project. AQU-435: below Maintainer the org
  // path opens nothing; AQU-1274: it still keeps a team attachment from
  // silently demoting a higher org role. Direct and group paths are recorded
  // above, so the per-project map answers both questions.
  for (const p of projects) {
    const perProject = ensure(p.id)
    for (const om of orgMembers.results ?? []) {
      const existing = perProject.get(om.user_id)?.paths ?? []
      const level = orgPathContribution({
        orgLevel: om.role_level,
        hasDirectGrant: existing.some((x) => x.source === "override"),
        hasGroupGrant: existing.some((x) => x.source === "group"),
      })
      if (level == null) continue
      record(p.id, om.user_id, om.username, "org", level)
    }
  }

  return projects.map((p) => ({
    projectId: p.id,
    createdBy: p.created_by,
    members: deriveEffectiveMembers(ensure(p.id)),
  }))
}

export interface OrgGroupSummary {
  id: number
  name: string
  memberCount: number
  projectCount: number
  viewerIsMember: boolean
  isInternal: boolean
}

export type TeamDirectoryVisibility = "all" | "internal" | "public"

export type TeamDirectoryPageOpts = {
  q: string
  limit: number
  cursor: { id: number; name: string } | null
  visibility: TeamDirectoryVisibility
}

type OrgGroupDbRow = {
  id: number
  name: string
  is_internal: number | boolean
  member_count: number
  project_count: number
  viewer_is_member: number
}

function mapOrgGroupRow(r: OrgGroupDbRow): OrgGroupSummary {
  return {
    id: r.id,
    name: r.name,
    memberCount: r.member_count,
    projectCount: r.project_count,
    viewerIsMember: r.viewer_is_member === 1,
    isInternal: r.is_internal === 1 || r.is_internal === true,
  }
}

export function parseTeamDirectoryVisibility(raw: string | undefined): TeamDirectoryVisibility {
  if (raw === "internal" || raw === "public" || raw === "all") return raw
  return "all"
}

/**
 * One page (or the full set) of teams in an org, ordered by name. Used by the
 * org Teams table so search and infinite scroll do not dump every group.
 * `memberOnly` is the AQU-789 gate: non-maintainers only see teams they belong to.
 */
export async function listOrgGroupsPage(
  env: Env,
  orgId: number,
  viewerId: number,
  page: TeamDirectoryPageOpts | null,
  access: { memberOnly: boolean },
): Promise<{ groups: OrgGroupSummary[]; nextCursor: string | null }> {
  const extraWhere: string[] = []
  const extraBinds: unknown[] = []
  if (access.memberOnly) {
    extraWhere.push(
      "EXISTS (SELECT 1 FROM group_members gm_vis WHERE gm_vis.group_id = g.id AND gm_vis.user_id = ?)",
    )
    extraBinds.push(viewerId)
  }
  if (page?.q) {
    extraWhere.push("strpos(lower(g.name), ?) > 0")
    extraBinds.push(page.q)
  }
  if (page?.visibility === "internal") extraWhere.push("g.is_internal IS TRUE")
  else if (page?.visibility === "public") extraWhere.push("g.is_internal IS NOT TRUE")
  if (page?.cursor) {
    extraWhere.push("(lower(g.name) > ? OR (lower(g.name) = ? AND g.id > ?))")
    extraBinds.push(page.cursor.name.toLowerCase(), page.cursor.name.toLowerCase(), page.cursor.id)
  }
  const extraWhereSql = extraWhere.length > 0 ? ` AND ${extraWhere.join(" AND ")}` : ""
  const limitSql = page ? " LIMIT ?" : ""
  if (page) extraBinds.push(page.limit + 1)

  const rows = await env.AQUILLA_PG.prepare(
    `SELECT g.id AS id, g.name AS name, g.is_internal AS is_internal,
            (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = g.id) AS member_count,
            (SELECT COUNT(*) FROM group_project_grants gpg WHERE gpg.group_id = g.id) AS project_count,
            (EXISTS (SELECT 1 FROM group_members gm2 WHERE gm2.group_id = g.id AND gm2.user_id = ?))::int AS viewer_is_member
       FROM groups g
      WHERE g.org_id = ?
        ${extraWhereSql}
      ORDER BY LOWER(g.name), g.id
      ${limitSql}`,
  )
    .bind(viewerId, orgId, ...extraBinds)
    .all<OrgGroupDbRow>()

  const list = rows.results ?? []
  const hasMore = page != null && list.length > page.limit
  const pageRows = hasMore ? list.slice(0, page.limit) : list
  const last = pageRows[pageRows.length - 1]
  return {
    groups: pageRows.map(mapOrgGroupRow),
    nextCursor: hasMore && last ? encodeTeamDirectoryCursor(last.id, last.name) : null,
  }
}

/** Groups in an org, with counts and whether the viewer is a member. */
/** ISO-8601 for JSON; Hyperdrive may hand back a Date or a timestamp string. */
function timestampIso(value: string | Date | null | undefined): string | null {
  if (value == null) return null
  if (value instanceof Date) {
    const t = value.getTime()
    return Number.isNaN(t) ? null : value.toISOString()
  }
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString()
}

export interface OrgGroupDetail {
  id: number
  name: string
  description: string | null

  members: Array<{
    userId: number
    username: string
    email: string | null
    /** Org role (unchanged meaning). */
    roleLevel: number | null
    /** AQU-1352 P2: team-scope role; null = legacy member (per-project grants only). */
    teamRoleLevel: number | null
    addedAt: string | null
  }>
  projects: Array<{
    id: string
    name: string
    grantedRoleLevel: number
    grantedAt: string | null
    lanesExplicit: boolean
    laneIds: string[]
  }>
}

/** Members + attached projects of a single group. Null if not in this org. */
export async function getOrgGroupDetail(
  env: Env,
  orgId: number,
  groupId: number,
): Promise<OrgGroupDetail | null> {
  const group = await env.AQUILLA_PG.prepare(
    "SELECT id, name, description FROM groups WHERE id = ? AND org_id = ?",
  )
    .bind(groupId, orgId)
    .first<{ id: number; name: string; description: string | null }>()
  if (!group) return null

  const members = await env.AQUILLA_PG.prepare(
    `SELECT gm.user_id AS user_id, u.username AS username, u.email AS email, om.role_level AS role_level,
            gm.role_level AS team_role_level, gm.added_at AS added_at
       FROM group_members gm
       JOIN users u ON u.id = gm.user_id
       LEFT JOIN org_members om ON om.org_id = ? AND om.user_id = gm.user_id
      WHERE gm.group_id = ?
      ORDER BY LOWER(u.username)`,
  )
    .bind(orgId, groupId)
    .all<{ user_id: number; username: string; email: string | null; role_level: number | null; team_role_level: number | null; added_at: string | Date | null }>()

  const projects = await env.AQUILLA_PG.prepare(
    `SELECT gpg.project_id AS id, p.name AS name, gpg.role_level AS granted,
            gpg.granted_at AS granted_at, gpg.lanes_explicit AS lanes_explicit
       FROM group_project_grants gpg
       JOIN projects p ON p.id = gpg.project_id
      WHERE gpg.group_id = ? AND p.org_id = ?
      ORDER BY LOWER(p.name)`,
  )
    .bind(groupId, orgId)
    .all<{
      id: string
      name: string
      granted: number
      granted_at: string | Date | null
      lanes_explicit: boolean | number | string
    }>()
  const laneRows = await env.AQUILLA_PG.prepare(
    "SELECT project_id, lane_id FROM group_project_lanes WHERE group_id = ? ORDER BY lane_id",
  )
    .bind(groupId)
    .all<{ project_id: string; lane_id: string }>()
  const lanesByProject = new Map<string, string[]>()
  for (const row of laneRows.results ?? []) {
    const list = lanesByProject.get(row.project_id) ?? []
    list.push(row.lane_id)
    lanesByProject.set(row.project_id, list)
  }

  return {
    id: group.id,
    name: group.name,
    description: group.description ?? null,
    members: (members.results ?? []).map((m) => ({
      userId: m.user_id,
      username: m.username,
      email: m.email ?? null,
      roleLevel: m.role_level,
      teamRoleLevel: m.team_role_level == null ? null : Number(m.team_role_level),
      addedAt: timestampIso(m.added_at),
    })),
    projects: (projects.results ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      grantedRoleLevel: p.granted,
      grantedAt: timestampIso(p.granted_at),
      lanesExplicit:
        p.lanes_explicit === true ||
        p.lanes_explicit === 1 ||
        p.lanes_explicit === "t" ||
        p.lanes_explicit === "true",
      laneIds: lanesByProject.get(p.id) ?? [],
    })),
  }
}

/** True if a group with this id exists in this org. */
export async function groupExistsInOrg(env: Env, orgId: number, groupId: number): Promise<boolean> {
  const row = await env.AQUILLA_PG.prepare(
    "SELECT 1 AS ok FROM groups WHERE id = ? AND org_id = ?",
  ).bind(groupId, orgId).first<{ ok: number }>()
  return row != null
}

export interface GroupRow { id: number; name: string; description: string | null }

/** Create a group. Returns null if the name already exists in the org. */
export async function createGroup(env: Env, orgId: number, name: string, description: string | null, createdBy: number): Promise<GroupRow | null> {
  const existing = await env.AQUILLA_PG.prepare(
    "SELECT id FROM groups WHERE org_id = ? AND name = ?",
  ).bind(orgId, name).first<{ id: number }>()
  if (existing) return null
  const row = await env.AQUILLA_PG.prepare(
    "INSERT INTO groups (org_id, name, description, created_by) VALUES (?, ?, ?, ?) RETURNING id, name, description",
  ).bind(orgId, name, description, createdBy).first<GroupRow>()
  return row
}

/** Update name/description. Returns null on duplicate-name conflict. */
export async function updateGroup(env: Env, orgId: number, groupId: number, name: string | undefined, description: string | undefined): Promise<GroupRow | null> {
  if (name != null) {
    const clash = await env.AQUILLA_PG.prepare(
      "SELECT id FROM groups WHERE org_id = ? AND name = ? AND id != ?",
    ).bind(orgId, name, groupId).first<{ id: number }>()
    if (clash) return null
  }
  await env.AQUILLA_PG.prepare(
    `UPDATE groups SET
       name = COALESCE(?, name),
       description = COALESCE(?, description),
       updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND org_id = ?`,
  ).bind(name ?? null, description ?? null, groupId, orgId).run()
  return env.AQUILLA_PG.prepare(
    "SELECT id, name, description FROM groups WHERE id = ?",
  ).bind(groupId).first<GroupRow>()
}

/** Delete a group (FK cascades members + grants). */
export async function deleteGroup(env: Env, orgId: number, groupId: number): Promise<void> {
  // The Postgres schema omits FK constraints (migration choice), so cascade the
  // child rows explicitly — SQLite's ON DELETE CASCADE did this for us before.
  await env.AQUILLA_PG.batch([
    env.AQUILLA_PG.prepare("DELETE FROM group_members WHERE group_id = ?").bind(groupId),
    env.AQUILLA_PG.prepare("DELETE FROM group_project_grants WHERE group_id = ?").bind(groupId),
    env.AQUILLA_PG.prepare("DELETE FROM groups WHERE id = ? AND org_id = ?").bind(groupId, orgId),
  ])
}

/**
 * Add someone to a group. Returns "not-org-member" when the target has no
 * org_members row and `allowExternal` was not asked for.
 *
 * AQU-2238: `allowExternal` adds someone who has no org_members row — a guest
 * staffed onto one team and nothing else.
 *
 * Without it, staffing a team with an outside person meant adding them to the
 * org roster, adding them to the team, then removing the org row again to claw
 * the org-wide visibility back. That dance needs an org OWNER, writes a roster
 * row nobody wanted, and is invisibly lossy if the last step is forgotten.
 *
 * The guest's reach is exactly the team's `group_project_grants` (resolved by
 * resolveProjectRole's group path) plus the guest-org visibility
 * `listProjectGrantOrgIds` already grants to a team-granted user — never the
 * org-wide path, which fires only at ORG_WIDE_ACCESS_FLOOR on a real
 * org_members row they do not have. It confers no more than
 * `POST /projects/:id/members` (project_lead+, any platform user by username)
 * already did at the project scope; this closes the gap where team membership
 * was the one access path that demanded prior org membership.
 */
export async function addGroupMember(
  env: Env,
  orgId: number,
  groupId: number,
  targetUserId: number,
  addedBy: number,
  opts: { allowExternal?: boolean } = {},
): Promise<"ok" | "ok-external" | "not-org-member"> {
  const orgRole = await getOrgMemberRole(env, orgId, targetUserId)
  if (orgRole == null && !opts.allowExternal) return "not-org-member"
  await env.AQUILLA_PG.prepare(
    "INSERT INTO group_members (group_id, user_id, added_by) VALUES (?, ?, ?) ON CONFLICT(group_id, user_id) DO NOTHING",
  ).bind(groupId, targetUserId, addedBy).run()
  return orgRole == null ? "ok-external" : "ok"
}

export async function removeGroupMember(env: Env, groupId: number, userId: number): Promise<void> {
  await env.AQUILLA_PG.prepare("DELETE FROM group_members WHERE group_id = ? AND user_id = ?").bind(groupId, userId).run()
}

/** Attach (or re-grant) a project to a group. Returns "cross-org" if the project isn't in this org. */
export async function attachGroupProject(env: Env, orgId: number, groupId: number, projectId: string, roleLevel: number, grantedBy: number): Promise<"ok" | "cross-org" | "no-project"> {
  const proj = await env.AQUILLA_PG.prepare("SELECT org_id FROM projects WHERE id = ?").bind(projectId).first<{ org_id: number | null }>()
  if (!proj) return "no-project"
  if (proj.org_id !== orgId) return "cross-org"
  await env.AQUILLA_PG.prepare(
    // AQU-2355: an attachment lists its lanes (`group_project_lanes`); there is
    // no "every lane, forever" attachment, so the flag is always true.
    `INSERT INTO group_project_grants (group_id, project_id, role_level, granted_by, lanes_explicit) VALUES (?, ?, ?, ?, TRUE)
     ON CONFLICT(group_id, project_id) DO UPDATE SET role_level = excluded.role_level, granted_by = excluded.granted_by, lanes_explicit = TRUE`,
  ).bind(groupId, projectId, roleLevel, grantedBy).run()
  return "ok"
}

/** Change the granted role for an existing attachment. Returns false if no attachment. */
export async function updateGroupProjectRole(env: Env, groupId: number, projectId: string, roleLevel: number): Promise<boolean> {
  const existing = await env.AQUILLA_PG.prepare(
    "SELECT role_level FROM group_project_grants WHERE group_id = ? AND project_id = ?",
  ).bind(groupId, projectId).first()
  if (!existing) return false
  await env.AQUILLA_PG.prepare(
    "UPDATE group_project_grants SET role_level = ? WHERE group_id = ? AND project_id = ?",
  ).bind(roleLevel, groupId, projectId).run()
  return true
}

export async function detachGroupProject(env: Env, groupId: number, projectId: string): Promise<void> {
  await env.AQUILLA_PG.prepare("DELETE FROM group_project_lanes WHERE group_id = ? AND project_id = ?").bind(groupId, projectId).run()
  await env.AQUILLA_PG.prepare("DELETE FROM group_project_grants WHERE group_id = ? AND project_id = ?").bind(groupId, projectId).run()
}

/**
 * AQU-538: per-target-language-lane rollup for a project. Aggregated from
 * `file_section_progress` file-scope rows (`scope='file'`) grouped by the
 * lane's tag. `lane: ''` is the former default lane (the project's configured
 * `targetLanguage`, labeled client-side) and is present whenever the project
 * has a lane row or file-scope progress rows for it.
 *
 * `validatedCells` mirrors the per-file progress route: cells whose endorsement
 * count meets the project's `validationCount` threshold (default 1, cap 15).
 * `lastEditAt` is the most recent progress-projection update in the lane
 * (updated on every edit / validation that touches the lane), which avoids a
 * heavy per-lane cells scan.
 *
 * AQU-1599: `totalCells` on a lane with no progress rows of its own is borrowed
 * from the SOURCE lane's rows, not from the `''` lane's — the source-cell count
 * is a fact about the source text, and reading it off the former default target
 * lane meant archiving that lane zeroed every other lane's denominator.
 */
export interface PortfolioLane {
  lane: string
  totalCells: number
  filledCells: number
  validatedCells: number
  lastEditAt: number | null
  /** Display name from the `lanes` row. Absent when the project has no row yet. */
  name?: string | null
  /** Opaque lane id. */
  laneId?: string | null
  /** Display order from `lanes.position`. */
  position?: number
  /** AQU-1458: archived lanes stay in the payload so the overview can tuck them away. */
  archived?: boolean
  /** Source lanes ride along so the language pair is read from the row. Chips skip them. */
  role?: "source" | "target"
  /**
   * AQU-1951: this language's recordings. Cells with a selected dub take in
   * this lane, and those whose takes meet the project's audio threshold. Read
   * from the same file-scope progress rows as the text numbers above (and as
   * the plan board's AUD bars), over the AUDIO form of the counted-file rule,
   * so a dubbing project's cue sheet counts. Measured against the project's
   * `audioTotalCells`: which cells exist does not change with the language.
   */
  audioCells: number
  validatedAudioCells: number
  /**
   * AQU-1954: what this language's recordings are measured against. Every
   * file (its cue sheet where it has one) when the language's "Records audio"
   * switch is on; otherwise only the files with a recording in this language,
   * plus any file with a cue sheet. A language nobody records in therefore owes
   * nothing, and does not pull the project's "All" audio down.
   */
  audioTotalCells: number
  /** AQU-1954: the language row's "Records audio" switch. */
  recordsAudio: boolean
  /**
   * Media redesign slice 1: what the language delivers — Text, Audio, or Text
   * and audio — or null when nobody has chosen yet (counts as Text). The
   * client measures each language by it (`portfolioMeasure`,
   * src/lib/frontier/portfolio-metrics.ts).
   */
  delivers: LaneDelivers | null
  /**
   * Media redesign slice 1: lines whose text is validated AND whose recording
   * is approved, at the project's two thresholds — what a "Text and audio"
   * language counts as done. From the joint histogram of the same rows as
   * `validatedCells`.
   */
  bothValidatedCells: number
  /**
   * Question 276: the language counted file by file, each file by its own
   * Delivers over the language's. Sent only when one of its files counts
   * differently; the client reads it through `laneFigures`.
   */
  byFile?: LaneFileCounted
}

export interface PortfolioRow { id: string; name: string; totalCells: number; validatedCells: number; filledCells: number; lastEditAt: number | null; audioTotalCells: number; recordsAudio: boolean; audioCells: number; validatedAudioCells: number; recordedMs: number; deadlineAt: string | null; aiDraftedCells: number; lanes: PortfolioLane[]; unitsTotal: number; unitsDone: number; unitsOverdue: number; /** AQU-2105: set on a LangQuest-linked project — the followed language and whether its sync is healthy. */ langquest?: ProjectLangQuestState | null }
export interface OrgPortfolioRow extends PortfolioRow { orgId: number }

/** Soft-deleted file in an org the caller can see (Archived → Recently deleted). */
export interface OrgDeletedFile {
  fileId: string
  name: string
  projectId: string
  projectName: string
  fileType: string
  cellCount: number
  deletedAt: number
}

interface PortfolioDbRow {
  org_id: number
  id: string
  name: string
  deadline_at: string | null
  total_cells: number
  validated_cells: number
  filled_cells: number
  ai_drafted_cells: number
  last_edit_at: number | null
  /** AQU-1566: what audio coverage divides by (a dubbing file's cue sheet, else the file). */
  audio_total_cells: number
  /** AQU-1954: whether any of the project's languages has "Records audio" on (lane rows, migration 0173). */
  records_audio: boolean | null
  audio_cells: number
  validated_audio_cells: number
  recorded_ms: number
  // AQU-1097: planning units — how many this project has, how many a manager
  // has marked done, and how many are past their target date without a mark.
  units_total: number
  units_done: number
  units_overdue: number
  created_by: number | string | null
}

/** Text totals recomputed from the lanes this caller may see. */
interface VisiblePortfolioText {
  lanes: PortfolioLane[]
  totalCells: number
  filledCells: number
  validatedCells: number
  lastEditAt: number | null
  aiDraftedCells: number
}

function laterEdit(a: number | null, b: number | null): number | null {
  if (a == null || !Number.isFinite(a)) return b
  if (b == null || !Number.isFinite(b)) return a
  return Math.max(a, b)
}

/**
 * AQU-1952: a project's text totals across two or more target languages. The
 * file counters cannot give them: `files.filled_count` and `approved_count`
 * count one row per LANE while `files.cell_count` counts each cell once, so a
 * two-language project read e.g. 3540/3042 and its "All" percentages pinned
 * at 100% (German 94% and Tok Pisin 22% were simply added). Summing the lanes,
 * totals included, gives all the languages' work done over all the languages'
 * work — 94% and 22% read 58% — the same answer the read wall's per-caller
 * totals below and the Monday push (AQU-1620) already give. With one language
 * the file counters ARE that language's work, so they stand and a one-language
 * project reads exactly as before. Null keeps the counters.
 */
function textAcrossLanes(lanes: readonly PortfolioLane[]) {
  const targets = lanes.filter((lane) => lane.role !== "source")
  if (targets.length < 2) return null
  return portfolioTextFromVisibleLanes(targets, new Set(targets.map((lane) => lane.lane)))
}

/**
 * AQU-1954 (Sam, 2026-10-14): the "All" audio of a project with two or more
 * languages is every language's recordings over every language's audio work,
 * the same rule as `textAcrossLanes`. German at 76% beside a Tok Pisin that
 * owes the same files and has recorded none reads 38%, not 76%. A language
 * whose switch is off and that has recorded nothing owes nothing, so it leaves
 * the average alone. Every target lane counts, archived ones included, as for
 * text; the read wall does not apply (a recording is not a lane's text). Null
 * keeps the project-wide counts.
 */
function audioAcrossLanes(lanes: readonly PortfolioLane[]) {
  const targets = lanes.filter((lane) => lane.role !== "source")
  if (targets.length < 2) return null
  return {
    audioTotalCells: targets.reduce((sum, lane) => sum + (lane.audioTotalCells ?? 0), 0),
    audioCells: targets.reduce((sum, lane) => sum + lane.audioCells, 0),
    validatedAudioCells: targets.reduce((sum, lane) => sum + lane.validatedAudioCells, 0),
    recordsAudio: targets.some((lane) => lane.recordsAudio === true),
  }
}

/**
 * Lines owed, started and done per project, exactly as the org dashboard shows
 * them: each language by what it delivers, over every language's lines. For
 * the admin console, whose own rollup counted validated text alone and so read
 * 67% where the dashboard read 0%. A project missing from the result (archived,
 * or in no org) has no dashboard figure, and its caller keeps its own.
 */
export async function portfolioMeasures(
  db: Env["AQUILLA_PG"],
  projects: readonly { id: string; orgId: number | null; totalCells: number; filledCells: number; validatedCells: number }[],
): Promise<Map<string, LaneMeasure>> {
  const orgIds = [...new Set(projects.map((p) => p.orgId).filter((id): id is number => id != null))]
  const { lanes: lanesByProject } = await fetchPortfolioLanes({ AQUILLA_PG: db }, orgIds, projects.map((p) => p.id))
  const out = new Map<string, LaneMeasure>()
  for (const p of projects) {
    const lanes = lanesByProject.get(p.id)
    if (!lanes) continue
    const { totalCells, filledCells, validatedCells } = textAcrossLanes(lanes) ?? p
    out.set(p.id, portfolioMeasure({ totalCells, filledCells, validatedCells, lanes }))
  }
  return out
}

function mapPortfolioRow(
  r: PortfolioDbRow,
  lanesByProject: Map<string, PortfolioLane[]>,
  visibleText?: VisiblePortfolioText,
  sourceActivityAt: number | null = null,
): PortfolioRow {
  const acrossLanes = visibleText ? null : textAcrossLanes(lanesByProject.get(r.id) ?? [])
  const audioLanes = audioAcrossLanes(lanesByProject.get(r.id) ?? [])
  return {
    id: r.id,
    name: r.name,
    totalCells: visibleText ? visibleText.totalCells : acrossLanes?.totalCells ?? r.total_cells,
    validatedCells: visibleText ? visibleText.validatedCells : acrossLanes?.validatedCells ?? r.validated_cells,
    filledCells: visibleText ? visibleText.filledCells : acrossLanes?.filledCells ?? r.filled_cells,
    aiDraftedCells: visibleText ? visibleText.aiDraftedCells : r.ai_drafted_cells,
    lastEditAt: laterEdit(visibleText ? visibleText.lastEditAt : r.last_edit_at, sourceActivityAt),
    // Lane-independent like the audio counts, so the read wall leaves it alone.
    audioTotalCells: audioLanes?.audioTotalCells ?? (Number(r.audio_total_cells) || 0),
    recordsAudio: audioLanes?.recordsAudio ?? r.records_audio === true,
    audioCells: audioLanes?.audioCells ?? r.audio_cells,
    validatedAudioCells: audioLanes?.validatedAudioCells ?? r.validated_audio_cells,
    recordedMs: r.recorded_ms,
    deadlineAt: r.deadline_at,
    lanes: visibleText ? visibleText.lanes : (lanesByProject.get(r.id) ?? []),
    unitsTotal: Number(r.units_total) || 0,
    unitsDone: Number(r.units_done) || 0,
    unitsOverdue: Number(r.units_overdue) || 0,
  }
}

const MAX_VALIDATION_LEVEL = 15

interface LaneDbRow {
  project_id: string
  target_lang: string | null
  /**
   * AQU-1599: which lane this progress row belongs to. `'source'` rows are the
   * project's lane-independent numbers (the source-cell denominator), not a
   * language anyone translates into, so they feed the denominator below and
   * never become a lane chip.
   */
  lane_role: string
  total_count: number | string
  filled_count: number | string
  validator_histogram: Record<string, number> | string | null
  updated_at: number | string | null
  // AQU-1083: the structural subset of each of the three above, so a lane can
  // subtract at read time exactly as the headline numbers beside it do.
  structural_count: number | string | null
  structural_filled_count: number | string | null
  structural_validator_histogram: Record<string, number> | string | null
  // AQU-1951: the lane's audio pair, and its structural subset.
  audio_count: number | string | null
  audio_validator_histogram: Record<string, number> | string | null
  structural_audio_count: number | string | null
  structural_audio_validator_histogram: Record<string, number> | string | null
  /** Media redesign slice 1: the joint text × audio histogram, and its structural share. */
  text_audio_validator_histogram: Record<string, number> | string | null
  structural_text_audio_validator_histogram: Record<string, number> | string | null
  /**
   * AQU-1951: 1 when the row's file counts as TEXT work, else 0. The query admits
   * every file whose RECORDINGS count, a superset that adds the cue sheet, so
   * the text sums must skip the rows this is false for.
   */
  text_counted: number | string
  /** AQU-1954: the row's file, and for a cue sheet the file it is anchored to. */
  file_id: string
  file_role: string | null
  anchor_file_id: string | null
  /** Question 276: the row's file's own Delivers (files.meta), or null. */
  file_delivers: string | null
}

interface PortfolioSettingsDbRow {
  project_id: string
  validation_count: number | string | null
  /** AQU-1951: the audio threshold, read the way the portfolio's policy CTE reads it. */
  validation_count_audio?: number | string | null
  /** AQU-1083 effective policy, already COALESCEd project → org → 'true'. */
  count_structural?: string | null
}

/** Endorsement threshold at which a cell counts as validated, per the project's settings (default 1, cap 15). */
function readValidationCounts(
  settingsRows: PortfolioSettingsDbRow[],
  column: "validation_count" | "validation_count_audio" = "validation_count",
): Map<string, number> {
  const out = new Map<string, number>()
  for (const row of settingsRows) {
    const value = Math.floor(Number(row[column]))
    const threshold = Number.isFinite(value) ? Math.min(MAX_VALIDATION_LEVEL, Math.max(1, value)) : 1
    out.set(row.project_id, threshold)
  }
  return out
}

/** Sum of histogram buckets whose endorsement count meets the threshold. */
function validatedFromHistogram(raw: LaneDbRow["validator_histogram"], threshold: number): number {
  let value: unknown = raw
  if (typeof raw === "string") {
    try { value = JSON.parse(raw) } catch { value = null }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return 0
  let count = 0
  for (const [key, amount] of Object.entries(value as Record<string, unknown>)) {
    const bucket = Number(key)
    const cells = Number(amount)
    if (Number.isInteger(bucket) && bucket >= threshold && Number.isFinite(cells) && cells > 0) count += cells
  }
  return count
}

/**
 * Per-lane rollup for the given org's non-archived projects, keyed by project
 * id. Derive-on-read over `file_section_progress` file-scope rows (one row per
 * file per lane since migration 0055) — a SUM, not new bookkeeping. Lanes are
 * ordered by `lanes.position`, with the tag as a tiebreak for rows that have no
 * lane row to carry a position. AQU-1599 dropped the "default ('') first" rule
 * that sat in front of it: the former default lane is an ordinary lane and
 * sorts where its position says, including after a lane added later and moved
 * above it.
 */
async function fetchPortfolioLanes(
  env: Pick<Env, "AQUILLA_PG">,
  orgIds: number[],
  projectIds: readonly string[],
): Promise<{ lanes: Map<string, PortfolioLane[]>; sourceActivity: Map<string, number> }> {
  const byProject = new Map<string, PortfolioLane[]>()
  const sourceActivity = new Map<string, number>()
  if (orgIds.length === 0 || projectIds.length === 0) return { lanes: byProject, sourceActivity }
  const placeholders = orgIds.map(() => "?").join(", ")
  // One parameter also fits an unpaged portfolio with thousands of grants.
  const projectFilter = " AND p.id IN (SELECT jsonb_array_elements_text(?::text::jsonb))"
  const scopeBinds = [...orgIds, JSON.stringify(projectIds)]
  const [laneRows, settingsRows, nameRows] = await Promise.all([
    env.AQUILLA_PG.prepare(
      // AQU-1599: the lane comes from the `lanes` row the projection wrote this
      // progress row under, not from `fsp.target_lang`. The source lane's row
      // carries '' there as well (its `legacy_tag` is NULL), so grouping by the
      // column would fold the source lane's denominator into the former default
      // lane's chip and double its cells.
      `SELECT fsp.project_id AS project_id, l.legacy_tag AS target_lang,
              l.role AS lane_role,
              fsp.total_count AS total_count, fsp.filled_count AS filled_count,
              fsp.validator_histogram AS validator_histogram, fsp.updated_at AS updated_at,
              fsp.structural_count AS structural_count,
              fsp.structural_filled_count AS structural_filled_count,
              fsp.structural_validator_histogram AS structural_validator_histogram,
              fsp.audio_count AS audio_count,
              fsp.audio_validator_histogram AS audio_validator_histogram,
              fsp.structural_audio_count AS structural_audio_count,
              fsp.structural_audio_validator_histogram AS structural_audio_validator_histogram,
              fsp.text_audio_validator_histogram AS text_audio_validator_histogram,
              fsp.structural_text_audio_validator_histogram AS structural_text_audio_validator_histogram,
              CASE WHEN ${inCountedFileSql('fsp')} THEN 1 ELSE 0 END AS text_counted,
              fsp.file_id AS file_id, fr.role AS file_role, fr.anchor_file_id AS anchor_file_id,
              ${fileOwnDeliversSql("fr.meta")} AS file_delivers
         FROM file_section_progress fsp
         JOIN projects p ON p.id = fsp.project_id
         JOIN lanes l ON l.project_id = fsp.project_id AND l.id = fsp.lane_id
         LEFT JOIN files fr ON fr.project_id = fsp.project_id AND fr.id = fsp.file_id
        WHERE p.org_id IN (${placeholders}) AND p.archived_at IS NULL AND fsp.scope = 'file'
          -- AQU-1626: one progress row per file per lane, so a hidden or
          -- deleted file contributes one here too — and a lane chip that
          -- disagreed with the project total beside it is how the caption-track
          -- inflation first showed up.
          -- AQU-1951: the AUDIO form of the rule, which also admits the cue
          -- sheet a dubbing project records against; \`text_counted\` above
          -- keeps those rows out of the text sums, as the text rule did here.
          AND ${inAudioCountedFileSql('fsp')}${projectFilter}`,
    ).bind(...scopeBinds).all<LaneDbRow>(),
    env.AQUILLA_PG.prepare(
      // Driven FROM projects, not from project_settings: a project that has
      // never had a settings row still inherits its org's answer, and inner-
      // joining the settings table hides exactly those projects. The columns
      // this used to read come back null for them, which is what they meant
      // before anyway (default threshold, no registered lanes).
      // AQU-1771: both thresholds (text, and AQU-1951's audio) resolve
      // project → org → 1 like the structural policy beside them.
      `SELECT p.id AS project_id,
              ${effectiveThresholdSql("ps.validation_count", "os.validation_count")} AS validation_count,
              ${effectiveThresholdSql("ps.validation_count_audio", "os.validation_count_audio")} AS validation_count_audio,
              COALESCE(ps.count_structural, os.count_structural, 'true') AS count_structural
         FROM projects p
         LEFT JOIN project_settings ps ON ps.project_id = p.id
         LEFT JOIN org_settings os ON os.org_id = p.org_id
        WHERE p.org_id IN (${placeholders}) AND p.archived_at IS NULL${projectFilter}`,
    ).bind(...scopeBinds).all<PortfolioSettingsDbRow>(),
    env.AQUILLA_PG.prepare(
      `SELECT l.project_id AS project_id, l.id AS id, ${laneDisplayNameSql("l")} AS name,
              l.role AS role, l.legacy_tag AS legacy_tag, l.position AS position,
              l.archived_at AS archived_at, l.records_audio AS records_audio,
              l.delivers AS delivers
         FROM lanes l
         JOIN projects p ON p.id = l.project_id
        WHERE p.org_id IN (${placeholders}) AND p.archived_at IS NULL${projectFilter}`,
    ).bind(...scopeBinds).all<{
      project_id: string
      id: string
      name: string
      legacy_tag: string | null
      position: number
      archived_at: string | null
      role: string
      records_audio: boolean | null
      delivers: string | null
    }>(),
  ])
  const thresholds = readValidationCounts(settingsRows.results ?? [])
  const audioThresholds = readValidationCounts(settingsRows.results ?? [], "validation_count_audio")
  // AQU-1083: which projects leave structural cells out. Absent = count them,
  // so a project with no settings row at all keeps today's numbers.
  const excluding = new Set(
    (settingsRows.results ?? [])
      .filter((row) => row.count_structural === "false")
      .map((row) => row.project_id),
  )
  // Media redesign slice 1: what each language delivers, per (project, tag),
  // so a language that counts its recordings takes its activity clock from
  // its cue sheets too (below).
  const deliversOf = new Map<string, LaneDelivers | null>()
  for (const row of nameRows.results ?? []) {
    if (row.role === "target") deliversOf.set(`${row.project_id}\u0000${row.legacy_tag ?? ""}`, parseLaneDelivers(row.delivers))
  }
  // Accumulate one lane entry per (project, lane tag).
  const acc = new Map<string, Map<string, PortfolioLane>>()
  // AQU-1951: each lane's recordings, per (project, lane tag).
  const audioAcc = new Map<
    string,
    Map<string, { audioCells: number; validatedAudioCells: number; lastEditAt: number | null }>
  >()
  // AQU-1599: the project's source-cell count, summed over the SOURCE lane's
  // file rows. The lane-independent denominator every lane without progress
  // rows of its own borrows, and the number that used to be read off the ''
  // lane's chip.
  const sourceTotals = new Map<string, number>()
  // AQU-1954: what each language's recordings are measured against, built from
  // the same rows. Per project: each file's cell count (any lane's row says it;
  // structural cells off when the project leaves them out), each file's cue
  // sheet, and per language the files it has recorded in. A recording on a cue
  // sheet belongs to the file the sheet is anchored to.
  const fileCells = new Map<string, Map<string, number>>()
  // Question 276: each file's own Delivers, per project, read before the loop
  // so a cue sheet's row (which may come first) knows its anchor's.
  const fileOwn = new Map<string, Map<string, LaneDelivers>>()
  for (const row of laneRows.results ?? []) {
    const own = parseLaneDelivers(row.file_delivers)
    if (!own) continue
    let files = fileOwn.get(row.project_id)
    if (!files) { files = new Map(); fileOwn.set(row.project_id, files) }
    files.set(row.file_id, own)
  }
  /** What a file delivers in a language: its own over the language's. */
  const deliversIn = (projectId: string, lane: string, fileId: string): LaneDelivers | null =>
    effectiveDelivers(fileOwn.get(projectId)?.get(fileId), deliversOf.get(`${projectId}\u0000${lane}`))
  // Question 276: each language's tallies per file (a cue sheet's recordings on
  // the file it is anchored to), for the languages a file delivers differently in.
  const fileTallies = new Map<string, Map<string, Omit<LaneTallies, "audioTotal">>>()
  const fileTally = (projectId: string, lane: string, fileId: string): Omit<LaneTallies, "audioTotal"> => {
    const key = `${projectId}\u0000${lane}`
    let files = fileTallies.get(key)
    if (!files) { files = new Map(); fileTallies.set(key, files) }
    let tally = files.get(fileId)
    if (!tally) {
      tally = { total: 0, filled: 0, validated: 0, recorded: 0, audioApproved: 0, bothApproved: 0 }
      files.set(fileId, tally)
    }
    return tally
  }
  const cueSheetOf = new Map<string, Map<string, string>>()
  const audioFiles = new Map<string, Set<string>>()
  const recordedIn = new Map<string, Map<string, Set<string>>>()
  /**
   * AQU-1599: the lane-independent denominator a lane with no progress rows of
   * its own borrows — the project's source-cell count, from the SOURCE lane's
   * file rows.
   *
   * Falls back to the largest denominator any lane DOES report, because a
   * project whose rows were projected before AQU-1599 has no source-lane rows
   * until AQU-1616's batch recompute (AQU-1419's "work before and after the
   * backfill" rule), and every lane's rows carried the same denominator then.
   * Deliberately not "the '' lane's", which is the pin this ticket removes.
   */
  const laneIndependentTotal = (projectId: string): number => {
    const fromSource = sourceTotals.get(projectId)
    if (fromSource != null) return fromSource
    const lanes = acc.get(projectId)
    if (!lanes) return 0
    let best = 0
    for (const entry of lanes.values()) best = Math.max(best, entry.totalCells)
    return best
  }
  for (const row of laneRows.results ?? []) {
    const threshold = thresholds.get(row.project_id) ?? 1
    // AQU-1083: subtract per file row, then clamp — a partially backfilled
    // project must never contribute a negative number to the lane's sum.
    const drop = excluding.has(row.project_id)
    const structuralTotal = drop ? Number(row.structural_count) || 0 : 0
    const textCounted = Number(row.text_counted) === 1
    // AQU-1954: the file's cell count, its cue sheet, and (target rows only,
    // below) whether this language has recorded in it.
    const isCueSheet = row.file_role === "audio-cues" && row.anchor_file_id != null
    const audioHome = isCueSheet ? row.anchor_file_id! : row.file_id
    {
      let cells = fileCells.get(row.project_id)
      if (!cells) { cells = new Map(); fileCells.set(row.project_id, cells) }
      const total = Math.max(0, (Number(row.total_count) || 0) - structuralTotal)
      cells.set(row.file_id, Math.max(cells.get(row.file_id) ?? 0, total))
      if (isCueSheet) {
        let cues = cueSheetOf.get(row.project_id)
        if (!cues) { cues = new Map(); cueSheetOf.set(row.project_id, cues) }
        cues.set(audioHome, row.file_id)
      } else if (row.file_role !== "audio-cues") {
        // Every file that can hold recordings is a candidate, recorded or not.
        let files = audioFiles.get(row.project_id)
        if (!files) { files = new Set(); audioFiles.set(row.project_id, files) }
        files.add(audioHome)
      }
    }
    if (row.lane_role === "source") {
      // A cue sheet's source rows are not the project's text: the denominator
      // and the activity clock read text files only, as they always have.
      if (!textCounted) continue
      sourceTotals.set(
        row.project_id,
        (sourceTotals.get(row.project_id) ?? 0)
          + Math.max(0, (Number(row.total_count) || 0) - structuralTotal),
      )
      // A source-cell edit stamps this row and no target lane. The project
      // clock has to see it or a source-only session looks idle.
      const sourceUpdated = row.updated_at == null ? null : Number(row.updated_at)
      if (sourceUpdated != null && Number.isFinite(sourceUpdated)) {
        const prev = sourceActivity.get(row.project_id)
        if (prev == null || sourceUpdated > prev) sourceActivity.set(row.project_id, sourceUpdated)
      }
      continue
    }
    const lane = row.target_lang ?? ""
    // AQU-1951: the lane's recordings, from every file whose recordings count
    // (the cue sheet included), less the structural share exactly as the text
    // numbers below are. A tally of their own, so a cue sheet's row never
    // creates a text entry: a lane without text rows must still borrow the
    // lane-independent denominator below.
    let audioLanes = audioAcc.get(row.project_id)
    if (!audioLanes) { audioLanes = new Map(); audioAcc.set(row.project_id, audioLanes) }
    let audioEntry = audioLanes.get(lane)
    if (!audioEntry) {
      audioEntry = { audioCells: 0, validatedAudioCells: 0, lastEditAt: null }
      audioLanes.set(lane, audioEntry)
    }
    const audioThreshold = audioThresholds.get(row.project_id) ?? 1
    const structuralAudio = drop ? Number(row.structural_audio_count) || 0 : 0
    const structuralAudioValidated = drop
      ? validatedFromHistogram(row.structural_audio_validator_histogram, audioThreshold)
      : 0
    const recordedHere = Math.max(0, (Number(row.audio_count) || 0) - structuralAudio)
    audioEntry.audioCells += recordedHere
    if ((Number(row.audio_count) || 0) > 0) {
      let homes = recordedIn.get(row.project_id)
      if (!homes) { homes = new Map(); recordedIn.set(row.project_id, homes) }
      let recorded = homes.get(lane)
      if (!recorded) { recorded = new Set(); homes.set(lane, recorded) }
      recorded.add(audioHome)
    }
    const approvedHere = Math.max(
      0,
      validatedFromHistogram(row.audio_validator_histogram, audioThreshold) - structuralAudioValidated,
    )
    audioEntry.validatedAudioCells += approvedHere
    {
      const tally = fileTally(row.project_id, lane, audioHome)
      tally.recorded += recordedHere
      tally.audioApproved += approvedHere
    }
    // Media redesign slice 1: recording and approving are activity. A dubbing
    // project records on its cue sheet, whose rows the text clock below never
    // reads, so a file that counts its recordings reads them here (question
    // 276: by what the FILE delivers). A Text file's clock is exactly what it was.
    if (laneCountsAudio(deliversIn(row.project_id, lane, audioHome))) {
      const audioUpdated = row.updated_at == null ? null : Number(row.updated_at)
      if (audioUpdated != null && Number.isFinite(audioUpdated)) {
        audioEntry.lastEditAt = audioEntry.lastEditAt == null ? audioUpdated : Math.max(audioEntry.lastEditAt, audioUpdated)
      }
    }
    // A cue sheet's row carries recordings, not text work.
    if (!textCounted) continue
    let lanes = acc.get(row.project_id)
    if (!lanes) { lanes = new Map(); acc.set(row.project_id, lanes) }
    let entry = lanes.get(lane)
    if (!entry) {
      entry = {
        lane, totalCells: 0, filledCells: 0, validatedCells: 0, lastEditAt: null,
        audioCells: 0, validatedAudioCells: 0, audioTotalCells: 0, recordsAudio: false,
        delivers: null, bothValidatedCells: 0,
      }
      lanes.set(lane, entry)
    }
    const structuralFilled = drop ? Number(row.structural_filled_count) || 0 : 0
    const structuralValidated = drop
      ? validatedFromHistogram(row.structural_validator_histogram, threshold)
      : 0
    const totalHere = Math.max(0, (Number(row.total_count) || 0) - structuralTotal)
    const filledHere = Math.max(0, (Number(row.filled_count) || 0) - structuralFilled)
    const validatedHere = Math.max(
      0,
      validatedFromHistogram(row.validator_histogram, threshold) - structuralValidated,
    )
    const structuralBoth = drop
      ? bothApprovedFromHistogram(row.structural_text_audio_validator_histogram, threshold, audioThreshold)
      : 0
    const bothHere = Math.max(
      0,
      bothApprovedFromHistogram(row.text_audio_validator_histogram, threshold, audioThreshold) - structuralBoth,
    )
    entry.totalCells += totalHere
    entry.filledCells += filledHere
    entry.validatedCells += validatedHere
    entry.bothValidatedCells += bothHere
    {
      const tally = fileTally(row.project_id, lane, row.file_id)
      tally.total += totalHere
      tally.filled += filledHere
      tally.validated += validatedHere
      tally.bothApproved += bothHere
    }
    const updatedAt = row.updated_at == null ? null : Number(row.updated_at)
    if (updatedAt != null && Number.isFinite(updatedAt)) {
      entry.lastEditAt = entry.lastEditAt == null ? updatedAt : Math.max(entry.lastEditAt, updatedAt)
    }
  }
  // One portfolio lane per lane row, keyed by lanes.id. Progress still hangs
  // off legacy_tag (the event key). Two rows that share a tag — or that a
  // language comparison would call the same tag — stay two lanes. Settings
  // targetLanes / archivedLanes / targetLanguage are not read (AQU-1595). A
  // target lane with no progress rows of its own borrows the lane-independent
  // denominator (AQU-1599): the source lane's cell count, never the '' lane's.
  /**
   * AQU-1954: one language's audio denominator. A file counts when the
   * language's switch is on, when the file has a cue sheet (the dubbing is
   * planned), or when the language has recorded in it; it counts its cue
   * sheet's cells where it has one, else its own.
   * A file set to deliver text only counts just when something is recorded in it.
   */
  const laneAudioTotal = (projectId: string, tag: string, recordsAudio: boolean): number => {
    const files = audioFiles.get(projectId)
    if (!files) return 0
    const recorded = recordedIn.get(projectId)?.get(tag)
    const cues = cueSheetOf.get(projectId)
    const cells = fileCells.get(projectId)
    let total = 0
    for (const file of files) {
      const cue = cues?.get(file)
      // Question 276: a file set to deliver text only owes no recordings, even
      // in a language that records audio (an episode's Subtitles beside its
      // Dub). What was recorded in it anyway still counts, on both sides.
      const planned = fileOwn.get(projectId)?.get(file) !== "text" && (recordsAudio || cue != null)
      if (!planned && !recorded?.has(file)) continue
      total += cells?.get(cue ?? file) ?? 0
    }
    return total
  }
  const listed = new Map<string, PortfolioLane[]>()
  for (const row of nameRows.results ?? []) {
    const role = row.role === "source" ? "source" : "target"
    const tag = role === "target" ? (row.legacy_tag ?? "") : ""
    const progress = role === "target" ? acc.get(row.project_id)?.get(tag) : undefined
    const borrowed = role === "target" && !progress ? laneIndependentTotal(row.project_id) : 0
    const delivers = role === "target" ? parseLaneDelivers(row.delivers) : null
    const recordings = role === "target" ? audioAcc.get(row.project_id)?.get(tag) : undefined
    // Question 276: counted file by file when a file delivers differently. A
    // file's recordings are measured against its cue sheet where it has one.
    const byFile = role === "target" && fileOwn.has(row.project_id)
      ? laneCountedByFile(
          delivers,
          [...(fileTallies.get(`${row.project_id}\u0000${tag}`) ?? new Map<string, Omit<LaneTallies, "audioTotal">>())]
            .map(([fileId, tally]) => ({
              own: fileOwn.get(row.project_id)?.get(fileId),
              tallies: {
                ...tally,
                audioTotal: fileCells.get(row.project_id)?.get(cueSheetOf.get(row.project_id)?.get(fileId) ?? fileId) ?? tally.total,
              },
            })),
        )
      : null
    const entry: PortfolioLane = {
      lane: tag,
      role,
      name: row.name,
      laneId: row.id,
      position: Number(row.position) || 0,
      totalCells: progress?.totalCells ?? borrowed,
      filledCells: progress?.filledCells ?? 0,
      validatedCells: progress?.validatedCells ?? 0,
      // The recordings' clock is only set where a file counts its recordings.
      lastEditAt: laterEdit(progress?.lastEditAt ?? null, recordings?.lastEditAt ?? null),
      delivers,
      bothValidatedCells: progress?.bothValidatedCells ?? 0,
      audioCells: role === "target" ? audioAcc.get(row.project_id)?.get(tag)?.audioCells ?? 0 : 0,
      validatedAudioCells: role === "target" ? audioAcc.get(row.project_id)?.get(tag)?.validatedAudioCells ?? 0 : 0,
      audioTotalCells: role === "target" ? laneAudioTotal(row.project_id, tag, row.records_audio === true) : 0,
      recordsAudio: role === "target" && row.records_audio === true,
      ...(byFile ? { byFile } : {}),
      ...(row.archived_at != null && row.archived_at !== "" ? { archived: true } : {}),
    }
    let lanes = listed.get(row.project_id)
    if (!lanes) {
      lanes = []
      listed.set(row.project_id, lanes)
    }
    lanes.push(entry)
  }
  for (const [projectId, lanes] of listed) {
    byProject.set(
      projectId,
      // AQU-1599: position, then the tag purely as a tiebreak so the output is
      // deterministic; the former default lane gets no head start. Source
      // lanes ride along after the target lanes (chips skip them), and two
      // rows that share a tag fall back to the lane id.
      lanes.sort((a, b) => {
        const aSource = a.role === "source" ? 1 : 0
        const bSource = b.role === "source" ? 1 : 0
        if (aSource !== bSource) return aSource - bSource
        const ap = a.position ?? 1_000_000
        const bp = b.position ?? 1_000_000
        if (ap !== bp) return ap - bp
        if (a.lane !== b.lane) return a.lane < b.lane ? -1 : 1
        return (a.laneId ?? "").localeCompare(b.laneId ?? "")
      }),
    )
  }
  return { lanes: byProject, sourceActivity }
}

/**
 * AQU-745: per-project visibility predicate for the portfolio rollups. Mirrors
 * the GET /api/v2/projects access predicate (projects.ts) so the org dashboard
 * cannot leak project names the caller can't already open. A regular member
 * sees only projects reached via a direct membership or a group grant; the
 * org path (blanket visibility) fires only at Maintainer+ (ORG_WIDE_ACCESS_FLOOR),
 * and platform admins bypass entirely. Emits `<isAdmin>, <userId>×3` binds in
 * this exact order — append them to the query in the same order.
 */
const PORTFOLIO_VISIBILITY_PREDICATE = `(
          ?::int = 1
          OR EXISTS (SELECT 1 FROM project_members pm
                      WHERE pm.project_id = p.id AND pm.user_id = ?)
          OR EXISTS (SELECT 1 FROM group_project_grants gpg
                       JOIN group_members gm ON gm.group_id = gpg.group_id
                      WHERE gpg.project_id = p.id AND gm.user_id = ?)
          OR EXISTS (SELECT 1 FROM org_members om
                      WHERE om.org_id = p.org_id AND om.user_id = ?
                        AND om.role_level >= ${ORG_WIDE_ACCESS_FLOOR})
        )`

/**
 * AQU-1083: does this project count structural cells toward progress? Its own
 * answer, else its org's, else yes.
 *
 * MAX() because the surrounding query groups by project and these join 1:1 —
 * the same reason source_language is read that way. STORED generated columns,
 * never the settings blob: parsing ~6 MB of JSON per fan-out row is what timed
 * this dashboard out at 15 seconds in the first place.
 */
const PORTFOLIO_EXCLUDE_STRUCTURAL =
  "COALESCE(MAX(ps.count_structural), MAX(os.count_structural)) = 'false'"

/**
 * `total − structural` when the policy excludes, floored at zero.
 *
 * Exported for the admin console's project rollup (AQU-1911), which joins
 * `project_settings ps` and `org_settings os` under the same aliases so a
 * project reads the same validated % there as on its org dashboard.
 */
export const lessStructural = (total: string, structural: string) =>
  `GREATEST(0, ${total} - CASE WHEN ${PORTFOLIO_EXCLUDE_STRUCTURAL} THEN ${structural} ELSE 0 END)`

/**
 * AQU-1954: does this file's audio count toward the project's audio numbers?
 *
 * Every file does when the project's language records audio (`ra`, from the
 * lane rows' switch, migration 0173). Otherwise only a file somebody has
 * recorded in, or one with a cue sheet, which declares the dubbing before the
 * first take: the plan board's own rule (`audioFileIds`). Without this a
 * project with one recorded book among sixty-five text books divided its
 * takes by the whole Bible, while its board, on the same page, measured only
 * the recorded book.
 *
 * Question 276: a file set to deliver text only owes no recordings, so it
 * counts only when somebody recorded in it. `laneAudioTotal` is the same rule
 * for one language.
 */
const PORTFOLIO_FILE_EXPECTS_AUDIO =
  `(af.file_id IS NOT NULL OR (${fileOwnDeliversSql("f.meta")} IS DISTINCT FROM 'text' AND (ra.records_audio IS TRUE OR cue.anchor_file_id IS NOT NULL)))`

/**
 * The per-project cell rollups.
 *
 * ai_drafted follows the policy for the same reason audio does: the client
 * divides it by total_cells, so shrinking the denominator alone would let a
 * scripture project whose headings were machine-drafted read over 100%.
 */
const PORTFOLIO_CELL_COLUMNS = `
            ${lessStructural('COALESCE(SUM(f.cell_count), 0)', 'COALESCE(SUM(f.structural_cell_count), 0)')} AS total_cells,
            ${lessStructural('COALESCE(SUM(f.approved_count), 0)', 'COALESCE(SUM(f.structural_approved_count), 0)')} AS validated_cells,
            ${lessStructural('COALESCE(SUM(f.filled_count), 0)', 'COALESCE(SUM(f.structural_filled_count), 0)')} AS filled_cells,
            ${lessStructural('COALESCE(SUM(f.ai_drafted_count), 0)', 'COALESCE(SUM(f.structural_ai_drafted_count), 0)')} AS ai_drafted_cells,
            ${lessStructural(`COALESCE(SUM(CASE WHEN ${PORTFOLIO_FILE_EXPECTS_AUDIO} THEN COALESCE(cue.cell_count, f.cell_count) END), 0)`, `COALESCE(SUM(CASE WHEN ${PORTFOLIO_FILE_EXPECTS_AUDIO} THEN COALESCE(cue.structural_cell_count, f.structural_cell_count) END), 0)`)} AS audio_total_cells,
            COALESCE(BOOL_OR(ra.records_audio), false) AS records_audio,`

/**
 * Shared join tail — the org default now has to reach the rollups too.
 *
 * AQU-1626: the files join carries `countedFileSql`, so a tombstoned file and a
 * hidden companion (a cue sheet, a linked video's caption track) stay out of
 * every column above. Without it a 500-cue caption track added 500 untranslated
 * cells to this org's totals while the plan board — which has always applied the
 * rule — showed the real number two tiles away. It belongs in the JOIN rather
 * than the WHERE because this is a LEFT join: in the WHERE it would discard the
 * project row itself for a project whose only file is hidden, instead of
 * counting it as empty.
 */
const PORTFOLIO_JOINS = `
       LEFT JOIN files f ON f.project_id = p.id AND ${countedFileSql('f')}
       LEFT JOIN cue ON cue.project_id = f.project_id AND cue.anchor_file_id = f.id
       LEFT JOIN project_settings ps ON ps.project_id = p.id
       LEFT JOIN org_settings os ON os.org_id = p.org_id
       LEFT JOIN au ON au.project_id = p.id
       LEFT JOIN af ON af.project_id = f.project_id AND af.file_id = f.id
       LEFT JOIN ra ON ra.project_id = p.id
       LEFT JOIN pu ON pu.project_id = p.id`

/** AQU-1097: planning-unit counts, read from the `pu` CTE above. */
const PORTFOLIO_UNIT_COLUMNS = `
            COALESCE(MAX(pu.units_total), 0)           AS units_total,
            COALESCE(MAX(pu.units_done), 0)            AS units_done,
            COALESCE(MAX(pu.units_overdue), 0)         AS units_overdue`

/**
 * Audio coverage and validation, with structural cells dropped where a project
 * excludes them.
 *
 * Both audio fractions divide by `audio_total_cells` (AQU-1566: each file's
 * cue sheet, else the file), which drops structural cells the same way the
 * text total does, so leaving audio alone while that denominator shrank would
 * let a scripture project whose headings were voiced read over 100% covered.
 * Bulk synthesis has no type filter, so those takes genuinely exist.
 *
 * `recorded_ms` never takes the exclusion: it measures work that was actually
 * done rather than progress against a denominator — the same reasoning that
 * keeps word counts out of this setting.
 *
 * Shape matters here. `cell_audio` keys on four columns where `cells` keys on
 * five, so joining them directly fans out per side and per lane; COUNT(DISTINCT)
 * would survive that but SUM would not, silently multiplying recorded_ms. And
 * the structural cell ids are gathered ONCE per excluding project rather than
 * probed per audio row — for every project that counts headings (all of them,
 * until someone opts out) that CTE is empty and the join costs nothing. The
 * previous shape of this query, three correlated subqueries over ~300k rows,
 * is what caused the 15s dashboard timeout; this must not walk back into it.
 *
 * It did walk back into it once (2026-10-05), and both halves of how are now
 * closed by construction rather than left to the planner:
 *
 *   * "Costs nothing" was only true while Postgres happened to hash the
 *     excluding projects first and skip `cells` on finding none. `cells` was
 *     joined TO `policy`, so nothing required that order, and one more
 *     predicate on the join (AQU-1626's counted-files probe) flipped it to a
 *     merge join that read all of `cells` — 2.2M pages — before discovering
 *     there was nothing to match. `structural_cells` therefore names its
 *     projects up front, as an array the executor has in hand before it
 *     touches `cells`: empty array, no read; otherwise an index lookup per
 *     excluding project.
 *   * The counted-files rule is applied against `uncounted_audio_files`, one
 *     small set built once for the page's projects, never as a probe per audio
 *     row (see `inCountedFileSetSql`). That probe ran ~140k times here. It is
 *     the AUDIO form of the set (AQU-1566), which keeps a dubbing project's
 *     cue sheet: both of its readers here describe recordings.
 *
 * Measured on the dev database for an 8-org, 433-project caller, same rows
 * either way: 6-9s warm and 74s cold before, 0.7s after.
 *
 * What this does NOT make free is a scope where many projects really do
 * exclude headings. The array bounds the read to those projects' source cells
 * (about 1.3s per million cells; 5s with a 198-project org simulated as opted
 * out), which beats reading the whole table but is not nothing. If orgs start
 * opting out at that scale the answer is a partial index on structural source
 * cells, not another join shape.
 */
// The summary needs project audio coverage only. Count distinct recorded cells
// per file before materializing. Directory rows also expose duration and votes.
const portfolioCtes = (candidates: string, planFileScope: string, summary: boolean) => `
     WITH ${candidates}policy AS (
       SELECT p.id AS project_id,
              COALESCE(ps.count_structural, os.count_structural) = 'false' AS excluded,
              -- AQU-490: how many validators a TAKE needs on this project, read
              -- from the generated column rather than the settings blob, which
              -- runs to several megabytes and is what timed this dashboard out
              -- at fifteen seconds once already. The regex guard is not
              -- decoration: the column is TEXT off a jsonb ->>, so a project
              -- that ever stored a non-integer would abort the whole portfolio
              -- query with a cast error rather than just reading wrong.
              -- AQU-1771: project → org → 1.
              ${effectiveThresholdSql("ps.validation_count_audio", "os.validation_count_audio")} AS audio_threshold
         FROM projects p
         LEFT JOIN project_settings ps ON ps.project_id = p.id
         LEFT JOIN org_settings os ON os.org_id = p.org_id
        WHERE p.id IN (SELECT id FROM candidates)
     ), ${uncountedAudioFilesCteSql('SELECT project_id FROM policy')},
     virtual_files AS MATERIALIZED (
       -- AQU-2459: files whose source text is in R2. The cells table has a source row
       -- only for their edited lines, so the two sets below cannot find their
       -- headings there. The projection already counted those headings' takes on
       -- the file's progress row, and virtual_structural_audio reads them.
       SELECT f.project_id, f.id AS file_id
         FROM files f
        WHERE f.project_id = ANY(ARRAY(
                SELECT pol.project_id FROM policy pol WHERE pol.excluded))
          AND f.source_virtual
     ), virtual_structural_audio AS MATERIALIZED (
       SELECT v.project_id, SUM(v.cells) AS cells, SUM(v.validated) AS validated
         FROM (
           -- One lane's count per file, the largest: a take is counted once
           -- here however many languages the project has. A project with two or
           -- more shows its languages' own audio instead of this number.
           SELECT fsp.project_id, fsp.file_id,
                  MAX(fsp.structural_audio_count) AS cells,
                  MAX((SELECT COALESCE(SUM(h.value::int), 0)
                         FROM jsonb_each_text(fsp.structural_audio_validator_histogram) h
                        WHERE h.key::int >= pol.audio_threshold)) AS validated
             FROM virtual_files vf
             JOIN policy pol ON pol.project_id = vf.project_id
             JOIN file_section_progress fsp
               ON fsp.project_id = vf.project_id AND fsp.file_id = vf.file_id
              AND fsp.scope = 'file' AND fsp.section_key = ''
            WHERE ${inAudioCountedFileSetSql('vf')}
            GROUP BY fsp.project_id, fsp.file_id
         ) v
        GROUP BY v.project_id
     ), structural_cells AS (
       -- AQU-1626: scoped to counted files, because this set is a SUBTRACTOR
       -- and has to describe the same files the totals it is taken off do. A
       -- heading inside a deleted file is no longer in the numerator, so
       -- subtracting it would push a project's count below its real one.
       -- AQU-1566: its only reader is au_cells below, so it takes the AUDIO
       -- form of the rule, the one au_cells uses: a dubbing project's cue
       -- sheet stays in, as it does there.
       --
       -- The project filter is an ARRAY on purpose, not a join to policy: see
       -- the note above portfolioCtes. Do not turn it back into a join.
       SELECT DISTINCT c.project_id, c.file_id, c.cell_id
         FROM cells c
        WHERE c.project_id = ANY(ARRAY(
                SELECT pol.project_id FROM policy pol WHERE pol.excluded))
          AND c.side = 'source' AND c.type IN ('heading', 'paratext')
          AND ${inAudioCountedFileSetSql('c')}
          -- AQU-2459: virtual_structural_audio takes these files' headings
          -- off. A hidden line is the exception: the projection does not
          -- count it, so its row still has to.
          AND (c.hidden_at IS NOT NULL
               OR (c.project_id, c.file_id) NOT IN (SELECT vf.project_id, vf.file_id FROM virtual_files vf))
     ), au_cells AS MATERIALIZED (
       -- AQU-490, level one: one row per CELL, carrying the minimum vote count
       -- across its selected dub takes. Two tracks sound together, so a cell is
       -- only as validated as its least-validated track, and the minimum turns
       -- that into a number the level above can simply compare.
       --
       -- The role filter is what keeps a media project honest. The shared
       -- programme audio is attached, selected, to every cell of an imported
       -- file, so counting it made audio-first-test read as fully recorded with
       -- 52.9 hours of work done — one clip's duration multiplied across 508
       -- cells — when almost nothing had been dubbed.
       -- ONE TAKE PER TRACK. The third of three readers of this definition,
       -- and the last to get the rule: a generated voice left selected beside
       -- a real recording is silent, so nobody can judge it, and counting it
       -- held whole projects' tiles below the board's own number (adversarial
       -- review, 2026-09-22). The recorded-milliseconds sum below deliberately
       -- keeps every selected dub take: that is hours of audio present, not
       -- hours left to judge.
       SELECT a.project_id, a.file_id,
              ${summary
                ? "COUNT(DISTINCT a.cell_id) FILTER (WHERE sc.cell_id IS NULL) AS audio_cells"
                : `a.cell_id,
                   MIN(a.validator_count) FILTER (WHERE ${takeSoundsOnItsTrackSql('a')}) AS dub_votes,
                   SUM(a.duration_ms) AS recorded_ms,
                   BOOL_OR(sc.cell_id IS NOT NULL) AS structural`}
         FROM cell_audio a
         LEFT JOIN structural_cells sc
           ON sc.project_id = a.project_id
          AND sc.file_id = a.file_id
          AND sc.cell_id = a.cell_id
        WHERE a.deleted = 0 AND a.selected = 1 AND a.role = 'dub'
          -- AQU-1626: takes recorded against a deleted file are not coverage
          -- of the work. The recorded-milliseconds sum takes the same filter:
          -- a tombstoned file's hours are not hours the project has banked.
          -- AQU-1566: the AUDIO form of the rule, which keeps the cue sheet. A
          -- dubbing project records every take against its hidden audio-cues
          -- sibling (AQU-1278), so the text rule here read every dubbed
          -- episode as 0% recorded while its plan board showed the takes.
          AND ${inAudioCountedFileSetSql('a')}
          -- Build the authorized ID array once so the existing project/file
          -- index can select takes before the structural and file joins.
          AND a.project_id = ANY(ARRAY(SELECT id FROM candidates))
        GROUP BY a.project_id, a.file_id${summary ? "" : ", a.cell_id"}
     ), au AS MATERIALIZED (
       -- Level two: count those cells per project, against the project's own
       -- threshold. A plain join to policy, deliberately -- asking for the
       -- threshold with a correlated subquery per row is the shape that caused
       -- the timeout, and it must not come back through this door.
       SELECT c.project_id,
              ${summary
                ? "SUM(c.audio_cells) - COALESCE(MAX(vs.cells), 0) AS audio_cells, 0 AS validated_audio_cells, 0 AS recorded_ms"
                : `COUNT(*) FILTER (WHERE NOT c.structural) - COALESCE(MAX(vs.cells), 0) AS audio_cells,
                   COUNT(*) FILTER (
                     WHERE NOT c.structural AND c.dub_votes >= pol.audio_threshold
                   ) - COALESCE(MAX(vs.validated), 0) AS validated_audio_cells,
                   COALESCE(SUM(c.recorded_ms), 0) AS recorded_ms`}
         FROM au_cells c
         ${summary ? "" : "JOIN policy pol ON pol.project_id = c.project_id"}
         LEFT JOIN virtual_structural_audio vs ON vs.project_id = c.project_id
        GROUP BY c.project_id
     ), af AS MATERIALIZED (
       -- AQU-1954: the files that carry a recording, one row each, so the
       -- audio denominator can leave out the files nobody records (see
       -- PORTFOLIO_FILE_EXPECTS_AUDIO). Read off au_cells, so a take counts
       -- here exactly when it counts in the numerator. A dubbing file's takes
       -- sit on its cue sheet, which the cue join below already speaks for.
       SELECT DISTINCT c.project_id, c.file_id FROM au_cells c
     ), ra AS MATERIALIZED (
       -- AQU-1954: whether the project's language records audio, from the
       -- lane rows' switch. Only a one-language project's row reads it: with
       -- two or more, mapPortfolioRow sums the languages' own audio instead.
       SELECT l.project_id, BOOL_OR(l.records_audio) AS records_audio
         FROM lanes l
         JOIN policy pol ON pol.project_id = l.project_id
        WHERE l.role = 'target'
        GROUP BY l.project_id
     ), cue AS MATERIALIZED (
       -- AQU-1566: each counted file's cue sheet, for the AUDIO denominator.
       -- A dubbing project records against its hidden audio-cues sibling, not
       -- its subtitles, and the two do not share a cell count (646 subtitle
       -- rows against 548 cues on The Chosen's first episode). The text total
       -- above no longer carries the sheet, so dividing the sheet's takes by
       -- it read a part-recorded episode as 100% recorded. This is the plan
       -- board's own rule (readPlanUnitsSql): measure the recording against
       -- the newest live sheet where there is one, else against the file
       -- itself. DISTINCT ON keeps the join 1:1 with its file, so the SUMs
       -- beside it do not fan out. Scoped through policy, which is already
       -- bounded to the org set, so it needs no binds of its own.
       SELECT DISTINCT ON (s.project_id, s.anchor_file_id)
              s.project_id, s.anchor_file_id, s.cell_count, s.structural_cell_count
         FROM files s
         JOIN policy pol ON pol.project_id = s.project_id
        WHERE s.role = 'audio-cues' AND s.deleted_at IS NULL AND s.anchor_file_id IS NOT NULL
        ORDER BY s.project_id, s.anchor_file_id, s.id DESC
     ), pu AS MATERIALIZED (
       ${planUnitCountsSql(planFileScope)}
     )`

export type PortfolioPageOpts = {
  q: string
  limit: number
  cursor: { id: string; name: string } | null
}

/**
 * Machine-drafted target cells per lane, for the projects a below-Maintainer
 * caller is about to see. Skipped entirely when the wall does not restrict
 * anyone on the page. Structural cells drop out only when the project excludes
 * them, matching the portfolio's own text totals.
 *
 * This is the one statement on the dashboard that has to look at `cells`
 * itself: `files.ai_drafted_count` is per file, and the wall needs the count
 * per lane. Two things keep that from being a read of the whole table, which
 * is what it was (2.28M pages on dev: 4.4s warm, 75s cold, for a caller with
 * 155 projects below the wall).
 *
 *   * `cells` is driven by an ARRAY of the page's project ids, not joined to
 *     `pol` and left to the planner. Joined, Postgres used an index for 52
 *     projects and a parallel seq scan of `cells` for 155, and then threw
 *     away every row but 132. An array is in the executor's hands
 *     before the scan starts and is costed as a handful of lookups, so the
 *     plan cannot flip back however long the list gets. Same reasoning as
 *     `structural_cells` above; do not turn it back into a join.
 *   * `idx_cells_ai_drafted` (migration 0137) holds only the rows this
 *     statement wants: target cells still carrying an untouched machine
 *     draft, keyed by project. With it the read is those rows and nothing
 *     else. Without it the array still bounds the read to the listed
 *     projects' target cells through `idx_cells_lane_last_edit`, which for
 *     the same caller is 255k pages instead of 2.28M: 1.0s when they are
 *     cached and 23-29s when they are not. So the statement is correct
 *     either side of the migration, but it is the index that makes it fast.
 *
 * The counted-files rule takes its set form for the reason given on
 * `inCountedFileSetSql`: this filters rows across many projects, and the
 * per-row probe reads a project's whole file list each time it runs.
 */
async function aiDraftedByLane(
  env: Env,
  projectIds: readonly string[],
): Promise<Map<string, Map<string, number>>> {
  const byProject = new Map<string, Map<string, number>>()
  if (projectIds.length === 0) return byProject
  const placeholders = projectIds.map(() => "?").join(", ")
  const { results } = await env.AQUILLA_PG.prepare(
    `WITH pol AS (
       SELECT p.id AS project_id,
              COALESCE(ps.count_structural, os.count_structural, 'true') = 'false' AS excluded
         FROM projects p
         LEFT JOIN project_settings ps ON ps.project_id = p.id
         LEFT JOIN org_settings os ON os.org_id = p.org_id
        WHERE p.id IN (${placeholders})
     ), ${uncountedFilesCteSql('SELECT project_id FROM pol')},
     drafted AS (
     SELECT c.project_id, c.file_id, c.lane_id, pol.excluded,
            -- What the project leaves out, by the draft's own source row: NULL
            -- for ordinary text, else whether that heading is hidden.
            CASE WHEN pol.excluded THEN (
              SELECT src.hidden_at IS NOT NULL FROM cells src
               WHERE src.project_id = c.project_id
                 AND src.file_id = c.file_id
                 AND src.cell_id = c.cell_id
                 AND src.side = 'source'
                 AND src.type IN ('heading', 'paratext')
               LIMIT 1
            ) END AS hidden_heading
       FROM cells c
       JOIN pol ON pol.project_id = c.project_id
      WHERE c.project_id = ANY(ARRAY(SELECT project_id FROM pol))
        -- These two literals are idx_cells_ai_drafted's predicate. Postgres
        -- uses a partial index only when the query implies its WHERE, so
        -- they have to stay literals and stay in step with the index.
        AND c.side = 'target' AND c.ai_drafted = 1
        -- AQU-1626: the client divides this by the portfolio's total_cells, so
        -- it has to be scoped to the same files that total now counts. A
        -- caption track machine-drafted on import would otherwise push the
        -- share past 100% against a denominator that no longer includes it.
        AND ${inCountedFileSetSql('c')}
     ), by_file AS (
     SELECT d.project_id, d.file_id, d.lane_id, d.excluded,
            COUNT(*) AS n,
            COUNT(d.hidden_heading) AS headings,
            COUNT(*) FILTER (WHERE d.hidden_heading) AS hidden_headings,
            COUNT(*) OVER (PARTITION BY d.project_id, d.file_id) AS lanes
       FROM drafted d
      GROUP BY d.project_id, d.file_id, d.lane_id, d.excluded
     )
     SELECT b.project_id AS project_id,
            COALESCE(l.legacy_tag, '') AS target_lang,
            SUM(b.n - CASE
              WHEN NOT b.excluded THEN 0
              -- AQU-2459: a virtual file's headings have no source rows to find,
              -- but the file row already counts the drafts on them. That count
              -- is not split by language, so it is used only where one language
              -- holds all of the file's drafts. Otherwise the headings that do
              -- have a row come off, and the rest stay counted.
              WHEN f.source_virtual AND b.lanes = 1
                THEN f.structural_ai_drafted_count + b.hidden_headings
              ELSE b.headings
            END)::int AS n
       FROM by_file b
       JOIN public.lanes l ON l.project_id = b.project_id AND l.id = b.lane_id
       LEFT JOIN files f ON f.project_id = b.project_id AND f.id = b.file_id
      GROUP BY b.project_id, l.id, COALESCE(l.legacy_tag, '')`,
  ).bind(...projectIds).all<{ project_id: string; target_lang: string; n: number }>()
  for (const row of results ?? []) {
    let lanes = byProject.get(row.project_id)
    if (!lanes) {
      lanes = new Map()
      byProject.set(row.project_id, lanes)
    }
    lanes.set(row.target_lang ?? "", Number(row.n) || 0)
  }
  return byProject
}

/**
 * Per-project text the caller may see. Null when the wall is off, the caller
 * is a platform admin, or every project on the page is already unrestricted
 * (org role at maintainer or above, creator, or a resolved project role at
 * maintainer or above). A missing map entry means that project
 * stays on the SQL totals.
 */
async function visiblePortfolioText(
  env: Env,
  viewer: { userId: number; isAdmin: boolean },
  rows: PortfolioDbRow[],
  lanesByProject: Map<string, PortfolioLane[]>,
  includeDraftCounts: boolean,
): Promise<Map<string, VisiblePortfolioText> | null> {
  if (viewer.isAdmin || !laneReadWallEnabled(env.LANE_READ_WALL) || rows.length === 0) return null

  const orgIds = [...new Set(rows.map((row) => row.org_id))]
  const orgPlaceholders = orgIds.map(() => "?").join(", ")
  const orgRoles = await env.AQUILLA_PG.prepare(
    `SELECT org_id, role_level FROM org_members
      WHERE user_id = ? AND org_id IN (${orgPlaceholders})`,
  ).bind(viewer.userId, ...orgIds).all<{ org_id: number; role_level: number }>()
  const orgLevel = new Map(
    (orgRoles.results ?? []).map((row) => [Number(row.org_id), Number(row.role_level)]),
  )

  // Role resolution reads user.id and user.email. Platform admins are already
  // handled by viewer.isAdmin, so an empty email cannot match the allowlist
  // and widen this caller.
  const user = { id: viewer.userId, email: "" } as AuthUser
  // One set-based resolve for the page. This used to be resolveProjectRole per
  // row: four statements a project, seven under ACCESS_GRANTS_RESOLVER=shadow,
  // which came to 1,085 for one dev caller's 155 projects below the wall.
  const unsettled = rows.filter(
    (row) =>
      (orgLevel.get(Number(row.org_id)) ?? 0) < READ_WALL_MAINTAINER &&
      Number(row.created_by) !== viewer.userId,
  )
  const roles = await resolveProjectRoles(env, user, unsettled.map((row) => row.id))
  const restricted = unsettled.filter((row) => {
    const role = roles.get(row.id)
    return !(role != null && role.level >= READ_WALL_MAINTAINER)
  })
  if (restricted.length === 0) return null

  const projectIds = restricted.map((row) => row.id)
  const [identities, grants, aiCounts] = await Promise.all([
    loadTargetLaneIdentitiesForProjects(env.AQUILLA_PG, projectIds),
    loadLaneGrantsForProjects(env.AQUILLA_PG, viewer.userId, projectIds),
    includeDraftCounts ? aiDraftedByLane(env, projectIds) : new Map<string, Map<string, number>>(),
  ])

  const overrides = new Map<string, VisiblePortfolioText>()
  for (const row of restricted) {
    const role = roles.get(row.id)
    const visible = visibleLaneTags({
      enabled: true,
      role: role?.level ?? 0,
      laneGrants: grants.get(row.id) ?? [],
    })
    const tags = legacyTagsForVisibleLanes(identities.get(row.id) ?? [], visible) ?? new Set<string>()
    const all = lanesByProject.get(row.id) ?? []
    const text = portfolioTextFromVisibleLanes(
      all.filter((lane) => lane.role !== "source"),
      tags,
    )
    let aiDraftedCells = 0
    for (const [lane, count] of aiCounts.get(row.id) ?? []) {
      if (tags.has(lane)) aiDraftedCells += count
    }
    overrides.set(row.id, {
      lanes: [...(text?.lanes ?? []), ...all.filter((lane) => lane.role === "source")],
      totalCells: text?.totalCells ?? 0,
      filledCells: text?.filledCells ?? 0,
      validatedCells: text?.validatedCells ?? 0,
      lastEditAt: text?.lastEditAt ?? null,
      aiDraftedCells,
    })
  }
  return overrides
}

/**
 * AQU-1515: how many active target lanes this caller may see.
 *
 * Same population billing counts (`countTargetLanesByOrg`): unarchived target
 * lanes on projects that are not archived and not paused. Same decision as
 * `visiblePortfolioText` about which of those lanes the caller may see: a
 * project where their project role is maintainer or above contributes every
 * active lane; otherwise only lanes whose legacy tag the read wall would
 * show. Projects they cannot open contribute nothing.
 *
 * The select list is ids and tags. Lane names are not read, so fixing the
 * number cannot put a hidden name on the response.
 */
export async function countVisibleActiveLanguages(
  env: Env,
  orgId: number,
  userId: number,
): Promise<number> {
  const { results } = await env.AQUILLA_PG.prepare(
    `SELECT l.id AS lane_id, p.id AS project_id,
            l.legacy_tag AS legacy_tag, l.archived_at AS archived_at
       FROM lanes l
       JOIN projects p ON p.id = l.project_id
      WHERE p.org_id = ?
        AND p.archived_at IS NULL
        AND COALESCE(p.is_active, TRUE)
        AND l.role = 'target'
        AND ${PORTFOLIO_VISIBILITY_PREDICATE}`,
  ).bind(orgId, 0, userId, userId, userId).all<{
    lane_id: string
    project_id: string
    legacy_tag: string | null
    archived_at: string | null
  }>()

  const byProject = new Map<string, {
    lanes: { id: string; legacyTag: string | null; archivedAt: string | null }[]
  }>()
  for (const row of results ?? []) {
    let entry = byProject.get(row.project_id)
    if (!entry) {
      entry = { lanes: [] }
      byProject.set(row.project_id, entry)
    }
    entry.lanes.push({ id: row.lane_id, legacyTag: row.legacy_tag, archivedAt: row.archived_at })
  }
  if (byProject.size === 0) return 0

  const activeCount = (lanes: { archivedAt: string | null }[]) =>
    lanes.reduce((n, lane) => n + (lane.archivedAt == null || lane.archivedAt === "" ? 1 : 0), 0)

  // Same stand-in as visiblePortfolioText: an empty email cannot match the
  // platform-admin allowlist and widen this caller. Admins never reach here.
  const user = { id: userId, email: "" } as AuthUser
  const unsettled = [...byProject.keys()]
  let count = 0

  const roles = await resolveProjectRoles(env, user, unsettled)
  const restricted: string[] = []
  for (const projectId of unsettled) {
    const role = roles.get(projectId)
    if (role != null && role.level >= READ_WALL_MAINTAINER) count += activeCount(byProject.get(projectId)!.lanes)
    else restricted.push(projectId)
  }
  if (restricted.length === 0) return count

  const grants = await loadLaneGrantsForProjects(env.AQUILLA_PG, userId, restricted)
  for (const projectId of restricted) {
    const lanes = byProject.get(projectId)!.lanes
    const visible = visibleLaneTags({
      enabled: true,
      role: roles.get(projectId)?.level ?? 0,
      laneGrants: grants.get(projectId) ?? [],
    })
    const tags = legacyTagsForVisibleLanes(
      lanes.map((lane) => ({ id: lane.id, name: null, legacyTag: lane.legacyTag })),
      visible,
    )
    if (tags === null) {
      count += activeCount(lanes)
      continue
    }
    for (const lane of lanes) {
      if (lane.archivedAt != null && lane.archivedAt !== "") continue
      if (tags.has(lane.legacyTag ?? "")) count += 1
    }
  }
  return count
}

/**
 * One page (or the full set) of visible portfolio rows across `orgIds`,
 * ordered by name. Used by the org / all-orgs project tables so search and
 * infinite scroll do not dump every project to the client.
 */
export async function listOrgPortfolioPage(
  env: Env,
  orgIds: number[],
  viewer: { userId: number; isAdmin: boolean },
  page: PortfolioPageOpts | null,
  now: number = Date.now(),
  projectId?: string,
): Promise<{ projects: OrgPortfolioRow[]; nextCursor: string | null }> {
  return readPortfolio(env, orgIds, viewer, page, now, projectId, "directory")
}

async function readPortfolio(
  env: Env,
  orgIds: number[],
  viewer: { userId: number; isAdmin: boolean },
  page: PortfolioPageOpts | null,
  now: number,
  projectId: string | undefined,
  purpose: "directory" | "summary",
): Promise<{ projects: OrgPortfolioRow[]; nextCursor: string | null }> {
  const uniqueOrgIds = [...new Set(orgIds)].filter((id) => Number.isInteger(id) && id > 0)
  if (uniqueOrgIds.length === 0) return { projects: [], nextCursor: null }

  const placeholders = uniqueOrgIds.map(() => "?").join(", ")
  const extraWhere: string[] = []
  const extraBinds: unknown[] = []
  if (projectId !== undefined) {
    extraWhere.push("p.id = ?")
    extraBinds.push(projectId)
  }
  if (page?.q) {
    extraWhere.push("strpos(lower(p.name), ?) > 0")
    extraBinds.push(page.q)
  }
  if (page?.cursor) {
    extraWhere.push("(lower(p.name) > ? OR (lower(p.name) = ? AND p.id > ?))")
    extraBinds.push(page.cursor.name.toLowerCase(), page.cursor.name.toLowerCase(), page.cursor.id)
  }
  const extraWhereSql = extraWhere.length > 0 ? ` AND ${extraWhere.join(" AND ")}` : ""
  const orderSql = page ? "LOWER(p.name), p.id" : "p.org_id, LOWER(p.name)"
  const limitSql = page ? " LIMIT ?" : ""
  if (page) extraBinds.push(page.limit + 1)

  const scope = `p.org_id IN (${placeholders}) AND p.archived_at IS NULL AND ${PORTFOLIO_VISIBILITY_PREDICATE}`
  // An unpaged org overview can still belong to someone with only one grant.
  // Resolve its visible projects before any file/audio/plan aggregation.
  const candidateOrder = page ? ` ORDER BY ${orderSql}${limitSql}` : ""
  const candidates = `candidates AS MATERIALIZED (
    SELECT p.id FROM projects p WHERE ${scope}${extraWhereSql}${candidateOrder}
  ), `
  // Perf (dashboard 15s timeout fix):
  //  - Languages come from lane rows (AQU-1595), not the generated
  //    source_language / target_language columns and not the settings blob.
  //    Parsing ~6 MB of JSON per file-fan-out row is what timed this
  //    dashboard out.
  //  - au: the previous 3 correlated cell_audio subqueries re-scanned and
  //    re-sorted cell_audio (~300k rows) per project; one MATERIALIZED
  //    grouped pass replaces them. It joins 1:1 on project_id, so MAX()
  //    collapses the file fan-out without affecting the SUMs (same for the
  //    1:1 project_settings join).
  //  - pu (AQU-1097): plan-unit counts per project, same 1:1 MATERIALIZED
  //    shape as au, bounded to the same org set.
  // Only units with a pending deadline can contribute to the summary's
  // attention count. Keep the canonical unit definition for those files.
  const planFileScope = "f.project_id IN (SELECT id FROM candidates)" + (purpose === "summary"
    ? ` AND EXISTS (SELECT 1 FROM plan_units due WHERE due.project_id = f.project_id
                    AND due.file_id = f.id AND due.done_at IS NULL AND due.target_date IS NOT NULL)`
    : "")
  const rows = await env.AQUILLA_PG.prepare(
    `${portfolioCtes(candidates, planFileScope, purpose === "summary")}
     SELECT p.org_id AS org_id, p.id AS id, p.name AS name, p.deadline_at AS deadline_at,${PORTFOLIO_CELL_COLUMNS}
            MAX(f.last_edit_at)                     AS last_edit_at,
            MAX(p.created_by)                       AS created_by,
            COALESCE(MAX(au.audio_cells), 0)           AS audio_cells,
            COALESCE(MAX(au.validated_audio_cells), 0) AS validated_audio_cells,
            COALESCE(MAX(au.recorded_ms), 0)           AS recorded_ms,${PORTFOLIO_UNIT_COLUMNS}
       FROM projects p${PORTFOLIO_JOINS}
      WHERE p.id IN (SELECT id FROM candidates)
      GROUP BY p.org_id, p.id, p.name
      ORDER BY ${orderSql}`,
  ).bind(
    ...uniqueOrgIds, viewer.isAdmin ? 1 : 0, viewer.userId, viewer.userId, viewer.userId,
    ...extraBinds, aoeTodayIso(now),
  ).all<PortfolioDbRow>()

  const list = rows.results ?? []
  const hasMore = page != null && list.length > page.limit
  const pageRows = hasMore ? list.slice(0, page.limit) : list
  const last = pageRows[pageRows.length - 1]
  const { lanes: lanesByProject, sourceActivity } = await fetchPortfolioLanes(
    env,
    uniqueOrgIds,
    pageRows.map((row) => row.id),
  )
  // AQU-1421: below Maintainer, with the read wall on, lane names and the text
  // totals that sum them come from the granted lanes only. Audio stays (a take
  // is keyed by cell, not by lane). Plan-unit counts stay (a unit is a file
  // section, not a lane). Wall off is the query as written.
  const visibleText = await visiblePortfolioText(env, viewer, pageRows, lanesByProject, purpose === "directory")
  // AQU-2105: the list marks LangQuest-linked projects and says whether their
  // sync is healthy. One small read beside the rollup, not a join into it.
  const langquest = purpose === "directory"
    ? await langquestStateByProject(env, pageRows.map((row) => row.id), now)
    : null
  return {
    projects: pageRows.map((row) => ({
      ...mapPortfolioRow(row, lanesByProject, visibleText?.get(row.id), sourceActivity.get(row.id) ?? null),
      langquest: langquest?.get(row.id) ?? null,
      orgId: row.org_id,
    })),
    nextCursor: hasMore && last ? encodeProjectDirectoryCursor(last.id, last.name) : null,
  }
}

/** Per-project rollup over the org's non-archived projects (derive-on-read, one GROUP BY). */
export async function getOrgPortfolio(
  env: Env,
  orgId: number,
  viewer: { userId: number; isAdmin: boolean },
  now: number = Date.now(),
): Promise<PortfolioRow[]> {
  const { projects } = await listOrgPortfolioPage(env, [orgId], viewer, null, now)
  return projects.map(({ orgId: _orgId, ...project }) => project)
}

/**
 * Soft-deleted files across projects the caller can see in this org.
 * Includes files whose parent project is archived — those still belong in
 * Recently deleted, attributed via projectName. Same visibility predicate as
 * the portfolio so a regular member cannot learn file names from projects
 * they cannot open.
 */
export async function getOrgDeletedFiles(
  env: Env,
  orgId: number,
  viewer: { userId: number; isAdmin: boolean },
): Promise<OrgDeletedFile[]> {
  const rows = await env.AQUILLA_PG.prepare(
    `SELECT f.id AS file_id, f.name AS name, f.project_id AS project_id,
            p.name AS project_name, f.kind AS kind, f.role AS role,
            f.cell_count AS cell_count, f.deleted_at AS deleted_at
       FROM files f
       JOIN projects p ON p.id = f.project_id
      WHERE p.org_id = ?
        AND f.deleted_at IS NOT NULL
        -- AQU-1626: a hidden companion file is machinery, so deleting its
        -- parent must not put a "Cues" row in Recently deleted for a person to
        -- puzzle over (or restore on its own).
        AND ${notHiddenFileSql('f')}
        AND ${PORTFOLIO_VISIBILITY_PREDICATE}
      ORDER BY f.deleted_at DESC NULLS LAST, LOWER(f.name)`,
  ).bind(
    orgId,
    viewer.isAdmin ? 1 : 0, viewer.userId, viewer.userId, viewer.userId,
  ).all<{
    file_id: string
    name: string
    project_id: string
    project_name: string
    kind: string | null
    role: string | null
    cell_count: number | null
    deleted_at: number | string
  }>()
  return (rows.results ?? []).map((r) => ({
    fileId: r.file_id,
    name: r.name,
    projectId: r.project_id,
    projectName: r.project_name,
    fileType: r.kind ?? r.role ?? "codex",
    cellCount: Number(r.cell_count) || 0,
    deletedAt: Number(r.deleted_at),
  }))
}

/** Batched portfolio rollup for all-org dashboard/list views. */
export async function getOrgPortfolios(
  env: Env,
  orgIds: number[],
  viewer: { userId: number; isAdmin: boolean },
  now: number = Date.now(),
): Promise<OrgPortfolioRow[]> {
  const { projects } = await listOrgPortfolioPage(env, orgIds, viewer, null, now)
  return projects
}

/**
 * Overview totals for the same visible projects `getOrgPortfolios` would
 * return. The client dashboard no longer needs that full payload to paint
 * translated/validated averages and stalled, overdue, and attention counts.
 *
 * Values are the unweighted per-project mean under the same visibility and
 * lane-activity rules. The summary skips enrichment consumed only by project rows.
 */
export async function summarizeVisiblePortfolios(
  env: Env,
  orgIds: number[],
  viewer: { userId: number; isAdmin: boolean },
  now: number = Date.now(),
): Promise<{ totals: PortfolioAggregate; orgs: OrgPortfolioAggregate[] }> {
  const uniqueOrgIds = [...new Set(orgIds)].filter((id) => Number.isInteger(id) && id > 0)
  if (uniqueOrgIds.length === 0) {
    return { totals: emptyPortfolioAggregate(), orgs: [] }
  }
  const { projects } = await readPortfolio(env, uniqueOrgIds, viewer, null, now, undefined, "summary")
  return summarizePortfoliosByOrg(projects, uniqueOrgIds, now)
}

export interface ProjectAccessBreakdown {
  projectId: string
  projectName: string
  direct: number | null
  groups: { groupId: number; name: string; roleLevel: number }[]
  org: number | null
  creator: boolean
  resolved: number
}
export interface MemberEffectiveAccess {
  orgRole: number | null
  projects: ProjectAccessBreakdown[]
}

/**
 * Per-project grant-path breakdown for one org member (AD-12 effective-access).
 * Covers the org's non-archived projects where the user has a direct or group
 * path. `creator` is history (AQU-2357): true when this person created the
 * project, and it does not add to `resolved`. orgRole is reported once at the
 * top level, but per AQU-435 it only appears as a per-project `org`
 * contribution (and folds into `resolved`) at Maintainer+. Read-only "why
 * does X have access?" surface.
 */
export async function getMemberEffectiveAccess(
  env: Env,
  orgId: number,
  userId: number,
): Promise<MemberEffectiveAccess> {
  const orgRow = await env.AQUILLA_PG.prepare(
    "SELECT role_level FROM org_members WHERE org_id = ? AND user_id = ?",
  ).bind(orgId, userId).first<{ role_level: number }>()
  const orgRole = orgRow?.role_level ?? null

  const direct = await env.AQUILLA_PG.prepare(
    `SELECT pm.project_id AS project_id, p.name AS name, pm.role_level AS role_level
       FROM project_members pm JOIN projects p ON p.id = pm.project_id
      WHERE p.org_id = ? AND pm.user_id = ? AND p.archived_at IS NULL`,
  ).bind(orgId, userId).all<{ project_id: string; name: string; role_level: number }>()

  const groups = await env.AQUILLA_PG.prepare(
    `SELECT gpg.project_id AS project_id, p.name AS name,
            g.id AS group_id, g.name AS group_name, gpg.role_level AS role_level
       FROM group_project_grants gpg
       JOIN groups g         ON g.id = gpg.group_id
       JOIN group_members gm ON gm.group_id = gpg.group_id
       JOIN projects p       ON p.id = gpg.project_id
      WHERE p.org_id = ? AND gm.user_id = ? AND p.archived_at IS NULL`,
  ).bind(orgId, userId).all<{ project_id: string; name: string; group_id: number; group_name: string; role_level: number }>()

  const created = await env.AQUILLA_PG.prepare(
    "SELECT id AS project_id, name FROM projects WHERE org_id = ? AND created_by = ? AND archived_at IS NULL",
  ).bind(orgId, userId).all<{ project_id: string; name: string }>()

  const map = new Map<string, ProjectAccessBreakdown>()
  const ensure = (projectId: string, name: string): ProjectAccessBreakdown => {
    let row = map.get(projectId)
    if (!row) {
      // `org` is filled in per-project below — whether a sub-maintainer org
      // role contributes depends on that project's other paths (AQU-1274).
      row = { projectId, projectName: name, direct: null, groups: [], org: null, creator: false, resolved: 0 }
      map.set(projectId, row)
    }
    return row
  }
  for (const r of direct.results ?? []) ensure(r.project_id, r.name).direct = r.role_level
  for (const r of groups.results ?? []) ensure(r.project_id, r.name).groups.push({ groupId: r.group_id, name: r.group_name, roleLevel: r.role_level })
  for (const r of created.results ?? []) ensure(r.project_id, r.name).creator = true

  for (const row of map.values()) {
    const groupMax = row.groups.reduce((m, g) => Math.max(m, g.roleLevel), 0)
    // Same rule as the resolver (AQU-435 floor + AQU-1274 no-silent-demotion),
    // so the drill-down can never claim a different resolved role than the
    // one enforcement actually uses.
    row.org = orgPathContribution({
      orgLevel: orgRole,
      hasDirectGrant: row.direct != null,
      hasGroupGrant: groupMax > 0,
    })
    row.resolved = Math.max(row.direct ?? 0, groupMax, row.org ?? 0)
  }

  const projects = Array.from(map.values())
    .filter((row) => row.resolved > 0)
    .sort((a, b) => a.projectName.localeCompare(b.projectName))
  return { orgRole, projects }
}

export interface ProjectMembershipInOrg {
  projectId: string
  projectName: string
  roleLevel: number
}

/**
 * For "remove from org" confirmation: list projects in this org where the
 * given user has a direct project_members row.
 */
export async function listUserDirectMembershipsInOrg(
  env: Env,
  orgId: number,
  userId: number,
): Promise<ProjectMembershipInOrg[]> {
  const result = await env.AQUILLA_PG.prepare(
    `SELECT pm.project_id AS project_id, p.name AS project_name, pm.role_level AS role_level
     FROM project_members pm
     INNER JOIN projects p ON p.id = pm.project_id
     WHERE p.org_id = ? AND pm.user_id = ?
     ORDER BY p.name ASC`,
  )
    .bind(orgId, userId)
    .all<{ project_id: string; project_name: string; role_level: number }>()

  return (result.results ?? []).map((r) => ({
    projectId: r.project_id,
    projectName: r.project_name,
    roleLevel: r.role_level,
  }))
}

/**
 * Q19 implicit-grant read resolver for org termbase publish/subscribe
 * (terminology Slices 6-7; aquilla-specs 04-features/terminology.md §"Termbase
 * — sharing across projects"). Mirrors canReadSourceCells in
 * services/project-permissions.ts: a subscription row confers an implicit,
 * read-only, termbase-data-only grant on the upstream published project — no
 * project_members write is performed.
 *
 * Returns true iff ALL of:
 *   1. The user is a member of `subscriberProjectId` (any role) — i.e. they
 *      can read the subscriber project in whose context they operate.
 *   2. An active subscription row exists in project_termbase_subscriptions
 *      from `subscriberProjectId` to `termbaseProjectId`.
 *   3. The upstream `termbaseProjectId` is org_published_termbase=true, not
 *      archived, and lives in the SAME org as the subscriber.
 *
 * Direct membership in the upstream is NOT a path here: this resolver is
 * exclusively the derived termbase-data read. A direct upstream member reads
 * the upstream's terminology through the normal project-settings path; the
 * termbase-concepts endpoint is the cross-project implicit grant only.
 *
 * Note: reading concepts from upstream does NOT grant any other rights on
 * upstream — callers must NOT use this resolver as a substitute for
 * resolveProjectRole when operating on upstream's settings, members, etc.
 */
export async function canReadTermbase(
  env: Env,
  user: AuthUser,
  args: { subscriberProjectId: string; termbaseProjectId: string },
): Promise<boolean> {
  // Kept ahead of the role resolution so a project asking for its own termbase
  // costs nothing, exactly as it did before the rule moved to db/shared.
  if (args.subscriberProjectId === args.termbaseProjectId) return false

  // 1. User must be a member of the subscriber project. This half is ours: it
  //    is the only evidence auth-worker holds that sync-worker does not.
  const subscriberRole = await resolveProjectRole(env, user, args.subscriberProjectId)
  if (!subscriberRole) return false

  // 2-4. The subscription itself — the row, the upstream's publish consent, no
  //    archive, same org. Shared with sync-worker's clip read
  //    (db/shared/termbase-subscription.ts, AQU-2825) so a subscribed term's
  //    pronunciation clip can never be reachable on different terms from the
  //    concept that names it.
  return await subscriptionGrantsTermbaseRead(env.AQUILLA_PG, args)
}

// ──────────────────────────────────────────────────────────────────────────
// AQU-485: configurable roster + member-progress visibility
//
// Generalizes the AQU-253 exportMinRole pattern to two independent,
// org-scoped read floors stored in the same org_settings JSON blob:
//
//   - rosterViewMinRole:        who can see the member list (+ count)
//   - memberProgressViewMinRole: who can see per-member progress/productivity
//
// Sensitive teams may not want to reveal WHO is on a project (roster) even
// to their own members, and separately may want to hide WHAT each member did
// (progress) even from people who CAN see the roster. The two floors are
// independent — one may be low while the other is high.
//
// Both default to MAINTAINER (600) when unset — the same safe default as
// exportMinRole, and safe for sensitive teams out of the box. The write gate
// for changing either key is OWNER (700), mirroring EXPORT_FLOOR_WRITE_MIN_ROLE
// in org-settings.ts (this is a permission-policy key, not a general setting).
// ──────────────────────────────────────────────────────────────────────────

/** Default floor for both roster and member-progress visibility. */
export const DEFAULT_ROSTER_VIEW_MIN_ROLE = 600 // ROLE.MAINTAINER
export const DEFAULT_MEMBER_PROGRESS_VIEW_MIN_ROLE = 600 // ROLE.MAINTAINER

interface OrgSettingsRowShape {
  settings: string
}

/**
 * Read the raw org_settings JSON blob for a given org, tolerating a missing
 * row (never configured) or malformed JSON (defensive — treat as empty).
 */
async function loadOrgSettingsBlob(env: Env, orgId: number): Promise<Record<string, unknown>> {
  const row = await env.AQUILLA_PG.prepare(
    "SELECT settings FROM org_settings WHERE org_id = ?",
  )
    .bind(orgId)
    .first<OrgSettingsRowShape>()
  return parseOrgSettings(row?.settings)
}

function parseOrgSettings(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // fall through
  }
  return {}
}

/** Extract a valid role-ladder floor from a settings blob key, or the default. */
function extractRoleFloor(
  settings: Record<string, unknown>,
  key: string,
  fallback: number,
): number {
  const raw = settings[key]
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 100 && raw <= 700) return raw
  return fallback
}

/**
 * Resolve the effective roster-view floor for an org (falls back to the
 * MAINTAINER default when the org hasn't configured one).
 */
export async function getRosterViewMinRole(env: Env, orgId: number): Promise<number> {
  const settings = await loadOrgSettingsBlob(env, orgId)
  return extractRoleFloor(settings, "rosterViewMinRole", DEFAULT_ROSTER_VIEW_MIN_ROLE)
}

/**
 * True when `callerRoleLevel` meets or exceeds the org's configured roster
 * floor. Pass the floor directly (from getRosterViewMinRole) to avoid a
 * redundant settings fetch when the caller already has it.
 */
export function canViewRoster(callerRoleLevel: number | null, rosterMinRole: number): boolean {
  if (callerRoleLevel == null) return false
  return callerRoleLevel >= rosterMinRole
}

/**
 * True when `callerRoleLevel` meets or exceeds the org's configured
 * member-progress floor. The sync-worker's per-member activity read has its
 * own copy of the floor (member-progress-floor.ts), since sync-worker does
 * not depend on auth-worker.
 */
export function canViewMemberProgress(callerRoleLevel: number | null, progressMinRole: number): boolean {
  if (callerRoleLevel == null) return false
  return callerRoleLevel >= progressMinRole
}

// ──────────────────────────────────────────────────────────────────────────
// AQU-822: configurable termbase-edit floor
//
// Same org_settings permission-policy pattern as the read floors above, but
// this one gates a WRITE: who may manage a project's termbase (add, edit,
// delete, archive concepts). Requested by BGP so translators — Contributors
// (400) — can own terminology on their own projects; other partners keep the
// stricter default, hence an org-level setting rather than a global change.
//
// The default is PROJECT_LEAD (500), NOT the MAINTAINER default the read
// floors use: 500 is the level the client has always shown the termbase
// editor at (TERMBASE_EDIT_LEVEL in src/lib/terminology/glossary-view.ts).
// Before this issue the only server-side gate on terminology was the generic
// project-settings write floor (MAINTAINER 600), so a project_lead saw an
// editor whose saves 403'd. Defaulting to 500 closes that divergence in
// favour of the long-advertised client behavior.
//
// Lowering the floor grants FULL terminology management at that level — no
// draft/suggestion/approval layer (decided 2026-08-07). It does NOT widen any
// other project setting: enforcement is terminology-scoped, see the
// `terminology`-only carve-out in routes/project-settings.ts.
// ──────────────────────────────────────────────────────────────────────────

/** Default floor for managing a project's termbase when the org hasn't set one. */
export const DEFAULT_TERMBASE_EDIT_MIN_ROLE = 500 // ROLE.PROJECT_LEAD

/**
 * Resolve the effective termbase-edit floor for an org (falls back to the
 * PROJECT_LEAD default when the org hasn't configured one, or configured a
 * value outside the role ladder).
 */
/**
 * AQU-1083: the org's default for whether structural cells — chapter headings,
 * section titles, book names — count toward progress.
 *
 * TRUE unless an org says otherwise, which is what every project does today, so
 * nothing moves when this ships. An org that wants its percentages to describe
 * only translated content opts out, and a project may still override it.
 */
export const DEFAULT_COUNT_STRUCTURAL_CELLS = true

function countStructuralCellsFromSettings(settings: Record<string, unknown>): boolean {
  const raw = settings.countStructuralCells
  return typeof raw === "boolean" ? raw : DEFAULT_COUNT_STRUCTURAL_CELLS
}

export async function getTermbaseEditMinRole(env: Env, orgId: number): Promise<number> {
  const settings = await loadOrgSettingsBlob(env, orgId)
  return extractRoleFloor(settings, "termbaseEditMinRole", DEFAULT_TERMBASE_EDIT_MIN_ROLE)
}

/**
 * Resolve the termbase-edit floor that applies to a project, via its org.
 * Projects with no org (personal / not-yet-attached) fall back to the same
 * PROJECT_LEAD default — there is no org policy to consult.
 */
export async function getTermbaseEditMinRoleForProject(
  env: Env,
  projectId: string,
): Promise<number> {
  const project = await env.AQUILLA_PG.prepare(
    "SELECT org_id FROM projects WHERE id = ?",
  )
    .bind(projectId)
    .first<{ org_id: number | null }>()
  if (!project?.org_id) return DEFAULT_TERMBASE_EDIT_MIN_ROLE
  return getTermbaseEditMinRole(env, project.org_id)
}

// ──────────────────────────────────────────────────────────────────────────
// AQU-1037: configurable work-assignment floor
//
// Covers assignment.create/reassign/unassign in sync-worker (file, chapter,
// and target-lane-pinned work) plus changeset routing in auth-worker. The
// unset fallback preserves the historical PROJECT_LEAD requirement.
// ──────────────────────────────────────────────────────────────────────────

export const DEFAULT_ASSIGNMENT_MIN_ROLE = 500 // ROLE.PROJECT_LEAD

/** Resolve the minimum project role allowed to assign work in an org. */
export async function getAssignmentMinRole(env: Env, orgId: number): Promise<number> {
  const settings = await loadOrgSettingsBlob(env, orgId)
  return extractRoleFloor(settings, "assignmentMinRole", DEFAULT_ASSIGNMENT_MIN_ROLE)
}

/** Resolve assignment authority through a project's org. */
export async function getAssignmentMinRoleForProject(
  env: Env,
  projectId: string,
): Promise<number> {
  const project = await env.AQUILLA_PG.prepare(
    "SELECT org_id FROM projects WHERE id = ?",
  )
    .bind(projectId)
    .first<{ org_id: number | null }>()
  if (!project?.org_id) return DEFAULT_ASSIGNMENT_MIN_ROLE
  return getAssignmentMinRole(env, project.org_id)
}

/**
 * AQU-1308: the assign-work picker IS the roster — you cannot route work to
 * someone you cannot name. `rosterViewMinRole` (AQU-485, default MAINTAINER
 * 600) and `assignmentMinRole` (AQU-1037, default PROJECT_LEAD 500) are
 * independent floors, and the assignment floor ships *below* the roster
 * floor. So out of the box a project lead is authorized to assign work while
 * being forbidden to read the roster the picker needs: the API gate
 * contradicts the UI gate, the members fetch 403s with `rosterHidden`, and
 * every partner org's Assignee dropdown renders empty.
 *
 * Resolve the effective project-roster floor as the LOWER of the two: anyone
 * the org lets assign work may enumerate that project's members. An org that
 * genuinely wants the roster hidden from its leads must raise
 * `assignmentMinRole` to match — one coherent contract instead of two
 * silently-conflicting defaults. Everyone below the assignment floor stays
 * subject to `rosterViewMinRole` exactly as before, so AQU-485's
 * safe-by-default promise for contributors/reviewers/viewers is untouched.
 *
 * The carve-out stops at the default roster floor (MAINTAINER). Raising the
 * roster above that — "only owners can see this" — is an explicit choice that
 * the assignment floor must not punch through. Otherwise the badge saves
 * owner-only, then a maintainer still reads the project roster because the
 * assignment default (PROJECT_LEAD) pulls the effective floor back down.
 *
 * Scoped to the per-project roster (the picker's source). The org-wide
 * members list keeps the plain `rosterViewMinRole` gate — assigning work is a
 * project-scoped authority and confers no org-wide roster visibility.
 */
export async function getProjectRosterViewMinRole(
  env: Env,
  orgId: number,
  projectId?: string,
): Promise<number> {
  const [rosterFloor, assignmentFloor, own] = await Promise.all([
    getRosterViewMinRole(env, orgId),
    getAssignmentMinRole(env, orgId),
    projectId != null ? loadProjectVisibilityOverride(env.AQUILLA_PG, projectId) : null,
  ])
  return resolveProjectRosterListFloor(rosterFloor, assignmentFloor, own?.rosterViewMinRole)
}

/**
 * The project member-list floor from its parts: the org's roster floor with
 * the assigner carve-out above, raised by the project's own stricter value.
 *
 * AQU-1771: the carve-out is the ORG's (its assignment floor reading its
 * roster), so it never lowers a project's own stricter value — that would let
 * a project lead read a roster the project closed to them. A project value at
 * or below the org's is inert and leaves the carve-out alone.
 */
function resolveProjectRosterListFloor(
  rosterFloor: number,
  assignmentFloor: number,
  ownRaw: unknown,
): number {
  const orgResolved = rosterFloor > DEFAULT_ROSTER_VIEW_MIN_ROLE
    ? rosterFloor
    : Math.min(rosterFloor, assignmentFloor)
  return Math.max(orgResolved, stricterProjectFloor(rosterFloor, ownRaw) ?? 0)
}

/**
 * AQU-1771: `getProjectRosterViewMinRole` for several projects of one org in
 * one read each — for the org surfaces that list many projects' members at
 * once (the members matrix).
 */
export async function getProjectRosterListFloors(
  env: Env,
  orgId: number,
  projectIds: readonly string[],
): Promise<Map<string, number>> {
  const [rosterFloor, assignmentFloor, overrides] = await Promise.all([
    getRosterViewMinRole(env, orgId),
    getAssignmentMinRole(env, orgId),
    loadProjectVisibilityOverrides(env.AQUILLA_PG, projectIds),
  ])
  return new Map(projectIds.map((id) => [
    id,
    resolveProjectRosterListFloor(rosterFloor, assignmentFloor, overrides.get(id)?.rosterViewMinRole),
  ]))
}

/**
 * AQU-1771: the floor on a project's own member list (GET …/members and the
 * mention candidates): `getProjectRosterViewMinRole` for a project in an org.
 * A project with no org has no org policy and its list was never gated, so
 * only its own value can gate it. Null = ungated.
 */
export async function getProjectRosterListFloor(
  env: Env,
  projectId: string,
  orgId: number | null,
): Promise<number | null> {
  if (orgId != null) return getProjectRosterViewMinRole(env, orgId, projectId)
  return (await loadProjectVisibilityOverride(env.AQUILLA_PG, projectId)).rosterViewMinRole
}

/**
 * AQU-1771: the roster and member-progress floors that apply to ONE project:
 * the org's (AQU-485), raised by the project's own stricter values. A project
 * can make either floor stricter and never looser — a stored value at or below
 * the org's has no effect. A project with no org has no org policy to read, so
 * it starts from the defaults, the same reading /assignments/unit has always
 * taken for one.
 */
export interface VisibilityFloors {
  rosterViewMinRole: number
  memberProgressViewMinRole: number
}

export interface ProjectVisibilityFloors extends VisibilityFloors {
  /** The org's floors, defaults applied. */
  org: VisibilityFloors
  /** The project's own values where STRICTER than the org's, else null. */
  project: { rosterViewMinRole: number | null; memberProgressViewMinRole: number | null }
}

/** The org's two floors, defaults applied; the defaults for no org. */
export async function getOrgVisibilityFloors(env: Env, orgId: number | null): Promise<VisibilityFloors> {
  if (orgId == null) {
    return {
      rosterViewMinRole: DEFAULT_ROSTER_VIEW_MIN_ROLE,
      memberProgressViewMinRole: DEFAULT_MEMBER_PROGRESS_VIEW_MIN_ROLE,
    }
  }
  const settings = await loadOrgSettingsBlob(env, orgId)
  return {
    rosterViewMinRole: extractRoleFloor(settings, "rosterViewMinRole", DEFAULT_ROSTER_VIEW_MIN_ROLE),
    memberProgressViewMinRole: extractRoleFloor(
      settings, "memberProgressViewMinRole", DEFAULT_MEMBER_PROGRESS_VIEW_MIN_ROLE,
    ),
  }
}

/** Combine the org's floors with one project's own values. */
export function combineVisibilityFloors(
  org: VisibilityFloors,
  own: ProjectVisibilityOverrides,
): ProjectVisibilityFloors {
  const project = {
    rosterViewMinRole: stricterProjectFloor(org.rosterViewMinRole, own.rosterViewMinRole),
    memberProgressViewMinRole: stricterProjectFloor(
      org.memberProgressViewMinRole, own.memberProgressViewMinRole,
    ),
  }
  return {
    org,
    project,
    rosterViewMinRole: project.rosterViewMinRole ?? org.rosterViewMinRole,
    memberProgressViewMinRole: project.memberProgressViewMinRole ?? org.memberProgressViewMinRole,
  }
}

export async function getProjectVisibilityFloors(
  env: Env,
  projectId: string,
  orgId: number | null,
): Promise<ProjectVisibilityFloors> {
  const [org, own] = await Promise.all([
    getOrgVisibilityFloors(env, orgId),
    loadProjectVisibilityOverride(env.AQUILLA_PG, projectId),
  ])
  return combineVisibilityFloors(org, own)
}

/**
 * AQU-1938: at most this many project names ride along with one of the org
 * settings pages' "N projects …" counts. The count itself stays exact; the
 * page ends a capped list with "and N more".
 */
export const OVERRIDE_PROJECT_LIST_CAP = 50

/**
 * AQU-1938: the projects behind one "N projects set their own …" / "N projects
 * are stricter" count on the org settings pages.
 */
export interface OverrideProjectList {
  /** Every live project in the org that counts — the same number as the bare count. */
  total: number
  /**
   * The ones the caller may see (the AQU-745 rule), by name, at most
   * OVERRIDE_PROJECT_LIST_CAP. Shorter than `total` when the list was capped
   * or when some of those projects are not the caller's to see.
   */
  projects: Array<{ id: string; name: string }>
}

/** Who is asking, for projectNameVisibleSql. */
export interface ProjectNameViewer {
  userId: number
  isAdmin: boolean
}

/**
 * AQU-1938: the AQU-745 rule the org dashboard uses (PORTFOLIO_VISIBILITY_PREDICATE)
 * as a condition over `projects p`, with its binds in order. The org settings
 * counts are open to every org member, but a project's NAME is not: below
 * Maintainer a member sees only the projects they were given. So
 * the names that ride along with a count go through the same rule, and the
 * rest are left to "and N more".
 */
export function projectNameVisibleSql(viewer: ProjectNameViewer): { sql: string; binds: unknown[] } {
  return {
    sql: PORTFOLIO_VISIBILITY_PREDICATE,
    binds: [viewer.isAdmin ? 1 : 0, viewer.userId, viewer.userId, viewer.userId],
  }
}

/**
 * AQU-1771: how many of the org's live projects make each floor stricter than
 * the org does — the "N projects are stricter" line under the org's setting.
 * AQU-1938: and which ones, so the line can name them.
 */
export async function listStricterVisibilityProjects(
  env: Env,
  orgId: number,
  viewer: ProjectNameViewer,
): Promise<Record<VisibilityFloorKey, OverrideProjectList>> {
  const [org, rows] = await Promise.all([
    getOrgVisibilityFloors(env, orgId),
    loadOrgProjectVisibilityOverrides(env.AQUILLA_PG, orgId, projectNameVisibleSql(viewer)),
  ])
  const lists: Record<VisibilityFloorKey, OverrideProjectList> = {
    rosterViewMinRole: { total: 0, projects: [] },
    memberProgressViewMinRole: { total: 0, projects: [] },
  }
  // Rows arrive in name order, so each list is too.
  for (const row of rows) {
    for (const key of VISIBILITY_FLOOR_KEYS) {
      if (stricterProjectFloor(org[key], row[key]) == null) continue
      const list = lists[key]
      list.total += 1
      if (row.nameVisible && list.projects.length < OVERRIDE_PROJECT_LIST_CAP) {
        list.projects.push({ id: row.projectId, name: row.name })
      }
    }
  }
  return lists
}

/**
 * AQU-2306: how many of the org's live projects require MORE than the org does
 * to import a file — the "N projects are stricter than this" line under "Who
 * can import files" — and which ones, so the line can name them.
 *
 * Deliberately the same shape and the same rules as the two visibility floors
 * above, because the Security page shows all three the same way: any org
 * member may read the count, only the names the caller may already see come
 * back, and the total still covers the rest. It reads the org's floor fresh
 * rather than taking it from the caller, so a project that was stricter stops
 * counting the moment the ORG rises past it — with no write to the project.
 */
export async function listStricterImportProjects(
  env: Env,
  orgId: number,
  viewer: ProjectNameViewer,
): Promise<OverrideProjectList> {
  const [settings, rows] = await Promise.all([
    loadOrgSettingsBlob(env, orgId),
    loadOrgProjectImportFloors(env.AQUILLA_PG, orgId, projectNameVisibleSql(viewer)),
  ])
  const orgFloor = extractRoleFloor(settings, "importMinRole", DEFAULT_IMPORT_MIN_ROLE)
  const list: OverrideProjectList = { total: 0, projects: [] }
  // Rows arrive in name order, so the list is too.
  for (const row of rows) {
    if (stricterProjectImportFloor(orgFloor, row.importMinRole) == null) continue
    list.total += 1
    if (row.nameVisible && list.projects.length < OVERRIDE_PROJECT_LIST_CAP) {
      list.projects.push({ id: row.projectId, name: row.name })
    }
  }
  return list
}

/**
 * AQU-1771: per-member progress is shown with the member's NAME, so reading it
 * needs both floors — the stricter one wins. True when `roleLevel` meets both.
 */
export function canViewNamedProgress(
  roleLevel: number | null,
  floors: VisibilityFloors,
): boolean {
  return canViewMemberProgress(roleLevel, floors.memberProgressViewMinRole)
    && canViewRoster(roleLevel, floors.rosterViewMinRole)
}

/**
 * AQU-1771: the org values a project's own surfaces need, carried on the
 * project's settings response. A member who is in the project but not in its
 * org cannot read the org's settings (GET /orgs/:id/settings answers 403), so
 * without these the browser fell back to built-in defaults: the wrong
 * visibility floors, the wrong assignment authority, and repetition copying
 * switched ON in a project whose org had turned it off.
 */
export interface ProjectOrgPolicy {
  /** The org's floors (defaults applied). The project's own are in its settings. */
  rosterViewMinRole: number
  memberProgressViewMinRole: number
  allowSelfAssignment: boolean
  allowScopedLaneAssignment: boolean
  assignmentMinRole: number
  autoPropagateRepetitions: boolean
  /** Null when the org set none (the client applies no export gate then). */
  exportMinRole: number | null
  /**
   * AQU-2304: the org's import floor (`file.create`), defaults applied. Unlike
   * `exportMinRole` this is never null — the floor always has a value, and the
   * default IS the behaviour (PROJECT_LEAD), so a project surface can gate on
   * it without first asking whether the org expressed a preference.
   */
  importMinRole: number
}

export async function getProjectOrgPolicy(
  env: Env,
  projectId: string,
  /** The project's own settings blob, when the caller already holds it. */
  projectSettings?: Readonly<Record<string, unknown>>,
) {
  const row = await env.AQUILLA_PG.prepare(
    `SELECT p.org_id, os.settings FROM projects p
       LEFT JOIN org_settings os ON os.org_id = p.org_id
      WHERE p.id = ?`,
  ).bind(projectId).first<{ org_id: number | null; settings: string | null }>()
  const settings = parseOrgSettings(row?.settings)
  const own = projectSettings
    ? {
        rosterViewMinRole: parseProjectVisibilityFloor(projectSettings.rosterViewMinRole),
        memberProgressViewMinRole: parseProjectVisibilityFloor(projectSettings.memberProgressViewMinRole),
      }
    : await loadProjectVisibilityOverride(env.AQUILLA_PG, projectId)
  const org: VisibilityFloors = {
    rosterViewMinRole: extractRoleFloor(settings, "rosterViewMinRole", DEFAULT_ROSTER_VIEW_MIN_ROLE),
    memberProgressViewMinRole: extractRoleFloor(
      settings, "memberProgressViewMinRole", DEFAULT_MEMBER_PROGRESS_VIEW_MIN_ROLE,
    ),
  }
  const exportRaw = settings.exportMinRole
  return {
    orgCountStructuralCells: row?.org_id == null ? null : countStructuralCellsFromSettings(settings),
    orgMediaDefaults: mediaDefaultsFromOrgSettings(settings),
    orgSourceTextFloor: isSourceTextTier(settings.sourceTextFloor) ? settings.sourceTextFloor : null,
    orgPolicy: {
      ...org,
      allowSelfAssignment: settings.allowSelfAssignment === true,
      allowScopedLaneAssignment: settings.allowScopedLaneAssignment === true,
      assignmentMinRole: extractRoleFloor(settings, "assignmentMinRole", DEFAULT_ASSIGNMENT_MIN_ROLE),
      // Unset is ON (AQU-1391); only an explicit false turns it off.
      autoPropagateRepetitions: settings.autoPropagateRepetitions !== false,
      exportMinRole:
        typeof exportRaw === "number" && Number.isFinite(exportRaw) && exportRaw >= 100 && exportRaw <= 700
          ? exportRaw
          : null,
      // AQU-2304: the import floor rides the same bundle so a project member
      // outside the org gates on the org's real value instead of the default.
      importMinRole: extractRoleFloor(settings, "importMinRole", DEFAULT_IMPORT_MIN_ROLE),
    },
    visibility: combineVisibilityFloors(org, own),
  }
}

// ──────────────────────────────────────────────────────────────────────────
// AQU-1086 / AQU-984: configurable project-language edit floor
//
// Second write-gating permission-policy key, built on exactly the same
// org_settings plumbing as termbaseEditMinRole above. It answers "who may
// change a project's source/target language and its extra target lanes."
//
// The default is PROJECT_LEAD (500) when the key is absent or not a role-ladder
// number (AQU-984). extractRoleFloor is what tells "never set" from an explicit
// choice: a stored finite number in 100..700 is that org's choice and is kept,
// including an explicit Maintainer (600). Only a missing or invalid key uses
// this default.
//
// Scope is the language keys ONLY, lanes included. Changing this default must
// never widen write access to AI config, validation, health, timeline, or
// anything else in the settings blob — enforcement is the language-scoped
// carve-out in routes/project-settings.ts, which keys off the CHANGED keys
// of a write.
// ──────────────────────────────────────────────────────────────────────────

/** Default floor for editing a project's languages when the org hasn't set one. */
export const DEFAULT_LANGUAGE_EDIT_MIN_ROLE = 500 // ROLE.PROJECT_LEAD

/**
 * Resolve the effective language-edit floor for an org (falls back to the
 * PROJECT_LEAD default when the org hasn't configured one, or configured a
 * value outside the role ladder).
 */
export async function getLanguageEditMinRole(env: Env, orgId: number): Promise<number> {
  const settings = await loadOrgSettingsBlob(env, orgId)
  return extractRoleFloor(settings, "languageEditMinRole", DEFAULT_LANGUAGE_EDIT_MIN_ROLE)
}

/**
 * Resolve the language-edit floor that applies to a project, via its org.
 * Projects with no org (personal / not-yet-attached) fall back to the same
 * PROJECT_LEAD default — there is no org policy to consult.
 */
export async function getLanguageEditMinRoleForProject(
  env: Env,
  projectId: string,
): Promise<number> {
  const project = await env.AQUILLA_PG.prepare(
    "SELECT org_id FROM projects WHERE id = ?",
  )
    .bind(projectId)
    .first<{ org_id: number | null }>()
  if (!project?.org_id) return DEFAULT_LANGUAGE_EDIT_MIN_ROLE
  return getLanguageEditMinRole(env, project.org_id)
}

// ──────────────────────────────────────────────────────────────────────────
// AQU-2304: configurable import floor
//
// Who may bring a NEW source file into a project — `file.create`, which the
// sync-worker's static role table floors at PROJECT_LEAD. Same org_settings
// plumbing as the two floors above, same OWNER-only write gate, same
// PROJECT_LEAD default, so an org that never touches the key behaves exactly
// as it did before the key existed.
//
// ENFORCEMENT LIVES IN SYNC-WORKER, which owns the event log — see
// sync-worker/src/events/import-authority.ts, which reads this key with this
// default. auth-worker resolves it here so the floor can travel with the
// project's settings response for client gating (getProjectOrgPolicy above),
// exactly as the assignment floor does: a project member who is not a member
// of the org cannot read the org's settings, so without the carried value
// their browser would fall back to the built-in PROJECT_LEAD and offer an
// import the server was always going to refuse.
//
// Scope is `file.create` ONLY. Importing a translation into an existing file
// commits target cells and creates nothing, so it stays at Contributor; the
// Door43 upstream panel stays hard-wired to Maintainer either way.
// ──────────────────────────────────────────────────────────────────────────

// Deliberately NO getImportMinRole[ForProject] sibling of the two resolvers
// above: nothing in auth-worker enforces this floor, so a per-org resolver here
// would be a fourth reader of the key with no caller. The default below is all
// this worker needs — `getProjectOrgPolicy` resolves the value onto the
// project's settings response, and sync-worker does the enforcing.

/** Default floor for importing a new source file when the org hasn't set one. */
export const DEFAULT_IMPORT_MIN_ROLE = 500 // ROLE.PROJECT_LEAD

// ──────────────────────────────────────────────────────────────────────────
// AQU-1002: configurable comment floors
//
// Two more write floors on the same org_settings pattern. Partners split on
// this one — AQU-999 hardened foreign resolve to CONTRIBUTOR, and some orgs
// then wanted it lower (translators settle the threads on files they
// translate) while others wanted it reserved for maintainers. A floor, not a
// global default, is the only answer that serves both.
//
// Defaults reproduce post-AQU-999 behaviour exactly, so an org that never sets
// them sees no change: COMMENTER (200) to open a thread, CONTRIBUTOR (400) to
// resolve one somebody else opened.
//
// ENFORCEMENT LIVES IN SYNC-WORKER, which owns comments — see
// sync-worker/src/events/comment-floors.ts, which reads the same two keys with
// the same defaults. auth-worker only resolves them here so the floors can
// travel with the project record for client gating (below), exactly as
// termbaseEditMinRole does.
// ──────────────────────────────────────────────────────────────────────────

/** Default floor to open a comment thread when the org hasn't set one. */
export const DEFAULT_COMMENT_CREATE_MIN_ROLE = 200 // ROLE.COMMENTER
/** Default floor to resolve/reopen someone else's thread when unset. */
export const DEFAULT_COMMENT_RESOLVE_MIN_ROLE = 400 // ROLE.CONTRIBUTOR

export interface CommentFloors {
  commentCreateMinRole: number
  commentResolveMinRole: number
}

/** The floors in force for an org, each falling back independently. */
export async function getCommentFloors(env: Env, orgId: number): Promise<CommentFloors> {
  const settings = await loadOrgSettingsBlob(env, orgId)
  return {
    commentCreateMinRole: extractRoleFloor(
      settings,
      "commentCreateMinRole",
      DEFAULT_COMMENT_CREATE_MIN_ROLE,
    ),
    commentResolveMinRole: extractRoleFloor(
      settings,
      "commentResolveMinRole",
      DEFAULT_COMMENT_RESOLVE_MIN_ROLE,
    ),
  }
}

/** Defaults for a project with no org to consult (personal / not attached). */
export const DEFAULT_COMMENT_FLOORS: CommentFloors = {
  commentCreateMinRole: DEFAULT_COMMENT_CREATE_MIN_ROLE,
  commentResolveMinRole: DEFAULT_COMMENT_RESOLVE_MIN_ROLE,
}

