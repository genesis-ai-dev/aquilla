import { FRONTIER_BASE } from "./auth";
import { UserError } from "@/lib/errors/user-error";
import { throwIfElevationRequired } from "./elevation";
import type { MemberGrantResult } from "./members";

/**
 * Default timeout for org/members fetches. Errors out as
 * "request timed out after Ns" instead of leaving the UI hung on a
 * "Loading…" spinner indefinitely. Long enough to tolerate a CF Worker
 * cold start (typically <1s but occasionally several seconds), short
 * enough that a true network/worker failure surfaces quickly.
 */
const DEFAULT_TIMEOUT_MS = 15_000;

function withTimeout(ms: number = DEFAULT_TIMEOUT_MS): { signal: AbortSignal; cancel: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return {
    signal: controller.signal,
    cancel: () => clearTimeout(timer),
  };
}

/**
 * fetch wrapper that aborts after `ms` and converts the AbortError into a
 * clear "request timed out" error. The plain DOMException("AbortError")
 * is unhelpful in catch blocks; this maps it to something the UI can
 * surface verbatim.
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  ms: number = DEFAULT_TIMEOUT_MS
): Promise<Response> {
  const { signal: timeoutSignal, cancel } = withTimeout(ms);
  const callerSignal = init.signal;
  const signal =
    callerSignal && typeof AbortSignal.any === "function"
      ? AbortSignal.any([callerSignal, timeoutSignal])
      : timeoutSignal;
  try {
    return await fetch(url, { ...init, signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      if (callerSignal?.aborted) throw err;
      throw new Error(`Request timed out after ${ms / 1000}s — server may be unreachable`);
    }
    throw err;
  } finally {
    cancel();
  }
}

export interface OrgRole {
  level: number;
  name: string;
}

export interface MyOrg {
  id: number;
  name: string | null;
  role: OrgRole;
}

export interface OrgMember {
  userId: number;
  username: string;
  /** Account email when the members API includes it; omitted on older payloads. */
  email?: string | null;
  role: OrgRole;
  /** ISO timestamp of last project-context activity by this user in this
   * org. NULL when no activity has been recorded since migration 0018
   * landed. People & access surfaces this as "Last active X ago" /
   * "No recent activity." */
  lastActiveAt?: string | null;
}

export interface OrgMemberProject {
  id: string;
  name: string;
  role: OrgRole;
}

function authHeaders(jwt: string): HeadersInit {
  return { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
}

export interface OrgSummary {
  id: number
  name: string | null
  role: OrgRole
  /** True when the org is visible only via the ADMIN_EMAILS allowlist
   *  (not a genuine membership). Server appends these after real orgs. */
  viaPlatformAdmin?: boolean
  /** The caller's own personal workspace. Pinned first in the org switcher. */
  personal?: boolean
  /** q307: the org's own image, a path on the identity server (orgImageSrc
   *  turns it into a URL); null or missing = coloured initials. */
  imageUrl?: string | null
}

export async function listMyOrgs(jwt: string): Promise<OrgSummary[]> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/orgs`, { headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, "", "org")
  return ((await res.json()) as { orgs: OrgSummary[] }).orgs
}

/** First page size for the org-switcher catalog (matches auth-worker default). */
export const ORG_SWITCHER_PAGE_SIZE = 40

export interface OrgDirectoryPage {
  orgs: OrgSummary[]
  nextCursor: string | null
}

/**
 * Paged org-switcher catalog. Pass `limit` (and optional `q` / `cursor`) so
 * platform-admin tenancy rows load a page at a time instead of dumping every
 * org into the memberships list.
 */
export async function listOrgsPage(
  jwt: string,
  opts: {
    q?: string
    limit?: number
    cursor?: string | null
    signal?: AbortSignal
  } = {},
): Promise<OrgDirectoryPage> {
  const params = new URLSearchParams()
  const q = opts.q?.trim()
  if (q) params.set("q", q)
  params.set("limit", String(opts.limit ?? ORG_SWITCHER_PAGE_SIZE))
  if (opts.cursor) params.set("cursor", opts.cursor)
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/orgs?${params.toString()}`,
    { headers: authHeaders(jwt), signal: opts.signal },
  )
  if (!res.ok) throw new UserError(res.status, "", "org")
  const body = (await res.json()) as { orgs: OrgSummary[]; nextCursor?: string | null }
  return { orgs: body.orgs ?? [], nextCursor: body.nextCursor ?? null }
}

export async function createOrg(jwt: string, name: string): Promise<OrgSummary> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/orgs`, { method: "POST", headers: authHeaders(jwt), body: JSON.stringify({ name }) })
  if (!res.ok) throw new UserError(res.status, "", "org")
  return (await res.json()) as OrgSummary
}

export async function renameOrg(jwt: string, orgId: number, name: string): Promise<void> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/orgs/${orgId}`, { method: "PATCH", headers: authHeaders(jwt), body: JSON.stringify({ name }) })
  if (!res.ok) throw new UserError(res.status, "", "org")
}

/** Thrown by uploadOrgImage when the server refuses the file itself (type or size). */
export class OrgImageRejectedError extends Error {
  readonly reason: "unsupported_type" | "file_too_large"
  constructor(reason: "unsupported_type" | "file_too_large") {
    super(reason)
    this.name = "OrgImageRejectedError"
    this.reason = reason
  }
}

/** PUT /api/v2/orgs/:orgId/image — Owners and Admins. Returns the new imageUrl. */
export async function uploadOrgImage(jwt: string, orgId: number, image: Blob, fileName: string): Promise<string> {
  const form = new FormData()
  form.set("file", image, fileName)
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/orgs/${orgId}/image`,
    // No Content-Type: the browser writes the multipart boundary itself.
    { method: "PUT", headers: { Authorization: `Bearer ${jwt}` }, body: form },
    60_000,
  )
  if (res.status === 415) throw new OrgImageRejectedError("unsupported_type")
  if (res.status === 413) throw new OrgImageRejectedError("file_too_large")
  if (!res.ok) throw new UserError(res.status, await res.text().catch(() => ""), "org")
  return ((await res.json()) as { imageUrl: string }).imageUrl
}

/** DELETE /api/v2/orgs/:orgId/image — back to the coloured initials. */
export async function removeOrgImage(jwt: string, orgId: number): Promise<void> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/orgs/${orgId}/image`, { method: "DELETE", headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, await res.text().catch(() => ""), "org")
}

/** 409 from DELETE /api/v2/orgs/:orgId — the org still has project rows. */
export class OrgHasProjectsError extends Error {
  readonly projectCount: number
  constructor(projectCount: number) {
    super("organization_has_projects")
    this.name = "OrgHasProjectsError"
    this.projectCount = projectCount
  }
}

export async function deleteOrg(jwt: string, orgId: number): Promise<void> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/orgs/${orgId}`, {
    method: "DELETE",
    headers: authHeaders(jwt),
  })
  if (res.status === 409) {
    const body = await res.json().catch(() => null) as { error?: string; projectCount?: number } | null
    if (body?.error === "organization_has_projects") {
      throw new OrgHasProjectsError(body.projectCount ?? 0)
    }
  }
  if (!res.ok) throw new UserError(res.status, "", "org")
}

// ── Email-based org invitations (owner-only; backend: routes/orgs.ts) ──────

export interface OrgInviteResult {
  token: string;
  orgId: number;
  role: OrgRole;
  expiresAt: string | null;
  email?: string;
}

/** Mint an org invite. Pass an email to email-bind the invite and deliver it. */
export async function createOrgInvite(
  jwt: string,
  orgId: number,
  opts: { email?: string; role?: number; expiresInDays?: number | null } = {},
): Promise<OrgInviteResult> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/orgs/${orgId}/invites`, {
    method: "POST",
    headers: authHeaders(jwt),
    body: JSON.stringify({
      ...(opts.email ? { email: opts.email } : {}),
      ...(opts.role != null ? { role: opts.role } : {}),
      ...(opts.expiresInDays !== undefined ? { expires_in_days: opts.expiresInDays } : {}),
    }),
  });
  await throwIfElevationRequired(res, "org");
  if (!res.ok) throw new UserError(res.status, "", "org");
  return (await res.json()) as OrgInviteResult;
}

/** Public preview of an org invite (AQU-471) — what JoinOrgPage shows before
 * the recipient signs in / accepts. */
export interface OrgInvitePreview {
  orgId: number;
  orgName: string | null;
  /** Inviter's display name (fallback username); null if the account is gone. */
  invitedBy: string | null;
  role: OrgRole;
  expiresAt: string | null;
  email: string | null;
}

/**
 * Null means the server confirmed an unavailable invitation (404/410).
 * Other failures throw so the page can offer retry. An optional session lets
 * the server recognize a still-member redeemer reopening their own used link.
 */
export async function previewOrgInvite(token: string, jwt?: string): Promise<OrgInvitePreview | null> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/orgs/invite-preview/${encodeURIComponent(token)}`,
    jwt ? { headers: authHeaders(jwt) } : {},
  );
  if (res.status === 404 || res.status === 410) return null;
  if (!res.ok) throw new UserError(res.status, "", "org");
  return (await res.json()) as OrgInvitePreview;
}

export interface AcceptOrgInviteResult {
  orgId: number;
  orgName: string | null;
  role: OrgRole;
}

export async function acceptOrgInvite(jwt: string, token: string): Promise<AcceptOrgInviteResult> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/orgs/accept-invite`, {
    method: "POST",
    headers: authHeaders(jwt),
    body: JSON.stringify({ token }),
  });
  // The body is kept on the error: two unrelated refusals share 403 and only
  // its `code` tells them apart (see orgInviteRefusalCode).
  if (!res.ok) throw new UserError(res.status, await res.text().catch(() => ""), "org");
  return (await res.json()) as AcceptOrgInviteResult;
}

/**
 * The server's `code` on a refused org-invite accept, or null when it sent none.
 * `email_unverified` (AQU-1579) is the one that matters: the signed-in account
 * IS the invited address but has never confirmed it, so the way out is to
 * verify — not to sign in as someone else, which is what a bare 403 means.
 */
export function orgInviteRefusalCode(err: unknown): string | null {
  if (!(err instanceof UserError) || !err.raw) return null
  try {
    const code = (JSON.parse(err.raw) as { code?: unknown }).code
    return typeof code === "string" ? code : null
  } catch {
    return null
  }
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

/** AD-12 effective-access breakdown for one member: every grant path per project + resolved max. */
export async function getMemberAccess(jwt: string, orgId: number, userId: number): Promise<MemberEffectiveAccess> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/orgs/${orgId}/members/${userId}/access`, { headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, "", "org")
  return (await res.json()) as MemberEffectiveAccess
}

/**
 * The caller's personal workspace, or null when they own none. AQU-2259: the
 * read never creates one any more; see {@link createPersonalOrg}.
 */
export async function getMyOrg(jwt: string): Promise<MyOrg | null> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/orgs/me`, {
    headers: authHeaders(jwt),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new UserError(res.status, "", "org");
  return (await res.json()) as MyOrg;
}

/**
 * AQU-2259: make the caller's personal workspace, at the moment they choose
 * to work on their own (onboarding's "Just me"). Returns the existing one if
 * they already have it.
 */
export async function createPersonalOrg(jwt: string): Promise<MyOrg> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/orgs/personal`, {
    method: "POST",
    headers: authHeaders(jwt),
  });
  if (!res.ok) throw new UserError(res.status, "", "org");
  return (await res.json()) as MyOrg;
}

export async function listOrgMembers(jwt: string, orgId: number): Promise<OrgMember[]> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/orgs/${orgId}/members`, {
    headers: authHeaders(jwt),
  });
  if (!res.ok) throw new UserError(res.status, "", "org");
  return ((await res.json()) as { members: OrgMember[] }).members;
}

/**
 * AQU-485: discriminated result for the org roster fetch, distinguishing
 * "not an org member at all" from "org policy hides the roster" — both are
 * 403s server-side, but surfaces that render the Members page need to show
 * "hidden by org policy" rather than a generic error or an empty roster.
 * Prefer this over `listOrgMembers` wherever that distinction matters.
 */
export type OrgRosterResult =
  | { kind: "ok"; members: OrgMember[] }
  | { kind: "no-access" }
  | { kind: "roster-hidden" };

/**
 * GET /api/v2/orgs/:orgId/members, preserving the AQU-485
 * roster-hidden-by-policy signal (`rosterHidden: true` in the 403 body).
 */
export async function fetchOrgRoster(jwt: string, orgId: number): Promise<OrgRosterResult> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/orgs/${orgId}/members`, {
    headers: authHeaders(jwt),
  });
  if (res.status === 403) {
    const body = (await res.json().catch(() => null)) as { rosterHidden?: boolean } | null;
    return body?.rosterHidden ? { kind: "roster-hidden" } : { kind: "no-access" };
  }
  if (!res.ok) throw new UserError(res.status, "", "org");
  const members = ((await res.json()) as { members: OrgMember[] }).members;
  return { kind: "ok", members };
}

export async function addOrgMember(
  jwt: string, orgId: number, username: string, role: number
): Promise<OrgMember> {
  const res = await fetch(`${FRONTIER_BASE}/api/v2/orgs/${orgId}/members`, {
    method: "POST",
    headers: authHeaders(jwt),
    body: JSON.stringify({ username, role }),
  });
  await throwIfElevationRequired(res, "org");
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new UserError(res.status, text, "org");
  }
  return (await res.json()) as OrgMember;
}

/**
 * Grant several people the same-or-per-person role on an org in ONE request
 * (AQU-736). Non-atomic — returns the per-person `results` in request order.
 */
export async function addOrgMembers(
  jwt: string, orgId: number, members: Array<{ username: string; role: number }>
): Promise<MemberGrantResult[]> {
  const res = await fetch(`${FRONTIER_BASE}/api/v2/orgs/${orgId}/members`, {
    method: "POST",
    headers: authHeaders(jwt),
    body: JSON.stringify({ members }),
  });
  await throwIfElevationRequired(res, "org");
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new UserError(res.status, text, "org");
  }
  return ((await res.json()) as { results: MemberGrantResult[] }).results;
}

export async function removeOrgMember(
  jwt: string, orgId: number, userId: number
): Promise<void> {
  const res = await fetch(`${FRONTIER_BASE}/api/v2/orgs/${orgId}/members/${userId}`, {
    method: "DELETE",
    headers: authHeaders(jwt),
  });
  await throwIfElevationRequired(res, "org");
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new UserError(res.status, text, "org");
  }
}

/**
 * AQU-1993: why leaving was refused. Both reasons are actionable, so the UI
 * says which one it was instead of showing a bare 409.
 */
export class LeaveOrgBlockedError extends Error {
  readonly reason: "last_owner" | "cannot_leave_personal_org"
  constructor(reason: "last_owner" | "cannot_leave_personal_org") {
    super(reason)
    this.name = "LeaveOrgBlockedError"
    this.reason = reason
  }
}

/**
 * DELETE /api/v2/orgs/:orgId/members/me — leave the organization yourself
 * (AQU-1993). Distinct from `removeOrgMember`, which is the owner-only
 * moderation route and refuses self-removal.
 *
 * Leaving drops the org-wide role and the caller's team rows in that org. A
 * project they were added to individually still reaches them — they leave
 * each of those with `leaveProject`.
 */
export async function leaveOrg(jwt: string, orgId: number): Promise<void> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/orgs/${orgId}/members/me`, {
    method: "DELETE",
    headers: authHeaders(jwt),
  })
  if (res.status === 409) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null
    if (body?.error === "last_owner" || body?.error === "cannot_leave_personal_org") {
      throw new LeaveOrgBlockedError(body.error)
    }
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "")
    throw new UserError(res.status, text, "org")
  }
}

export async function listOrgMemberProjects(
  jwt: string, orgId: number, userId: number
): Promise<OrgMemberProject[]> {
  const res = await fetch(
    `${FRONTIER_BASE}/api/v2/orgs/${orgId}/members/${userId}/projects`,
    { headers: authHeaders(jwt) }
  );
  if (!res.ok) throw new UserError(res.status, "", "org");
  return ((await res.json()) as { projects: OrgMemberProject[] }).projects;
}

/**
 * DELETE /api/v2/projects/:projectId/invites/:token — revoke a pending invite.
 * Server returns `{ removed: boolean }` (idempotent: removed=false when the
 * token doesn't match anything pending, e.g. it was already redeemed or
 * revoked elsewhere). 403 throws.
 */
export async function revokeProjectInvite(
  jwt: string,
  projectId: string,
  token: string
): Promise<boolean> {
  const res = await fetch(
    `${FRONTIER_BASE}/api/v2/projects/${encodeURIComponent(
      projectId
    )}/invites/${encodeURIComponent(token)}`,
    { method: "DELETE", headers: authHeaders(jwt) }
  );
  await throwIfElevationRequired(res, "invite");
  if (!res.ok) {
    throw new UserError(res.status, "", "invite");
  }
  return ((await res.json()) as { removed: boolean }).removed;
}
