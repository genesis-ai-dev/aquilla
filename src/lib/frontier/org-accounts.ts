/**
 * Accounts an organization creates for its own people, and their rescue
 * (auth-worker routes/org-accounts.ts). A created account has no password:
 * the member chooses one from a link mailed to them. Rescue mints a new
 * set-password link for an account the organization created.
 */
import { UserError } from "@/lib/errors/user-error"
import { FRONTIER_BASE } from "./auth"
import { fetchWithTimeout } from "./orgs"

function authHeaders(jwt: string): HeadersInit {
  return { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" }
}

export interface CreatedOrgAccount {
  userId: number
  username: string
  email: string
  role: number
  /** False when the setup mail did not go out: nothing is on its way. */
  emailSent: boolean
}

/** The server's `code` on a refusal (`account_exists`, `rate_limited`, …), or null. */
export function orgAccountErrorCode(err: unknown): string | null {
  if (!(err instanceof UserError) || !err.raw) return null
  try {
    const code = (JSON.parse(err.raw) as { code?: unknown }).code
    return typeof code === "string" ? code : null
  } catch {
    return null
  }
}

export async function createOrgAccount(
  jwt: string,
  orgId: number,
  account: { username: string; email: string; role: number },
): Promise<CreatedOrgAccount> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/orgs/${orgId}/accounts`, {
    method: "POST",
    headers: authHeaders(jwt),
    body: JSON.stringify(account),
  })
  if (!res.ok) throw new UserError(res.status, await res.text().catch(() => ""), "org")
  return (await res.json()) as CreatedOrgAccount
}

export interface RescuableAccount {
  userId: string
  username: string
  /** False until the member has chosen a first password. */
  passwordSet: boolean
}

/** The accounts this caller may rescue. Empty for anyone below Maintainer. */
export async function listRescuableAccounts(jwt: string, orgId: number): Promise<RescuableAccount[]> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/orgs/${orgId}/accounts`, { headers: authHeaders(jwt) })
  if (res.status === 403) return []
  if (!res.ok) throw new UserError(res.status, "", "org")
  return ((await res.json()) as { accounts: RescuableAccount[] }).accounts
}

export interface RescueResult {
  username: string
  emailSent: boolean
  /** Null when the server withheld it (see `linkWithheld`). */
  link: string | null
  linkWithheld: "outside_access" | null
}

export async function rescueOrgAccount(jwt: string, orgId: number, userId: string): Promise<RescueResult> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/orgs/${orgId}/accounts/${encodeURIComponent(userId)}/rescue`,
    { method: "POST", headers: authHeaders(jwt), body: "{}" },
  )
  if (!res.ok) throw new UserError(res.status, await res.text().catch(() => ""), "org")
  return (await res.json()) as RescueResult
}
