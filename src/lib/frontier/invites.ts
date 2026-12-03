// Client for org-level and platform-level invites/access-links admin routes.
// Every function calls throwIfElevationRequired before checking res.ok so
// a platform admin without a current step-up session gets the step-up prompt.

import { FRONTIER_BASE } from "./auth"
import { fetchWithTimeout } from "./orgs"
import { throwIfElevationRequired } from "./elevation"
import { UserError } from "@/lib/errors/user-error"

const authHeaders = (jwt: string): Record<string, string> => ({
  Authorization: `Bearer ${jwt}`,
})

/** Best-effort extraction of the server's error message for UI display. */
async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { message?: string; error?: string }
    return body.message || body.error || `HTTP ${res.status}`
  } catch {
    return `HTTP ${res.status}`
  }
}

export interface OrgInvite {
  token: string
  role: { level: number; name: string }
  createdAt: string
  expiresAt: string | null
  email: string | null
}

export async function getOrgInvites(jwt: string, orgId: number): Promise<OrgInvite[]> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/orgs/${orgId}/invites`,
    { headers: authHeaders(jwt) },
  )
  await throwIfElevationRequired(res, "org")
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return ((await res.json()) as { invites: OrgInvite[] }).invites
}

export async function revokeOrgInvite(jwt: string, orgId: number, token: string): Promise<void> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/orgs/${orgId}/invites/${token}`,
    {
      method: "DELETE",
      headers: authHeaders(jwt),
    },
  )
  await throwIfElevationRequired(res, "invite")
  if (!res.ok) throw new UserError(res.status, await readError(res))
  // `removed: false` — nothing pending by that name (already used, or cancelled
  // elsewhere). Say so rather than report a cancel that did nothing. A server
  // that predates the field answers a bare `{ ok: true }`, which stays a success.
  const body = (await res.json().catch(() => null)) as { removed?: boolean } | null
  if (body?.removed === false) {
    throw new UserError(409, "this invitation was already used or cancelled", "invite")
  }
}

export interface CreateAccessLinkRequest {
  projectId: string
  userId: number
  pin: string
  roleLevel?: number
  expiresAt?: string
}

export interface CreateAccessLinkResponse {
  token: string
  projectId: string
  userId: number
  role: number
  expiresAt: string
}

export async function createAccessLink(
  jwt: string,
  body: CreateAccessLinkRequest,
): Promise<CreateAccessLinkResponse> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/access-links`,
    {
      method: "POST",
      headers: { ...authHeaders(jwt), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  )
  await throwIfElevationRequired(res, "invite")
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return (await res.json()) as CreateAccessLinkResponse
}

export async function revokeAccessLink(jwt: string, token: string): Promise<void> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/access-links/${token}/revoke`,
    {
      method: "POST",
      headers: authHeaders(jwt),
    },
  )
  await throwIfElevationRequired(res, "invite")
  if (!res.ok) throw new UserError(res.status, await readError(res))
}

export interface CreateMultiProjectInviteRequest {
  projectIds: string[]
  roleLevel?: number
  expiresAt?: string
  scopeLanes?: string[]
  /** AQU-1808: explicit every-current-lane choice. The admin form has no per-lane picker. */
  allCurrentLanes?: boolean
}

export interface CreateMultiProjectInviteResponse {
  token: string
  projectIds: string[]
  role: number
  expiresAt: string
  scopeLanes?: string[]
}

export async function createMultiProjectInvite(
  jwt: string,
  body: CreateMultiProjectInviteRequest,
): Promise<CreateMultiProjectInviteResponse> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/invites/multi`,
    {
      method: "POST",
      headers: { ...authHeaders(jwt), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  )
  await throwIfElevationRequired(res, "invite")
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return (await res.json()) as CreateMultiProjectInviteResponse
}
