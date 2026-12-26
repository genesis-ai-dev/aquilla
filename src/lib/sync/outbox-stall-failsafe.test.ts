import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import "fake-indexeddb/auto"
import { makeInMemoryAdapter } from "@livestore/adapter-web"
import { createStorePromise, type Store } from "@livestore/livestore"
import {
  schema as offlineSchema,
  tables as offlineTables,
  events as offlineEvents,
} from "@/lib/offline/schema"
import type { CqrsRawEvent } from "./outbox-types"
import { CQRS_SCHEMA_VERSION } from "./outbox-types"

// A dead leader: commits apply in the page's memory but are never confirmed
// as persisted. The in-memory adapter's leader is always healthy, so the
// confirmation is what this switches off.
// `reviveLeader` confirms everything a dead leader was sitting on.
let leaderDead = false
// A store shutting down: it can't confirm anything, and says so.
let storeCannotConfirm = false
let deadLeaderWaiters: Array<() => void> = []
const reviveLeader = () => {
  leaderDead = false
  const waiters = deadLeaderWaiters
  deadLeaderWaiters = []
  for (const onPersisted of waiters) onPersisted()
}
vi.mock("@/lib/offline/leader-watchdog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/offline/leader-watchdog")>()
  return {
    ...actual,
    watchLeaderPersisted: (...args: Parameters<typeof actual.watchLeaderPersisted>) => {
      if (storeCannotConfirm) {
        args[3]?.()
        return () => {}
      }
      if (!leaderDead) return actual.watchLeaderPersisted(...args)
      const onPersisted = args[2]
      deadLeaderWaiters.push(onPersisted)
      return () => {
        deadLeaderWaiters = deadLeaderWaiters.filter((waiter) => waiter !== onPersisted)
      }
    },
  }
})

let failIndexedDbWrites = false
// When set, IndexedDB writes wait on it (a slow copy, e.g. a quota purge).
let indexedDbWritesGate: Promise<void> | null = null
vi.mock("./outbox-recovery", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./outbox-recovery")>()
  return {
    ...actual,
    addOutboxRecords: async (...args: Parameters<typeof actual.addOutboxRecords>) => {
      if (failIndexedDbWrites) throw new Error("test: IndexedDB write failed")
      if (indexedDbWritesGate) await indexedDbWritesGate
      return actual.addOutboxRecords(...args)
    },
  }
})

let currentOfflineStore: Store<typeof offlineSchema> | undefined
let onGetOfflineStore: (() => void) | undefined
vi.mock("@/lib/offline/store", () => ({
  getOfflineStore: async () => {
    onGetOfflineStore?.()
    if (!currentOfflineStore) throw new Error("test: offline store not initialized")
    return currentOfflineStore
  },
}))

const {
  enqueueOutboxEvent,
  enqueueOutboxEvents,
  whenOutboxWritesSettled,
  peekOutboxBatch,
  rescueUnpersistedOfflineWrites,
  resetOutboxConnectionForTests,
  setActiveOutboxOwner,
  setShutDownRescueRetryMsForTests,
} = await import("./outbox")
const { offlineQueueWaitingIds } = await import("./offline-routing")
const { forgetStallRescueForTests, isRescuedFromOfflineQueue } = await import("./offline-stall-rescue")
const { forgetInFlightJournalForTests } = await import("./outbox-recovery")
const { setLeaderStalled, __resetLeaderStalledForTests } = await import("@/lib/offline/leader-watchdog")

const base = {
  schemaVersion: CQRS_SCHEMA_VERSION,
  projectId: "proj1",
  fileId: "file1",
  cellId: "cell1",
  author: "dev@local.test",
  clientTs: 1,
}
const commit = (id: string, parentId: string | null): CqrsRawEvent =>
  ({ ...base, id, kind: "target.cell.commit", parentId, payload: { value: id } }) as CqrsRawEvent

const journalLeft = () =>
  Object.keys(localStorage).filter((key) => key.startsWith("aquilla:outbox-recovery"))
const queuedOffline = () =>
  currentOfflineStore!.query(offlineTables.eventQueue.select("id"))
const inIndexedDb = async () => (await peekOutboxBatch(50)).map((r) => r.id)

describe("offline queue fail-safe when the leader stalls", () => {
  beforeEach(async () => {
    localStorage.clear()
    forgetInFlightJournalForTests()
    await resetOutboxConnectionForTests()
    await new Promise<void>((resolve, reject) => {
      const d = indexedDB.deleteDatabase("aquilla-cqrs-outbox")
      d.onblocked = () => resolve()
      d.onsuccess = () => resolve()
      d.onerror = () => reject(d.error)
    })
    currentOfflineStore = await createStorePromise({
      schema: offlineSchema,
      storeId: `outbox-stall-test-${Math.random().toString(36).slice(2)}`,
      adapter: makeInMemoryAdapter(),
      disableDevtools: true,
      batchUpdates: (run) => run(),
    })
    currentOfflineStore.commit(offlineEvents.offlineProjectStatusSet({
      projectId: "proj1", status: "ready", syncedAt: new Date(), queueDepth: 0,
    }))
    ;(window as unknown as { __TAURI__?: object }).__TAURI__ = {}
    setActiveOutboxOwner("alice")
  })

  afterEach(() => {
    leaderDead = false
    storeCannotConfirm = false
    deadLeaderWaiters = []
    failIndexedDbWrites = false
    indexedDbWritesGate = null
    onGetOfflineStore = undefined
    forgetStallRescueForTests()
    __resetLeaderStalledForTests()
    delete (window as unknown as { __TAURI__?: object }).__TAURI__
    currentOfflineStore = undefined
  })

  it("clears a routed edit's journal entry once the leader has persisted it", async () => {
    await enqueueOutboxEvent(commit("tc1", "p0"))
    expect(queuedOffline()).toEqual(["tc1"])
    await vi.waitFor(() => expect(journalLeft()).toEqual([]))
  })

  it("keeps the journal entry while the leader hasn't persisted the edit", async () => {
    leaderDead = true
    await enqueueOutboxEvent(commit("tc1", "p0"))
    await enqueueOutboxEvents([commit("tc2", "tc1"), commit("tc3", "tc2")])
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(queuedOffline()).toEqual(["tc1", "tc2", "tc3"])
    // A page that dies now still has them to replay on the next launch.
    expect(journalLeft()).toHaveLength(2)
    expect(await inIndexedDb()).toEqual([])
  })

  it("on a stall, copies what the leader never persisted to IndexedDB and lets go of the journal", async () => {
    leaderDead = true
    await enqueueOutboxEvent(commit("tc1", "p0"))
    await enqueueOutboxEvents([commit("tc2", "tc1"), commit("tc3", "tc2")])

    setLeaderStalled(true)
    expect(await rescueUnpersistedOfflineWrites()).toBe(true)

    expect(await inIndexedDb()).toEqual(["tc1", "tc2", "tc3"])
    expect(journalLeft()).toEqual([])
    // Still in the page's dead queue, but the HTTP flusher mustn't wait on them there.
    expect(queuedOffline()).toEqual(["tc1", "tc2", "tc3"])
    expect(await offlineQueueWaitingIds()).toEqual(new Set())
    // Nothing left to rescue a second time.
    expect(await rescueUnpersistedOfflineWrites()).toBe(true)
    expect(await inIndexedDb()).toEqual(["tc1", "tc2", "tc3"])
  })

  it("keeps holding children back on a rescued edit until its IndexedDB copy has landed", async () => {
    leaderDead = true
    await enqueueOutboxEvent(commit("tc1", "p0"))
    setLeaderStalled(true)

    let landCopy = () => {}
    indexedDbWritesGate = new Promise<void>((resolve) => {
      landCopy = resolve
    })
    const rescue = rescueUnpersistedOfflineWrites()
    await vi.waitFor(() => expect(isRescuedFromOfflineQueue("tc1")).toBe(true))
    // In neither queue yet: a child in IndexedDB must still wait for it.
    expect(await offlineQueueWaitingIds()).toEqual(new Set(["tc1"]))

    landCopy()
    expect(await rescue).toBe(true)
    expect(await offlineQueueWaitingIds()).toEqual(new Set())
  })

  it("copies an edit to IndexedDB at once when its store can't confirm the commit", async () => {
    storeCannotConfirm = true
    await enqueueOutboxEvent(commit("tc1", "p0"))

    // No stall is ever reported for a store that shut down: nothing else would save it.
    await vi.waitFor(async () => expect(await inIndexedDb()).toEqual(["tc1"]))
    await vi.waitFor(() => expect(journalLeft()).toEqual([]))
  })

  it("keeps retrying the copy for a store that can't confirm until it lands", async () => {
    // No stall is reported for a store that shut down, so the watchdog's
    // retry loop never runs: a failed copy must be retried from here.
    setShutDownRescueRetryMsForTests(20)
    storeCannotConfirm = true
    failIndexedDbWrites = true
    await enqueueOutboxEvent(commit("tc1", "p0"))
    expect(journalLeft()).toEqual(["aquilla:outbox-recovery:v1:tc1"])

    // A few retries fail, then the disk has room again.
    await new Promise((resolve) => setTimeout(resolve, 70))
    expect(journalLeft()).toEqual(["aquilla:outbox-recovery:v1:tc1"])
    failIndexedDbWrites = false
    await vi.waitFor(async () => expect(await inIndexedDb()).toEqual(["tc1"]))
    await vi.waitFor(() => expect(journalLeft()).toEqual([]))
  })

  it("sends new edits to IndexedDB while the leader is stalled", async () => {
    setLeaderStalled(true)
    await enqueueOutboxEvent(commit("tc1", "p0"))
    await enqueueOutboxEvents([commit("tc2", "tc1")])

    expect(queuedOffline()).toEqual([])
    expect(await inIndexedDb()).toEqual(["tc1", "tc2"])
    expect(journalLeft()).toEqual([])
  })

  it("sends an edit to IndexedDB when the stall is reported while routing waits on the store", async () => {
    leaderDead = true
    // Routing has already decided on the offline queue when the stall lands.
    onGetOfflineStore = () => setLeaderStalled(true)
    await enqueueOutboxEvent(commit("tc1", "p0"))

    expect(queuedOffline()).toEqual([])
    expect(await inIndexedDb()).toEqual(["tc1"])
    expect(journalLeft()).toEqual([])
  })

  it("keeps the journal entry when the copy to IndexedDB fails", async () => {
    leaderDead = true
    await enqueueOutboxEvent(commit("tc1", "p0"))
    failIndexedDbWrites = true

    setLeaderStalled(true)
    expect(await rescueUnpersistedOfflineWrites()).toBe(false)
    expect(journalLeft()).toEqual(["aquilla:outbox-recovery:v1:tc1"])
    expect(isRescuedFromOfflineQueue("tc1")).toBe(false)
  })

  it("rescues on a later try after a failed copy", async () => {
    leaderDead = true
    await enqueueOutboxEvent(commit("tc1", "p0"))
    setLeaderStalled(true)
    failIndexedDbWrites = true
    expect(await rescueUnpersistedOfflineWrites()).toBe(false)

    failIndexedDbWrites = false
    expect(await rescueUnpersistedOfflineWrites()).toBe(true)
    expect(await inIndexedDb()).toEqual(["tc1"])
    expect(journalLeft()).toEqual([])
  })

  it("still lets a leader that recovers after a failed copy clear the journal", async () => {
    leaderDead = true
    await enqueueOutboxEvent(commit("tc1", "p0"))
    setLeaderStalled(true)
    failIndexedDbWrites = true
    expect(await rescueUnpersistedOfflineWrites()).toBe(false)

    // Otherwise the next launch would replay an edit the leader already has.
    reviveLeader()
    expect(journalLeft()).toEqual([])
    failIndexedDbWrites = false
    expect(await rescueUnpersistedOfflineWrites()).toBe(true)
    expect(await inIndexedDb()).toEqual([])
  })

  it("doesn't report everything safe while another rescue's copy is still failing", async () => {
    leaderDead = true
    await enqueueOutboxEvent(commit("tc1", "p0"))
    setLeaderStalled(true)
    failIndexedDbWrites = true

    const [first, second] = await Promise.all([rescueUnpersistedOfflineWrites(), rescueUnpersistedOfflineWrites()])
    expect([first, second]).toEqual([false, false])
    expect(journalLeft()).toEqual(["aquilla:outbox-recovery:v1:tc1"])
  })

  it("sends the rest of a split batch to IndexedDB when the leader doesn't confirm a run in time", async () => {
    leaderDead = true
    // Each too big to share a journal entry, so each is its own run.
    const big = (id: string, parentId: string): CqrsRawEvent =>
      ({ ...base, id, kind: "target.cell.commit", parentId, payload: { value: id + "x".repeat(150_000) } }) as CqrsRawEvent
    const started = Date.now()
    const writing = enqueueOutboxEvents([big("tc1", "p0"), big("tc2", "tc1"), big("tc3", "tc2")], { splitToJournal: true })
    // A quit can arrive between runs. The first destination is known then,
    // but the remaining edits have not yet reached either queue.
    await whenOutboxWritesSettled()
    const atShutdown = await inIndexedDb()
    await writing
    expect(atShutdown).toEqual(["tc2", "tc3"])

    // Waited once, briefly — not until a stall is reported, with tc2 and tc3
    // journaled nowhere meanwhile.
    expect(Date.now() - started).toBeLessThan(3_000)
    expect(queuedOffline()).toEqual(["tc1"])
    expect(await inIndexedDb()).toEqual(["tc2", "tc3"])
    // Only the unconfirmed run's entry is held; IndexedDB's cleared on write.
    expect(journalLeft()).toHaveLength(1)
    // And the flusher holds tc2 behind tc1 in the offline queue.
    expect(await offlineQueueWaitingIds()).toEqual(new Set(["tc1"]))
  })

  it("doesn't hold the next split run on one that has no journal entry", async () => {
    leaderDead = true
    // Too big to journal, and not a lone target commit: nothing in localStorage to pile up.
    const unjournaled = {
      ...base, id: "v1", kind: "cell.validate", parentId: null, payload: { note: "x".repeat(300_000) },
    } as unknown as CqrsRawEvent
    const started = Date.now()
    await enqueueOutboxEvents([unjournaled, commit("tc1", "p0")], { splitToJournal: true })
    // Before the fix the first run waited out the 30 s backstop.
    expect(Date.now() - started).toBeLessThan(5_000)
    expect([...queuedOffline()].sort()).toEqual(["tc1", "v1"])
  })
})
