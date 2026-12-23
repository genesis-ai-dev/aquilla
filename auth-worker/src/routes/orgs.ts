// Organization routes. Ported from frontier-server's
// `cloudflare/src/routes/orgs.ts`. Personal-org lazy-create, members CRUD,
// member-project listing, and pending-invite listing.

import { Hono, type Context } from "hono"
import { zValidator } from "@hono/zod-validator"
import { z } from "zod"
import { authMiddleware, optionalCaller, type AuthHonoEnv } from "../middleware/auth"
import { deleteOrgImageObject, orgImageUrl, orgImageUrls } from "./org-image"
import { isPlatformAdminEmail, hasActiveElevation } from "../middleware/platform-admin"
import { selfGrantDenial, type SelfGrantDenial } from "../services/elevation-gate"
import { ROLE, type AuthUser, type Env } from "../types"
import { notifySyncWorkerOfMemberRemoval } from "../services/sync-worker-notify"
import {
  LAST_PROJECT_OWNER_MESSAGE,
  soleDirectOwnerProjectsInOrg,
} from "../services/last-project-owner"
import {
  addGroupMember,
  attachGroupProject,
  bumpOrgActivity,
  canViewRoster,
  createGroup,
  createOrgForUser,
  deleteGroup,
  deleteOrganization,
  detachGroupProject,
  canViewNamedProgress,
  getEffectiveOrgRole,
  getMemberEffectiveAccess,
  getOrCreateUserOrg,
  getOrgGroupDetail,
  getOrgDeletedFiles,
  getOrgMemberRole,
  combineVisibilityFloors,
  getOrgVisibilityFloors,
  getProjectRosterListFloors,
  getRosterViewMinRole,
  groupExistsInOrg,
  listEffectiveMembersForOrg,
  listOrgGroupsPage,
  listOrgMembersWithUsers,
  listPendingInvitesInOrg,
  listUserDirectMembershipsInOrg,
  listProjectGrantOrgIds,
  listPlatformAdminOrgsPage,
  countVisibleActiveLanguages,
  listOrgPortfolioPage,
  listUserOrgs,
  summarizeVisiblePortfolios,
  findPersonalOrg,
  clampOrgDirectoryLimit,
  clampProjectDirectoryLimit,
  clampTeamDirectoryLimit,
  decodeOrgDirectoryCursor,
  decodeProjectDirectoryCursor,
  decodeTeamDirectoryCursor,
  parseTeamDirectoryVisibility,
  removeGroupMember,
  renameOrg,
  updateGroup,
  updateGroupProjectRole,
} from "../services/org-permissions"
import {
  ALL_ROLE_LEVELS,
  isCanonicalRoleLevel,
  resolveProjectRoles,
  ROLE_NAMES,
} from "../services/project-permissions"
import { countTargetLanesByOrg } from "../lib/billing/words"
import { READ_WALL_MAINTAINER, laneReadWallEnabled } from "../../../src/lib/lanes/read-wall"
import { lookupUserByUsername, lookupUserByUsernameOrEmail } from "../services/user-lookup"
import { auditMembershipChange, isAdminActor, priorMembershipRole } from "../services/admin-audit"
import { getOrgAssignmentWorkload, getMyAssignmentsAcrossOrg } from "../services/assignments"
import { loadProjectVisibilityOverrides } from "../../../db/shared/visibility-floors"
import { ViewerScope } from "../services/access-payload"
import { sendOrgInviteEmail } from "../services/email"
import { resolveInviteToken } from "../services/invite-ref"
import { emailBoundInviteUnverified } from "../services/verified-email-invite"
import { getTeamMemberRole, setTeamMemberRole, TEAM_SCOPE_ROLES } from "../services/team-roles"
import { orgReachProjectIds, revokeLiveSessionsWhereLost, teamProjectIds } from "../services/live-revocation"
import {
  applyTeamMemberLaneGrants,
  applyTeamProjectLaneGrants,
  applyTeamRosterLaneChecks,
  loadTeamProjectIds,
  reconcileMemberProjectLanes,
  removeTeamLaneAccess,
  relevelTeamMemberLaneGrants,
  resolveTeamLaneSelection,
  saveTeamLaneSelection,
} from "../services/lane-grants"

const orgs = new Hono<AuthHonoEnv>()

/**
 * Compare two user ids that may arrive as a number or, from a Postgres BIGINT
 * column (e.g. org_invites.used_by), a string. Comparing across those types
 * with `===` silently fails, so a still-member redeemer re-clicking a used
 * invite would wrongly get a 410 instead of the continue-preview. Normalize
 * both sides before comparing.
 */
export function isSameUserId(
  a: number | string | null | undefined,
  b: number | string | null | undefined,
): boolean {
  return a != null && b != null && String(a) === String(b)
}

// ──────────────────────────────────────────────────────────────────────────
// PUBLIC route — registered BEFORE the router-wide authMiddleware below so a
// signed-out invite recipient can see what they were invited to. Mirrors
// GET /api/v2/projects/invite-preview/:token: the token itself is the
// credential; the payload only names what accepting would already reveal.
// Everything registered after orgs.use("*") stays authed. (AQU-471)
// ──────────────────────────────────────────────────────────────────────────

orgs.get("/invite-preview/:token", async (c) => {
  const token = c.req.param("token")
  if (!token || token.length < 8) {
    return c.json({ error: "Invalid token" }, 404)
  }

  const invite = await c.env.AQUILLA_PG.prepare(
    `SELECT token, org_id, role_level, created_by, created_at,
            expires_at, used_by, used_at, email
     FROM org_invites WHERE token = ?`,
  )
    .bind(token)
    .first<OrgInviteRow>()
  if (!invite) return c.json({ error: "Invite not found" }, 404)
  if (invite.expires_at && new Date(invite.expires_at) < new Date()) {
    return c.json({ error: "Invite expired", code: "time_expired" }, 410)
  }
  // AQU-347: a used link isn't necessarily dead for THIS caller. If the
  // authenticated caller is the original redeemer (used_by) AND is still an
  // org member, re-clicking reads as "you're already in — continue" (a normal
  // 200 preview; accept-invite is an idempotent no-op for a still-member
  // redeemer). Everyone else (removed redeemer, a different user, anonymous)
  // still gets 410.
  if (invite.used_at) {
    const caller = await optionalCaller(c.env, c.req.header("Authorization") ?? null)
    const callerIsStillMemberRedeemer =
      caller != null &&
      isSameUserId(invite.used_by, caller.id) &&
      (await c.env.AQUILLA_PG.prepare(
        "SELECT 1 AS present FROM org_members WHERE org_id = ? AND user_id = ?",
      )
        .bind(invite.org_id, caller.id)
        .first()) != null
    if (!callerIsStillMemberRedeemer) {
      return c.json({ error: "Invite already used", code: "used" }, 410)
    }
  }

  const org = await c.env.AQUILLA_PG.prepare(
    "SELECT id, name FROM organizations WHERE id = ?",
  )
    .bind(invite.org_id)
    .first<{ id: number; name: string | null }>()
  if (!org) return c.json({ error: "Organization not found" }, 404)

  // Who invited you (AQU-471) — best-effort; null when the account is gone.
  const inviter = await c.env.AQUILLA_PG.prepare(
    "SELECT COALESCE(display_name, username) AS name FROM users WHERE id = ?",
  )
    .bind(invite.created_by)
    .first<{ name: string | null }>()

  return c.json({
    orgId: invite.org_id,
    orgName: org.name,
    invitedBy: inviter?.name ?? null,
    role: { level: invite.role_level, name: ROLE_NAMES[invite.role_level] ?? "unknown" },
    expiresAt: invite.expires_at,
    email: invite.email ?? null,
  })
})

orgs.use("*", authMiddleware)

type OrgListItem = {
  id: number
  name: string | null
  role: { level: number; name: string }
  viaPlatformAdmin?: boolean
  /** The caller's own personal workspace (findPersonalOrg). */
  personal?: boolean
  /** The org's own image (q307), a path on this server; null = show initials. */
  imageUrl?: string | null
}

function toMemberItem(
  o: { id: number; name: string | null; role: number },
  personalId: number | null,
): OrgListItem {
  return {
    id: o.id,
    name: o.name,
    role: { level: o.role, name: ROLE_NAMES[o.role] ?? "unknown" },
    ...(Number(o.id) === personalId ? { personal: true } : {}),
  }
}

/**
 * GET /api/v2/orgs — every org the caller belongs to (owned + member).
 *
 * Unparameterized (session boot / OrgContext): memberships only. Platform
 * operators do NOT receive the rest of the tenancy here — that dump made
 * boot and the org switcher O(all orgs).
 *
 * Picker mode (`q`, `limit`, and/or `cursor`): memberships matching `q` on
 * the first page, then one page of `viaPlatformAdmin` catalog rows. Scroll
 * sends `cursor` and gets catalog-only pages. Guest-grant orgs stay off the
 * catalog so the SPA can tag them Guest.
 */
orgs.get("/", async (c) => {
  const user = c.get("user")
  const qRaw = (c.req.query("q") ?? "").trim()
  const q = qRaw.toLowerCase()
  const limitRaw = c.req.query("limit")
  const cursorRaw = c.req.query("cursor")
  const pickerMode = limitRaw != null || cursorRaw != null || qRaw !== ""

  const list = await listUserOrgs(c.env, user)
  const personal = await findPersonalOrg(c.env, user.id)
  const personalId = personal ? Number(personal.id) : null
  const memberships = q
    ? list.filter((o) => (o.name ?? "").toLowerCase().includes(q))
    : list
  const memberItems = memberships.map((o) => toMemberItem(o, personalId))
  await withImageUrls(c.env, memberItems)

  if (!pickerMode || !(await isPlatformAdminEmail(c.env, user.email))) {
    return c.json({ orgs: memberItems, nextCursor: null })
  }

  const cursor = cursorRaw ? decodeOrgDirectoryCursor(cursorRaw) : null
  if (cursorRaw && !cursor) return c.json({ error: "invalid cursor" }, 400)

  const guestGrantOrgIds = await listProjectGrantOrgIds(c.env, user.id)
  const excludeIds = new Set<number>([...list.map((o) => o.id), ...guestGrantOrgIds])
  const page = await listPlatformAdminOrgsPage(c.env, {
    excludeIds,
    q,
    limit: clampOrgDirectoryLimit(limitRaw),
    cursor,
  })
  const catalog: OrgListItem[] = page.orgs.map((o) => ({
    id: o.id,
    name: o.name,
    role: { level: 700, name: "admin" },
    viaPlatformAdmin: true,
  }))
  await withImageUrls(c.env, catalog)

  // Later pages are catalog-only — memberships already went out on page 1.
  const orgs = cursor ? catalog : [...memberItems, ...catalog]
  return c.json({ orgs, nextCursor: page.nextCursor })
})

/** Fills each item's imageUrl (null when the org has none), in one query. */
async function withImageUrls(env: Env, items: OrgListItem[]): Promise<void> {
  const urls = await orgImageUrls(env, items.map((o) => o.id))
  for (const o of items) o.imageUrl = urls.get(Number(o.id)) ?? null
}

/** POST /api/v2/orgs — create a new named org; caller becomes owner. */
const createOrgBody = z.object({ name: z.string().min(1).max(200) })
orgs.post("/", zValidator("json", createOrgBody), async (c) => {
  const user = c.get("user")
  const { name } = c.req.valid("json")
  const org = await createOrgForUser(c.env, user, name)
  return c.json({ id: org.id, name: org.name, role: { level: 700, name: ROLE_NAMES[700] ?? "owner" } })
})

/** PATCH /api/v2/orgs/:orgId — rename the org (org role >= maintainer). */
const renameOrgBody = z.object({ name: z.string().min(1).max(200) })
orgs.patch("/:orgId", zValidator("json", renameOrgBody), async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  if (!Number.isFinite(orgId)) return c.json({ error: "invalid orgId" }, 400)
  const role = await getEffectiveOrgRole(c.env, orgId, user)
  if (role == null || role < ROLE.MAINTAINER) return c.json({ error: "org role >= maintainer required" }, 403)
  const { name } = c.req.valid("json")
  await renameOrg(c.env, orgId, name)
  return c.json({ id: orgId, name })
})

/**
 * DELETE /api/v2/orgs/:orgId — owner only (AQU-1108).
 * Membership role, not getEffectiveOrgRole: a platform admin who is not an
 * owner of this org cannot delete it.
 */
orgs.delete("/:orgId", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  if (!Number.isFinite(orgId)) return c.json({ error: "invalid orgId" }, 400)
  const row = await c.env.AQUILLA_PG.prepare(
    "SELECT id, image_key FROM organizations WHERE id = ?",
  ).bind(orgId).first<{ id: number; image_key: string | null }>()
  if (!row) return c.json({ error: "not found" }, 404)
  const role = await getOrgMemberRole(c.env, orgId, user.id)
  if (role == null || role < ROLE.OWNER) return c.json({ error: "org owner required" }, 403)
  const result = await deleteOrganization(c.env, orgId)
  if (result.ok) await deleteOrgImageObject(c.env, orgId, row.image_key)
  if (!result.ok) {
    return c.json({
      error: "organization_has_projects",
      projectCount: result.projectCount,
      message: "This organization still has projects. Remove them before deleting the organization.",
    }, 409)
  }
  return c.json({ removed: true })
})

/**
 * GET /api/v2/orgs/me — the caller's personal workspace, or 404
 * `{ error: "no_organization" }` when they own none.
 *
 * AQU-2259: a read never creates anything. This used to create
 * "<username>'s workspace" for anyone without one, so an invited member got
 * an empty organization just by opening Project settings. A personal
 * workspace is made only when someone chooses one: POST /orgs/personal
 * (onboarding's "Just me"), a personal project (POST /projects with no
 * orgId), or Create organization (POST /orgs, a team).
 */
orgs.get("/me", async (c) => {
  const user = c.get("user")
  const org = await findPersonalOrg(c.env, user.id)
  if (!org) return c.json({ error: "no_organization" }, 404)
  await bumpOrgActivity(c.env, user.id, org.id)
  const images = await orgImageUrls(c.env, [org.id])
  return c.json({
    id: org.id,
    name: org.name,
    role: { level: 700, name: ROLE_NAMES[700] ?? "owner" },
    imageUrl: images.get(Number(org.id)) ?? null,
  })
})

/**
 * POST /api/v2/orgs/personal — make the caller's personal workspace, the
 * moment they choose to work on their own (onboarding's "Just me").
 * Idempotent: an existing personal workspace is returned as it is.
 */
orgs.post("/personal", async (c) => {
  const user = c.get("user")
  const org = await getOrCreateUserOrg(c.env, user)
  return c.json({
    id: org.id,
    name: org.name,
    role: { level: org.role, name: ROLE_NAMES[org.role] ?? "owner" },
  })
})

/**
 * GET /api/v2/orgs/:orgId — one org the caller can reach (membership or
 * platform-admin). Hydrates switcher chrome when the URL names a catalog org
 * that is not in the memberships list. Registered after `/me` so that path
 * cannot be captured as orgId "me".
 */
orgs.get("/:orgId", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  if (!Number.isFinite(orgId)) return c.json({ error: "invalid orgId" }, 400)
  const row = await c.env.AQUILLA_PG.prepare(
    "SELECT id, name, image_key FROM organizations WHERE id = ?",
  ).bind(orgId).first<{ id: number; name: string | null; image_key: string | null }>()
  if (!row) return c.json({ error: "not found" }, 404)
  const membership = await getOrgMemberRole(c.env, orgId, user.id)
  const platform = await isPlatformAdminEmail(c.env, user.email)
  const imageUrl = orgImageUrl(row.id, row.image_key)
  if (membership == null) {
    if (!platform) return c.json({ error: "forbidden" }, 403)
    return c.json({
      id: row.id,
      name: row.name,
      role: { level: 700, name: "admin" },
      viaPlatformAdmin: true,
      imageUrl,
    })
  }
  const roleLevel = platform ? Math.max(membership, 700) : membership
  return c.json({
    id: row.id,
    name: row.name,
    role: { level: roleLevel, name: ROLE_NAMES[roleLevel] ?? "unknown" },
    imageUrl,
  })
})

/** No length cap. Omitted orgIds resolves every membership (AQU-756). */
const portfolioOrgIdsField = z.array(z.number().int().positive()).optional()

const portfolioBatchBody = z.object({
  adminSearch: z.boolean().optional(),
  orgIds: portfolioOrgIdsField,
  q: z.string().max(200).optional(),
  limit: z.number().int().positive().max(100).optional(),
  cursor: z.string().optional(),
})

const portfolioSummaryBody = z.object({
  orgIds: portfolioOrgIdsField,
})

/**
 * AQU-756: an explicit list used to 400 at 101 orgs ("request was invalid
 * for this org"). There is no org-count cap. Omitted orgIds means every
 * membership. An empty array still means none. Platform admins may name
 * orgs they are not members of; everyone else must belong to each explicit id
 * — or, AQU-1488, hold a project in it.
 *
 * A project-only member (invited to one project, never to its org) used to see
 * "Projects 0" on the all-organizations Overview beside a table listing that
 * project, because only memberships could be named here. Naming a guest org
 * widens nothing: every row still passes the per-project visibility predicate,
 * so a guest's totals count exactly the projects they were given.
 */
async function resolvePortfolioOrgIds(
  env: Env,
  user: AuthUser,
  orgIds: number[] | undefined,
): Promise<{ orgIds: number[]; isAdmin: boolean } | { error: "not an org member" }> {
  const fromMemberships = orgIds == null
  const uniqueOrgIds = fromMemberships
    ? (await listUserOrgs(env, user)).map((org) => org.id)
    : [...new Set(orgIds)]
  const isAdmin = await isPlatformAdminEmail(env, user.email)
  if (!isAdmin && !fromMemberships && uniqueOrgIds.length > 0) {
    const placeholders = uniqueOrgIds.map(() => "?").join(", ")
    const [allowed, guestOrgIds] = await Promise.all([
      env.AQUILLA_PG.prepare(
        `SELECT org_id FROM org_members WHERE user_id = ? AND org_id IN (${placeholders})`,
      ).bind(user.id, ...uniqueOrgIds).all<{ org_id: number }>(),
      listProjectGrantOrgIds(env, user.id),
    ])
    const allowedOrgIds = new Set([...(allowed.results ?? []).map((row) => row.org_id), ...guestOrgIds])
    if (uniqueOrgIds.some((orgId) => !allowedOrgIds.has(orgId))) {
      return { error: "not an org member" }
    }
  }
  return { orgIds: uniqueOrgIds, isAdmin }
}

/** POST /api/v2/orgs/portfolio/summary — overview totals, not the project list. */
orgs.post("/portfolio/summary", zValidator("json", portfolioSummaryBody), async (c) => {
  const user = c.get("user")
  const scope = await resolvePortfolioOrgIds(c.env, user, c.req.valid("json").orgIds)
  if ("error" in scope) return c.json({ error: scope.error }, 403)
  const summary = await summarizeVisiblePortfolios(
    c.env,
    scope.orgIds,
    { userId: user.id, isAdmin: scope.isAdmin },
  )
  return c.json({ ...summary.totals, orgs: summary.orgs })
})

/** POST /api/v2/orgs/portfolio — batched per-project rollups for all-org views. */
orgs.post("/portfolio", zValidator("json", portfolioBatchBody), async (c) => {
  const user = c.get("user")
  const { orgIds, adminSearch, q: qRaw, limit: limitNum, cursor: cursorRaw } = c.req.valid("json")
  const scope = await resolvePortfolioOrgIds(c.env, user, orgIds)
  if ("error" in scope) return c.json({ error: scope.error }, 403)
  const isAdmin = scope.isAdmin
  const names = new Map<number, string>()
  if (adminSearch) {
    if (!isAdmin) return c.json({ error: "platform admin required" }, 403)
    if (!qRaw?.trim() || !limitNum) return c.json({ error: "search and limit required" }, 400)
    const matches = await c.env.AQUILLA_PG.prepare(
      `SELECT DISTINCT o.id, o.name FROM organizations o JOIN projects p ON p.org_id = o.id
       WHERE p.archived_at IS NULL AND strpos(lower(p.name), ?) > 0`,
    ).bind(qRaw.trim().toLowerCase()).all<{ id: number; name: string }>()
    for (const org of matches.results ?? []) names.set(Number(org.id), org.name)
  }
  const uniqueOrgIds = adminSearch ? [...names.keys()] : scope.orgIds
  if (uniqueOrgIds.length === 0) return c.json({ portfolios: [], nextCursor: null })

  const q = (qRaw ?? "").trim().toLowerCase()
  const pickerMode = limitNum != null || cursorRaw != null || q !== ""
  const cursor = cursorRaw ? decodeProjectDirectoryCursor(cursorRaw) : null
  if (cursorRaw && !cursor) return c.json({ error: "invalid cursor" }, 400)
  const page = pickerMode
    ? { q, limit: clampProjectDirectoryLimit(limitNum != null ? String(limitNum) : undefined), cursor }
    : null

  // AQU-745: scope each org's rollup to the projects this caller can actually
  // see — a sub-maintainer member must not enumerate every project name in the
  // org via the dashboard. Maintainer+ / platform admins still see all.
  const { projects: rows, nextCursor } = await listOrgPortfolioPage(
    c.env,
    uniqueOrgIds,
    { userId: user.id, isAdmin },
    page,
  )
  const byOrg = new Map<number, typeof rows>()
  for (const row of rows) {
    const list = byOrg.get(row.orgId)
    if (list) list.push(row)
    else byOrg.set(row.orgId, [row])
  }

  return c.json({
    portfolios: (adminSearch ? [...byOrg.keys()] : uniqueOrgIds).map((orgId) => ({
      ...(adminSearch ? { orgName: names.get(Number(orgId)) } : {}),
      orgId,
      projects: (byOrg.get(orgId) ?? []).map(({ orgId: _orgId, ...project }) => project),
    })),
    nextCursor,
  })
})

/** GET /api/v2/orgs/:orgId/portfolio — per-project rollup for org (derive-on-read). */
orgs.get("/:orgId/portfolio", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  if (!Number.isFinite(orgId)) return c.json({ error: "invalid orgId" }, 400)
  const role = await getEffectiveOrgRole(c.env, orgId, user)
  if (role == null) return c.json({ error: "not an org member" }, 403)
  // AQU-745: filter to the caller's visible projects (creator/direct/group, or
  // all when Maintainer+/admin) so the org dashboard never leaks project names
  // a regular member has no access to.
  const isAdmin = await isPlatformAdminEmail(c.env, user.email)
  const qRaw = (c.req.query("q") ?? "").trim()
  const q = qRaw.toLowerCase()
  const limitRaw = c.req.query("limit")
  const cursorRaw = c.req.query("cursor")
  const pickerMode = limitRaw != null || cursorRaw != null || qRaw !== ""
  const cursor = cursorRaw ? decodeProjectDirectoryCursor(cursorRaw) : null
  if (cursorRaw && !cursor) return c.json({ error: "invalid cursor" }, 400)
  const page = pickerMode
    ? { q, limit: clampProjectDirectoryLimit(limitRaw), cursor }
    : null
  // AQU-1071: the active-lane count rides along with the rollup the org
  // dashboard is already asking for, so its tile costs no extra round trip.
  // Maintainer+, platform admins, and any deployment with the read wall off
  // still get the org-wide figure billing bills on (not scoped to this page).
  // AQU-1515: below that wall the figure is only the lanes this caller may
  // see — the same decision that hides sibling lane names. The field stays
  // on the response either way; a real zero and a withheld registry are
  // different numbers, and neither one is an omitted field.
  const seesEveryLanguage =
    isAdmin || role >= READ_WALL_MAINTAINER || !laneReadWallEnabled(c.env.LANE_READ_WALL)
  if (c.req.query("fields") === "projects") {
    const { projects, nextCursor } = await listOrgPortfolioPage(
      c.env, [orgId], { userId: user.id, isAdmin }, page, undefined, c.req.query("projectId"),
    )
    return c.json({ projects: projects.map(({ orgId: _orgId, ...project }) => project), nextCursor })
  }
  const [{ projects, nextCursor }, activeLanguageCount] = await Promise.all([
    listOrgPortfolioPage(c.env, [orgId], { userId: user.id, isAdmin }, page),
    seesEveryLanguage
      ? countTargetLanesByOrg(c.env.AQUILLA_PG, [orgId]).then(({ byOrg }) => byOrg.get(orgId) ?? 0)
      : countVisibleActiveLanguages(c.env, orgId, user.id),
  ])
  return c.json({
    projects: projects.map(({ orgId: _orgId, ...project }) => project),
    activeLanguageCount,
    nextCursor,
  })
})

/**
 * GET /api/v2/orgs/:orgId/deleted-files — soft-deleted files across projects
 * the caller can see. Powers the Archived page's Recently deleted tab.
 */
orgs.get("/:orgId/deleted-files", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  if (!Number.isFinite(orgId)) return c.json({ error: "invalid orgId" }, 400)
  const role = await getEffectiveOrgRole(c.env, orgId, user)
  if (role == null) return c.json({ error: "not an org member" }, 403)
  const isAdmin = await isPlatformAdminEmail(c.env, user.email)
  const files = await getOrgDeletedFiles(c.env, orgId, { userId: user.id, isAdmin })
  return c.json({ files })
})

/**
 * GET /api/v2/orgs/:orgId/members/:userId/access — AD-12 effective-access
 * breakdown: every grant path (direct/group/org/creator) per project + the
 * resolved max. Maintainer+ (managers) only.
 *
 * AQU-1771: a project whose member list the caller may not read (it closed it
 * to owners) is left out, as the access inspector leaves it out — otherwise
 * asking this about each person in turn rebuilds the roster the project hid.
 * Owners, and a person reading their own access, see every project.
 */
orgs.get("/:orgId/members/:userId/access", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  const targetUserId = parseInt(c.req.param("userId"), 10)
  if (!Number.isFinite(orgId) || !Number.isFinite(targetUserId)) {
    return c.json({ error: "invalid id" }, 400)
  }
  const role = await getEffectiveOrgRole(c.env, orgId, user)
  if (role == null || role < ROLE.MAINTAINER) {
    return c.json({ error: "org role >= maintainer required" }, 403)
  }
  const access = await getMemberEffectiveAccess(c.env, orgId, targetUserId)
  if (role >= ROLE.OWNER || Number(user.id) === targetUserId || access.projects.length === 0) return c.json(access)
  const vs = new ViewerScope(c.env, user)
  await vs.preloadOrgProjects(orgId, access.projects.map((project) => project.projectId))
  const projects = []
  for (const project of access.projects) {
    if (await vs.canSeeProject(project.projectId, orgId)) projects.push(project)
  }
  return c.json({ ...access, projects })
})

/**
 * GET /api/v2/orgs/:orgId/assignments/workload — every open assignment across
 * the org's active projects, with project + progress attribution (AQU-494:
 * one row per assignment, not aggregated by assignee, so the manager can see
 * which project each assignment belongs to and remove any one of them).
 *
 * AQU-1771: gated on the org's member-progress AND roster floors (each row is
 * a named person's progress), not on a hard Maintainer floor — the org
 * overview shows the Team workload card from those floors, so an org that
 * opened them to contributors got a card that never loaded. Each row is then
 * kept only when the caller could read that project's own Team card: they
 * reach the project, and their role there meets its floors. Opening the floors
 * to contributors must not hand them the assignments of projects they are not
 * on.
 */
orgs.get("/:orgId/assignments/workload", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  if (!Number.isFinite(orgId)) return c.json({ error: "invalid orgId" }, 400)
  const role = await getEffectiveOrgRole(c.env, orgId, user)
  if (role == null) return c.json({ error: "not an org member" }, 403)
  const orgFloors = await getOrgVisibilityFloors(c.env, orgId)
  if (!canViewNamedProgress(role, orgFloors)) {
    return c.json({ error: "member progress hidden by org policy" }, 403)
  }
  const assignments = await getOrgAssignmentWorkload(c.env, orgId)
  // An owner meets every floor (a project can raise one to Owner at most) and
  // reaches every project in the org.
  if (role >= ROLE.OWNER) return c.json({ assignments })
  // A project may be stricter than the org (AQU-1771), so each row answers to
  // its own project's floors, read for the projects on the list only.
  const projectIds = [...new Set(assignments.map((a) => a.projectId))]
  const [projectRoles, overrides] = await Promise.all([
    resolveProjectRoles(c.env, user, projectIds),
    loadProjectVisibilityOverrides(c.env.AQUILLA_PG, projectIds),
  ])
  const visible = assignments.filter((a) => {
    const own = overrides.get(a.projectId)
    const floors = own ? combineVisibilityFloors(orgFloors, own) : orgFloors
    return canViewNamedProgress(projectRoles.get(a.projectId)?.level ?? null, floors)
  })
  return c.json({ assignments: visible })
})

/**
 * GET /api/v2/orgs/:orgId/assignments/mine — the caller's open assignments
 * across ALL the org's active projects, in ONE request (replaces the client's
 * per-project /:projectId/assignments/mine fan-out). Any org member.
 *
 * AQU-2458: and any project-only member. The query is keyed to
 * `assignee_user_id = caller`, so it can never return another person's work —
 * what org membership was gating was the caller's own list. A translator added
 * directly to one shared project (a guest org, no `org_members` row) was
 * therefore 403'd out of the only cross-project view of their own
 * assignments.
 *
 * So a caller with no org role is admitted on PROJECT access instead: they
 * must reach at least one live project in the org, and the list is filtered to
 * the projects they reach, so revoking a grant stops listing that project's
 * work while the `assignments` row itself survives. Reaching the org's
 * projects but holding nothing is an empty list, not an error — that is the
 * guest who opens the page before any work has been handed out. A true
 * outsider, who reaches nothing here, still gets 403.
 */
orgs.get("/:orgId/assignments/mine", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  if (!Number.isFinite(orgId)) return c.json({ error: "invalid orgId" }, 400)
  const role = await getEffectiveOrgRole(c.env, orgId, user)
  if (role != null) {
    const assignments = await getMyAssignmentsAcrossOrg(c.env, orgId, user.id)
    return c.json({ assignments })
  }

  const live = await c.env.AQUILLA_PG.prepare(
    "SELECT id FROM projects WHERE org_id = ? AND archived_at IS NULL",
  )
    .bind(orgId)
    .all<{ id: string }>()
  const liveIds = (live.results ?? []).map((r) => r.id)
  if (liveIds.length === 0) return c.json({ error: "not an org member" }, 403)
  const projectRoles = await resolveProjectRoles(c.env, user, liveIds)
  const reachable = new Set(liveIds.filter((id) => projectRoles.get(id) != null))
  if (reachable.size === 0) return c.json({ error: "not an org member" }, 403)

  const assignments = await getMyAssignmentsAcrossOrg(c.env, orgId, user.id)
  return c.json({ assignments: assignments.filter((a) => reachable.has(a.projectId)) })
})

/**
 * GET /api/v2/orgs/:orgId/members-matrix — effective members for every project
 * the caller can access in the org, in ONE request (AQU-218). Replaces the
 * client's per-project /:projectId/members fan-out that flooded the connection
 * pool and 500'd the page. Any org member.
 *
 * AQU-1771: a project's roster is in the answer only when the caller could
 * read it from GET /projects/:id/members — their role on that project meets
 * its member-list floor (the org's, with the assigner carve-out on the org's
 * value only, raised by the project's own stricter value). Before this the
 * matrix handed every org member every reachable project's full roster,
 * whatever the org or the project had hidden. An owner meets every floor.
 */
orgs.get("/:orgId/members-matrix", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  if (!Number.isFinite(orgId)) return c.json({ error: "invalid orgId" }, 400)

  const role = await getEffectiveOrgRole(c.env, orgId, user)
  if (role == null) return c.json({ error: "not an org member" }, 403)

  let projects = await listEffectiveMembersForOrg(c.env, orgId, user.id)
  if (role < ROLE.OWNER && projects.length > 0) {
    const ids = projects.map((p) => p.projectId)
    const [floors, projectRoles] = await Promise.all([
      getProjectRosterListFloors(c.env, orgId, ids),
      resolveProjectRoles(c.env, user, ids),
    ])
    projects = projects.filter((p) => {
      const floor = floors.get(p.projectId)
      return floor != null && canViewRoster(projectRoles.get(p.projectId)?.level ?? null, floor)
    })
  }
  await bumpOrgActivity(c.env, user.id, orgId)
  return c.json({
    projects: projects.map((p) => ({
      projectId: p.projectId,
      members: p.members.map((m) => ({
        userId: m.userId,
        username: m.username,
        role: { level: m.roleLevel, name: ROLE_NAMES[m.roleLevel] ?? `level_${m.roleLevel}`, source: m.source },
        secondarySources: m.secondarySources,
        createdThisProject: Number(m.userId) === Number(p.createdBy),
      })),
    })),
  })
})

/**
 * GET /api/v2/orgs/:orgId/members — caller must be an org member.
 *
 * AQU-485: additionally gated by the org's configured rosterViewMinRole
 * (default MAINTAINER=600). A member whose effective role is below the
 * floor gets a distinct 403 (`error: "roster hidden by org policy"`,
 * `rosterHidden: true`) rather than the member list — the caller must not
 * be able to infer the roster or its size from this response.
 */
orgs.get("/:orgId/members", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  if (!Number.isFinite(orgId)) return c.json({ error: "invalid orgId" }, 400)

  const role = await getEffectiveOrgRole(c.env, orgId, user)
  if (role == null) return c.json({ error: "not an org member" }, 403)

  const rosterMinRole = await getRosterViewMinRole(c.env, orgId)
  if (!canViewRoster(role, rosterMinRole)) {
    return c.json({ error: "roster hidden by org policy", rosterHidden: true }, 403)
  }

  const members = await listOrgMembersWithUsers(c.env, orgId)
  await bumpOrgActivity(c.env, user.id, orgId)
  return c.json({
    members: members.map((m) => ({
      userId: m.userId,
      username: m.username,
      email: m.email,
      role: { level: m.roleLevel, name: ROLE_NAMES[m.roleLevel] ?? "unknown" },
      lastActiveAt: m.lastActiveAt,
    })),
  })
})

/** GET /api/v2/orgs/:orgId/groups — read-only team list (org members). */
orgs.get("/:orgId/groups", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  if (!Number.isFinite(orgId)) return c.json({ error: "invalid orgId" }, 400)
  const role = await getEffectiveOrgRole(c.env, orgId, user)
  if (role == null) return c.json({ error: "not an org member" }, 403)
  // AQU-789: the Teams list must agree with the team-detail visibility gate
  // (AQU-748). A non-maintainer can only open a team they belong to, so listing
  // teams they aren't in produces the "phantom membership" bug — a team shows in
  // the list but its detail 404s ("it says I have a team but I'm not part of
  // it"). Filter the list to the viewer's own teams for non-maintainers;
  // maintainers+ see every team, matching their detail access.
  const memberOnly = role < ROLE.MAINTAINER
  const qRaw = (c.req.query("q") ?? "").trim()
  const q = qRaw.toLowerCase()
  const limitRaw = c.req.query("limit")
  const cursorRaw = c.req.query("cursor")
  const pickerMode = limitRaw != null || cursorRaw != null || qRaw !== ""
  const cursor = cursorRaw ? decodeTeamDirectoryCursor(cursorRaw) : null
  if (cursorRaw && !cursor) return c.json({ error: "invalid cursor" }, 400)
  const page = pickerMode
    ? {
        q,
        limit: clampTeamDirectoryLimit(limitRaw),
        cursor,
        visibility: parseTeamDirectoryVisibility(c.req.query("visibility")),
      }
    : null
  const { groups, nextCursor } = await listOrgGroupsPage(
    c.env,
    orgId,
    user.id,
    page,
    { memberOnly },
  )
  return c.json({ groups, nextCursor })
})

/** GET /api/v2/orgs/:orgId/groups/:groupId — read-only team detail. */
orgs.get("/:orgId/groups/:groupId", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  const groupId = parseInt(c.req.param("groupId"), 10)
  if (!Number.isFinite(orgId) || !Number.isFinite(groupId)) return c.json({ error: "invalid id" }, 400)
  const role = await getEffectiveOrgRole(c.env, orgId, user)
  if (role == null) return c.json({ error: "not an org member" }, 403)
  const detail = await getOrgGroupDetail(c.env, orgId, groupId)
  if (!detail) return c.json({ error: "group not found" }, 404)
  // AQU-748: a team's member list is only visible to maintainers+ (600+) or to
  // members of that team. A regular contributor must not see the membership of
  // teams they don't belong to. (Distinct 404 vs 403 would let a non-member probe
  // which team ids exist, so mirror the not-found response.)
  if (role < ROLE.MAINTAINER && !detail.members.some((m) => m.userId === user.id)) {
    return c.json({ error: "group not found" }, 404)
  }
  return c.json(detail)
})

const groupBody = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
})

orgs.post("/:orgId/groups", zValidator("json", groupBody), async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  if (!Number.isFinite(orgId)) return c.json({ error: "invalid orgId" }, 400)
  const callerRole = await resolveTeamWriteRole(c, orgId)
  if (typeof callerRole !== "number") return callerRole
  const { name, description } = c.req.valid("json")
  const group = await createGroup(c.env, orgId, name, description ?? null, user.id)
  if (!group) return c.json({ error: "a team with that name already exists" }, 409)
  await auditMembershipChange(c.env, user, {
    action: "team.create",
    where: { scope: "team", orgId, groupId: group.id },
    roleBefore: null,
    roleAfter: null,
  })
  return c.json(group)
})

const groupPatchBody = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
})

orgs.patch("/:orgId/groups/:groupId", zValidator("json", groupPatchBody), async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  const groupId = parseInt(c.req.param("groupId"), 10)
  if (!Number.isFinite(orgId) || !Number.isFinite(groupId)) return c.json({ error: "invalid id" }, 400)
  const callerRole = await resolveTeamWriteRole(c, orgId)
  if (typeof callerRole !== "number") return callerRole
  if (!(await groupExistsInOrg(c.env, orgId, groupId))) return c.json({ error: "group not found" }, 404)
  const { name, description } = c.req.valid("json")
  const updated = await updateGroup(c.env, orgId, groupId, name, description)
  if (!updated) return c.json({ error: "a team with that name already exists" }, 409)
  await auditMembershipChange(c.env, user, {
    action: "team.update",
    where: { scope: "team", orgId, groupId },
    roleBefore: null,
    roleAfter: null,
  })
  return c.json(updated)
})

orgs.delete("/:orgId/groups/:groupId", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  const groupId = parseInt(c.req.param("groupId"), 10)
  if (!Number.isFinite(orgId) || !Number.isFinite(groupId)) return c.json({ error: "invalid id" }, 400)
  const callerRole = await resolveTeamWriteRole(c, orgId)
  if (typeof callerRole !== "number") return callerRole
  if (!(await groupExistsInOrg(c.env, orgId, groupId))) return c.json({ error: "group not found" }, 404)
  // AQU-2355: read who and where before the rows go, then take away exactly
  // the lanes this team gave.
  const deletedTeamProjects = await loadTeamProjectIds(c.env.AQUILLA_PG, groupId)
  const deletedTeamMembers = await teamMemberIds(c.env, groupId)
  await deleteGroup(c.env, orgId, groupId)
  await removeTeamLaneAccess(c.env.AQUILLA_PG, deletedTeamProjects, deletedTeamMembers, user.id)
  await auditMembershipChange(c.env, user, {
    action: "team.delete",
    where: { scope: "team", orgId, groupId },
    roleBefore: null,
    roleAfter: null,
  })
  return c.json({ removed: true })
})

// AQU-736: team membership has no role, so the batch shape is a plain username
// array (`{ usernames: [...] }`). The legacy single-user body (`{ username }`)
// keeps working exactly as before.
//
// AQU-2238: `external: true` opts the request into adding people who are NOT on
// the org roster — the "invite someone outside the organization" path. It is an
// explicit opt-in so the default stays fail-closed: a picker-driven add of
// someone who silently lost their org membership still 409s rather than quietly
// minting a guest. Each entry may be a username or an email address, because an
// outsider has no username the inviter could have been offered.
const memberSingle = z.object({ username: z.string().min(1), external: z.boolean().optional() })
const memberBatch = z.object({
  usernames: z.array(z.string().min(1)).min(1).max(100),
  external: z.boolean().optional(),
})
const memberBody = z.union([memberBatch, memberSingle])

const GROUP_GRANT_ERROR_STATUS: Record<string, 404 | 409> = {
  user_not_found: 404,
  not_org_member: 409,
}

type GroupGrantOutcome =
  | { ok: true; userId: number; username: string; external: boolean }
  | { ok: false; username: string; code: string; message: string }

/**
 * Evaluate + apply a single team-member grant. Per-target so a batch never rolls
 * the valid grants back on one bad entry; single-user callers see the same
 * outcomes as before.
 */
async function grantGroupMemberOne(
  env: Env,
  orgId: number,
  groupId: number,
  addedBy: number,
  username: string,
  actor: AuthUser,
  allowExternal = false,
): Promise<GroupGrantOutcome> {
  const target = allowExternal
    ? await lookupUserByUsernameOrEmail(env, username)
    : await lookupUserByUsername(env, username)
  if (!target) {
    return {
      ok: false,
      username,
      code: "user_not_found",
      // AQU-2238: an outside invite usually fails because the person has no
      // Aquilla account yet, which the bare "user not found" never said. The
      // project invite-by-email link is the path that reaches them.
      message: allowExternal
        ? "no Aquilla account matches that username or a verified email — send them a project invite instead"
        : "user not found",
    }
  }
  const result = await addGroupMember(env, orgId, groupId, target.id, addedBy, { allowExternal })
  if (result === "not-org-member") {
    return { ok: false, username, code: "not_org_member", message: "user is not a member of this org" }
  }
  // AQU-1801: the group_members row opens every project the team is attached
  // to, but under the lane read wall a below-Maintainer member reads a target
  // lane only through a grant row — so without this they reach each project
  // and see no target lane at all, with every indicator still green.
  await applyTeamMemberLaneGrants(env.AQUILLA_PG, groupId, target.id, addedBy)
  await auditMembershipChange(env, actor, {
    action: "team.member.add",
    where: { scope: "team", orgId, groupId },
    target: { id: target.id, username: target.username },
    roleBefore: null,
    roleAfter: null,
    external: result === "ok-external",
  })
  return { ok: true, userId: target.id, username: target.username, external: result === "ok-external" }
}

orgs.post("/:orgId/groups/:groupId/members", zValidator("json", memberBody), async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  const groupId = parseInt(c.req.param("groupId"), 10)
  if (!Number.isFinite(orgId) || !Number.isFinite(groupId)) return c.json({ error: "invalid id" }, 400)
  const callerRole = await resolveTeamWriteRole(c, orgId)
  if (typeof callerRole !== "number") return callerRole
  if (!(await groupExistsInOrg(c.env, orgId, groupId))) return c.json({ error: "group not found" }, 404)

  // [Pen test] Authorization & access control (2026-11-17): a team's project
  // attachments are capped at the attacher's own level (POST .../projects
  // below), but membership was not — so an org Maintainer could add themselves,
  // or anyone, to a team an Owner had attached at Owner and hold Owner on
  // those projects. Joining a team is receiving its grants, so the same cap
  // applies: nobody hands out a team role above their own.
  const top = await c.env.AQUILLA_PG.prepare(
    "SELECT MAX(role_level) AS top FROM group_project_grants WHERE group_id = ?",
  )
    .bind(groupId)
    .first<{ top: number | null }>()
  if (Number(top?.top ?? 0) > callerRole) {
    return c.json(
      { error: "this team holds a project role above yours — someone at that level has to add its members" },
      403,
    )
  }

  const body = c.req.valid("json")

  const allowExternal = body.external === true

  if ("usernames" in body) {
    const seen = new Set<string>()
    const names = body.usernames.filter((u) => {
      const key = u.trim().toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    const results: Array<
      | { username: string; ok: true; external: boolean }
      | { username: string; ok: false; error: { code: string; message: string } }
    > = []
    for (const username of names) {
      const outcome = await grantGroupMemberOne(c.env, orgId, groupId, user.id, username, user, allowExternal)
      results.push(
        outcome.ok
          ? { username, ok: true, external: outcome.external }
          : { username, ok: false, error: { code: outcome.code, message: outcome.message } },
      )
    }
    return c.json({ results })
  }

  const outcome = await grantGroupMemberOne(c.env, orgId, groupId, user.id, body.username, user, allowExternal)
  if (!outcome.ok) {
    return c.json({ error: outcome.message }, GROUP_GRANT_ERROR_STATUS[outcome.code] ?? 400)
  }
  return c.json({ userId: outcome.userId, username: outcome.username, external: outcome.external })
})

orgs.delete("/:orgId/groups/:groupId/members/:userId", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  const groupId = parseInt(c.req.param("groupId"), 10)
  const targetUserId = parseInt(c.req.param("userId"), 10)
  if (!Number.isFinite(orgId) || !Number.isFinite(groupId) || !Number.isFinite(targetUserId)) return c.json({ error: "invalid id" }, 400)
  const callerRole = await resolveTeamWriteRole(c, orgId)
  if (typeof callerRole !== "number") return callerRole
  if (!(await groupExistsInOrg(c.env, orgId, groupId))) return c.json({ error: "group not found" }, 404)
  await removeGroupMember(c.env, groupId, targetUserId)
  // AQU-2355 / AQU-2354: leaving a team removes exactly the lanes the team gave
  // (rows a direct grant wrote stay, at their own level).
  await removeTeamLaneAccess(c.env.AQUILLA_PG, await loadTeamProjectIds(c.env.AQUILLA_PG, groupId), [targetUserId], user.id)
  await auditMembershipChange(c.env, user, {
    action: "team.member.remove",
    where: { scope: "team", orgId, groupId },
    target: { id: targetUserId },
    roleBefore: null,
    roleAfter: null,
  })
  // AQU-2321 (AQU-346): leaving a team can close every project it opened.
  // Eject live sessions on each one nothing else still admits them to.
  await revokeLiveSessionsWhereLost(c.env, targetUserId, await teamProjectIds(c.env, groupId), (work) => deferBestEffort(c, work))
  return c.json({ removed: true })
})

// AQU-1352 P2 (spec §3.1, §3.4): set a member's team-scope role.
// Gate: org role >= maintainer, or the caller's own team role >= maintainer.
// Only Maintainer / Project Lead / Viewer / null (legacy) are valid, and the
// caller can neither grant above their own level nor edit someone above it.
const teamRoleBody = z.object({ roleLevel: z.number().int().nullable() })

orgs.patch("/:orgId/groups/:groupId/members/:userId", zValidator("json", teamRoleBody), async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  const groupId = parseInt(c.req.param("groupId"), 10)
  const targetUserId = parseInt(c.req.param("userId"), 10)
  if (!Number.isFinite(orgId) || !Number.isFinite(groupId) || !Number.isFinite(targetUserId)) return c.json({ error: "invalid id" }, 400)
  if (!(await groupExistsInOrg(c.env, orgId, groupId))) return c.json({ error: "group not found" }, 404)
  // AQU-1322: orgRole is the GENUINE org_members role. Admin power (700) is
  // used only when neither genuine role passes the gate and the admin is
  // elevated, so a genuine maintainer's caps stay at their own level.
  let orgRole = (await getOrgMemberRole(c.env, orgId, user.id)) ?? 0
  const teamRole = (await getTeamMemberRole(c.env, groupId, user.id)) ?? 0
  if (orgRole < ROLE.MAINTAINER && teamRole < ROLE.MAINTAINER) {
    if (!(await isPlatformAdminEmail(c.env, user.email))) {
      return c.json({ error: "org or team role >= maintainer required to change team roles" }, 403)
    }
    if (!(await hasActiveElevation(c))) {
      return c.json({ error: TEAM_ELEVATION_ERROR }, 403)
    }
    orgRole = 700
  }
  const callerLevel = Math.max(orgRole, teamRole)
  const { roleLevel } = c.req.valid("json")
  if (roleLevel != null && !TEAM_SCOPE_ROLES.includes(roleLevel)) {
    return c.json({ error: "team role must be maintainer, project lead, viewer, or none" }, 400)
  }
  // Authority from a TEAM role alone is strictly below-own-level: a team
  // maintainer may not mint or demote peers. Org maintainer+ keeps <= rights.
  const teamOnly = orgRole < ROLE.MAINTAINER
  const exceeds = (level: number) => (teamOnly ? level >= callerLevel : level > callerLevel)
  if (roleLevel != null && exceeds(roleLevel)) {
    return c.json({ error: teamOnly ? "cannot grant a team role at or above your own" : "cannot grant a team role above your own" }, 403)
  }
  const current = await getTeamMemberRole(c.env, groupId, targetUserId)
  if (current === undefined) return c.json({ error: "user is not on this team" }, 404)
  if (current != null && exceeds(current)) {
    return c.json({ error: "cannot change the team role of someone at or above you" }, 403)
  }
  await setTeamMemberRole(c.env, groupId, targetUserId, roleLevel)
  // AQU-1809: the team-scope role is part of the effective project role.
  // Rows this member already holds move to that level; their lanes do not.
  await relevelTeamMemberLaneGrants(c.env.AQUILLA_PG, groupId, targetUserId)
  await auditMembershipChange(c.env, user, {
    action: "team.member.role",
    where: { scope: "team", orgId, groupId },
    target: { id: targetUserId },
    roleBefore: current,
    roleAfter: roleLevel,
  })
  return c.json({ userId: targetUserId, teamRoleLevel: roleLevel })
})

// Strict role validation — only the seven canonical levels are accepted.
const orgMemberSingle = z.object({
  username: z.string().min(1),
  role: z
    .number()
    .int()
    .refine(isCanonicalRoleLevel, {
      message: `role must be one of ${ALL_ROLE_LEVELS.join(", ")}`,
    }),
})

// AQU-736: accept EITHER the legacy single-user body or a batch
// (`{ members: [{ username, role }, …] }`). The single-user shape is preserved
// exactly for existing callers; the batch shape powers multi-select add.
const orgMemberBatch = z.object({
  members: z.array(orgMemberSingle).min(1).max(100),
})
const orgMemberBody = z.union([orgMemberBatch, orgMemberSingle])

const ORG_GRANT_ERROR_STATUS: Record<string, 400 | 403 | 404> = {
  user_not_found: 404,
  self_grant: 400,
  self_grant_elevation: 403,
}

type OrgGrantOutcome =
  | { ok: true; userId: number; username: string; role: number }
  | { ok: false; username: string; code: string; message: string }

// [Pen test] Authorization & access control (2026-09-22): getEffectiveOrgRole
// folds the ADMIN_EMAILS allowlist in as an unconditional owner (700) on
// EVERY org, including ones the caller has never joined — correct for reads
// (support/oversight, see platform-admin-access.test.ts) but this org's
// member-management routes WRITE governance: POST added/upgraded an arbitrary
// target to real, persistent OWNER membership in any org on the platform, and
// DELETE could strip any org's real owners, with only a plain session cookie
// and no step-up check. A hijacked admin-email session (no MFA required here)
// could silently plant a durable backdoor owner in any org, invisible once
// the compromised session itself is revoked. The external Agent-API surface
// already excludes platform-admin from org-membership commands for exactly
// this reason (org-members-engine.ts: "confers no cross-tenant governance
// authority") — this closes the same gap on the browser-session path by
// requiring the same step-up elevation `/api/v2/admin/*` already demands,
// but ONLY on the platform-admin branch. A genuine owner (role_level >= 700
// in org_members) is unaffected — no elevation, no extra request.
async function requireGenuineOwnerOrElevatedAdmin(
  c: Context<AuthHonoEnv>,
  orgId: number,
): Promise<Response | null> {
  const role = await resolveOrgWriteRole(
    c,
    orgId,
    ROLE.OWNER,
    "only org owners can manage membership",
    "elevation required to manage membership on an org you do not belong to",
  )
  return typeof role === "number" ? null : role
}

// AQU-1322: the same rule for every other org governance write (teams, team
// members, team-to-project grants, invites). Admin power applies only while
// elevated. A genuine org_members role that meets `minRole` proceeds with that
// genuine role, and the handler's later caps (a grant above the caller's own
// level) use it instead of the admin's 700. Otherwise a platform admin needs
// an active elevation and then proceeds as 700; anyone else gets `deniedError`.
async function resolveOrgWriteRole(
  c: Context<AuthHonoEnv>,
  orgId: number,
  minRole: number,
  deniedError: string,
  elevationError: string,
): Promise<Response | number> {
  const user = c.get("user")
  const membership = (await getOrgMemberRole(c.env, orgId, user.id)) ?? 0
  if (membership >= minRole) return membership
  if (!(await isPlatformAdminEmail(c.env, user.email))) {
    return c.json({ error: deniedError }, 403)
  }
  if (!(await hasActiveElevation(c))) {
    return c.json({ error: elevationError }, 403)
  }
  return Math.max(membership, 700)
}

const TEAM_ELEVATION_ERROR = "elevation required to manage teams with platform-admin access"
const INVITE_ELEVATION_ERROR = "elevation required to manage invites with platform-admin access"

/** waitUntil only exists with a real ExecutionContext (prod); the test harness has none and the getter throws. */
function deferBestEffort(c: Context<AuthHonoEnv>, work: Promise<unknown>): void {
  try {
    c.executionCtx.waitUntil(work)
  } catch {
    void work
  }
}

const resolveTeamWriteRole = (c: Context<AuthHonoEnv>, orgId: number) =>
  resolveOrgWriteRole(c, orgId, ROLE.MAINTAINER, "org role >= maintainer required", TEAM_ELEVATION_ERROR)

/**
 * Evaluate + apply a single org-member grant. Checks are per target so a batch
 * never rolls the valid grants back on one bad entry. Owner-only is enforced by
 * the caller as a whole-request gate (matching the pre-batch behavior); there is
 * no role-cap or target-outranks check on this endpoint, so single-user callers
 * see exactly the same outcomes as before.
 *
 * A grant to the caller's own account is refused unless `selfDenial` answers
 * null: an elevated platform admin (services/elevation-gate.ts selfGrantRule).
 * It is only asked when the target is the caller.
 */
async function grantOrgMemberOne(
  env: Env,
  orgId: number,
  callerUserId: number,
  entry: { username: string; role: number },
  actor: AuthUser,
  selfDenial: () => Promise<SelfGrantDenial | null>,
): Promise<OrgGrantOutcome> {
  const { username, role } = entry
  const target = await lookupUserByUsername(env, username)
  if (!target) {
    return { ok: false, username, code: "user_not_found", message: "user not found" }
  }
  if (target.id === callerUserId) {
    const denial = await selfDenial()
    if (denial) return { ok: false, username, ...denial }
  }

  const roleBefore = await priorMembershipRole(env, actor, { scope: "org", orgId }, target.id)
  await env.AQUILLA_PG.prepare(
    `INSERT INTO org_members (org_id, user_id, role_level, granted_by)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(org_id, user_id) DO UPDATE SET
       role_level = excluded.role_level,
       granted_by = excluded.granted_by,
       granted_at = CURRENT_TIMESTAMP`,
  )
    .bind(orgId, target.id, role, callerUserId)
    .run()
  await auditMembershipChange(env, actor, {
    action: roleBefore === null ? "org.member.add" : "org.member.role",
    where: { scope: "org", orgId },
    target: { id: target.id, username: target.username },
    roleBefore,
    roleAfter: role,
  })

  return { ok: true, userId: target.id, username: target.username, role }
}

/** POST /api/v2/orgs/:orgId/members — owner-only add/update (single or batch). */
orgs.post(
  "/:orgId/members",
  zValidator("json", orgMemberBody),
  async (c) => {
    const user = c.get("user")
    const orgId = parseInt(c.req.param("orgId"), 10)
    if (!Number.isFinite(orgId)) return c.json({ error: "invalid orgId" }, 400)

    const denied = await requireGenuineOwnerOrElevatedAdmin(c, orgId)
    if (denied) return denied

    const body = c.req.valid("json")

    if ("members" in body) {
      const seen = new Set<string>()
      const entries = body.members.filter((m) => {
        const key = m.username.trim().toLowerCase()
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      const results: Array<
        { username: string; ok: true } | { username: string; ok: false; error: { code: string; message: string } }
      > = []
      for (const entry of entries) {
        const outcome = await grantOrgMemberOne(c.env, orgId, user.id, entry, user, () => selfGrantDenial(c))
        results.push(
          outcome.ok
            ? { username: entry.username, ok: true }
            : { username: entry.username, ok: false, error: { code: outcome.code, message: outcome.message } },
        )
      }
      return c.json({ results })
    }

    const outcome = await grantOrgMemberOne(c.env, orgId, user.id, body, user, () => selfGrantDenial(c))
    if (!outcome.ok) {
      return c.json({ error: outcome.message }, ORG_GRANT_ERROR_STATUS[outcome.code] ?? 400)
    }
    return c.json({
      userId: outcome.userId,
      username: outcome.username,
      role: { level: outcome.role, name: ROLE_NAMES[outcome.role] ?? "unknown" },
    })
  },
)

// ── Email-based organization invitations ──────────────────────────────────
//   POST   /:orgId/invites          owner mints a tokenized (optionally
//                                    email-bound) invite, best-effort email
//   GET    /:orgId/invites          owner lists active (unused + unexpired)
//   DELETE /:orgId/invites/:token   owner revokes an unused invite
//   POST   /accept-invite           invitee redeems → org_members grant
//
// Mirrors the project-invite flow (routes/projects.ts) but org-scoped. Granted
// role is capped below OWNER so an org can't be handed over via a leaked link.

interface OrgInviteRow {
  token: string
  org_id: number
  role_level: number
  created_by: number
  created_at: string
  expires_at: string | null
  used_by: number | null
  used_at: string | null
  email: string | null
}

const createOrgInviteBody = z.object({
  // Org-grantable levels only; OWNER (700) is never grantable via link.
  role: z.number().int().min(100).max(600).optional(),
  email: z.string().email().optional(),
  // null = no expiry; undefined = server default (30 days).
  expires_in_days: z.number().int().min(1).max(365).nullable().optional(),
})

const acceptOrgInviteBody = z.object({ token: z.string().min(8) })

orgs.post("/:orgId/invites", zValidator("json", createOrgInviteBody), async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  if (!Number.isFinite(orgId)) return c.json({ error: "invalid orgId" }, 400)

  const callerRole = await resolveOrgWriteRole(
    c,
    orgId,
    ROLE.OWNER,
    "only org owners can invite members",
    INVITE_ELEVATION_ERROR,
  )
  if (typeof callerRole !== "number") return callerRole

  const { role, email, expires_in_days } = c.req.valid("json")
  let grantedRole = role ?? ROLE.CONTRIBUTOR
  if (grantedRole >= ROLE.OWNER) grantedRole = ROLE.MAINTAINER
  if (grantedRole < ROLE.VIEWER) grantedRole = ROLE.VIEWER

  const token = crypto.randomUUID().replace(/-/g, "")
  const expiresAt =
    expires_in_days === null
      ? null
      : new Date(
          Date.now() + (expires_in_days !== undefined ? expires_in_days : 30) * 24 * 60 * 60 * 1000,
        ).toISOString()

  try {
    await c.env.AQUILLA_PG.prepare(
      `INSERT INTO org_invites
         (token, org_id, role_level, created_by, expires_at, email)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(token, orgId, grantedRole, user.id, expiresAt, email ?? null)
      .run()
  } catch (err) {
    console.error("[org-invites] create failed:", err)
    return c.json({ error: "Failed to create invite" }, 500)
  }
  await auditMembershipChange(c.env, user, {
    action: "org.invite.create",
    where: { scope: "org", orgId },
    roleBefore: null,
    roleAfter: grantedRole,
    email: email ?? null,
  })

  if (email) {
    const baseUrl = c.env.BASE_URL || "https://aquilla.app"
    const joinUrl = `${baseUrl}/join-org/${token}`
    const org = await c.env.AQUILLA_PG.prepare(
      "SELECT name FROM organizations WHERE id = ?",
    )
      .bind(orgId)
      .first<{ name: string | null }>()
    const emailPromise = sendOrgInviteEmail(
      c.env,
      email,
      joinUrl,
      org?.name ?? "an organization",
      { invitedBy: user.username },
    ).catch((err) => console.warn("[org-invites] invite email failed:", err))
    try {
      c.executionCtx.waitUntil(emailPromise)
    } catch {
      void emailPromise
    }
  }

  return c.json({
    token,
    orgId,
    role: { level: grantedRole, name: ROLE_NAMES[grantedRole] ?? "unknown" },
    expiresAt,
    ...(email ? { email } : {}),
  })
})

orgs.get("/:orgId/invites", async (c) => {
  const orgId = parseInt(c.req.param("orgId"), 10)
  if (!Number.isFinite(orgId)) return c.json({ error: "invalid orgId" }, 400)

  const callerRole = await resolveOrgWriteRole(
    c,
    orgId,
    ROLE.OWNER,
    "only org owners can view invites",
    INVITE_ELEVATION_ERROR,
  )
  if (typeof callerRole !== "number") return callerRole

  const rows = await c.env.AQUILLA_PG.prepare(
    `SELECT token, role_level, created_at, expires_at, email
     FROM org_invites
     WHERE org_id = ?
       AND used_at IS NULL
       AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
     ORDER BY created_at DESC`,
  )
    .bind(orgId)
    .all<{
      token: string
      role_level: number
      created_at: string
      expires_at: string | null
      email: string | null
    }>()

  return c.json({
    invites: (rows.results ?? []).map((r) => ({
      token: r.token,
      role: { level: r.role_level, name: ROLE_NAMES[r.role_level] ?? "unknown" },
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      email: r.email ?? null,
    })),
  })
})

orgs.delete("/:orgId/invites/:token", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  if (!Number.isFinite(orgId)) return c.json({ error: "invalid orgId" }, 400)

  const callerRole = await resolveOrgWriteRole(
    c,
    orgId,
    ROLE.OWNER,
    "only org owners can revoke invites",
    INVITE_ELEVATION_ERROR,
  )
  if (typeof callerRole !== "number") return callerRole

  // The People list names an invite by its ref, not its token (services/invite-ref.ts).
  const pending = await c.env.AQUILLA_PG.prepare(
    "SELECT token FROM org_invites WHERE org_id = ? AND used_at IS NULL",
  )
    .bind(orgId)
    .all<{ token: string }>()
  const token = await resolveInviteToken(
    (pending.results ?? []).map((r) => r.token),
    c.req.param("token"),
  )
  // Nothing pending by that name: say so, so a cancel that removed nothing is not reported as done.
  if (!token) return c.json({ ok: true, removed: false })

  const invite = await isAdminActor(c.env, user)
    ? await c.env.AQUILLA_PG.prepare(
        "SELECT role_level, email FROM org_invites WHERE token = ? AND org_id = ? AND used_at IS NULL",
      )
        .bind(token, orgId)
        .first<{ role_level: number; email: string | null }>()
    : null
  const result = await c.env.AQUILLA_PG.prepare(
    `DELETE FROM org_invites WHERE token = ? AND org_id = ? AND used_at IS NULL`,
  )
    .bind(token, orgId)
    .run()
  const changes = result.meta?.changes
  const removed = typeof changes === "number" ? changes > 0 : true
  if (removed && invite) {
    await auditMembershipChange(c.env, user, {
      action: "org.invite.revoke",
      where: { scope: "org", orgId },
      roleBefore: Number(invite.role_level),
      roleAfter: null,
      email: invite.email,
    })
  }
  return c.json({ ok: true, removed })
})

orgs.post("/accept-invite", zValidator("json", acceptOrgInviteBody), async (c) => {
  const user = c.get("user")
  const { token } = c.req.valid("json")

  const invite = await c.env.AQUILLA_PG.prepare(
    `SELECT token, org_id, role_level, created_by, created_at,
            expires_at, used_by, used_at, email
     FROM org_invites WHERE token = ?`,
  )
    .bind(token)
    .first<OrgInviteRow>()
  if (!invite) return c.json({ error: "Invite not found" }, 404)
  if (invite.expires_at && new Date(invite.expires_at) < new Date()) {
    return c.json({ error: "Invite expired" }, 410)
  }
  if (invite.used_at && invite.used_by !== user.id) {
    return c.json({ error: "Invite already used" }, 410)
  }
  // Email-bound invites: the redeemer's account email must match (case-insensitive).
  if (invite.email && invite.email.toLowerCase() !== user.email.toLowerCase()) {
    return c.json(
      { error: "This invite was sent to a different email address." },
      403,
    )
  }
  // AQU-1579: the match above is only a string compare. Refuse before the
  // invite is claimed so an unverified account cannot spend it.
  const unverified = await emailBoundInviteUnverified(
    c.env.AQUILLA_PG,
    user.id,
    invite.email,
  )
  if (unverified) return c.json(unverified, 403)

  const org = await c.env.AQUILLA_PG.prepare(
    "SELECT id, name FROM organizations WHERE id = ?",
  )
    .bind(invite.org_id)
    .first<{ id: number; name: string | null }>()
  if (!org) return c.json({ error: "Organization not found" }, 404)

  const existing = await c.env.AQUILLA_PG.prepare(
    "SELECT role_level FROM org_members WHERE org_id = ? AND user_id = ?",
  )
    .bind(invite.org_id, user.id)
    .first<{ role_level: number }>()
  // [Pen test 2026-10-06] Same-user re-redeem is idempotent-while-member only
  // (mirrors AQU-347 for projects): a removed member's old link is dead and a
  // demoted member's role is not restored.
  if (invite.used_at && invite.used_by === user.id && !existing) {
    return c.json({ error: "Invite already used" }, 410)
  }
  const finalRole = existing
    ? invite.used_at
      ? existing.role_level
      : Math.max(existing.role_level, invite.role_level)
    : invite.role_level

  try {
    // [Pen test 2026-09-29] Claim the single-use invite (CAS) BEFORE granting
    // membership so concurrent redeemers can't both be admitted.
    if (!invite.used_at) {
      const claim = await c.env.AQUILLA_PG.prepare(
        `UPDATE org_invites SET used_by = ?, used_at = CURRENT_TIMESTAMP
         WHERE token = ? AND used_at IS NULL`,
      )
        .bind(user.id, token)
        .run()
      if (claim.meta.changes === 0) {
        return c.json({ error: "Invite already used" }, 410)
      }
    }
    await c.env.AQUILLA_PG.prepare(
      `INSERT INTO org_members (org_id, user_id, role_level, granted_by)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(org_id, user_id) DO UPDATE SET
         role_level = excluded.role_level,
         granted_by = excluded.granted_by,
         granted_at = CURRENT_TIMESTAMP`,
    )
      .bind(invite.org_id, user.id, finalRole, invite.created_by)
      .run()
  } catch (err) {
    console.error("[org-invites] accept failed:", err)
    return c.json({ error: "Failed to accept invite" }, 500)
  }

  return c.json({
    orgId: invite.org_id,
    orgName: org.name,
    role: { level: finalRole, name: ROLE_NAMES[finalRole] ?? "unknown" },
  })
})

/**
 * DELETE /api/v2/orgs/:orgId/members/me — leave the organization (AQU-1993).
 *
 * Self-service, so it carries none of the gates the owner-only moderation
 * route below does: no owner role, no admin step-up elevation. The only
 * access given up is the caller's own.
 *
 * Registered BEFORE `/:orgId/members/:userId` so that path cannot capture
 * "me" as a userId (it would parseInt to NaN and 400).
 *
 * Two refusals:
 *   - the caller is the org's last owner — nobody would be left who can
 *     administer it, so transfer ownership (or delete the org) first;
 *   - the org is the caller's own personal workspace — it exists to hold
 *     their own work, so DELETE /orgs/:orgId is the operation they want.
 *
 * Mirrors the owner-removal cascade exactly: the org_members row plus the
 * caller's team rows in this org. Direct project_members rows in the org's
 * projects are deliberately NOT touched — an individually shared project
 * survives losing org-wide access (the same rule RemoveOrgMemberDialog
 * states), and the caller can now leave each of those projects themselves
 * via DELETE /projects/:projectId/members/me.
 */
orgs.delete("/:orgId/members/me", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  if (!Number.isFinite(orgId)) return c.json({ error: "invalid orgId" }, 400)

  const role = await getOrgMemberRole(c.env, orgId, user.id)
  if (role == null) {
    return c.json({ error: "not a member of this organization" }, 404)
  }

  // Strictly billing_scope 'personal', NOT findPersonalOrg's legacy NULL
  // fallback: a legacy team org also has a NULL scope, and its owner must get
  // the last-owner / transfer-ownership answer rather than being told their
  // team is a personal workspace.
  const personal = await c.env.AQUILLA_PG.prepare(
    `SELECT 1 AS present FROM organizations
      WHERE id = ? AND owner_user_id = ? AND billing_scope = 'personal'`,
  )
    .bind(orgId, user.id)
    .first<{ present: number }>()
  if (personal) {
    return c.json(
      {
        error: "cannot_leave_personal_org",
        message: "This is your personal workspace. Delete it instead of leaving it.",
      },
      409,
    )
  }

  if (role >= ROLE.OWNER) {
    const anotherOwner = await c.env.AQUILLA_PG.prepare(
      `SELECT 1 AS present FROM org_members
        WHERE org_id = ? AND user_id <> ? AND role_level >= ?
        LIMIT 1`,
    )
      .bind(orgId, user.id, ROLE.OWNER)
      .first<{ present: number }>()
    if (!anotherOwner) {
      return c.json(
        {
          error: "last_owner",
          message:
            "You are the only owner of this organization. Make someone else an owner, or delete the organization, before you leave.",
        },
        409,
      )
    }
  }

  const leftTeamProjects = await orgTeamProjectsOf(c.env, orgId, user.id)
  await c.env.AQUILLA_PG.batch([
    c.env.AQUILLA_PG.prepare("DELETE FROM org_members WHERE org_id = ? AND user_id = ?").bind(orgId, user.id),
    c.env.AQUILLA_PG.prepare(
      `DELETE FROM group_members WHERE user_id = ? AND group_id IN (SELECT id FROM groups WHERE org_id = ?)`,
    ).bind(user.id, orgId),
  ])
  await removeTeamLaneAccess(c.env.AQUILLA_PG, leftTeamProjects, [user.id], user.id)
  await auditMembershipChange(c.env, user, {
    action: "org.member.remove",
    where: { scope: "org", orgId },
    target: { id: user.id, username: user.username },
    roleBefore: role,
    roleAfter: null,
  })

  return c.json({ left: true })
})

/** DELETE /api/v2/orgs/:orgId/members/:userId — owner-only. */
orgs.delete("/:orgId/members/:userId", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  const targetUserId = parseInt(c.req.param("userId"), 10)
  if (!Number.isFinite(orgId) || !Number.isFinite(targetUserId)) {
    return c.json({ error: "invalid id" }, 400)
  }

  const denied = await requireGenuineOwnerOrElevatedAdmin(c, orgId)
  if (denied) return denied
  if (targetUserId === user.id) {
    return c.json({ error: "owner cannot remove self" }, 400)
  }

  const roleBefore = await priorMembershipRole(c.env, user, { scope: "org", orgId }, targetUserId)
  const grantedProjects = await c.env.AQUILLA_PG.prepare(
    `SELECT p.id AS id
       FROM project_members pm
       JOIN projects p ON p.id = pm.project_id
      WHERE pm.user_id = ? AND p.org_id = ?`,
  )
    .bind(targetUserId, orgId)
    .all<{ id: string }>()
  const targetUser = await c.env.AQUILLA_PG.prepare("SELECT username FROM users WHERE id = ?")
    .bind(targetUserId)
    .first<{ username: string }>()
  // A direct Owner row is the project's owner. An org Owner does not substitute
  // for one, so this removal stops while the person is the only one left.
  const soleOwnerProjects = await soleDirectOwnerProjectsInOrg(
    c.env.AQUILLA_PG,
    orgId,
    targetUserId,
  )
  if (soleOwnerProjects.length > 0) {
    return c.json(
      {
        error: "last_owner",
        message: LAST_PROJECT_OWNER_MESSAGE,
        projects: soleOwnerProjects,
      },
      409,
    )
  }
  // AQU-2355: read the projects their teams reach before the memberships go.
  const removedTeamProjects = await orgTeamProjectsOf(c.env, orgId, targetUserId)
  // AQU-2321: read what this membership (and the teams it takes) opens before
  // the delete. The direct-grant projects above are notified below on their
  // own, so they are left out here to send each project one notice.
  const directProjectIds = new Set((grantedProjects.results ?? []).map((p) => p.id))
  const reached = (await orgReachProjectIds(c.env, orgId, targetUserId)).filter(
    (id) => !directProjectIds.has(id),
  )
  // AQU-2357: a direct project grant is not a way back in after the org
  // removes someone. Lane and scope rows go with it (AQU-1818).
  await c.env.AQUILLA_PG.batch([
    c.env.AQUILLA_PG.prepare("DELETE FROM org_members WHERE org_id = ? AND user_id = ?").bind(orgId, targetUserId),
    c.env.AQUILLA_PG.prepare(
      `DELETE FROM group_members WHERE user_id = ? AND group_id IN (SELECT id FROM groups WHERE org_id = ?)`,
    ).bind(targetUserId, orgId),
    c.env.AQUILLA_PG.prepare(
      `DELETE FROM project_member_lane_roles
        WHERE user_id = ? AND project_id IN (SELECT id FROM projects WHERE org_id = ?)`,
    ).bind(targetUserId, orgId),
    c.env.AQUILLA_PG.prepare(
      `DELETE FROM project_member_scopes
        WHERE user_id = ? AND project_id IN (SELECT id FROM projects WHERE org_id = ?)`,
    ).bind(targetUserId, orgId),
    c.env.AQUILLA_PG.prepare(
      `DELETE FROM project_members
        WHERE user_id = ? AND project_id IN (SELECT id FROM projects WHERE org_id = ?)`,
    ).bind(targetUserId, orgId),
  ])
  // AQU-2355: the batch above cleared this org's projects. This takes the
  // team-given rows on any project those teams reach outside it.
  await removeTeamLaneAccess(c.env.AQUILLA_PG, removedTeamProjects, [targetUserId], user.id)
  for (const project of grantedProjects.results ?? []) {
    const notifyPromise = notifySyncWorkerOfMemberRemoval(c.env, project.id, {
      userId: targetUserId,
      username: targetUser?.username,
    })
    try {
      c.executionCtx.waitUntil(notifyPromise)
    } catch {
      void notifyPromise
    }
  }
  await auditMembershipChange(c.env, user, {
    action: "org.member.remove",
    where: { scope: "org", orgId },
    target: { id: targetUserId },
    roleBefore,
    roleAfter: null,
  })
  // AQU-2321 (AQU-346): an org removal (and the team rows it takes with it)
  // can close many projects at once; eject live sessions on each lost one.
  await revokeLiveSessionsWhereLost(c.env, targetUserId, reached, (work) => deferBestEffort(c, work))

  return c.json({ removed: true })
})

/**
 * GET /api/v2/orgs/:orgId/members/:userId/projects
 *
 * For the "remove from org" confirmation: list the projects in this org
 * where the given user has a direct project_members row. Owner-only.
 */
orgs.get("/:orgId/members/:userId/projects", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  const targetUserId = parseInt(c.req.param("userId"), 10)
  if (!Number.isFinite(orgId) || !Number.isFinite(targetUserId)) {
    return c.json({ error: "invalid id" }, 400)
  }
  const callerRole = await getEffectiveOrgRole(c.env, orgId, user)
  if (callerRole == null || callerRole < 700) {
    return c.json({ error: "only org owners can list memberships" }, 403)
  }

  const rows = await listUserDirectMembershipsInOrg(c.env, orgId, targetUserId)
  return c.json({
    projects: rows.map((r) => ({
      id: r.projectId,
      name: r.projectName,
      role: { level: r.roleLevel, name: ROLE_NAMES[r.roleLevel] ?? "unknown" },
    })),
  })
})

/**
 * GET /api/v2/orgs/:orgId/project-invites
 *
 * List unredeemed, unexpired project_invites for projects in this org.
 * Owner-only — the listing exposes invite tokens, which are bearer
 * credentials. Used by the Roster's "Pending invitations" section.
 *
 * Deliberately a distinct path from GET /:orgId/invites (org_invites,
 * above) — those two routes used to collide on the same path/method, which
 * silently shadowed this handler and left the Roster rendering org_invites
 * rows (no createdBy) as if they were project_invites rows.
 */
orgs.get("/:orgId/project-invites", async (c) => {
  const orgId = parseInt(c.req.param("orgId"), 10)
  if (!Number.isFinite(orgId)) return c.json({ error: "invalid orgId" }, 400)

  const callerRole = await resolveOrgWriteRole(
    c,
    orgId,
    700,
    "only org owners can list pending invites",
    INVITE_ELEVATION_ERROR,
  )
  if (typeof callerRole !== "number") return callerRole

  const invites = await listPendingInvitesInOrg(c.env, orgId)
  return c.json({
    invites: invites.map((inv) => ({
      token: inv.token,
      projectId: inv.projectId,
      projectName: inv.projectName,
      role: {
        level: inv.roleLevel,
        name: ROLE_NAMES[inv.roleLevel] ?? "unknown",
      },
      createdBy: { userId: inv.createdByUserId, username: inv.createdByUsername },
      createdAt: inv.createdAt,
      expiresAt: inv.expiresAt,
      email: inv.email,
    })),
  })
})

const attachBody = z.object({
  projectId: z.string().min(1),
  roleLevel: z.number().int(),
  laneIds: z.array(z.string()).optional(),
})
const roleBody = z.object({
  roleLevel: z.number().int().optional(),
  laneIds: z.array(z.string()).optional(),
})

orgs.post("/:orgId/groups/:groupId/projects", zValidator("json", attachBody), async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  const groupId = parseInt(c.req.param("groupId"), 10)
  if (!Number.isFinite(orgId) || !Number.isFinite(groupId)) return c.json({ error: "invalid id" }, 400)
  const callerRole = await resolveTeamWriteRole(c, orgId)
  if (typeof callerRole !== "number") return callerRole
  if (!(await groupExistsInOrg(c.env, orgId, groupId))) return c.json({ error: "group not found" }, 404)
  const { projectId, roleLevel, laneIds } = c.req.valid("json")
  if (!isCanonicalRoleLevel(roleLevel) || roleLevel > callerRole) return c.json({ error: "invalid or too-high role level" }, 403)
  const selection = await resolveTeamLaneSelection(c.env.AQUILLA_PG, projectId, laneIds)
  if (!selection.ok) return c.json({ error: selection.error }, 400)
  const result = await attachGroupProject(c.env, orgId, groupId, projectId, roleLevel, user.id)
  if (result === "no-project") return c.json({ error: "project not found" }, 404)
  if (result === "cross-org") return c.json({ error: "project is not in this org" }, 409)
  // AQU-1813 / AQU-2355: the attachment lists its lanes. Omitting the list
  // means every current lane; a lane created later is not added.
  await saveTeamLaneSelection(c.env.AQUILLA_PG, groupId, projectId, selection.selection)
  await applyTeamRosterLaneChecks(c.env.AQUILLA_PG, groupId, projectId, user.id)
  await auditMembershipChange(c.env, user, {
    action: "team.project.attach",
    where: { scope: "team", orgId, groupId },
    projectId,
    roleBefore: null,
    roleAfter: roleLevel,
  })
  return c.json({ projectId, roleLevel })
})

orgs.patch("/:orgId/groups/:groupId/projects/:projectId", zValidator("json", roleBody), async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  const groupId = parseInt(c.req.param("groupId"), 10)
  const projectId = c.req.param("projectId")
  if (!Number.isFinite(orgId) || !Number.isFinite(groupId)) return c.json({ error: "invalid id" }, 400)
  const callerRole = await resolveTeamWriteRole(c, orgId)
  if (typeof callerRole !== "number") return callerRole
  if (!(await groupExistsInOrg(c.env, orgId, groupId))) return c.json({ error: "group not found" }, 404)
  const { roleLevel, laneIds } = c.req.valid("json")
  if (roleLevel == null && laneIds == null) return c.json({ error: "roleLevel or laneIds required" }, 400)
  if (roleLevel != null && (!isCanonicalRoleLevel(roleLevel) || roleLevel > callerRole)) {
    return c.json({ error: "invalid or too-high role level" }, 403)
  }
  if (roleLevel != null) {
    const ok = await updateGroupProjectRole(c.env, groupId, projectId, roleLevel)
    if (!ok) return c.json({ error: "attachment not found" }, 404)
    // The role change re-levels the grants the members already hold. It does
    // not change which lanes are checked.
    await applyTeamProjectLaneGrants(c.env.AQUILLA_PG, groupId, projectId, user.id)
    await auditMembershipChange(c.env, user, {
      action: "team.project.role",
      where: { scope: "team", orgId, groupId },
      projectId,
      roleBefore: null,
      roleAfter: roleLevel,
    })
  } else if (!(await groupProjectAttached(c.env, groupId, projectId))) {
    return c.json({ error: "attachment not found" }, 404)
  }
  if (laneIds != null) {
    const selection = await resolveTeamLaneSelection(c.env.AQUILLA_PG, projectId, laneIds)
    if (!selection.ok) return c.json({ error: selection.error }, 400)
    await saveTeamLaneSelection(c.env.AQUILLA_PG, groupId, projectId, selection.selection)
    await applyTeamRosterLaneChecks(c.env.AQUILLA_PG, groupId, projectId, user.id)
  }
  return c.json({ projectId, ...(roleLevel != null ? { roleLevel } : {}), ...(laneIds != null ? { laneIds } : {}) })
})

async function groupProjectAttached(env: Env, groupId: number, projectId: string): Promise<boolean> {
  const row = await env.AQUILLA_PG.prepare(
    "SELECT 1 AS ok FROM group_project_grants WHERE group_id = ? AND project_id = ?",
  )
    .bind(groupId, projectId)
    .first<{ ok: number }>()
  return row != null
}

orgs.delete("/:orgId/groups/:groupId/projects/:projectId", async (c) => {
  const user = c.get("user")
  const orgId = parseInt(c.req.param("orgId"), 10)
  const groupId = parseInt(c.req.param("groupId"), 10)
  const projectId = c.req.param("projectId")
  if (!Number.isFinite(orgId) || !Number.isFinite(groupId)) return c.json({ error: "invalid id" }, 400)
  const callerRole = await resolveTeamWriteRole(c, orgId)
  if (typeof callerRole !== "number") return callerRole
  if (!(await groupExistsInOrg(c.env, orgId, groupId))) return c.json({ error: "group not found" }, 404)
  const members = await c.env.AQUILLA_PG.prepare(
    "SELECT user_id FROM group_members WHERE group_id = ?",
  )
    .bind(groupId)
    .all<{ user_id: number }>()
  await detachGroupProject(c.env, groupId, projectId)
  for (const row of members.results ?? []) {
    await reconcileMemberProjectLanes(c.env.AQUILLA_PG, projectId, Number(row.user_id), user.id)
  }
  await auditMembershipChange(c.env, user, {
    action: "team.project.detach",
    where: { scope: "team", orgId, groupId },
    projectId,
    roleBefore: null,
    roleAfter: null,
  })
  return c.json({ removed: true })
})

/** AQU-2355: the people on a team, read before the team is deleted. */
async function teamMemberIds(env: Env, groupId: number): Promise<number[]> {
  const { results } = await env.AQUILLA_PG.prepare("SELECT user_id FROM group_members WHERE group_id = ?")
    .bind(groupId)
    .all<{ user_id: number | string }>()
  return (results ?? []).map((row) => Number(row.user_id))
}

/** AQU-2355: the projects a person reaches through this org's teams, read before they leave them. */
async function orgTeamProjectsOf(env: Env, orgId: number, userId: number): Promise<string[]> {
  const { results } = await env.AQUILLA_PG.prepare(
    `SELECT DISTINCT gpg.project_id
       FROM group_members gm
       JOIN groups g ON g.id = gm.group_id AND g.org_id = ?
       JOIN group_project_grants gpg ON gpg.group_id = gm.group_id
      WHERE gm.user_id = ?`,
  )
    .bind(orgId, userId)
    .all<{ project_id: string }>()
  return (results ?? []).map((row) => row.project_id)
}

export default orgs
