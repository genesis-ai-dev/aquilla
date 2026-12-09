// Desktop: the org lists a user last loaded online, so starting the app with no
// connection still gets them from the org switcher to a downloaded project.
//
// The org routes gate on `listMyOrgs` and the project directory, both
// server-only; offline they failed and every org page was a dead end. This
// keeps the last good answer per user and per device (localStorage) — a
// convenience, not data: losing it just means the offline org pages are
// unavailable, as before. Only read when the server can't be reached.
import type { OrgSummary } from "@/lib/frontier/orgs"
import { UserError } from "@/lib/errors/user-error"

export interface CachedGuestOrg {
  id: number
  name: string | null
}

export interface OrgDirectoryCache {
  orgs: OrgSummary[]
  guestOrgs: CachedGuestOrg[]
}

const storageKey = (username: string) => `aquilla.offline.orgDirectory.${username}`

export function rememberOrgDirectory(username: string, directory: OrgDirectoryCache): void {
  try {
    localStorage.setItem(storageKey(username), JSON.stringify(directory))
  } catch {
    /* storage unavailable — the org pages just won't open offline */
  }
}

/** Sign-out / account removal: the org names should not outlive the account here. */
export function forgetOrgDirectory(username: string): void {
  try {
    localStorage.removeItem(storageKey(username))
  } catch {
    /* storage unavailable — nothing was kept */
  }
}

/** Signing out of every account. */
export function forgetAllOrgDirectories(): void {
  try {
    const prefix = storageKey("")
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (key?.startsWith(prefix)) keys.push(key)
    }
    for (const key of keys) localStorage.removeItem(key)
  } catch {
    /* storage unavailable — nothing was kept */
  }
}

export function readOrgDirectory(username: string): OrgDirectoryCache | null {
  try {
    const raw = localStorage.getItem(storageKey(username))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<OrgDirectoryCache> | null
    if (!Array.isArray(parsed?.orgs) || !Array.isArray(parsed.guestOrgs)) return null
    const orgs = parsed.orgs.filter(
      (org): org is OrgSummary => typeof org?.id === "number" && typeof org.role?.level === "number",
    )
    const guestOrgs = parsed.guestOrgs
      .filter((org): org is CachedGuestOrg => typeof org?.id === "number")
      .map((org) => ({ id: org.id, name: typeof org.name === "string" ? org.name : null }))
    return { orgs, guestOrgs }
  } catch {
    return null
  }
}

/**
 * Whether a failed org/directory load should show (or keep showing) the cached
 * lists rather than an error.
 *
 * A request that never got an answer (offline, timeout) always falls back. A
 * {@link UserError} is the server answering, so a first load shows it. But once
 * on the cached view, a 5xx from the edge while the origin is down is not an
 * answer about these lists — the Rust probe calls any HTTP response "online",
 * so a retry would otherwise swap the downloaded projects for an error card.
 * Only an auth answer (401/403) leaves the cached view then.
 */
export function keepsCachedView(error: unknown, retryingFromCache: boolean): boolean {
  if (!(error instanceof UserError)) return true
  if (!retryingFromCache) return false
  return error.category !== "session-expired" && error.category !== "forbidden"
}
