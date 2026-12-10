// Desktop: OrgContext's offline state — whether the org lists showing are the
// copy last loaded online (org-directory-cache.ts), and what an expired session
// does with that copy. The fetches read and set it; see OrgContext.tsx.
import { useCallback, useEffect, useRef, useState } from "react"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import { useDesktopConnectivity } from "@/lib/offline/connectivity"
import { useConnectivityWaitOver } from "@/lib/offline/connectivity-wait"
import { readOrgDirectory, type CachedGuestOrg, type OrgDirectoryCache } from "@/lib/offline/org-directory-cache"
import { expiredCacheMode, type ExpiredCacheMode } from "@/lib/offline/org-directory-fallback"
import { useJwtExpired } from "@/hooks/useJwtExpired"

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
  const [cachedGuestOrgs, setCachedGuestOrgs] = useState<CachedGuestOrg[] | null>(null)
  const cacheOwnerRef = useRef<string | null>(null)
  useEffect(() => { cacheOwnerRef.current = cacheOwner }, [cacheOwner])

  const setOrgsFromCache = useCallback((fromCache: boolean) => {
    setCacheOwner(fromCache ? username : null)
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
  const jwtExpired = useJwtExpired(jwt)
  const expiredCache = expiredCacheMode(jwtExpired, useDesktopConnectivity(), useConnectivityWaitOver())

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
