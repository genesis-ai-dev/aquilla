import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, expect, it, vi } from "vitest"
import { nextTokenExpiry, updateTokenNotice } from "@/lib/sync/credentials"
import { TokenExpiryBanner } from "./TokenExpiryBanner"

vi.mock("@/lib/sync/credentials", () => ({ nextTokenExpiry: vi.fn(), updateTokenNotice: vi.fn() }))
const lookup = vi.mocked(nextTokenExpiry)
const hour = 3600_000
function notice(hours: number, oauth = false) {
  const days: 1 | 7 = hours <= 24 ? 1 : 7
  return { next: { id: "upcoming", days, prefix: "aqk_example", expiresAt: new Date(Date.now() + hours * hour).toISOString(), oauth } }
}
function app(account = "alice") {
  return <MemoryRouter><TokenExpiryBanner key={account} jwt={account} /></MemoryRouter>
}

afterEach(() => {
  lookup.mockReset()
  vi.mocked(updateTokenNotice).mockReset()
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
  lookup.mockResolvedValueOnce(notice(168, true)).mockResolvedValue({ next: null })
  render(app())
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(screen.getByRole("status")).toHaveTextContent(/Reconnect your agent/)
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
  await act(async () => { await vi.advanceTimersByTimeAsync(hour) })
  expect(screen.queryByRole("status")).toBeNull()
  expect(updateTokenNotice).toHaveBeenCalledWith("alice", { ids: [], upcoming: { id: "upcoming", days: 7 } })
  lookup.mockResolvedValue(notice(24, true))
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

const expired = { id: "cred1", prefix: "aqk_example", retried: false, oauth: false }

it("shows one dismissal for expired tokens, links to settings, and saves only the displayed IDs", async () => {
  const others = [{ id: "second", days: 1 as const }, { id: "third", days: 7 as const }]
  lookup.mockResolvedValueOnce({ next: { ...notice(24).next, count: 3, others }, expired: [expired, { ...expired, id: "cred2", oauth: true }] }).mockResolvedValue({ next: null })
  render(app())
  expect(await screen.findByRole("status")).toHaveTextContent(/expired API tokens.*New token.*Reconnect/)
  expect(screen.getByRole("status")).toHaveTextContent(/3 API tokens are expiring soon/)
  expect(screen.getByRole("link", { name: "Manage API tokens" })).toHaveAttribute("href", "/preferences/api-tokens")
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull())
  expect(updateTokenNotice).toHaveBeenCalledWith("alice", {
    ids: ["cred1", "cred2"], upcoming: { id: "upcoming", days: 1, others },
  })
})

it("switches to the expired message at the deadline and reports a later failed use", async () => {
  vi.useFakeTimers()
  const deadline = Date.now() + hour
  lookup.mockImplementation(async () => Date.now() < deadline ? notice((deadline - Date.now()) / hour) : { next: null, expired: [expired] })
  render(app())
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  await act(async () => { await vi.advanceTimersByTimeAsync(hour + 200) })
  expect(screen.getByRole("status")).toHaveTextContent(/has expired/)
  lookup.mockResolvedValue({ next: null })
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(screen.queryByRole("status")).toBeNull()
  lookup.mockResolvedValue({ next: null, expired: [{ ...expired, retried: true }] })
  await act(async () => { await vi.advanceTimersByTimeAsync(hour) })
  expect(screen.getByRole("status")).toHaveTextContent(/request failed/)
})

it("drops a stale advance deadline offline and fetches the expired notice on reconnect", async () => {
  vi.useFakeTimers()
  lookup.mockResolvedValueOnce(notice(1)).mockRejectedValue(new Error("offline"))
  render(app())
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(screen.getByRole("status")).toHaveTextContent(/expires on/)
  await act(async () => { await vi.advanceTimersByTimeAsync(hour + 200) })
  expect(screen.queryByRole("status")).toBeNull()
  lookup.mockResolvedValue({ next: null, expired: [expired] })
  await act(async () => { fireEvent(window, new Event("online")) })
  expect(screen.getByRole("status")).toHaveTextContent(/has expired/)
})

it("refreshes on returning to a tab and ignores an older in-flight response", async () => {
  let finish!: (value: ReturnType<typeof notice>) => void
  lookup.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    .mockResolvedValue({ next: null })
  render(app())
  await act(async () => { fireEvent(window, new Event("focus")) })
  await act(async () => { finish(notice(24)) })
  expect(screen.queryByRole("status")).toBeNull()
  expect(lookup).toHaveBeenCalledTimes(2)
})

it("never displays an advance warning that already expired in transit", async () => {
  lookup.mockResolvedValue({ ...notice(-1), expired: [expired] })
  render(app())
  const banner = await screen.findByRole("status")
  expect(banner).toHaveTextContent("has expired")
  expect(banner).not.toHaveTextContent("expires on")
  expect(lookup).toHaveBeenCalledTimes(2)
})

it("explains a failed request alongside other expiries and dismisses only that failure version", async () => {
  lookup.mockResolvedValueOnce({ next: null, expired: [
    { ...expired, retried: true, failureVersion: "123.45" },
    { ...expired, id: "cred2", oauth: true },
  ] }).mockResolvedValue({ next: null })
  render(app())
  const banner = await screen.findByRole("status")
  expect(banner).toHaveTextContent("request failed")
  expect(banner).toHaveTextContent("expired API tokens")
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
  await waitFor(() => expect(updateTokenNotice).toHaveBeenCalledWith("alice", {
    ids: ["cred1", "cred2"], failureVersions: { cred1: "123.45" },
  }))
})

it("refreshes once when the only deadline expired while the response was traveling", async () => {
  lookup.mockResolvedValueOnce(notice(-1)).mockResolvedValue({ next: null, expired: [expired] })
  render(app())
  await act(async () => {})
  expect(lookup).toHaveBeenCalledTimes(2)
  expect(screen.getByRole("status")).toHaveTextContent("has expired")
})

it("bounds refresh attempts for an unreadable deadline and keeps confirmed expiries", async () => {
  lookup.mockResolvedValue({ next: { ...notice(24).next, expiresAt: "invalid" }, expired: [expired] })
  render(app())
  const banner = await screen.findByRole("status")
  expect(banner).toHaveTextContent("has expired")
  expect(banner).not.toHaveTextContent("expires on")
  expect(lookup).toHaveBeenCalledTimes(2)
})

it("keeps a newer warning if an old dismissal finishes while the follow-up read is offline", async () => {
  let finish!: () => void
  vi.mocked(updateTokenNotice).mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
  lookup.mockResolvedValueOnce(notice(24)).mockResolvedValueOnce({ next: null, expired: [expired] })
    .mockRejectedValue(new Error("offline"))
  render(app())
  fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }))
  await act(async () => { fireEvent(window, new Event("focus")) })
  expect(screen.getByRole("status")).toHaveTextContent("has expired")
  await act(async () => { finish() })
  expect(screen.getByRole("status")).toHaveTextContent("has expired")
})

it("retries a failed startup check while the owner is working without a focus change", async () => {
  vi.useFakeTimers()
  lookup.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue(notice(1))
  render(app())
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(screen.getByRole("status")).toHaveTextContent("expires on")
})

it.each([-2, 2])("uses the server countdown when the device clock differs by %i hours", async offset => {
  vi.useFakeTimers()
  const upcoming = { ...notice(offset).next, remainingMs: 5000, days: 1 as const }
  lookup.mockResolvedValueOnce({ next: upcoming }).mockResolvedValue({ next: null, expired: [expired] })
  render(app())
  await act(async () => { await vi.advanceTimersByTimeAsync(100) })
  expect(screen.getByRole("status")).toHaveTextContent(/aqk_example.*Replace it/)
  await act(async () => { await vi.advanceTimersByTimeAsync(5100) })
  expect(screen.getByRole("status")).toHaveTextContent(/has expired/)
})
