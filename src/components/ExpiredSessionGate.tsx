/**
 * AQU-885: expired-JWT boot gate.
 *
 * The stored session keeps its JWT until some request 401s, so reloading after
 * the token lapsed booted the workspace normally, fired the organizations and
 * project-directory fetches with a dead token, and left the user on an empty
 * all-orgs dashboard with no org picker — even though the `exp` claim made the
 * expiry knowable client-side before any request went out.
 *
 * This gate reads the stored session at boot (and on account switch, since it
 * re-renders with the newly active session) and, on the signed-in shell routes,
 * redirects straight to `/login?next=<current path>`. `OrgProvider` runs the
 * same expiry check before its own fetches, so no doomed request is issued in
 * the render before the redirect lands.
 *
 * Deliberately narrow about where it redirects:
 *  - Public routes (`/login`, `/join/:token`, `/join-org/:token`, `/link/:token`,
 *    `/approve/:id`, `/verify-email`, …) are reachable signed-out and already
 *    handle an expired session in place (see JoinPage / JoinOrgPage). Bouncing
 *    them would drop the token carried in the URL.
 *  - Every route under `/project/:id/...`, including settings, stays available
 *    offline. Project settings hydrate from IDB and deliberately permit local
 *    edits while disconnected; these surfaces keep the expiry banner instead.
 *  - Desktop: a launch waits for OfflineLaunchResume first. Sign-in can't work
 *    offline, so a user whose session lapsed in the field is taken to their
 *    downloaded project instead; their edits queue until they sign in again.
 *  - Desktop, offline, with org lists cached from an earlier online load: no
 *    redirect at all. The org pages list the downloaded projects from them
 *    (OrgContext `offline`); sign-in follows once the connection is back.
 *    Only the home/overview/projects pages have that view; any other page
 *    under `/orgs/:id/` (members, teams, settings, …) is server-only, so it
 *    goes to its org's projects page instead. `/shared`, `/admin` and
 *    `/projects/*` have no offline view at all and still go to sign-in.
 *    Until the first probe has answered, connectivity is unknown and the
 *    redirect waits too: an offline launch would otherwise reach sign-in
 *    before the probe could say offline. That wait is bounded
 *    (CONNECTIVITY_UNKNOWN_WAIT_MS); a probe that never answers falls through
 *    to sign-in. With nothing cached there is no
 *    offline view to hold for, so sign-in comes at once as on the web.
 */

import { useEffect, useState } from "react"
import { Navigate, useLocation } from "react-router-dom"
import { useAccounts } from "@/hooks/useAccounts"
import { isJwtExpired } from "@/lib/frontier/auth"
import { useJwtExpired } from "@/hooks/useJwtExpired"
import { loadActiveSession } from "@/lib/frontier/session-store"
import { loginPath } from "@/lib/navigation/login-path"
import { isLaunchLandingPath } from "@/lib/offline/last-workspace"
import { pendingOfflineLaunchResume } from "@/lib/offline/launch-resume"
import { useServerReachability } from "@/lib/offline/server-reachability"
import { useConnectivityWaitOver } from "@/lib/offline/connectivity-wait"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import { readOrgDirectory } from "@/lib/offline/org-directory-cache"
import { offlineOrgViewPath } from "@/lib/offline/offline-org-view-path"

/**
 * How long a desktop launch holds the redirect for OfflineLaunchResume. Past
 * this (a store that never opens), the user gets sign-in as before.
 */
const OFFLINE_RESUME_WAIT_MS = 30_000

/** Signed-in routes whose whole purpose is server-backed account/org/project data. */
const GUARDED_EXACT = new Set(["/", "/app", "/shared", "/admin"])
const GUARDED_PREFIXES = ["/orgs", "/projects"]

/** True for the routes {@link ExpiredSessionGate} redirects away from. */
export function isSessionGuardedPath(pathname: string): boolean {
  if (GUARDED_EXACT.has(pathname)) return true
  return GUARDED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

export function ExpiredSessionGate() {
  const { active, loading } = useAccounts()
  const location = useLocation()
  // Desktop, measured offline: re-renders at `exp`, so a session that lapses
  // on the offline org view is caught then (and held there, below) rather
  // than on whatever render happens next. Otherwise — the web, the desktop app
  // online, and a reading still unknown — the gate keeps its old timing:
  // checked on render, i.e. at boot and on each navigation, so a window that
  // is (or may be) online is not pulled away from a half-filled form at
  // `exp`; its next request meets the session-expired banner instead. A
  // connection that drops after `exp` starts the timer, which reads expired at
  // once, so the offline view still takes over then; one that comes back
  // re-renders this with `online` true and the expiry is checked again.
  const online = useServerReachability()
  const atExp = isTauriRuntime() && online === false
  const expiredAtExp = useJwtExpired(atExp ? (active?.jwt ?? null) : null)
  const expired = atExp ? expiredAtExp : expiredOnPath(location.pathname, active?.jwt ?? null)

  const candidateJwt =
    !loading && active && expired && isSessionGuardedPath(location.pathname)
      ? active.jwt
      : null

  if (!candidateJwt) return null
  return (
    <ConfirmedExpiredRedirect
      jwt={candidateJwt}
      username={active?.username ?? null}
      pathname={location.pathname}
      next={location.pathname + location.search}
    />
  )
}

function ConfirmedExpiredRedirect({
  jwt,
  username,
  pathname,
  next,
}: {
  jwt: string
  username: string | null
  pathname: string
  next: string
}) {
  // Set once the expiry is confirmed, with whether this account has org lists
  // cached for offline. The cache is read there, in the effect, not during
  // render: it is localStorage, outside React, so a render-time read is one
  // the compiler can memoize on `username` and keep stale. Nothing writes it
  // while the session is expired (useOfflineOrgSync), so reading it when the
  // expiry is confirmed is reading it when it matters.
  const [confirmed, setConfirmed] = useState<{ hasCache: boolean } | null>(null)
  // Null outside the desktop app and before its first reading. On desktop with
  // cached org lists, only a measured "online" lets the redirect through.
  // Unknown is held only for a bounded time: a probe that never reports must
  // not strand the user without sign-in. "Offline" is the probe's reading
  // confirmed from the web view (server-reachability.ts): a probe that can't
  // see a network the app itself uses must not hold sign-in back.
  const online = useServerReachability()
  const waitOver = useConnectivityWaitOver()
  const offlineView = offlineOrgViewPath(pathname)
  const holdForConnectivity =
    isTauriRuntime() &&
    offlineView != null &&
    (online === false || (online == null && !waitOver)) &&
    confirmed?.hasCache === true

  useEffect(() => {
    let cancelled = false
    const confirm = () => {
      if (cancelled) return
      setConfirmed({ hasCache: isTauriRuntime() && username != null && readOrgDirectory(username) != null })
    }
    void loadActiveSession().then(async (stored) => {
      if (cancelled || stored?.jwt !== jwt || !isJwtExpired(stored.jwt)) return
      // If the launch reopens the last project, this gate unmounts as the
      // route leaves the guarded set; otherwise send the user to sign-in.
      // Only the launch itself waits: once it has decided, this is just a visit.
      const pending = isLaunchLandingPath(pathname) ? pendingOfflineLaunchResume() : null
      if (pending && (await within(pending, OFFLINE_RESUME_WAIT_MS))) return
      confirm()
    }).catch(confirm)
    return () => { cancelled = true }
  }, [jwt, username, pathname])

  if (!confirmed) return null
  if (holdForConnectivity) {
    // A server-only org page can't load offline; its org's projects page can.
    // Only once offline is measured: while unknown, a reconnect would rather
    // sign in back to the page the user was on.
    return online === false && offlineView != null && offlineView !== pathname
      ? <Navigate to={offlineView} replace />
      : null
  }
  // A locally expired JWT does not need an explicit reauth override: Login
  // already shows the form for it. Omitting the flag lets a token refreshed by
  // another tab between confirmation and navigation recover automatically.
  return <Navigate to={loginPath({ next })} replace />
}

/**
 * {@link isJwtExpired} with the path as an operand, so the React Compiler can't
 * memoize the answer on the JWT alone: expiry is a function of the clock, and
 * a navigation is when the gate re-checks it.
 */
function expiredOnPath(pathname: string, jwt: string | null): boolean {
  if (typeof pathname !== "string") throw new Error("unreachable: pathname is a string")
  return isJwtExpired(jwt)
}

function within(decision: Promise<boolean>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms)
  })
  return Promise.race([decision, timeout]).finally(() => clearTimeout(timer))
}
