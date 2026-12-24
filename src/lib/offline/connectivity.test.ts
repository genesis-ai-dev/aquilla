import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, waitFor, act } from "@testing-library/react"
import { isOnline, useConnectivity, useDesktopConnectivity } from "./connectivity"

let tauriRuntime = false
vi.mock("./is-tauri", () => ({
  isTauriRuntime: () => tauriRuntime,
}))

const invoke = vi.fn(async (_cmd: string) => true)
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => invoke(cmd),
}))

let eventHandler: ((event: { payload: { online: boolean } }) => void) | undefined
const unlisten = vi.fn()
const listen = vi.fn(async (_name: string, handler: typeof eventHandler) => {
  eventHandler = handler
  return unlisten
})
vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: Parameters<typeof listen>) => listen(...args),
}))

beforeEach(() => {
  tauriRuntime = false
  eventHandler = undefined
  invoke.mockClear()
  listen.mockClear()
  unlisten.mockClear()
})

describe("useConnectivity", () => {
  it("stays null and never invokes outside Tauri", async () => {
    const { result } = renderHook(() => useConnectivity())
    expect(result.current).toBeNull()
    await act(async () => {})
    expect(invoke).not.toHaveBeenCalled()
    expect(result.current).toBeNull()
  })

  it("fetches the initial value and subscribes to connectivity://changed inside Tauri", async () => {
    tauriRuntime = true
    const { result } = renderHook(() => useConnectivity())
    await waitFor(() => expect(result.current).toBe(true))
    expect(invoke).toHaveBeenCalledWith("get_connectivity")
    expect(listen).toHaveBeenCalledWith("connectivity://changed", expect.any(Function))
  })

  it("updates on a connectivity://changed event", async () => {
    tauriRuntime = true
    const { result } = renderHook(() => useConnectivity())
    await waitFor(() => expect(result.current).toBe(true))

    act(() => {
      eventHandler?.({ payload: { online: false } })
    })
    expect(result.current).toBe(false)
  })

  it("unlistens on unmount", async () => {
    tauriRuntime = true
    const { result, unmount } = renderHook(() => useConnectivity())
    await waitFor(() => expect(result.current).toBe(true))
    unmount()
    expect(unlisten).toHaveBeenCalledTimes(1)
  })
})

describe("isOnline", () => {
  it("returns null outside Tauri without invoking", async () => {
    expect(await isOnline()).toBeNull()
    expect(invoke).not.toHaveBeenCalled()
  })

  it("returns the current value inside Tauri", async () => {
    tauriRuntime = true
    invoke.mockResolvedValueOnce(false)
    expect(await isOnline()).toBe(false)
    expect(invoke).toHaveBeenCalledWith("get_connectivity")
  })

  it("returns null if the IPC call rejects", async () => {
    tauriRuntime = true
    invoke.mockRejectedValueOnce(new Error("not ready"))
    expect(await isOnline()).toBeNull()
  })
})

describe("a failed probe-URL hand-off", () => {
  // `ensureProbeUrl` is memoized per module, so each case needs a fresh one
  // whose first hand-off has not happened yet.
  async function freshModule() {
    vi.resetModules()
    return import("./connectivity")
  }
  const failHandOff = async (cmd: string) => {
    if (cmd === "set_connectivity_probe_url") throw new Error("IPC bridge not ready")
    return true
  }

  it("does not stop useConnectivity reading and listening", async () => {
    tauriRuntime = true
    invoke.mockImplementation(failHandOff)
    try {
      const fresh = await freshModule()
      const { result } = renderHook(() => fresh.useConnectivity())
      await waitFor(() => expect(result.current).toBe(true))
      expect(listen).toHaveBeenCalledWith("connectivity://changed", expect.any(Function))
      act(() => {
        eventHandler?.({ payload: { online: false } })
      })
      expect(result.current).toBe(false)
    } finally {
      invoke.mockImplementation(async () => true)
    }
  })

  it("does not stop the desktop watcher reading and listening, and retries the hand-off", async () => {
    // The watcher used to await the hand-off before anything else, so a
    // refused hand-off left connectivity unknown even when Rust had a reading.
    tauriRuntime = true
    let refuse = true
    let handOffs = 0
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "set_connectivity_probe_url") {
        handOffs += 1
        if (refuse) throw new Error("refused")
      }
      return true
    })
    try {
      const fresh = await freshModule()
      const { result } = renderHook(() => fresh.useDesktopConnectivity())
      // Read while every hand-off is still being refused.
      await waitFor(() => expect(result.current).toBe(true))
      expect(listen).toHaveBeenCalledWith("connectivity://changed", expect.any(Function))
      const refused = handOffs
      refuse = false
      await waitFor(() => expect(handOffs).toBeGreaterThan(refused))
      // The retry doesn't stack a second listener.
      expect(listen).toHaveBeenCalledTimes(1)
    } finally {
      invoke.mockImplementation(async () => true)
    }
  })

  it("does not stop isOnline asking Rust", async () => {
    tauriRuntime = true
    invoke.mockImplementation(failHandOff)
    try {
      const fresh = await freshModule()
      expect(await fresh.isOnline()).toBe(true)
      expect(invoke).toHaveBeenCalledWith("get_connectivity")
    } finally {
      invoke.mockImplementation(async () => true)
    }
  })
})

describe("useDesktopConnectivity", () => {
  it("retries on its own when the first attempt to watch fails", async () => {
    // An idle screen makes no further current()/subscribe calls, so without a
    // retry an early IPC failure left connectivity unknown until the
    // unknown-wait ran out and an offline launch fell through to sign-in.
    tauriRuntime = true
    listen.mockRejectedValueOnce(new Error("IPC bridge not ready"))
    const { result } = renderHook(() => useDesktopConnectivity())
    await waitFor(() => expect(result.current).toBe(true))
    expect(listen).toHaveBeenCalledTimes(2)
  })

  it("does not cut a pending retry short from current() on every render", async () => {
    // current() is the hook's getSnapshot, so it runs on every render. While a
    // retry is waiting, those calls must not start fresh IPC attempts.
    vi.resetModules()
    tauriRuntime = true
    listen.mockRejectedValueOnce(new Error("IPC bridge not ready"))
    const { desktopConnectivity } = await import("./connectivity")
    desktopConnectivity.current()
    await waitFor(() => expect(listen).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 20))
    for (let i = 0; i < 10; i++) desktopConnectivity.current()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(listen).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(desktopConnectivity.current()).toBe(true))
    expect(listen).toHaveBeenCalledTimes(2)
  })
})
