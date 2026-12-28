// Desktop: an approval made offline waits in LiveStore's queue, not in the
// outbox. It must still count as the reader's own, or Undo refuses it ("it was
// changed since") and the line reads "Not validated" once its row is redrawn.
import { makeInMemoryAdapter } from "@livestore/adapter-web"
import { createStorePromise, type Store } from "@livestore/livestore"
import { act, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { editStepHandlers, type EditStepContext } from "@/lib/history/edit-steps"
import { events, schema } from "@/lib/offline/schema"

const h = vi.hoisted(() => ({ store: null as unknown }))
vi.mock("@/context/OfflineStoreContext", () => ({
  useOfflineStore: () => ({ store: h.store, loading: false, error: null }),
}))
vi.mock("@/lib/sync/sync-worker-url", () => ({ syncWorkerHttpOrigin: () => "https://sync.example.com" }))

import { useCellsAuditStatsWithOverlay } from "./useCellsAuditStatsWithOverlay"

const originalFetch = global.fetch
let store: Store<typeof schema>
let seq = 0

const row = (id: string, kind: "target.cell.commit" | "cell.validate" | "cell.unvalidate", payload: object, at = 1_000) =>
  events.eventQueued({
    id, projectId: "p1", fileId: "f1", cellId: "c1", kind, payload, parentId: null, author: "ann",
    schemaVersion: 1, clientTs: new Date(at), createdAt: new Date(at),
  })

const open = (lane = "") => {
  const { result } = renderHook(() => useCellsAuditStatsWithOverlay({
    enabled: true, projectId: "p1", fileId: "f1", getTokenForFile, lane, outboxRecords: NO_OUTBOX,
  }))
  return Object.assign(
    () => result.current.byCellId.get("c1")?.activeValidators ?? [],
    { othersUnknown: () => result.current.byCellId.get("c1")?.othersUnknown },
  )
}
const getTokenForFile = async () => "jwt"
const NO_OUTBOX: [] = []

beforeEach(async () => {
  store = await createStorePromise({ schema, storeId: `audit-queue-${++seq}`, adapter: makeInMemoryAdapter() })
  h.store = store
  global.fetch = vi.fn().mockRejectedValue(new TypeError("Load failed")) as unknown as typeof fetch
})
afterEach(() => { global.fetch = originalFetch })

describe("approvals queued offline", () => {
  it("counts after a relaunch, even when it shares its edit's timestamp", async () => {
    // The queue promises no order. By id, or as stored here, the vote comes first.
    store.commit(row("a-vote", "cell.validate", { editEventId: "z-edit" }), row("z-edit", "target.cell.commit", { value: "Typed" }))
    const validators = open()
    await waitFor(() => expect(validators()).toEqual(["ann"]))
  })

  it("can be undone and redone before it is sent", async () => {
    store.commit(row("v1", "cell.validate", { editEventId: "head" }))
    const validators = open()
    await waitFor(() => expect(validators()).toEqual(["ann"]))

    let n = 1
    const ctx = {
      readTextVote: () => ({ editEventId: "head", voted: validators().includes("ann") }),
      setTextVote: async (_cell: string, _lane: string, editEventId: string, voted: boolean) => {
        n += 1
        act(() => { store.commit(row(`v${n}`, voted ? "cell.validate" : "cell.unvalidate", { editEventId }, n * 1_000)) })
      },
    } as unknown as EditStepContext
    const vote = editStepHandlers(ctx)["vote.text"]
    const step = { cellId: "c1", lane: "", voted: true, editEventId: "head" } as never

    const undone = await vote.undo(step)
    await waitFor(() => expect(validators()).toEqual([]))
    const redone = await vote.redo(step)
    await waitFor(() => expect(validators()).toEqual(["ann"]))
    expect([undone, redone]).toEqual([{ kind: "done" }, { kind: "done" }])
  })

  it("says when other people's approvals are unknown", async () => {
    store.commit(row("v1", "cell.validate", { editEventId: "head" }))
    const offline = open()
    await waitFor(() => expect(offline()).toEqual(["ann"]))
    expect(offline.othersUnknown()).toBe(true)

    global.fetch = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ cells: [], sparse: true }), { status: 200 })) as unknown as typeof fetch
    const online = open()
    await waitFor(() => expect(online()).toEqual(["ann"]))
    await waitFor(() => expect(online.othersUnknown()).toBeUndefined())
  })

  it("still counts in the stats handed to the store ahead of an outbox render", async () => {
    store.commit(row("v1", "cell.validate", { editEventId: "head" }))
    const { result } = renderHook(() => useCellsAuditStatsWithOverlay({
      enabled: true, projectId: "p1", fileId: "f1", getTokenForFile, outboxRecords: NO_OUTBOX,
    }))
    await waitFor(() => expect(result.current.byCellId.get("c1")?.activeValidators).toEqual(["ann"]))

    // Waivers always go through the outbox, so one line can wait in both queues.
    const waive = { id: "w1", schemaVersion: 1, kind: "cell.waive", projectId: "p1", fileId: "f1", cellId: "c1",
      author: "ann", clientTs: 2_000, payload: { ruleId: "r1" } } as const
    const ahead = result.current.auditStatsForOutbox([
      { id: "w1", enqueuedAt: 2_000, event: waive, attempts: 0, lastAttemptAt: null, lastError: null, status: "pending" },
    ])?.get("c1")
    expect(ahead?.waivers).toHaveLength(1)
    expect(ahead?.activeValidators).toEqual(["ann"])
    expect(result.current.auditStatsForOutbox([])).toBeNull()
  })

  it("lapses when the line is edited again, and stays out of other lanes", async () => {
    store.commit(row("v1", "cell.validate", { editEventId: "head" }))
    const validators = open()
    const spanish = open("es")
    await waitFor(() => expect(validators()).toEqual(["ann"]))
    expect(spanish()).toEqual([])

    act(() => { store.commit(row("e2", "target.cell.commit", { value: "Newer" }, 2_000)) })
    await waitFor(() => expect(validators()).toEqual([]))
  })

  it("holds steady while it is sent, and drops when it is refused", async () => {
    store.commit(row("v1", "cell.validate", { editEventId: "head" }))
    const validators = open()
    await waitFor(() => expect(validators()).toEqual(["ann"]))
    act(() => { store.commit(events.eventsDequeued({ ids: ["v1"] })) })
    expect(validators()).toEqual(["ann"])

    act(() => { store.commit(row("v2", "cell.validate", { editEventId: "head" }, 3_000)) })
    act(() => { store.commit(events.eventQueueStatusSet({ id: "v2", status: "failed" })) })
    await waitFor(() => expect(validators()).toEqual([]))
  })
})
