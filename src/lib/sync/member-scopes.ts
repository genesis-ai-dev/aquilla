// Client helpers for auth-worker's per-member lane/file scopes endpoints
// (AQU-553, auth-worker/src/routes/member-scopes.ts).
//
//   GET /api/v2/projects/:projectId/members/:userId/scopes
//       Read a member's scopes. Own scopes: viewer (100+). Others':
//       project_lead (500+).
//
//   PUT /api/v2/projects/:projectId/members/:userId/scopes
//       Replace-set a member's scopes. project_lead (500+). Rejects scoping
//       a member whose effective role is >= project_lead (500).
//
// Follows the fetch/error-handling style of project-settings.ts: helpers
// return null (GET) on any non-2xx or network error rather than throwing, so
// callers can treat "couldn't load" the same as "unscoped" when tolerant, or
// surface it when not. `putMemberScopes` throws on failure — callers save
// from an explicit user action and need to show the error.

import { AUTH_API_URL } from "./sync-token"
import type { CurrentTargetLane, MemberLaneGrant } from "@/lib/lanes/grant-gap"
import type { TeamLaneAttachment } from "@/lib/sync/assignment-lane"
import { ServerMessageError } from "@/lib/errors/localized-error"

/** A single lane/file write-restriction row on a project member. */
export interface MemberScope {
  kind: "lane" | "file"
  value: string
}

/**
 * AQU-633: client mirror of the sync-worker's `enforceScopes` (authorize.ts)
 * for a validate / target-cell write. `scopes` are the CURRENT user's own
 * scopes; composition is AND — any lane scopes → the event's lane must match,
 * any file scopes → the event's fileId must match. Empty = unscoped = allowed.
 *
 * A `null` scopes (couldn't load) is treated as IN scope so the client never
 * hides an action the server would actually allow — the server stays
 * authoritative, and a genuine refusal still surfaces via the outbox 403 path.
 *
 * AQU-1607: `lane` here is a lane TAG, because the client's active lane still
 * is one. A stored lane scope is a lane id, so callers pass scopes already
 * read back as tags (`laneScopesAsTags`) — ProjectWorkspace does that once
 * where it loads them. Handing raw id-valued scopes to this would match
 * nothing and hide actions the server allows.
 */
export function isInMemberScope(
  scopes: MemberScope[] | null | undefined,
  fileId: string,
  lane: string,
): boolean {
  if (!scopes || scopes.length === 0) return true
  const laneScopes = scopes.filter((s) => s.kind === "lane").map((s) => s.value)
  if (laneScopes.length > 0 && !laneScopes.includes(lane)) return false
  const fileScopes = scopes.filter((s) => s.kind === "file").map((s) => s.value)
  if (fileScopes.length > 0 && !fileScopes.includes(fileId)) return false
  return true
}

function authHeaders(jwt: string): HeadersInit {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${jwt}`,
  }
}

/**
 * GET /api/v2/projects/:projectId/members/:userId/scopes.
 *
 * Returns null on 403/404 (no access, or caller lacks project_lead to view
 * someone else's scopes) and on any network error — callers should treat a
 * null the same as "couldn't determine scopes", not "unscoped".
 */
/** The caller's own scopes, plus whether the project's org lets lane-limited
 *  members assign work (`null` when the server didn't say — an older server). */
export interface MyScopeGrant {
  scopes: MemberScope[]
  allowScopedLaneAssignment: boolean | null
}

/**
 * GET the caller's OWN scopes (`me`). Unlike `fetchMemberScopes`, this also
 * returns `allowScopedLaneAssignment`: a guest — a project member outside the
 * org — can't read the org's settings, so this is how the client learns the
 * lane-assignment setting for them (AQU-581 review). `null` on failure.
 */
export async function fetchMyScopeGrant(
  jwt: string,
  projectId: string,
  apiUrl: string = AUTH_API_URL,
): Promise<MyScopeGrant | null> {
  try {
    const res = await fetch(
      `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/members/me/scopes`,
      { headers: authHeaders(jwt) },
    )
    if (!res.ok) {
      console.warn(`[member-scopes] fetchMyScopeGrant ${projectId} → HTTP ${res.status}`)
      return null
    }
    const body = (await res.json()) as { scopes?: MemberScope[]; allowScopedLaneAssignment?: unknown }
    return {
      scopes: body.scopes ?? [],
      allowScopedLaneAssignment:
        typeof body.allowScopedLaneAssignment === "boolean" ? body.allowScopedLaneAssignment : null,
    }
  } catch (err) {
    console.warn("[member-scopes] fetchMyScopeGrant failed:", err)
    return null
  }
}

/**
 * AQU-1994 / AQU-2047: GET /api/v2/projects/:projectId/lane-staffing.
 *
 * `staffedLaneIds` is the project's target lanes at least one of its people
 * is on (a lane grant at Contributor or above, held directly or through an
 * attached org Team). `null` means the server did not say: no `laneIds` key
 * (a project with no target lane rows), or a value that is not a list.
 * Unknown is NOT "nobody is staffed".
 *
 * `teamLanes` is each attached team's saved checks. `null` means the server
 * did not say (an older server omits the field). An empty list is no attached
 * team. Neither one is "no lanes".
 *
 * The whole read is `null` when the caller is below project lead, the server
 * predates the route, or the call failed. A caller must keep offering the
 * lanes it offers today rather than narrow to nothing on a null.
 */
export interface ProjectLaneStaffingRead {
  staffedLaneIds: ReadonlySet<string> | null
  teamLanes: readonly TeamLaneAttachment[] | null
}

export async function fetchProjectLaneStaffing(
  jwt: string,
  projectId: string,
  apiUrl: string = AUTH_API_URL,
): Promise<ProjectLaneStaffingRead | null> {
  try {
    const res = await fetch(
      `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/lane-staffing`,
      { headers: authHeaders(jwt) },
    )
    if (!res.ok) {
      console.warn(`[member-scopes] fetchProjectLaneStaffing ${projectId} → HTTP ${res.status}`)
      return null
    }
    const body = (await res.json()) as { laneIds?: unknown; teamLanes?: unknown }
    return {
      staffedLaneIds: parseStaffedLaneIds(body.laneIds),
      teamLanes: parseTeamLanes(body.teamLanes),
    }
  } catch (err) {
    console.warn("[member-scopes] fetchProjectLaneStaffing failed:", err)
    return null
  }
}

function parseStaffedLaneIds(value: unknown): ReadonlySet<string> | null {
  if (!Array.isArray(value)) return null
  return new Set(value.filter((id): id is string => typeof id === "string"))
}

function parseTeamLanes(value: unknown): readonly TeamLaneAttachment[] | null {
  if (!Array.isArray(value)) return null
  const teams: TeamLaneAttachment[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue
    const row = entry as { lanesExplicit?: unknown; laneIds?: unknown }
    if (typeof row.lanesExplicit !== "boolean") continue
    if (!row.lanesExplicit) {
      teams.push({ lanesExplicit: false })
      continue
    }
    const laneIds = Array.isArray(row.laneIds)
      ? row.laneIds.filter((id): id is string => typeof id === "string")
      : []
    teams.push({ lanesExplicit: true, laneIds })
  }
  return teams
}

/**
 * AQU-1999: one member's OPEN assignments in ONE lane — the work a removal
 * from that lane is about to close.
 *
 * `lane` is the value the removing surface knows the lane by: its id where it
 * has one, otherwise the legacy tag. The server resolves either and refuses a
 * value that names two lanes, so this never reports a sibling lane's work.
 *
 * `null` means the server did not say (below project lead, an older server, a
 * failed call) and must NOT be read as "no open assignments": a caller that
 * closes assignments as part of a removal has to refuse the removal instead,
 * or it strands exactly the work this read exists to catch.
 */
export interface MemberLaneAssignment {
  assignmentId: string
  /** Routes the unassign event's sync token. The server omits file-less rows. */
  fileId: string
  scopeLabel: string
}

export async function fetchMemberLaneAssignments(
  jwt: string,
  projectId: string,
  userId: number,
  lane: string,
  apiUrl: string = AUTH_API_URL,
): Promise<MemberLaneAssignment[] | null> {
  try {
    const res = await fetch(
      `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/members/${userId}` +
        `/lane-assignments?lane=${encodeURIComponent(lane)}`,
      { headers: authHeaders(jwt) },
    )
    if (!res.ok) {
      console.warn(
        `[member-scopes] fetchMemberLaneAssignments ${projectId}/${userId} → HTTP ${res.status}`,
      )
      return null
    }
    const body = (await res.json()) as { assignments?: unknown }
    if (!Array.isArray(body.assignments)) return null
    return body.assignments.filter(
      (row): row is MemberLaneAssignment =>
        !!row &&
        typeof row === "object" &&
        typeof (row as MemberLaneAssignment).assignmentId === "string" &&
        typeof (row as MemberLaneAssignment).fileId === "string",
    )
  } catch (err) {
    console.warn("[member-scopes] fetchMemberLaneAssignments failed:", err)
    return null
  }
}

export async function fetchMemberScopes(
  jwt: string,
  projectId: string,
  userId: number | "me",
  apiUrl: string = AUTH_API_URL,
): Promise<MemberScope[] | null> {
  try {
    const res = await fetch(
      `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(String(userId))}/scopes`,
      { headers: authHeaders(jwt) },
    )
    if (!res.ok) {
      console.warn(`[member-scopes] fetchMemberScopes ${projectId}/${userId} → HTTP ${res.status}`)
      return null
    }
    const body = (await res.json()) as { scopes?: MemberScope[] }
    return body.scopes ?? []
  } catch (err) {
    console.warn("[member-scopes] fetchMemberScopes failed:", err)
    return null
  }
}

/**
 * AQU-1607: a member's scopes plus display names for the lanes they name. A
 * lane scope is a lane id, so a surface that shows a scope without loading
 * the project's lanes (the members matrix's chips) reads its label from here.
 * `laneNames` covers only the lanes the scopes name, and an older server
 * simply omits it — fall back to the raw value.
 */
/**
 * AQU-1783: the member's actual lane GRANTS, plus the project's current target
 * lanes, as auth-worker reports them. The read wall reads grants, not scopes,
 * so this is what the inspector must show — feed it to `memberLaneAccess` for
 * the verdict.
 *
 * Absent whenever the caller is not a project lead (a member below that must
 * not learn the project's whole lane set — AQU-1421), the project has no
 * target lane rows, or the server predates this field. Absent means "say
 * nothing about grants", never "no access".
 */
export interface MemberLaneAccessPayload {
  memberRoleLevel: number
  readWallEnabled: boolean
  grants: MemberLaneGrant[]
  targetLanes: CurrentTargetLane[]
}

export interface MemberScopeView {
  scopes: MemberScope[]
  laneNames: Record<string, string>
  laneAccess?: MemberLaneAccessPayload
}

/** Parse the optional `laneAccess` block defensively — an older server omits
 *  it, and a malformed one must read as absent rather than as "no lanes". */
function parseLaneAccess(raw: unknown): MemberLaneAccessPayload | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const value = raw as Partial<MemberLaneAccessPayload>
  if (typeof value.memberRoleLevel !== "number") return undefined
  if (!Array.isArray(value.grants) || !Array.isArray(value.targetLanes)) return undefined
  return {
    memberRoleLevel: value.memberRoleLevel,
    readWallEnabled: value.readWallEnabled === true,
    grants: value.grants,
    targetLanes: value.targetLanes,
  }
}

/** Label for one lane scope: its lane's name when known, else the raw value. */
export function laneScopeLabel(value: string, laneNames: Record<string, string> | undefined): string {
  return laneNames?.[value] ?? value
}

export async function fetchMemberScopeView(
  jwt: string,
  projectId: string,
  userId: number | "me",
  apiUrl: string = AUTH_API_URL,
): Promise<MemberScopeView | null> {
  try {
    const res = await fetch(
      `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(String(userId))}/scopes`,
      { headers: authHeaders(jwt) },
    )
    if (!res.ok) {
      console.warn(`[member-scopes] fetchMemberScopeView ${projectId}/${userId} → HTTP ${res.status}`)
      return null
    }
    const body = (await res.json()) as {
      scopes?: MemberScope[]
      laneNames?: Record<string, string>
      laneAccess?: unknown
    }
    const laneAccess = parseLaneAccess(body.laneAccess)
    return {
      scopes: body.scopes ?? [],
      laneNames: body.laneNames ?? {},
      ...(laneAccess ? { laneAccess } : {}),
    }
  } catch (err) {
    console.warn("[member-scopes] fetchMemberScopeView failed:", err)
    return null
  }
}

/**
 * PUT /api/v2/projects/:projectId/members/:userId/scopes — replace-set a
 * member's scopes. Requires project_lead (500+); throws on any non-2xx
 * (including the 400 "leads must stay unscoped" rejection) or network error
 * so the caller's save action can surface the failure.
 *
 * AQU-1607: returns the saved scopes AND the names of the lanes they name.
 * A caller that renders a scope needs those: the lanes a member is scoped to
 * after a save are not the ones they had before it, so a cache built at load
 * time has no name for a lane just granted and would print its id.
 */
export async function putMemberScopes(
  jwt: string,
  projectId: string,
  userId: number,
  scopes: MemberScope[],
  apiUrl: string = AUTH_API_URL,
): Promise<MemberScopeView> {
  const res = await fetch(
    `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(String(userId))}/scopes`,
    {
      method: "PUT",
      headers: authHeaders(jwt),
      body: JSON.stringify({ scopes }),
    },
  )
  if (!res.ok) {
    const body = await res.json().catch(() => ({}) as { error?: string })
    // AQU-1607: a lane value naming two lanes or none is refused with the
    // values named — keep them in the message so the operator can see which.
    const detail = body as { error?: string; ambiguous?: string[]; unmatched?: string[] }
    const offenders = [...(detail.ambiguous ?? []), ...(detail.unmatched ?? [])]
    const message = detail.error ?? `HTTP ${res.status}`
    throw new ServerMessageError(
      offenders.length > 0 ? `${message}: ${offenders.join(", ")}` : message,
      res.status,
    )
  }
  const body = (await res.json()) as {
    scopes?: MemberScope[]
    laneNames?: Record<string, string>
    laneAccess?: unknown
  }
  const laneAccess = parseLaneAccess(body.laneAccess)
  return {
    scopes: body.scopes ?? [],
    laneNames: body.laneNames ?? {},
    ...(laneAccess ? { laneAccess } : {}),
  }
}
