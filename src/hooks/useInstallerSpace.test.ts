import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useInstallerNotice, useInstallerSpace } from "./useInstallerSpace"

const invoke = vi.hoisted(() => vi.fn())
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  vi.resetAllMocks()
  vi.useRealTimers()
})

function setup(version?: string) {
  return renderHook((target: string | undefined) => ({
    ...useInstallerSpace(target), notice: useInstallerNotice(),
  }), { initialProps: version })
}

it("retains legacy behavior without calling unsupported commands", async () => {
  const view = setup()
  expect(view.result.current.ready).toBe(true)
  expect(await view.result.current.check()).toBe(true)
  expect(invoke).not.toHaveBeenCalled()
})

it("automatically rechecks a shortage and clears the notice without another download", async () => {
  const low = { drive: "temporary", bytes: 230_000_000 }
  invoke.mockResolvedValueOnce(low).mockResolvedValueOnce(null)
  const view = setup("A")
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(view.result.current.notice).toEqual(low)
  expect(view.result.current.ready).toBe(false)
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(view.result.current.notice).toBeNull()
  expect(view.result.current.ready).toBe(true)
  view.unmount()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(invoke).toHaveBeenCalledTimes(2)
})

it("ignores late results from an installer replaced during a check", async () => {
  let finish!: (result: null) => void
  invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    .mockRejectedValueOnce(new Error("capacity unavailable"))
  const view = setup("A")
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  view.rerender("B")
  await act(async () => { await vi.advanceTimersByTimeAsync(0); finish(null) })
  expect(view.result.current.ready).toBe(false)
  expect(view.result.current.notice?.bytes).toBeNull()
})

it.each([undefined, false, { drive: "temporary", bytes: -1 }, { drive: "elsewhere", bytes: 1 }])(
  "fails closed for unsupported responses %p", async response => {
    invoke.mockResolvedValue(response)
    const view = setup("A")
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(view.result.current.ready).toBe(false)
    expect(view.result.current.notice?.bytes).toBeNull()
  },
)
