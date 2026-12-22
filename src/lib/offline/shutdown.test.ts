import { describe, it, expect, vi } from "vitest"
import { makeInMemoryAdapter } from "@livestore/adapter-web"
import { createStorePromise, type Store } from "@livestore/livestore"
import { schema, type schema as SchemaType } from "./schema"
import { waitForOfflineStoreSynced, shutdownOfflineStoreGracefully } from "./shutdown"

let storeId = 0

async function makeRealStore() {
  storeId += 1
  return createStorePromise({
    schema,
    storeId: `shutdown-test-${storeId}`,
    adapter: makeInMemoryAdapter(),
    disableDevtools: true,
    batchUpdates: (run) => run(),
  })
}

type FakeSyncStatus = { isSynced: boolean; pendingCount: number; localHead: string; upstreamHead: string }

function makeFakeStore(overrides: {
  syncStatus: () => FakeSyncStatus
  subscribeSyncStatus: (onUpdate: (status: FakeSyncStatus) => void) => () => void
  shutdownPromise?: () => Promise<void>
}) {
  return {
    syncStatus: overrides.syncStatus,
    subscribeSyncStatus: overrides.subscribeSyncStatus,
    shutdownPromise: overrides.shutdownPromise ?? vi.fn(async () => {}),
  } as unknown as Store<typeof SchemaType>
}

describe("waitForOfflineStoreSynced", () => {
  it("resolves immediately when an idle real store is already synced", async () => {
    const store = await makeRealStore()
    await expect(waitForOfflineStoreSynced(store, 1000)).resolves.toBeUndefined()
  })

  it("resolves once the store reports synced, polling rather than trusting the status stream", async () => {
    vi.useFakeTimers()
    try {
      let synced = false
      // LiveStore's stream replays stale states queued since boot: a first
      // subscriber at quit could be handed an old isSynced and shut down early.
      const subscribeSyncStatus = vi.fn((cb: (status: FakeSyncStatus) => void) => {
        cb({ isSynced: true, pendingCount: 0, localHead: "e0", upstreamHead: "e0" })
        return () => {}
      })
      const store = makeFakeStore({
        syncStatus: () => ({ isSynced: synced, pendingCount: synced ? 0 : 1, localHead: "e1", upstreamHead: synced ? "e1" : "e0" }),
        subscribeSyncStatus,
      })

      let done = false
      void waitForOfflineStoreSynced(store, 5000).then(() => {
        done = true
      })
      await vi.advanceTimersByTimeAsync(500)
      expect(done).toBe(false)
      expect(subscribeSyncStatus).not.toHaveBeenCalled()

      synced = true
      await vi.advanceTimersByTimeAsync(100)
      expect(done).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it("gives up and resolves anyway once the timeout elapses", async () => {
    vi.useFakeTimers()
    try {
      const store = makeFakeStore({
        syncStatus: () => ({ isSynced: false, pendingCount: 1, localHead: "e0", upstreamHead: "e0" }),
        subscribeSyncStatus: () => () => {},
      })

      const promise = waitForOfflineStoreSynced(store, 1000)
      await vi.advanceTimersByTimeAsync(1000)
      await expect(promise).resolves.toBeUndefined()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("shutdownOfflineStoreGracefully", () => {
  it("waits for sync before calling shutdownPromise", async () => {
    const shutdownPromise = vi.fn(async () => {})
    const store = makeFakeStore({
      syncStatus: () => ({ isSynced: true, pendingCount: 0, localHead: "e0", upstreamHead: "e0" }),
      subscribeSyncStatus: () => () => {},
      shutdownPromise,
    })

    expect(await shutdownOfflineStoreGracefully(store, 1000)).toBe(true)
    expect(shutdownPromise).toHaveBeenCalledTimes(1)
  })

  it("still calls shutdownPromise after a sync-wait timeout", async () => {
    vi.useFakeTimers()
    try {
      const shutdownPromise = vi.fn(async () => {})
      const store = makeFakeStore({
        syncStatus: () => ({ isSynced: false, pendingCount: 3, localHead: "e0", upstreamHead: "e0" }),
        subscribeSyncStatus: () => () => {},
        shutdownPromise,
      })

      const promise = shutdownOfflineStoreGracefully(store, 500)
      await vi.advanceTimersByTimeAsync(500)
      expect(await promise).toBe(false)
      expect(shutdownPromise).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
