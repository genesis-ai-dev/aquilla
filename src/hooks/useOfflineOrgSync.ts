// Desktop: keeps OrgContext's cached org lists current — saves the last good
// online answer, and retries the server while the cached copy is showing.
import { useEffect, useRef } from "react"
import type { OrgSummary } from "@/lib/frontier/orgs"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import { serverReachability } from "@/lib/offline/server-reachability"
import { isJwtExpired } from "@/lib/frontier/auth"
import { readOrgDirectory, rememberOrgDirectory, type CachedGuestOrg } from "@/lib/offline/org-directory-cache"

/** Desktop: how often the cached (offline) lists retry the server. */
export const OFFLINE_RETRY_MS = 30_000

/**
 * Desktop: how long the probe must keep reading offline before a session that
 * loaded online switches to the cached view. Longer than one Rust poll (10 s),
 * so a single missed poll — a Wi-Fi blip — corrects itself first.
 */
export const OFFLINE_CONFIRM_MS = 12_000

export interface OfflineOrgSyncInput {
  username: string | null
  jwt: string | null
  jwtExpired: boolean
  /** The cached lists are showing. */
  offline: boolean
  /** Both lists loaded from the server for this `jwt`, without errors. */
  settledOnline: boolean
  /**
   * The org list loaded from the server for this `jwt`, but the last directory
   * request failed. Still a session that loaded online: the switch to the
   * offline view stays armed (a reload during the outage fails exactly so).
   */
  directoryFailed: boolean
  orgs: OrgSummary[]
  guestOrgs: CachedGuestOrg[]
  retryOrgLoad: () => Promise<void>
  /** Show the offline view from the lists on screen, without a request. */
  enterOfflineView: (guestOrgs: CachedGuestOrg[]) => void
}

export function useOfflineOrgSync({
  username, jwt, jwtExpired, offline, settledOnline, directoryFailed, orgs, guestOrgs, retryOrgLoad, enterOfflineView,
}: OfflineOrgSyncInput): void {
  const loadedOnline = settledOnline || directoryFailed
  // Keep the last good lists for offline use. `isJwtExpired(jwt)` is checked
  // here too, not just `jwtExpired`: that flag can lag the token's `exp` (a
  // laptop waking from sleep), and a refresh in that gap settles with the
  // expired session's empty lists — saving them would wipe the offline copy.
  useEffect(() => {
    if (!isTauriRuntime() || !username || !jwt || jwtExpired || isJwtExpired(jwt)) return
    if (offline || !settledOnline) return
    rememberOrgDirectory(username, { orgs, guestOrgs })
  }, [username, jwt, jwtExpired, offline, settledOnline, orgs, guestOrgs])

  // Going offline mid-session: the lists on screen loaded fine, but the pages
  // past them need the server, and nothing re-fetches until a reload. Switch
  // to the offline view when the probe measures the connection going away —
  // from the lists already showing, with no doomed request (which a stalled
  // network would hold for the whole directory timeout). Only a change counts:
  // a reading of "offline" while the server answers anyway must not pull the
  // view back each time a retry leaves it. (The reading is the probe's,
  // confirmed from the web view — server-reachability.ts — so a probe that
  // can't see a network the app uses doesn't trigger this at all.) And only a lasting one:
  // the reading must hold for OFFLINE_CONFIRM_MS, so a blip doesn't swap the
  // view out from under the user.
  //
  // When the probe first read offline is kept across re-runs of the effect:
  // its inputs change while the timer runs (a revalidation flips
  // `settledOnline`, the guest list is rebuilt), and the subscription only
  // reports changes — a re-run that dropped the timer would never hear
  // "offline" again. It is cleared on a reading of online, and once the
  // offline view is showing, so leaving that view still waits for a change.
  //
  // The subscription stays up while the lists are still loading, too, only
  // without arming: a drop while `/api/v2/projects` is out (the outage that
  // then times it out) is a change heard then or never. It is noted here, and
  // the timer picks it up once the session counts as loaded online.
  const offlineSinceRef = useRef<number | null>(null)
  useEffect(() => {
    if (offline) offlineSinceRef.current = null
    if (!isTauriRuntime() || !jwt || jwtExpired || offline) return
    let confirm: ReturnType<typeof setTimeout> | null = null
    const cancel = () => {
      if (confirm != null) clearTimeout(confirm)
      confirm = null
    }
    const arm = () => {
      const since = offlineSinceRef.current ?? Date.now()
      offlineSinceRef.current = since
      confirm = setTimeout(() => {
        confirm = null
        if (serverReachability.current() !== false) return
        // Only with a saved copy behind it. The offline view is the cached
        // lists: with none saved (the directory never settled online), the
        // next failed retry has nothing to fall back to and swaps it for an
        // error card — and an expired token for a sign-in page that can't
        // work offline. Staying on the server's view is the lesser failure.
        if (!username || readOrgDirectory(username) == null) return
        offlineSinceRef.current = null
        enterOfflineView(guestOrgs)
      }, Math.max(0, since + OFFLINE_CONFIRM_MS - Date.now()))
    }
    const unsubscribe = serverReachability.subscribe((online) => {
      if (online !== false) {
        offlineSinceRef.current = null
        return cancel()
      }
      if (!loadedOnline) {
        offlineSinceRef.current ??= Date.now()
        return
      }
      if (confirm == null) arm()
    })
    // A reading of offline that started before this run: pick its timer up.
    if (loadedOnline && offlineSinceRef.current != null && confirm == null) {
      if (serverReachability.current() === false) arm()
      else offlineSinceRef.current = null
    }
    return () => {
      unsubscribe()
      cancel()
    }
  }, [username, jwt, jwtExpired, offline, loadedOnline, guestOrgs, enterOfflineView])

  // Leave the cached lists once the server answers again. The change event
  // covers a reconnect; the timer covers a failure the probe never saw (a blip
  // between its polls, a timeout, a captive portal) — or a reconnect retry
  // that failed — after which no change event will come.
  useEffect(() => {
    if (!offline || !jwt || jwtExpired) return
    const unsubscribe = serverReachability.subscribe((online) => {
      if (online) void retryOrgLoad()
    })
    const timer = setInterval(() => {
      if (serverReachability.current() !== false) void retryOrgLoad()
    }, OFFLINE_RETRY_MS)
    return () => {
      unsubscribe()
      clearInterval(timer)
    }
  }, [offline, jwt, jwtExpired, retryOrgLoad])
}
