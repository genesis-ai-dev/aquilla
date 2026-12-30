// Tests for ApiTokensSection (AQU-533 §1 "Token UI").
//
// WHY these tests matter: this is the only UI surface for minting/revoking
// external Agent API credentials. If list rendering, the show-once token
// display, or the client-side role filtering on mint (act mode requires a
// maintainer-level project scope) regresses, users either can't find their
// tokens, lose a token they'll never see again, or mint an 'act' credential
// the server will just 403 on anyway with no warning up front.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react"
import { pickSelectOption } from "@/test-utils/select"
import { pickComboboxOption } from "@/test-utils/combobox"
import { ApiTokensSection } from "./ApiTokensSection"
import type { ApiCredential, MintCredentialResult } from "@/lib/sync/credentials"
import type { OrgSummary } from "@/lib/frontier/orgs"
import type { CloudProjectSummary } from "@/lib/sync/cloud-projects"

vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: vi.fn(() => ({ session: { jwt: "test-jwt" }, loading: false })),
}))
vi.mock("@/lib/sync/credentials", async importActual => ({
  ...(await importActual<typeof import("@/lib/sync/credentials")>()),
  listCredentials: vi.fn(),
  mintCredential: vi.fn(),
  revokeCredential: vi.fn(),
  updateTokenNotice: vi.fn(),
}))
vi.mock("@/lib/sync/agent-connect", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/sync/agent-connect")>()),
  listUncollectedGrants: vi.fn(),
  revokeUncollectedGrant: vi.fn(),
}))
vi.mock("@/lib/frontier/orgs", () => ({ listMyOrgs: vi.fn(), fetchWithTimeout: vi.fn() }))
// AQU-1357: partial mock — see src/lib/sync/cloud-projects-mock-guard.test.ts.
vi.mock("@/lib/sync/cloud-projects", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/sync/cloud-projects")>()),
  fetchAccessibleProjectsResult: vi.fn(),
  projectsResultError: vi.fn((result: { reason: string }) =>
    result.reason === "unreachable"
      ? new TypeError("Failed to fetch")
      : new Error("project load failed"),
  ),
}))

import { useFrontierSession } from "@/hooks/useFrontierSession"
import { listCredentials, mintCredential, revokeCredential, updateTokenNotice } from "@/lib/sync/credentials"
import { listUncollectedGrants, revokeUncollectedGrant, type UncollectedGrant } from "@/lib/sync/agent-connect"
import { listMyOrgs } from "@/lib/frontier/orgs"
import { fetchAccessibleProjectsResult } from "@/lib/sync/cloud-projects"
import { STALL_WATCHDOG_MS } from "@/test-utils/timeouts"

const mockUseFrontierSession = vi.mocked(useFrontierSession)
const mockListCredentials = vi.mocked(listCredentials)
const mockMintCredential = vi.mocked(mintCredential)
const mockRevokeCredential = vi.mocked(revokeCredential)
const mockListMyOrgs = vi.mocked(listMyOrgs)
const mockFetchAccessibleProjects = vi.mocked(fetchAccessibleProjectsResult)

const ORG: OrgSummary = { id: 1, name: "Acme Org", role: { level: 600, name: "maintainer" } }

const PROJECT_CONTRIBUTOR: CloudProjectSummary = {
  id: "proj-contrib",
  name: "Contributor Project",
  gitlabProjectId: null,
  orgId: 1,
  role: { level: 400, name: "contributor", source: "invite" },
}
const PROJECT_MAINTAINER: CloudProjectSummary = {
  id: "proj-maint",
  name: "Maintainer Project",
  gitlabProjectId: null,
  orgId: 1,
  role: { level: 600, name: "maintainer", source: "invite" },
}

const ASK_CREDENTIAL: ApiCredential = {
  id: "cred-1",
  name: "Import agent",
  mode: "ask",
  orgId: null,
  projectId: null,
  tokenPrefix: "aqk_abc123",
  createdAt: "2026-06-01T00:00:00.000Z",
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
  pii: false,
  access: "write",
}

const REVOKED_CREDENTIAL: ApiCredential = {
  id: "cred-2",
  name: "Old bot",
  mode: "act",
  orgId: null,
  projectId: "proj-maint",
  tokenPrefix: "aqk_def456",
  createdAt: "2026-05-01T00:00:00.000Z",
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: "2026-06-15T00:00:00.000Z",
  pii: false,
  access: "write",
}

beforeEach(() => {
  vi.clearAllMocks()
  mockUseFrontierSession.mockReturnValue({
    session: { jwt: "test-jwt" } as ReturnType<typeof useFrontierSession>["session"],
    loading: false,
    sessionLoadError: null,
    retrySessionLoad: vi.fn(),
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
  })
  mockListMyOrgs.mockResolvedValue([ORG])
  mockFetchAccessibleProjects.mockResolvedValue({
    ok: true,
    projects: [PROJECT_CONTRIBUTOR, PROJECT_MAINTAINER],
  })
  mockListCredentials.mockResolvedValue([ASK_CREDENTIAL, REVOKED_CREDENTIAL])
  vi.mocked(listUncollectedGrants).mockResolvedValue([])
})
afterEach(() => vi.restoreAllMocks())

const GRANT: UncollectedGrant = {
  id: "grant-1", agentName: "Night agent", mode: "ask", orgId: null,
  projectId: "proj-maint", expiresAt: "2030-01-01T00:00:00.000Z",
}

describe("approved connections the agent has not collected", () => {
  async function openRevoke() {
    vi.mocked(listUncollectedGrants).mockResolvedValueOnce([GRANT])
    render(<ApiTokensSection />)
    const row = (await screen.findByText("Night agent")).closest("li")!
    fireEvent.click(within(row).getByRole("button", { name: "Revoke" }))
    fireEvent.click(await screen.findByRole("button", { name: "Revoke connection" }))
  }

  it("stays out of the way when there are none", async () => {
    render(<ApiTokensSection />)
    await screen.findByText("Import agent")
    expect(screen.queryByText("Approved, not collected yet")).not.toBeInTheDocument()
  })

  it("revokes one and drops it from the list", async () => {
    vi.mocked(revokeUncollectedGrant).mockResolvedValue("revoked")
    await openRevoke()
    await waitFor(() => expect(screen.queryByText("Night agent")).not.toBeInTheDocument())
    expect(revokeUncollectedGrant).toHaveBeenCalledWith("test-jwt", "grant-1")
  })

  it("says so when the agent collected first, because its token is still live", async () => {
    vi.mocked(revokeUncollectedGrant).mockResolvedValue("gone")
    await openRevoke()
    expect(await screen.findByRole("alert")).toHaveTextContent("revoke it under Your tokens")
    // The tokens list is refetched so the live token is there to revoke.
    await waitFor(() => expect(mockListCredentials).toHaveBeenCalledTimes(2))
  })

  it("keeps the tokens list usable when this list fails to load", async () => {
    vi.mocked(listUncollectedGrants).mockRejectedValue(new Error("500"))
    render(<ApiTokensSection />)
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load approved connections")
    expect(await screen.findByText("Import agent")).toBeInTheDocument()
  })
})

describe("ApiTokensSection", () => {
  it("copies connection instructions without minting or disclosing a token", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } })
    render(<ApiTokensSection />)
    fireEvent.click(screen.getByRole("button", { name: "Copy connection instructions" }))
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce())
    const prompt = writeText.mock.calls[0][0] as string
    expect(prompt).toContain("/api/v2/agent-connect")
    expect(prompt).not.toContain("aqk_")
    expect(mockMintCredential).not.toHaveBeenCalled()
  })

  it("renders the credential list from the mocked client (prefix, mode, resolved scope, revoked state)", async () => {
    render(<ApiTokensSection />)

    await waitFor(() => expect(mockListCredentials).toHaveBeenCalledWith("test-jwt"))

    expect(await screen.findByText(/aqk_abc123/)).toBeInTheDocument()
    expect(screen.getByText("ask")).toBeInTheDocument()
    expect(screen.getByText(/Unscoped \(personal\)/)).toBeInTheDocument()

    // The revoked credential's project scope resolves to its display name via
    // the fetched project list, and shows a Revoked badge instead of a button.
    await waitFor(() => expect(screen.getByText(/Maintainer Project/)).toBeInTheDocument())
    expect(screen.getByText("Revoked")).toBeInTheDocument()
    expect(screen.getAllByRole("button", { name: "Revoke" })).toHaveLength(1)
  })

  // An OAuth grant (Zapier, ChatGPT) was never pasted anywhere by the user, so
  // "Agent setup" instructions would be wrong for it; revoking is what matters.
  it("labels an OAuth grant as a connected app, revocable but with no agent setup", async () => {
    mockListCredentials.mockResolvedValue([{ ...ASK_CREDENTIAL, name: "Zapier", oauth: true }])
    render(<ApiTokensSection />)
    expect(await screen.findByText("Connected app")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Revoke" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Agent setup" })).not.toBeInTheDocument()
  })

  it("shows each token's creation date and labels its reach by kind", async () => {
    // A reader scanning this list needs to see blast radius without opening
    // anything: whole-org tokens read differently from single-project ones,
    // and "when did this appear" is how you spot one you didn't expect.
    mockListCredentials.mockResolvedValue([
      { ...ASK_CREDENTIAL, orgId: "1", projectId: null },
      REVOKED_CREDENTIAL,
    ])
    render(<ApiTokensSection />)
    expect(await screen.findByText(/Whole org: Acme Org/)).toBeInTheDocument()
    expect(screen.getByText(/Project: Maintainer Project/)).toBeInTheDocument()
    expect(screen.getAllByText(/^Created /)).toHaveLength(2)
  })

  it("picks up a token minted moments after browser approval, without a manual reload", async () => {
    // Arriving from /connect-agent the credential does not exist yet — it is
    // minted on the agent's next poll. One fetch on mount always misses it.
    vi.useFakeTimers()
    try {
      window.history.replaceState(null, "", "/preferences/api-tokens?awaiting=1")
      mockListCredentials.mockResolvedValue([])
      render(<ApiTokensSection />)
      await vi.waitFor(() => expect(screen.getByText(/No tokens yet/)).toBeInTheDocument(), { timeout: STALL_WATCHDOG_MS })

      mockListCredentials.mockResolvedValue([ASK_CREDENTIAL])
      await vi.advanceTimersByTimeAsync(3000)
      await vi.waitFor(() => expect(screen.getByText(/aqk_abc123/)).toBeInTheDocument(), { timeout: STALL_WATCHDOG_MS })

      // Having found it, the section stops polling rather than refreshing forever.
      const calls = mockListCredentials.mock.calls.length
      await vi.advanceTimersByTimeAsync(30000)
      expect(mockListCredentials.mock.calls.length).toBe(calls)
    } finally {
      vi.useRealTimers()
      window.history.replaceState(null, "", "/")
    }
  })

  it("does not poll when the page was opened directly", async () => {
    vi.useFakeTimers()
    try {
      render(<ApiTokensSection />)
      await vi.waitFor(() => expect(mockListCredentials).toHaveBeenCalledTimes(1), { timeout: STALL_WATCHDOG_MS })
      await vi.advanceTimersByTimeAsync(30000)
      expect(mockListCredentials).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it("renders an empty state when the caller has no tokens", async () => {
    mockListCredentials.mockResolvedValue([])
    render(<ApiTokensSection />)
    await waitFor(() => expect(screen.getByText(/No tokens yet/)).toBeInTheDocument())
  })

  it("surfaces a scope-directory failure and prevents minting a falsely unscoped token", async () => {
    mockFetchAccessibleProjects.mockResolvedValue({ ok: false, reason: "unreachable" })
    render(<ApiTokensSection />)

    expect(await screen.findByRole("alert")).toHaveTextContent(/offline|connect/i)
    expect(screen.getByRole("button", { name: "New token" })).toBeDisabled()

    mockFetchAccessibleProjects.mockResolvedValue({ ok: true, projects: [] })
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    await waitFor(() => expect(mockFetchAccessibleProjects).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByRole("button", { name: "New token" })).toBeEnabled())
  })

  it("mint flow: act mode stays disabled until a maintainer-level project is picked, then mints and shows the token exactly once", async () => {
    const mintResult: MintCredentialResult = {
      token: "aqk_freshplaintext",
      credential: {
        id: "cred-3",
        name: "Deploy bot",
        mode: "act",
        orgId: null,
        projectId: "proj-maint",
        tokenPrefix: "aqk_fresh",
        createdAt: "2026-07-17T00:00:00.000Z",
        expiresAt: null,
        lastUsedAt: null,
        revokedAt: null,
        pii: false,
        access: "write",
      },
    }
    mockMintCredential.mockResolvedValue(mintResult)

    render(<ApiTokensSection />)
    await waitFor(() => expect(mockListCredentials).toHaveBeenCalled())

    fireEvent.click(screen.getByRole("button", { name: "New token" }))
    await screen.findByText("New API token")

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Deploy bot" } })

    await pickSelectOption(/Organization/i, /Acme Org/i)
    await pickSelectOption(/^Project$/i, /Contributor Project/i)

    // The contributor-level project isn't a maintainer scope — act stays disabled.
    expect(screen.getByRole("radio", { name: /Act/i })).toHaveAttribute("aria-disabled", "true")

    await pickSelectOption(/^Project$/i, /Maintainer Project/i)

    const actRadio = screen.getByRole("radio", { name: /Act/i })
    expect(actRadio).not.toHaveAttribute("aria-disabled", "true")
    fireEvent.click(actRadio)

    fireEvent.click(screen.getByRole("button", { name: "Mint token" }))

    await waitFor(() => expect(mockMintCredential).toHaveBeenCalledTimes(1))
    expect(mockMintCredential).toHaveBeenCalledWith(
      "test-jwt",
      expect.objectContaining({ name: "Deploy bot", mode: "act", projectId: "proj-maint" }),
    )

    // Show-once dialog: the plaintext token renders, with the "never again" notice.
    expect(await screen.findByText("aqk_freshplaintext")).toBeInTheDocument()
    expect(screen.getByText(/you will not see it again/i)).toBeInTheDocument()
    // Pasting a live credential into a chat or a log is how these leak. The
    // warning has to name that, at the one moment the plaintext is on screen.
    expect(screen.getByText(/Don't paste it into a chat/i)).toBeInTheDocument()
    expect(screen.getByText(/act-mode access/i)).toBeInTheDocument()

    // Closing it makes it disappear for good — it isn't reachable again without
    // a fresh mint (the client never stores the plaintext).
    fireEvent.click(screen.getByRole("button", { name: "Done" }))
    await waitFor(() => expect(screen.queryByText("aqk_freshplaintext")).not.toBeInTheDocument())
  })

  it("mint: a fast double-submit only mints once (H2 double-submit guard)", async () => {
    // Hold the mint in flight so both clicks land before it resolves — the
    // re-entrancy guard (not just the busy-disabled button) must drop the second.
    let resolveMint: (r: MintCredentialResult) => void = () => {}
    mockMintCredential.mockImplementation(
      () => new Promise<MintCredentialResult>((res) => { resolveMint = res }),
    )

    render(<ApiTokensSection />)
    await waitFor(() => expect(mockListCredentials).toHaveBeenCalled())

    fireEvent.click(screen.getByRole("button", { name: "New token" }))
    await screen.findByText("New API token")
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Dupe bot" } })

    const submit = screen.getByRole("button", { name: "Mint token" })
    fireEvent.click(submit)
    fireEvent.click(submit)

    await waitFor(() => expect(mockMintCredential).toHaveBeenCalledTimes(1))
    // Even after the first mint settles, no second call was queued.
    resolveMint({
      token: "aqk_once",
      credential: {
        id: "cred-x", name: "Dupe bot", mode: "ask", orgId: null, projectId: null,
        tokenPrefix: "aqk_once", createdAt: "2026-07-17T00:00:00.000Z",
        expiresAt: null, lastUsedAt: null, revokedAt: null, pii: false, access: "write",
      },
    })
    await screen.findByText("aqk_once")
    expect(mockMintCredential).toHaveBeenCalledTimes(1)
  })

  it("revoke: opens a confirm dialog and only calls revokeCredential after confirming", async () => {
    mockRevokeCredential.mockResolvedValue(undefined)
    render(<ApiTokensSection />)
    await waitFor(() => expect(mockListCredentials).toHaveBeenCalled())
    await screen.findByText(/aqk_abc123/)

    fireEvent.click(screen.getByRole("button", { name: "Revoke" }))
    await screen.findByText("Revoke token?")

    expect(mockRevokeCredential).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Revoke token" }))

    await waitFor(() => expect(mockRevokeCredential).toHaveBeenCalledWith("test-jwt", "cred-1"))
    await waitFor(() => expect(screen.queryByText("Revoke token?")).not.toBeInTheDocument())
  })

  // WHY: minting a token is only half the job — a user still has to tell their
  // agent what the token is for. These two paths are the whole handoff. The
  // post-mint copy is the ONLY one that can carry the plaintext token (it is
  // never stored), and the per-row copy must never leak one it doesn't have.
  describe("agent instructions", () => {
    beforeEach(() => {
      // happy-dom's navigator.clipboard is getter-only — define it per AQU-277's
      // ImportDialog.partial-import.test.tsx pattern.
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: vi.fn().mockResolvedValue(undefined) },
        writable: true,
        configurable: true,
      })
    })

    it("post-mint: copies a prompt carrying the plaintext token and that token's mode", async () => {
      mockMintCredential.mockResolvedValue({
        token: "aqk_freshplaintext",
        credential: {
          id: "cred-3", name: "Deploy bot", mode: "act", orgId: null,
          projectId: "proj-maint", tokenPrefix: "aqk_fresh",
          createdAt: "2026-07-17T00:00:00.000Z", expiresAt: null,
          lastUsedAt: null, revokedAt: null, pii: false, access: "write",
        },
      })

      render(<ApiTokensSection />)
      await waitFor(() => expect(mockListCredentials).toHaveBeenCalled())
      fireEvent.click(screen.getByRole("button", { name: "New token" }))
      await screen.findByText("New API token")
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Deploy bot" } })
      fireEvent.click(screen.getByRole("button", { name: "Mint token" }))
      await screen.findByText("aqk_freshplaintext")

      fireEvent.click(screen.getByRole("button", { name: /Copy agent instructions/i }))

      await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1))
      const prompt = vi.mocked(navigator.clipboard.writeText).mock.calls[0][0] as string
      // The whole point: the agent gets a usable token, not a placeholder.
      expect(prompt).toContain("Authorization: Bearer aqk_freshplaintext")
      expect(prompt).toContain("/api/v1/external")
      // Act-mode credential → the prompt must not tell the agent to wait for approval.
      expect(prompt).toContain("applied immediately")
      expect(prompt).not.toMatch(/wait for me to approve/)
      // The credential's resolved scope travels with it.
      expect(prompt).toContain("Maintainer Project")
    })

    it("post-mint: closing the dialog mid-countdown leaves no timer behind", async () => {
      mockMintCredential.mockResolvedValue({
        token: "aqk_freshplaintext",
        credential: {
          id: "cred-3", name: "Deploy bot", mode: "act", orgId: null,
          projectId: "proj-maint", tokenPrefix: "aqk_fresh",
          createdAt: "2026-07-17T00:00:00.000Z", expiresAt: null,
          lastUsedAt: null, revokedAt: null, pii: false, access: "write",
        },
      })
      const { unmount } = render(<ApiTokensSection />)
      await waitFor(() => expect(mockListCredentials).toHaveBeenCalled())
      fireEvent.click(screen.getByRole("button", { name: "New token" }))
      await screen.findByText("New API token")
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Deploy bot" } })
      fireEvent.click(screen.getByRole("button", { name: "Mint token" }))
      await screen.findByText("aqk_freshplaintext")

      // Real timers: fake ones would also catch waitFor's own scheduling and
      // leave the later tests in this file stalled.
      const setSpy = vi.spyOn(globalThis, "setTimeout")
      const clearSpy = vi.spyOn(globalThis, "clearTimeout")
      try {
        fireEvent.click(screen.getByRole("button", { name: /Copy agent instructions/i }))
        expect(await screen.findByRole("button", { name: /Copied/i })).toBeInTheDocument()
        // The 1.5 s "Copied" reset is pending; tearing the tree down must
        // cancel it rather than let it fire into an unmounted component.
        const reset = setSpy.mock.results.find((_, i) => setSpy.mock.calls[i][1] === 1500)
        expect(reset).toBeDefined()
        unmount()
        expect(clearSpy).toHaveBeenCalledWith(reset!.value)
      } finally {
        setSpy.mockRestore()
        clearSpy.mockRestore()
      }
    })

    it("per-token: shows a placeholder prompt matching that credential's mode and scope", async () => {
      render(<ApiTokensSection />)
      await waitFor(() => expect(mockListCredentials).toHaveBeenCalled())
      await screen.findByText(/aqk_abc123/)

      // Only the live credential offers it; the revoked one has no buttons.
      const setupButtons = screen.getAllByRole("button", { name: "Agent setup" })
      expect(setupButtons).toHaveLength(1)
      fireEvent.click(setupButtons[0])

      await screen.findByText("Instructions for your agent")
      fireEvent.click(screen.getByRole("button", { name: /Copy instructions/i }))

      await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1))
      const prompt = vi.mocked(navigator.clipboard.writeText).mock.calls[0][0] as string
      // The plaintext is gone forever by now — the prompt must say so, not
      // invent a token or emit `undefined`.
      expect(prompt).toContain("aqk_paste_your_token_here")
      expect(prompt).not.toContain("undefined")
      // ASK_CREDENTIAL is ask-mode and unscoped: the safety instruction is present.
      expect(prompt).toMatch(/ask-mode/)
      expect(prompt).toContain("Unscoped (personal)")
    })

    // AQU-1242: a read-only token's prompt must not read like an ask-mode one.
    // "Stage writes and wait for my approval" sends the agent down a path that
    // ends in a 403 it will probably retry; the ceiling has to be stated instead.
    it("read-only token: the prompt states the ceiling instead of the approval dance", async () => {
      mockListCredentials.mockResolvedValue([{ ...ASK_CREDENTIAL, access: "read" }])
      render(<ApiTokensSection />)
      await waitFor(() => expect(mockListCredentials).toHaveBeenCalled())
      await screen.findByText(/aqk_abc123/)

      fireEvent.click(screen.getByRole("button", { name: "Agent setup" }))
      await screen.findByText("Instructions for your agent")
      fireEvent.click(screen.getByRole("button", { name: /Copy instructions/i }))

      await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1))
      const prompt = vi.mocked(navigator.clipboard.writeText).mock.calls[0][0] as string
      expect(prompt).toContain("read-only")
      expect(prompt).toContain("scope_denied")
      expect(prompt).not.toMatch(/ask-mode/)
      expect(prompt).not.toMatch(/you can stage writes/)
    })
  })

  // AQU-1242 — the token's write ceiling.
  describe("access ceiling", () => {
    it("mints a read-only token, and act mode is not offered for one", async () => {
      mockMintCredential.mockResolvedValue({
        token: "aqk_readonlyplaintext",
        credential: {
          id: "cred-ro", name: "Reporting agent", mode: "ask", orgId: null,
          projectId: "proj-maint", tokenPrefix: "aqk_ro",
          createdAt: "2026-07-17T00:00:00.000Z", expiresAt: null,
          lastUsedAt: null, revokedAt: null, pii: false, access: "read",
        },
      })

      render(<ApiTokensSection />)
      await waitFor(() => expect(mockListCredentials).toHaveBeenCalled())
      fireEvent.click(screen.getByRole("button", { name: "New token" }))
      await screen.findByText("New API token")
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Reporting agent" } })

      // A maintainer project would normally unlock act mode...
      await pickSelectOption(/Organization/i, /Acme Org/i)
      await pickSelectOption(/^Project$/i, /Maintainer Project/i)
      expect(screen.getByRole("radio", { name: /Act/i })).not.toHaveAttribute("aria-disabled", "true")

      // ...but a read-only token has nothing to apply, so act is withdrawn and
      // the reason is stated rather than left as a mysteriously dead control.
      fireEvent.click(screen.getByRole("radio", { name: /Read-only/i }))
      expect(screen.getByRole("radio", { name: /Act/i })).toHaveAttribute("aria-disabled", "true")
      expect(screen.getByText(/Mode only applies to a token that can write/i)).toBeInTheDocument()

      fireEvent.click(screen.getByRole("button", { name: "Mint token" }))
      await waitFor(() => expect(mockMintCredential).toHaveBeenCalledTimes(1))
      expect(mockMintCredential).toHaveBeenCalledWith(
        "test-jwt",
        expect.objectContaining({ access: "read", mode: "ask" }),
      )
    })

    it("picking act mode and then read-only never mints the contradiction the server rejects", async () => {
      mockMintCredential.mockResolvedValue({
        token: "aqk_x",
        credential: {
          id: "cred-y", name: "Flip flop", mode: "ask", orgId: null, projectId: null,
          tokenPrefix: "aqk_x", createdAt: "2026-07-17T00:00:00.000Z", expiresAt: null,
          lastUsedAt: null, revokedAt: null, pii: false, access: "read",
        },
      })

      render(<ApiTokensSection />)
      await waitFor(() => expect(mockListCredentials).toHaveBeenCalled())
      fireEvent.click(screen.getByRole("button", { name: "New token" }))
      await screen.findByText("New API token")
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Flip flop" } })
      await pickSelectOption(/Organization/i, /Acme Org/i)
      await pickSelectOption(/^Project$/i, /Maintainer Project/i)
      fireEvent.click(screen.getByRole("radio", { name: /Act/i }))
      fireEvent.click(screen.getByRole("radio", { name: /Read-only/i }))

      fireEvent.click(screen.getByRole("button", { name: "Mint token" }))
      await waitFor(() => expect(mockMintCredential).toHaveBeenCalledTimes(1))
      // read + act is a 400 server-side; the dialog must not be able to send it.
      expect(mockMintCredential).toHaveBeenCalledWith(
        "test-jwt",
        expect.objectContaining({ access: "read", mode: "ask" }),
      )
    })

    it("defaults to read-write, so a user who ignores the new field mints what they always did", async () => {
      mockMintCredential.mockResolvedValue({
        token: "aqk_default",
        credential: {
          id: "cred-d", name: "Same as before", mode: "ask", orgId: null, projectId: null,
          tokenPrefix: "aqk_def", createdAt: "2026-07-17T00:00:00.000Z", expiresAt: null,
          lastUsedAt: null, revokedAt: null, pii: false, access: "write",
        },
      })

      render(<ApiTokensSection />)
      await waitFor(() => expect(mockListCredentials).toHaveBeenCalled())
      fireEvent.click(screen.getByRole("button", { name: "New token" }))
      await screen.findByText("New API token")
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Same as before" } })
      fireEvent.click(screen.getByRole("button", { name: "Mint token" }))

      await waitFor(() => expect(mockMintCredential).toHaveBeenCalledTimes(1))
      expect(mockMintCredential).toHaveBeenCalledWith(
        "test-jwt",
        expect.objectContaining({ access: "write" }),
      )
    })

    it("the list marks a read-only token as read-only instead of showing its unused mode", async () => {
      mockListCredentials.mockResolvedValue([
        { ...ASK_CREDENTIAL, id: "cred-ro", tokenPrefix: "aqk_ro1234", access: "read" },
        { ...ASK_CREDENTIAL, id: "cred-rw", tokenPrefix: "aqk_rw1234", access: "write" },
      ])
      render(<ApiTokensSection />)
      await screen.findByText(/aqk_ro1234/)

      const readOnlyRow = screen.getByText(/aqk_ro1234/).closest("li")!
      const writeRow = screen.getByText(/aqk_rw1234/).closest("li")!
      expect(readOnlyRow).toHaveTextContent("Read-only")
      // "ask" would suggest writes are merely gated on approval, not impossible.
      expect(readOnlyRow).not.toHaveTextContent(/\bask\b/)
      expect(writeRow).toHaveTextContent("ask")
      expect(writeRow).not.toHaveTextContent("Read-only")
    })
  })
  // AQU-2102: the closed trigger used to print whatever was stored — a numeric org
  // id, a project uuid, `90d` — so a user could not tell what the token they were
  // about to mint would be scoped to. Each dropdown must echo the option's own text.
  describe("scope dropdown labels", () => {
    const ORG_NAMELESS: OrgSummary = {
      id: 46445,
      name: null,
      role: { level: 600, name: "maintainer" },
    }
    const PROJECT_OTHER_ORG: CloudProjectSummary = {
      id: "proj-other",
      name: "Other Org Project",
      gitlabProjectId: null,
      orgId: 46445,
      role: { level: 600, name: "maintainer", source: "invite" },
    }

    async function openMintDialog() {
      render(<ApiTokensSection />)
      await waitFor(() => expect(mockListCredentials).toHaveBeenCalled())
      fireEvent.click(screen.getByRole("button", { name: "New token" }))
      await screen.findByText("New API token")
    }

    it.each([90, 30, null])("sends the selected lifetime and an older-worker fallback (%s)", async days => {
      mockMintCredential.mockResolvedValueOnce({ token: "aqk_once", credential: ASK_CREDENTIAL })
      await openMintDialog()
      if (days !== 90) await pickSelectOption(/Expiry/i, days ? /^30 days$/ : /^No expiry$/)
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Replacement" } })
      fireEvent.click(screen.getByRole("button", { name: "Mint token" }))
      await waitFor(() => expect(mockMintCredential).toHaveBeenCalledOnce())
      const input = mockMintCredential.mock.calls[0][1]
      expect(input.lifetimeDays).toBe(days ?? undefined)
      if (days) expect(Date.parse(input.expiresAt!)).toBeGreaterThan(Date.now() + (days - 1) * 86400_000)
      else expect(input.expiresAt).toBeUndefined()
    })

    it("shows the expiry preset's label, never its internal id", async () => {
      await openMintDialog()

      // "90 days" is preselected, so the raw id was visible on open.
      const expiry = screen.getByRole("combobox", { name: /Expiry/i })
      expect(expiry).toHaveTextContent("90 days")
      expect(expiry).not.toHaveTextContent("90d")

      expect(await pickSelectOption(/Expiry/i, /^30 days$/)).toHaveTextContent("30 days")
      expect(screen.queryByText(/This token never expires/)).not.toBeInTheDocument()
      expect(await pickSelectOption(/Expiry/i, /^No expiry$/)).toHaveTextContent("No expiry")
      expect(screen.getByText(/This token never expires/)).toHaveTextContent(/revoke it or reset your password/)
      expect(await pickSelectOption(/Expiry/i, /^90 days$/)).toHaveTextContent("90 days")
      expect(screen.queryByText(/This token never expires/)).not.toBeInTheDocument()
    })

    it("shows the org's name and the project's name once picked, not their ids", async () => {
      await openMintDialog()

      // Unpicked, both keep their placeholders rather than an empty box.
      expect(screen.getByRole("combobox", { name: /Organization/i })).toHaveTextContent(
        "No organization (personal)",
      )
      expect(screen.getByRole("combobox", { name: /^Project$/i })).toHaveTextContent(
        "No project (org-wide)",
      )

      const org = await pickSelectOption(/Organization/i, /^Acme Org$/)
      expect(org).toHaveTextContent("Acme Org")
      expect(org).not.toHaveTextContent(String(ORG.id))

      const project = await pickSelectOption(/^Project$/i, /^Maintainer Project$/)
      expect(project).toHaveTextContent("Maintainer Project")
      expect(project).not.toHaveTextContent(PROJECT_MAINTAINER.id)
    })

    // AQU-2232 / AQU-2260: someone in many projects could only scroll for the
    // one to scope a token to. The Project list now has a search box.
    it("the Project list has a search box that narrows it to matching projects", async () => {
      mockFetchAccessibleProjects.mockResolvedValue({
        ok: true,
        projects: [PROJECT_MAINTAINER, PROJECT_OTHER_ORG],
      })
      await openMintDialog()
      const project = await pickComboboxOption(/^Project$/i, /^Other Org Project$/, { search: "other", searchName: "Search the list" })
      expect(project).toHaveTextContent("Other Org Project")
      fireEvent.click(project)
      const search = await screen.findByRole("combobox", { name: "Search the list" })
      fireEvent.change(search, { target: { value: "maint" } })
      expect(await screen.findByRole("option", { name: "Maintainer Project" })).toBeInTheDocument()
      expect(screen.queryByRole("option", { name: "Other Org Project" })).toBeNull()
    })

    it("falls back to the org-id label for a nameless org, matching its option text", async () => {
      mockListMyOrgs.mockResolvedValue([ORG_NAMELESS])
      await openMintDialog()

      expect(await pickSelectOption(/Organization/i, /^Org 46445$/)).toHaveTextContent("Org 46445")
    })

    it("resets the project dropdown to its placeholder when the org changes, not to a stale name", async () => {
      mockListMyOrgs.mockResolvedValue([ORG, ORG_NAMELESS])
      mockFetchAccessibleProjects.mockResolvedValue({
        ok: true,
        projects: [PROJECT_MAINTAINER, PROJECT_OTHER_ORG],
      })
      await openMintDialog()

      await pickSelectOption(/Organization/i, /^Acme Org$/)
      expect(await pickSelectOption(/^Project$/i, /^Maintainer Project$/)).toHaveTextContent(
        "Maintainer Project",
      )

      await pickSelectOption(/Organization/i, /^Org 46445$/)
      const project = screen.getByRole("combobox", { name: /^Project$/i })
      await waitFor(() => expect(project).toHaveTextContent("No project (org-wide)"))
      expect(project).not.toHaveTextContent("Maintainer Project")
      expect(project).not.toHaveTextContent(PROJECT_MAINTAINER.id)
    })
  })
})

it("lets owners hide advance reminders and directs them to replace expired credentials", async () => {
  const due = { ...ASK_CREDENTIAL, expiresAt: new Date(Date.now() + 86400_000).toISOString() }
  const expired = { ...ASK_CREDENTIAL, id: "old", name: "Expired import", expiresAt: new Date(Date.now() - 86400_000).toISOString() }
  mockListCredentials.mockResolvedValue([due, expired])
  render(<ApiTokensSection />)
  const old = (await screen.findByText("Expired import")).closest("li")!
  expect(within(old).getByText(/Choose New token/)).toBeInTheDocument()
  expect(within(old).queryByRole("button", { name: "Agent setup" })).toBeNull()
  mockListCredentials.mockResolvedValue([{ ...due, acknowledged: true }, expired])
  fireEvent.click(screen.getByRole("button", { name: "Hide reminder until expiry" }))
  expect(updateTokenNotice).toHaveBeenCalledWith("test-jwt", { id: due.id, acknowledged: true })
  fireEvent.click(await screen.findByRole("button", { name: "Show reminder again" }))
  expect(updateTokenNotice).toHaveBeenCalledWith("test-jwt", { id: due.id, acknowledged: false })
})

it("removes the previous owner's credentials immediately during an account switch", async () => {
  const view = render(<ApiTokensSection />)
  await screen.findByText(ASK_CREDENTIAL.name)
  const previous = mockUseFrontierSession()
  mockUseFrontierSession.mockReturnValue({ ...previous, session: { ...previous.session!, username: "second", jwt: "second-jwt" } })
  mockListCredentials.mockReturnValue(new Promise(() => {}))
  view.rerender(<ApiTokensSection />)
  expect(screen.queryByText(ASK_CREDENTIAL.name)).toBeNull()
})

it("switches an open token settings row to expired without reloading", async () => {
  vi.useFakeTimers()
  try {
    mockListCredentials.mockResolvedValue([{ ...ASK_CREDENTIAL, expiresAt: new Date(Date.now() + 60000).toISOString() }])
    render(<ApiTokensSection />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByText("Hide reminder until expiry")).toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(60100) })
    expect(screen.getByText(/Choose New token/)).toBeInTheDocument()
    expect(screen.queryByText("Hide reminder until expiry")).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it("recovers both the token list and replacement scopes when connectivity returns", async () => {
  mockListCredentials.mockRejectedValueOnce(new Error("offline"))
  mockListMyOrgs.mockRejectedValueOnce(new TypeError("Failed to fetch"))
  render(<ApiTokensSection />)
  await screen.findByText(/couldn't reach the server/i)
  fireEvent(window, new Event("online"))
  await screen.findByText(ASK_CREDENTIAL.name)
  await waitFor(() => expect(screen.getByRole("button", { name: "New token" })).toBeEnabled())
})

it("refreshes revocations and replacements made in another tab on focus", async () => {
  render(<ApiTokensSection />)
  await screen.findByText(ASK_CREDENTIAL.name)
  mockListCredentials.mockResolvedValue([{ ...ASK_CREDENTIAL, id: "new", name: "Replacement" }])
  fireEvent(window, new Event("focus"))
  await screen.findByText("Replacement")
  expect(screen.queryByText(ASK_CREDENTIAL.name)).toBeNull()
})

it("retires open setup instructions when the token expires", async () => {
  vi.useFakeTimers()
  try {
    mockListCredentials.mockResolvedValue([{ ...ASK_CREDENTIAL, expiresAt: new Date(Date.now() + 10000).toISOString() }])
    render(<ApiTokensSection />)
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    fireEvent.click(screen.getByRole("button", { name: "Agent setup" }))
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(screen.getByRole("button", { name: /Copy instructions/i })).toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(11000) })
    expect(screen.queryByRole("button", { name: /Copy instructions/i })).toBeNull()
  } finally { vi.useRealTimers() }
})

it.each([/^Copy$/i, /Copy agent instructions/i])("keeps the one-time token accessible when the clipboard rejects %s", async name => {
  const writeText = vi.fn().mockRejectedValue(new Error("clipboard unavailable"))
  Object.defineProperty(navigator, "clipboard", { configurable: true, writable: true, value: { writeText } })
  mockMintCredential.mockResolvedValue({ token: "aqk_once", credential: ASK_CREDENTIAL })
  render(<ApiTokensSection />)
  await screen.findByText(ASK_CREDENTIAL.name)
  fireEvent.click(screen.getByRole("button", { name: "New token" }))
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Replacement" } })
  fireEvent.click(screen.getByRole("button", { name: "Mint token" }))
  await screen.findByText("aqk_once")
  await act(async () => { fireEvent.click(screen.getByRole("button", { name })) })
  expect(screen.queryByRole("button", { name: /copied/i })).toBeNull()
  expect(screen.getByText(/Could not copy/)).toBeInTheDocument()
  expect(screen.getByText("aqk_once")).toBeInTheDocument()
})

it("allows a failed pending grant list to be retried alongside live tokens", async () => {
  vi.mocked(listUncollectedGrants).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([GRANT])
  render(<ApiTokensSection />)
  await screen.findByRole("alert")
  fireEvent.click(screen.getByRole("button", { name: "Retry" }))
  await screen.findByText(GRANT.agentName)
})

it("refreshes pending and active tokens when a collection deadline passes", async () => {
  vi.useFakeTimers()
  try {
    vi.mocked(listUncollectedGrants).mockResolvedValueOnce([{ ...GRANT, expiresAt: new Date(Date.now() + 10000).toISOString() }])
    render(<ApiTokensSection />)
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(screen.getByText(GRANT.agentName)).toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(11000) })
    expect(screen.queryByText(GRANT.agentName)).toBeNull()
    expect(mockListCredentials).toHaveBeenCalledTimes(2)
  } finally { vi.useRealTimers() }
})

it("stops offering the one-time token when a refresh confirms it was revoked elsewhere", async () => {
  const credential = { ...ASK_CREDENTIAL, id: "just-minted" }
  mockMintCredential.mockResolvedValue({ token: "aqk_once", credential })
  render(<ApiTokensSection />)
  await screen.findByText(ASK_CREDENTIAL.name)
  fireEvent.click(screen.getByRole("button", { name: "New token" }))
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Replacement" } })
  fireEvent.click(screen.getByRole("button", { name: "Mint token" }))
  await screen.findByText("aqk_once")
  mockListCredentials.mockResolvedValue([{ ...credential, revokedAt: new Date().toISOString() }])
  await act(async () => { fireEvent(window, new Event("focus")) })
  await waitFor(() => expect(screen.queryByText("aqk_once")).toBeNull())
})

describe("replacement token permissions", () => {
  async function startReplacement() {
    const role = { level: 700, name: "owner" }
    mockListMyOrgs.mockResolvedValue([{ ...ORG, role }, { id: 2, name: "Second Org", role }])
    render(<ApiTokensSection />)
    await screen.findByText(ASK_CREDENTIAL.name)
    fireEvent.click(screen.getByRole("button", { name: "New token" }))
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Replacement" } })
    await pickSelectOption(/Organization/i, /^Acme Org$/)
    fireEvent.click(screen.getByRole("radio", { name: /Act/i }))
  }

  it("requires fresh identity and project creation choices after switching organizations", async () => {
    await startReplacement()
    const identity = screen.getByTestId("token-pii")
    const create = screen.getByTestId("token-can-create-projects")
    fireEvent.click(identity)
    fireEvent.click(create)
    expect(identity).toBeChecked()
    expect(create).toBeChecked()
    await pickSelectOption(/Organization/i, /^Second Org$/)
    expect(identity).not.toBeChecked()
    expect(create).not.toBeChecked()
  })

  it("does not silently restore project creation after switching to ask and back", async () => {
    await startReplacement()
    const create = screen.getByTestId("token-can-create-projects")
    fireEvent.click(create)
    expect(create).toBeChecked()
    fireEvent.click(screen.getByRole("radio", { name: /^Ask/i }))
    expect(create).not.toBeChecked()
    fireEvent.click(screen.getByRole("radio", { name: /Act/i }))
    expect(create).not.toBeChecked()
  })

  it("keeps the submitted options fixed and the dialog open during issuance", async () => {
    await startReplacement()
    mockMintCredential.mockImplementationOnce(() => new Promise(() => {}))
    fireEvent.click(screen.getByRole("button", { name: "Mint token" }))
    expect(mockMintCredential).toHaveBeenCalledOnce()
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Escape", code: "Escape" })
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole("dialog")).toBeInTheDocument()
    expect(screen.getByLabelText("Name")).toBeDisabled()
    expect(screen.getByRole("combobox", { name: /Expiry/i })).toBeDisabled()
  })
})

it.each([-1, 1])("uses server time for settings with a skewed clock (%i)", async sign => {
  const credential = { ...ASK_CREDENTIAL, expiresAt: new Date(Date.now() - sign * 3600000).toISOString(),
    localDeadline: Date.now() + sign * 60000 }
  mockListCredentials.mockResolvedValue([credential])
  render(<ApiTokensSection />)
  await screen.findByText(ASK_CREDENTIAL.name)
  expect(Boolean(screen.queryByRole("button", { name: "Agent setup" }))).toBe(sign > 0)
  expect(Boolean(screen.queryByText(/Choose New token/))).toBe(sign < 0)
})

it("checks for a collected credential at the server deadline even when the local clock is slow", async () => {
  vi.useFakeTimers()
  try {
    const grant = { ...GRANT, expiresAt: new Date(Date.now() + 3600000).toISOString(), localDeadline: Date.now() + 10000 }
    vi.mocked(listUncollectedGrants).mockResolvedValueOnce([grant])
    render(<ApiTokensSection />)
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(screen.getByText(GRANT.agentName)).toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(11000) })
    expect(screen.queryByText(GRANT.agentName)).toBeNull()
    expect(mockListCredentials).toHaveBeenCalledTimes(2)
  } finally { vi.useRealTimers() }
})

it("surfaces a newly created token after the one-time mint response was lost", async () => {
  mockMintCredential.mockRejectedValueOnce(new TypeError("Failed to fetch"))
  render(<ApiTokensSection />)
  await screen.findByText(ASK_CREDENTIAL.name)
  fireEvent.click(screen.getByRole("button", { name: "New token" }))
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Replacement" } })
  mockListCredentials.mockResolvedValue([{ ...ASK_CREDENTIAL, id: "lost", name: "Replacement", tokenPrefix: "aqk_lost" }])
  fireEvent.click(screen.getByRole("button", { name: "Mint token" }))
  await screen.findByRole("alert")
  expect(mockListCredentials).toHaveBeenCalledTimes(2)
  expect(screen.getByRole("alert")).toHaveTextContent(/check your token list/i)
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(await screen.findByText(/aqk_lost/)).toBeInTheDocument()
  expect(mockMintCredential).toHaveBeenCalledOnce()
})

it("retires stale setup and revoke actions when a committed revoke loses its response", async () => {
  mockRevokeCredential.mockRejectedValueOnce(new TypeError("Failed to fetch"))
  render(<ApiTokensSection />)
  await screen.findByText(ASK_CREDENTIAL.name)
  fireEvent.click(screen.getByRole("button", { name: "Revoke" }))
  mockListCredentials.mockResolvedValue([{ ...ASK_CREDENTIAL, revokedAt: new Date().toISOString() }])
  fireEvent.click(await screen.findByRole("button", { name: "Revoke token" }))
  await waitFor(() => expect(mockListCredentials).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(screen.queryByText("Revoke token?")).toBeNull())
  expect(screen.queryByText("Agent setup")).toBeNull()
})

it("shows the optional permissions needed to replace an expired integration", async () => {
  mockListCredentials.mockResolvedValue([{ ...ASK_CREDENTIAL, mode: "act", orgId: "1", pii: true,
    canCreateProjects: true, expiresAt: new Date(Date.now() - 3600000).toISOString() }])
  render(<ApiTokensSection />)
  const row = (await screen.findByText(ASK_CREDENTIAL.name)).closest("li")!
  expect(row).toHaveTextContent(/translator names/i)
  expect(row).toHaveTextContent(/creat.*projects/i)
})
