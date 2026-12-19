import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { migrationPressure, prepareMigration, subscribeMigrationPressure } from "./migration-space"

const entries = new Map<string, number>()
const pendingMarker = ".aquilla-offline.rebuild-7"
const directories = new Map<string, number>()
const root = {
  async *values() {
    for (const [name, size] of directories) {
      yield {
        kind: "directory", name,
        async *values() {
          if (!directories.has(name)) throw new DOMException("removed", "NotFoundError")
          yield { kind: "file", getFile: async () => ({ size }) }
        },
      }
    }
  },
  getFileHandle: vi.fn(async (name: string, options?: { create: boolean }) => {
    if (!entries.has(name)) {
      if (!options?.create) throw new DOMException("missing", "NotFoundError")
      entries.set(name, 0)
    }
    return { getFile: async () => ({ size: entries.get(name) }) }
  }),
  removeEntry: async (name: string) => { entries.delete(name) },
}
const estimate = vi.fn()
beforeEach(() => {
  vi.useFakeTimers()
  entries.clear()
  directories.clear()
  estimate.mockReset().mockResolvedValue({ quota: 500_000_000, usage: 100_000_000 })
  vi.stubGlobal("navigator", { storage: { getDirectory: async () => root, estimate } })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it("waits for a usable quota before advancing the marker, even after an interrupted attempt", async () => {
  estimate.mockRejectedValueOnce(new Error("unknown"))
    .mockResolvedValueOnce({ quota: 100, usage: 100 })
  const claim = vi.fn(async () => {})
  const pending = prepareMigration(async () => 6, 7, claim)
  await vi.advanceTimersByTimeAsync(0)
  expect(migrationPressure()).toBeNull()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(migrationPressure()).toBe(128 * 1024 * 1024)
  expect(entries.size).toBe(0)
  expect(claim).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(30_000)
  await pending
  expect(entries.size).toBe(1)
  expect(claim).toHaveBeenCalledTimes(1)
  expect(migrationPressure()).toBe(0)
  const finish = await prepareMigration(async () => 7, 7, claim)
  expect(estimate).toHaveBeenCalledTimes(4)
  await finish()
  expect(entries.size).toBe(0)
})

it("leaves a normal current installation usable without any quota query", async () => {
  await prepareMigration(async () => 7, 7, async () => {})
  expect(estimate).not.toHaveBeenCalled()
  expect(entries.size).toBe(0)
})

it("resumes a marker write that loses disk space after preflight", async () => {
  const claim = vi.fn(async () => {}).mockRejectedValueOnce(new DOMException("full", "QuotaExceededError"))
  const pending = prepareMigration(async () => 6, 7, claim)
  await vi.advanceTimersByTimeAsync(0)
  expect(migrationPressure()).toBeNull()
  await vi.advanceTimersByTimeAsync(30_000)
  await pending
  expect(estimate).toHaveBeenCalledTimes(2)
  expect(claim).toHaveBeenCalledTimes(2)
  expect(migrationPressure()).toBe(0)
})

it("retries a transient read but refuses a malformed marker and never starts a claim", async () => {
  const read = vi.fn().mockRejectedValueOnce(new DOMException("busy", "UnknownError"))
    .mockRejectedValueOnce(new Error("bad generation"))
  const claim = vi.fn()
  const rejected = expect(prepareMigration(read, 7, claim)).rejects.toThrow("bad generation")
  await vi.advanceTimersByTimeAsync(250)
  await rejected
  expect(claim).not.toHaveBeenCalled()
})

it("rescans replacement and newly created store directories after a low-space wait", async () => {
  directories.set("livestore-aquilla-offline@old", 12)
  estimate.mockResolvedValue({ quota: 128 * 1024 * 1024, usage: 0 })
  const claim = vi.fn(async () => {})
  const pending = prepareMigration(async () => 6, 7, claim)
  await vi.advanceTimersByTimeAsync(0)
  expect(migrationPressure()).toBe(12)
  directories.clear()
  directories.set("livestore-aquilla-offline@new", 64)
  directories.set("livestore-aquilla-offline@other", 32)
  directories.set("audio", 1024)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(migrationPressure()).toBe(96)
  expect(claim).not.toHaveBeenCalled()
  estimate.mockResolvedValue({ quota: 128 * 1024 * 1024 + 96, usage: 0 })
  await vi.advanceTimersByTimeAsync(30_000)
  expect(claim).toHaveBeenCalledOnce()
  await (await pending)()
  expect(entries.size).toBe(0)
})

it("stops reserving scratch space if another window finished the same upgrade", async () => {
  let generation = 6
  estimate.mockResolvedValue({ quota: 100, usage: 100 })
  const claim = vi.fn(async () => {})
  const pending = prepareMigration(async () => generation, 7, claim)
  await vi.advanceTimersByTimeAsync(0)
  generation = 7
  await vi.advanceTimersByTimeAsync(30_000)
  expect(claim).toHaveBeenCalledOnce()
  await pending
  expect(estimate).toHaveBeenCalledOnce()
  expect(entries.size).toBe(0)
  expect(migrationPressure()).toBe(0)
})

it("keeps the warning active across consecutive out-of-space errors until the claim succeeds", async () => {
  const full = new DOMException("full", "QuotaExceededError")
  const claim = vi.fn(async () => {}).mockRejectedValueOnce(full).mockRejectedValueOnce(full)
  const changes: Array<number | null> = []
  const stop = subscribeMigrationPressure(() => changes.push(migrationPressure()))
  try {
    const pending = prepareMigration(async () => 6, 7, claim)
    await vi.advanceTimersByTimeAsync(60_000)
    await pending
    expect(changes).toEqual([null, 0])
    expect(claim).toHaveBeenCalledTimes(3)
  } finally {
    stop()
  }
})

it("does not trust or delete a nonempty rebuild marker", async () => {
  entries.set(pendingMarker, 8)
  const claim = vi.fn(async () => {})
  await expect(prepareMigration(async () => 7, 7, claim)).rejects.toThrow("rebuild marker")
  expect(claim).not.toHaveBeenCalled()
  expect(entries.get(pendingMarker)).toBe(8)
})

it("retries a quota error during preparation without claiming unreadable data", async () => {
  const read = vi.fn(async () => 6).mockRejectedValueOnce(new DOMException("full", "QuotaExceededError"))
  const claim = vi.fn(async () => {})
  const pending = prepareMigration(read, 7, claim)
  await vi.advanceTimersByTimeAsync(0)
  expect(migrationPressure()).toBeNull()
  expect(claim).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(30_000)
  await pending
  expect(claim).toHaveBeenCalledOnce()
  expect(migrationPressure()).toBe(0)
})
