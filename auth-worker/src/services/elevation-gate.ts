// AQU-1322: admin power applies only while elevated, on project membership
// writes. OPS-44 extends the same rule to the sync-token mint and the
// merge-sibling fold.
//
// OPS-51 extends it to the source-linking surface, including the hard project
// delete.
//
// resolveProjectRole adds a { source: "platform", level: 700 } contribution for
// every platform admin, and platform has the lowest tie PRIORITY — but priority
// only breaks ties. 700 outranks every genuine grant below owner, so
// `source === "platform"` does NOT imply the caller has no genuine grant: an
// operator who is a real org Maintainer (600) of the project resolves
// "platform" too. projectElevationDenial accepts that imprecision and refuses
// them (fail-closed, and they can elevate); roleWithoutUnelevatedAdmin below
// does not, because the paths it guards include opening a project for ordinary
// work, where refusing an operator their own project is not acceptable.
//
// The org-side twin is resolveOrgWriteRole in routes/orgs.ts.

import type { Context } from "hono"
import type { AuthHonoEnv } from "../middleware/auth"
import { hasActiveElevation, isPlatformAdmin } from "../middleware/platform-admin"
import { resolveGenuineProjectRole, resolveProjectRole } from "./project-permissions"
import { getOrgMemberRole } from "./org-permissions"
import type { AuthUser, RoleResolution } from "../types"

/**
 * A 403 Response when `callerRole` rests on platform-admin power and the
 * request carries no active elevation; null when the write may proceed.
 */
export async function projectElevationDenial(
  c: Context<AuthHonoEnv>,
  callerRole: { source: string },
  /**
   * What the caller was about to do, spliced into the 403 as
   * "elevation required to ${action} with platform-admin access". Defaults to
   * the membership wording the eleven original AQU-1322 call sites emit, so
   * their responses are byte-identical; OPS-44's new sites name their own act.
   */
  action = "manage project membership",
): Promise<Response | null> {
  if (callerRole.source !== "platform") return null
  if (await hasActiveElevation(c)) return null
  return c.json(
    { error: `elevation required to ${action} with platform-admin access` },
    403,
  )
}

/**
 * May the caller name THEMSELF as the target of a membership grant?
 *
 * Nobody may raise their own role, with one exception: a platform admin. Their
 * power already reaches every org and project, so they could hand any other
 * account any role; refusing their own account protected nothing and sent them
 * to a second account to do the same thing with a murkier audit trail. Like
 * the rest of that power it applies only while elevated (AQU-1322), whatever
 * genuine role the admin also holds at the place:
 *
 *   "allowed"  a platform admin with an active elevation
 *   "elevate"  a platform admin without one. Answer SELF_GRANT_ELEVATION_ERROR
 *              (403) so the client raises the admin-code prompt.
 *   "refused"  everyone else, as before
 *
 * Teams never asked this question: whoever may add members to a team may add
 * themself. Removing your own access is a separate rule and is unchanged.
 */
export type SelfGrantRule = "allowed" | "elevate" | "refused"

export const SELF_GRANT_ELEVATION_ERROR =
  "elevation required to change your own access with platform-admin access"

export async function selfGrantRule(c: Context<AuthHonoEnv>): Promise<SelfGrantRule> {
  if (!(await isPlatformAdmin(c))) return "refused"
  return (await hasActiveElevation(c)) ? "allowed" : "elevate"
}

/**
 * The per-target refusal the org and project member routes return for a grant
 * whose target is the caller, or null when {@link selfGrantRule} lets it
 * through. `self_grant` keeps its original code, message and 400;
 * `self_grant_elevation` is a 403 the client turns into the admin-code prompt.
 */
export type SelfGrantDenial = { code: "self_grant" | "self_grant_elevation"; message: string }

export async function selfGrantDenial(c: Context<AuthHonoEnv>): Promise<SelfGrantDenial | null> {
  const rule = await selfGrantRule(c)
  if (rule === "allowed") return null
  return rule === "elevate"
    ? { code: "self_grant_elevation", message: SELF_GRANT_ELEVATION_ERROR }
    : { code: "self_grant", message: "cannot grant role to self" }
}

/**
 * OPS-44: `callerRole` with cross-tenant platform-admin power removed, unless
 * this session is elevated.
 *
 * Returns `callerRole` unchanged when it rests on a genuine grant, or when the
 * session is elevated (admin power is licensed then). Otherwise returns the
 * caller's GENUINE role — their override / group / org / creator grant — which
 * is null when platform power was their only path.
 *
 * Why not simply 403 on `source === "platform"`, the way the eleven AQU-1322
 * membership sites do: platform contributes level 700, which outranks every
 * genuine grant below owner, so that source also describes an operator who is
 * a real Maintainer of this project's own org. Refusing them would lock
 * operators out of their own projects rather than out of other tenants'. The
 * superpower is what needs elevation, not the request.
 */
export async function roleWithoutUnelevatedAdmin(
  c: Context<AuthHonoEnv>,
  user: AuthUser,
  projectId: string,
  callerRole: RoleResolution,
  /**
   * OPS-51: pass `{ includeArchived: true }` when `callerRole` itself came
   * from {@link resolveProjectRoleIncludingArchived}. The genuine lookup
   * otherwise answers null for an archived project, which would de-escalate an
   * operator who genuinely owns a TRASHED project down to no access — locking
   * them out of their own trash instead of out of another tenant's. Callers
   * that resolved with the archive rule applied leave it off, so their
   * behaviour is unchanged.
   */
  opts: { includeArchived?: boolean } = {},
): Promise<RoleResolution | null> {
  if (callerRole.source !== "platform") return callerRole
  if (await hasActiveElevation(c)) return callerRole
  return resolveGenuineProjectRole(c.env, user, projectId, opts)
}

/**
 * OPS-44, org-side twin of {@link roleWithoutUnelevatedAdmin}: the caller's org
 * level with cross-tenant platform-admin power removed, unless elevated.
 *
 * `getEffectiveOrgRole` returns `Math.max(membership ?? 0, 700)` for a platform
 * operator and plain membership for everyone else, so the genuine membership
 * row IS the de-escalated answer — for a non-admin the two are already equal.
 *
 * OPS-49 makes that equality explicit rather than merely true, so the helper is
 * cheap enough to sit in a request guard (routes/_integration-helpers.ts): a
 * non-admin returns on the memoised `platform_admins` lookup the role resolvers
 * have already done this request, instead of paying an `admin_elevations` read
 * and a second `org_members` read to be told what it was handed.
 */
export async function orgLevelWithoutUnelevatedAdmin(
  c: Context<AuthHonoEnv>,
  orgId: number,
  user: AuthUser,
  effectiveLevel: number | null,
): Promise<number | null> {
  if (effectiveLevel == null) return null
  if (!(await isPlatformAdmin(c))) return effectiveLevel
  if (await hasActiveElevation(c)) return effectiveLevel
  return getOrgMemberRole(c.env, orgId, user.id)
}

/**
 * [Pen test 2026-12-08] The caller's role for a project-scoped WRITE: the live
 * role, with platform-admin power removed unless this session is elevated.
 *
 * The agent-knowledge routes (agent-memory, scene-briefs, style-rules,
 * agent-artifacts) resolved writes with bare `resolveProjectRole`, so an
 * unelevated operator could approve a decision memory into another tenant's
 * `translationInstructions` — the write OPS-62 closed on `PATCH /settings`.
 * Reads keep using `resolveProjectRole`: viewing is not what needs elevation.
 */
export async function resolveProjectWriteRole(
  c: Context<AuthHonoEnv>,
  user: AuthUser,
  projectId: string,
): Promise<RoleResolution | null> {
  const role = await resolveProjectRole(c.env, user, projectId)
  if (!role) return null
  return roleWithoutUnelevatedAdmin(c, user, projectId, role)
}
