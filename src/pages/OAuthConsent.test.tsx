import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { OAuthConsent } from "./OAuthConsent"
import { leaveForClient, mcpOAuthCall } from "@/lib/sync/agent-connect"

vi.mock("@/hooks/useFrontierSession", () => ({ useFrontierSession: () => ({ session: { jwt: "jwt", username: "alice" }, loading: false }) }))
vi.mock("@/lib/sync/agent-connect", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/sync/agent-connect")>()),
  mcpOAuthCall: vi.fn(),
  leaveForClient: vi.fn(),
}))
const api = vi.mocked(mcpOAuthCall)
const leave = vi.mocked(leaveForClient)
const QUERY = "response_type=code&client_id=https%3A%2F%2Fchatgpt.com%2Foauth%2Fclient.json" +
  "&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fcb&code_challenge=abc&code_challenge_method=S256&state=s1&scope=ask&junk=1"
const PARAMS = {
  response_type: "code", client_id: "https://chatgpt.com/oauth/client.json", redirect_uri: "https://chatgpt.com/cb",
  code_challenge: "abc", code_challenge_method: "S256", state: "s1", scope: "ask",
}
const described = { clientName: "ChatGPT", clientHost: "chatgpt.com", redirectHost: "chatgpt.com", mode: "act" as const, organizations: [{ id: "1", name: "Come and See" }, { id: "2", name: "Second org" }] }
const mount = () => render(<MemoryRouter initialEntries={[`/oauth/consent?${QUERY}`]}><OAuthConsent /></MemoryRouter>)

beforeEach(() => {
  api.mockReset(); leave.mockReset()
  api.mockResolvedValueOnce({ ok: true, data: described })
})

describe("OAuth consent for MCP hosts", () => {
  it("names the client by its verified domain and sends back only OAuth parameters", async () => {
    mount()
    expect(await screen.findByText("Connect ChatGPT to Aquilla")).toBeInTheDocument()
    expect(screen.getByText(/Request from chatgpt\.com/)).toBeInTheDocument()
    expect(screen.getByText(/return to chatgpt\.com/)).toBeInTheDocument()
    // Unknown query keys (`junk`) never reach the server.
    expect(api).toHaveBeenCalledWith("jwt", "request", PARAMS)
  })

  it("approves selected organizations in fixed act mode and returns to the client", async () => {
    mount()
    const allow = await screen.findByRole("button", { name: "Allow access" })
    expect(screen.getByText(/Access expires in 90 days/)).toBeInTheDocument()
    // Nothing chosen yet: nothing to approve.
    expect(allow).toBeDisabled()
    expect(screen.queryByRole("radio")).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole("checkbox", { name: "Come and See" }))
    api.mockResolvedValueOnce({ ok: true, data: { redirect: "https://chatgpt.com/cb?code=c&state=s1" } })
    fireEvent.click(allow)
    await waitFor(() => expect(api).toHaveBeenLastCalledWith("jwt", "decision", {
      ...PARAMS, approve: true, org_ids: ["1"],
    }))
    expect(leave).toHaveBeenCalledWith("https://chatgpt.com/cb?code=c&state=s1")
    expect(await screen.findByRole("status")).toHaveTextContent("Returning you to chatgpt.com")
  })

  it("selects all current organizations and can exclude an individual organization", async () => {
    mount()
    const allow = await screen.findByRole("button", { name: "Allow access" })
    fireEvent.click(screen.getByRole("checkbox", { name: "All current organizations" }))
    expect(screen.getByRole("checkbox", { name: "Come and See" })).toBeChecked()
    expect(screen.getByRole("checkbox", { name: "Second org" })).toBeChecked()
    fireEvent.click(screen.getByRole("checkbox", { name: "Come and See" }))
    expect(screen.getByRole("checkbox", { name: "All current organizations" })).not.toBeChecked()
    api.mockResolvedValueOnce({ ok: true, data: { redirect: "https://chatgpt.com/cb?code=c" } })
    fireEvent.click(allow)
    await waitFor(() => expect(api).toHaveBeenLastCalledWith("jwt", "decision", {
      ...PARAMS, approve: true, org_ids: ["2"],
    }))
  })

  it("cannot grant access when no organizations are eligible", async () => {
    api.mockReset()
    api.mockResolvedValueOnce({ ok: true, data: { ...described, organizations: [] } })
    mount()
    expect(await screen.findByRole("button", { name: "Allow access" })).toBeDisabled()
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument()
  })

  it("denies without choosing a scope", async () => {
    mount()
    const deny = await screen.findByRole("button", { name: "Deny access" })
    api.mockResolvedValueOnce({ ok: true, data: { redirect: "https://chatgpt.com/cb?error=access_denied" } })
    fireEvent.click(deny)
    await waitFor(() => expect(api).toHaveBeenLastCalledWith("jwt", "decision", { ...PARAMS, approve: false }))
    await waitFor(() => expect(leave).toHaveBeenCalledWith("https://chatgpt.com/cb?error=access_denied"))
  })

  it("hands a request error back to a trusted client instead of showing consent", async () => {
    api.mockReset()
    api.mockResolvedValueOnce({ ok: false, status: 400, redirect: "https://chatgpt.com/cb?error=invalid_request" })
    mount()
    await waitFor(() => expect(leave).toHaveBeenCalledWith("https://chatgpt.com/cb?error=invalid_request"))
    expect(screen.queryByRole("button", { name: "Allow access" })).not.toBeInTheDocument()
  })

  it("refuses an untrusted request outright, with nowhere to send it", async () => {
    api.mockReset()
    api.mockResolvedValueOnce({ ok: false, status: 400 })
    mount()
    expect(await screen.findByRole("alert")).toHaveTextContent("not valid")
    expect(leave).not.toHaveBeenCalled()
    expect(screen.queryByRole("button", { name: "Allow access" })).not.toBeInTheDocument()
  })
})

// Zapier runs automations unattended on its own servers, so the human picks
// how far it may go. The default must be the cautious one (ask), and a
// read-only grant must not carry a mode that suggests it can write.
describe("OAuth consent for the pre-registered Zapier client", () => {
  const zapier = { ...described, clientName: "Zapier", clientHost: "zapier.com", redirectHost: "zapier.com", mode: "ask" as const, scopeChoices: true }
  beforeEach(() => {
    api.mockReset()
    api.mockResolvedValueOnce({ ok: true, data: zapier })
  })

  it("says the app is registered instead of warning about a self-declared name", async () => {
    mount()
    expect(await screen.findByText(/Zapier is registered with Aquilla/)).toBeInTheDocument()
    expect(screen.queryByText(/Request from/)).not.toBeInTheDocument()
  })

  it("defaults to read and write in ask mode and sends the choice", async () => {
    mount()
    const allow = await screen.findByRole("button", { name: "Allow access" })
    expect(screen.getByRole("radio", { name: /^Ask/ })).toBeChecked()
    expect(screen.getByRole("radio", { name: /^Read and write/ })).toBeChecked()
    fireEvent.click(screen.getByRole("checkbox", { name: "Come and See" }))
    api.mockResolvedValueOnce({ ok: true, data: { redirect: "https://zapier.com/cb?code=c" } })
    fireEvent.click(allow)
    await waitFor(() => expect(api).toHaveBeenLastCalledWith("jwt", "decision", {
      ...PARAMS, approve: true, org_ids: ["1"], mode: "ask", access: "write",
    }))
  })

  it("hides the mode once read-only is chosen", async () => {
    mount()
    await screen.findByRole("button", { name: "Allow access" })
    fireEvent.click(screen.getByRole("radio", { name: /^Read-only/ }))
    expect(screen.queryByRole("radio", { name: /^Act/ })).not.toBeInTheDocument()
    expect(screen.getByText(/Mode only applies/)).toBeInTheDocument()
  })
})

// AQU-2504 — the platform-admin support-access option. It is offered only when
// the server says so, and it REPLACES the org picker rather than adding to it,
// so the page must not send an org selection alongside it.
describe("support access (AQU-2504)", () => {
  const withSupport = { ...described, supportAccessAvailable: true }

  it("is absent for an ordinary user, who still has to choose organizations", async () => {
    mount()
    expect(await screen.findByRole("button", { name: "Allow access" })).toBeDisabled()
    expect(screen.queryByRole("checkbox", { name: /Connect for support work/ })).not.toBeInTheDocument()
  })

  it("grants every organization with no selection, and sends support_access instead of org_ids", async () => {
    api.mockReset()
    api.mockResolvedValueOnce({ ok: true, data: withSupport })
    mount()
    const allow = await screen.findByRole("button", { name: "Allow access" })
    // Without the toggle this consent still needs an org, exactly as before.
    expect(allow).toBeDisabled()

    fireEvent.click(screen.getByRole("checkbox", { name: /Connect for support work/ }))
    // The grant is every org, so there is nothing left to pick — and the picker
    // says so rather than sitting there empty and enabled.
    expect(allow).toBeEnabled()
    expect(screen.getByText(/covers every organization/)).toBeInTheDocument()
    // The maintainer-scope hint describes the picker, so it goes with it —
    // leaving it up beside "every organization" would contradict the grant.
    expect(screen.queryByText(/maintainer access or higher/)).not.toBeInTheDocument()
    // The org checkboxes are gone, not merely disabled: leaving a stale
    // selection on screen beside "every organization" would misdescribe the grant.
    expect(screen.queryByRole("checkbox", { name: "Come and See" })).not.toBeInTheDocument()

    api.mockResolvedValueOnce({ ok: true, data: { redirect: "https://chatgpt.com/cb?code=c" } })
    fireEvent.click(allow)
    await waitFor(() => expect(api).toHaveBeenLastCalledWith("jwt", "decision", {
      ...PARAMS, approve: true, support_access: true,
    }))
  })

  it("falls back to the org picker when the toggle is turned off again", async () => {
    api.mockReset()
    api.mockResolvedValueOnce({ ok: true, data: withSupport })
    mount()
    const toggle = await screen.findByRole("checkbox", { name: /Connect for support work/ })
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    const allow = screen.getByRole("button", { name: "Allow access" })
    expect(allow).toBeDisabled()
    fireEvent.click(screen.getByRole("checkbox", { name: "Second org" }))
    api.mockResolvedValueOnce({ ok: true, data: { redirect: "https://chatgpt.com/cb?code=c" } })
    fireEvent.click(allow)
    await waitFor(() => expect(api).toHaveBeenLastCalledWith("jwt", "decision", {
      ...PARAMS, approve: true, org_ids: ["2"],
    }))
  })
})

describe("reconnecting after expiry", () => {
  it.each(["MCP", "Zapier", "support"])("gives one consistent token lifetime for %s", async kind => {
    api.mockReset().mockResolvedValueOnce({ ok: true, data: {
      ...described, scopeChoices: kind === "Zapier", supportAccessAvailable: kind === "support",
    } })
    mount()
    await screen.findByRole("button", { name: "Allow access" })
    if (kind === "support") fireEvent.click(screen.getByRole("checkbox", { name: /Connect for support work/ }))
    expect(screen.queryByText(/doesn.t expire/i)).toBeNull()
    expect(screen.getByText(/90 days/)).toBeInTheDocument()
    expect(screen.queryByText(/expires with your current admin session/)).toBeNull()
  })

  it.each([429, 500, 502, 503, 200, 0])("lets the owner retry temporary request failure %s without reapproving", async status => {
    api.mockReset()
    if (status) api.mockResolvedValueOnce({ ok: false, status })
    else api.mockRejectedValueOnce(new Error("offline"))
    api.mockResolvedValueOnce({ ok: true, data: described })
    mount()
    await screen.findByRole("alert")
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    expect(await screen.findByRole("button", { name: "Allow access" })).toBeDisabled()
    expect(api).toHaveBeenLastCalledWith("jwt", "request", PARAMS)
    expect(leave).not.toHaveBeenCalled()
  })

  it.each([true, false])("ignores a decision response after leaving the consent page (approve=%s)", async approve => {
    const view = mount()
    const allow = await screen.findByRole("button", { name: "Allow access" })
    fireEvent.click(screen.getByRole("checkbox", { name: "Come and See" }))
    let finish!: () => void
    const result = new Promise<void>(resolve => { finish = resolve })
    api.mockImplementationOnce(async () => {
      await result
      return { ok: false, status: 400, redirect: "https://chatgpt.com/cb?error=invalid_request" }
    })
    fireEvent.click(approve ? allow : screen.getByRole("button", { name: "Deny access" }))
    view.unmount()
    finish()
    await result
    await Promise.resolve()
    expect(leave).not.toHaveBeenCalled()
  })

  it("drops stale selections and reloads eligible organizations after a scope rejection", async () => {
    mount()
    const allow = await screen.findByRole("button", { name: "Allow access" })
    fireEvent.click(screen.getByRole("checkbox", { name: "Come and See" }))
    api.mockResolvedValueOnce({ ok: false, status: 403 })
      .mockResolvedValueOnce({ ok: true, data: { ...described, organizations: described.organizations.slice(1) } })
    fireEvent.click(allow)
    await screen.findByRole("alert")
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    expect(await screen.findByRole("button", { name: "Allow access" })).toBeDisabled()
    expect(screen.queryByRole("checkbox", { name: "Come and See" })).toBeNull()
  })
})
