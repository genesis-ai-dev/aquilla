import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import "fake-indexeddb/auto"
import { forceCloseDatabase } from "fake-indexeddb"
import { makeInMemoryAdapter } from "@livestore/adapter-web"
import { createStorePromise, type Store } from "@livestore/livestore"
import {
  schema as offlineSchema,
  tables as offlineTables,
  events as offlineEvents,
} from "@/lib/offline/schema"
import {
  lookupOutboxIds,
  enqueueOutboxEvent,
  enqueueOutboxEvents,
  markOutboxAttempt,
  peekOutboxBatch,
  removeOutboxEvents,
  outboxPendingCount,
  outboxFailedCount,
  readOutboxCounts,
  readUpdateOutboxCounts,
  retryRecoveryJournal,
  deviceOutboxIdle,
  peekPendingOutboxBatch,
  getOutboxRecordsForCell,
  quarantineOutboxEvents,
  acknowledgeOutboxEvents,
  requeueOutboxEvents,
  resetOutboxConnectionForTests,
  OUTBOX_MAX_ATTEMPTS,
  requeueTransientlyFailedOutboxEvents,
  stampOutboxError,
  subscribeToOutbox,
  holdOutboxNotifications,
  setActiveOutboxOwner,
  claimLegacyOutboxEvents,
  outboxRecordCountAllOwners,
} from "./outbox"
import type { CqrsRawEvent } from "./outbox-types"
import type { OutboxRecord } from "./outbox"
import { CQRS_SCHEMA_VERSION } from "./outbox-types"
import { flushOutboxBatch } from "./outbox-flush"
import { forgetStallRescueForTests } from "./offline-stall-rescue"
import { STALL_WATCHDOG_MS } from "@/test-utils/timeouts"

// A commit routed to the offline queue keeps waiting on its store's leader
// (a 100 ms poll); stop every wait so none lands in the next test's outbox.
afterEach(() => {
  forgetStallRescueForTests()
})
import { journalBatch, journalTargetCommit, readJournal, clearJournal, forgetInFlightJournalForTests, addOutboxRecords, recoverableJournal, releaseJournal } from "./outbox-recovery"

// ── Tauri offline routing (Phase 4) test harness ───────────────────────────
// outbox.ts dynamically `import()`s "@/lib/offline/store" only when
// isTauriRuntime() is true (kept out of its static imports so the plain
// browser SPA bundle never pulls in LiveStore/OPFS/wa-sqlite — see
// src/lib/offline/is-tauri.ts). We mock that module to hand back a real,
// in-memory LiveStore store (same pattern as sync-adapter.test.ts /
// store.test.ts) instead of booting the real worker-backed OPFS adapter,
// which isn't available under Vitest.
let currentOfflineStore: Store<typeof offlineSchema> | undefined
const getOfflineStoreMock = vi.fn(async () => {
  if (!currentOfflineStore) throw new Error("test: offline store not initialized")
  return currentOfflineStore
})
vi.mock("@/lib/offline/store", () => ({
  getOfflineStore: () => getOfflineStoreMock(),
}))

function setTauriRuntime(on: boolean): void {
  const w = window as unknown as { __TAURI__?: object }
  if (on) w.__TAURI__ = {}
  else delete w.__TAURI__
}

describe("cqrs outbox", () => {
  const sample: CqrsRawEvent<"target.cell.commit"> = {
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

  beforeEach(async () => {
    localStorage.clear()
    await resetOutboxConnectionForTests()
    await new Promise<void>((resolve, reject) => {
      const d = indexedDB.deleteDatabase("aquilla-cqrs-outbox")
      d.onblocked = () => resolve()
      d.onsuccess = () => resolve()
      d.onerror = () => reject(d.error)
    })
  })

  it("keeps old queued edits inaccessible to a recreated username while preserving them", async () => {
    const sessions = await import("../frontier/session-store")
    await sessions._resetDbForTesting()
    await sessions.saveSession({username: "reused", jwt: "old", createdAt: "2020-01-01"})
    setActiveOutboxOwner("reused")
    await enqueueOutboxEvent(sample)
    const replacement = {username: "reused", jwt: "new", accountId: "997", createdAt: "2026-11-11"}
    await sessions.saveSession(replacement)
    setActiveOutboxOwner(sessions.sessionKey(replacement))
    expect(await peekPendingOutboxBatch(10)).toEqual([])
    expect(await sessions.isStoredSessionCurrent("reused", "old")).toBe(false)
    expect(await outboxRecordCountAllOwners()).toBe(1)
    // The queue is preserved for recovery, never relabelled to the new user.
    expect((await peekPendingOutboxBatch(10, {ownerKey: "reused"})).map(r => r.id)).toEqual([sample.id])
  })

  it("enqueue, peek, remove", async () => {
    expect(await outboxPendingCount()).toBe(0)
    await enqueueOutboxEvent(sample)
    expect(await outboxPendingCount()).toBe(1)
    const peek = await peekOutboxBatch(10)
    expect(peek).toHaveLength(1)
    expect(peek[0].event.id).toBe("e1")
    expect(peek[0].attempts).toBe(0)
    expect(peek[0].lastAttemptAt).toBe(null)
    expect(peek[0].lastError).toBe(null)
    await removeOutboxEvents(["e1"])
    expect(await outboxPendingCount()).toBe(0)
  })

  it("leaves an unreadable earlier journal and a concurrent replacement untouched", async () => {
    setActiveOutboxOwner("alice")
    const key = "aquilla:outbox-recovery:v1:" + sample.id
    localStorage.setItem(key, "{")
    await enqueueOutboxEvent(sample)
    expect(localStorage.getItem(key)).toBe("{")
    const finish = journalTargetCommit({ id: "other", event: { ...sample, id: "other" }, ownerKey: "alice",
      enqueuedAt: 1, status: "pending", attempts: 0, lastAttemptAt: null, lastError: null })
    const other = "aquilla:outbox-recovery:v1:other"
    localStorage.setItem(other, "different")
    expect(finish).toBeDefined()
    finish?.()
    expect(localStorage.getItem(other)).toBe("different")
  })

  it.each(["owner", "content", "exact"])("rechecks a late %s collision inside recovery", async kind => {
    setActiveOutboxOwner("alice")
    await peekOutboxBatch(1)
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("aquilla-cqrs-outbox")
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const key = "aquilla:outbox-recovery:v1:" + sample.id
    const row: OutboxRecord = { id: sample.id, event: sample, ownerKey: "alice", enqueuedAt: 1,
      status: "pending", attempts: 0, lastAttemptAt: null, lastError: null }
    localStorage.setItem(key, JSON.stringify(row))
    const journal = await recoverableJournal(db, "outbox")
    try {
      const winner = { ...row, ownerKey: kind === "owner" ? "bob" : "alice",
        event: kind === "content" ? { ...sample, payload: { value: "new edit" } } : sample }
      await addOutboxRecords(db, "outbox", [winner])
      const save = addOutboxRecords(db, "outbox", journal.records, journal.keys)
      if (kind === "exact") {
        await expect(save).resolves.toEqual([])
        clearJournal(journal.keys)
        expect(localStorage.getItem(key)).toBeNull()
      } else {
        await expect(save).rejects.toThrow()
        expect(localStorage.getItem(key)).toBe(JSON.stringify(row))
        expect(localStorage.getItem("aquilla:outbox-recovery:conflict:v1:" + key)).toBe("1")
      }
      expect(await peekOutboxBatch(1, { ownerKey: winner.ownerKey })).toEqual([winner])
    } finally {
      releaseJournal(journal.keys)
      db.close()
    }
  })

  it("retries after startup without touching damaged or conflicting records", async () => {
    setActiveOutboxOwner("alice")
    expect(await deviceOutboxIdle()).toBe(true)
    const prefix = "aquilla:outbox-recovery:v1:"
    const row = { id: sample.id, event: sample, enqueuedAt: 1, status: "pending", ownerKey: "alice" }
    const held = { ...row, id: "held", event: { ...sample, id: "held" } }
    const marker = "aquilla:outbox-recovery:conflict:v1:" + prefix + "held"
    localStorage.setItem(marker, "1")
    localStorage.setItem(prefix + "held", JSON.stringify(held))
    localStorage.setItem(prefix + "broken", "{")
    const truncated = JSON.stringify({ ...row, id: "truncated", event: { ...sample, id: "truncated", payload: {} } })
    localStorage.setItem(prefix + "truncated", truncated)
    localStorage.setItem(prefix + sample.id, JSON.stringify(row))
    await Promise.all([retryRecoveryJournal(), retryRecoveryJournal()])
    expect(await peekOutboxBatch(10)).toEqual([row])
    expect(localStorage.getItem(prefix + sample.id)).toBeNull()
    await removeOutboxEvents([sample.id])
    await retryRecoveryJournal()
    expect(await deviceOutboxIdle()).toBe(false)
    expect(localStorage.getItem(prefix + "broken")).toBe("{")
    expect(localStorage.getItem(prefix + "truncated")).toBe(truncated)
    expect(localStorage.getItem(prefix + "held")).toBe(JSON.stringify(held))
    expect(localStorage.getItem(marker)).toBe("1")
  })

  it.each(["owner", "payload", "batch"])("preserves conflicting %s through recovery even after the original drains", async conflict => {
    setActiveOutboxOwner("alice")
    await enqueueOutboxEvent(sample)
    const [saved] = await peekOutboxBatch(10)
    const conflicting = conflict === "owner" ? { ...saved, ownerKey: "bob" }
      : { ...saved, event: { ...sample, payload: { value: "new", valueHtml: "<p>new</p>" } } }
    const child = { ...saved, id: "child", event: { ...sample, id: "child", parentId: sample.id } }
    const key = conflict === "batch" ? "aquilla:outbox-recovery:batch:v1:cut" : "aquilla:outbox-recovery:v1:e1"
    const raw = JSON.stringify(conflict === "batch" ? [conflicting, child] : conflicting)
    localStorage.setItem(key, raw)
    const neighbor = { ...saved, id: "ok", event: { ...sample, id: "ok" } }
    localStorage.setItem("aquilla:outbox-recovery:v1:ok", JSON.stringify(neighbor))
    await resetOutboxConnectionForTests()
    expect((await peekOutboxBatch(10)).sort((a, b) => a.id.localeCompare(b.id))).toEqual([saved, neighbor])
    expect(localStorage.getItem(key)).toBe(raw)
    await removeOutboxEvents([sample.id, neighbor.id])
    await resetOutboxConnectionForTests()
    expect(await peekOutboxBatch(10)).toEqual([])
    expect(localStorage.getItem(key)).toBe(raw)
  })

  it("accepts an exact retry with different property order but holds two disagreeing journals", async () => {
    setActiveOutboxOwner("alice")
    await enqueueOutboxEvent(sample)
    const [saved] = await peekOutboxBatch(10)
    const reordered = { ...saved, event: { ...sample, payload: { valueHtml: "<p>x</p>", value: "x" } } }
    const retry = "aquilla:outbox-recovery:v1:e1"
    localStorage.setItem(retry, JSON.stringify(reordered))
    const one = "aquilla:outbox-recovery:v1:conflict"
    const batch = "aquilla:outbox-recovery:batch:v1:collision"
    const row = { ...saved, id: "conflict", event: { ...sample, id: "conflict" } }
    localStorage.setItem(one, JSON.stringify(row))
    localStorage.setItem(batch, JSON.stringify([{ ...row, ownerKey: "different" }]))
    await resetOutboxConnectionForTests()
    expect(await peekOutboxBatch(10)).toEqual([saved])
    expect(localStorage.getItem(retry)).toBeNull()
    expect(localStorage.getItem(one)).toBe(JSON.stringify(row))
    expect(localStorage.getItem(batch)).toBe(JSON.stringify([{ ...row, ownerKey: "different" }]))
  })

  it("keeps the journal if a conflict hold cannot be persisted", async () => {
    setActiveOutboxOwner("alice")
    await enqueueOutboxEvent(sample)
    const [saved] = await peekOutboxBatch(10)
    const key = "aquilla:outbox-recovery:v1:e1"
    const raw = JSON.stringify({ ...saved, ownerKey: "different" })
    localStorage.setItem(key, raw)
    await resetOutboxConnectionForTests()
    const storage = localStorage
    const setItem = vi.fn(() => { throw Error("quota") })
    vi.stubGlobal("localStorage", new Proxy(storage, {
      get(target, prop) {
        if (prop === "setItem") return setItem
        const value = Reflect.get(target, prop)
        return typeof value === "function" ? value.bind(target) : value
      },
    }))
    try {
      await expect(lookupOutboxIds([sample.id])).rejects.toThrow("quota")
      expect(setItem).toHaveBeenCalledOnce()
    } finally { vi.unstubAllGlobals() }
    expect(await peekOutboxBatch(10)).toEqual([saved])
    expect(localStorage.getItem(key)).toBe(raw)
  })

  it("keeps linked edits together after only one conflict marker survived", async () => {
    const prefix = "aquilla:outbox-recovery:v1:"
    const rows = [
      { id: "grandchild", parentId: "child" },
      { id: "child", parentId: "parent" },
      { id: "parent", parentId: "server" },
    ]
    for (const row of rows) {
      localStorage.setItem(prefix + row.id, JSON.stringify({
        id: row.id, event: { ...sample, ...row }, ownerKey: "alice", status: "pending", enqueuedAt: 1,
      }))
    }
    localStorage.setItem("aquilla:outbox-recovery:conflict:v1:" + prefix + "parent", "1")
    expect(await peekOutboxBatch(10)).toEqual([])
    for (const row of rows) {
      expect(localStorage.getItem(prefix + row.id)).not.toBeNull()
      expect(localStorage.getItem("aquilla:outbox-recovery:conflict:v1:" + prefix + row.id)).toBe("1")
    }
  })

  it("withholds update counts before account hydration and across account switches", async () => {
    setActiveOutboxOwner("alice")
    await enqueueOutboxEvent(sample)
    await resetOutboxConnectionForTests()
    expect(await readUpdateOutboxCounts()).toBeNull()
    setActiveOutboxOwner("alice")
    const previous = readUpdateOutboxCounts()
    setActiveOutboxOwner("bob")
    expect(await previous).toBeNull()
    expect(await readUpdateOutboxCounts()).toMatchObject({ count: 0, failed: 0 })
    setActiveOutboxOwner("alice")
    expect(await readUpdateOutboxCounts()).toMatchObject({ count: 1, failed: 0 })
  })

  it("shares a failed open and retries without losing queued edits", async () => {
    setActiveOutboxOwner("alice")
    await enqueueOutboxEvent(sample)
    await resetOutboxConnectionForTests()
    setActiveOutboxOwner("alice")
    const open = indexedDB.open.bind(indexedDB)
    // A lower version reliably triggers an asynchronous open error.
    const spy = vi.spyOn(indexedDB, "open").mockImplementationOnce(name => open(name, 1))
    try {
      const results = await Promise.allSettled([readUpdateOutboxCounts(), readUpdateOutboxCounts()])
      expect(results.map(result => result.status)).toEqual(["rejected", "rejected"])
      expect(spy).toHaveBeenCalledOnce()
      expect(await readUpdateOutboxCounts()).toMatchObject({ count: 1 })
      expect(spy).toHaveBeenCalledTimes(2)
    } finally { spy.mockRestore() }
  })

  it("reopens the outbox after storage unexpectedly closes the connection", async () => {
    setActiveOutboxOwner("alice")
    const spy = vi.spyOn(indexedDB, "open")
    try {
      await enqueueOutboxEvent(sample)
      const db = (spy.mock.results[0].value as IDBOpenDBRequest).result
      const closed = new Promise<void>(resolve => db.addEventListener("close", () => resolve()))
      // fake-indexeddb 6.2.7 types the helper with the constructor, but its
      // runtime accepts the open connection returned by the request.
      const forceClose = forceCloseDatabase as unknown as (connection: IDBDatabase) => void
      forceClose(db)
      await closed
      expect(await readUpdateOutboxCounts()).toMatchObject({ count: 1 })
      expect(spy).toHaveBeenCalledTimes(2)
    } finally { spy.mockRestore() }
  })

  it("rejects a count if IndexedDB aborts after the cursor opened", async () => {
    setActiveOutboxOwner("alice")
    await readUpdateOutboxCounts()
    const open = IDBObjectStore.prototype.openCursor
    const cursor = vi.spyOn(IDBObjectStore.prototype, "openCursor").mockImplementationOnce(function (this: IDBObjectStore) {
      const request = open.call(this)
      this.transaction.abort()
      return request
    })
    try { await expect(readUpdateOutboxCounts()).rejects.toThrow() }
    finally { cursor.mockRestore() }
  })

  it("journals a target commit synchronously before IndexedDB can finish", async () => {
    setActiveOutboxOwner("alice")
    const pending = enqueueOutboxEvent(sample)
    const key = "aquilla:outbox-recovery:v1:e1"
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({
      ownerKey: "alice", event: { id: "e1", payload: sample.payload },
    })
    await pending
    expect(localStorage.getItem(key)).toBeNull()
    expect(await outboxPendingCount()).toBe(1)
  })

  it("recovers a write interrupted before IDB without crossing account boundaries", async () => {
    journalTargetCommit({
      id: sample.id, event: sample, ownerKey: "alice", enqueuedAt: 1,
      attempts: 0, lastAttemptAt: null, lastError: null, status: "pending",
    })
    await resetOutboxConnectionForTests() // the next page load
    setActiveOutboxOwner("bob")
    expect(await peekOutboxBatch(10)).toEqual([])
    setActiveOutboxOwner("alice")
    const recovered = await peekOutboxBatch(10)
    expect(recovered).toHaveLength(1)
    expect(recovered[0].event).toEqual(sample)
    expect(localStorage.getItem("aquilla:outbox-recovery:v1:e1")).toBeNull()
  })

  it("does not replace a quarantined event when replaying a stale journal", async () => {
    setActiveOutboxOwner("alice")
    await enqueueOutboxEvent(sample)
    await quarantineOutboxEvents([sample.id], { status: 403, reason: "forbidden" })
    const [existing] = await peekOutboxBatch(10)
    journalTargetCommit({ ...existing, status: "pending", attempts: 0, lastError: null })
    await resetOutboxConnectionForTests()
    setActiveOutboxOwner("alice")
    const [recovered] = await peekOutboxBatch(10)
    expect(recovered.status).toBe("failed")
    expect(recovered.lastError).toEqual({ status: 403, reason: "forbidden" })
  })

  it("keeps each account's durable queue isolated across switches", async () => {
    setActiveOutboxOwner("alice")
    await enqueueOutboxEvent(sample)
    expect(await outboxPendingCount()).toBe(1)

    setActiveOutboxOwner("bob")
    expect(await outboxPendingCount()).toBe(0)
    expect(await peekPendingOutboxBatch(10)).toEqual([])
    await enqueueOutboxEvent({ ...sample, id: "bob-event", author: "bob" })
    expect((await peekOutboxBatch(10)).map((record) => record.id)).toEqual(["bob-event"])

    setActiveOutboxOwner("alice")
    expect((await peekOutboxBatch(10)).map((record) => record.id)).toEqual(["e1"])
  })

  it("supports explicit background reads and owner-guarded mutations without changing the active account", async () => {
    setActiveOutboxOwner("alice")
    await enqueueOutboxEvent(sample)
    setActiveOutboxOwner("bob")
    await enqueueOutboxEvent({ ...sample, id: "bob-event", author: "bob" })

    expect((await peekPendingOutboxBatch(10, { ownerKey: "alice" })).map((record) => record.id)).toEqual(["e1"])
    expect((await peekPendingOutboxBatch(10)).map((record) => record.id)).toEqual(["bob-event"])

    // A stale/malicious acknowledgement for Alice cannot mutate Bob's row.
    await removeOutboxEvents(["bob-event"], { ownerKey: "alice" })
    await markOutboxAttempt(["bob-event"], {
      error: { status: 500, reason: "wrong owner" },
    }, { ownerKey: "alice" })

    const bob = await peekOutboxBatch(10)
    expect(bob).toHaveLength(1)
    expect(bob[0].attempts).toBe(0)
    expect(await outboxPendingCount({ ownerKey: "alice" })).toBe(1)
  })

  it("keeps an enqueue in the owner scope that initiated it", async () => {
    setActiveOutboxOwner("alice")
    const enqueuing = enqueueOutboxEvent(sample)
    setActiveOutboxOwner("bob")
    await enqueuing

    expect(await peekOutboxBatch(10)).toEqual([])
    setActiveOutboxOwner("alice")
    expect((await peekOutboxBatch(10)).map((record) => record.id)).toEqual(["e1"])
  })

  it("claims unresolved pre-hydration edits for the first resolved owner", async () => {
    await enqueueOutboxEvent(sample)
    setActiveOutboxOwner("alice")
    expect(await peekOutboxBatch(10)).toEqual([])

    await claimLegacyOutboxEvents("alice")
    expect((await peekOutboxBatch(10)).map((record) => record.id)).toEqual(["e1"])
  })

  it("counts inactive account records for sign-out-all warnings", async () => {
    setActiveOutboxOwner("alice")
    await enqueueOutboxEvent(sample)
    setActiveOutboxOwner("bob")
    await enqueueOutboxEvent({ ...sample, id: "bob-event", author: "bob" })

    expect(await outboxPendingCount()).toBe(1)
    expect(await outboxRecordCountAllOwners()).toBe(2)
  })

  it("reads every durable outbox event scoped to one cell", async () => {
    await enqueueOutboxEvent(sample)
    await enqueueOutboxEvent({ ...sample, id: "other-cell", cellId: "other" })
    await enqueueOutboxEvent({ ...sample, id: "other-file", fileId: "other" })

    const records = await getOutboxRecordsForCell("p", "f", "c")
    expect(records.map((record) => record.id)).toEqual(["e1"])
  })

  it("markOutboxAttempt records attempts and lastError on existing rows", async () => {
    await enqueueOutboxEvent(sample)
    await markOutboxAttempt(["e1"], {
      error: { status: 401, reason: "token expired" },
      at: 1700,
    })
    const peek = await peekOutboxBatch(10)
    expect(peek[0].attempts).toBe(1)
    expect(peek[0].lastAttemptAt).toBe(1700)
    expect(peek[0].lastError).toEqual({ status: 401, reason: "token expired" })

    // Subsequent attempt bumps the counter and overwrites lastError.
    await markOutboxAttempt(["e1"], {
      error: { status: 403, reason: "role too low" },
      at: 1800,
    })
    const peek2 = await peekOutboxBatch(10)
    expect(peek2[0].attempts).toBe(2)
    expect(peek2[0].lastError).toEqual({ status: 403, reason: "role too low" })
  })

  it("markOutboxAttempt is a no-op for ids not in the store", async () => {
    await enqueueOutboxEvent(sample)
    await markOutboxAttempt(["does-not-exist"], {
      error: { status: 500, reason: "boom" },
    })
    const peek = await peekOutboxBatch(10)
    // Original record is untouched.
    expect(peek[0].attempts).toBe(0)
    expect(peek[0].lastError).toBe(null)
  })

  it("flushOutboxBatch preserves the retry budget and records the error on 401 rejected rows", async () => {
    await enqueueOutboxEvent(sample)
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          accepted: [],
          rejected: [{ id: "e1", status: 401, reason: "unauth" }],
        }),
        { status: 200 },
      ),
    )
    await flushOutboxBatch({
      getTokenForFile: async () => ({ token: "tok", status: 200 }),
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    // Match a whole-request 401. Re-authentication can still deliver it.
    expect(await outboxPendingCount()).toBe(1)
    const peek = await peekPendingOutboxBatch(10)
    expect(peek[0].attempts).toBe(0)
    expect(peek[0].lastError).toEqual({ status: 401, reason: "unauth" })
  })

  it("flushOutboxBatch POSTs and removes accepted rows", async () => {
    await enqueueOutboxEvent(sample)
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ accepted: [{ id: "e1" }], rejected: [] }), {
        status: 200,
      }),
    )
    await flushOutboxBatch({
      getTokenForFile: async () => ({ token: "tok", status: 200 }),
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(String(url)).toContain("/events")
    expect(init.method).toBe("POST")
    expect(await outboxPendingCount()).toBe(0)
  })

  it("failure cap: record transitions to `failed` after OUTBOX_MAX_ATTEMPTS", async () => {
    await enqueueOutboxEvent(sample)
    const initialPeek = await peekOutboxBatch(10)
    expect(initialPeek[0].status).toBe("pending")

    // Mark attempts up to (but not reaching) the cap — status stays pending.
    for (let i = 0; i < OUTBOX_MAX_ATTEMPTS - 1; i++) {
      await markOutboxAttempt(["e1"], { error: { status: 500, reason: "server error" } })
    }
    const beforeCap = await peekOutboxBatch(10)
    expect(beforeCap[0].status).toBe("pending")
    expect(beforeCap[0].attempts).toBe(OUTBOX_MAX_ATTEMPTS - 1)

    // One more attempt hits the cap.
    await markOutboxAttempt(["e1"], { error: { status: 500, reason: "server error" } })
    const afterCap = await peekOutboxBatch(10)
    expect(afterCap[0].status).toBe("failed")
    expect(afterCap[0].attempts).toBe(OUTBOX_MAX_ATTEMPTS)

    // outboxFailedCount reflects the transition.
    expect(await outboxFailedCount()).toBe(1)
    // The total count still includes the failed record.
    expect(await outboxPendingCount()).toBe(1)
    expect(await readOutboxCounts()).toEqual({ count: 1, failed: 1 })
  })

  it("peekPendingOutboxBatch excludes failed records", async () => {
    await enqueueOutboxEvent(sample)
    const sample2: CqrsRawEvent<"target.cell.commit"> = { ...sample, id: "e2" }
    await enqueueOutboxEvent(sample2)

    // Cap e1 to failed.
    for (let i = 0; i < OUTBOX_MAX_ATTEMPTS; i++) {
      await markOutboxAttempt(["e1"], { error: { status: 500, reason: "err" } })
    }

    const pending = await peekPendingOutboxBatch(10)
    expect(pending.map((r) => r.id)).toEqual(["e2"])
  })

  // ── RES-2: requeueTransientlyFailedOutboxEvents ────────────────────────────

  it("requeueTransientlyFailedOutboxEvents revives status-0 failed records back to pending", async () => {
    await enqueueOutboxEvent(sample)
    // Simulate a transient failure that was stamped (no budget burn) but
    // somehow the record ends up in `failed` state (e.g. from a prior version
    // that used markOutboxAttempt for network errors).
    for (let i = 0; i < OUTBOX_MAX_ATTEMPTS; i++) {
      await markOutboxAttempt(["e1"], { error: { status: 0, reason: "network error" } })
    }
    const beforeRevive = await peekOutboxBatch(10)
    expect(beforeRevive[0].status).toBe("failed")

    await requeueTransientlyFailedOutboxEvents()

    const afterRevive = await peekOutboxBatch(10)
    expect(afterRevive[0].status).toBe("pending")
    expect(afterRevive[0].attempts).toBe(0)
    expect(afterRevive[0].lastError).toBe(null)
  })

  it("requeueTransientlyFailedOutboxEvents revives 5xx-failed records but leaves 4xx quarantines", async () => {
    await enqueueOutboxEvent(sample)
    const sample2: CqrsRawEvent<"target.cell.commit"> = { ...sample, id: "e2" }
    await enqueueOutboxEvent(sample2)

    // e1: simulate 5xx failures hitting cap (transient)
    for (let i = 0; i < OUTBOX_MAX_ATTEMPTS; i++) {
      await markOutboxAttempt(["e1"], { error: { status: 503, reason: "service unavailable" } })
    }
    // e2: quarantined by 403 (permanent)
    await quarantineOutboxEvents(["e2"], { status: 403, reason: "forbidden" })

    const beforeRevive = await peekOutboxBatch(10)
    expect(beforeRevive.find(r => r.id === "e1")?.status).toBe("failed")
    expect(beforeRevive.find(r => r.id === "e2")?.status).toBe("failed")

    await requeueTransientlyFailedOutboxEvents()

    const afterRevive = await peekOutboxBatch(10)
    // e1 (5xx) should be revived.
    expect(afterRevive.find(r => r.id === "e1")?.status).toBe("pending")
    // e2 (403) should remain failed — 4xx quarantines must survive reconnect.
    expect(afterRevive.find(r => r.id === "e2")?.status).toBe("failed")
  })

  it("requeueTransientlyFailedOutboxEvents is a no-op when there are no failed records", async () => {
    await enqueueOutboxEvent(sample)
    // e1 is pending, not failed.
    await requeueTransientlyFailedOutboxEvents()
    const rows = await peekOutboxBatch(10)
    expect(rows[0].status).toBe("pending")
  })

  it("stampOutboxError does NOT increment attempts (used for transient failures)", async () => {
    await enqueueOutboxEvent(sample)
    await stampOutboxError(["e1"], { status: 0, reason: "network error" })
    const rows = await peekOutboxBatch(10)
    expect(rows[0].attempts).toBe(0) // never bumped
    expect(rows[0].lastError).toMatchObject({ status: 0, reason: "network error" })
    expect(rows[0].status).toBe("pending") // still pending
  })

  // AQU-274: quarantineOutboxEvents immediately sets status=failed without
  // burning the full retry budget. peekOutboxBatch still returns the quarantined
  // record (inspector visibility); peekPendingOutboxBatch excludes it so the
  // flusher skips it.
  it("quarantineOutboxEvents immediately moves records to failed status", async () => {
    await enqueueOutboxEvent(sample)
    const initial = await peekOutboxBatch(10)
    expect(initial[0].status).toBe("pending")

    await quarantineOutboxEvents(["e1"], { status: 403, reason: "forbidden" })

    // peekOutboxBatch includes the failed record (inspector visibility).
    const all = await peekOutboxBatch(10)
    expect(all).toHaveLength(1)
    expect(all[0].status).toBe("failed")
    expect(all[0].lastError).toEqual({ status: 403, reason: "forbidden" })

    // peekPendingOutboxBatch excludes it so the flusher advances past it.
    const pending = await peekPendingOutboxBatch(10)
    expect(pending).toHaveLength(0)

    // outboxFailedCount reflects the quarantine.
    expect(await outboxFailedCount()).toBe(1)
  })

  // ── enqueueOutboxEvents (bulk) ─────────────────────────────────────────────

  function ev(id: string, cellId: string): CqrsRawEvent {
    return {
      id, schemaVersion: 1, kind: "target.cell.commit",
      projectId: "p1", fileId: "f1", cellId, parentId: "src1",
      author: "u1", payload: { value: `v-${cellId}` }, clientTs: 1,
    } as unknown as CqrsRawEvent
  }

  it("enqueueOutboxEvents writes all events and fires exactly one change notification", async () => {
    let notifications = 0
    const unsub = subscribeToOutbox(() => { notifications++ })
    await enqueueOutboxEvents([ev("e1", "c1"), ev("e2", "c2"), ev("e3", "c3")])
    unsub()
    const rows = await peekOutboxBatch(100)
    expect(rows.map((r) => r.id).sort()).toEqual(["e1", "e2", "e3"])
    expect(notifications).toBe(1)
  })

  const journalKeys = () => Object.keys(localStorage).filter((k) => k.startsWith("aquilla:outbox-recovery:"))

  it("enqueueOutboxEvents journals a small batch as one entry before IndexedDB can finish", async () => {
    setActiveOutboxOwner("alice")
    const pending = enqueueOutboxEvents([ev("b1", "c1"), ev("b2", "c2")])
    const keys = journalKeys()
    expect(keys).toHaveLength(1)
    expect(keys[0]).toMatch(/^aquilla:outbox-recovery:batch:v1:/)
    const journaled = JSON.parse(localStorage.getItem(keys[0])!) as { id: string; ownerKey: string }[]
    expect(journaled.map((rec) => [rec.id, rec.ownerKey])).toEqual([["b1", "alice"], ["b2", "alice"]])
    await pending
    expect(journalKeys()).toEqual([])
    expect(await outboxPendingCount()).toBe(2)
  })

  it("enqueueOutboxEvents leaves a large batch out of the journal", async () => {
    setActiveOutboxOwner("alice")
    const many = Array.from({ length: 501 }, (_, i) => ev(`big${i}`, `c${i}`))
    const pendingMany = enqueueOutboxEvents(many)
    expect(journalKeys()).toEqual([])
    await pendingMany

    const long = ["l1", "l2"].map((id) => ({ ...ev(id, id), payload: { value: "x".repeat(200_000) } }) as CqrsRawEvent)
    const pendingLong = enqueueOutboxEvents(long)
    expect(journalKeys()).toEqual([])
    await pendingLong
    expect(await outboxPendingCount()).toBe(503)
  })

  it("enqueueOutboxEvents with splitToJournal journals a too-big batch run by run", async () => {
    setActiveOutboxOwner("alice")
    const many = Array.from({ length: 501 }, (_, i) => ev(`big${i}`, `c${i}`))
    const pendingMany = enqueueOutboxEvents(many, { splitToJournal: true })
    // The first run is journaled before IndexedDB can finish...
    const [firstKey] = journalKeys()
    expect(JSON.parse(localStorage.getItem(firstKey)!)).toHaveLength(500)
    await pendingMany
    // ...and every run is cleared once it lands.
    expect(journalKeys()).toEqual([])
    expect(await outboxPendingCount()).toBe(501)

    // A lone commit too big for any batch entry keeps its per-commit entry.
    const long = ["l1", "l2"].map((id) => ({ ...ev(id, id), payload: { value: "x".repeat(300_000) } }) as CqrsRawEvent)
    const pendingLong = enqueueOutboxEvents(long, { splitToJournal: true })
    expect(journalKeys()).toEqual(["aquilla:outbox-recovery:v1:l1"])
    await pendingLong
    expect(journalKeys()).toEqual([])
    expect(await outboxPendingCount()).toBe(503)
  })

  it("recovers a journaled batch whole, a create with the commit chained on it", async () => {
    const create = { ...ev("cr1", "c1"), kind: "target.cell.create", parentId: null, payload: { value: "" } } as unknown as CqrsRawEvent
    const commit = { ...ev("cm1", "c1"), parentId: "cr1" }
    const rec = (event: CqrsRawEvent) => ({
      id: event.id, event, ownerKey: "alice", enqueuedAt: 1,
      attempts: 0, lastAttemptAt: null, lastError: null, status: "pending" as const,
    })
    expect(journalBatch([rec(create), rec(commit)])).toMatch(/^aquilla:outbox-recovery:batch:v1:/)
    await resetOutboxConnectionForTests() // the next page load
    setActiveOutboxOwner("alice")
    expect((await peekOutboxBatch(10)).map((r) => r.id).sort()).toEqual(["cm1", "cr1"])
    expect(journalKeys()).toEqual([])
  })

  it("preserves the entire batch for forward repair when any record is unreplayable", async () => {
    localStorage.setItem("aquilla:outbox-recovery:batch:v1:x1", JSON.stringify([
      { id: "x1", event: { ...ev("x1", "c1") }, ownerKey: "alice", status: "pending" },
      { id: "x2", event: { ...ev("other", "c2") }, ownerKey: "alice", status: "pending" },
    ]))
    setActiveOutboxOwner("alice")
    expect(await peekOutboxBatch(10)).toEqual([])
    expect(journalKeys()).toEqual(["aquilla:outbox-recovery:batch:v1:x1"])
  })

  it("enqueueOutboxEvents keeps a batch in the owner scope that initiated it", async () => {
    setActiveOutboxOwner("alice")
    const enqueuing = enqueueOutboxEvents([ev("o1", "c1")])
    setActiveOutboxOwner("bob")
    await enqueuing

    expect(await peekOutboxBatch(10)).toEqual([])
    setActiveOutboxOwner("alice")
    expect((await peekOutboxBatch(10)).map((record) => record.id)).toEqual(["o1"])
  })

  it.each(["alice", "bob"])("refuses a conflicting live ID for %s and holds the edit across reopen", async owner => {
    setActiveOutboxOwner("alice")
    await enqueueOutboxEvent(sample)
    setActiveOutboxOwner(owner)
    const change = owner === "alice" ? { ...sample, payload: { value: "new edit" } } : sample
    await expect(enqueueOutboxEvent(change)).rejects.toThrow("Conflicting outbox event ID")
    expect(journalKeys()).toHaveLength(2)
    expect((await peekOutboxBatch(10, { ownerKey: "alice" }))[0].event).toEqual(sample)
    setActiveOutboxOwner("alice")
    await removeOutboxEvents([sample.id])
    await resetOutboxConnectionForTests()
    expect(await peekOutboxBatch(10, { ownerKey: owner })).toEqual([])
    expect(journalKeys()).toHaveLength(2)
  })

  it("aborts the entire live transaction on a conflicting ID within a batch", async () => {
    setActiveOutboxOwner("alice")
    await expect(enqueueOutboxEvents([ev("other", "c"), ev("dup", "a"), ev("dup", "b"), ev("other", "d")]))
      .rejects.toThrow("Conflicting outbox event ID")
    expect(await peekOutboxBatch(10)).toEqual([])
    expect(journalKeys()).toHaveLength(2)
  })

  it("enqueueOutboxEvents is idempotent on duplicate ids", async () => {
    await enqueueOutboxEvents([ev("dup", "c1")])
    await enqueueOutboxEvents([ev("dup", "c1")])
    const rows = await peekOutboxBatch(100)
    expect(rows.filter((r) => r.id === "dup")).toHaveLength(1)
  })

  it("enqueueOutboxEvents leaves an already-queued record's attempts and quarantine alone", async () => {
    await enqueueOutboxEvents([ev("q1", "c1")])
    await quarantineOutboxEvents(["q1"], { status: 403, reason: "forbidden" })
    await enqueueOutboxEvents([ev("q1", "c1")])
    const [rec] = await peekOutboxBatch(10)
    expect(rec.status).toBe("failed")
    expect(rec.attempts).toBe(1)
    expect(rec.lastError).toEqual({ status: 403, reason: "forbidden" })
  })

  it("enqueueOutboxEvent leaves an already-queued record's attempts and quarantine alone, as the batch path does", async () => {
    setActiveOutboxOwner("alice")
    await enqueueOutboxEvent(sample)
    await quarantineOutboxEvents([sample.id], { status: 403, reason: "forbidden" })
    await enqueueOutboxEvent(sample)
    const [rec] = await peekOutboxBatch(10)
    expect(rec.status).toBe("failed")
    expect(rec.lastError).toEqual({ status: 403, reason: "forbidden" })
  })

  it("enqueueOutboxEvent clears its journal entry when the IndexedDB write fails", async () => {
    setActiveOutboxOwner("alice")
    await outboxPendingCount() // open the connection before failing its writes
    const original = IDBDatabase.prototype.transaction
    const transaction = vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (
      this: IDBDatabase, ...args: Parameters<IDBDatabase["transaction"]>
    ) {
      if (this.name === "aquilla-cqrs-outbox" && args[1] === "readwrite") {
        throw new DOMException("disk full", "QuotaExceededError")
      }
      return original.apply(this, args)
    })
    try {
      await expect(enqueueOutboxEvent(sample)).rejects.toThrow(/disk full/)
    } finally {
      transaction.mockRestore()
    }
    // Refused means not queued: the next launch must not replay it behind
    // the caller's back.
    expect(localStorage.getItem("aquilla:outbox-recovery:v1:e1")).toBeNull()
    await resetOutboxConnectionForTests() // the next launch
    setActiveOutboxOwner("alice")
    expect(await peekOutboxBatch(10)).toEqual([])
  })

  it("leaves a journal entry another live page is still writing to that page", async () => {
    // A minimal Web Locks: names held across "pages", granted at once.
    const held = new Set<string>()
    const locks = {
      request: async (name: string, options: LockOptions | (() => Promise<void>), claim: (lock: object | null) => Promise<void>) => {
        if (typeof options !== "function") {
          expect(options).toEqual({ ifAvailable: true })
          if (held.has(name)) return claim(null)
        }
        held.add(name)
        try { return await (typeof options === "function" ? options() : claim({ name })) } finally { held.delete(name) }
      },
    }
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true })
    try {
      const key = "aquilla:outbox-recovery:v1:e1"
      // This page's own write holds its entry's lock until the write lands.
      setActiveOutboxOwner("alice")
      const pending = enqueueOutboxEvent(sample)
      await vi.waitFor(() => expect(held).toEqual(new Set(["aquilla:outbox-journal:" + key])))
      await pending
      await vi.waitFor(() => expect(held.size).toBe(0))
      await removeOutboxEvents([sample.id])

      // Another tab journaled e1 and is still writing it.
      localStorage.setItem(key, JSON.stringify({
        id: sample.id, event: sample, ownerKey: "alice", enqueuedAt: 1,
        attempts: 0, lastAttemptAt: null, lastError: null, status: "pending",
      }))
      held.add("aquilla:outbox-journal:" + key)
      await resetOutboxConnectionForTests()
      setActiveOutboxOwner("alice")
      expect(await peekOutboxBatch(10)).toEqual([])
      expect(localStorage.getItem(key)).not.toBeNull()

      // That tab dies, releasing its lock: the next open recovers the entry.
      held.clear()
      await resetOutboxConnectionForTests()
      setActiveOutboxOwner("alice")
      expect((await peekOutboxBatch(10)).map((r) => r.id)).toEqual(["e1"])
      expect(localStorage.getItem(key)).toBeNull()
    } finally {
      Reflect.deleteProperty(navigator, "locks")
    }
  })

  it("leaves the entry untouched if a lock request fails", async () => {
    const key = "aquilla:outbox-recovery:v1:e1"
    const raw = JSON.stringify({ id: sample.id, event: sample, ownerKey: "alice", status: "pending" })
    localStorage.setItem(key, raw)
    const request = vi.fn()
      .mockImplementationOnce((_name, _options, claim) => claim({ name: "aquilla:outbox-recovery" }))
      .mockRejectedValue(Error("denied"))
    Object.defineProperty(navigator, "locks", { value: { request }, configurable: true })
    try {
      expect(await peekOutboxBatch(10)).toEqual([])
      expect(request).toHaveBeenCalledWith("aquilla:outbox-journal:" + key, { ifAvailable: true }, expect.any(Function))
      expect(localStorage.getItem(key)).toBe(raw)
    } finally { Reflect.deleteProperty(navigator, "locks") }
  })

  it("leaves this page's in-flight journal entries out of recovery", async () => {
    const rec = { id: "f1", event: ev("f1", "c1"), ownerKey: "alice", enqueuedAt: 1,
      attempts: 0, lastAttemptAt: null, lastError: null, status: "pending" as const }
    journalBatch([rec])
    journalTargetCommit(rec)
    expect(await readJournal()).toEqual({ records: [], keys: [] })
    forgetInFlightJournalForTests() // a reload
    const journal = await readJournal()
    expect(journal.records.map((r) => r.id)).toEqual(["f1", "f1"])
    // Read once: a second open in the same page doesn't replay it again.
    expect((await readJournal()).records).toEqual([])
    clearJournal(journal.keys)
  })

  it("gives each journaled batch its own key, even with the same first id", () => {
    const rec = { id: "s1", event: ev("s1", "c1"), ownerKey: "alice", enqueuedAt: 1,
      attempts: 0, lastAttemptAt: null, lastError: null, status: "pending" as const }
    expect(journalBatch([rec])).not.toBe(journalBatch([rec]))
  })

  // ── SUB-8: persistent banner acknowledgment ───────────────────────────────

  it("acknowledgeOutboxEvents stamps acknowledgedAt, keeps the record, and notifies", async () => {
    await enqueueOutboxEvent(sample)
    await quarantineOutboxEvents(["e1"], { status: 403, reason: "self-validation is not allowed on this project" })

    const notified = vi.fn()
    const unsub = subscribeToOutbox(notified)
    await acknowledgeOutboxEvents(["e1"])
    unsub()

    expect(notified).toHaveBeenCalled()
    const rec = (await peekOutboxBatch(10)).find((r) => r.id === "e1")
    // Non-destructive: still failed, error preserved, just acknowledged.
    expect(rec?.status).toBe("failed")
    expect(rec?.lastError?.status).toBe(403)
    expect(rec?.acknowledgedAt).toBeTypeOf("number")
  })

  it("requeueOutboxEvents clears acknowledgedAt so a re-refused change banners again", async () => {
    await enqueueOutboxEvent(sample)
    await quarantineOutboxEvents(["e1"], { status: 403, reason: "forbidden" })
    await acknowledgeOutboxEvents(["e1"])

    await requeueOutboxEvents(["e1"])

    const rec = (await peekOutboxBatch(10)).find((r) => r.id === "e1")
    expect(rec?.status).toBe("pending")
    expect(rec?.acknowledgedAt).toBeUndefined()
  })

  it("acknowledgeOutboxEvents is a no-op for unknown ids and empty input", async () => {
    await acknowledgeOutboxEvents([])
    await acknowledgeOutboxEvents(["nope"])
    expect(await peekOutboxBatch(10)).toHaveLength(0)
  })
})

// ── Tauri desktop offline routing (Phase 4) ────────────────────────────────
// enqueueOutboxEvent(s) routes target.cell.commit / cell.validate /
// cell.unvalidate into LiveStore's event_queue instead of IndexedDB, but only
// inside the Tauri runtime AND only for a project with a ready local copy.
describe("Tauri offline routing", () => {
  const commitEvent: CqrsRawEvent<"target.cell.commit"> = {
    id: "tc1",
    schemaVersion: CQRS_SCHEMA_VERSION,
    kind: "target.cell.commit",
    projectId: "proj1",
    fileId: "file1",
    cellId: "cell1",
    parentId: "parent1",
    author: "dev@local.test",
    payload: { value: "hola" },
    clientTs: 12345,
  }

  function markProjectOfflineReady(projectId: string): void {
    currentOfflineStore!.commit(
      offlineEvents.offlineProjectStatusSet({
        projectId,
        status: "ready",
        syncedAt: new Date(),
        queueDepth: 0,
      }),
    )
  }

  beforeEach(async () => {
    await resetOutboxConnectionForTests()
    await new Promise<void>((resolve, reject) => {
      const d = indexedDB.deleteDatabase("aquilla-cqrs-outbox")
      d.onblocked = () => resolve()
      d.onsuccess = () => resolve()
      d.onerror = () => reject(d.error)
    })
    currentOfflineStore = await createStorePromise({
      schema: offlineSchema,
      storeId: `outbox-offline-test-${Math.random().toString(36).slice(2)}`,
      adapter: makeInMemoryAdapter(),
      disableDevtools: true,
      batchUpdates: (run) => run(),
    })
    getOfflineStoreMock.mockClear()
    setTauriRuntime(false)
  })

  afterEach(() => {
    setTauriRuntime(false)
    currentOfflineStore = undefined
  })

  it("web build (isTauriRuntime false) is byte-for-byte unaffected: routable kinds still go to IndexedDB, offline store is never touched", async () => {
    await enqueueOutboxEvent(commitEvent)

    expect(getOfflineStoreMock).not.toHaveBeenCalled()
    expect(await outboxPendingCount()).toBe(1)
    expect(currentOfflineStore!.query(offlineTables.eventQueue.select())).toHaveLength(0)
  })

  it("holds offline conflicts without falling back to HTTP or changing the first edit", async () => {
    setTauriRuntime(true)
    setActiveOutboxOwner("alice")
    markProjectOfflineReady("proj1")
    try {
      await enqueueOutboxEvent(commitEvent)
      await enqueueOutboxEvent(commitEvent)
      const conflict = { ...commitEvent, payload: { value: "other edit" } }
      await expect(enqueueOutboxEvent(conflict)).rejects.toThrow("Conflicting outbox event ID")
      await expect(enqueueOutboxEvents([{ ...commitEvent, id: "new" }, { ...conflict, id: "new" }]))
        .rejects.toThrow("Conflicting outbox event ID")
      expect(await outboxPendingCount()).toBe(0)
      expect(currentOfflineStore!.query(offlineTables.eventQueue.select("payload"))).toEqual([commitEvent.payload])
    } finally { localStorage.clear() }
  })

  it("routes target.cell.commit, cell.validate, and cell.unvalidate into event_queue when Tauri + offline-ready, and NOT into IndexedDB", async () => {
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")

    await enqueueOutboxEvent(commitEvent)
    await enqueueOutboxEvent({
      ...commitEvent,
      id: "v1",
      kind: "cell.validate",
      payload: { editEventId: "tc1" },
    } as CqrsRawEvent<"cell.validate">)
    await enqueueOutboxEvent({
      ...commitEvent,
      id: "u1",
      kind: "cell.unvalidate",
      payload: { editEventId: "tc1" },
    } as CqrsRawEvent<"cell.unvalidate">)

    expect(await outboxPendingCount()).toBe(0)
    const rows = currentOfflineStore!.query(offlineTables.eventQueue.select())
    expect(rows.map((r) => r.id).sort()).toEqual(["tc1", "u1", "v1"])
  })

  it("falls through to IndexedDB when Tauri but the project is NOT offline-ready", async () => {
    setTauriRuntime(true)
    // No markProjectOfflineReady call — project has no "ready" row.

    await enqueueOutboxEvent(commitEvent)

    expect(await outboxPendingCount()).toBe(1)
    expect(currentOfflineStore!.query(offlineTables.eventQueue.select())).toHaveLength(0)
  })

  it("falls through to IndexedDB when the offline store won't open (e.g. a newer build owns it)", async () => {
    setTauriRuntime(true)
    getOfflineStoreMock.mockRejectedValueOnce(new Error("newer offline data"))

    await enqueueOutboxEvent(commitEvent)

    expect(getOfflineStoreMock).toHaveBeenCalled()
    expect(await outboxPendingCount()).toBe(1)
  })

  // A leader rebuilding after a schema change can take minutes to boot, and a
  // dead one never does; the edit must not wait on it unwritten.
  it("falls through to IndexedDB when the offline store is still booting", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      setTauriRuntime(true)
      markProjectOfflineReady("proj1")
      getOfflineStoreMock.mockReturnValueOnce(new Promise<never>(() => {}))

      const pending = enqueueOutboxEvent(commitEvent)
      await vi.advanceTimersByTimeAsync(3_000)
      await pending

      expect(await outboxPendingCount()).toBe(1)
      expect(currentOfflineStore!.query(offlineTables.eventQueue.select())).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it("journals a target commit before waiting on the offline store, and clears it once persisted", async () => {
    setActiveOutboxOwner("alice")
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")
    const key = "aquilla:outbox-recovery:v1:tc1"

    const pending = enqueueOutboxEvent(commitEvent)
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ ownerKey: "alice", event: { id: "tc1" } })
    await pending

    // Kept until the leader has written the commit to disk, then cleared.
    await vi.waitFor(() => expect(localStorage.getItem(key)).toBeNull())
    expect(currentOfflineStore!.query(offlineTables.eventQueue.select()).map((r) => r.id)).toEqual(["tc1"])
    expect(await outboxPendingCount()).toBe(0)
  })

  it("enqueueOutboxEvents keeps the initiating owner while waiting on a booting offline store", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      setActiveOutboxOwner("alice")
      setTauriRuntime(true)
      markProjectOfflineReady("proj1")
      getOfflineStoreMock.mockReturnValueOnce(new Promise<never>(() => {}))

      const pending = enqueueOutboxEvents([commitEvent])
      setActiveOutboxOwner("bob")
      await vi.advanceTimersByTimeAsync(3_000)
      await pending

      expect(localStorage.getItem("aquilla:outbox-recovery:v1:tc1")).toBeNull()
      expect(await outboxPendingCount()).toBe(0)
      setActiveOutboxOwner("alice")
      expect((await peekOutboxBatch(10)).map((r) => r.id)).toEqual(["tc1"])
    } finally {
      vi.useRealTimers()
    }
  })

  it("a non-routable kind always goes to IndexedDB regardless of Tauri/offline-ready state", async () => {
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")

    const waiveEvent: CqrsRawEvent<"cell.waive"> = {
      id: "w1",
      schemaVersion: CQRS_SCHEMA_VERSION,
      kind: "cell.waive",
      projectId: "proj1",
      fileId: "file1",
      cellId: "cell1",
      parentId: null,
      author: "dev@local.test",
      payload: { ruleId: "rule1" },
      clientTs: 1,
    }
    await enqueueOutboxEvent(waiveEvent)

    expect(await outboxPendingCount()).toBe(1)
    // Non-routable kind never even triggers the offline-store import/check.
    expect(getOfflineStoreMock).not.toHaveBeenCalled()
    expect(currentOfflineStore!.query(offlineTables.eventQueue.select())).toHaveLength(0)
  })

  it("enqueueOutboxEvents partitions a mixed bulk batch between LiveStore and IndexedDB", async () => {
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")

    const sourceCreate: CqrsRawEvent<"source.cell.create"> = {
      id: "sc1",
      schemaVersion: CQRS_SCHEMA_VERSION,
      kind: "source.cell.create",
      projectId: "proj1",
      fileId: "file1",
      cellId: "cell2",
      parentId: null,
      author: "dev@local.test",
      payload: { cellId: "cell2", value: "hi" },
      clientTs: 1,
    }
    let notifications = 0
    const unsub = subscribeToOutbox(() => { notifications++ })

    await enqueueOutboxEvents([commitEvent, sourceCreate])
    unsub()

    // Exactly one kind routed to LiveStore, the other fell through to one IDB write.
    expect(await outboxPendingCount()).toBe(1)
    expect(notifications).toBe(1)
    const idbRows = await peekOutboxBatch(10)
    expect(idbRows.map((r) => r.id)).toEqual(["sc1"])

    const queuedRows = currentOfflineStore!.query(offlineTables.eventQueue.select())
    expect(queuedRows.map((r) => r.id)).toEqual(["tc1"])
  })

  it("enqueueOutboxEvents queues a bulk batch in one commit, and only for offline-ready projects", async () => {
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")
    const edits = Array.from({ length: 50 }, (_, i) => ({ ...commitEvent, id: `tc${i}`, cellId: `cell${i}` }))
    const elsewhere = { ...commitEvent, id: "other1", projectId: "proj2" }
    const store = currentOfflineStore!
    const commit = vi.spyOn(store, "commit")

    await enqueueOutboxEvents([...edits.slice(0, 25), elsewhere, ...edits.slice(25)])

    expect(commit).toHaveBeenCalledTimes(1)
    expect(getOfflineStoreMock).toHaveBeenCalledTimes(1)
    const queued = store.query(offlineTables.eventQueue.select())
    expect(queued.map((r) => r.id).sort()).toEqual(edits.map((e) => e.id).sort())
    expect(queued.every((r) => r.status === "pending")).toBe(true)
    // proj2 has no offline copy: its edit takes the IndexedDB outbox.
    expect((await peekOutboxBatch(10)).map((r) => r.id)).toEqual(["other1"])
  })

  it("splits a very large bulk batch into bounded batch events, still in one commit", async () => {
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")
    const edits = Array.from({ length: 1_201 }, (_, i) => ({ ...commitEvent, id: `tc${i}`, cellId: `cell${i}` }))
    const store = currentOfflineStore!
    const commit = vi.spyOn(store, "commit")

    await enqueueOutboxEvents(edits)

    expect(commit).toHaveBeenCalledTimes(1)
    const batches = commit.mock.calls[0] as unknown as { args: { rows: unknown[] } }[]
    expect(batches.map((batch) => batch.args.rows.length)).toEqual([500, 500, 201])
    expect(store.query(offlineTables.eventQueue.count())).toBe(1_201)
  })

  it("enqueueOutboxEvents keeps a commit with the create it chains on, in IndexedDB", async () => {
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")
    const create = {
      ...commitEvent, id: "create1", kind: "target.cell.create", parentId: null,
      payload: { value: "", cellId: "cell1", anchorCellId: null },
    } as unknown as CqrsRawEvent
    const chained = { ...commitEvent, id: "tc-chained", parentId: "create1" }
    const validate = {
      ...commitEvent, id: "val1", kind: "cell.validate", parentId: null,
      payload: { editEventId: "tc-chained" },
    } as unknown as CqrsRawEvent
    const unrelated = { ...commitEvent, id: "tc-other", cellId: "cell2" }

    await enqueueOutboxEvents([create, chained, validate, unrelated])

    // The two queues flush independently: a commit must not race its parent.
    expect((await peekOutboxBatch(10)).map((r) => r.id).sort()).toEqual(["create1", "tc-chained", "val1"])
    expect(currentOfflineStore!.query(offlineTables.eventQueue.select("id"))).toEqual(["tc-other"])
  })

  it("enqueueOutboxEvents queues nothing offline when its IndexedDB write fails", async () => {
    localStorage.clear()
    setActiveOutboxOwner("alice")
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")
    const comment = {
      ...commitEvent, id: "cm1", kind: "comment.create", cellId: undefined, parentId: null,
      payload: { body: "note" },
    } as unknown as CqrsRawEvent
    await outboxPendingCount() // open the connection before failing its writes
    const original = IDBDatabase.prototype.transaction
    const transaction = vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (
      this: IDBDatabase, ...args: Parameters<IDBDatabase["transaction"]>
    ) {
      // Only the outbox is full; the quota recovery's cache purge still runs.
      if (this.name === "aquilla-cqrs-outbox") throw new DOMException("disk full", "QuotaExceededError")
      return original.apply(this, args)
    })
    try {
      await expect(enqueueOutboxEvents([commitEvent, comment])).rejects.toThrow(/disk full/)
    } finally {
      transaction.mockRestore()
    }

    expect(currentOfflineStore!.query(offlineTables.eventQueue.count())).toBe(0)
    // Refused means not queued: no journal for the next boot to replay
    // alongside the caller's retry.
    expect(Object.keys(localStorage).filter((k) => k.startsWith("aquilla:outbox-recovery:"))).toEqual([])
  })

  it("enqueueOutboxEvents keeps a delete with the commit it chains on, in IndexedDB", async () => {
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")
    const del = {
      ...commitEvent, id: "del1", kind: "target.cell.delete", parentId: "tc1", payload: {},
    } as unknown as CqrsRawEvent
    const unrelated = { ...commitEvent, id: "tc-other", cellId: "cell2" }

    await enqueueOutboxEvents([commitEvent, del, unrelated])

    expect((await peekOutboxBatch(10)).map((r) => r.id).sort()).toEqual(["del1", "tc1"])
    expect(currentOfflineStore!.query(offlineTables.eventQueue.select("id"))).toEqual(["tc-other"])
  })

  it("enqueueOutboxEvents sends the batch to IndexedDB when the offline queue refuses it", async () => {
    setActiveOutboxOwner("alice")
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")
    const comment = {
      ...commitEvent, id: "cm1", kind: "comment.create", cellId: undefined, parentId: null,
      payload: { body: "note" },
    } as unknown as CqrsRawEvent
    vi.spyOn(currentOfflineStore!, "commit").mockImplementationOnce(() => {
      throw new Error("store shut down")
    })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    let notifications = 0
    const unsub = subscribeToOutbox(() => { notifications++ })
    try {
      await enqueueOutboxEvents([comment, commitEvent])
    } finally {
      unsub()
      warn.mockRestore()
    }

    expect((await peekOutboxBatch(10)).map((r) => r.id).sort()).toEqual(["cm1", "tc1"])
    expect(currentOfflineStore!.query(offlineTables.eventQueue.count())).toBe(0)
    expect(notifications).toBe(1)
    expect(Object.keys(localStorage).filter((k) => k.startsWith("aquilla:outbox-recovery:"))).toEqual([])
  })

  // LiveStore catches a commit's own failure and shuts the store down instead
  // of throwing, so these use a real one: a payload the materializer can't
  // serialize to JSON.
  const unmaterializable = { ...commitEvent, id: "tc-bad", payload: { value: "x", size: BigInt(1) } } as unknown as CqrsRawEvent

  it("enqueueOutboxEvent sends an edit to IndexedDB when its offline commit silently fails", async () => {
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      await enqueueOutboxEvent(unmaterializable)
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }

    expect((await peekOutboxBatch(10)).map((r) => r.id)).toEqual(["tc-bad"])
  })

  it("enqueueOutboxEvents sends the batch to IndexedDB when its offline commit silently fails", async () => {
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")
    const other = { ...commitEvent, id: "tc-other", cellId: "cell2" }
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      await enqueueOutboxEvents([other, unmaterializable])
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }

    expect((await peekOutboxBatch(10)).map((r) => r.id).sort()).toEqual(["tc-bad", "tc-other"])
  })

  it("queues in IndexedDB, single and batch, once the offline store has shut down", async () => {
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")
    await currentOfflineStore!.shutdownPromise()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      await enqueueOutboxEvent(commitEvent)
      await enqueueOutboxEvents([{ ...commitEvent, id: "tc2", cellId: "cell2" }])
    } finally {
      warn.mockRestore()
    }

    expect((await peekOutboxBatch(10)).map((r) => r.id).sort()).toEqual(["tc1", "tc2"])
  })

  it("enqueueOutboxEvents' rollback leaves a record that was queued before it", async () => {
    const comment = (id: string) => ({
      ...commitEvent, id, kind: "comment.create", cellId: undefined, parentId: null,
      payload: { body: "note" },
    }) as unknown as CqrsRawEvent
    await enqueueOutboxEvent(comment("cm-old"))
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")
    vi.spyOn(currentOfflineStore!, "commit").mockImplementationOnce(() => {
      throw new Error("store shut down")
    })
    // The first outbox write (the IndexedDB part) lands; the fallback fails.
    let outboxWrites = 0
    const original = IDBDatabase.prototype.transaction
    const transaction = vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (
      this: IDBDatabase, ...args: Parameters<IDBDatabase["transaction"]>
    ) {
      if (this.name === "aquilla-cqrs-outbox" && args[1] === "readwrite" && ++outboxWrites === 2) {
        throw new Error("fallback write failed")
      }
      return original.apply(this, args)
    })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      await expect(enqueueOutboxEvents([comment("cm-old"), comment("cm-new"), commitEvent]))
        .rejects.toThrow(/fallback write failed/)
    } finally {
      transaction.mockRestore()
      warn.mockRestore()
    }

    expect((await peekOutboxBatch(10)).map((r) => r.id)).toEqual(["cm-old"])
  })

  it("a routed row round-trips into the exact OutboxRawEvent shape sync-adapter.ts's toRawEvent() expects", async () => {
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")

    await enqueueOutboxEvent(commitEvent)

    // Same query pattern sync-adapter.ts's flushQueue() uses.
    const row = currentOfflineStore!.query(
      offlineTables.eventQueue.select().where({ id: "tc1" }).first(),
    )
    expect(row).toBeTruthy()
    expect(row!.status).toBe("pending")

    // Mirrors sync-adapter.ts's private toRawEvent() exactly (fileId/cellId
    // null -> undefined, clientTs Date -> epoch ms) — proves the row this
    // module writes round-trips into a wire-valid OutboxRawEvent.
    const rebuilt = {
      id: row!.id,
      schemaVersion: row!.schemaVersion,
      kind: row!.kind,
      projectId: row!.projectId,
      fileId: row!.fileId ?? undefined,
      cellId: row!.cellId ?? undefined,
      parentId: row!.parentId,
      author: row!.author,
      payload: row!.payload,
      clientTs: row!.clientTs.getTime(),
    }
    expect(rebuilt).toEqual({
      id: "tc1",
      schemaVersion: CQRS_SCHEMA_VERSION,
      kind: "target.cell.commit",
      projectId: "proj1",
      fileId: "file1",
      cellId: "cell1",
      parentId: "parent1",
      author: "dev@local.test",
      payload: { value: "hola" },
      clientTs: 12345,
    })
  })

  const comment = (id: string) => ({
    ...commitEvent, id, kind: "comment.create", cellId: undefined, parentId: null,
    payload: { body: "note" },
  }) as unknown as CqrsRawEvent
  const queuedIds = () => [...currentOfflineStore!.query(offlineTables.eventQueue.select("id"))].sort()
  const journalLeft = () => Object.keys(localStorage).filter((k) => k.startsWith("aquilla:outbox-recovery:"))

  it("doesn't replay its own in-flight batch when that batch opens the outbox", async () => {
    localStorage.clear()
    setActiveOutboxOwner("alice")
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")

    // Nothing has opened the outbox yet; this batch's own write does.
    await enqueueOutboxEvents([comment("cm1"), commitEvent])

    expect((await peekOutboxBatch(10)).map((r) => r.id)).toEqual(["cm1"])
    expect(queuedIds()).toEqual(["tc1"])
    expect(journalLeft()).toEqual([])
  })

  it("keeps an edit in IndexedDB when the edit it chains on is still waiting there", async () => {
    setTauriRuntime(true)
    // The project wasn't offline-ready for the first edit.
    await enqueueOutboxEvent({ ...commitEvent, id: "first", parentId: null })
    markProjectOfflineReady("proj1")

    await enqueueOutboxEvent({ ...commitEvent, id: "second", parentId: "first" })
    await enqueueOutboxEvents([{ ...commitEvent, id: "third", parentId: "second" }])
    await enqueueOutboxEvent({ ...commitEvent, id: "elsewhere", cellId: "cell2", parentId: "server-head" })

    expect((await peekOutboxBatch(10)).map((r) => r.id)).toEqual(["first", "second", "third"])
    expect(queuedIds()).toEqual(["elsewhere"])
  })

  it("routes a recovered batch through the offline queue on desktop", async () => {
    localStorage.clear()
    const rec = (event: CqrsRawEvent) => ({
      id: event.id, event, ownerKey: "alice", enqueuedAt: 1,
      attempts: 0, lastAttemptAt: null, lastError: null, status: "pending" as const,
    })
    journalBatch([rec(comment("cm1")), rec(commitEvent)])
    // A journal from another account waits in IndexedDB under its owner.
    journalBatch([{ ...rec({ ...commitEvent, id: "tc-bob" }), ownerKey: "bob" }])
    await resetOutboxConnectionForTests() // the next launch
    setActiveOutboxOwner("alice")
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")

    await peekOutboxBatch(10) // opens the outbox, starting recovery
    await vi.waitFor(() => expect(journalLeft()).toEqual([]))

    expect((await peekOutboxBatch(10)).map((r) => r.id)).toEqual(["cm1"])
    expect(queuedIds()).toEqual(["tc1"])
    setActiveOutboxOwner("bob")
    expect((await peekOutboxBatch(10)).map((r) => r.id)).toEqual(["tc-bob"])
  })

  it("holds readers until desktop crash recovery lands, even while the offline store boots", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      localStorage.clear()
      journalTargetCommit({
        id: commitEvent.id, event: commitEvent, ownerKey: "alice", enqueuedAt: 1,
        attempts: 0, lastAttemptAt: null, lastError: null, status: "pending",
      })
      await resetOutboxConnectionForTests() // the next launch
      setActiveOutboxOwner("alice")
      setTauriRuntime(true)
      markProjectOfflineReady("proj1")
      getOfflineStoreMock.mockReturnValueOnce(new Promise<never>(() => {}))

      // The first read (an editor's pending overlay) must already see the
      // recovered edit, or the next commit would chain on the server head.
      let firstRead: OutboxRecord[] | undefined
      void peekOutboxBatch(10).then((rows) => { firstRead = rows })
      // Recovery sets its boot timeout only once IDB has opened.
      for (let i = 0; i < 50 && !firstRead; i++) await vi.advanceTimersByTimeAsync(1_000)
      expect(firstRead?.map((r) => r.id)).toEqual(["tc1"])
      expect(journalLeft()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it("holds back IndexedDB records that depend on an edit still in the offline queue", async () => {
    setActiveOutboxOwner("alice")
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")
    await enqueueOutboxEvent(commitEvent) // queued offline
    expect(queuedIds()).toEqual(["tc1"])
    // Landed in IndexedDB anyway (a recovery whose routing timed out): a
    // commit chained on tc1, and a validate of that commit.
    setTauriRuntime(false)
    const child = { ...commitEvent, id: "tc2", parentId: "tc1" } as CqrsRawEvent
    const validate = {
      ...commitEvent, id: "v2", kind: "cell.validate", parentId: null, payload: { editEventId: "tc2" },
    } as unknown as CqrsRawEvent
    await enqueueOutboxEvents([child, validate])
    setTauriRuntime(true)

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body)) as { events: { id: string }[] }
      return new Response(JSON.stringify({ accepted: sent.events.map(({ id }) => ({ id })), rejected: [] }), { status: 200 })
    })
    const flush = () => flushOutboxBatch({
      getTokenForFile: async () => ({ token: "tok", status: 200 }),
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    await flush()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await outboxPendingCount()).toBe(2)

    // The offline queue sends tc1 (here: it leaves the waiting statuses).
    currentOfflineStore!.commit(offlineEvents.eventQueueStatusSet({ id: "tc1", status: "failed" }))
    await flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await outboxPendingCount()).toBe(0)
  })

  it("keeps the flusher off a batch's records until its offline commit settles", async () => {
    setTauriRuntime(true)
    markProjectOfflineReady("proj1")
    let midway: Promise<string[]> | undefined
    vi.spyOn(currentOfflineStore!, "commit").mockImplementationOnce(() => {
      // The IndexedDB part has landed; the batch can still be undone.
      midway = peekPendingOutboxBatch(10).then((rows) => rows.map((r) => r.id))
      throw new Error("store shut down")
    })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      await enqueueOutboxEvents([comment("cm1"), { ...commitEvent, id: "tc-held", cellId: "cell9", parentId: null }])
    } finally {
      warn.mockRestore()
    }

    expect(await midway).toEqual([])
    expect((await peekPendingOutboxBatch(10)).map((r) => r.id).sort()).toEqual(["cm1", "tc-held"])
  })

})

describe("cqrs outbox — notification hold (AQU-2654)", () => {
  const sample: CqrsRawEvent<"target.cell.commit"> = {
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

  beforeEach(async () => {
    localStorage.clear()
    await resetOutboxConnectionForTests()
    await new Promise<void>((resolve, reject) => {
      const d = indexedDB.deleteDatabase("aquilla-cqrs-outbox")
      d.onblocked = () => resolve()
      d.onsuccess = () => resolve()
      d.onerror = () => reject(d.error)
    })
  })

  // AQU-2654. WHY: an edit that validates itself queues two events a few
  // milliseconds apart, and every subscriber re-read the outbox and re-rendered
  // for the state in between.
  it("holdOutboxNotifications: events queued while held are announced once, on release", async () => {
    const listener = vi.fn()
    const unsubscribe = subscribeToOutbox(listener)
    try {
      const release = holdOutboxNotifications()
      await enqueueOutboxEvent(sample)
      await enqueueOutboxEvent({ ...sample, id: "e2" })
      // Held: nobody was told — but both are durably queued already.
      expect(listener).not.toHaveBeenCalled()
      expect((await peekPendingOutboxBatch(10)).map((r) => r.id)).toEqual(["e1", "e2"])
      release()
      expect(listener).toHaveBeenCalledTimes(1)
      // Idempotent, and nothing is announced when nothing changed while held.
      release()
      holdOutboxNotifications()()
      expect(listener).toHaveBeenCalledTimes(1)
      await enqueueOutboxEvent({ ...sample, id: "e3" })
      expect(listener).toHaveBeenCalledTimes(2)
    } finally {
      unsubscribe()
    }
  })

  it("holdOutboxNotifications: a hold nobody releases gives way on its own", () => {
    vi.useFakeTimers()
    const listener = vi.fn()
    const unsubscribe = subscribeToOutbox(listener)
    try {
      holdOutboxNotifications()
      setActiveOutboxOwner("someone-else") // notifies synchronously
      expect(listener).not.toHaveBeenCalled()
      vi.advanceTimersByTime(2_000)
      expect(listener).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
      unsubscribe()
    }
  })
})

// AQU-2932. WHY: every tab of a browser shares this outbox, and only the tab
// holding the flush lock sends it. A tab that queued three edits went on
// showing "Queued 3" after the other tab had sent them, and the lock holder
// did not hear that the edits had arrived.
describe("cqrs outbox — changes made in another tab (AQU-2932)", () => {
  const sample: CqrsRawEvent<"target.cell.commit"> = {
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

  beforeEach(async () => {
    localStorage.clear()
    await resetOutboxConnectionForTests()
    await new Promise<void>((resolve, reject) => {
      const d = indexedDB.deleteDatabase("aquilla-cqrs-outbox")
      d.onblocked = () => resolve()
      d.onsuccess = () => resolve()
      d.onerror = () => reject(d.error)
    })
  })

  it("tells this tab's subscribers when another tab queues a record, and when it sends one", async () => {
    // A second copy of the module on the same IndexedDB: what another tab is.
    vi.resetModules()
    const otherTab = await import("./outbox")
    // Both tabs are signed in as the same person.
    setActiveOutboxOwner("translator")
    otherTab.setActiveOutboxOwner("translator")
    const heard = vi.fn()
    const unsubscribe = subscribeToOutbox(heard)
    try {
      await otherTab.enqueueOutboxEvent(sample)
      await vi.waitFor(() => expect(heard).toHaveBeenCalled(), { timeout: STALL_WATCHDOG_MS })
      expect(await readOutboxCounts()).toEqual({ count: 1, failed: 0 })

      heard.mockClear()
      await otherTab.removeOutboxEvents([sample.id])
      await vi.waitFor(() => expect(heard).toHaveBeenCalled(), { timeout: STALL_WATCHDOG_MS })
      expect(await readOutboxCounts()).toEqual({ count: 0, failed: 0 })
    } finally {
      unsubscribe()
      await otherTab.resetOutboxConnectionForTests()
    }
  })
})
