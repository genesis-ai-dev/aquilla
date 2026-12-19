import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useSafeDesktopTransition } from "./useSafeDesktopTransition"

beforeEach(() => {
  vi.stubGlobal("__TAURI__", {})
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it("requires an actual navigation and never considers editor or query changes", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true)
  const action = { run: vi.fn() }
  const check = vi.fn().mockResolvedValue(1)
  const { rerender } = renderHook(path => useSafeDesktopTransition(path, action, check), { initialProps: "/orgs/all" })
  rerender("/project/a/file/b")
  rerender("/orgs/all?q=search")
  rerender("/orgs/all")
  expect(check).not.toHaveBeenCalled()
  rerender("/orgs/other")
  rerender("/orgs/all")
  await act(async () => {})
  expect(action.run).toHaveBeenCalledWith({ kind: "navigation", epoch: 1 }, expect.any(Function))
})

it("vetoes a delayed permission on input, focus return or unmount", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false)
  const action = { run: vi.fn() }
  const check = vi.fn().mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(2), 20)))
  const { unmount } = renderHook(() => useSafeDesktopTransition("/orgs/all", action, check))
  window.dispatchEvent(new Event("keydown"))
  await vi.advanceTimersByTimeAsync(5000)
  focus.mockReturnValue(true)
  await vi.advanceTimersByTimeAsync(4999)
  focus.mockReturnValue(false)
  await vi.advanceTimersByTimeAsync(1)
  unmount()
  await vi.advanceTimersByTimeAsync(5000)
  expect(check).toHaveBeenCalledTimes(3)
  expect(action.run).not.toHaveBeenCalled()
})

it("waits for positive whole-app permission and rechecks after a blocker clears", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(false)
  const action = { run: vi.fn() }
  const check = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(3)
  renderHook(() => useSafeDesktopTransition("/orgs/all", action, check))
  document.body.inert = true
  await vi.advanceTimersByTimeAsync(5000)
  document.body.inert = false
  await vi.advanceTimersByTimeAsync(5000)
  expect(action.run).toHaveBeenCalledExactlyOnceWith({ kind: "background", epoch: 3 }, expect.any(Function))
})
