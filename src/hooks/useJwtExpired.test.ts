import { describe, it, expect, vi, afterEach } from "vitest"
import { renderHook, act } from "@testing-library/react"
import { useJwtExpired } from "./useJwtExpired"

function fakeJwt(secondsFromNow: number): string {
  const exp = Math.floor(Date.now() / 1000) + secondsFromNow
  return `h.${btoa(JSON.stringify({ exp }))}.s`
}

const HOUR_MS = 60 * 60 * 1000

afterEach(() => {
  vi.useRealTimers()
})

describe("useJwtExpired", () => {
  it("flips when the token's exp passes", async () => {
    vi.useFakeTimers()
    const jwt = fakeJwt(120)
    const { result } = renderHook(() => useJwtExpired(jwt))
    expect(result.current).toBe(false)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000)
    })
    expect(result.current).toBe(true)
  })

  // A sleep moves the wall clock without running timers: WebKit doesn't count
  // time asleep, so the exact timer still has its full delay left on wake.
  function sleepFor(ms: number): void {
    vi.setSystemTime(Date.now() + ms)
  }

  it("notices a token that lapsed during sleep on the next focus", () => {
    vi.useFakeTimers()
    const jwt = fakeJwt(3600)
    const { result } = renderHook(() => useJwtExpired(jwt))
    expect(result.current).toBe(false)
    sleepFor(8 * HOUR_MS)
    act(() => {
      window.dispatchEvent(new Event("focus"))
    })
    expect(result.current).toBe(true)
  })

  it("notices a token that lapsed during sleep within the wall-clock check, with no wake event", async () => {
    vi.useFakeTimers()
    const jwt = fakeJwt(3600)
    const { result } = renderHook(() => useJwtExpired(jwt))
    sleepFor(8 * HOUR_MS)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })
    expect(result.current).toBe(true)
  })

  it("does not re-render on wake events while the token is still valid", () => {
    vi.useFakeTimers()
    let renders = 0
    const jwt = fakeJwt(3600)
    renderHook(() => {
      renders++
      return useJwtExpired(jwt)
    })
    const before = renders
    act(() => {
      window.dispatchEvent(new Event("focus"))
      document.dispatchEvent(new Event("visibilitychange"))
    })
    expect(renders).toBe(before)
  })
})
