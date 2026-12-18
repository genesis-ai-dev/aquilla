import { describe, it, expect, beforeEach, vi } from "vitest"
import { act, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { ExpiredSessionGate, isSessionGuardedPath } from "./ExpiredSessionGate"
import { offlineOrgViewPath } from "@/lib/offline/offline-org-view-path"
import type { FrontierSession } from "@/lib/frontier/types"
import { rememberOrgDirectory } from "@/lib/offline/org-directory-cache"

// AQU-885. `isJwtExpired` is exercised for real — only the stored session is
// faked, since the whole point is that expiry is decided from the token alone.
let accountsValue: { active: FrontierSession | null; loading: boolean } = {
  active: null,
  loading: false,
}
vi.mock("@/hooks/useAccounts", () => ({
  useAccounts: () => accountsValue,
}))
vi.mock("@/lib/frontier/session-store", () => ({
  loadActiveSession: () => Promise.resolve(accountsValue.active),
}))
// The launch's decision while pending; null once it has settled (as outside
// the desktop app, where it settles false at once).
let offlineResume: Promise<boolean> | null = null
vi.mock("@/lib/offline/launch-resume", () => ({
  pendingOfflineLaunchResume: () => offlineResume,
}))

// Desktop connectivity: null outside the app / before the first probe.
let desktop = false
let connectivity: boolean | null = null
vi.mock("@/lib/offline/is-tauri", () => ({ isTauriRuntime: () => desktop }))
vi.mock("@/lib/offline/server-reachability", () => ({
  useServerReachability: () => connectivity,
}))
// Whether the app has given up waiting for a first probe reading.
let connectivityWaitOver = false
vi.mock("@/lib/offline/connectivity-wait", () => ({
  useConnectivityWaitOver: () => connectivityWaitOver,
}))

/** Fake JWT with an `exp` claim `secondsFromNow` out. */
function fakeJwt(secondsFromNow: number): string {
  const exp = Math.floor(Date.now() / 1000) + secondsFromNow
  return `h.${btoa(JSON.stringify({ exp }))}.s`
}

function session(jwt: string): FrontierSession {
  return { jwt, username: "anna", createdAt: "2026-01-01T00:00:00Z" } as FrontierSession
}

/** Stands in for the login page and reports the ?next= it was handed. */
function LoginProbe() {
  const { search } = useLocation()
  return <div>login page{search}</div>
}

/** Stands in for the signed-in app and reports which route it is on. */
function AppShellProbe() {
  const { pathname } = useLocation()
  return (
    <div>
      <div>app shell</div>
      <span data-testid="path">{pathname}</span>
    </div>
  )
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ExpiredSessionGate />
      <Routes>
        <Route path="/login" element={<LoginProbe />} />
        <Route path="*" element={<AppShellProbe />} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  accountsValue = { active: null, loading: false }
  offlineResume = null
  desktop = false
  connectivity = null
  connectivityWaitOver = false
  localStorage.clear()
})

/** Org lists from an earlier online load — what the offline org pages show. */
function rememberOrgs() {
  rememberOrgDirectory("anna", { orgs: [], guestOrgs: [] })
}

describe("ExpiredSessionGate (AQU-885)", () => {
  it("sends a boot with an already-expired stored token to sign-in instead of the dashboard", async () => {
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    renderAt("/orgs/all")
    expect(await screen.findByText(/^login page/)).toBeInTheDocument()
    expect(screen.queryByText("app shell")).not.toBeInTheDocument()
  })

  it("preserves the originating route as ?next= so re-login lands back there", async () => {
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    renderAt("/orgs/7?tab=projects")
    expect(
      await screen.findByText(`login page?next=${encodeURIComponent("/orgs/7?tab=projects")}`),
    ).toBeInTheDocument()
  })

  it("leaves a valid unexpired session on the dashboard", () => {
    accountsValue = { active: session(fakeJwt(3600)), loading: false }
    renderAt("/orgs/all")
    expect(screen.getByText("app shell")).toBeInTheDocument()
  })

  it("does nothing while the stored session is still being read", () => {
    accountsValue = { active: null, loading: true }
    renderAt("/orgs/all")
    expect(screen.getByText("app shell")).toBeInTheDocument()
  })

  it("does nothing when there is no stored session at all", () => {
    renderAt("/orgs/all")
    expect(screen.getByText("app shell")).toBeInTheDocument()
  })

  it("leaves a malformed token alone rather than forcing a re-login it can't justify", () => {
    accountsValue = { active: session("not-a-jwt"), loading: false }
    renderAt("/orgs/all")
    expect(screen.getByText("app shell")).toBeInTheDocument()
  })

  it("does not bounce the invite flow, which carries its token in the URL", () => {
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    renderAt("/join/abc123")
    expect(screen.getByText("app shell")).toBeInTheDocument()
  })

  it("holds sign-in while a desktop launch reopens the downloaded project offline", async () => {
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    let settle: (resumed: boolean) => void = () => {}
    offlineResume = new Promise((resolve) => { settle = resolve })
    renderAt("/")
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getByText("app shell")).toBeInTheDocument()
    settle(true)
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByText(/^login page/)).not.toBeInTheDocument()
  })

  it("sends a desktop launch to sign-in when it doesn't reopen a project", async () => {
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    let settle: (resumed: boolean) => void = () => {}
    offlineResume = new Promise((resolve) => { settle = resolve })
    renderAt("/")
    settle(false)
    expect(await screen.findByText(/^login page/)).toBeInTheDocument()
  })

  it("holds sign-in on the org pages while the desktop app is offline", async () => {
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    rememberOrgs()
    desktop = true
    connectivity = false
    renderAt("/orgs/3/projects")
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getByText("app shell")).toBeInTheDocument()
    expect(screen.queryByText(/^login page/)).not.toBeInTheDocument()
  })

  it("sends the desktop app to sign-in once it is back online", async () => {
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    rememberOrgs()
    desktop = true
    connectivity = true
    renderAt("/orgs/3/projects")
    expect(await screen.findByText(/^login page/)).toBeInTheDocument()
  })

  it("holds sign-in on desktop until the first connectivity probe has answered", async () => {
    // An offline launch: the session check settles long before the probe.
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    rememberOrgs()
    desktop = true
    connectivity = null
    renderAt("/orgs/all")
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getByText("app shell")).toBeInTheDocument()
    expect(screen.queryByText(/^login page/)).not.toBeInTheDocument()
  })

  it("still sends pages with no offline view to sign-in while offline", async () => {
    // Only the org pages can show downloaded projects; holding elsewhere left
    // a server-only page that could not load and no way to sign in.
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    rememberOrgs()
    desktop = true
    connectivity = false
    renderAt("/shared")
    expect(await screen.findByText(/^login page/)).toBeInTheDocument()
  })

  it("moves a server-only org page to the org's projects page while offline", async () => {
    // Members, teams, settings, … can only fail offline; the projects page
    // lists what's downloaded.
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    rememberOrgs()
    desktop = true
    connectivity = false
    renderAt("/orgs/3/members")
    await waitFor(() => expect(screen.getByTestId("path").textContent).toBe("/orgs/3/projects"))
    expect(screen.queryByText(/^login page/)).not.toBeInTheDocument()
  })

  it("leaves a server-only org page where it is until offline is measured", async () => {
    // Connectivity unknown: if it turns out online, sign-in should come back
    // to the page the user was on.
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    rememberOrgs()
    desktop = true
    connectivity = null
    renderAt("/orgs/3/settings/identity")
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getByTestId("path").textContent).toBe("/orgs/3/settings/identity")
  })

  it("desktop, measured offline: acts on a session that lapses mid-visit when it lapses", async () => {
    // Expiry is a matter of the clock; nothing else re-renders the gate then.
    // With no org lists cached there is no offline view to hold, so it is sign-in.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      desktop = true
      connectivity = false
      // isJwtExpired allows 30 s of skew: this one lapses 2 s from now.
      accountsValue = { active: session(fakeJwt(32)), loading: false }
      renderAt("/orgs/all")
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
      expect(screen.getByText("app shell")).toBeInTheDocument()
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
      expect(await screen.findByText(/^login page/)).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it("desktop, measured offline: keeps working when the session lapses mid-visit with org lists cached", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      desktop = true
      connectivity = false
      rememberOrgs()
      accountsValue = { active: session(fakeJwt(32)), loading: false }
      renderAt("/orgs/all")
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
      expect(screen.getByText("app shell")).toBeInTheDocument()
      expect(screen.queryByText(/^login page/)).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it("desktop, reading never reported: leaves an open page alone when its session lapses, as online", async () => {
    // An older shell (or a probe that never reaches Rust) may be online; a
    // half-filled form must not be unmounted at `exp` just because the reading
    // is unknown.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      desktop = true
      connectivity = null
      connectivityWaitOver = true
      accountsValue = { active: session(fakeJwt(32)), loading: false }
      renderAt("/orgs/3/settings/identity")
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
      expect(screen.getByText("app shell")).toBeInTheDocument()
      expect(screen.queryByText(/^login page/)).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it("desktop, offline launch at the landing route: goes to the org page it resumes to", async () => {
    // `/` itself has no offline view: AppEntry only shows a loader for an
    // expired session, so holding there would spin until the connection returns.
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    rememberOrgs()
    desktop = true
    connectivity = false
    renderAt("/")
    await waitFor(() => expect(screen.getByTestId("path").textContent).toBe("/orgs/all"))
    expect(screen.queryByText(/^login page/)).not.toBeInTheDocument()
  })

  it("desktop, online: leaves an open page alone when its session lapses, as on the web", async () => {
    // A half-filled form (New project, …) must not be unmounted at `exp`.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      desktop = true
      connectivity = true
      accountsValue = { active: session(fakeJwt(32)), loading: false }
      renderAt("/orgs/all")
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
      expect(screen.getByText("app shell")).toBeInTheDocument()
      expect(screen.queryByText(/^login page/)).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it("web: leaves an open page alone when its session lapses; the next navigation signs in", async () => {
    // An idle tab must not be pulled away from a half-filled form at `exp`;
    // its next request meets the session-expired banner instead.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      accountsValue = { active: session(fakeJwt(32)), loading: false }
      renderAt("/orgs/all")
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
      expect(screen.getByText("app shell")).toBeInTheDocument()
      expect(screen.queryByText(/^login page/)).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it("stops holding sign-in once the first probe is overdue", async () => {
    // A probe that never reports (e.g. its URL never reached Rust) must not
    // strand the user with neither sign-in nor the offline pages.
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    rememberOrgs()
    desktop = true
    connectivity = null
    connectivityWaitOver = true
    renderAt("/orgs/all")
    expect(await screen.findByText(/^login page/)).toBeInTheDocument()
  })

  it("keeps holding sign-in while measured offline, however long that lasts", async () => {
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    rememberOrgs()
    desktop = true
    connectivity = false
    connectivityWaitOver = true
    renderAt("/orgs/all")
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByText(/^login page/)).not.toBeInTheDocument()
  })

  it("sends the desktop app to sign-in offline when no org lists were ever cached", async () => {
    // Nothing for the offline org pages to show: holding would strand the
    // user on an empty dashboard until the connection returns.
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    desktop = true
    connectivity = false
    renderAt("/orgs/all")
    expect(await screen.findByText(/^login page/)).toBeInTheDocument()
  })

  it("sends a later visit to the org page to sign-in after the launch already resumed", async () => {
    // The launch reopened the project, then the user came back to `/` —
    // that visit is not the launch, so the past resume must not hold sign-in.
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    offlineResume = null
    renderAt("/")
    expect(await screen.findByText(/^login page/)).toBeInTheDocument()
  })

  it("only waits on the launch resume from a launch landing page", async () => {
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    offlineResume = new Promise(() => {})
    renderAt("/orgs/7/members")
    expect(await screen.findByText(/^login page/)).toBeInTheDocument()
  })

  it("does not evict an expired session from the offline-capable project workspace", () => {
    accountsValue = { active: session(fakeJwt(-60)), loading: false }
    renderAt("/project/p1/editor")
    expect(screen.getByText("app shell")).toBeInTheDocument()
  })
})

describe("offlineOrgViewPath", () => {
  it("keeps the pages that list downloaded projects where they are", () => {
    for (const p of ["/orgs", "/orgs/all", "/orgs/3", "/orgs/3/", "/orgs/3/overview", "/orgs/3/projects"]) {
      expect(offlineOrgViewPath(p)).toBe(p)
    }
  })

  it("sends the landing routes to the org page they resume to", () => {
    for (const p of ["/", "/app"]) expect(offlineOrgViewPath(p)).toBe("/orgs/all")
  })

  it("moves the other org pages to that org's projects page", () => {
    for (const p of ["/orgs/3/members", "/orgs/3/teams/5", "/orgs/3/settings/identity", "/orgs/3/comments"]) {
      expect(offlineOrgViewPath(p)).toBe("/orgs/3/projects")
    }
  })

  it("has nothing for the routes with no offline view", () => {
    for (const p of ["/shared", "/admin", "/projects", "/projects/p1", "/orgs/all/members"]) {
      expect(offlineOrgViewPath(p)).toBeNull()
    }
  })
})

describe("isSessionGuardedPath", () => {
  it("guards the signed-in shell routes", () => {
    for (const p of ["/", "/app", "/shared", "/admin", "/orgs", "/orgs/all", "/orgs/7/members", "/projects", "/projects/p1"]) {
      expect(isSessionGuardedPath(p)).toBe(true)
    }
  })

  it("leaves public and offline-capable routes unguarded", () => {
    for (const p of [
      "/login",
      "/reset-password",
      "/verify-email",
      "/onboarding",
      "/join/tok",
      "/join-org/tok",
      "/link/tok",
      "/approve/cs1",
      "/preferences",
      "/project/p1/editor",
      "/project/p1/settings",
      "/project/p1/settings/audio",
      "/orgsomething",
    ]) {
      expect(isSessionGuardedPath(p)).toBe(false)
    }
  })
})
