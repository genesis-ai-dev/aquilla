import { makeInMemoryAdapter } from "@livestore/adapter-web"
import { createStorePromise, type Store } from "@livestore/livestore"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  forgetRescuedFromOfflineQueue,
  forgetStallRescueForTests,
  markRescuedFromOfflineQueue,
} from "@/lib/sync/offline-stall-rescue"
import { readQueuedTargetCommits, subscribeToQueuedTargetCommits } from "./queued-edits"
import { events, schema } from "./schema"

let store: Store<typeof schema>
let seq = 0

beforeEach(async () => {
  store = await createStorePromise({ schema, storeId: `queued-edits-${++seq}`, adapter: makeInMemoryAdapter() })
})
afterEach(() => forgetStallRescueForTests())

const queued = (id: string, over: { cellId?: string; fileId?: string; projectId?: string; kind?: string; at?: number } = {}) =>
  events.eventQueued({
    id,
    projectId: over.projectId ?? "p1",
    fileId: over.fileId ?? "f1",
    cellId: over.cellId ?? "c1",
    kind: over.kind ?? "target.cell.commit",
    payload: { value: `text ${id}` },
    parentId: null,
    author: "alice",
    schemaVersion: 1,
    clientTs: new Date(over.at ?? 1_000),
    createdAt: new Date(over.at ?? 1_000),
  })

const ids = () => readQueuedTargetCommits(store, "p1", "f1").map((commit) => commit.id)

describe("readQueuedTargetCommits", () => {
  it("returns only this file's commits, oldest first", () => {
    store.commit(
      queued("late", { at: 3_000 }),
      queued("early", { at: 2_000 }),
      queued("validate", { kind: "cell.validate" }),
      queued("other-file", { fileId: "f2" }),
      queued("other-project", { projectId: "p2" }),
    )
    expect(ids()).toEqual(["early", "late"])
  })

  it("keeps a row being sent, and leaves out refused and rescued ones", () => {
    store.commit(
      queued("flushing"),
      queued("refused"),
      queued("rescued"),
      events.eventQueueStatusSet({ id: "flushing", status: "flushing" }),
      events.eventQueueStatusSet({ id: "refused", status: "failed" }),
    )
    markRescuedFromOfflineQueue([{ id: "rescued", projectId: "p1" }])
    expect(ids()).toEqual(["flushing"])
  })

  it("answers with nothing once the store has shut down", async () => {
    store.commit(queued("q1"))
    await store.shutdownPromise()
    expect(ids()).toEqual([])
  })
})

describe("subscribeToQueuedTargetCommits", () => {
  it("fires when a row is queued, sent or rescued, until unsubscribed", () => {
    const onChange = vi.fn()
    const unsubscribe = subscribeToQueuedTargetCommits(store, "p1", "f1", onChange)
    const firesOn = (change: () => void) => {
      onChange.mockClear()
      change()
      return onChange.mock.calls.length > 0
    }
    expect(firesOn(() => store.commit(queued("q1")))).toBe(true)
    expect(firesOn(() => markRescuedFromOfflineQueue([{ id: "q1", projectId: "p1" }]))).toBe(true)
    expect(firesOn(() => forgetRescuedFromOfflineQueue(["q1"]))).toBe(true)
    expect(firesOn(() => store.commit(events.eventsDequeued({ ids: ["q1"] })))).toBe(true)
    unsubscribe()
    expect(firesOn(() => store.commit(queued("q2")))).toBe(false)
  })
})
