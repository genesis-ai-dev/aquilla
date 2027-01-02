// AQU-190 — unit tests for useProjectHealth.
//
// The critical invariant tested here: useProjectHealth MUST mint a sync-token
// via `makeSyncTokenFetcher` (which calls POST /api/v2/sync-token and returns a
// JWT with aud=sync). Passing the raw session.jwt is WRONG — the sync-worker's
// verifyTokenForProject rejects it with 401 "invalid token signature" because
// the auth-worker JWT does not have aud=sync.
//
// These tests fail if someone reverts the fix to `async () => session.jwt`.

import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"
import type { DecaySettings } from "@/lib/parsers/types"

// --- module mocks (hoisted before imports) ---

// We capture the minted-token getToken function that useHealthRollup receives.
let capturedGetToken: (() => Promise<string | null>) | undefined
let capturedLane: string | undefined
let capturedDecaySettings: DecaySettings | undefined

vi.mock("./useHealthRollup", () => ({
  useHealthRollup: vi.fn((args: { getToken?: () => Promise<string | null>; lane?: string; decaySettings?: DecaySettings; projectHealth?: number; loading?: boolean; [key: string]: unknown }) => {
    capturedGetToken = args.getToken
    capturedLane = args.lane
    capturedDecaySettings = args.decaySettings
    return { projectHealth: 42, fileHealth: new Map(), loading: false, error: null }
  }),
}))

// Track calls to makeSyncTokenFetcher so we can assert it is called (not session.jwt).
const mockFetcher = vi.fn(async () => "minted-sync-token")
const makeSyncTokenFetcherMock = vi.fn(() => mockFetcher)

vi.mock("@/lib/sync/sync-token", () => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  makeSyncTokenFetcher: (...args: any[]) => (makeSyncTokenFetcherMock as (...a: unknown[]) => typeof mockFetcher)(...args),
}))

let currentSession = { jwt: "raw-auth-jwt", username: "alice" }

vi.mock("./useFrontierSession", () => ({
  useFrontierSession: vi.fn(() => ({ session: currentSession })),
}))

// --- import after mocks ---
import { useProjectHealth } from "./useProjectHealth"

describe("useProjectHealth (AQU-190)", () => {
  beforeEach(() => {
    currentSession = { jwt: "raw-auth-jwt", username: "alice" }
    capturedGetToken = undefined
    capturedLane = undefined
    capturedDecaySettings = undefined
    makeSyncTokenFetcherMock.mockClear()
    mockFetcher.mockClear()
  })

  it("calls makeSyncTokenFetcher with the projectId and sentinel __project__ fileId", async () => {
    const { result } = renderHook(() => useProjectHealth("proj-abc"))

    await waitFor(() => expect(result.current.projectHealth).toBe(42))

    // makeSyncTokenFetcher must have been called — raw jwt bypass would skip this.
    expect(makeSyncTokenFetcherMock).toHaveBeenCalled()

    const call = makeSyncTokenFetcherMock.mock.calls[0] as unknown as [() => string | null, string, string]
    const [getJwt, projectId, fileId] = call
    expect(projectId).toBe("proj-abc")
    // The sentinel must match the established convention used across the codebase.
    expect(fileId).toBe("__project__")
    // The jwt accessor must return the session jwt.
    expect(getJwt()).toBe("raw-auth-jwt")
  })

  it("passes the MINTED token (not session.jwt) to useHealthRollup via getToken", async () => {
    renderHook(() => useProjectHealth("proj-abc"))

    await waitFor(() => expect(capturedGetToken).toBeDefined())

    // Calling the getToken that useHealthRollup receives must call our mock fetcher,
    // NOT return the raw auth JWT directly.
    const token = await capturedGetToken!()

    // Must be the value our mock fetcher returned, not the raw auth-worker JWT.
    expect(token).toBe("minted-sync-token")
    expect(token).not.toBe("raw-auth-jwt")
    // The mock fetcher (representing the actual sync-token mint) was called.
    expect(mockFetcher).toHaveBeenCalled()
  })

  it("forwards the selected lane to the rollup", async () => {
    const { result } = renderHook(() => useProjectHealth("proj-abc", "es"))
    await waitFor(() => expect(result.current.projectHealth).toBe(42))
    expect(capturedLane).toBe("es")
  })

  // AQU-2096. WHY: Project Settings -> Health -> "Max hops" saved a value that
  // reached no request. useHealthRollup could always send it; this hook is its
  // only caller and never handed the project's decay settings in, so the card's
  // ring was always computed with the server defaults.
  it("forwards the project's decay settings to the rollup", async () => {
    const decaySettings: DecaySettings = { maxHops: 1, perHopDecay: 0.5 }
    const { result } = renderHook(() => useProjectHealth("proj-abc", "es", decaySettings))
    await waitFor(() => expect(result.current.projectHealth).toBe(42))
    expect(capturedDecaySettings).toEqual({ maxHops: 1, perHopDecay: 0.5 })
  })

  it("sends no decay settings for a project that never saved any", async () => {
    const { result } = renderHook(() => useProjectHealth("proj-abc"))
    await waitFor(() => expect(result.current.projectHealth).toBe(42))
    expect(capturedDecaySettings).toBeUndefined()
  })

  it("returns null projectHealth when projectId is null (no fetch, no mint)", () => {
    const { result } = renderHook(() => useProjectHealth(null))

    // getToken should be undefined — there's nothing to mint for a null projectId.
    expect(capturedGetToken).toBeUndefined()
    // makeSyncTokenFetcher should not be called when projectId is null.
    expect(makeSyncTokenFetcherMock).not.toHaveBeenCalled()
    // Hook returns stable shape.
    expect(result.current.loading).toBe(false)
  })

  it("reuses the same fetcher instance for the same projectId across re-renders (no stampede)", async () => {
    // Re-rendering the hook with the same projectId must not call makeSyncTokenFetcher again.
    const { rerender } = renderHook(() => useProjectHealth("proj-xyz"))
    await waitFor(() => expect(makeSyncTokenFetcherMock).toHaveBeenCalledTimes(1))

    rerender()
    rerender()

    // Still only one fetcher built — cache hit.
    expect(makeSyncTokenFetcherMock).toHaveBeenCalledTimes(1)
  })

  it("does not reuse a cached JWT accessor after the active account changes", async () => {
    const { rerender } = renderHook(() => useProjectHealth("proj-account-boundary"))
    await waitFor(() => expect(makeSyncTokenFetcherMock).toHaveBeenCalledTimes(1))

    const calls = makeSyncTokenFetcherMock.mock.calls as unknown as Array<
      [() => string | null, string, string]
    >
    const aliceGetJwt = calls[0][0]
    expect(aliceGetJwt()).toBe("raw-auth-jwt")

    currentSession = { jwt: "bob-auth-jwt", username: "bob" }
    rerender()

    await waitFor(() => expect(makeSyncTokenFetcherMock).toHaveBeenCalledTimes(2))
    const bobGetJwt = calls[1][0]
    expect(bobGetJwt()).toBe("bob-auth-jwt")
    expect(aliceGetJwt()).toBeNull()
  })
})
