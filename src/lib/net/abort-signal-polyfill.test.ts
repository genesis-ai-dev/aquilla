import { afterEach, describe, expect, it, vi } from "vitest"
import { installAbortSignalPolyfill, polyfillAny, polyfillTimeout } from "./abort-signal-polyfill"

afterEach(() => {
  vi.useRealTimers()
})

describe("AbortSignal polyfill (AQU-2836)", () => {
  it("fills in only what is missing, as on Safari 15", () => {
    const own = () => new AbortController().signal
    const safari15: { timeout?: unknown; any?: unknown } = {}
    expect(installAbortSignalPolyfill(safari15 as never)).toEqual(["timeout", "any"])
    expect(safari15.timeout).toBe(polyfillTimeout)
    expect(safari15.any).toBe(polyfillAny)

    const safari16: { timeout?: unknown; any?: unknown } = { timeout: own }
    expect(installAbortSignalPolyfill(safari16 as never)).toEqual(["any"])
    expect(safari16.timeout).toBe(own)

    const modern = { timeout: own, any: own }
    expect(installAbortSignalPolyfill(modern as never)).toEqual([])
    expect(modern.any).toBe(own)
  })

  it("timeout aborts after the time, with a TimeoutError", () => {
    vi.useFakeTimers()
    const signal = polyfillTimeout(1000)
    vi.advanceTimersByTime(999)
    expect(signal.aborted).toBe(false)
    vi.advanceTimersByTime(1)
    expect(signal.aborted).toBe(true)
    expect((signal.reason as DOMException).name).toBe("TimeoutError")
  })

  it("any follows the first signal to abort, and its reason", () => {
    const a = new AbortController()
    const b = new AbortController()
    const signal = polyfillAny([a.signal, b.signal])
    expect(signal.aborted).toBe(false)
    b.abort("second")
    expect(signal.aborted).toBe(true)
    expect(signal.reason).toBe("second")
  })

  it("any of a signal already aborted is aborted at once", () => {
    const a = new AbortController()
    a.abort("gone")
    const signal = polyfillAny([new AbortController().signal, a.signal])
    expect(signal.aborted).toBe(true)
    expect(signal.reason).toBe("gone")
  })
})
