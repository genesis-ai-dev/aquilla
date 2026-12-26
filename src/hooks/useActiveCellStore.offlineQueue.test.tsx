// Edits queued offline must come back on screen when the desktop app is
// relaunched while still offline: a fresh hook has no optimistic shadows, and
// the `cells` table doesn't hold an edit until the server has accepted it.
import { makeInMemoryAdapter } from "@livestore/adapter-web"
import { createStorePromise, type Store } from "@livestore/livestore"
import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { events, schema } from "@/lib/offline/schema"
import type { OutboxRecord } from "@/lib/sync/outbox"

const h = vi.hoisted(() => ({ store: null as unknown, outbox: [] as unknown[] }))

vi.mock("@/lib/offline/is-tauri", () => ({ isTauriRuntime: () => true }))
vi.mock("@/context/OfflineStoreContext", () => ({
  useOfflineStore: () => ({ store: h.store, loading: false, error: null }),
}))
vi.mock("@/lib/sync/outbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sync/outbox")>()),
  peekOutboxShared: async () => h.outbox,
}))
vi.mock("@/lib/sync/cells-read", () => ({ streamFileCells: vi.fn(), fetchCellsByIds: vi.fn(), fetchCellsDelta: vi.fn() }))
vi.mock("@/lib/sync/cells-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sync/cells-cache")>()),
  readCellsCache: vi.fn(async () => null),
  scheduleCellsCacheWrite: vi.fn(),
  flushCellsCacheWrites: vi.fn(async () => undefined),
}))

import { summarizeBatchValidate } from "@/lib/review/batch-validate-summary"
import { resolveOpenCellCommitParent, shownTargetEventId } from "@/lib/sync/target-commit-parent"
import { useActiveCellStore } from "./useActiveCellStore"

let store: Store<typeof schema>
let seq = 0
let fileId = ""

const cell = (cellId: string, side: "source" | "target", value: string, eventId: string, targetLang = "") =>
  events.cellSynced({
    projectId: "p1", fileId, cellId, side, targetLang, laneId: null, value, valueHtml: null, eventId,
    sourceEventId: null, validated: false, aiDrafted: false, sequenceIndex: 0, canonicalRef: null, hidden: false,
  })

const queued = (id: string, cellId: string, value: string, over: { at?: number; targetLang?: string } = {}) =>
  events.eventQueued({
    id, projectId: "p1", fileId, cellId, kind: "target.cell.commit",
    payload: { value, valueHtml: `<p>${value}</p>`, ...(over.targetLang ? { targetLang: over.targetLang } : {}) },
    parentId: `source-${cellId}`, author: "alice", schemaVersion: 1,
    clientTs: new Date(over.at ?? 1_000), createdAt: new Date(over.at ?? 1_000),
  })

const outboxCommit = (id: string, cellId: string, value: string, at: number): OutboxRecord => ({
  id, enqueuedAt: at, attempts: 0, lastAttemptAt: null, lastError: null, status: "pending",
  event: {
    id, schemaVersion: 1, kind: "target.cell.commit", projectId: "p1", fileId, cellId,
    parentId: null, author: "alice", clientTs: at, payload: { value },
  },
})

const relaunch = (lane = "") =>
  renderHook(() => useActiveCellStore({
    projectId: "p1", fileId, username: "alice", getToken: async () => null, enabled: true, lane,
  })).result

type Hook = ReturnType<typeof relaunch>
const textOf = (hook: Hook, cellId: string) => hook.current.store.getCellView(cellId)?.translated

beforeEach(async () => {
  fileId = `f${++seq}`
  h.outbox = []
  h.store = store = await createStorePromise({ schema, storeId: `offline-queue-${seq}`, adapter: makeInMemoryAdapter() })
  store.commit(
    events.offlineProjectStatusSet({ projectId: "p1", status: "ready", syncedAt: new Date(), queueDepth: 0 }),
    cell("c1", "source", "Source 1", "source-c1"),
    cell("c2", "source", "Source 2", "source-c2"),
    cell("c2", "target", "Synced text", "target-c2"),
  )
})

describe("useActiveCellStore with edits queued offline", () => {
  it("shows them after a relaunch, in empty and already translated cells", async () => {
    store.commit(queued("q1", "c1", "Typed offline"), queued("q2", "c2", "Changed offline"))
    const hook = relaunch()

    await waitFor(() => expect(textOf(hook, "c1")).toBe("Typed offline"))
    expect(textOf(hook, "c2")).toBe("Changed offline")
    expect(hook.current.store.getFileProgressSnapshot()?.file.filledCount).toBe(2)
  })

  it("offers the newest queued edit as the parent of the next one", async () => {
    store.commit(queued("q2", "c1", "Second", { at: 2_000 }), queued("q1", "c1", "First", { at: 1_000 }))
    const hook = relaunch()

    await waitFor(() => expect(textOf(hook, "c1")).toBe("Second"))
    expect(hook.current.store.getPendingTargetEventId("c1", "")).toBe("q2")
    // Progress resolves these against the outbox, where a queued id never is.
    expect(hook.current.store.getPendingProgressEventIds()).toEqual([])
  })

  it("drops the saved html under a plain-text edit, so the editor opens on the new text", async () => {
    store.commit(
      events.cellSynced({
        projectId: "p1", fileId, cellId: "c2", side: "target", targetLang: "", laneId: null,
        value: "Synced text", valueHtml: "<p>Synced text</p>", eventId: "target-c2", sourceEventId: null,
        validated: false, aiDrafted: false, sequenceIndex: 0, canonicalRef: null, hidden: false,
      }),
      // What an AI draft, a replace or a copied passage queues: no valueHtml.
      events.eventQueued({
        id: "q1", projectId: "p1", fileId, cellId: "c2", kind: "target.cell.commit",
        payload: { value: "AI draft", ai_suggestion: true }, parentId: "target-c2", author: "alice",
        schemaVersion: 1, clientTs: new Date(1_000), createdAt: new Date(1_000),
      }),
    )
    const hook = relaunch()

    await waitFor(() => expect(textOf(hook, "c2")).toBe("AI draft"))
    expect(hook.current.store.getCellView("c2")?.translatedHtml).toBeUndefined()
  })

  it("chains a draft or replace on the queued edit, unless this tab knows a newer one", async () => {
    store.commit(queued("q2", "c2", "Changed offline"))
    const hook = relaunch()
    await waitFor(() => expect(textOf(hook, "c2")).toBe("Changed offline"))

    const cell = hook.current.store.getCellView("c2")!
    expect(cell.targetEventId).toBe("target-c2")
    // What an approval of the text on screen names.
    expect(shownTargetEventId(cell)).toBe("q2")
    const parent = (tabHeads: (string | undefined)[], lane = "") =>
      resolveOpenCellCommitParent({ cell, lane, tabHeads, overlay: hook.current.store })
    expect(parent([undefined, undefined])).toBe("q2")
    expect(parent([undefined, "just-drafted"])).toBe("just-drafted")
    expect(parent([], "es")).toBe("target-c2")
  })

  it("gives batch validate the queued edit, then the synced one once it lands", async () => {
    store.commit(queued("q2", "c2", "Changed offline"))
    const hook = relaunch()
    await waitFor(() => expect(textOf(hook, "c2")).toBe("Changed offline"))

    const voteOnC2 = () => {
      const { validatable } = summarizeBatchValidate(hook.current.store.getAllSummaries(), {
        username: "bob", myScopes: [], activeLane: "",
      })
      const c2 = validatable.find((c) => c.id === "c2")
      return c2 && shownTargetEventId(c2)
    }
    expect(voteOnC2()).toBe("q2")

    act(() => {
      store.commit(cell("c2", "target", "Changed offline", "q2"), events.eventsDequeued({ ids: ["q2"] }))
    })
    await waitFor(() => expect(hook.current.store.getCellView("c2")?.targetEventId).toBe("q2"))
    expect(voteOnC2()).toBe("q2")
  })

  it("keeps the text while the edit lands in the cells table", async () => {
    store.commit(queued("q1", "c1", "Typed offline"))
    const hook = relaunch()
    await waitFor(() => expect(textOf(hook, "c1")).toBe("Typed offline"))

    act(() => store.commit(events.eventsDequeued({ ids: ["q1"] }), cell("c1", "target", "Typed offline", "q1")))
    await waitFor(() => expect(hook.current.store.getPendingTargetEventId("c1", "")).toBeNull())
    expect(textOf(hook, "c1")).toBe("Typed offline")
  })

  it("ignores an edit queued for another lane, and one the server refused", async () => {
    store.commit(
      queued("q1", "c1", "Texto", { targetLang: "es" }),
      queued("q2", "c2", "Refused"),
      queued("q3", "c1", "Visible"),
      events.eventQueueStatusSet({ id: "q2", status: "failed" }),
    )
    const hook = relaunch()

    await waitFor(() => expect(textOf(hook, "c1")).toBe("Visible"))
    expect(textOf(hook, "c2")).toBe("Synced text")
  })

  it("shows whichever is newer when the outbox also holds an edit of the cell", async () => {
    h.outbox = [outboxCommit("o1", "c1", "Outbox newer", 2_000), outboxCommit("o2", "c2", "Outbox older", 1_000)]
    store.commit(queued("q1", "c1", "Queue older", { at: 1_000 }), queued("q2", "c2", "Queue newer", { at: 2_000 }))
    const hook = relaunch()

    await waitFor(() => expect(textOf(hook, "c1")).toBe("Outbox newer"))
    expect(textOf(hook, "c2")).toBe("Queue newer")
  })
})
