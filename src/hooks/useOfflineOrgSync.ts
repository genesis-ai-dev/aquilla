// Desktop: keeps OrgContext's cached org lists current — saves the last good
// online answer, and retries the server while the cached copy is showing.
import { useEffect } from "react"
import type { OrgSummary } from "@/lib/frontier/orgs"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import { desktopConnectivity } from "@/lib/offline/connectivity"
import { rememberOrgDirectory, type CachedGuestOrg } from "@/lib/offline/org-directory-cache"

/** Desktop: how often the cached (offline) lists retry the server. */
export const OFFLINE_RETRY_MS = 30_000

export interface OfflineOrgSyncInput {
  username: string | null
  jwt: string | null
  jwtExpired: boolean
  /** The cached lists are showing. */
  offline: boolean
  /** Both lists loaded from the server for this `jwt`, without errors. */
  settledOnline: boolean
  orgs: OrgSummary[]
  guestOrgs: CachedGuestOrg[]
  retryOrgLoad: () => Promise<void>
  /** Show the offline view from the lists on screen, without a request. */
  enterOfflineView: (guestOrgs: CachedGuestOrg[]) => void
}

export function useOfflineOrgSync({
  username, jwt, jwtExpired, offline, settledOnline, orgs, guestOrgs, retryOrgLoad, enterOfflineView,
}: OfflineOrgSyncInput): void {
  // Keep the last good lists for offline use.
  useEffect(() => {
    if (!isTauriRuntime() || !username || !jwt || jwtExpired) return
    if (offline || !settledOnline) return
    rememberOrgDirectory(username, { orgs, guestOrgs })
  }, [username, jwt, jwtExpired, offline, settledOnline, orgs, guestOrgs])

  // Going offline mid-session: the lists on screen loaded fine, but the pages
  // past them need the server, and nothing re-fetches until a reload. Switch
  // to the offline view when the probe measures the connection going away —
  // from the lists already showing, with no doomed request (which a stalled
  // network would hold for the whole directory timeout). Only a change counts:
  // a probe that reads "offline" while the server answers anyway must not
  // pull the view back each time a retry leaves it.
  useEffect(() => {
    if (!isTauriRuntime() || !jwt || jwtExpired || offline || !settledOnline) return
    return desktopConnectivity.subscribe((online) => {
      if (online === false) enterOfflineView(guestOrgs)
    })
  }, [jwt, jwtExpired, offline, settledOnline, guestOrgs, enterOfflineView])

  // Leave the cached lists once the server answers again. The change event
  // covers a reconnect; the timer covers a failure the probe never saw (a blip
  // between its polls, a timeout, a captive portal) — or a reconnect retry
  // that failed — after which no change event will come.
  useEffect(() => {
    if (!offline || !jwt || jwtExpired) return
    const unsubscribe = desktopConnectivity.subscribe((online) => {
      if (online) void retryOrgLoad()
    })
    const timer = setInterval(() => {
      if (desktopConnectivity.current() !== false) void retryOrgLoad()
    }, OFFLINE_RETRY_MS)
    return () => {
      unsubscribe()
      clearInterval(timer)
    }
  }, [offline, jwt, jwtExpired, retryOrgLoad])
}
