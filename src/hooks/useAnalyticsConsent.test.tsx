import { beforeEach, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { analyticsAccount } from "@/lib/analytics-account"
import { ANALYTICS_DISCLOSURE_VERSION } from "../../shared/analytics-consent"
import { useAnalyticsEnabled } from "./useAnalyticsConsent"

vi.mock("@/lib/frontier/auth", () => ({ AUTH_BASE: "https://test.invalid", isJwtExpired: () => false }))
// test-setup replaces the account store with an inert one; this suite is about
// what the real store publishes, so it gets a real one with a stubbed request.
vi.mock("@/lib/analytics-account", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/analytics-account")>()
  return {
    ...actual,
    analyticsAccount: new actual.AnalyticsAccount(async () => ({
      accountId: "a",
      decision: { allowed: true, disclosureVersion: ANALYTICS_DISCLOSURE_VERSION, revision: "r1", decidedAt: new Date().toISOString(), source: "settings" as const },
    })),
  }
})

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true)
})

it("renders for a change of the answer, not for each step of a consent read", async () => {
  let renders = 0
  const { result } = renderHook(() => { renders += 1; return useAnalyticsEnabled() })
  expect(result.current).toBe(false)
  expect(renders).toBe(1)

  // What a return to the tab does while sharing is off: the store publishes
  // "suspended" and "account cleared", and the answer is still no.
  let published = 0
  const unsubscribe = analyticsAccount.subscribe(() => { published += 1 })
  act(() => { analyticsAccount.suspend(); analyticsAccount.invalidate() })
  expect(published).toBe(3)
  expect(renders).toBe(1)

  // A read that turns sharing on publishes three more times; one changes the answer.
  await act(() => analyticsAccount.activate({ username: "a", jwt: "a", createdAt: "now" }))
  unsubscribe()
  expect(published).toBe(6)
  expect(result.current).toBe(true)
  expect(renders).toBe(2)
})
