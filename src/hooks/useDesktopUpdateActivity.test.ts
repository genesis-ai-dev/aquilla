import { act, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useDesktopUpdateActivity } from "./useDesktopUpdateActivity"

vi.mock("@/lib/offline/is-tauri", () => ({ isTauriRuntime: () => true }))

const { invoke, listen } = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({ listen }))

beforeEach(() => {
  listen.mockRejectedValue(new Error("unsupported"))
})

afterEach(() => {
  vi.resetAllMocks()
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, "connection")
})

it("accepts unknown networks and older shells, stopping polling on blur", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true)
  const report = vi.fn(async () => false)
  const { result, unmount } = renderHook(() => useDesktopUpdateActivity(report))
  await waitFor(() => expect(result.current).toEqual({ active: true, coordinated: false, metered: false }))
  expect(report).toHaveBeenCalledWith(false)
  focus.mockReturnValue(false)
  await act(async () => { window.dispatchEvent(new Event("blur")) })
  expect(result.current.active).toBe(false)
  focus.mockReturnValue(true)
  await act(async () => { window.dispatchEvent(new Event("focus")) })
  expect(result.current.active).toBe(true)
  unmount()
  window.dispatchEvent(new Event("blur"))
  expect(report).toHaveBeenCalledTimes(3)
})

it.each(["metered", "saveData", "roaming"])("pauses on %s and resumes without a prompt", async name => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true)
  const connection = Object.assign(new EventTarget(), { [name]: true })
  Object.defineProperty(navigator, "connection", { configurable: true, value: connection })
  const report = vi.fn(async () => true)
  const { result, unmount } = renderHook(() => useDesktopUpdateActivity(report))
  await waitFor(() => expect(result.current).toEqual({ active: false, coordinated: true, metered: true }))
  expect(report).toHaveBeenCalledWith(true)
  await act(async () => {
    connection[name] = false
    connection.dispatchEvent(new Event("change"))
  })
  expect(report).toHaveBeenLastCalledWith(false)
  expect(result.current.active).toBe(true)
  unmount()
})

it("ignores a delayed focus acknowledgement after blur", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true)
  let resolve!: (value: boolean) => void
  const report = vi.fn(async () => true).mockImplementationOnce(() => new Promise<boolean>(done => { resolve = done }))
  const { result, unmount } = renderHook(() => useDesktopUpdateActivity(report))
  focus.mockReturnValue(false)
  await act(async () => { window.dispatchEvent(new Event("blur")) })
  await act(async () => { resolve(true) })
  expect(result.current.active).toBe(false)
  unmount()
})

it("reacts to native limits without webview network information and cleans up the listener", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true)
  const stop = vi.fn()
  listen.mockResolvedValue(stop)
  invoke.mockResolvedValue(true)
  const { result, unmount } = renderHook(() => useDesktopUpdateActivity())
  await waitFor(() => expect(result.current).toEqual({ active: false, coordinated: true, metered: true }))
  expect(invoke).toHaveBeenCalledWith("set_update_limit", { limited: false })
  expect(listen).toHaveBeenCalledWith("update://cost", expect.any(Function))
  const notify = listen.mock.calls[0][1]
  invoke.mockResolvedValue(false)
  await act(async () => notify())
  await waitFor(() => expect(result.current).toEqual({ active: true, coordinated: true, metered: false }))
  unmount()
  expect(stop).toHaveBeenCalledOnce()
  notify()
  expect(invoke).toHaveBeenCalledTimes(3)
})

it("keeps the hourly legacy fallback and accepts older coordinating shells with null responses", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true)
  invoke.mockRejectedValueOnce(new Error("unsupported")).mockResolvedValue(null)
  const { result } = renderHook(() => useDesktopUpdateActivity())
  await waitFor(() => expect(result.current).toEqual({ active: true, coordinated: false, metered: false }))
  await act(async () => { window.dispatchEvent(new Event("focus")) })
  await waitFor(() => expect(result.current).toEqual({ active: true, coordinated: true, metered: false }))
})

it("resamples when native limits change during subscription", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true)
  let ready!: (stop: () => void) => void
  listen.mockReturnValue(new Promise(resolve => { ready = resolve }))
  invoke.mockResolvedValueOnce(false).mockResolvedValue(true)
  const { result, unmount } = renderHook(() => useDesktopUpdateActivity())
  await waitFor(() => expect(result.current.active).toBe(true))
  await act(async () => ready(vi.fn()))
  await waitFor(() => expect(result.current.metered).toBe(true))
  expect(result.current.active).toBe(false)
  unmount()
})
