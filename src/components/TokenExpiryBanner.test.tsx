import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, expect, it, vi } from "vitest"
import { nextTokenExpiry } from "@/lib/sync/credentials"
import { TokenExpiryBanner } from "./TokenExpiryBanner"

vi.mock("@/lib/sync/credentials", () => ({ nextTokenExpiry: vi.fn() }))
const lookup = vi.mocked(nextTokenExpiry)
const hour = 3600_000
function notice(hours: number, oauth = false) {
  return { next: { prefix: "aqk_example", expiresAt: new Date(Date.now() + hours * hour).toISOString(), oauth } }
}
function app(account = "alice") {
  return <MemoryRouter><TokenExpiryBanner key={account} jwt={account} /></MemoryRouter>
}

afterEach(() => {
  lookup.mockReset()
  vi.useRealTimers()
})

it("shows a personal token deadline and links directly to token settings", async () => {
  lookup.mockResolvedValue(notice(24))
  render(app())
  expect(await screen.findByRole("status")).toHaveTextContent(/aqk_example.*Replace it/)
  const manage = screen.getByRole("link", { name: "Manage API tokens" })
  expect(manage).toHaveAttribute("href", "/preferences/api-tokens")
  fireEvent.click(manage)
  expect(screen.queryByRole("status")).toBeNull()
})

it("brings a dismissed OAuth reminder back at the next milestone in an open app", async () => {
  vi.useFakeTimers()
  lookup.mockResolvedValue(notice(50, true))
  render(app())
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(screen.getByRole("status")).toHaveTextContent(/Reconnect your agent/)
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
  await act(async () => { await vi.advanceTimersByTimeAsync(hour) })
  expect(screen.queryByRole("status")).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(hour) })
  expect(screen.getByRole("status")).toBeInTheDocument()
})

it("does not carry a reminder to another account without tokens", async () => {
  lookup.mockResolvedValueOnce(notice(24)).mockResolvedValue({ next: null })
  const view = render(app())
  await screen.findByRole("status")
  view.rerender(app("bob"))
  await waitFor(() => expect(lookup).toHaveBeenCalledWith("bob"))
  expect(screen.queryByRole("status")).toBeNull()
})

it("stays quiet offline and checks again on reconnect", async () => {
  lookup.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(notice(24))
  render(app())
  await waitFor(() => expect(lookup).toHaveBeenCalledOnce())
  expect(screen.queryByRole("status")).toBeNull()
  fireEvent(window, new Event("online"))
  expect(await screen.findByRole("status")).toBeInTheDocument()
})

it("shows affected members only project information and no token controls", async () => {
  lookup.mockResolvedValue({ next: null, shared: [
    { project: "Book", expiresAt: notice(30).next.expiresAt, manager: false },
  ] })
  render(app())
  expect(await screen.findByRole("status")).toHaveTextContent(/Book.*Contact your project administrator/)
  expect(screen.queryByRole("link")).toBeNull()
  expect(screen.queryByText(/aqk_|API token/)).toBeNull()
})
