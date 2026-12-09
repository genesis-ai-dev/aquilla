import { describe, it, expect, beforeEach, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { ExpiredSessionGate, isSessionGuardedPath } from "./ExpiredSessionGate"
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
vi.mock("@/lib/offline/connectivity", () => ({
  useDesktopConnectivity: () => connectivity,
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

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ExpiredSessionGate />
      <Routes>
        <Route path="/login" element={<LoginProbe />} />
        <Route path="*" element={<div>app shell</div>} />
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
