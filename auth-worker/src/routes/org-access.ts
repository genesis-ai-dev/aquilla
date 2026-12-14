/**
 * AQU-1352 (spec §3.6, AQU-1072): GET /api/v2/orgs/:orgId/access — the
 * "People & access" page. Two projections of the same access_grants rows:
 *   tree   — places the viewer can see, each with direct grants and the
 *            ancestor grants that resolve there (AQU-2318);
 *   people — one row per member, guest, or pending invite the viewer may
 *            see, with every grant inside those places (AQU-2319).
 * Viewer filtering reuses services/access-payload.ts (ViewerScope/visibleTo,
 * spec §3.8 rule 4) so this page and the member inspector cannot disagree.
 */

import { Hono } from "hono"
import { zValidator } from "@hono/zod-validator"
import { z } from "zod"
import { authMiddleware, type AuthHonoEnv } from "../middleware/auth"
import {
  ViewerScope,
  nameGranters,
  toNamedGrant,
  type NamedGrant,
  type NamedGrantRow,
  type ScopeRef,
} from "../services/access-payload"
import {
  assembleAccessTree,
  loadPlaceExtras,
  redactUnseenPlaces,
  type AccessTreeNode,
  type DirectGrantee,
  type PlaceExtras,
  type PlaceGrant,
} from "../services/org-access-places"
import { assembleOrgPeople, type OrgAccessPerson } from "../services/org-access-people"
import { buildLaneShape } from "../services/lane-shape"
import { grantableMap, previewGrant, type GrantTarget } from "../services/grant-preview"
import { loadGrantTarget, loadGrantWorld, loadNamedTarget, withLaneView } from "../services/grant-preview-load"
import { removalCheck, type PlaceGrantability } from "../../../src/lib/access/grant-rules"
import { hasActiveElevation, isPlatformAdminEmail } from "../middleware/platform-admin"
import { getOrgMemberRole } from "../services/org-permissions"
import type { ResolvedRole } from "../services/project-permissions"
import { previewRemoval, type GrantRef, type RemovalPreview } from "../services/removal-preview"
import { INVITE_MIN_ROLE, ROLE, type Env } from "../types"

export type { AccessTreeNode, DirectGrantee, OrgAccessPerson }
export interface OrgAccessPayload {
  tree: AccessTreeNode[]
  people: OrgAccessPerson[]
  /** AQU-2320: per place (`type:id`), may this viewer give access there, and up to which role. */
  grantable: Record<string, PlaceGrantability>
  /**
   * The viewer's own account, sent only to a viewer who may name themself in a
   * grant: a platform admin (services/elevation-gate.ts selfGrantRule; the
   * write still asks for the admin code). The pickers offer it even when they
   * hold nothing in this org. Absent: a grant to yourself is refused
   * everywhere but a team, and the pickers leave your own account out.
   */
  self?: { userId: string; username: string; email: string | null }
}

type Row = NamedGrantRow & { user_id: number | string; user_name: string; user_email: string | null }

async function loadOrgGrants(env: Env, orgId: number): Promise<(PlaceGrant & NamedGrant)[]> {
  // Keep the grant lookup correlated to each scope. Without the OFFSET 0
  // boundary Postgres can flatten the view and scan unrelated project grants.
  const { results } = await env.AQUILLA_PG.prepare(
    `WITH scopes AS (
       SELECT 'org' AS kind, id::text AS id, id AS org_id, NULL::text AS project_name
         FROM organizations WHERE id = ?
       UNION ALL
       SELECT 'team', id::text, org_id, NULL FROM groups WHERE org_id = ?
       UNION ALL
       SELECT 'project', id, org_id, name FROM projects WHERE org_id = ? AND archived_at IS NULL
     )
     SELECT g.*, s.org_id, o.name AS org_name, s.project_name,
            t.id AS team_id, t.name AS team_name, u.username AS user_name, u.email AS user_email
       FROM scopes s
       JOIN LATERAL (
         SELECT * FROM access_grants WHERE scope_type = s.kind AND scope_id = s.id OFFSET 0
       ) g ON TRUE
       JOIN users u ON u.id = g.user_id
       JOIN organizations o ON o.id = s.org_id
       LEFT JOIN groups t ON t.id = COALESCE(g.via_team_id,
         CASE WHEN g.scope_type = 'team' THEN g.scope_id::bigint END)`,
  )
    .bind(orgId, orgId, orgId)
    .all<Row>()
  return (results ?? []).map((r) => ({
    ...toNamedGrant(r),
    userId: String(r.user_id),
    userName: r.user_name,
    email: r.user_email,
  }))
}

/**
 * Pending invites appear only where the viewer could list them anyway, through
 * the same gates as GET /orgs/:id/invites (owner) and GET /projects/:id/invites
 * (Project lead). Platform-admin power counts only while elevated, as there.
 * Seeing a roster is not enough: the roster floor can sit far below these.
 */
async function keepListableInvites(
  env: Env,
  vs: ViewerScope,
  orgId: number,
  isElevated: () => Promise<boolean>,
  extras: PlaceExtras,
  roles: ReadonlyMap<string, ResolvedRole | null>,
): Promise<void> {
  if (extras.orgInvites.length > 0) {
    const membership = (await getOrgMemberRole(env, orgId, vs.viewer.id)) ?? 0
    const ownsOrg = membership >= ROLE.OWNER
      || ((await isPlatformAdminEmail(env, vs.viewer.email)) && (await isElevated()))
    if (!ownsOrg) extras.orgInvites = []
  }
  for (const projectId of [...extras.projectInvites.keys()]) {
    const role = roles.get(projectId)
    const leads = role != null && role.level >= INVITE_MIN_ROLE
      && (role.source !== "platform" || (await isElevated()))
    if (!leads) extras.projectInvites.delete(projectId)
  }
}

export async function buildOrgAccess(
  env: Env,
  vs: ViewerScope,
  orgId: number,
  isElevated: () => Promise<boolean>,
): Promise<{ ok: true; payload: OrgAccessPayload } | { ok: false; status: 403; error: string }> {
  const org = await env.AQUILLA_PG.prepare("SELECT id, name FROM organizations WHERE id = ?")
    .bind(orgId).first<{ id: number; name: string }>()
  // Same 403 as "exists but not visible" so org ids cannot be enumerated.
  if (!org) return { ok: false, status: 403, error: "no access to this roster" }

  const [teamsRes, projectsRes, grants, membersRes] = await Promise.all([
    env.AQUILLA_PG.prepare("SELECT id, name FROM groups WHERE org_id = ? ORDER BY name")
      .bind(orgId).all<{ id: number | string; name: string }>(),
    env.AQUILLA_PG.prepare("SELECT id, name FROM projects WHERE org_id = ? AND archived_at IS NULL ORDER BY name")
      .bind(orgId).all<{ id: string; name: string }>(),
    loadOrgGrants(env, orgId),
    env.AQUILLA_PG.prepare("SELECT user_id, last_active_at FROM org_members WHERE org_id = ?")
      .bind(orgId).all<{ user_id: number | string; last_active_at: string | Date | null }>(),
  ])

  const [seesOrg, roles] = await Promise.all([
    vs.canSeeOrg(orgId),
    vs.preloadOrgProjects(orgId, projectsRes.results.map((project) => project.id)),
  ])
  const visibleProjects = new Set<string>()
  for (const p of projectsRes.results ?? []) {
    if (await vs.canSeeProject(p.id, orgId)) visibleProjects.add(p.id)
  }
  if (!seesOrg && visibleProjects.size === 0) return { ok: false, status: 403, error: "no access to this roster" }

  const extras = await loadPlaceExtras(env, orgId, String(vs.viewer.id))
  await keepListableInvites(env, vs, orgId, isElevated, extras, roles)
  const visible = grants.filter(g => g.scopeType === "project" ? visibleProjects.has(g.scopeId) : seesOrg)
  // A team the viewer belongs to is a place they can see even without the org
  // roster. Its own grants stay; every other team stays out of the payload.
  const treeGrants = [...visible]
  if (!seesOrg) {
    for (const g of grants) {
      if (g.scopeType === "team" && extras.viewerTeamIds.has(g.scopeId)) treeGrants.push(g)
    }
  }

  const viewerProjectRole = new Map<string, number | null>()
  for (const id of visibleProjects) viewerProjectRole.set(id, await vs.projectRole(id))
  const memberIds = new Set<string>()
  const lastActiveAt = new Map<string, string | null>()
  for (const row of membersRes.results ?? []) {
    const id = String(row.user_id)
    memberIds.add(id)
    lastActiveAt.set(id, isoTimestamp(row.last_active_at))
  }
  // AQU-2322: read off every row in the org, before viewer filtering, so who
  // counts as lane-granted does not depend on who is looking.
  const laneShape = buildLaneShape({ grants, laneGrants: extras.laneGrants, lanes: extras.lanes })
  const { tree, visibleTeamIds } = assembleAccessTree({
    org: { type: "org", id: String(org.id), name: org.name },
    seesOrg,
    viewerId: String(vs.viewer.id),
    visibleProjectIds: visibleProjects,
    viewerProjectRole,
    wallFlag: env.LANE_READ_WALL,
    grants: treeGrants,
    teams: (teamsRes.results ?? []).map((t) => ({ id: String(t.id), name: t.name })),
    projects: projectsRes.results ?? [],
    memberIds,
    extras,
    laneShape,
  })

  // treeGrants is `visible` plus team-scope rows on a team this viewer can see.
  // People outside those places are not added.
  const list = assembleOrgPeople({
    grants: treeGrants,
    memberIds,
    lastActiveAt,
    org: { type: "org", id: String(org.id), name: org.name },
    tree,
    extras,
    laneShape,
  })
  // The org, and any team this viewer is not on, lose their names. A team they
  // can see keeps its name — hiding that too would contradict the tree.
  for (const entry of list.flatMap((p) => p.grants)) {
    entry.scopePath = redactUnseenPlaces(entry.scopePath, seesOrg, visibleTeamIds)
    if (entry.origin.from) entry.origin = { ...entry.origin, from: redactUnseenPlaces(entry.origin.from, seesOrg, visibleTeamIds) }
  }
  await nameGranters(env, list.flatMap((p) => p.grants))
  const grantable = grantableMap(
    tree,
    { userId: String(vs.viewer.id), orgRole: await vs.orgRole(orgId), projectRoles: viewerProjectRole },
    extras.attachments,
  )
  const self = (await isPlatformAdminEmail(env, vs.viewer.email))
    ? { userId: String(vs.viewer.id), username: vs.viewer.username, email: vs.viewer.email }
    : undefined
  return { ok: true, payload: { tree, people: list, grantable, ...(self ? { self } : {}) } }
}

const orgAccess = new Hono<AuthHonoEnv>()

/**
 * AQU-2320: POST /api/v2/orgs/:orgId/access/preview — the Give access dry
 * run. Writes nothing. 200 `{ preview }`; a grant this viewer could not make
 * is refused with `{ error, code, place, roleLevel, cap }` (the message names
 * the place, the role and the cap); a place or person outside what the
 * Places / People lenses show this viewer is 403.
 *
 * `person.username` names an account that need not be on the People lens:
 * someone from outside the organization. It is an exact match, answered only at
 * a place this viewer may grant at, and a miss is the same 403.
 */
const previewBody = z.object({
  place: z.object({ type: z.enum(["org", "team", "project", "lane"]), id: z.string().min(1).max(256) }),
  roleLevel: z.number().int(),
  person: z.union([
    z.object({ userId: z.string().regex(/^\d{1,18}$/) }),
    z.object({ email: z.string().trim().toLowerCase().email().max(320) }),
    z.object({ username: z.string().trim().min(1).max(200) }),
  ]),
})

orgAccess.post("/:orgId/access/preview", authMiddleware, zValidator("json", previewBody), async (c) => {
  const orgId = Number(c.req.param("orgId"))
  if (!Number.isSafeInteger(orgId) || orgId <= 0) return c.json({ error: "bad org id" }, 400)
  const vs = new ViewerScope(c.env, c.get("user"))
  // One answer for every "not yours to ask about": an org this viewer sees
  // nothing of (or that does not exist), a place their Places lens does not
  // show, a person their People lens does not show. Identical to the GET's
  // 403, so none of the three can be told apart or used to enumerate.
  const hidden = () => c.json({ error: "no access to this roster" }, 403)
  // The lenses' own visibility rule, reused rather than restated: the place
  // must be a node of this viewer's tree (grantable carries one key per node,
  // lanes after the read wall), the person a row of this viewer's roster.
  const access = await buildOrgAccess(c.env, vs, orgId, () => hasActiveElevation(c))
  if (!access.ok) return hidden()
  const body = c.req.valid("json")
  if (!(`${body.place.type}:${body.place.id}` in access.payload.grantable)) return hidden()
  const loaded = await loadGrantWorld(c.env, vs, orgId)
  if (!loaded) return hidden()
  let target: GrantTarget
  let offRoster = false
  if ("email" in body.person) {
    target = { kind: "invite", email: body.person.email }
  } else if ("username" in body.person) {
    if (!access.payload.grantable[`${body.place.type}:${body.place.id}`].ok) return hidden()
    const roster = new Set(access.payload.people.filter((p) => !p.pendingInvite).map((p) => p.userId))
    const named = await loadNamedTarget(c.env, orgId, c.get("user").id, body.person.username, roster)
    if (!named.ok) return named.reason === "rate_limited" ? c.json({ error: "Too many lookups. Try again shortly." }, 429) : hidden()
    target = named.shown
    offRoster = named.offRoster
  } else {
    const userId = body.person.userId
    if (!access.payload.people.some((p) => p.userId === userId && !p.pendingInvite)) return hidden()
    const account = await loadGrantTarget(c.env, orgId, Number(userId))
    if (!account) return hidden()
    target = account
  }
  const world = withLaneView(loaded.world, access.payload.grantable, c.env.LANE_READ_WALL)
  // The dry run reads a platform admin the way `grantable` does: as someone
  // who may do this once elevated. The write is what asks for the code.
  const granter = { ...loaded.granter, mayGrantSelf: access.payload.self != null }
  const result = previewGrant(world, granter, target, { place: body.place, roleLevel: body.roleLevel })
  if (result.ok) {
    // Without the org roster this viewer cannot be told whether someone off
    // their lens is already a member, so the preview does not claim either way.
    const unknownMembership = offRoster && world.org.hidden === true
    return c.json({ preview: unknownMembership ? { ...result.preview, guest: { before: false, after: false } } : result.preview })
  }
  if ("notFound" in result) return hidden()
  const { status, message, ...rest } = result.refusal
  return c.json({ error: message, ...rest }, status)
})

/**
 * AQU-2321: POST /api/v2/orgs/:orgId/access/removal-preview — the Remove
 * dry run. Writes nothing. 200 `{ preview }` (services/removal-preview.ts);
 * a removal this viewer could not make is refused with
 * `{ error, code, place, roleLevel, cap }`. The visibility gate is the
 * grant preview's, unchanged: every place named and the person must be on
 * this viewer's lenses, and every miss is the one identical 403.
 */
const removalBody = z.object({
  person: z.union([
    z.object({ userId: z.string().regex(/^\d{1,18}$/) }),
    // A pending invite, by its People-lens row id: invite:org:<ref> /
    // invite:project:<id>:<ref>, where <ref> is the invite ref, not the token
    // (services/invite-ref.ts; AQU-2318 kept tokens out of the tree, AQU-2776).
    z.object({ inviteId: z.string().regex(/^invite:(org|project):/).max(600) }),
  ]),
  grants: z
    .array(z.object({ type: z.enum(["org", "team", "project", "lane"]), id: z.string().min(1).max(256) }))
    .max(20)
    .default([]),
})

orgAccess.post("/:orgId/access/removal-preview", authMiddleware, zValidator("json", removalBody), async (c) => {
  const orgId = Number(c.req.param("orgId"))
  if (!Number.isSafeInteger(orgId) || orgId <= 0) return c.json({ error: "bad org id" }, 400)
  const vs = new ViewerScope(c.env, c.get("user"))
  const hidden = () => c.json({ error: "no access to this roster" }, 403)
  const access = await buildOrgAccess(c.env, vs, orgId, () => hasActiveElevation(c))
  if (!access.ok) return hidden()
  const body = c.req.valid("json")
  const { grantable, people } = access.payload
  if (body.grants.some((g) => !(`${g.type}:${g.id}` in grantable))) return hidden()

  if ("inviteId" in body.person) {
    const inviteId = body.person.inviteId
    const row = people.find((p) => p.userId === inviteId && p.pendingInvite)
    if (!row) return hidden()
    const preview = invitePreview(row, grantable)
    if ("refusal" in preview) return c.json(preview.refusal, 403)
    return c.json({ preview })
  }

  const userId = body.person.userId
  if (!people.some((p) => p.userId === userId && !p.pendingInvite)) return hidden()
  if (body.grants.length === 0) return c.json({ error: "name at least one grant to remove" }, 400)
  const loaded = await loadGrantWorld(c.env, vs, orgId)
  if (!loaded) return hidden()
  const target = await loadGrantTarget(c.env, orgId, Number(userId))
  if (!target) return hidden()
  const refs = body.grants.map((g): GrantRef => ({ type: g.type, id: g.id }))
  const world = withLaneView(loaded.world, grantable, c.env.LANE_READ_WALL)
  const result = previewRemoval(world, loaded.granter, target, refs)
  if (result.ok) return c.json({ preview: result.preview })
  if ("notFound" in result) return hidden()
  const { status, message, ...rest } = result.refusal
  return c.json({ error: message, ...rest }, status)
})

/** An invite opens only the places it names; cancelling it takes exactly those, and keeps nothing. */
function invitePreview(
  row: OrgAccessPerson,
  grantable: Record<string, PlaceGrantability>,
): RemovalPreview | { refusal: { error: string; code: string } } {
  const removes = row.grants.map((g) => {
    const project = g.scopePath.find((s) => s.type === "project")
    const grant: GrantRef = project ? { type: "project", id: project.id } : { type: "org", id: g.scopePath[0]?.id ?? "" }
    return { grant, path: g.scopePath, roleLevel: g.roleLevel }
  })
  for (const { grant, path } of removes) {
    const place = grantable[`${grant.type}:${grant.id}`]
    const check = place ? removalCheck(grant.type, place, { roleLevel: 0, isSelf: false, invite: true }) : null
    if (!check?.ok) {
      const name = path.find((s) => s.type === grant.type)?.name ?? ""
      const who = grant.type === "org" ? "an Owner" : "a Project lead or above"
      return { refusal: { error: `cannot cancel this invitation to ${grant.type} "${name}": only ${who} there can cancel it`, code: check?.denial ?? "owner_only" } }
    }
  }
  return {
    person: { userId: row.userId, displayName: row.displayName },
    invite: true,
    removes,
    loses: removes.map((r) => r.path[r.path.length - 1]).filter((s): s is ScopeRef => s != null),
    keeps: [],
    leavesTeams: [],
    guest: { before: false, after: false },
    lanes: [],
    wallOn: false,
  }
}

orgAccess.get("/:orgId/access", authMiddleware, async (c) => {
  const orgId = Number(c.req.param("orgId"))
  if (!Number.isSafeInteger(orgId) || orgId <= 0) return c.json({ error: "bad org id" }, 400)
  const result = await buildOrgAccess(c.env, new ViewerScope(c.env, c.get("user")), orgId, () => hasActiveElevation(c))
  if (!result.ok) return c.json({ error: result.error }, result.status)
  return c.json(result.payload)
})

function isoTimestamp(value: string | Date | null | undefined): string | null {
  if (value == null) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

export default orgAccess
