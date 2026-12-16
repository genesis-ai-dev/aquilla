import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, act } from "@testing-library/react"
import { OfflineShutdownGuard } from "./OfflineShutdownGuard"

let tauriRuntime = false
vi.mock("@/lib/offline/is-tauri", () => ({
  isTauriRuntime: () => tauriRuntime,
}))

let mockStore: unknown = null
vi.mock("@/context/OfflineStoreContext", () => ({
  useOfflineStore: () => ({ store: mockStore, loading: false, error: null }),
}))

const shutdownGracefully = vi.fn(async (_store: unknown, _timeoutMs?: number) => {})
vi.mock("@/lib/offline/shutdown", () => ({
  shutdownOfflineStoreGracefully: (store: unknown, timeoutMs?: number) => shutdownGracefully(store, timeoutMs),
}))

const calls: string[] = []
const settled = vi.fn(async () => {
  calls.push("settled")
})
vi.mock("@/lib/sync/outbox", () => ({
  whenOutboxWritesSettled: () => settled(),
}))
const onFlushEdits = () => calls.push("flush-edits")
window.addEventListener("aquilla:flush-pending-edits", onFlushEdits)

const invoke = vi.fn(async (_cmd: string) => undefined)
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => invoke(cmd),
}))

let eventHandler: (() => void) | undefined
const unlisten = vi.fn()
const listen = vi.fn(async (_name: string, handler: () => void) => {
  eventHandler = handler
  return unlisten
})
vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: Parameters<typeof listen>) => listen(...args),
}))

beforeEach(() => {
  tauriRuntime = false
  mockStore = null
  eventHandler = undefined
  shutdownGracefully.mockClear()
  settled.mockClear()
  calls.length = 0
  invoke.mockClear()
  listen.mockClear()
  unlisten.mockClear()
})

describe("OfflineShutdownGuard", () => {
  it("does not register a listener outside Tauri", async () => {
    render(<OfflineShutdownGuard />)
    await act(async () => {})
    expect(listen).not.toHaveBeenCalled()
  })

  it("registers the prepare-shutdown listener inside Tauri", async () => {
    tauriRuntime = true
    render(<OfflineShutdownGuard />)
    await act(async () => {})
    expect(listen).toHaveBeenCalledWith("offline://prepare-shutdown", expect.any(Function))
  })

  it("flushes the booted store then confirms shutdown on prepare-shutdown", async () => {
    tauriRuntime = true
    mockStore = { id: "fake-store" }
    render(<OfflineShutdownGuard />)
    await act(async () => {})

    await act(async () => {
      eventHandler?.()
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(shutdownGracefully).toHaveBeenCalledWith(mockStore, undefined)
    expect(invoke).toHaveBeenCalledWith("confirm_offline_shutdown")
  })

  // WHY: Cmd+Q keeps the window visible, so pagehide never fires before exit;
  // text inside the editor's 1.2 s idle debounce must reach a queue, and that
  // write must land in the store, before the store drain is checked.
  it("commits open editors' pending text and waits for it to land before draining the store", async () => {
    tauriRuntime = true
    mockStore = { id: "fake-store" }
    shutdownGracefully.mockImplementationOnce(async () => {
      calls.push("drain")
    })
    invoke.mockImplementationOnce(async (cmd: string) => {
      calls.push(cmd)
      return undefined
    })
    render(<OfflineShutdownGuard />)
    await act(async () => {})

    await act(async () => {
      eventHandler?.()
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(calls).toEqual(["flush-edits", "settled", "drain", "confirm_offline_shutdown"])
  })

  it("confirms immediately without flushing when no store ever booted", async () => {
    tauriRuntime = true
    mockStore = null
    render(<OfflineShutdownGuard />)
    await act(async () => {})

    await act(async () => {
      eventHandler?.()
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(shutdownGracefully).not.toHaveBeenCalled()
    expect(invoke).toHaveBeenCalledWith("confirm_offline_shutdown")
  })

  it("still confirms shutdown even if flushing throws", async () => {
    tauriRuntime = true
    mockStore = { id: "fake-store" }
    shutdownGracefully.mockRejectedValueOnce(new Error("leader unreachable"))
    render(<OfflineShutdownGuard />)
    await act(async () => {})

    await act(async () => {
      eventHandler?.()
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(invoke).toHaveBeenCalledWith("confirm_offline_shutdown")
  })

  it("unlistens on unmount", async () => {
    tauriRuntime = true
    const { unmount } = render(<OfflineShutdownGuard />)
    await act(async () => {})
    unmount()
    expect(unlisten).toHaveBeenCalledTimes(1)
  })
})
