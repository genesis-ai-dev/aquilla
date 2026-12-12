import { describe, it, expect, vi, afterEach } from "vitest"
import { holdBatchForSync } from "./hold-batch-for-sync"
import { CQRS_SCHEMA_VERSION, type CqrsRawEvent } from "@/lib/sync/outbox-types"
import { STALL_WATCHDOG_MS } from "@/test-utils/timeouts"

afterEach(() => {
  vi.useRealTimers()
})

describe("holdBatchForSync", () => {
  it("does nothing when the outbox is empty or only failed", async () => {
    const flushNow = vi.fn()
    const onWaiting = vi.fn()
    await expect(holdBatchForSync({
      flushNow,
      onWaiting,
      readCounts: async () => ({ count: 2, failed: 2 }),
      subscribe: () => () => {},
    })).resolves.toBe("idle")
    expect(flushNow).not.toHaveBeenCalled()
    expect(onWaiting).not.toHaveBeenCalled()
  })

  it("waits until pending records drain and leaves failed records behind", async () => {
    let counts = { count: 3, failed: 1 }
    let listener: (() => void) | null = null
    const flushNow = vi.fn()
    const onWaiting = vi.fn()
    const pending = holdBatchForSync({
      flushNow,
      onWaiting,
      readCounts: async () => counts,
      subscribe: (cb) => {
        listener = cb
        return () => { listener = null }
      },
    })
    await vi.waitFor(() => expect(onWaiting).toHaveBeenCalledOnce())
    expect(flushNow).toHaveBeenCalledOnce()
    counts = { count: 1, failed: 1 }
    listener!()
    await expect(pending).resolves.toBe("synced")
    expect(listener).toBeNull()
  })

  it("stops waiting when sync does not finish", async () => {
    vi.useFakeTimers()
    const pending = holdBatchForSync({
      flushNow: () => {},
      onWaiting: () => {},
      timeoutMs: 1_000,
      readCounts: async () => ({ count: 1, failed: 0 }),
      subscribe: () => () => {},
    })
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(pending).resolves.toBe("timeout")
  })

  // AQU-2932. WHY: with Aquilla open in two tabs, only the tab holding the
  // flush lock sends the outbox. The tab that had just imported a translation
  // waited here for a sync the other tab had already finished, then gave up
  // with "Sync did not finish" where "Validate imported books" should open.
  it("stops waiting when another tab sends this tab's records", async () => {
    const thisTab = await import("@/lib/sync/outbox")
    // A second copy of the module on the same IndexedDB: what another tab is.
    vi.resetModules()
    const lockHolder = await import("@/lib/sync/outbox")
    // Both tabs are signed in as the same person.
    thisTab.setActiveOutboxOwner("translator")
    lockHolder.setActiveOutboxOwner("translator")
    const edit: CqrsRawEvent<"target.cell.commit"> = {
      id: "e1",
      schemaVersion: CQRS_SCHEMA_VERSION,
      kind: "target.cell.commit",
      projectId: "p",
      fileId: "f",
      cellId: "c",
      author: "a",
      payload: { value: "x", valueHtml: "<p>x</p>" },
      clientTs: 1,
    }
    try {
      await thisTab.enqueueOutboxEvent(edit)
      const onWaiting = vi.fn()
      // The real outbox on both sides; the short timeout only bounds a failure.
      const hold = holdBatchForSync({ flushNow: () => {}, onWaiting, timeoutMs: STALL_WATCHDOG_MS })
      await vi.waitFor(() => expect(onWaiting).toHaveBeenCalledOnce(), { timeout: STALL_WATCHDOG_MS })
      // What the lock holder's flush does once the server has the record.
      await lockHolder.removeOutboxEvents([edit.id])
      await expect(hold).resolves.toBe("synced")
    } finally {
      await thisTab.resetOutboxConnectionForTests()
      await lockHolder.resetOutboxConnectionForTests()
    }
  })
})
