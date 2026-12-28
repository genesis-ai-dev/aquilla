import { describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { useOfflineOrgState } from "./useOfflineOrgState"

vi.mock("@/lib/offline/is-tauri", () => ({ isTauriRuntime: () => true }))
vi.mock("@/lib/offline/server-reachability", () => ({ useServerReachability: () => false }))
vi.mock("@/lib/offline/connectivity-wait", () => ({ useConnectivityWaitOver: () => false }))

const guestOrgs = [{ id: 7, name: "Guest org" }] as unknown as Parameters<
  ReturnType<typeof useOfflineOrgState>["setCachedGuestOrgs"]
>[0]

describe("useOfflineOrgState", () => {
  it("does not carry one account's cached guest orgs over to the next", () => {
    const { result, rerender } = renderHook((props: { username: string }) =>
      useOfflineOrgState({ jwt: null, username: props.username }), { initialProps: { username: "anna" } })
    act(() => result.current.setCachedGuestOrgs(guestOrgs))
    expect(result.current.cachedGuestOrgs).toEqual(guestOrgs)

    rerender({ username: "ben" })
    expect(result.current.cachedGuestOrgs).toBeNull()
  })

  it("keeps a late answer for the previous account away from the new one", () => {
    const { result, rerender } = renderHook((props: { username: string }) =>
      useOfflineOrgState({ jwt: null, username: props.username }), { initialProps: { username: "anna" } })
    const setForAnna = result.current.setCachedGuestOrgs
    rerender({ username: "ben" })
    act(() => setForAnna(guestOrgs))
    expect(result.current.cachedGuestOrgs).toBeNull()
  })
})
