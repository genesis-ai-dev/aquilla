import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { useMeteredOffers, type MeteredOffer } from "@/lib/offline/metered-download"
import { UpdateIndicator } from "./UpdateIndicator"

const offer = { version: "2026.12.18.03", signature: "first", bytes: 1_000_001 }
const newer = { version: "2026.12.18.04", signature: "second", bytes: 500_000 }

function Coordinator({ check, enabled = true }: {
  check: (approved: MeteredOffer | null) => Promise<MeteredOffer | null>
  enabled?: boolean
}) {
  useMeteredOffers(enabled, check)
  return <I18nProvider><UpdateIndicator /><UpdateIndicator /></I18nProvider>
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it("quotes once across multiple indicators and requires fresh consent for a smaller replacement", async () => {
  vi.stubGlobal("__TAURI__", {})
  const user = userEvent.setup()
  let finish!: (value: MeteredOffer) => void
  const check = vi.fn(async (approved: MeteredOffer | null) => {
    if (!approved) return offer
    if (approved === offer) return new Promise<MeteredOffer>(resolve => { finish = resolve })
    return null
  })
  render(<Coordinator check={check} />)
  const [first, second] = await screen.findAllByRole("button", { name: "Download ≤ 2 MB" })
  expect(check.mock.calls).toEqual([[null]])
  await user.click(first)
  expect(second).toBeDisabled()
  expect(screen.getAllByRole("button", { name: "Downloading…" })).toHaveLength(2)
  await act(async () => finish(newer))
  expect(check.mock.calls).toEqual([[null], [offer]])
  await user.click(screen.getAllByRole("button", { name: "Download ≤ 1 MB" })[1])
  expect(check.mock.calls).toEqual([[null], [offer], [newer]])
  expect(screen.queryAllByRole("button")).toHaveLength(0)
})

it("requires another click after failure and discards a delayed quote after blur", async () => {
  vi.stubGlobal("__TAURI__", {})
  const check = vi.fn(async (approved: MeteredOffer | null) => {
    if (approved) throw new Error("offline")
    return offer
  })
  const view = render(<Coordinator check={check} />)
  await userEvent.setup().click((await screen.findAllByRole("button", { name: "Download ≤ 2 MB" }))[0])
  expect(screen.getAllByRole("button", { name: "Retry ≤ 2 MB" })).toHaveLength(2)
  let finish!: (value: MeteredOffer) => void
  check.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  act(() => { window.dispatchEvent(new Event("aquilla:bundle-confirmed")) })
  await waitFor(() => expect(check).toHaveBeenCalledTimes(3))
  view.rerender(<Coordinator check={check} enabled={false} />)
  await act(async () => finish(newer))
  expect(screen.queryAllByRole("button")).toHaveLength(0)
  expect(check.mock.calls).toEqual([[null], [offer], [null]])
})

it("polls only for metadata and never displays an invalid size", async () => {
  vi.stubGlobal("__TAURI__", {})
  vi.useFakeTimers()
  const check = vi.fn(async () => ({ ...offer, bytes: -1 }))
  render(<Coordinator check={check} />)
  await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
  expect(check.mock.calls).toEqual([[null], [null], [null]])
  expect(screen.queryAllByRole("button")).toHaveLength(0)
})
