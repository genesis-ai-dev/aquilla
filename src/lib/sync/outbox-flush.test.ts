import { ELEVATION_HOLD_REASON } from "./outbox-types"
/**
 * Unit tests for outbox-flush.ts
 *
 * Tests flushOutboxBatch with a mocked fetch (injected via FlushDeps.fetchImpl)
 * and a real IDB-backed outbox (fake-indexeddb/auto via src/test-setup.ts).
 *
 * Key scenarios:
 *   - Empty outbox / no token: does not call fetch
 *   - Happy path: all events accepted, removed from outbox
 *   - Partial accept: permanent validation rejects are dropped from outbox
 *   - Network throw / non-2xx: networkError=true, outbox unchanged
 *   - Auth failures stay in outbox so a fresh token / restored role can retry
 *   - Per-file batching: only oldest-file events are sent per call
 *   - Records without fileId: dropped from outbox
 *   - Body parse failure: treated as network error
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import {
  flushOutboxBatch,
  flushOutboxUntilSettled,
  OUTBOX_BATCH_FLUSH_LOCK,
  releaseElevationHolds,
  subscribeStaleSiblings,
  subscribeAppliedEvents,
} from "./outbox-flush"
import { FakeLocks, FLUSH_LOCK } from "./offline-gate/harness"
import { createFlushAppliedTracker } from "./flush-applied"
import { createLiveApplier } from "./live-apply"
import { CellStore } from "@/hooks/useActiveCellStore"
import type { CellRow } from "./cells-read-types"
import {
  enqueueOutboxEvent,
  enqueueOutboxEvents,
  outboxPendingCount,
  readOutboxCounts,
  peekOutboxBatch,
  peekPendingOutboxBatch,
  removeOutboxEvents,
  resetOutboxConnectionForTests,
  setActiveOutboxOwner,
  OUTBOX_MAX_ATTEMPTS,
} from "./outbox"
import { forgetStallRescueForTests, markRescuedFromOfflineQueue } from "./offline-stall-rescue"
import { __resetLeaderStalledForTests, setLeaderStalled } from "@/lib/offline/leader-watchdog"
import type { CqrsRawEvent } from "./outbox-types"
import { CQRS_SCHEMA_VERSION } from "./outbox-types"

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let _eventSeq = 0

function makeEvent(
  id: string,
  fileId?: string,
  overrides: Partial<CqrsRawEvent<"target.cell.commit">> = {},
): CqrsRawEvent<"target.cell.commit"> {
  return {
    id,
    schemaVersion: CQRS_SCHEMA_VERSION,
    kind: "target.cell.commit",
    projectId: "proj",
    fileId,
    cellId: "cell-1",
    author: "tester",
    payload: { value: "v", valueHtml: "<p>v</p>" },
    clientTs: ++_eventSeq,
    ...overrides,
  }
}

function jsonResponse(body: object, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

import type { TokenMintResult } from "./outbox-flush"
import { STALL_WATCHDOG_MS } from "@/test-utils/timeouts"

const TOKEN_FN = async (): Promise<TokenMintResult> => ({ token: "tok", status: 200 })
const NULL_TOKEN_FN = async (): Promise<TokenMintResult> => ({ token: null, status: null })
const MINT_403_FN = async (): Promise<TokenMintResult> => ({ token: null, status: 403 })
const MINT_401_FN = async (): Promise<TokenMintResult> => ({ token: null, status: 401 })

async function resetIdb(): Promise<void> {
  await resetOutboxConnectionForTests()
  await new Promise<void>((resolve, reject) => {
    const d = indexedDB.deleteDatabase("aquilla-cqrs-outbox")
    d.onblocked = () => resolve()
    d.onsuccess = () => resolve()
    d.onerror = () => reject(d.error)
  })
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("flushOutboxBatch", () => {
  beforeEach(async () => {
    _eventSeq = 0
    await resetIdb()
  })

  // -- Empty outbox ----------------------------------------------------------

  it("returns { posted:0, accepted:0, networkError:false } and does not call fetch when outbox is empty", async () => {
    const fetchMock = vi.fn()
    const result = await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    expect(result).toMatchObject({ posted: 0, accepted: 0, networkError: false })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  // -- No-token path ---------------------------------------------------------

  it("returns { posted:0, accepted:0, networkError:false } and does not call fetch when token is null", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    const fetchMock = vi.fn()
    const result = await flushOutboxBatch({
      getTokenForFile: NULL_TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    expect(result).toMatchObject({ posted: 0, accepted: 0, networkError: false })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("does not send a captured account's rows when the owner changes during token minting", async () => {
    setActiveOutboxOwner("alice")
    await enqueueOutboxEvent(makeEvent("alice-event", "f1"))
    let resolveMint!: (result: TokenMintResult) => void
    const mint = vi.fn(() => new Promise<TokenMintResult>((resolve) => { resolveMint = resolve }))
    const fetchMock = vi.fn()

    const flushing = flushOutboxBatch({
      getTokenForFile: mint,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    await vi.waitFor(() => expect(mint).toHaveBeenCalledOnce(), { timeout: STALL_WATCHDOG_MS })
    setActiveOutboxOwner("bob")
    resolveMint({ token: "alice-token", status: 200 })

    await expect(flushing).resolves.toMatchObject({ posted: 0, accepted: 0 })
    expect(fetchMock).not.toHaveBeenCalled()
    setActiveOutboxOwner("alice")
    expect(await outboxPendingCount()).toBe(1)
  })

  it("drains an inactive owner's rows with only that owner's credential", async () => {
    setActiveOutboxOwner("alice")
    await enqueueOutboxEvent(makeEvent("alice-event", "f1", { author: "alice" }))
    setActiveOutboxOwner("bob")
    await enqueueOutboxEvent(makeEvent("bob-event", "f1", { author: "bob" }))
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ accepted: [{ id: "alice-event" }], rejected: [] }),
    )

    const result = await flushOutboxBatch({
      getTokenForFile: async () => ({ token: "alice-sync-token", status: 200 }),
      ownerScope: {
        ownerKey: "alice",
        isSessionCurrent: async () => true,
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(result).toMatchObject({ posted: 1, accepted: 1 })
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer alice-sync-token")
    expect(JSON.parse(init.body as string).events.map((event: CqrsRawEvent) => event.id)).toEqual(["alice-event"])
    expect((await peekPendingOutboxBatch(10)).map((record) => record.id)).toEqual(["bob-event"])
    expect(await outboxPendingCount({ ownerKey: "alice" })).toBe(0)
  })

  it("cancels an inactive send when its exact stored JWT changes during minting", async () => {
    setActiveOutboxOwner("alice")
    await enqueueOutboxEvent(makeEvent("alice-event", "f1"))
    setActiveOutboxOwner("bob")
    let currentJwt = "alice-jwt-1"
    let resolveMint!: (result: TokenMintResult) => void
    const mint = vi.fn(() => new Promise<TokenMintResult>((resolve) => { resolveMint = resolve }))
    const fetchMock = vi.fn()

    const flushing = flushOutboxBatch({
      getTokenForFile: mint,
      ownerScope: {
        ownerKey: "alice",
        isSessionCurrent: async () => currentJwt === "alice-jwt-1",
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    await vi.waitFor(() => expect(mint).toHaveBeenCalledOnce(), { timeout: STALL_WATCHDOG_MS })
    currentJwt = "alice-jwt-2"
    resolveMint({ token: "token-from-jwt-1", status: 200 })

    await expect(flushing).resolves.toMatchObject({ posted: 0, accepted: 0 })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await outboxPendingCount({ ownerKey: "alice" })).toBe(1)
  })

  it("does not remove a different owner's replacement row from a stale server acknowledgement", async () => {
    setActiveOutboxOwner("alice")
    await enqueueOutboxEvent(makeEvent("shared-id", "f1", { author: "alice" }))
    const fetchMock = vi.fn(async () => {
      setActiveOutboxOwner("bob")
      // An enqueue never overwrites a queued id, so the replacement lands
      // only after alice's row has gone (here, removed under her scope).
      await removeOutboxEvents(["shared-id"], { ownerKey: "alice" })
      await enqueueOutboxEvent(makeEvent("shared-id", "f1", { author: "bob" }))
      return jsonResponse({ accepted: [{ id: "shared-id" }], rejected: [] })
    })

    await flushOutboxBatch({
      getTokenForFile: async () => ({ token: "alice-sync-token", status: 200 }),
      ownerScope: {
        ownerKey: "alice",
        isSessionCurrent: async () => true,
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect((await peekPendingOutboxBatch(10)).map((record) => ({
      id: record.id,
      author: record.event.author,
    }))).toEqual([{ id: "shared-id", author: "bob" }])
  })

  // -- Happy path ------------------------------------------------------------

  it("POSTs 3 events with bearer auth; removes all from outbox on full accept", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    await enqueueOutboxEvent(makeEvent("e2", "f1"))
    await enqueueOutboxEvent(makeEvent("e3", "f1"))

    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ accepted: [{ id: "e1" }, { id: "e2" }, { id: "e3" }], rejected: [] }),
    )
    const result = await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(String(url)).toContain("/events")
    expect(init.method).toBe("POST")
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer tok")

    const bodyEvents = JSON.parse(init.body as string).events as CqrsRawEvent[]
    expect(bodyEvents).toHaveLength(3)

    expect(result).toMatchObject({ posted: 3, accepted: 3, networkError: false })
    expect(await outboxPendingCount()).toBe(0)
  })

  // -- Own-write landing from the response ----------------------------------

  describe("applied[] frames on the POST response", () => {
    const targetRow: CellRow = {
      cellId: "cell-1", side: "target", value: "v", valueHtml: "<p>v</p>", type: null,
      canonicalRef: null, anchorCellId: null, eventId: "e1", sourceEventId: null,
      lastEditor: "tester", lastEditAt: 5, validated: false, wordCount: 1,
    }
    const appliedFrame = {
      t: "event.applied", id: "e1", kind: "target.cell.commit", project: "proj",
      file: "f1", cell: "cell-1", by: "tester", serverSeq: 42, rows: [targetRow],
    }

    it("parses applied[] and hands the frames to onApplied AND tab-wide subscribers", async () => {
      await enqueueOutboxEvent(makeEvent("e1", "f1"))
      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse({ accepted: [{ id: "e1" }], rejected: [], applied: [appliedFrame] }),
      )
      const onApplied = vi.fn()
      const listener = vi.fn()
      const unsub = subscribeAppliedEvents(listener)
      try {
        await flushOutboxBatch({
          getTokenForFile: TOKEN_FN,
          fetchImpl: fetchMock as unknown as typeof fetch,
          onApplied,
        })
      } finally {
        unsub()
      }
      expect(onApplied).toHaveBeenCalledTimes(1)
      expect(listener).toHaveBeenCalledTimes(1)
      const frames = listener.mock.calls[0][0]
      expect(frames).toHaveLength(1)
      expect(frames[0]).toMatchObject({ id: "e1", cell: "cell-1", serverSeq: 42 })
      expect(frames[0].rows).toEqual([targetRow])
    })

    it("drops malformed rows (keeps the frame) and skips frames without id/kind/project", async () => {
      await enqueueOutboxEvent(makeEvent("e1", "f1"))
      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse({
          accepted: [{ id: "e1" }],
          rejected: [],
          applied: [{ ...appliedFrame, rows: [{ nope: true }] }, { t: "event.applied" }],
        }),
      )
      const onApplied = vi.fn()
      await flushOutboxBatch({ getTokenForFile: TOKEN_FN, fetchImpl: fetchMock as unknown as typeof fetch, onApplied })
      const frames = onApplied.mock.calls[0][0]
      expect(frames).toHaveLength(1)
      expect("rows" in frames[0]).toBe(false)
    })

    it("a commit costs exactly ONE request: the POST lands the head, no confirming GET is needed", async () => {
      // The full client path a committing handler takes: flush → applied[]
      // → liveApplier lands rows in the store → confirm() says no refetch.
      await enqueueOutboxEvent(makeEvent("e1", "f1"))
      const store = new CellStore()
      store.setRuntime({ projectId: "proj", fileId: "f1", username: "tester", requiredValidations: 1, auditStats: new Map() })
      store.replaceRows([{ ...targetRow, value: "old", eventId: "e0" }], { full: true })
      const revalidateCell = vi.fn()
      const applyCommittedCellStats = vi.fn().mockReturnValue(true)
      const tracker = createFlushAppliedTracker({
        liveApplier: createLiveApplier({ store, revalidateCell }),
        isActive: (p, f) => p === "proj" && f === "f1",
        applyCommittedCellStats,
      })
      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse({ accepted: [{ id: "e1" }], rejected: [], applied: [appliedFrame] }),
      )
      const unsub = subscribeAppliedEvents((frames) => tracker.onFrames(frames))
      try {
        await flushOutboxBatch({ getTokenForFile: TOKEN_FN, fetchImpl: fetchMock as unknown as typeof fetch })
      } finally {
        unsub()
      }
      // The listener ran before the flush resolved: the head is already in.
      expect(store.getCellView("cell-1")?.targetEventId).toBe("e1")
      expect(tracker.confirm("cell-1", "e1")).toEqual({ refetchCell: false, refetchStats: false })
      expect(revalidateCell).not.toHaveBeenCalled()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(await outboxPendingCount()).toBe(0)
    })

    it("does not surface applied[] for a background account (shouldSurface=false)", async () => {
      await enqueueOutboxEvent(makeEvent("e1", "f1"))
      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse({ accepted: [{ id: "e1" }], rejected: [], applied: [appliedFrame] }),
      )
      const listener = vi.fn()
      const unsub = subscribeAppliedEvents(listener)
      try {
        await flushOutboxBatch({
          getTokenForFile: TOKEN_FN,
          fetchImpl: fetchMock as unknown as typeof fetch,
          ownerScope: { ownerKey: "", isSessionCurrent: async () => true, shouldSurface: () => false },
        })
      } finally {
        unsub()
      }
      expect(listener).not.toHaveBeenCalled()
    })
  })

  // -- Partial accept --------------------------------------------------------

  it("removes accepted events and permanent 400 rejected events", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    await enqueueOutboxEvent(makeEvent("e2", "f1"))
    await enqueueOutboxEvent(makeEvent("e3", "f1"))

    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        accepted: [{ id: "e1" }],
        rejected: [
          { id: "e2", status: 400, reason: "bad payload" },
          { id: "e3", status: 400, reason: "bad payload" },
        ],
      }),
    )
    const result = await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(result).toMatchObject({ posted: 3, accepted: 1, networkError: false })
    expect(await outboxPendingCount()).toBe(0)
  })

  it("keeps a 401 for retry but quarantines a 403 (403 is not fixable by re-auth)", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    await enqueueOutboxEvent(makeEvent("e2", "f1"))
    await enqueueOutboxEvent(makeEvent("e3", "f1"))

    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        accepted: [{ id: "e1" }],
        rejected: [
          { id: "e2", status: 401, reason: "token expired" },
          { id: "e3", status: 403, reason: "role too low for cell.commit" },
        ],
      }),
    )
    const result = await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(result).toMatchObject({ posted: 3, accepted: 1, quarantined: 1, networkError: false })
    // Both rejected records are preserved (no data loss) ...
    expect(await outboxPendingCount()).toBe(2)
    // ... but only the 401 stays retryable; the 403 is quarantined so it can't
    // burn its retry budget or wedge the queue.
    const pending = await peekPendingOutboxBatch(10)
    expect(pending.map((r) => r.id).sort()).toEqual(["e2"])
  })

  // -- AQU-1068: a 403 has to REACH the caller, not just be quarantined --

  it("AQU-1068: calls onForbidden for a 403, with the kind read back off the batch", async () => {
    // The cell-structure gate answers 403 and NOTHING ELSE, while `onRejected`
    // documents itself as deliberately skipping that class. An optimistic
    // insert or removal carries a freshness floor, so no correcting fetch can
    // undo it — without this callback the caller can never learn to roll back,
    // and the row stays wrong until the tab is closed.
    //
    // The reason string below is the live one. It was the tier's refusal until
    // 2026-09-09; the tier is no longer checked at the perimeter, so the 403
    // this path actually sees is the maintainer rule on removing an imported
    // cell (sync-worker authorize.ts).
    // The kind is what the caller reads back to decide whether to roll back,
    // so it has to survive the round trip. `makeEvent` is typed to the commit
    // kind; the cast keeps this leg honest without widening the helper.
    await enqueueOutboxEvent({
      ...makeEvent("e1", "f1"),
      kind: "source.cell.create",
    } as unknown as Parameters<typeof enqueueOutboxEvent>[0])
    const onForbidden = vi.fn()
    const onRejected = vi.fn()
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        accepted: [],
        rejected: [{ id: "e1", status: 403, reason: "removing an imported cell requires maintainer" }],
      }),
    )
    await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onForbidden,
      onRejected,
    })

    expect(onForbidden).toHaveBeenCalledTimes(1)
    expect(onForbidden.mock.calls[0][0]).toEqual([
      expect.objectContaining({
        id: "e1",
        kind: "source.cell.create",
        status: 403,
        reason: "removing an imported cell requires maintainer",
      }),
    ])
    // The existing callback still does NOT see it — that contract is unchanged.
    expect(onRejected).not.toHaveBeenCalled()
  })

  it("AQU-1068: leaves onForbidden alone when nothing was forbidden", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    const onForbidden = vi.fn()
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ accepted: [{ id: "e1" }], rejected: [] }))
    await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onForbidden,
    })
    expect(onForbidden).not.toHaveBeenCalled()
  })

  // -- AQU-633: a 403-refused event is quarantined with its reason preserved --

  it("AQU-633: quarantines a 403-refused event preserving the server reason (for the banner)", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1", { cellId: "cell-42" }))
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        accepted: [],
        rejected: [
          { id: "e1", status: 403, reason: "file 'f1' not in scope for cell.validate" },
        ],
      }),
    )
    const onForbidden = vi.fn()
    const result = await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onForbidden,
    })

    expect(result).toMatchObject({ quarantined: 1 })
    expect(onForbidden).toHaveBeenCalledWith([expect.objectContaining({
      id: "e1",
      status: 403,
      reason: "file 'f1' not in scope for cell.validate",
      cellId: "cell-42",
    })])
    // The quarantined record keeps status "failed" + the server's reason, which
    // is what the workspace banner (useForbiddenOutboxRecords) reads to explain
    // WHY the validate reverted — regardless of which flush path quarantined it.
    const all = await peekOutboxBatch(10)
    const rec = all.find((r) => r.id === "e1")
    expect(rec?.status).toBe("failed")
    expect(rec?.lastError).toMatchObject({
      status: 403,
      reason: "file 'f1' not in scope for cell.validate",
    })
    // ...and it's not in the retryable-pending set.
    const pending = await peekPendingOutboxBatch(10)
    expect(pending.map((r) => r.id)).not.toContain("e1")
  })

  it("quarantines a 403-refused rescued copy while the leader is stalled (the offline queue can't keep it)", async () => {
    // A stalled leader's queue row lives only in page memory: handing the
    // refusal back to it would lose the edit on restart. IndexedDB has to keep
    // it, quarantined, exactly as it would any other 403.
    setLeaderStalled(true)
    markRescuedFromOfflineQueue([{ id: "e1", projectId: "proj" }])
    try {
      await enqueueOutboxEvent(makeEvent("e1", "f1"))
      const onForbidden = vi.fn()
      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse({ accepted: [], rejected: [{ id: "e1", status: 403, reason: "role too low" }] }),
      )
      await flushOutboxBatch({
        getTokenForFile: TOKEN_FN,
        fetchImpl: fetchMock as unknown as typeof fetch,
        onForbidden,
      })

      expect(onForbidden).toHaveBeenCalledWith([expect.objectContaining({ id: "e1", status: 403 })])
      const rec = (await peekOutboxBatch(10)).find((r) => r.id === "e1")
      expect(rec?.status).toBe("failed")
    } finally {
      __resetLeaderStalledForTests()
      forgetStallRescueForTests()
    }
  })

  it("doesn't report a refused rescued copy as dropped when it's handed back to the offline queue", async () => {
    // Healthy leader: the offline queue keeps it as refused (Retry/Discard),
    // so IndexedDB's "rejected and removed" report would be wrong.
    markRescuedFromOfflineQueue([{ id: "e1", projectId: "proj" }])
    try {
      await enqueueOutboxEvent(makeEvent("e1", "f1"))
      await enqueueOutboxEvent(makeEvent("e2", "f1"))
      const onRejected = vi.fn()
      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse({
          accepted: [],
          rejected: [
            { id: "e1", status: 422, reason: "bad payload" },
            { id: "e2", status: 422, reason: "bad payload" },
          ],
        }),
      )
      await flushOutboxBatch({
        getTokenForFile: TOKEN_FN,
        fetchImpl: fetchMock as unknown as typeof fetch,
        onRejected,
      })

      // e2 is an ordinary record and still reported; e1 isn't.
      expect(onRejected).toHaveBeenCalledTimes(1)
      expect(onRejected.mock.calls[0][0]).toEqual([expect.objectContaining({ id: "e2" })])
      expect((await peekOutboxBatch(10)).map((r) => r.id)).toEqual([])
    } finally {
      forgetStallRescueForTests()
    }
  })

  // -- Token-mint failures (head-of-line wedge regression) -------------------

  it("quarantines the batch and does NOT call fetch when the token mint returns 403", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    await enqueueOutboxEvent(makeEvent("e2", "f1"))
    const fetchMock = vi.fn()
    const onForbidden = vi.fn()
    const result = await flushOutboxBatch({
      getTokenForFile: MINT_403_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onForbidden,
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(result).toMatchObject({ quarantined: 2, authError: false })
    expect(onForbidden).toHaveBeenCalledWith([
      expect.objectContaining({ id: "e1", status: 403 }),
      expect.objectContaining({ id: "e2", status: 403 }),
    ])
    // Records preserved (no data loss) but no longer pending → flusher advances.
    expect(await peekPendingOutboxBatch(10)).toHaveLength(0)
    expect(await outboxPendingCount()).toBe(2)
  })

  it("keeps records retryable (no attempt burn, still pending) when the token mint returns 401", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    const fetchMock = vi.fn()
    const result = await flushOutboxBatch({
      getTokenForFile: MINT_401_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(result).toMatchObject({ authError: true, quarantined: 0 })
    const pending = await peekPendingOutboxBatch(10)
    expect(pending.map((r) => r.id)).toEqual(["e1"])
    // Error surfaced for the inspector, but attempts NOT bumped (so a recoverable
    // 401 never hits the failed cap and stops auto-draining after re-auth).
    expect(pending[0].attempts).toBe(0)
    expect(pending[0].lastError).toMatchObject({ status: 401 })
  })

  it("a 403-mint file does not block events for a different file/project (no head-of-line wedge)", async () => {
    // e1 belongs to a project we can't mint for; e2 to one we can.
    await enqueueOutboxEvent(makeEvent("e1", "fA", { projectId: "projA" }))
    await enqueueOutboxEvent(makeEvent("e2", "fB", { projectId: "projB" }))
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ accepted: [{ id: "e2" }], rejected: [] }),
    )
    // Mint succeeds only for projB; projA mint is a hard 403.
    const getTokenForFile = async (projectId: string): Promise<TokenMintResult> =>
      projectId === "projB" ? { token: "tok", status: 200 } : { token: null, status: 403 }

    // Cycle 1: oldest is e1/projA → quarantined, queue advances (no fetch).
    const r1 = await flushOutboxBatch({ getTokenForFile, fetchImpl: fetchMock as unknown as typeof fetch })
    expect(r1).toMatchObject({ quarantined: 1 })
    expect(fetchMock).not.toHaveBeenCalled()

    // Cycle 2: e2/projB is now the oldest pending → mints and posts successfully.
    const r2 = await flushOutboxBatch({ getTokenForFile, fetchImpl: fetchMock as unknown as typeof fetch })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(r2).toMatchObject({ accepted: 1 })
    // e2 drained; only the quarantined e1 remains (preserved, not pending).
    expect(await peekPendingOutboxBatch(10)).toHaveLength(0)
    const all = await peekOutboxBatch(10)
    expect(all.map((r) => r.id)).toEqual(["e1"])
  })

  // -- Network throw ---------------------------------------------------------

  it("returns networkError:true and leaves outbox unchanged when fetch throws", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    await enqueueOutboxEvent(makeEvent("e2", "f1"))
    await enqueueOutboxEvent(makeEvent("e3", "f1"))

    const fetchMock = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"))
    const result = await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(result).toMatchObject({ posted: 3, accepted: 0, networkError: true })
    expect(await outboxPendingCount()).toBe(3)
  })

  // -- Non-2xx response ------------------------------------------------------

  it("returns networkError:true and leaves outbox unchanged on 500 response", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    await enqueueOutboxEvent(makeEvent("e2", "f1"))
    await enqueueOutboxEvent(makeEvent("e3", "f1"))

    const fetchMock = vi.fn().mockResolvedValue(new Response("Internal Server Error", { status: 500 }))
    const result = await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(result).toMatchObject({ posted: 3, accepted: 0, networkError: true })
    expect(await outboxPendingCount()).toBe(3)
  })

  // -- Auth failure ----------------------------------------------------------

  it(
    "fetch returns 401 → networkError:true and events stay in outbox for retry",
    async () => {
      await enqueueOutboxEvent(makeEvent("e1", "f1"))

      const fetchMock = vi.fn().mockResolvedValue(new Response("Unauthorized", { status: 401 }))
      const result = await flushOutboxBatch({
        getTokenForFile: TOKEN_FN,
        fetchImpl: fetchMock as unknown as typeof fetch,
      })

      // Matches transient network error behavior — same as 500 or fetch throw
      expect(result.networkError).toBe(true)
      expect(result.accepted).toBe(0)
      expect(await outboxPendingCount()).toBe(1)
    },
  )

  // -- Per-file batching -----------------------------------------------------

  it("groups oldest-file-first: only f1 events are posted when f1 events are older than f2 events", async () => {
    // Enqueue in alternating order — f1 first so it is the "oldest file"
    await enqueueOutboxEvent(makeEvent("f1-e1", "f1"))
    await enqueueOutboxEvent(makeEvent("f2-e1", "f2"))
    await enqueueOutboxEvent(makeEvent("f1-e2", "f1"))
    await enqueueOutboxEvent(makeEvent("f2-e2", "f2"))
    await enqueueOutboxEvent(makeEvent("f1-e3", "f1"))

    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        accepted: [{ id: "f1-e1" }, { id: "f1-e2" }, { id: "f1-e3" }],
        rejected: [],
      }),
    )
    const result = await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const bodyEvents = JSON.parse(
      (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string,
    ).events as CqrsRawEvent[]
    // Only f1 events should be in the request body
    expect(bodyEvents.map((e) => e.fileId)).toEqual(["f1", "f1", "f1"])

    expect(result).toMatchObject({ posted: 3, accepted: 3, networkError: false })
    // f2 events must still be in the outbox
    expect(await outboxPendingCount()).toBe(2)
  })

  // -- Parents before children ---------------------------------------------

  describe("a device clock that ran backwards", () => {
    afterEach(() => vi.restoreAllMocks())

    const enqueueAt = async (at: number, event: CqrsRawEvent) => {
      const now = vi.spyOn(Date, "now").mockReturnValue(at)
      await enqueueOutboxEvent(event)
      now.mockRestore()
    }
    const postedIds = (fetchMock: ReturnType<typeof vi.fn>) =>
      (JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string).events as CqrsRawEvent[])
        .map((e) => e.id)

    it("still sends a parent before the child stamped older than it", async () => {
      await enqueueAt(2_000, makeEvent("parent", "f1", { parentId: "head" }))
      await enqueueAt(1_000, makeEvent("child", "f1", { parentId: "parent" }))
      await enqueueAt(1_500, makeEvent("other", "f1", { cellId: "cell-2", parentId: "head-2" }))
      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse({ accepted: [{ id: "parent" }, { id: "child" }, { id: "other" }], rejected: [] }),
      )
      await flushOutboxBatch({ getTokenForFile: TOKEN_FN, fetchImpl: fetchMock as unknown as typeof fetch })
      expect(postedIds(fetchMock)).toEqual(["parent", "child", "other"])
    })

    it("pulls in a parent that sits outside the oldest-first window", async () => {
      await enqueueAt(1, makeEvent("child", "f1", { parentId: "parent" }))
      for (let i = 0; i < 200; i++) {
        await enqueueAt(10 + i, makeEvent(`filler-${i}`, "f2", { cellId: `c${i}`, parentId: null }))
      }
      await enqueueAt(10_000, makeEvent("parent", "f1", { parentId: "head" }))
      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse({ accepted: [{ id: "parent" }, { id: "child" }], rejected: [] }),
      )
      await flushOutboxBatch({ getTokenForFile: TOKEN_FN, fetchImpl: fetchMock as unknown as typeof fetch })
      expect(postedIds(fetchMock)).toEqual(["parent", "child"])
    })

    it("sends a child whose parent is no longer waiting, as before", async () => {
      await enqueueAt(1_000, makeEvent("child", "f1", { parentId: "already-sent" }))
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ accepted: [{ id: "child" }], rejected: [] }))
      await flushOutboxBatch({ getTokenForFile: TOKEN_FN, fetchImpl: fetchMock as unknown as typeof fetch })
      expect(postedIds(fetchMock)).toEqual(["child"])
    })
  })

  // -- Starvation: document current "oldest file wins" behavior --------------

  it(
    "STARVATION NOTE (DOCUMENTING current behavior): " +
      "each flush call sends only the oldest file's events; " +
      "if f1 is always older than f2, f2 will starve until f1 is drained",
    async () => {
      // This test locks in the "oldest file wins per call" semantics so a future
      // refactor (e.g. round-robin) can't silently change them without failing here.
      //
      // The outbox sorts by enqueuedAt. We enqueue f1 first, then f2 separately
      // to ensure different timestamps (even on fast hardware where Date.now()
      // might return the same ms, the sequential async enqueue guarantees f1's
      // enqueuedAt <= f2's enqueuedAt, and the IDB index preserves insertion order
      // for equal keys — so f1 remains "oldest").
      // Enqueue with explicit different enqueuedAt values by overriding via IDB directly
      // is not possible here, so we rely on insertion order for equal-key cursors.
      // Giving the events unique IDs that sort before "f2" ensures f1 is always first.
      await enqueueOutboxEvent(makeEvent("starvation-a-f1", "f1"))
      await enqueueOutboxEvent(makeEvent("starvation-b-f2", "f2"))

      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse({ accepted: [{ id: "starvation-a-f1" }], rejected: [] }),
      )
      await flushOutboxBatch({
        getTokenForFile: TOKEN_FN,
        fetchImpl: fetchMock as unknown as typeof fetch,
      })

      // Only "f1" was flushed this round — f2 is still waiting
      const remaining = await outboxPendingCount()
      expect(remaining).toBe(1)

      const bodyEvents = JSON.parse(
        (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string,
      ).events as CqrsRawEvent[]
      // All events in the POST body must be from f1
      expect(bodyEvents.every((e) => e.fileId === "f1")).toBe(true)
    },
  )

  // -- Records without fileId ------------------------------------------------

  it("drops records without fileId so they cannot poison the outbox", async () => {
    // An event with no fileId ends up as the only / first record
    const noFileEvent = makeEvent("no-file", undefined)
    await enqueueOutboxEvent(noFileEvent)

    const fetchMock = vi.fn()
    const result = await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(result).toMatchObject({ posted: 0, accepted: 0, networkError: false })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await outboxPendingCount()).toBe(0)
  })

  // -- Body parse failure ----------------------------------------------------

  it("returns networkError:true and leaves outbox unchanged when server returns 200 with non-JSON body", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    await enqueueOutboxEvent(makeEvent("e2", "f1"))
    await enqueueOutboxEvent(makeEvent("e3", "f1"))

    const fetchMock = vi.fn().mockResolvedValue(
      new Response("not json at all", { status: 200 }),
    )
    const result = await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(result).toMatchObject({ posted: 3, accepted: 0, networkError: true })
    expect(await outboxPendingCount()).toBe(3)
  })

  // ── F6 regression: stale-sibling callback ─────────────────────────────────

  it("F6: calls onStaleSiblings with the full stale entries (id + cellId + fileId) so the UI can deep-link", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    await enqueueOutboxEvent(makeEvent("e2", "f1"))

    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        accepted: [{ id: "e1" }, { id: "e2" }],
        rejected: [],
        stale: [{ id: "e2", fileId: "f1", cellId: "c2" }],
      }),
    )
    const onStaleSiblings = vi.fn()
    await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onStaleSiblings,
    })

    // Entries pass through verbatim — the banner needs `cellId` to navigate
    // the history drawer to the right cell.
    expect(onStaleSiblings).toHaveBeenCalledWith([
      { id: "e2", fileId: "f1", cellId: "c2" },
    ])
  })

  it("I2: stale[] entries also reach tab-wide subscribeStaleSiblings listeners (inline flushes pass no callback)", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        accepted: [{ id: "e1" }],
        rejected: [],
        stale: [{ id: "e1", fileId: "f1", cellId: "c1" }],
      }),
    )
    const listener = vi.fn()
    const unsub = subscribeStaleSiblings(listener)
    try {
      // No onStaleSiblings dep — the shape every inline "flush now" uses.
      await flushOutboxBatch({ getTokenForFile: TOKEN_FN, fetchImpl: fetchMock as unknown as typeof fetch })
    } finally {
      unsub()
    }
    expect(listener).toHaveBeenCalledWith([{ id: "e1", fileId: "f1", cellId: "c1" }])
    // Stale ids are still removed from the outbox (server logged them); the
    // rejection is handled by the listener, not by a retry.
    expect(await outboxPendingCount()).toBe(0)

    // Unsubscribed listeners are not notified.
    await enqueueOutboxEvent(makeEvent("e2", "f1"))
    await flushOutboxBatch({ getTokenForFile: TOKEN_FN, fetchImpl: fetchMock as unknown as typeof fetch })
    expect(listener).toHaveBeenCalledTimes(1)
  })

  // WHY: on desktop the offline adapter announces a rescued copy's loss once
  // its winner is in the local copy; announced here first, the editor re-read
  // the still-protected pre-offline row and chained on it (review of #2402).
  it("leaves the stale notice for a copy rescued from the offline queue to the offline adapter", async () => {
    markRescuedFromOfflineQueue([{ id: "e1", projectId: "proj" }])
    try {
      await enqueueOutboxEvent(makeEvent("e1", "f1"))
      await enqueueOutboxEvent(makeEvent("e2", "f1"))
      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse({
          accepted: [{ id: "e1" }, { id: "e2" }],
          rejected: [],
          stale: [{ id: "e1", fileId: "f1", cellId: "c1" }, { id: "e2", fileId: "f1", cellId: "c2" }],
        }),
      )
      const onStaleSiblings = vi.fn()
      const listener = vi.fn()
      const unsub = subscribeStaleSiblings(listener)
      try {
        await flushOutboxBatch({ getTokenForFile: TOKEN_FN, fetchImpl: fetchMock as unknown as typeof fetch, onStaleSiblings })
      } finally {
        unsub()
      }
      expect(listener).toHaveBeenCalledWith([{ id: "e2", fileId: "f1", cellId: "c2" }])
      // The toast still hears of both.
      expect(onStaleSiblings).toHaveBeenCalledWith([
        { id: "e1", fileId: "f1", cellId: "c1" },
        { id: "e2", fileId: "f1", cellId: "c2" },
      ])
    } finally {
      forgetStallRescueForTests()
    }
  })

  it("serializes concurrent callers per tab: the same pending rows are POSTed once, not twice", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    await enqueueOutboxEvent(makeEvent("e2", "f1"))
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let announceFetchEntered!: () => void
    const fetchEntered = new Promise<void>((r) => { announceFetchEntered = r })
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      announceFetchEntered()
      await gate
      const ids = (JSON.parse(init.body as string).events as Array<{ id: string }>).map((e) => e.id)
      return jsonResponse({ accepted: ids.map((id) => ({ id })), rejected: [] })
    })
    // Counting the mint is what tells us the second caller did NO work: the
    // per-tab chain is taken before the first IDB peek, so a queued caller
    // cannot reach the mint until the running flush settles.
    const tokenFn = vi.fn(TOKEN_FN)
    const deps = { getTokenForFile: tokenFn, fetchImpl: fetchMock as unknown as typeof fetch }
    // Two callers race (the useOutboxFlusher loop and an inline "flush now").
    const a = flushOutboxBatch(deps)
    const b = flushOutboxBatch(deps)
    let watchdog: ReturnType<typeof setTimeout> | undefined
    try {
      // Wait for the state — the first POST is in flight — not for a 10 ms
      // window. Under CPU starvation that window expired before the first
      // caller had even reached fetch, so the count below read 0 (AQU-1916).
      // The watchdog only keeps a genuine stall from sitting here silently;
      // it is generous, so it never decides a correct build (rule 15).
      await Promise.race([
        fetchEntered,
        new Promise<never>((_resolve, reject) => {
          watchdog = setTimeout(
            () => reject(new Error("the first flush never reached its POST")),
            STALL_WATCHDOG_MS,
          )
        }),
      ])
      // The second caller waited: while the first sits inside its POST, the
      // second has minted nothing, peeked nothing and POSTed nothing.
      expect(tokenFn).toHaveBeenCalledTimes(1)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      clearTimeout(watchdog)
      // Release in a finally: a failed assertion above must not leave the
      // per-tab chain wedged, hanging every later test in this file to the
      // 60 s ceiling (AQU-1916).
      release()
    }
    const [ra, rb] = await Promise.all([a, b])
    expect(ra.accepted).toBe(2)
    // The queued caller ran AFTER the first drained the queue and found nothing.
    expect(rb).toMatchObject({ posted: 0, accepted: 0 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await outboxPendingCount()).toBe(0)
  })

  it("a flush that throws does not wedge the per-tab serialization for later callers", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    const throwingToken = async (): Promise<TokenMintResult> => { throw new Error("mint exploded") }
    await expect(flushOutboxBatch({ getTokenForFile: throwingToken })).rejects.toThrow("mint exploded")
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ accepted: [{ id: "e1" }], rejected: [] }))
    const res = await flushOutboxBatch({ getTokenForFile: TOKEN_FN, fetchImpl: fetchMock as unknown as typeof fetch })
    expect(res.accepted).toBe(1)
  })

  // ── Cross-project scope: mint by the EVENT's projectId ────────────────────

  it("mints the sync-token with the EVENT's projectId, not a fixed workspace project", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1", { projectId: "project-A" }))

    const tokenFn = vi.fn(async (_pid: string, _fid: string): Promise<TokenMintResult> => ({ token: "tok", status: 200 }))
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ accepted: [{ id: "e1" }], rejected: [] }),
    )
    await flushOutboxBatch({
      getTokenForFile: tokenFn,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    // The flusher must pass the queued event's own projectId so the server's
    // token-scope check (projectId in token claims === event.projectId) passes
    // even when a different project is open in the workspace.
    expect(tokenFn).toHaveBeenCalledWith("project-A", "f1")
  })

  // ── 403 quarantine + head-of-line advance ─────────────────────────────────

  it("quarantines a per-event 403 as `failed` so it stops retrying and the queue advances", async () => {
    await enqueueOutboxEvent(makeEvent("waive", "f1", { projectId: "old-project" }))

    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        accepted: [],
        rejected: [{ id: "waive", status: 403, reason: "token scoped to different project" }],
      }),
    )
    const result = await flushOutboxBatch({
      getTokenForFile: async () => ({ token: "tok", status: 200 }),
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(result).toMatchObject({ quarantined: 1, networkError: false, authError: false })
    // Record is preserved (no silent data loss) ...
    const all = await peekOutboxBatch(10)
    expect(all).toHaveLength(1)
    expect(all[0].status).toBe("failed")
    expect(all[0].lastError).toMatchObject({ status: 403 })
    // ... but excluded from the retry queue, so it can never wedge again.
    const pending = await peekPendingOutboxBatch(10)
    expect(pending).toHaveLength(0)
  })

  it("a poison 403 record no longer head-of-line blocks newer events in other files", async () => {
    // Reproduces the prod wedge: an old cross-project waive is the OLDEST record;
    // a fresh edit sits behind it. Pre-fix, the flusher retried the waive forever
    // and never reached the edit.
    await enqueueOutboxEvent(makeEvent("old-waive", "fileA", { projectId: "project-A" }))
    await enqueueOutboxEvent(makeEvent("new-edit", "fileB", { projectId: "project-B" }))

    const fetchMock = vi
      .fn()
      // 1st flush: oldest file (fileA) → server rejects 403
      .mockResolvedValueOnce(
        jsonResponse({ accepted: [], rejected: [{ id: "old-waive", status: 403, reason: "token scoped to different project" }] }),
      )
      // 2nd flush: fileB should now be reached and accepted
      .mockResolvedValueOnce(jsonResponse({ accepted: [{ id: "new-edit" }], rejected: [] }))

    const r1 = await flushOutboxBatch({ getTokenForFile: async () => ({ token: "tok", status: 200 }), fetchImpl: fetchMock as unknown as typeof fetch })
    expect(r1.quarantined).toBe(1)

    const r2 = await flushOutboxBatch({ getTokenForFile: async () => ({ token: "tok", status: 200 }), fetchImpl: fetchMock as unknown as typeof fetch })
    // The second flush reached fileB and accepted it — proof the queue advanced.
    expect(r2.accepted).toBe(1)
    const bodyEvents = JSON.parse(
      (fetchMock.mock.calls[1] as [string, RequestInit])[1].body as string,
    ).events as CqrsRawEvent[]
    expect(bodyEvents.map((e) => e.id)).toEqual(["new-edit"])
  })

  it("quarantines a whole-batch HTTP 403 instead of retrying it as a network error", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1", { projectId: "p" }))

    const fetchMock = vi.fn().mockResolvedValue(new Response("Forbidden", { status: 403 }))
    const onForbidden = vi.fn()
    const result = await flushOutboxBatch({
      getTokenForFile: async () => ({ token: "tok", status: 200 }),
      fetchImpl: fetchMock as unknown as typeof fetch,
      onForbidden,
    })

    expect(result).toMatchObject({ quarantined: 1, networkError: false })
    expect(onForbidden).toHaveBeenCalledWith([
      expect.objectContaining({ id: "e1", reason: "HTTP 403" }),
    ])
    const pending = await peekPendingOutboxBatch(10)
    expect(pending).toHaveLength(0)
  })

  // ── F5 regression: stale-source callback ──────────────────────────────────

  it("F5: calls onStaleSource with entries when server flags stale sourceEventId pins", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))

    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        accepted: [{ id: "e1" }],
        rejected: [],
        staleSource: [{ id: "e1", currentSourceEventId: "src-evt-999" }],
      }),
    )
    const onStaleSource = vi.fn()
    await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onStaleSource,
    })

    expect(onStaleSource).toHaveBeenCalledWith([{ id: "e1", currentSourceEventId: "src-evt-999" }])
  })

  // ── AQU-228: comment.* events without fileId must not be dropped ─────────

  it("AQU-228: comment.* events with no fileId are POSTed (not dropped) using project sentinel", async () => {
    // Simulates a comment.resolve on a project-scoped comment that has no fileId.
    const commentEvent: CqrsRawEvent = {
      id: "cmt-resolve-1",
      schemaVersion: CQRS_SCHEMA_VERSION,
      kind: "comment.resolve" as any,
      projectId: "proj",
      fileId: undefined,
      author: "alice",
      payload: { commentId: "cmt-123", resolved: true },
      clientTs: 1,
    }
    await enqueueOutboxEvent(commentEvent)

    let capturedFileId: string | undefined
    const getToken = async (_projectId: string, fileId: string): Promise<TokenMintResult> => {
      capturedFileId = fileId
      return { token: "tok", status: 200 }
    }

    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ accepted: [{ id: "cmt-resolve-1" }], rejected: [] }),
    )
    const result = await flushOutboxBatch({
      getTokenForFile: getToken,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    // Event must be POSTed, not dropped.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ posted: 1, accepted: 1, networkError: false })
    // Token was minted with the sentinel fileId, not dropped.
    expect(capturedFileId).toBe("__project__")
    expect(await outboxPendingCount()).toBe(0)
  })

  it("AQU-228: non-comment events without fileId are still dropped (existing behaviour)", async () => {
    // target.cell.commit with no fileId — this is a programmer error and should still be dropped.
    const badCellEvent = makeEvent("bad-cell", undefined)
    await enqueueOutboxEvent(badCellEvent)

    const fetchMock = vi.fn()
    const result = await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(result).toMatchObject({ posted: 0, accepted: 0 })
    expect(await outboxPendingCount()).toBe(0)
  })

  // ── BLOCKER 2: mixed-batch quarantine regression ──────────────────────────
  // When the oldest record is a project-scoped comment (no fileId), the batch
  // MUST contain ONLY other no-fileId comment records — NOT file-scoped events.
  // Pre-fix, groupOldestFileFirst did records.slice(0, MAX_BATCH) for no-fileId
  // head, mixing file-scoped events into the batch which 403'd under the
  // sentinel token and got permanently quarantined.

  it("AQU-228 BLOCKER 2: when the oldest record is a no-fileId comment, file-scoped events are NOT included in the same batch", async () => {
    // Force the comment to be the IDB head by giving it a provably earlier enqueuedAt.
    const commentEvent: CqrsRawEvent = {
      id: "proj-comment-head",
      schemaVersion: CQRS_SCHEMA_VERSION,
      kind: "comment.resolve" as any,
      projectId: "proj",
      fileId: undefined,
      author: "alice",
      payload: { commentId: "cmt-1", resolved: true },
      clientTs: 1,
    }
    await enqueueOutboxEvent(commentEvent)

    // Spin-wait until Date.now() advances so cell-commit gets a strictly later enqueuedAt.
    const t0 = Date.now()
    while (Date.now() <= t0) { /* spin */ }

    await enqueueOutboxEvent(makeEvent("cell-after-comment", "file-x"))

    // Capture which events appear in each POST body.
    const capturedBodies: Array<CqrsRawEvent[]> = []
    const capturingFetch = vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { events: CqrsRawEvent[] }
      capturedBodies.push(body.events)
      return Promise.resolve(
        jsonResponse({
          accepted: body.events.map((e) => ({ id: e.id })),
          rejected: [],
        }),
      )
    })

    // Flush 1: comment is the oldest record → batch must contain ONLY the comment.
    await flushOutboxBatch({
      getTokenForFile: async (_pid: string, fid: string): Promise<TokenMintResult> => {
        return { token: `tok-${fid}`, status: 200 }
      },
      fetchImpl: capturingFetch as unknown as typeof fetch,
    })

    // The first batch must contain ONLY the project-comment, not the cell event.
    expect(capturedBodies[0]).toHaveLength(1)
    expect(capturedBodies[0][0].id).toBe("proj-comment-head")
    expect(capturedBodies[0].some((e) => e.id === "cell-after-comment")).toBe(false)

    // Flush 2: now the cell-commit is the oldest pending → posted with its own file token.
    await flushOutboxBatch({
      getTokenForFile: async (_pid: string, fid: string): Promise<TokenMintResult> => {
        return { token: `tok-${fid}`, status: 200 }
      },
      fetchImpl: capturingFetch as unknown as typeof fetch,
    })

    expect(capturedBodies[1]).toHaveLength(1)
    expect(capturedBodies[1][0].id).toBe("cell-after-comment")
    expect(await outboxPendingCount()).toBe(0)
  })

  // ── RES-2/M1-4: transient failures must NOT burn the retry budget ─────────

  it("RES-2: network throw (status 0) stamps error but does NOT increment attempts", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))

    const fetchMock = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"))
    await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const rows = await peekOutboxBatch(10)
    expect(rows).toHaveLength(1)
    // Attempts must NOT be incremented — stampOutboxError doesn't bump the cap.
    expect(rows[0].attempts).toBe(0)
    expect(rows[0].lastError).toMatchObject({ status: 0 })
    expect(rows[0].status).toBe("pending")
  })

  it("RES-2: 5xx response stamps error but does NOT increment attempts", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))

    const fetchMock = vi.fn().mockResolvedValue(new Response("Internal Server Error", { status: 500 }))
    await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const rows = await peekOutboxBatch(10)
    expect(rows[0].attempts).toBe(0)
    expect(rows[0].lastError).toMatchObject({ status: 500 })
    expect(rows[0].status).toBe("pending")
  })

  it("RES-2: 4xx (non-403/401) remains permanent — burns the attempt budget and eventually quarantines", async () => {
    // 400 Bad Request = programmer error (wrong shape) → should be removed as
    // a permanent rejection, not treated as transient.
    await enqueueOutboxEvent(makeEvent("e1", "f1"))

    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ accepted: [], rejected: [{ id: "e1", status: 400, reason: "bad shape" }] }),
    )
    await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    // 400 rejected events are removed from the outbox (permanent, per existing policy).
    expect(await outboxPendingCount()).toBe(0)
  })

  it("RES-2: a transient-failed record does NOT reach failed status across multiple 5xx flushes (no budget burn)", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))

    const fetchMock = vi.fn().mockResolvedValue(new Response("Service Unavailable", { status: 503 }))
    // Flush many times — with the old policy (markOutboxAttempt) this would
    // cap at OUTBOX_MAX_ATTEMPTS and flip to failed. With the new policy
    // (stampOutboxError for transient) the record stays pending indefinitely.
    for (let i = 0; i < 10; i++) {
      await flushOutboxBatch({
        getTokenForFile: TOKEN_FN,
        fetchImpl: fetchMock as unknown as typeof fetch,
      })
    }

    const rows = await peekOutboxBatch(10)
    expect(rows).toHaveLength(1)
    expect(rows[0].attempts).toBe(0) // never incremented
    expect(rows[0].status).toBe("pending") // never flipped to failed
  })

  // ── AUDIT N1: deterministic whole-request 4xx must burn the retry budget ──

  it("N1: a whole-request 400 burns the retry budget and quarantines at the cap (no invisible forever-loop)", async () => {
    // RES-2 made every non-403 !res.ok status no-burn. Right for 0/5xx/timeout
    // (transient), wrong for a deterministic 400/404/422: the same batch fails
    // the same way forever, retried invisibly with no budget pressure. Restore
    // the pre-RES-2 policy for 4xx so the record surfaces as `failed`.
    await enqueueOutboxEvent(makeEvent("e1", "f1"))

    const fetchMock = vi.fn().mockResolvedValue(new Response("Bad Request", { status: 400 }))
    await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    let rows = await peekOutboxBatch(10)
    expect(rows[0].attempts).toBe(1) // budget burned
    expect(rows[0].lastError).toMatchObject({ status: 400 })

    // Repeated deterministic 400s exhaust the budget → failed (visible in the
    // inspector), excluded from the retry queue.
    for (let i = 0; i < 10; i++) {
      await flushOutboxBatch({
        getTokenForFile: TOKEN_FN,
        fetchImpl: fetchMock as unknown as typeof fetch,
      })
    }
    rows = await peekOutboxBatch(10)
    expect(rows[0].status).toBe("failed")
    expect(await peekPendingOutboxBatch(10)).toHaveLength(0)
  })

  // ── AUDIT B3: AbortSignal.timeout must be feature-detected on writes ──────

  it("B3: flush still POSTs on engines without AbortSignal.timeout (older WebKit)", async () => {
    // The read path (cells-read.ts) feature-detects AbortSignal.timeout; the
    // write path called it unconditionally, so on engines without it every
    // flush threw BEFORE the fetch — permanently bricking all writes on
    // browsers the read path explicitly supports.
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    const original = AbortSignal.timeout
    // @ts-expect-error — deliberately simulate an engine lacking the API
    AbortSignal.timeout = undefined
    try {
      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse({ accepted: [{ id: "e1" }], rejected: [] }),
      )
      const result = await flushOutboxBatch({
        getTokenForFile: TOKEN_FN,
        fetchImpl: fetchMock as unknown as typeof fetch,
      })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(result).toMatchObject({ posted: 1, accepted: 1, networkError: false })
      expect(await outboxPendingCount()).toBe(0)
    } finally {
      AbortSignal.timeout = original
    }
  })

  // ── RES-6/M2-5: AbortSignal.timeout propagation ──────────────────────────

  it("RES-6: AbortError (timeout) is treated as transient — stamps error, does NOT burn budget", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))

    const abortErr = Object.assign(new Error("The operation timed out."), { name: "TimeoutError" })
    const fetchMock = vi.fn().mockRejectedValue(abortErr)
    const result = await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(result.networkError).toBe(true)
    const rows = await peekOutboxBatch(10)
    expect(rows[0].attempts).toBe(0) // no budget burn
    expect(rows[0].lastError).toMatchObject({ status: 0, reason: "request timed out" })
    expect(rows[0].status).toBe("pending")
  })

  // ── AQU-1368: pre-AQU-927 events poisoned with fractional ms ─────────────

  it("AQU-1368: a STORED event with durationMs 2403.5 is rounded on the way out and flushes clean", async () => {
    // The partner's exact row (lin184, minted 2026-08-15, three days before
    // AQU-927's emit guard shipped). It cannot be fixed at emit time — it is
    // already in IndexedDB — so the flush boundary has to repair it.
    await enqueueOutboxEvent(
      makeEvent("poison", "f1", {
        kind: "cell.audio.attach",
        payload: { audioId: "a1", durationMs: 2403.5 },
      } as unknown as Partial<CqrsRawEvent<"target.cell.commit">>),
    )

    let posted: CqrsRawEvent[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      posted = JSON.parse(init.body as string).events
      // The server only accepts it BECAUSE the value arrived integral — this
      // is the whole point of the fix, so the mock refuses a fractional one
      // exactly as Postgres does.
      const bad = posted.find((e) => !Number.isInteger(
        (e.payload as { durationMs?: number }).durationMs,
      ))
      if (bad) {
        return jsonResponse({
          accepted: [],
          rejected: [{
            id: bad.id,
            status: 500,
            reason: 'DB batch failed: PostgresError: invalid input syntax for type bigint: "2403.5"',
          }],
        })
      }
      return jsonResponse({ accepted: posted.map((e) => ({ id: e.id })), rejected: [] })
    })

    const result = await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect((posted[0].payload as { durationMs: number }).durationMs).toBe(2404)
    expect(result.accepted).toBe(1)
    expect(await outboxPendingCount()).toBe(0)
  })

  it("AQU-1368: an unfixable head is posted ALONE on its next attempt, so valid events behind it are not dragged down", async () => {
    // A poison event the sanitizer cannot rescue (not a millisecond field at
    // all), plus a fresh valid audio event queued behind it. The /events
    // INSERT is atomic, so batching them together means the valid one dies
    // with the poison on every flush — the five-week outage in AQU-1368.
    await enqueueOutboxEvent(makeEvent("poison", "f1"))
    await enqueueOutboxEvent(makeEvent("valid", "f1"))

    const bodies: CqrsRawEvent[][] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const events: CqrsRawEvent[] = JSON.parse(init.body as string).events
      bodies.push(events)
      // Postgres refuses the whole batch when any member is bad.
      if (events.some((e) => e.id === "poison")) {
        return jsonResponse({
          accepted: [],
          rejected: events.map((e) => ({
            id: e.id,
            status: 500,
            reason: "DB batch failed: PostgresError: invalid input syntax for type bigint",
          })),
        })
      }
      return jsonResponse({ accepted: events.map((e) => ({ id: e.id })), rejected: [] })
    })

    const deps = {
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    }

    // Round 1 batches both, and both are refused together.
    await flushOutboxBatch(deps)
    expect(bodies[0].map((e) => e.id)).toEqual(["poison", "valid"])

    // Round 2: the head has a burnt attempt, so it goes out on its own.
    await flushOutboxBatch(deps)
    expect(bodies[1].map((e) => e.id)).toEqual(["poison"])

    // Keep flushing: the poison burns its own budget to the cap, flips to
    // `failed`, stops being peeked — and the valid event finally lands.
    for (let i = 0; i < OUTBOX_MAX_ATTEMPTS + 1; i++) await flushOutboxBatch(deps)

    expect(bodies.some((b) => b.length === 1 && b[0].id === "valid")).toBe(true)
    const rows = await peekOutboxBatch(10)
    expect(rows.find((r) => r.id === "valid")).toBeUndefined()
    expect(rows.find((r) => r.id === "poison")?.status).toBe("failed")
  })

  // WHY: the parents-first reorder used to run before this check, so a
  // refused head whose parent was queued after it (an old device clock) got
  // a parent put ahead of it and went out inside a full batch again.
  it("AQU-1368: a refused head is still posted alone when its parent was queued after it", async () => {
    await enqueueOutboxEvent(makeEvent("poison", "f1", { parentId: "parent" }))
    await enqueueOutboxEvent(makeEvent("parent", "f1"))
    await enqueueOutboxEvent(makeEvent("other", "f1", { cellId: "cell-2" }))

    const bodies: string[][] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const events: CqrsRawEvent[] = JSON.parse(init.body as string).events
      bodies.push(events.map((e) => e.id))
      if (events.some((e) => e.id === "poison")) {
        return jsonResponse({
          accepted: [],
          rejected: events.map((e) => ({ id: e.id, status: 500, reason: "DB batch failed" })),
        })
      }
      return jsonResponse({ accepted: events.map((e) => ({ id: e.id })), rejected: [] })
    })
    const deps = { getTokenForFile: TOKEN_FN, fetchImpl: fetchMock as unknown as typeof fetch }

    // Round 1: parents first, all together, all refused.
    await flushOutboxBatch(deps)
    expect(bodies[0]).toEqual(["parent", "poison", "other"])
    // Round 2: the poison has burnt an attempt, so it is isolated — after
    // the write it chains on, which goes alone first.
    await flushOutboxBatch(deps)
    expect(bodies[1]).toEqual(["parent"])
    // Round 3: the poison alone.
    await flushOutboxBatch(deps)
    expect(bodies[2]).toEqual(["poison"])
  })

  it("sends ancestors outside the 200-row peek before an older-stamped child", async () => {
    await enqueueOutboxEvents([
      makeEvent("child", "f1", { parentId: "parent" }),
      ...Array.from({ length: 201 }, (_, i) => makeEvent("other-" + i, "f2")),
      makeEvent("parent", "f1", { parentId: "root" }),
      makeEvent("root", "f1"),
    ])
    const sent: string[] = []
    const post = async (_url: string, init: RequestInit) => {
      const events: CqrsRawEvent[] = JSON.parse(init.body as string).events
      sent.push(...events.map((event) => event.id))
      return jsonResponse({ accepted: events.map(({ id }) => ({ id })), rejected: [] })
    }
    await flushOutboxBatch({ getTokenForFile: TOKEN_FN, fetchImpl: post as typeof fetch })
    expect(sent).toEqual(["root", "parent", "child"])
  })

  // WHY: a batch refused whole burns an attempt on every record in it, the
  // innocent ones too. Isolating such a child posted it before its parent
  // (an old device clock queued it first), so it came back stale and the
  // user's newer text was lost (review of #2402).
  it("AQU-1368: an innocent refused head goes out after the parent it chains on", async () => {
    await enqueueOutboxEvent(makeEvent("child", "f1", { parentId: "parent" }))
    await enqueueOutboxEvent(makeEvent("parent", "f1"))
    await enqueueOutboxEvent(makeEvent("poison", "f1", { cellId: "cell-2" }))

    const bodies: string[][] = []
    const serverHeads = new Set<string>()
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const events: CqrsRawEvent[] = JSON.parse(init.body as string).events
      bodies.push(events.map((e) => e.id))
      if (events.some((e) => e.id === "poison")) {
        return jsonResponse({
          accepted: [],
          rejected: events.map((e) => ({ id: e.id, status: 500, reason: "DB batch failed" })),
        })
      }
      // Like the server: a child whose parent never landed comes back stale.
      const stale = events.filter((e) => e.parentId && !serverHeads.has(e.parentId))
      for (const e of events) if (!stale.includes(e)) serverHeads.add(e.id)
      return jsonResponse({
        accepted: events.filter((e) => !stale.includes(e)).map((e) => ({ id: e.id })),
        rejected: [],
        stale: stale.map((e) => ({ id: e.id })),
      })
    })
    const deps = { getTokenForFile: TOKEN_FN, fetchImpl: fetchMock as unknown as typeof fetch }

    await flushOutboxBatch(deps)
    expect(bodies[0]).toEqual(["parent", "child", "poison"])
    await flushOutboxBatch(deps)
    expect(bodies[1]).toEqual(["parent"])
    await flushOutboxBatch(deps)
    expect(bodies[2]).toEqual(["child"])
    expect(serverHeads.has("child")).toBe(true)
  })

  it("AQU-1368: a transient failure does NOT trigger single-event isolation (no throughput regression)", async () => {
    // Offline/5xx/timeouts go through stampOutboxError and never burn the
    // attempt budget, so a normal blip must leave full batching intact.
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    await enqueueOutboxEvent(makeEvent("e2", "f1"))

    const bodies: CqrsRawEvent[][] = []
    let firstCall = true
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string).events)
      if (firstCall) {
        firstCall = false
        return new Response("Internal Server Error", { status: 500 })
      }
      const events: CqrsRawEvent[] = JSON.parse(init.body as string).events
      return jsonResponse({ accepted: events.map((e) => ({ id: e.id })), rejected: [] })
    })

    const deps = {
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    }
    await flushOutboxBatch(deps)
    await flushOutboxBatch(deps)

    expect(bodies[1].map((e) => e.id)).toEqual(["e1", "e2"])
    expect(await outboxPendingCount()).toBe(0)
  })
})

describe("flushOutboxUntilSettled (AQU-579)", () => {
  beforeEach(async () => {
    _eventSeq = 0
    await resetIdb()
  })

  it("keeps flushing until the watched events leave the queue when an older file wins the first batch", async () => {
    // The user's earlier edits to f1 are still queued when an AI completion
    // enqueues its drafts against f2. groupOldestFileFirst sends f1 first, so
    // a single flush would never post the drafts.
    // Ids encode enqueue order: the outbox is read from the enqueuedAt
    // index, and same-millisecond rows fall back to primary-key order.
    await enqueueOutboxEvent(makeEvent("e1-old", "f1"))
    await enqueueOutboxEvent(makeEvent("e2-draft", "f2"))
    await enqueueOutboxEvent(makeEvent("e3-draft", "f2"))

    const posted: string[][] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { events: Array<{ id: string }> }
      const ids = body.events.map((e) => e.id)
      posted.push(ids)
      return jsonResponse({ accepted: ids.map((id) => ({ id })), rejected: [] })
    })

    const result = await flushOutboxUntilSettled(["e2-draft", "e3-draft"], {
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(posted).toEqual([["e1-old"], ["e2-draft", "e3-draft"]])
    expect(result.settled).toBe(true)
    expect(result).toMatchObject({ posted: 3, accepted: 3, networkError: false })
    expect(await outboxPendingCount()).toBe(0)
  })

  it("surfaces a dead-lettered draft to the CALLER's onStaleSiblings even when an older file went first", async () => {
    // Regression guard for the reported data loss: the stale verdict used to
    // land after the caller had already reported success, so only the
    // tab-wide listener saw it — which drops the optimistic draft with no
    // rebase-and-retry, erasing the translation once the progress bar ended.
    await enqueueOutboxEvent(makeEvent("e1-old", "f1"))
    await enqueueOutboxEvent(makeEvent("e2-draft", "f2"))

    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { events: Array<{ id: string }> }
      const ids = body.events.map((e) => e.id)
      return jsonResponse({
        accepted: ids.map((id) => ({ id })),
        rejected: [],
        stale: ids.includes("e2-draft") ? [{ id: "e2-draft", fileId: "f2", cellId: "cell-1" }] : [],
      })
    })

    const seen: string[] = []
    const result = await flushOutboxUntilSettled(["e2-draft"], {
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onStaleSiblings: (entries) => { for (const e of entries) seen.push(e.id) },
    })

    expect(seen).toEqual(["e2-draft"])
    expect(result.settled).toBe(true)
    expect(result.staleSiblingCount).toBe(1)
  })

  it("stops after one round and reports settled:false when the transport is down", async () => {
    await enqueueOutboxEvent(makeEvent("e1-old", "f1"))
    await enqueueOutboxEvent(makeEvent("e2-draft", "f2"))

    const fetchMock = vi.fn().mockRejectedValue(new TypeError("offline"))
    const result = await flushOutboxUntilSettled(["e2-draft"], {
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ networkError: true, settled: false })
    // No data loss: both rows stay queued for the background flusher.
    expect(await outboxPendingCount()).toBe(2)
  })

  it("gives up after maxRounds instead of spinning on a queue it cannot drain", async () => {
    await enqueueOutboxEvent(makeEvent("e1-old", "f1"))
    await enqueueOutboxEvent(makeEvent("e2-draft", "f2"))

    // 401 keeps f1's row pending and retryable, so the head group never
    // advances — without the cap this would loop forever.
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { events: Array<{ id: string }> }
      return jsonResponse({
        accepted: [],
        rejected: body.events.map((e) => ({ id: e.id, status: 401, reason: "token expired" })),
      })
    })

    const result = await flushOutboxUntilSettled(["e2-draft"], {
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    }, { maxRounds: 3 })

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(result.settled).toBe(false)
    expect(await outboxPendingCount()).toBe(2)
  })

  it("is a no-op that posts nothing when there are no watched events", async () => {
    await enqueueOutboxEvent(makeEvent("e1-old", "f1"))
    const fetchMock = vi.fn()

    const result = await flushOutboxUntilSettled([], {
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(result).toMatchObject({ posted: 0, settled: true })
  })
})

// ---------------------------------------------------------------------------
// AQU-1788: "role downgraded since token was issued" earns ONE re-mint + retry
// ---------------------------------------------------------------------------

describe("AQU-1788 role-downgrade re-mint and single retry", () => {
  beforeEach(async () => {
    _eventSeq = 0
    await resetIdb()
  })

  /** A minter that hands out a new token every time it is forced to re-mint,
   *  so a test can assert WHICH token each POST carried. Mirrors
   *  makeSyncTokenMinter: a non-forced call is served from the cache. */
  function mintSpy(): {
    fn: (projectId: string, fileId: string, opts?: { forceRefresh?: boolean }) => Promise<TokenMintResult>
    calls: Array<{ forceRefresh: boolean }>
  } {
    const calls: Array<{ forceRefresh: boolean }> = []
    let generation = 0
    return {
      calls,
      fn: async (_projectId, _fileId, opts) => {
        const forceRefresh = opts?.forceRefresh === true
        calls.push({ forceRefresh })
        if (forceRefresh) generation += 1
        return { token: `tok-${generation}`, status: 200 }
      },
    }
  }

  function tokensPosted(fetchMock: ReturnType<typeof vi.fn>): string[] {
    return fetchMock.mock.calls.map(([, init]) => {
      const headers = (init as RequestInit).headers as Record<string, string>
      return headers.Authorization
    })
  }

  it("re-mints and re-posts the batch once, accepting the events the retry saves", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    await enqueueOutboxEvent(makeEvent("e2", "f1"))
    const minter = mintSpy()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        accepted: [],
        rejected: [
          { id: "e1", status: 403, reason: "role downgraded since token was issued" },
          { id: "e2", status: 403, reason: "role downgraded since token was issued" },
        ],
      }))
      .mockResolvedValueOnce(jsonResponse({
        accepted: [{ id: "e1" }, { id: "e2" }],
        rejected: [],
      }))
    const onForbidden = vi.fn()

    const result = await flushOutboxBatch({
      getTokenForFile: minter.fn,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onForbidden,
    })

    // Exactly one extra mint, and it asked for a fresh token.
    expect(minter.calls).toEqual([{ forceRefresh: false }, { forceRefresh: true }])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(tokensPosted(fetchMock)).toEqual(["Bearer tok-0", "Bearer tok-1"])
    // The Maintainer→Project Lead case: the edits save and nothing is refused.
    expect(result).toMatchObject({ accepted: 2, quarantined: 0 })
    expect(onForbidden).not.toHaveBeenCalled()
    expect(await outboxPendingCount()).toBe(0)
  })

  it("quarantines with the retry's accurate reason, not the downgrade reason", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    const minter = mintSpy()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        accepted: [],
        rejected: [{ id: "e1", status: 403, reason: "role downgraded since token was issued" }],
      }))
      .mockResolvedValueOnce(jsonResponse({
        accepted: [],
        rejected: [{ id: "e1", status: 403, reason: "role too low for target.cell.commit" }],
      }))
    const onForbidden = vi.fn()

    const result = await flushOutboxBatch({
      getTokenForFile: minter.fn,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onForbidden,
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result).toMatchObject({ quarantined: 1, accepted: 0 })
    // The Contributor→Viewer case: the banner explains what the role may not
    // do, which is the whole point of retrying with a token that tells the
    // truth about the role.
    expect(onForbidden).toHaveBeenCalledWith([expect.objectContaining({
      id: "e1",
      status: 403,
      reason: "role too low for target.cell.commit",
    })])
    const rec = (await peekOutboxBatch(10)).find((r) => r.id === "e1")
    expect(rec?.status).toBe("failed")
    expect(rec?.lastError).toMatchObject({ reason: "role too low for target.cell.commit" })
  })

  it("retries exactly once — a second downgrade rejection quarantines instead of looping", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    const minter = mintSpy()
    // A fresh Response per call: one instance cannot have its body read twice.
    const fetchMock = vi.fn().mockImplementation(async () =>
      jsonResponse({
        accepted: [],
        rejected: [{ id: "e1", status: 403, reason: "role downgraded since token was issued" }],
      }),
    )
    const onForbidden = vi.fn()

    const result = await flushOutboxBatch({
      getTokenForFile: minter.fn,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onForbidden,
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(minter.calls.filter((c) => c.forceRefresh)).toHaveLength(1)
    expect(result).toMatchObject({ quarantined: 1 })
    expect(await peekPendingOutboxBatch(10)).toHaveLength(0)
  })

  it("does not re-mint for a membership revocation (the retry cannot clear it)", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    const minter = mintSpy()
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        accepted: [],
        rejected: [{ id: "e1", status: 403, reason: "membership revoked" }],
      }),
    )
    const onForbidden = vi.fn()

    const result = await flushOutboxBatch({
      getTokenForFile: minter.fn,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onForbidden,
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(minter.calls).toEqual([{ forceRefresh: false }])
    expect(result).toMatchObject({ quarantined: 1 })
    expect(onForbidden).toHaveBeenCalledWith([expect.objectContaining({
      reason: "membership revoked",
    })])
  })

  it("leaves a batch with no downgrade rejection on the unchanged path (no extra mint)", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    await enqueueOutboxEvent(makeEvent("e2", "f1"))
    const minter = mintSpy()
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ accepted: [{ id: "e1" }, { id: "e2" }], rejected: [] }),
    )

    const result = await flushOutboxBatch({
      getTokenForFile: minter.fn,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(minter.calls).toEqual([{ forceRefresh: false }])
    expect(result).toMatchObject({ accepted: 2 })
  })

  it("gives a whole-batch 403 carrying the downgrade reason the same single retry", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    const minter = mintSpy()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(
        new Response("role downgraded since token was issued", { status: 403 }),
      )
      .mockResolvedValueOnce(jsonResponse({ accepted: [{ id: "e1" }], rejected: [] }))
    const onForbidden = vi.fn()

    const result = await flushOutboxBatch({
      getTokenForFile: minter.fn,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onForbidden,
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(minter.calls).toEqual([{ forceRefresh: false }, { forceRefresh: true }])
    expect(result).toMatchObject({ accepted: 1, quarantined: 0 })
    expect(onForbidden).not.toHaveBeenCalled()
  })

  it("quarantines a whole-batch 403 that is not the downgrade reason without re-minting", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    const minter = mintSpy()
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("token scoped to different project", { status: 403 }),
    )

    const result = await flushOutboxBatch({
      getTokenForFile: minter.fn,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(minter.calls).toEqual([{ forceRefresh: false }])
    expect(result).toMatchObject({ quarantined: 1 })
  })

  it("keeps the events retryable, unburned, when the forced re-mint fails transiently", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    const calls: Array<{ forceRefresh: boolean }> = []
    const getTokenForFile = async (
      _projectId: string,
      _fileId: string,
      opts?: { forceRefresh?: boolean },
    ): Promise<TokenMintResult> => {
      const forceRefresh = opts?.forceRefresh === true
      calls.push({ forceRefresh })
      // The identity worker is briefly unavailable, so the live role can't be
      // learned. Losing the edits to a 403 we now know may be clearable would
      // be the very data loss this issue is about.
      return forceRefresh ? { token: null, status: 503 } : { token: "tok", status: 200 }
    }
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        accepted: [],
        rejected: [{ id: "e1", status: 403, reason: "role downgraded since token was issued" }],
      }),
    )
    const onForbidden = vi.fn()

    const result = await flushOutboxBatch({
      getTokenForFile,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onForbidden,
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(calls).toEqual([{ forceRefresh: false }, { forceRefresh: true }])
    expect(result).toMatchObject({ authError: true, quarantined: 0 })
    expect(onForbidden).not.toHaveBeenCalled()
    const pending = await peekPendingOutboxBatch(10)
    expect(pending.map((r) => r.id)).toEqual(["e1"])
    expect(pending[0].attempts).toBe(0)
  })

  it("does not retry a response that also accepted events (their outcomes would be lost)", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    await enqueueOutboxEvent(makeEvent("e2", "f1"))
    const minter = mintSpy()
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        accepted: [{ id: "e1" }],
        rejected: [{ id: "e2", status: 403, reason: "role downgraded since token was issued" }],
      }),
    )

    const result = await flushOutboxBatch({
      getTokenForFile: minter.fn,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(minter.calls).toEqual([{ forceRefresh: false }])
    expect(result).toMatchObject({ accepted: 1, quarantined: 1 })
  })
})

// ---------------------------------------------------------------------------
// OPS-44: a platform admin's un-elevated mint is held, not quarantined
// ---------------------------------------------------------------------------

describe("OPS-44 elevation-required mint", () => {
  const ELEVATION_403: TokenMintResult = { token: null, status: 403, elevationRequired: true }

  beforeEach(async () => {
    _eventSeq = 0
    await resetIdb()
    releaseElevationHolds()
  })
  afterEach(() => releaseElevationHolds())

  it("holds the events pending and unburned: no quarantine, no onForbidden, no POST", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1", { projectId: "burmese-ot" }))
    await enqueueOutboxEvent(makeEvent("e2", "f1", { projectId: "burmese-ot" }))
    const fetchMock = vi.fn()
    const onForbidden = vi.fn()

    const result = await flushOutboxBatch({
      getTokenForFile: async () => ELEVATION_403,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onForbidden,
    })

    expect(result).toMatchObject({ posted: 0, quarantined: 0, authError: false })
    expect(fetchMock).not.toHaveBeenCalled()
    // onForbidden is what rolls back optimistic state; the edit must stay put.
    expect(onForbidden).not.toHaveBeenCalled()
    const all = await peekOutboxBatch(10)
    expect(all.map((r) => r.id)).toEqual(["e1", "e2"])
    for (const record of all) {
      expect(record.status).toBe("pending")
      expect(record.attempts).toBe(0)
      expect(record.lastError).toEqual({ status: 403, reason: ELEVATION_HOLD_REASON })
    }
  })

  it("AQU-2003: a read-only platform view token is held like the 403 was, never posted", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1", { projectId: "burmese-ot" }))
    const fetchMock = vi.fn()
    const onForbidden = vi.fn()
    const view: TokenMintResult = {
      token: "tok-view",
      status: 200,
      role: { level: 100, source: "platform" },
    }
    const mint = vi.fn(async () => view)

    const result = await flushOutboxBatch({
      getTokenForFile: mint,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onForbidden,
    })

    expect(result).toMatchObject({ posted: 0, quarantined: 0, authError: false })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(onForbidden).not.toHaveBeenCalled()
    // The second mint bypasses the minter's cache, which may predate the grant.
    expect(mint).toHaveBeenLastCalledWith("burmese-ot", "f1", { forceRefresh: true })
    const [record] = await peekOutboxBatch(10)
    expect(record.status).toBe("pending")
    expect(record.lastError).toEqual({ status: 403, reason: ELEVATION_HOLD_REASON })
  })

  it("AQU-2003: a cached view token is replaced by the elevated one on the forced re-mint", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1", { projectId: "burmese-ot" }))
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ accepted: [{ id: "e1" }], rejected: [] }))
    const mint = vi.fn(async (_p: string, _f: string, opts?: { forceRefresh?: boolean }): Promise<TokenMintResult> =>
      opts?.forceRefresh
        ? { token: "tok-owner", status: 200 }
        : { token: "tok-view", status: 200, role: { level: 100, source: "platform" } })

    const result = await flushOutboxBatch({
      getTokenForFile: mint,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(result).toMatchObject({ accepted: 1, quarantined: 0 })
    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toMatchObject({ Authorization: "Bearer tok-owner" })
  })

  it("AQU-2455: a mint 403 keeps the server denial so removal is not an archive", async () => {
    await enqueueOutboxEvent(makeEvent("gone", "f1", { projectId: "gone" }))
    await flushOutboxBatch({
      getTokenForFile: async () => ({ token: null, status: 403, error: "No access to project" }),
      fetchImpl: vi.fn() as unknown as typeof fetch,
    })
    expect((await peekOutboxBatch(10)).find((r) => r.id === "gone")?.lastError).toMatchObject({
      status: 403,
      reason: "No access to project",
    })

    await resetIdb()
    await enqueueOutboxEvent(makeEvent("archived", "f1", { projectId: "archived" }))
    await flushOutboxBatch({
      getTokenForFile: async () => ({ token: null, status: 403, error: "Project is archived" }),
      fetchImpl: vi.fn() as unknown as typeof fetch,
    })
    expect((await peekOutboxBatch(10)).find((r) => r.id === "archived")?.lastError?.reason).toBe(
      "Project is archived",
    )
  })

  it("contrast: a generic mint 403 (no access, archived) still quarantines", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1", { projectId: "gone" }))
    const onForbidden = vi.fn()

    const result = await flushOutboxBatch({
      getTokenForFile: MINT_403_FN,
      fetchImpl: vi.fn() as unknown as typeof fetch,
      onForbidden,
    })

    expect(result).toMatchObject({ quarantined: 1 })
    expect(onForbidden).toHaveBeenCalledWith([
      expect.objectContaining({ id: "e1", reason: "no access to this change's project" }),
    ])
    expect(await peekPendingOutboxBatch(10)).toHaveLength(0)
  })

  it("does not head-of-line block: the SAME flush moves on and posts another project's events", async () => {
    await enqueueOutboxEvent(makeEvent("held", "fA", { projectId: "burmese-ot" }))
    await enqueueOutboxEvent(makeEvent("other", "fB", { projectId: "member-project" }))
    const mint = vi.fn(async (projectId: string): Promise<TokenMintResult> =>
      projectId === "burmese-ot" ? ELEVATION_403 : { token: "tok", status: 200 })
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ accepted: [{ id: "other" }], rejected: [] }),
    )

    const result = await flushOutboxUntilSettled(["other"], {
      getTokenForFile: mint,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    // One round: the held project did not cost the caller its own write.
    expect(result).toMatchObject({ settled: true, accepted: 1, quarantined: 0 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).events.map((e: CqrsRawEvent) => e.id))
      .toEqual(["other"])
    expect((await peekOutboxBatch(10)).map((r) => r.id)).toEqual(["held"])
  })

  it("skips a held project on later flushes without minting again, then drains it once released", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1", { projectId: "burmese-ot" }))
    let elevated = false
    const mint = vi.fn(async (): Promise<TokenMintResult> =>
      elevated ? { token: "tok", status: 200 } : ELEVATION_403)
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ accepted: [{ id: "e1" }], rejected: [] }),
    )
    const deps = { getTokenForFile: mint, fetchImpl: fetchMock as unknown as typeof fetch }

    await flushOutboxBatch(deps)
    expect(mint).toHaveBeenCalledTimes(1)
    // Background ticks before the admin verifies: no mint storm, no POST.
    await flushOutboxBatch(deps)
    await flushOutboxBatch(deps)
    expect(mint).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()

    // The admin enters the emailed code; useOutboxFlusher releases and flushes.
    elevated = true
    releaseElevationHolds()
    const result = await flushOutboxBatch(deps)

    expect(result).toMatchObject({ accepted: 1 })
    expect(await outboxPendingCount()).toBe(0)
  })

  it("rechecks a held project in the background after membership changes", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1", { projectId: "project" }))
    const mint = vi.fn().mockResolvedValueOnce(ELEVATION_403).mockResolvedValue({ token: "member", status: 200 })
    const post = vi.fn().mockResolvedValue(jsonResponse({ accepted: [{ id: "e1" }], rejected: [] }))
    const deps = { getTokenForFile: mint, fetchImpl: post }
    const now = vi.spyOn(Date, "now")
    try {
      await flushOutboxBatch(deps)
      expect(await readOutboxCounts()).toMatchObject({ verificationHold: { projectId: "project" } })
      expect(post).not.toHaveBeenCalled()
      now.mockReturnValue(Date.now() + 301_000)
      await flushOutboxBatch(deps)
      expect(post).toHaveBeenCalledTimes(1)
      expect(await readOutboxCounts()).toEqual({ count: 0, failed: 0 })
    } finally {
      now.mockRestore()
    }
  })

  it("re-holds after a release when the session is still not elevated (one mint, no loop)", async () => {
    await enqueueOutboxEvent(makeEvent("e1", "f1", { projectId: "burmese-ot" }))
    const mint = vi.fn(async (): Promise<TokenMintResult> => ELEVATION_403)
    const deps = { getTokenForFile: mint, fetchImpl: vi.fn() as unknown as typeof fetch }

    await flushOutboxBatch(deps)
    releaseElevationHolds() // e.g. Retry now, without verifying
    await flushOutboxBatch(deps)
    await flushOutboxBatch(deps)

    expect(mint).toHaveBeenCalledTimes(2)
    expect((await peekPendingOutboxBatch(10)).map((r) => r.id)).toEqual(["e1"])
  })

  it("holds per account: another stored account's events for the same project still mint", async () => {
    await enqueueOutboxEvent(makeEvent("admin-edit", "f1", { projectId: "burmese-ot" }), { ownerKey: "admin" })
    await enqueueOutboxEvent(makeEvent("member-edit", "f1", { projectId: "burmese-ot" }), { ownerKey: "member" })
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ accepted: [{ id: "member-edit" }], rejected: [] }),
    )

    await flushOutboxBatch({
      getTokenForFile: async () => ELEVATION_403,
      ownerScope: { ownerKey: "admin", isSessionCurrent: async () => true },
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    const memberMint = vi.fn(async (): Promise<TokenMintResult> => ({ token: "member-tok", status: 200 }))
    const result = await flushOutboxBatch({
      getTokenForFile: memberMint,
      ownerScope: { ownerKey: "member", isSessionCurrent: async () => true },
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(memberMint).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ accepted: 1 })
    expect(await outboxPendingCount({ ownerKey: "admin" })).toBe(1)
  })

  it("a held backlog larger than the peek window does not hide the events behind it", async () => {
    // 201 held rows overflow MAX_BATCH * 2; without skipping them inside the
    // peek, the next project would never come into view.
    for (let i = 0; i < 201; i++) {
      await enqueueOutboxEvent(makeEvent(`held-${i}`, "fA", { projectId: "burmese-ot" }))
    }
    await enqueueOutboxEvent(makeEvent("behind", "fB", { projectId: "member-project" }))
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ accepted: [{ id: "behind" }], rejected: [] }),
    )

    const result = await flushOutboxBatch({
      getTokenForFile: async (projectId) =>
        projectId === "burmese-ot" ? ELEVATION_403 : { token: "tok", status: 200 },
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(result).toMatchObject({ accepted: 1 })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).events.map((e: CqrsRawEvent) => e.id))
      .toEqual(["behind"])
  })
})

describe("AQU-3033 cross-tab batch flush serialization", () => {
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks")

  beforeEach(async () => {
    _eventSeq = 0
    await resetIdb()
  })

  afterEach(() => {
    if (originalLocks) {
      Object.defineProperty(navigator, "locks", originalLocks)
    } else {
      Object.defineProperty(navigator, "locks", { value: undefined, configurable: true })
    }
  })

  it("serializes against another tab holding OUTBOX_BATCH_FLUSH_LOCK so the same batch is not double-POSTed", async () => {
    const locks = new FakeLocks()
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true })

    await enqueueOutboxEvents([makeEvent("e1", "f1"), makeEvent("e2", "f1")])

    // Simulate Tab A already inside OUTBOX_BATCH_FLUSH_LOCK posting [e1, e2].
    let releaseTabA!: () => void
    let tabAEntered!: () => void
    const tabAReady = new Promise<void>((resolve) => { tabAEntered = resolve })
    const tabAFlushing = locks.request(OUTBOX_BATCH_FLUSH_LOCK, { mode: "exclusive" }, async () => {
      tabAEntered()
      await new Promise<void>((resolve) => { releaseTabA = resolve })
      // Tab A finishes its POST and removes the accepted records from shared IDB.
      await removeOutboxEvents(["e1", "e2"])
    })
    await tabAReady

    // Tab B calls inline flushOutboxBatch while Tab A holds the cross-tab batch lock.
    const tabBFetch = vi.fn()
    const tabBFlush = flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: tabBFetch as unknown as typeof fetch,
    })

    // Tab B must wait behind Tab A rather than peeking and POSTing in parallel.
    await Promise.resolve()
    expect(tabBFetch).not.toHaveBeenCalled()

    releaseTabA()
    await tabAFlushing
    const result = await tabBFlush

    // Once Tab A releases the lock, Tab B peeks an empty outbox and POSTs nothing.
    expect(result).toMatchObject({ posted: 0, accepted: 0, networkError: false })
    expect(tabBFetch).not.toHaveBeenCalled()
  })

  it("does not deadlock when called inside useOutboxFlusher's leader lock and falls back if Web Locks rejects", async () => {
    const locks = new FakeLocks()
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true })

    await enqueueOutboxEvent(makeEvent("e1", "f1"))
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ accepted: [{ id: "e1" }], rejected: [] }),
    )

    // Holding the long-lived leader lock must not block OUTBOX_BATCH_FLUSH_LOCK.
    const leaderResult = await locks.request(FLUSH_LOCK, { mode: "exclusive" }, () =>
      flushOutboxBatch({
        getTokenForFile: TOKEN_FN,
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    )
    expect(leaderResult).toMatchObject({ posted: 1, accepted: 1 })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // If the Web Locks API rejects before entering the callback (e.g. SecurityError),
    // fall back to running unlocked instead of dropping the flush.
    Object.defineProperty(navigator, "locks", {
      value: {
        request: () => Promise.reject(new DOMException("SecurityError", "SecurityError")),
      },
      configurable: true,
    })
    await enqueueOutboxEvent(makeEvent("e2", "f1"))
    fetchMock.mockResolvedValueOnce(jsonResponse({ accepted: [{ id: "e2" }], rejected: [] }))
    const fallbackResult = await flushOutboxBatch({
      getTokenForFile: TOKEN_FN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    expect(fallbackResult).toMatchObject({ posted: 1, accepted: 1 })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
