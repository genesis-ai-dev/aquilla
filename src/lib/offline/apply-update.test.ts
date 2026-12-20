import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { protectDesktopWork, setDesktopHandoff } from "./update-work"
import { applyDesktopUpdate, reloadDesktopDocument } from "./apply-update"

const { head, shutdown, synced, ready, invoke } = vi.hoisted(() => ({
  head: vi.fn(), shutdown: vi.fn(), synced: vi.fn(), ready: vi.fn(), invoke: vi.fn(),
}))
vi.mock("./store", () => ({
  getOfflineStore: async () => ({ shutdownPromise: shutdown, syncStatus: synced }),
  whenOfflineStoreVerified: head,
}))
vi.mock("./device-update-gate", () => ({ deviceReadyForUpdate: ready }))
let accountRevision = 0
vi.mock("@/lib/sync/outbox", () => ({
  deviceOutboxIdle: async () => true,
  getActiveOutboxOwnerVersion: () => accountRevision,
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))

beforeEach(() => {
  synced.mockReturnValue({ isSynced: true })
  ready.mockResolvedValue(true)
})
afterEach(() => {
  setDesktopHandoff(false)
  document.body.inert = false
  vi.useRealTimers()
  vi.resetAllMocks()
})

it("never approves when startup times out and the head answers late", async () => {
  vi.useFakeTimers()
  let resolve!: () => void
  head.mockReturnValue(new Promise<void>(done => { resolve = done }))
  const check = expect(applyDesktopUpdate("restart_app", "B")).rejects.toThrow("deferred")
  await vi.waitFor(() => expect(head).toHaveBeenCalled())
  await vi.advanceTimersByTimeAsync(5001)
  await check
  resolve()
  await vi.runAllTimersAsync()
  expect(shutdown).not.toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalled()
})

it("restores input after a failed flush without attempting installation", async () => {
  shutdown.mockRejectedValue(new Error("disk full"))
  await expect(applyDesktopUpdate("install_app_update", "B")).rejects.toThrow("disk full")
  expect(document.body.inert).toBe(false)
  expect(invoke).not.toHaveBeenCalled()
})

it("vetoes a write discovered just before shutdown", async () => {
  synced.mockReturnValueOnce({ isSynced: true }).mockReturnValue({ isSynced: false })
  await expect(applyDesktopUpdate("restart_app", "B")).rejects.toThrow("New work")
  expect(shutdown).not.toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalled()
})

it.each(["restart_app", "refresh_bundle"] as const)("passes only the requested version after successful shutdown for %s", async command => {
  await applyDesktopUpdate(command, "B")
  expect(shutdown).toHaveBeenCalledBefore(invoke)
  expect(invoke).toHaveBeenCalledWith(command, { confirmedVersion: "B" })
})

it("refuses late media jobs during handoff and accepts them again after failed shutdown", async () => {
  const send = vi.fn(async () => "uploaded")
  const upload = protectDesktopWork(send)
  shutdown.mockImplementationOnce(async () => {
    await expect(upload()).rejects.toMatchObject({ name: "AbortError" })
    throw new Error("disk full")
  })
  await expect(applyDesktopUpdate("refresh_bundle", "B")).rejects.toThrow("disk full")
  expect(send).not.toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalled()
  expect(await upload()).toBe("uploaded")
})

it.each(["install_app_update", "restart_app", "refresh_bundle"] as const)(
  "cancels %s if an account switch round trip interrupts preflight",
  async command => {
    ready.mockImplementationOnce(async () => {
      accountRevision += 2
      return true
    })
    await expect(applyDesktopUpdate(command, "B")).rejects.toThrow("deferred")
    expect(shutdown).not.toHaveBeenCalled()
    expect(invoke).not.toHaveBeenCalled()
    expect(document.body.inert).toBe(false)
  },
)

it("reopens only the current desktop document after a safe shutdown", async () => {
  const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {})
  try {
    await expect(reloadDesktopDocument(() => false)).rejects.toThrow("deferred")
    ready.mockResolvedValueOnce(false)
    await expect(reloadDesktopDocument(() => true)).rejects.toThrow("deferred")
    expect(shutdown).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
    await reloadDesktopDocument(() => true)
    expect(shutdown).toHaveBeenCalledBefore(reload)
    expect(reload).toHaveBeenCalledOnce()
    expect(invoke).not.toHaveBeenCalled()
  } finally { reload.mockRestore() }
})
