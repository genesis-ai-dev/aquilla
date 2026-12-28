import { describe, it, expect, beforeEach, vi } from "vitest"
import { useSyncExternalStore } from "react"
import { render, screen, waitFor, act } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { OrgProvider, useActiveOrg } from "./OrgContext"
import { UserError, errorText } from "@/lib/errors/user-error"
import { readOrgDirectory, rememberOrgDirectory } from "@/lib/offline/org-directory-cache"
import { CONNECTIVITY_UNKNOWN_WAIT_MS, resetConnectivityWaitForTests } from "@/lib/offline/connectivity-wait"
import { OFFLINE_CONFIRM_MS } from "@/hooks/useOfflineOrgSync"
import { clearSessionExpired, onSessionExpired } from "@/lib/errors/session-expired-signal"
import { clearSession, saveSession } from "@/lib/frontier/session-store"

// Desktop: the org lists fall back to the last online load when the server
// can't be reached, so an offline launch can still reach downloaded projects.

if (typeof globalThis.localStorage === "undefined") {
  const map = new Map<string, string>()
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
      setItem: (k: string, v: string) => { map.set(k, String(v)) },
      removeItem: (k: string) => { map.delete(k) },
      clear: () => { map.clear() },
      key: (i: number) => Array.from(map.keys())[i] ?? null,
      get length() { return map.size },
    },
  })
}

vi.mock("@/lib/offline/is-tauri", () => ({ isTauriRuntime: () => true }))

const connectivityListeners = new Set<(online: boolean | null) => void>()
let currentConnectivity: boolean | null = null
// Like the real store: a new stretch each time the reading turns offline.
let currentEpisode: { since: number } | null = null
// Declarations, not consts: vi.mock is hoisted above them.
function currentFake() {
  return currentConnectivity
}
function episodeFake() {
  return currentConnectivity === false ? currentEpisode : null
}
function subscribeFake(listener: (online: boolean | null) => void) {
  connectivityListeners.add(listener)
  return () => { connectivityListeners.delete(listener) }
}
vi.mock("@/lib/offline/server-reachability", () => ({
  serverReachability: { current: currentFake, subscribe: subscribeFake, offlineEpisode: episodeFake },
  useServerReachability: () => useSyncExternalStore(subscribeFake, currentFake),
}))

// Under the React Compiler `useJwtExpired` is memoized on its tick, so it can
// lag the token's `exp` (up to its 15 s wall-clock check after a wake). Vitest
// runs without the compiler; this pins the hook's answer to stand in for that.
const jwtExpiredOverride = vi.hoisted(() => ({ value: null as boolean | null }))
vi.mock("@/hooks/useJwtExpired", async (importActual) => {
  const actual = await importActual<typeof import("@/hooks/useJwtExpired")>()
  return {
    useJwtExpired: (jwt: string | null) => {
      const real = actual.useJwtExpired(jwt)
      return jwtExpiredOverride.value ?? real
    },
  }
})

function reportConnectivity(online: boolean | null) {
  if (online === false && currentConnectivity !== false) currentEpisode = { since: Date.now() }
  currentConnectivity = online
  act(() => { for (const listener of [...connectivityListeners]) listener(online) })
}

const LIVE_JWT = "header.eyJleHAiOjk5OTk5OTk5OTl9.sig"
// exp: 1 (1970)
const EXPIRED_JWT = "header.eyJleHAiOjF9.sig"
// Same far-future exp, different token: a second account.
const OTHER_LIVE_JWT = "header.eyJleHAiOjk5OTk5OTk5OTl9.other"

const sessionState = {
  session: { jwt: LIVE_JWT, username: "anna", createdAt: "x" },
  loading: false,
}
vi.mock("@/hooks/useFrontierSession", () => ({ useFrontierSession: () => sessionState }))

const listMyOrgs = vi.fn()
vi.mock("@/lib/frontier/orgs", () => ({ listMyOrgs: (...a: unknown[]) => listMyOrgs(...a) }))

const fetchAccessibleProjects = vi.fn()
vi.mock("@/lib/sync/cloud-projects", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/sync/cloud-projects")>()),
  fetchAccessibleProjectsResult: (...a: unknown[]) => fetchAccessibleProjects(...a),
}))

const memberOrg = { id: 1, name: "Acme", role: { level: 300, name: "translator" } }
const guestProject = { id: "p9", name: "Shared", gitlabProjectId: null, orgId: 9, orgName: "Guesthouse" }

function Probe() {
  const {
    orgs, guestOrgs, error, accessibleProjectsError, offline, isLoading, accessibleProjectsLoading,
    refreshAccessibleProjects, accessibleProjects,
  } = useActiveOrg()
  return (
    <div>
      <button data-testid="refresh-projects" onClick={() => { void refreshAccessibleProjects() }} />
      <span data-testid="orgs">{orgs.map((o) => o.name).join(",")}</span>
      <span data-testid="guests">{guestOrgs.map((o) => o.name).join(",")}</span>
      <span data-testid="projects">{accessibleProjects.map((p) => p.name).join(",")}</span>
      <span data-testid="error">{error ?? "none"}</span>
      <span data-testid="projects-error">{accessibleProjectsError ?? "none"}</span>
      <span data-testid="offline">{offline ? "yes" : "no"}</span>
      <span data-testid="settled">{!isLoading && !accessibleProjectsLoading ? "yes" : "no"}</span>
    </div>
  )
}

function renderProvider() {
  return render(
    <MemoryRouter initialEntries={["/orgs/all"]}>
      <OrgProvider><Probe /></OrgProvider>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  localStorage.clear()
  listMyOrgs.mockReset()
  fetchAccessibleProjects.mockReset()
  connectivityListeners.clear()
  currentConnectivity = null
  currentEpisode = null
  sessionState.session = { jwt: LIVE_JWT, username: "anna", createdAt: "x" }
  jwtExpiredOverride.value = null
  vi.useRealTimers()
  resetConnectivityWaitForTests()
})

describe("OrgProvider offline fallback (desktop)", () => {
  it("remembers the lists from an online load", async () => {
    listMyOrgs.mockResolvedValue([memberOrg])
    fetchAccessibleProjects.mockResolvedValue({ ok: true, projects: [guestProject] })
    renderProvider()
    await waitFor(() => expect(readOrgDirectory("anna")).toEqual({
      orgs: [memberOrg],
      guestOrgs: [{ id: 9, name: "Guesthouse" }],
    }))
    expect(screen.getByTestId("offline").textContent).toBe("no")
  })

  it("serves the remembered lists when the server can't be reached", async () => {
    rememberOrgDirectory("anna", { orgs: [memberOrg], guestOrgs: [{ id: 9, name: "Guesthouse" }] })
    listMyOrgs.mockRejectedValue(new TypeError("Failed to fetch"))
    fetchAccessibleProjects.mockResolvedValue({ ok: false, reason: "unreachable" })
    renderProvider()
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))
    expect(screen.getByTestId("orgs").textContent).toBe("Acme")
    expect(screen.getByTestId("guests").textContent).toBe("Guesthouse")
    expect(screen.getByTestId("error").textContent).toBe("none")
    expect(screen.getByTestId("projects-error").textContent).toBe("none")
  })

  it("bounds the directory request, which the offline view waits for", async () => {
    // A stalled network would otherwise hold the directory — and so the
    // offline view — until WebKit's own ~60 s timeout.
    listMyOrgs.mockResolvedValue([memberOrg])
    fetchAccessibleProjects.mockResolvedValue({ ok: true, projects: [] })
    renderProvider()
    await waitFor(() => expect(fetchAccessibleProjects).toHaveBeenCalled())
    const opts = fetchAccessibleProjects.mock.calls[0][4] as { timeoutMs: number; keepWaiting: () => boolean }
    expect(opts.timeoutMs).toBe(15_000)
    // …but only once the probe reads offline. Reading online, or not yet
    // (launch, an older shell), a slow directory build keeps waiting.
    currentConnectivity = true
    expect(opts.keepWaiting()).toBe(true)
    currentConnectivity = null
    expect(opts.keepWaiting()).toBe(true)
    currentConnectivity = false
    expect(opts.keepWaiting()).toBe(false)
  })

  it("still reports a server error, which the cache can't answer for", async () => {
    rememberOrgDirectory("anna", { orgs: [memberOrg], guestOrgs: [] })
    listMyOrgs.mockRejectedValue(new UserError(500, "", "org"))
    fetchAccessibleProjects.mockResolvedValue({ ok: true, projects: [] })
    renderProvider()
    await waitFor(() => expect(screen.getByTestId("error").textContent).not.toBe("none"))
    expect(screen.getByTestId("offline").textContent).toBe("no")
  })

  it("reports the failure as before with nothing remembered", async () => {
    listMyOrgs.mockRejectedValue(new TypeError("Failed to fetch"))
    fetchAccessibleProjects.mockResolvedValue({ ok: false, reason: "unreachable" })
    renderProvider()
    // AQU-3025: shown in words, not as thrown.
    const shown = errorText(new TypeError("Failed to fetch"))
    expect(shown).not.toBe("Failed to fetch")
    await waitFor(() => expect(screen.getByTestId("error").textContent).toBe(shown))
    expect(screen.getByTestId("offline").textContent).toBe("no")
  })

  it("reloads from the server when the connection comes back", async () => {
    rememberOrgDirectory("anna", { orgs: [memberOrg], guestOrgs: [] })
    listMyOrgs.mockRejectedValueOnce(new TypeError("Failed to fetch"))
    fetchAccessibleProjects.mockResolvedValueOnce({ ok: false, reason: "unreachable" })
    renderProvider()
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))

    const renamed = { ...memberOrg, name: "Acme Translation" }
    listMyOrgs.mockResolvedValue([renamed])
    fetchAccessibleProjects.mockResolvedValue({ ok: true, projects: [] })
    reportConnectivity(true)
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("no"))
    await waitFor(() => expect(screen.getByTestId("orgs").textContent).toBe("Acme Translation"))
    await waitFor(() => expect(readOrgDirectory("anna")?.orgs).toEqual([renamed]))
  })

  // Losing the connection with the app open: nothing re-fetches until a
  // reload, so without this the org pages stayed on the server's view and
  // every page past them showed "Load failed".
  it("switches to the offline view when the connection drops mid-session", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    listMyOrgs.mockResolvedValue([memberOrg])
    fetchAccessibleProjects.mockResolvedValue({ ok: true, projects: [guestProject] })
    reportConnectivity(true)
    renderProvider()
    await waitFor(() => expect(readOrgDirectory("anna")).not.toBeNull())
    expect(screen.getByTestId("offline").textContent).toBe("no")

    reportConnectivity(false)
    // Not on the first reading: it has to last.
    await act(async () => { await vi.advanceTimersByTimeAsync(OFFLINE_CONFIRM_MS - 1_000) })
    expect(screen.getByTestId("offline").textContent).toBe("no")
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))
    expect(screen.getByTestId("orgs").textContent).toBe("Acme")
    expect(screen.getByTestId("guests").textContent).toBe("Guesthouse")
    expect(screen.getByTestId("settled").textContent).toBe("yes")
    // From the lists on screen: no request a stalled network could hold.
    expect(listMyOrgs).toHaveBeenCalledTimes(1)
    expect(fetchAccessibleProjects).toHaveBeenCalledTimes(1)

    reportConnectivity(true)
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("no"))
    expect(screen.getByTestId("guests").textContent).toBe("Guesthouse")
  })

  async function dropMidSession() {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    listMyOrgs.mockResolvedValue([memberOrg])
    fetchAccessibleProjects.mockResolvedValue({ ok: true, projects: [guestProject] })
    reportConnectivity(true)
    renderProvider()
    await waitFor(() => expect(readOrgDirectory("anna")).not.toBeNull())
    reportConnectivity(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(OFFLINE_CONFIRM_MS) })
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))
    expect(screen.getByTestId("projects").textContent).toBe("Shared")
  }

  it.each([
    ["gets no answer", { ok: false, reason: "unreachable" }, new TypeError("Failed to fetch")],
    ["gets a 5xx from the edge", { ok: false, reason: "error", status: 503 }, new UserError(503, "", "org")],
  ])("keeps the last online directory for held pages when a retry %s", async (_label, directory, orgsError) => {
    await dropMidSession()

    listMyOrgs.mockRejectedValue(orgsError)
    fetchAccessibleProjects.mockResolvedValue(directory)
    reportConnectivity(true)
    await waitFor(() => expect(fetchAccessibleProjects).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByTestId("settled").textContent).toBe("yes"))
    expect(screen.getByTestId("offline").textContent).toBe("yes")
    expect(screen.getByTestId("projects").textContent).toBe("Shared")
  })

  it("drops the held directory when a retry from the offline view gets an auth answer for it", async () => {
    await dropMidSession()

    listMyOrgs.mockRejectedValue(new TypeError("Failed to fetch"))
    fetchAccessibleProjects.mockResolvedValue({ ok: false, reason: "forbidden" })
    reportConnectivity(true)
    await waitFor(() => expect(fetchAccessibleProjects).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByTestId("settled").textContent).toBe("yes"))
    expect(screen.getByTestId("offline").textContent).toBe("yes")
    expect(screen.getByTestId("projects").textContent).toBe("")
  })

  it("drops the last online directory when a retry gets the org list back but no directory", async () => {
    await dropMidSession()

    // Both answers land before React commits: the directory's failure must
    // already see that the retry left the cache when `/orgs` answered.
    let answerOrgs: (orgs: unknown) => void = () => {}
    let answerDirectory: (r: unknown) => void = () => {}
    listMyOrgs.mockReturnValue(new Promise((resolve) => { answerOrgs = resolve }))
    fetchAccessibleProjects.mockReturnValue(new Promise((resolve) => { answerDirectory = resolve }))
    reportConnectivity(true)
    await waitFor(() => expect(fetchAccessibleProjects).toHaveBeenCalledTimes(2))
    await act(async () => {
      answerOrgs([memberOrg])
      await Promise.resolve()
      answerDirectory({ ok: false, reason: "unreachable" })
    })
    await waitFor(() => expect(screen.getByTestId("settled").textContent).toBe("yes"))
    expect(screen.getByTestId("offline").textContent).toBe("no")
    expect(screen.getByTestId("projects-error").textContent).not.toBe("none")
    expect(screen.getByTestId("projects").textContent).toBe("")
  })

  it("drops the last online directory when a retry's directory fails before the org list comes back", async () => {
    await dropMidSession()

    // The reverse order: the directory fails while the view is still cached
    // (so it keeps the last list), then `/orgs` answers and leaves the cache.
    let answerOrgs: (orgs: unknown) => void = () => {}
    listMyOrgs.mockReturnValue(new Promise((resolve) => { answerOrgs = resolve }))
    fetchAccessibleProjects.mockResolvedValue({ ok: false, reason: "unreachable" })
    reportConnectivity(true)
    await waitFor(() => expect(screen.getByTestId("projects-error").textContent).toBe("none"))
    await waitFor(() => expect(fetchAccessibleProjects).toHaveBeenCalledTimes(2))
    await act(async () => { await Promise.resolve() })
    expect(screen.getByTestId("offline").textContent).toBe("yes")
    expect(screen.getByTestId("projects").textContent).toBe("Shared")

    await act(async () => { answerOrgs([memberOrg]) })
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("no"))
    expect(screen.getByTestId("projects-error").textContent).not.toBe("none")
    expect(screen.getByTestId("projects").textContent).toBe("")
  })

  it("drops the last online directory when a retry gets an auth answer", async () => {
    await dropMidSession()

    listMyOrgs.mockRejectedValue(new UserError(403, "", "org"))
    fetchAccessibleProjects.mockResolvedValue({ ok: false, reason: "forbidden" })
    reportConnectivity(true)
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("no"))
    await waitFor(() => expect(screen.getByTestId("projects").textContent).toBe(""))
  })

  it("stays on the server's view when the server answers during the confirm window", async () => {
    // The reading says unreachable, the server just answered: the reading is
    // wrong. Until it changes, it must not take the view offline.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    listMyOrgs.mockResolvedValue([memberOrg])
    fetchAccessibleProjects.mockResolvedValue({ ok: true, projects: [guestProject] })
    reportConnectivity(true)
    renderProvider()
    await waitFor(() => expect(readOrgDirectory("anna")).not.toBeNull())

    reportConnectivity(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(OFFLINE_CONFIRM_MS / 2) })
    act(() => { screen.getByTestId("refresh-projects").click() })
    await waitFor(() => expect(fetchAccessibleProjects).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByTestId("settled").textContent).toBe("yes"))
    await act(async () => { await vi.advanceTimersByTimeAsync(OFFLINE_CONFIRM_MS) })
    expect(screen.getByTestId("offline").textContent).toBe("no")

    // A later drop is a new reading, and counts.
    reportConnectivity(true)
    reportConnectivity(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(OFFLINE_CONFIRM_MS) })
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))
  })

  it("keeps counting toward the switch when the lists reload during the confirm window", async () => {
    // A reload in the window re-runs the watcher; the switch must land when
    // the first reading's window ends, not a full window after the reload.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    listMyOrgs.mockResolvedValue([memberOrg])
    fetchAccessibleProjects.mockResolvedValue({ ok: true, projects: [guestProject] })
    reportConnectivity(true)
    renderProvider()
    await waitFor(() => expect(readOrgDirectory("anna")).not.toBeNull())

    reportConnectivity(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(OFFLINE_CONFIRM_MS / 2) })
    let resolveReload: (value: unknown) => void = () => {}
    fetchAccessibleProjects.mockReturnValueOnce(new Promise((resolve) => { resolveReload = resolve }))
    act(() => { screen.getByTestId("refresh-projects").click() })
    await waitFor(() => expect(screen.getByTestId("settled").textContent).toBe("no"))
    await act(async () => { resolveReload({ ok: false, reason: "unreachable" }) })
    await waitFor(() => expect(screen.getByTestId("settled").textContent).toBe("yes"))
    expect(screen.getByTestId("offline").textContent).toBe("no")

    await act(async () => { await vi.advanceTimersByTimeAsync(OFFLINE_CONFIRM_MS / 2) })
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))
  })

  it("still switches when a directory reload fails during the outage", async () => {
    // Seen in tauri dev: a reload in the confirm window fails (the network is
    // gone), which set an error and disarmed the switch for good — the page
    // stayed on the online view with nothing left to retry.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    listMyOrgs.mockResolvedValue([memberOrg])
    fetchAccessibleProjects.mockResolvedValue({ ok: true, projects: [guestProject] })
    reportConnectivity(true)
    renderProvider()
    await waitFor(() => expect(readOrgDirectory("anna")).not.toBeNull())

    reportConnectivity(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(OFFLINE_CONFIRM_MS / 2) })
    fetchAccessibleProjects.mockResolvedValueOnce({ ok: false, reason: "unreachable" })
    act(() => { screen.getByTestId("refresh-projects").click() })
    await waitFor(() => expect(screen.getByTestId("projects-error").textContent).not.toBe("none"))
    expect(screen.getByTestId("offline").textContent).toBe("no")

    await act(async () => { await vi.advanceTimersByTimeAsync(OFFLINE_CONFIRM_MS / 2) })
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))
    // The failure wiped the directory; the guest orgs come from the cache,
    // and held pages still get the last list the server answered.
    expect(screen.getByTestId("guests").textContent).toBe("Guesthouse")
    expect(screen.getByTestId("orgs").textContent).toBe("Acme")
    expect(screen.getByTestId("projects").textContent).toBe("Shared")
  })

  it("switches when the connection drops while the directory is still loading", async () => {
    // The drop lands before the session counts as loaded online; the probe
    // only reports changes, so a watcher not yet listening would never hear
    // it, and the directory's timeout would leave the AQU-883 error card.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    rememberOrgDirectory("anna", { orgs: [memberOrg], guestOrgs: [{ id: 9, name: "Guesthouse" }] })
    listMyOrgs.mockResolvedValue([memberOrg])
    let answerDirectory: (r: unknown) => void = () => {}
    fetchAccessibleProjects.mockReturnValue(new Promise((resolve) => { answerDirectory = resolve }))
    reportConnectivity(true)
    renderProvider()
    await waitFor(() => expect(screen.getByTestId("orgs").textContent).toBe("Acme"))

    reportConnectivity(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(OFFLINE_CONFIRM_MS) })
    expect(screen.getByTestId("offline").textContent).toBe("no")
    await act(async () => { answerDirectory({ ok: false, reason: "unreachable" }) })
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))
    expect(screen.getByTestId("guests").textContent).toBe("Guesthouse")
    expect(screen.getByTestId("projects-error").textContent).toBe("none")
  })

  it("stays on the server's view when the connection drops with nothing remembered", async () => {
    // The directory never settled online (the AQU-883 state), so nothing was
    // saved: an offline view from the lists on screen would give way to an
    // error card on the next failed retry, or to sign-in once the token lapsed.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    listMyOrgs.mockResolvedValue([memberOrg])
    fetchAccessibleProjects.mockResolvedValue({ ok: false, reason: "unreachable" })
    reportConnectivity(true)
    renderProvider()
    await waitFor(() => expect(screen.getByTestId("projects-error").textContent).not.toBe("none"))
    expect(readOrgDirectory("anna")).toBeNull()

    reportConnectivity(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(OFFLINE_CONFIRM_MS * 2) })
    expect(screen.getByTestId("offline").textContent).toBe("no")
    expect(screen.getByTestId("orgs").textContent).toBe("Acme")
  })

  it("ignores a probe blip that recovers before the switch is confirmed", async () => {
    // One missed poll on flaky Wi-Fi must not swap the view (and, through
    // OrgRouteGate, the page) out from under the user.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    listMyOrgs.mockResolvedValue([memberOrg])
    fetchAccessibleProjects.mockResolvedValue({ ok: true, projects: [] })
    reportConnectivity(true)
    renderProvider()
    await waitFor(() => expect(readOrgDirectory("anna")).not.toBeNull())

    reportConnectivity(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(screen.getByTestId("offline").textContent).toBe("no")
    reportConnectivity(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(OFFLINE_CONFIRM_MS * 2) })
    expect(screen.getByTestId("offline").textContent).toBe("no")
  })

  it("doesn't overwrite the remembered lists while the expiry flag lags the token", async () => {
    // Waking from sleep online: the token has lapsed but `useJwtExpired` has
    // not re-rendered yet. A refresh in that gap settles the expired session's
    // empty lists "online" — those must not replace the offline copy.
    rememberOrgDirectory("anna", { orgs: [memberOrg], guestOrgs: [{ id: 9, name: "Guesthouse" }] })
    jwtExpiredOverride.value = false
    currentConnectivity = true
    sessionState.session = { jwt: EXPIRED_JWT, username: "anna", createdAt: "x" }
    renderProvider()
    await waitFor(() => expect(screen.getByTestId("settled").textContent).toBe("yes"))
    await act(async () => {})
    expect(screen.getByTestId("orgs").textContent).toBe("")
    expect(readOrgDirectory("anna")).toEqual({
      orgs: [memberOrg],
      guestOrgs: [{ id: 9, name: "Guesthouse" }],
    })
  })

  it("stays on the server's view when the probe already read offline but the server answered", async () => {
    // A probe that is wrong (or stale) must not take a working session
    // offline; only a measured change does.
    reportConnectivity(false)
    listMyOrgs.mockResolvedValue([memberOrg])
    fetchAccessibleProjects.mockResolvedValue({ ok: true, projects: [] })
    renderProvider()
    await waitFor(() => expect(readOrgDirectory("anna")).not.toBeNull())
    await act(async () => {})
    expect(screen.getByTestId("offline").textContent).toBe("no")
  })

  it("keeps the offline view while a retry is in flight", async () => {
    rememberOrgDirectory("anna", { orgs: [memberOrg], guestOrgs: [{ id: 9, name: "Guesthouse" }] })
    listMyOrgs.mockRejectedValueOnce(new TypeError("Failed to fetch"))
    fetchAccessibleProjects.mockResolvedValueOnce({ ok: false, reason: "unreachable" })
    renderProvider()
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))

    let failOrgs: (e: Error) => void = () => {}
    listMyOrgs.mockReturnValue(new Promise((_, reject) => { failOrgs = reject }))
    fetchAccessibleProjects.mockReturnValue(new Promise(() => {}))
    reportConnectivity(true)
    await waitFor(() => expect(listMyOrgs).toHaveBeenCalledTimes(2))
    expect(screen.getByTestId("offline").textContent).toBe("yes")
    expect(screen.getByTestId("guests").textContent).toBe("Guesthouse")
    // Not loading either: OrgRouteGate would swap the page for its overlay.
    expect(screen.getByTestId("settled").textContent).toBe("yes")

    await act(async () => { failOrgs(new TypeError("Failed to fetch")) })
    expect(screen.getByTestId("offline").textContent).toBe("yes")
    expect(screen.getByTestId("settled").textContent).toBe("yes")
  })

  it("keeps the offline view when a retry gets a 5xx from the edge", async () => {
    // The probe calls any HTTP response "online", so a retry can land while
    // the origin is still down behind the edge.
    rememberOrgDirectory("anna", { orgs: [memberOrg], guestOrgs: [{ id: 9, name: "Guesthouse" }] })
    listMyOrgs.mockRejectedValueOnce(new TypeError("Failed to fetch"))
    fetchAccessibleProjects.mockResolvedValueOnce({ ok: false, reason: "unreachable" })
    renderProvider()
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))

    listMyOrgs.mockRejectedValue(new UserError(503, "", "org"))
    fetchAccessibleProjects.mockResolvedValue({ ok: false, reason: "error", status: 503 })
    reportConnectivity(true)
    await waitFor(() => expect(listMyOrgs).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(fetchAccessibleProjects).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByTestId("settled").textContent).toBe("yes"))
    expect(screen.getByTestId("offline").textContent).toBe("yes")
    expect(screen.getByTestId("orgs").textContent).toBe("Acme")
    expect(screen.getByTestId("guests").textContent).toBe("Guesthouse")
    expect(screen.getByTestId("error").textContent).toBe("none")
  })

  it("leaves the offline view when a retry gets an auth answer", async () => {
    rememberOrgDirectory("anna", { orgs: [memberOrg], guestOrgs: [] })
    listMyOrgs.mockRejectedValueOnce(new TypeError("Failed to fetch"))
    fetchAccessibleProjects.mockResolvedValueOnce({ ok: false, reason: "unreachable" })
    renderProvider()
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))

    listMyOrgs.mockRejectedValue(new UserError(403, "", "org"))
    fetchAccessibleProjects.mockResolvedValue({ ok: false, reason: "forbidden" })
    reportConnectivity(true)
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("no"))
    expect(screen.getByTestId("error").textContent).not.toBe("none")
  })

  it("waits for the directory still in flight when a retry gets the org list back", async () => {
    rememberOrgDirectory("anna", { orgs: [memberOrg], guestOrgs: [] })
    listMyOrgs.mockRejectedValueOnce(new TypeError("Failed to fetch"))
    fetchAccessibleProjects.mockResolvedValueOnce({ ok: false, reason: "unreachable" })
    renderProvider()
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))

    let answerDirectory: (r: unknown) => void = () => {}
    listMyOrgs.mockResolvedValue([memberOrg])
    fetchAccessibleProjects.mockReturnValue(new Promise((resolve) => { answerDirectory = resolve }))
    reportConnectivity(true)
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("no"))
    expect(screen.getByTestId("settled").textContent).toBe("no")

    await act(async () => { answerDirectory({ ok: true, projects: [guestProject] }) })
    await waitFor(() => expect(screen.getByTestId("settled").textContent).toBe("yes"))
    expect(screen.getByTestId("guests").textContent).toBe("Guesthouse")
  })

  it("keeps the cached guest orgs when the org list is unreachable but the directory gets a 5xx", async () => {
    // The two requests race; a 5xx from the edge on the directory says no
    // more about these lists than it would on `/orgs`.
    rememberOrgDirectory("anna", { orgs: [memberOrg], guestOrgs: [{ id: 9, name: "Guesthouse" }] })
    listMyOrgs.mockRejectedValue(new TypeError("Failed to fetch"))
    fetchAccessibleProjects.mockResolvedValue({ ok: false, reason: "error", status: 503 })
    renderProvider()
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))
    expect(screen.getByTestId("guests").textContent).toBe("Guesthouse")
    expect(screen.getByTestId("projects-error").textContent).toBe("none")
  })

  it("doesn't carry one account's cached view into the next account's first load", async () => {
    rememberOrgDirectory("anna", { orgs: [memberOrg], guestOrgs: [] })
    rememberOrgDirectory("ben", { orgs: [{ ...memberOrg, id: 2, name: "Bencorp" }], guestOrgs: [] })
    listMyOrgs.mockRejectedValueOnce(new TypeError("Failed to fetch"))
    fetchAccessibleProjects.mockResolvedValueOnce({ ok: false, reason: "unreachable" })
    const tree = () => (
      <MemoryRouter initialEntries={["/orgs/all"]}>
        <OrgProvider><Probe /></OrgProvider>
      </MemoryRouter>
    )
    const view = render(tree())
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))

    // Ben's first load gets a real server answer: that is an error for Ben,
    // not a retry from Anna's cached view that a 5xx would keep.
    listMyOrgs.mockRejectedValue(new UserError(500, "", "org"))
    fetchAccessibleProjects.mockResolvedValue({ ok: true, projects: [] })
    sessionState.session = { jwt: OTHER_LIVE_JWT, username: "ben", createdAt: "x" }
    view.rerender(tree())
    await waitFor(() => expect(screen.getByTestId("error").textContent).not.toBe("none"))
    expect(screen.getByTestId("offline").textContent).toBe("no")
    expect(screen.getByTestId("orgs").textContent).toBe("")
  })

  it("reports a directory failure as an error, not offline, when the org list loaded", async () => {
    rememberOrgDirectory("anna", { orgs: [memberOrg], guestOrgs: [{ id: 9, name: "Guesthouse" }] })
    listMyOrgs.mockResolvedValue([memberOrg])
    fetchAccessibleProjects.mockResolvedValue({ ok: false, reason: "unreachable" })
    renderProvider()
    await waitFor(() => expect(screen.getByTestId("projects-error").textContent).not.toBe("none"))
    expect(screen.getByTestId("offline").textContent).toBe("no")
    expect(screen.getByTestId("guests").textContent).toBe("")
  })

  describe("with an expired session", () => {
    beforeEach(() => {
      sessionState.session.jwt = EXPIRED_JWT
      rememberOrgDirectory("anna", { orgs: [memberOrg], guestOrgs: [{ id: 9, name: "Guesthouse" }] })
    })

    it("serves the remembered lists while the probe reads offline", async () => {
      currentConnectivity = false
      renderProvider()
      await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))
      expect(screen.getByTestId("orgs").textContent).toBe("Acme")
      expect(screen.getByTestId("guests").textContent).toBe("Guesthouse")
      expect(listMyOrgs).not.toHaveBeenCalled()
    })

    it("doesn't claim offline while the probe reads online", async () => {
      currentConnectivity = true
      renderProvider()
      await waitFor(() => expect(screen.getByTestId("settled").textContent).toBe("yes"))
      expect(screen.getByTestId("offline").textContent).toBe("no")
      expect(screen.getByTestId("orgs").textContent).toBe("")
    })

    it("waits for the first probe, then follows it", async () => {
      renderProvider()
      await new Promise((r) => setTimeout(r, 20))
      expect(screen.getByTestId("settled").textContent).toBe("no")

      reportConnectivity(false)
      await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))

      reportConnectivity(true)
      await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("no"))
      expect(screen.getByTestId("orgs").textContent).toBe("")
    })

    it("follows the probe while the expiry flag still lags the token", async () => {
      // A launch with a token already expired: the fetches see it expired (the
      // clock) before `useJwtExpired` does. They wait for the probe, and must
      // re-run when it reports — not only at the flag's next tick.
      jwtExpiredOverride.value = false
      renderProvider()
      await new Promise((r) => setTimeout(r, 20))
      expect(screen.getByTestId("settled").textContent).toBe("no")

      reportConnectivity(false)
      await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))
      expect(screen.getByTestId("orgs").textContent).toBe("Acme")
    })

    it("doesn't raise session-expired over the cached view, only once the probe reads online", async () => {
      // The signal hides the org switcher and offers a sign-in that can't work
      // offline; the cached view exists to keep the switcher working.
      await saveSession(sessionState.session)
      const expired = vi.fn()
      const unsubscribe = onSessionExpired(expired)
      try {
        currentConnectivity = false
        renderProvider()
        await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))
        await act(async () => {})
        expect(expired).not.toHaveBeenCalled()

        reportConnectivity(true)
        await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("no"))
        await waitFor(() => expect(expired).toHaveBeenCalledWith(EXPIRED_JWT))
      } finally {
        unsubscribe()
        await clearSession()
        clearSessionExpired()
      }
    })

    it("stops waiting once the first probe is overdue", async () => {
      // A probe that never reports must not leave the loading overlay up for
      // good; the session then gets sign-in (ExpiredSessionGate), as on the web.
      vi.useFakeTimers({ shouldAdvanceTime: true })
      renderProvider()
      await act(async () => { await vi.advanceTimersByTimeAsync(CONNECTIVITY_UNKNOWN_WAIT_MS - 1_000) })
      expect(screen.getByTestId("settled").textContent).toBe("no")

      await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
      await waitFor(() => expect(screen.getByTestId("settled").textContent).toBe("yes"))
      expect(screen.getByTestId("offline").textContent).toBe("no")
      expect(listMyOrgs).not.toHaveBeenCalled()
    })
  })

  it("keeps the downloaded projects when the session lapses offline, clearing an earlier error", async () => {
    // The org list 401'd (server-side revocation, clock skew) just before the
    // local `exp` passed; then the connection went. Nothing else re-renders the
    // provider at `exp`, and the old error must not cover the cached view.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    // isJwtExpired allows 30 s of skew: this one lapses 2 s from now.
    const exp = Math.floor(Date.now() / 1000) + 32
    sessionState.session.jwt = `header.${btoa(JSON.stringify({ exp }))}.sig`
    rememberOrgDirectory("anna", { orgs: [memberOrg], guestOrgs: [] })
    listMyOrgs.mockRejectedValue(new UserError(401, "", "org"))
    fetchAccessibleProjects.mockResolvedValue({ ok: false, reason: "unauthenticated" })
    renderProvider()
    await waitFor(() => expect(screen.getByTestId("error").textContent).not.toBe("none"))
    expect(screen.getByTestId("offline").textContent).toBe("no")

    reportConnectivity(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))
    expect(screen.getByTestId("orgs").textContent).toBe("Acme")
    expect(screen.getByTestId("error").textContent).toBe("none")
  })

  it("leaves the cached view for sign-in when the token lapses while the probe doesn't read offline", async () => {
    // The cached view came from a timeout (the probe reads online). At `exp`
    // the expired-cache mode stays "skip", so only the expiry itself can
    // re-run the loads; without that, the stale offline view stays up.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    // isJwtExpired allows 30 s of skew: this one lapses 2 s from now.
    const exp = Math.floor(Date.now() / 1000) + 32
    sessionState.session.jwt = `header.${btoa(JSON.stringify({ exp }))}.sig`
    currentConnectivity = true
    rememberOrgDirectory("anna", { orgs: [memberOrg], guestOrgs: [] })
    listMyOrgs.mockRejectedValue(new TypeError("Failed to fetch"))
    fetchAccessibleProjects.mockResolvedValue({ ok: false, reason: "unreachable" })
    renderProvider()
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))

    await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("no"))
    expect(screen.getByTestId("orgs").textContent).toBe("")
  })

  it("retries on a timer when the probe never reports a change", async () => {
    // The probe already reads online, so no change event will ever come.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    currentConnectivity = true
    rememberOrgDirectory("anna", { orgs: [memberOrg], guestOrgs: [] })
    listMyOrgs.mockRejectedValueOnce(new TypeError("Failed to fetch"))
    fetchAccessibleProjects.mockResolvedValueOnce({ ok: false, reason: "unreachable" })
    renderProvider()
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))

    listMyOrgs.mockResolvedValue([memberOrg])
    fetchAccessibleProjects.mockResolvedValue({ ok: true, projects: [] })
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("no"))
  })

  it("doesn't retry on the timer while the probe reads offline", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    currentConnectivity = false
    rememberOrgDirectory("anna", { orgs: [memberOrg], guestOrgs: [] })
    listMyOrgs.mockRejectedValue(new TypeError("Failed to fetch"))
    fetchAccessibleProjects.mockResolvedValue({ ok: false, reason: "unreachable" })
    renderProvider()
    await waitFor(() => expect(screen.getByTestId("offline").textContent).toBe("yes"))
    const calls = listMyOrgs.mock.calls.length

    await act(async () => { await vi.advanceTimersByTimeAsync(90_000) })
    expect(listMyOrgs).toHaveBeenCalledTimes(calls)
  })
})
