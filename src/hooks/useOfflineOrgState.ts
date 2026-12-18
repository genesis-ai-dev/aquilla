// Desktop: OrgContext's offline state — whether the org lists showing are the
// copy last loaded online (org-directory-cache.ts), and what an expired session
// does with that copy. The fetches read and set it; see OrgContext.tsx.
import { useCallback, useEffect, useRef, useState } from "react"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import { useServerReachability } from "@/lib/offline/server-reachability"
import { useConnectivityWaitOver } from "@/lib/offline/connectivity-wait"
import { readOrgDirectory, type CachedGuestOrg, type OrgDirectoryCache } from "@/lib/offline/org-directory-cache"
import { expiredCacheMode, type ExpiredCacheMode } from "@/lib/offline/org-directory-fallback"
import { useJwtExpired } from "@/hooks/useJwtExpired"
import { isJwtExpired } from "@/lib/frontier/auth"

export interface OfflineOrgState {
  /** The org list showing is this account's cached copy. */
  orgsFromCache: boolean
  /** Show (or stop showing) the cached org list for the current account. */
  setOrgsFromCache: (fromCache: boolean) => void
  /**
   * Read by the fetches at call time: a retry from the cached lists keeps them
   * on screen instead of dropping consumers into their loading state.
   */
  isRetryingFromCache: () => boolean
  /** Guest orgs from the cache; non-null only while the directory fails. */
  cachedGuestOrgs: CachedGuestOrg[] | null
  setCachedGuestOrgs: (guestOrgs: CachedGuestOrg[] | null) => void
  /** Desktop only: the lists last loaded online for this account. */
  readCache: () => OrgDirectoryCache | null
  /** Turns true when the token's `exp` passes (a re-render, not a poll). */
  jwtExpired: boolean
  /**
   * A dependency of the fetches only: each re-decides at call time, so a retry
   * tick that lands after `exp` but before the re-render still sees the session
   * as expired *and* knows whether the cache applies.
   */
  expiredCache: ExpiredCacheMode
}

export function useOfflineOrgState({ jwt, username }: { jwt: string | null; username: string | null }): OfflineOrgState {
  // Held as the account whose cached lists are showing, not a boolean: after an
  // account switch the previous account's cached view must not count as the
  // new account's, or its first load would be treated as a retry from it.
  const [cacheOwner, setCacheOwner] = useState<string | null>(null)
  // Held with the account they were set for, like `cacheOwner`: a switch must
  // not show the previous account's guest orgs as the new one's while its own
  // directory is still out. A fetch started for the previous account sets them
  // under that account, so a late answer can't leak across either.
  const [guestCache, setGuestCache] = useState<{ owner: string | null; orgs: CachedGuestOrg[] } | null>(null)
  const setCachedGuestOrgs = useCallback((orgs: CachedGuestOrg[] | null) => {
    setGuestCache(orgs ? { owner: username, orgs } : null)
  }, [username])
  const cachedGuestOrgs = guestCache != null && guestCache.owner === username ? guestCache.orgs : null
  const cacheOwnerRef = useRef<string | null>(null)
  useEffect(() => { cacheOwnerRef.current = cacheOwner }, [cacheOwner])

  const setOrgsFromCache = useCallback((fromCache: boolean) => {
    const owner = fromCache ? username : null
    // Also the ref, at once: a fetch that settles before React commits (the
    // directory failing just after `/orgs` answered in the same retry) must
    // see that the retry has left the cache, not the value from the last commit.
    cacheOwnerRef.current = owner
    setCacheOwner(owner)
  }, [username])
  const isRetryingFromCache = useCallback(
    () => cacheOwnerRef.current != null && cacheOwnerRef.current === username,
    [username],
  )
  const readCache = useCallback(
    () => (isTauriRuntime() && username ? readOrgDirectory(username) : null),
    [username],
  )

  // Re-renders when the token's `exp` passes, so the fetches re-run and pick
  // the cached view (or sign-in) then, not on some later unrelated render.
  // Desktop only: nothing on the web acts on it (every offline path is gated
  // on the desktop app), so a web tab is not re-rendered at `exp`.
  const jwtExpired = useJwtExpired(isTauriRuntime() ? jwt : null)
  // The fetches decide with the live clock (`isJwtExpired`), and `jwtExpired`
  // can lag it — a launch with a token that is already expired renders once
  // before the flag catches up. Deciding the dependency from the flag alone
  // left it at "skip" through that gap: a fetch that waited for the probe was
  // never re-run when the probe then reported offline. The clock is read only
  // here, alongside the probe, so it re-decides whenever the probe moves — in
  // `expiredCacheNow`, whose arguments include the probe: read inline, the
  // React Compiler caches it on `jwt` and `jwtExpired` alone, and a probe
  // change would reuse the stale answer.
  const online = useServerReachability()
  const waitOver = useConnectivityWaitOver()
  const expiredCache = expiredCacheNow(jwt, jwtExpired, online, waitOver)

  return {
    orgsFromCache: cacheOwner != null && cacheOwner === username,
    setOrgsFromCache,
    isRetryingFromCache,
    cachedGuestOrgs,
    setCachedGuestOrgs,
    readCache,
    jwtExpired,
    expiredCache,
  }
}

/** The expired-session cache mode, reading the clock on every call. */
function expiredCacheNow(
  jwt: string | null, jwtExpired: boolean, online: boolean | null, waitOver: boolean,
): ExpiredCacheMode {
  return expiredCacheMode(jwtExpired || (jwt != null && isJwtExpired(jwt)), online, waitOver)
}
