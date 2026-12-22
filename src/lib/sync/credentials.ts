// Client lib for the external API credentials (personal access tokens)
// endpoints (auth-worker, AQU-533 §2 "Trust model").
//
// Mirrors usage.ts / credits.ts: AUTH_BASE + fetchWithTimeout + Authorization
// header, thrown Error on non-OK responses. See auth-worker/src/routes/credentials.ts
// for the server-side contract (READ ONLY from this repo's ownership boundary).

import { AUTH_BASE } from "../frontier/auth"
import { fetchWithTimeout } from "../frontier/orgs"

export interface TokenExpiry {
  id: string
  days: 1 | 7
  count?: number
  others?: { id: string; days: 1 | 7 }[]
  expiresAt: string
  prefix: string
  oauth: boolean
}

export type ExpiredToken = { id: string; prefix: string; oauth: boolean; retried: boolean; failureVersion?: string }
export type ExpiryNotices = { next: TokenExpiry | null; expired?: ExpiredToken[] }

export async function nextTokenExpiry(jwt: string): Promise<ExpiryNotices> {
  const response = await fetchWithTimeout(`${AUTH_BASE}/api/v2/credentials/next-expiry`, {
    headers: { Authorization: `Bearer ${jwt}` },
  })
  if (!response.ok) throw new Error(`Token reminder unavailable: HTTP ${response.status}`)
  return response.json()
}

type NoticeAction = { id: string; acknowledged: boolean } | {
  ids: string[]
  failureVersions?: Record<string, string>
  upcoming?: Pick<TokenExpiry, "id" | "days" | "others">
}

export async function updateTokenNotice(jwt: string, action: NoticeAction) {
  const path = "ids" in action ? "dismiss-notices" : `${encodeURIComponent(action.id)}/acknowledgement`
  const response = await fetchWithTimeout(`${AUTH_BASE}/api/v2/credentials/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
    body: JSON.stringify(action),
  })
  if (!response.ok) throw new Error(`Token reminder update failed: HTTP ${response.status}`)
}

export type CredentialMode = "ask" | "act"

/** AQU-1242: the token's write ceiling. `"read"` refuses every write surface on
 *  the Agent API; `"write"` is the original grant and the server-side default. */
export type CredentialAccess = "read" | "write"

/** Public credential DTO — never includes the token hash or plaintext. */
export interface ApiCredential {
  id: string
  name: string
  mode: CredentialMode
  /** AQU-1242: `"read"` means this token cannot change anything, whatever its
   *  mode says. Compare against `"read"` rather than `"write"` — an auth-worker
   *  deployed before this field existed omits it, and the permissive value is
   *  the one that must survive that gap. */
  access: CredentialAccess
  /** Org scope, if any. Stored as TEXT server-side (see migration 0054). */
  orgId: string | null
  orgIds?: string[]
  /** Project scope, if any. */
  projectId: string | null
  tokenPrefix: string
  createdAt: string
  expiresAt: string | null
  lastUsedAt: string | null
  revokedAt: string | null
  /** AQU-1180: does this token see real human identities in agent-facing
   *  responses? Off unless an owner deliberately turned it on. */
  pii: boolean
  /** Opt-in: may this org-scoped act token create projects in its org without
   *  per-project human approval? Off unless an org owner deliberately opted in. */
  canCreateProjects?: boolean
  /** An app connected through OAuth (ChatGPT, Zapier). Optional: an older
   *  auth-worker omits it, and treating that as a plain token is harmless. */
  oauth?: boolean
  acknowledged?: boolean
}

export interface MintCredentialInput {
  name: string
  mode: CredentialMode
  /** AQU-1242: omit for `"write"` (the server's default). `"read"` + mode
   *  `"act"` is rejected server-side as a contradiction. */
  access?: CredentialAccess
  orgId?: string
  projectId?: string
  /** ISO-8601 timestamp; omit for "never expires". */
  expiresAt?: string
  /** AQU-1180: expose translator names/user ids to the agent. Omit for the
   *  safe default (pseudonymous ids). Server-side this requires OWNER of the
   *  scoped org/project and 403s otherwise. */
  pii?: boolean
  /** Opt-in: allow this org-scoped act write token to commit CreateProject in
   *  its scoped org without per-project human approval. Requires org OWNER. */
  canCreateProjects?: boolean
}

export interface MintCredentialResult {
  /** The plaintext `aqk_…` token — returned exactly once, never again. */
  token: string
  credential: ApiCredential
}

/** GET /api/v2/credentials — the caller's own credentials, newest first. */
export async function listCredentials(jwt: string): Promise<ApiCredential[]> {
  const res = await fetchWithTimeout(`${AUTH_BASE}/api/v2/credentials`, {
    headers: { Authorization: `Bearer ${jwt}` },
  })
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new Error(`credentials list failed: HTTP ${res.status} — ${body.slice(0, 200)}`)
  }
  return ((await res.json()) as { credentials: ApiCredential[] }).credentials
}

/**
 * POST /api/v2/credentials — mint a new credential. The server enforces the
 * scope/autonomy rules (see credentials.ts); this client just forwards the
 * request and propagates any error.
 */
export async function mintCredential(
  jwt: string,
  input: MintCredentialInput,
): Promise<MintCredentialResult> {
  const res = await fetchWithTimeout(`${AUTH_BASE}/api/v2/credentials`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${jwt}`,
    },
    body: JSON.stringify(input),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new Error(`credentials mint failed: HTTP ${res.status} — ${body.slice(0, 200)}`)
  }
  return (await res.json()) as MintCredentialResult
}

/** DELETE /api/v2/credentials/:id — revoke a credential. Idempotent server-side. */
export async function revokeCredential(jwt: string, id: string): Promise<void> {
  const res = await fetchWithTimeout(
    `${AUTH_BASE}/api/v2/credentials/${encodeURIComponent(id)}`,
    { method: "DELETE", headers: { Authorization: `Bearer ${jwt}` } },
  )
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new Error(`credentials revoke failed: HTTP ${res.status} — ${body.slice(0, 200)}`)
  }
}
