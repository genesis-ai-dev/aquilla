// Desktop: when the org lists and project directory come from the server, and
// when they fall back to the copy last loaded online (org-directory-cache.ts).
//
// Pure decisions for OrgContext. Each fetch there asks one of these and applies
// the answer; none of them touches React state or storage.
import { UserError } from "@/lib/errors/user-error"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import { serverReachability } from "@/lib/offline/server-reachability"
import { isConnectivityWaitOver } from "@/lib/offline/connectivity-wait"
import type { OrgSummary } from "@/lib/frontier/orgs"
import type { CachedGuestOrg } from "@/lib/offline/org-directory-cache"
import type { CloudProjectSummary } from "@/lib/sync/cloud-projects"

/** Whether an expired session shows the cached lists: yes, not yet, or no. */
export type ExpiredCacheMode = "use" | "wait" | "skip"

/**
 * Desktop, expired session: the cached lists stand in only while the probe
 * says offline. Online, sign-in follows (ExpiredSessionGate); before the first
 * probe, wait rather than paint either answer — but only for a bounded time,
 * matching the gate: a probe that never reports falls through to sign-in
 * instead of an endless loading overlay.
 */
export function expiredCacheMode(expired: boolean, online: boolean | null, waitOver: boolean): ExpiredCacheMode {
  if (!isTauriRuntime() || !expired) return "skip"
  if (online === false) return "use"
  return online == null && !waitOver ? "wait" : "skip"
}

/** {@link expiredCacheMode} for a session already known to be expired, read now. */
export function currentExpiredCacheMode(): ExpiredCacheMode {
  return expiredCacheMode(true, serverReachability.current(), isConnectivityWaitOver())
}

export type ExpiredSessionOutcome<T> =
  | { kind: "wait" }
  | { kind: "cache"; value: T }
  | { kind: "none" }

/**
 * An expired session (AQU-885: no request is spent on it). Shows the cached
 * value when the mode allows and there is one; waits for the probe when it
 * hasn't reported; otherwise nothing, and sign-in follows.
 */
export function decideExpiredSession<T>(cached: T | null, mode: ExpiredCacheMode): ExpiredSessionOutcome<T> {
  if (cached == null) return { kind: "none" }
  if (mode === "wait") return { kind: "wait" }
  if (mode === "use") return { kind: "cache", value: cached }
  return { kind: "none" }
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

export type OrgFailureOutcome =
  | { kind: "cache"; orgs: OrgSummary[] }
  | { kind: "error"; message: string; sessionExpired: boolean }

/** A failed `listMyOrgs`: the cached org list, or the error to show. */
export function decideOrgFailure(
  error: unknown,
  cachedOrgs: OrgSummary[] | null,
  retryingFromCache: boolean,
): OrgFailureOutcome {
  if (cachedOrgs && keepsCachedView(error, retryingFromCache)) return { kind: "cache", orgs: cachedOrgs }
  return {
    kind: "error",
    message: error instanceof Error ? error.message : String(error),
    sessionExpired: error instanceof UserError && error.category === "session-expired",
  }
}

/**
 * A failed project directory: the cached guest orgs to keep, or null.
 *
 * They stand in on any failure but an auth answer. They are only shown while
 * the org list is cached too (`offline`), so this needn't wait to learn how
 * `/orgs` went (the two race): when `/orgs` answered, this is a directory
 * failure like any other and the error is what shows. When it didn't, a 5xx
 * here is no more an answer about these lists than for `/orgs`, and dropping
 * them would hide the downloaded guest-org projects' orgs.
 */
export function decideGuestOrgsOnFailure(
  error: unknown,
  cachedGuestOrgs: CachedGuestOrg[] | null,
): CachedGuestOrg[] | null {
  return cachedGuestOrgs && keepsCachedView(error, true) ? cachedGuestOrgs : null
}

/**
 * AQU-473: orgs reached only through a project grant, derived from the project
 * directory. Offline the directory is empty, so the cached guest orgs stand in
 * (`cachedGuestOrgs` is non-null only then); memberships always win.
 */
export function deriveGuestOrgs(
  orgs: OrgSummary[],
  accessibleProjects: CloudProjectSummary[],
  cachedGuestOrgs: CachedGuestOrg[] | null,
): CachedGuestOrg[] {
  const memberOrgIds = new Set(orgs.map((o) => o.id))
  if (cachedGuestOrgs) return cachedGuestOrgs.filter((g) => !memberOrgIds.has(g.id))
  const seen = new Map<number, CachedGuestOrg>()
  for (const p of accessibleProjects) {
    if (p.orgId == null || memberOrgIds.has(p.orgId)) continue
    if (!seen.has(p.orgId)) seen.set(p.orgId, { id: p.orgId, name: p.orgName ?? null })
  }
  return Array.from(seen.values())
}
