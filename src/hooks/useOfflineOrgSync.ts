// Desktop: keeps OrgContext's cached org lists current — saves the last good
// online answer, and retries the server while the cached copy is showing.
import { useEffect } from "react"
import type { OrgSummary } from "@/lib/frontier/orgs"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import { serverReachability, type OfflineEpisode } from "@/lib/offline/server-reachability"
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
  /**
   * The offline stretch (`serverReachability.offlineEpisode()`) that was in
   * progress when `/orgs` or the directory last got a server answer.
   */
  serverAnsweredIn: () => OfflineEpisode | null
  /** Show the offline view from the lists on screen, without a request. */
  enterOfflineView: (guestOrgs: CachedGuestOrg[]) => void
}

export function useOfflineOrgSync({
  username, jwt, jwtExpired, offline, settledOnline, directoryFailed, orgs, guestOrgs, retryOrgLoad, serverAnsweredIn, enterOfflineView,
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
  // to the offline view from the lists already showing, with no doomed
  // request (which a stalled network would hold for the whole directory
  // timeout), once all of these hold:
  //
  // - the server reads unreachable (the probe, confirmed from the web view —
  //   server-reachability.ts — so a probe that can't see a network the app
  //   uses doesn't count), and has for OFFLINE_CONFIRM_MS, so a blip doesn't
  //   swap the view out from under the user;
  // - the server hasn't answered since that reading began: an answer says the
  //   reading is wrong, and a retry that left the offline view while it still
  //   reads offline must not be pulled straight back;
  // - the session loaded online (`loadedOnline`), with a saved copy behind it.
  //
  // Checked from state, on every run and every change: nothing here depends
  // on having been listening at the moment the connection went, so a drop
  // during a load, a reload or an effect re-run can't be missed.
  useEffect(() => {
    if (!isTauriRuntime() || !jwt || jwtExpired || offline || !loadedOnline) return
    let confirm: ReturnType<typeof setTimeout> | null = null
    const check = () => {
      if (confirm != null) clearTimeout(confirm)
      confirm = null
      if (serverReachability.current() !== false) return
      const stretch = serverReachability.offlineEpisode()
      if (stretch == null || stretch === serverAnsweredIn()) return
      const wait = stretch.since + OFFLINE_CONFIRM_MS - Date.now()
      if (wait > 0) {
        confirm = setTimeout(check, wait)
        return
      }
      // Only with a saved copy behind it. The offline view is the cached
      // lists: with none saved (the directory never settled online), the
      // next failed retry has nothing to fall back to and swaps it for an
      // error card — and an expired token for a sign-in page that can't
      // work offline. Staying on the server's view is the lesser failure.
      if (!username || readOrgDirectory(username) == null) return
      enterOfflineView(guestOrgs)
    }
    const unsubscribe = serverReachability.subscribe(check)
    check()
    return () => {
      unsubscribe()
      if (confirm != null) clearTimeout(confirm)
    }
  }, [username, jwt, jwtExpired, offline, loadedOnline, guestOrgs, enterOfflineView, serverAnsweredIn])

  // Leave the cached lists once the server answers again. The change event
  // covers a reconnect; the timer covers a failure the probe never saw (a blip
  // between its polls, a timeout, a captive portal) — or a reconnect retry
  // that failed — after which no change event will come.
  //
  // A token that expires while the cached view is up gets one reload instead,
  // which re-decides from the probe: the cache stays only while it reads
  // offline, otherwise sign-in follows. Nothing else re-runs the loads then —
  // the expired-cache mode they key on is "skip" both before `exp` and after
  // it when the probe doesn't read offline (the cached view came from a
  // timeout or a captive portal), so they would stay on the cached lists.
  useEffect(() => {
    if (!offline || !jwt) return
    if (jwtExpired) {
      void retryOrgLoad()
      return
    }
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
