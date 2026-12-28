import { describe, it, expect, beforeEach, vi } from "vitest"
import { makeInMemoryAdapter } from "@livestore/adapter-web"
import { createStorePromise, type Store } from "@livestore/livestore"
import { schema, tables, events, cellRowId, DEFAULT_LANE_KEY, localLaneKey } from "./schema"
import { createOfflineSyncAdapter, MAX_FLUSH_BATCH, type MintToken } from "./sync-adapter"
import { __resetConflictsForTests, getConflictDetails, getConflicts } from "./conflicts"
import { subscribeStaleSiblings } from "@/lib/sync/stale-siblings"
import { catchUpProject } from "./catch-up"
import { isProjectUnavailable, resetProjectAccessForTests } from "./project-access"
import { subscribeToDiscardedOfflineCommits } from "./refused-writes"
import {
  forgetStallRescueForTests,
  isRescuedFromOfflineQueue,
  holdJournalUntilPersisted,
  noteDiscardedFromOutbox,
  noteRescuedOutcomes,
  rescueUnpersistedOfflineWrites,
} from "@/lib/sync/offline-stall-rescue"
import type { OutboxRecord } from "@/lib/sync/outbox"

// The catch-up pull reads over real HTTP; these tests are about the socket and
// the flush, so stub it (catch-up.test.ts covers it). The row-mapping helpers
// stay real — applyRows uses them.
vi.mock("./catch-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./catch-up")>()),
  catchUpProject: vi.fn(async () => ({ filesChecked: 0, rowsChanged: 0 })),
}))

// ── Fake WebSocket harness (mirrors src/lib/sync/ws-reconciler.test.ts) ────

class FakeWebSocket {
  static instances: FakeWebSocket[] = []
  static OPEN = 1
  static CLOSED = 3
  readyState = 0
  url: string
  sent: string[] = []
  onopen: ((this: WebSocket) => void) | null = null
  onmessage: ((ev: MessageEvent) => void) | null = null
  onclose: ((ev: CloseEvent) => void) | null = null
  onerror: ((ev: Event) => void) | null = null

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.call(this as unknown as WebSocket)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  receive(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent)
  }

  close(code = 1000, reason = ""): void {
    this.readyState = FakeWebSocket.CLOSED
    this.onclose?.({ code, reason, wasClean: code === 1000 } as CloseEvent)
  }
}

const FakeWsCtor = FakeWebSocket as unknown as typeof WebSocket

async function drainMicrotasks(times = 3): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve()
}

/** Lets an adapter built with `frameCoalesceMs: 0` land its buffered live frames. */
async function landFrames(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

let store: Store<typeof schema>
let storeId = 0

beforeEach(async () => {
  storeId += 1
  store = await createStorePromise({
    schema,
    storeId: `sync-adapter-test-${storeId}`,
    adapter: makeInMemoryAdapter(),
    disableDevtools: true,
    batchUpdates: (run) => run(),
  })
  FakeWebSocket.instances.length = 0
  __resetConflictsForTests()
  resetProjectAccessForTests()
  vi.mocked(catchUpProject).mockClear()
})

const okMint: MintToken = async () => ({ token: "tok-1", status: null })

describe("createOfflineSyncAdapter", () => {
  it("mints a token scoped to a locally synced file and opens the project WS", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const mintToken = vi.fn(okMint)

    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
    })

    await drainMicrotasks()
    expect(mintToken).toHaveBeenCalledWith("proj1", "file1")
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(FakeWebSocket.instances[0].url).toContain("proj1")
    expect(FakeWebSocket.instances[0].url).toContain("token=tok-1")

    adapter.close()
  })

  it("writes event.applied rows into the cells table", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      frameCoalesceMs: 0,
    })

    await drainMicrotasks()
    const ws = FakeWebSocket.instances[0]
    ws.open()

    ws.receive({
      t: "event.applied",
      id: "evt-1",
      kind: "target.cell.commit",
      project: "proj1",
      file: "file1",
      rows: [
        {
          cellId: "GEN 1:1",
          side: "target",
          value: "En el principio",
          valueHtml: null,
          eventId: "evt-1",
          sourceEventId: "src-evt-1",
          validated: false,
          aiDrafted: false,
          sequenceIndex: 0,
          canonicalRef: "GEN.1.1",
        },
      ],
    })
    await landFrames()

    const row = store.query(
      tables.cells.select().where({ id: cellRowId("proj1", "file1", "GEN 1:1", "target", DEFAULT_LANE_KEY) }).first(),
    )
    expect(row).toMatchObject({ value: "En el principio", eventId: "evt-1" })

    adapter.close()
  })

  it("dequeues and marks a conflict when the server reports a stale sibling over WS", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    store.commit(
      events.eventQueued({
        id: "q1",
        projectId: "proj1",
        fileId: "file1",
        cellId: "GEN 1:1",
        kind: "target.cell.commit",
        payload: { value: "stale write" },
        parentId: "old-head",
        author: "dev@local.test",
        schemaVersion: 1,
        clientTs: new Date(),
        createdAt: new Date(),
      }),
    )

    // onOpen also triggers a flush of the newly-queued row; stub fetch so
    // that race doesn't make a real network call before the WS frame below
    // exercises the code path this test actually cares about.
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ accepted: [], rejected: [], stale: [] }), { status: 200 }))
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    await drainMicrotasks()
    const ws = FakeWebSocket.instances[0]
    ws.open()
    // The flush triggered by onOpen would also fire; give it a tick, then
    // simulate the server's stale rejection arriving over the socket.
    await drainMicrotasks()
    const heard: unknown[] = []
    const unsubscribe = subscribeStaleSiblings((entries) => heard.push(...entries))
    ws.receive({ t: "event.stale", id: "q1", reason: "parent mismatch" })

    expect(store.query(tables.eventQueue.select().where({ id: "q1" }).first())).toBeUndefined()
    expect(getConflicts().has(cellRowId("proj1", "file1", "GEN 1:1", "target", DEFAULT_LANE_KEY))).toBe(true)
    // Once the winner has been read into the local copy (or the pull ran).
    await waitFor(() => heard.length > 0)
    expect(heard).toEqual([{ id: "q1", fileId: "file1", cellId: "GEN 1:1" }])
    unsubscribe()

    adapter.close()
  })
})

describe("flushNow", () => {
  it("POSTs pending queue rows and dequeues accepted ones", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    store.commit(
      events.eventQueued({
        id: "q1",
        projectId: "proj1",
        fileId: "file1",
        cellId: "GEN 1:1",
        kind: "target.cell.commit",
        payload: { value: "hola" },
        parentId: "head-1",
        author: "dev@local.test",
        schemaVersion: 1,
        clientTs: new Date(),
        createdAt: new Date(),
      }),
    )

    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ accepted: [{ id: "q1" }], rejected: [], stale: [] }), { status: 200 }),
    )

    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    await drainMicrotasks()

    await adapter.flushNow()

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe("https://sync.example.com/events")
    const body = JSON.parse(init.body as string) as { events: Array<{ id: string; author: string }> }
    expect(body.events).toHaveLength(1)
    expect(body.events[0]).toMatchObject({ id: "q1", author: "dev@local.test", kind: "target.cell.commit" })

    expect(store.query(tables.eventQueue.select().where({ id: "q1" }).first())).toBeUndefined()

    adapter.close()
  })

  it("sends a parent before its child when the clock ran backwards between them", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const now = Date.now()
    const queue = (id: string, parentId: string, value: string, at: number) =>
      store.commit(
        events.eventQueued({
          id,
          projectId: "proj1",
          fileId: "file1",
          cellId: "GEN 1:1",
          kind: "target.cell.commit",
          payload: { value },
          parentId,
          author: "dev@local.test",
          schemaVersion: 1,
          clientTs: new Date(at),
          createdAt: new Date(at),
        }),
      )
    // The child is stamped a minute before its parent; an unrelated cell's
    // write sits between them and keeps its place.
    queue("parent", "head-1", "first", now)
    queue("child", "parent", "second", now - 60_000)
    store.commit(
      events.eventQueued({
        id: "other",
        projectId: "proj1",
        fileId: "file1",
        cellId: "GEN 1:2",
        kind: "target.cell.commit",
        payload: { value: "x" },
        parentId: "head-2",
        author: "dev@local.test",
        schemaVersion: 1,
        clientTs: new Date(now - 30_000),
        createdAt: new Date(now - 30_000),
      }),
    )

    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ accepted: [{ id: "parent" }, { id: "child" }, { id: "other" }], rejected: [], stale: [] }), { status: 200 }),
    )
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    await drainMicrotasks()

    await adapter.flushNow()

    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    const body = JSON.parse(init.body as string) as { events: Array<{ id: string }> }
    expect(body.events.map((e) => e.id)).toEqual(["parent", "child", "other"])

    adapter.close()
  })

  it.each([
    [403, "role too low for target.cell.commit"],
    [422, 'unknown lane "fr"; name an existing lane with laneId, or create the lane first'],
    [400, "event missing fileId"],
  ])("keeps a write the server refuses with %i as failed, not dequeued", async (status, reason) => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    queueCommit("q1")

    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ accepted: [], rejected: [{ id: "q1", status, reason }], stale: [] }), { status: 200 }),
    )
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    await drainMicrotasks()

    await adapter.flushNow()

    expect(store.query(tables.eventQueue.select().where({ id: "q1" }).first())).toMatchObject({ status: "failed" })
    adapter.close()
  })

  it("marks a conflict and dequeues on a stale flush result", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    store.commit(events.cellSynced({
      projectId: "proj1", fileId: "file1", cellId: "GEN 1:1", side: "source", targetLang: "", laneId: null,
      value: "In the beginning", valueHtml: null, eventId: "src-1", sourceEventId: null,
      validated: false, aiDrafted: false, sequenceIndex: 0, canonicalRef: "GEN 1:1", hidden: false,
    }))
    store.commit(
      events.eventQueued({
        id: "q1",
        projectId: "proj1",
        fileId: "file1",
        cellId: "GEN 1:1",
        kind: "target.cell.commit",
        payload: { value: "hola" },
        parentId: "stale-head",
        author: "dev@local.test",
        schemaVersion: 1,
        clientTs: new Date(),
        createdAt: new Date(),
      }),
    )

    // Per CLAUDE.md's AD-2 head-CAS contract, a stale sibling is "logged,
    // 200-accepted, and reported in stale[]" — its id appears in BOTH
    // `accepted` and `stale`, never in `stale` alone. Confirmed against a
    // real local sync-worker (manual smoke test); modeling them as disjoint
    // here previously masked an ordering bug in flushQueue.
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          accepted: [{ id: "q1" }],
          rejected: [],
          stale: [{ id: "q1", fileId: "file1", cellId: "GEN 1:1" }],
        }),
        { status: 200 },
      ),
    )

    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    await drainMicrotasks()

    const heard: unknown[] = []
    const unsubscribe = subscribeStaleSiblings((entries) => heard.push(...entries))

    await adapter.flushNow()

    expect(store.query(tables.eventQueue.select().where({ id: "q1" }).first())).toBeUndefined()
    expect(getConflicts().has(cellRowId("proj1", "file1", "GEN 1:1", "target", DEFAULT_LANE_KEY))).toBe(true)
    // WHY: the editor must hear it, or it keeps the losing text and chains the
    // cell's next edit on the loser, which is then logged stale too (found in
    // the desktop app, 2026-12-15).
    await waitFor(() => heard.length > 0)
    expect(heard).toEqual([{ id: "q1", fileId: "file1", cellId: "GEN 1:1" }])
    // And the conflict keeps the offline text so the badge can quote it.
    // With the lane it was made in (default here), and the reference the
    // toast names it by — cell ids are UUIDs.
    expect([...getConflictDetails().values()][0]).toMatchObject({
      cellId: "GEN 1:1", value: "hola", eventIds: ["q1"], targetLang: "", label: "GEN 1:1",
    })

    unsubscribe()
    adapter.close()
  })

  describe("a stale write's winner reaches the local copy before the editor hears of the loss", () => {
    // The editor re-reads a cell from the local copy on desktop, and a queued
    // write never touches the copy's row. Told before the winner landed, it
    // found the row as it was before going offline (`h0`), showed that older
    // text and chained the next edit on `h0` — logged stale again.
    function seedStaleCell(): void {
      store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
      store.commit(events.cellSynced({
        projectId: "proj1", fileId: "file1", cellId: "GEN 1:1", side: "target", targetLang: "", laneId: null,
        value: "before going offline", valueHtml: null, eventId: "h0", sourceEventId: null,
        validated: false, aiDrafted: false, sequenceIndex: 0, canonicalRef: "GEN 1:1", hidden: false,
      }))
      store.commit(events.eventQueued({
        id: "q1", projectId: "proj1", fileId: "file1", cellId: "GEN 1:1", kind: "target.cell.commit",
        payload: { value: "mine, offline" }, parentId: "h0", author: "dev@local.test", schemaVersion: 1,
        clientTs: new Date(), createdAt: new Date(),
      }))
    }
    const staleResponse = () => new Response(JSON.stringify({
      accepted: [{ id: "q1" }], rejected: [], stale: [{ id: "q1", fileId: "file1", cellId: "GEN 1:1" }],
    }), { status: 200 })
    const targetRow = () => store.query(
      tables.cells.select().where({ id: cellRowId("proj1", "file1", "GEN 1:1", "target", DEFAULT_LANE_KEY) }).first(),
    )

    it("reads the cell's winning row and lands it first", async () => {
      seedStaleCell()
      const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "POST") return staleResponse()
        expect(url).toContain("/projects/proj1/files/file1/cells?cellIds=GEN+1%3A1")
        return new Response(JSON.stringify({
          cells: [{
            cellId: "GEN 1:1", side: "target", targetLang: "", value: "theirs, online", valueHtml: null,
            eventId: "w1", sourceEventId: null, validated: false, aiDrafted: false, sequenceIndex: 0,
            canonicalRef: "GEN 1:1",
          }],
        }), { status: 200 })
      })
      const adapter = createOfflineSyncAdapter({
        projectId: "proj1", store, mintToken: okMint, baseUrl: "https://sync.example.com",
        webSocketCtor: FakeWsCtor, fetchImpl: fetchImpl as unknown as typeof fetch,
      })
      await drainMicrotasks()

      const seenOnNotice: unknown[] = []
      const unsubscribe = subscribeStaleSiblings(() => seenOnNotice.push(targetRow()?.eventId))
      await adapter.flushNow()

      expect(seenOnNotice).toEqual(["w1"])
      expect(targetRow()).toMatchObject({ value: "theirs, online", eventId: "w1" })
      unsubscribe()
      adapter.close()
    })

    it("falls back to the full pull when the targeted read fails, still before telling the editor", async () => {
      seedStaleCell()
      const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "POST" ? staleResponse() : new Response("boom", { status: 503 }))
      const adapter = createOfflineSyncAdapter({
        projectId: "proj1", store, mintToken: okMint, baseUrl: "https://sync.example.com",
        webSocketCtor: FakeWsCtor, fetchImpl: fetchImpl as unknown as typeof fetch,
      })
      await drainMicrotasks()
      vi.mocked(catchUpProject).mockClear()

      const pulledBeforeNotice: boolean[] = []
      const unsubscribe = subscribeStaleSiblings(() => pulledBeforeNotice.push(vi.mocked(catchUpProject).mock.calls.length > 0))
      await adapter.flushNow()

      await waitFor(() => pulledBeforeNotice.length > 0)
      expect(pulledBeforeNotice).toEqual([true])
      unsubscribe()
      adapter.close()
    })

    // WHY: after a month offline the full pull can take minutes; the rest of
    // the queue must not wait behind it (review of #2402).
    it("doesn't hold the queue while the fallback pull runs", async () => {
      seedStaleCell()
      const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "POST" ? staleResponse() : new Response("boom", { status: 503 }))
      let finishPull: () => void = () => {}
      vi.mocked(catchUpProject).mockImplementation(() => new Promise((resolve) => {
        finishPull = () => resolve({ filesChecked: 0, rowsChanged: 0 } as Awaited<ReturnType<typeof catchUpProject>>)
      }))
      const adapter = createOfflineSyncAdapter({
        projectId: "proj1", store, mintToken: okMint, baseUrl: "https://sync.example.com",
        webSocketCtor: FakeWsCtor, fetchImpl: fetchImpl as unknown as typeof fetch,
      })
      await drainMicrotasks()

      const heard: unknown[] = []
      const unsubscribe = subscribeStaleSiblings((entries) => heard.push(...entries))
      await adapter.flushNow()
      // The flush is done; the editor hears only once the pull has landed the winner.
      expect(heard).toEqual([])
      finishPull()
      await waitFor(() => heard.length > 0)
      expect(heard).toEqual([{ id: "q1", fileId: "file1", cellId: "GEN 1:1" }])
      unsubscribe()
      adapter.close()
      vi.mocked(catchUpProject).mockImplementation(async () => ({ filesChecked: 0, rowsChanged: 0 }) as Awaited<ReturnType<typeof catchUpProject>>)
    })

    // WHY: a write still queued in the cell's lane is the editor's newer
    // pending head, and the landing skipped the cell — announcing the loss
    // there wiped text typed after it and showed the pre-offline row
    // (review of #2402). It comes back stale in its own turn.
    it("leaves out a cell that still has a write queued in the same lane", async () => {
      seedStaleCell()
      const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          // Typed while the POST was in flight, chained on the loser.
          store.commit(events.eventQueued({
            id: "q2", projectId: "proj1", fileId: "file1", cellId: "GEN 1:1", kind: "target.cell.commit",
            payload: { value: "typed after" }, parentId: "q1", author: "dev@local.test", schemaVersion: 1,
            clientTs: new Date(), createdAt: new Date(),
          }))
          return staleResponse()
        }
        return new Response(JSON.stringify({
          cells: [{
            cellId: "GEN 1:1", side: "target", targetLang: "", value: "theirs, online", valueHtml: null,
            eventId: "w1", sourceEventId: null, validated: false, aiDrafted: false, sequenceIndex: 0,
            canonicalRef: "GEN 1:1",
          }],
        }), { status: 200 })
      })
      const adapter = createOfflineSyncAdapter({
        projectId: "proj1", store, mintToken: okMint, baseUrl: "https://sync.example.com",
        webSocketCtor: FakeWsCtor, fetchImpl: fetchImpl as unknown as typeof fetch,
        flushDebounceMs: 60_000,
      })
      await drainMicrotasks()

      const heard: unknown[] = []
      const unsubscribe = subscribeStaleSiblings((entries) => heard.push(...entries))
      await adapter.flushNow()

      expect(heard).toEqual([])
      // Still a conflict: the badge is how the user gets the offline text back.
      expect(getConflicts().has(cellRowId("proj1", "file1", "GEN 1:1", "target", DEFAULT_LANE_KEY))).toBe(true)
      unsubscribe()
      adapter.close()
    })

    // WHY: the targeted read is paged (500 rows by default). A cell on an
    // unread page has no rows in the response, and landing treats that as
    // deleted — a project with several lanes lost lines from the local copy
    // (review of #2402).
    it("asks for the largest page and follows nextCursor before landing", async () => {
      seedStaleCell()
      const reads: string[] = []
      const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "POST") return staleResponse()
        reads.push(url)
        const source = {
          cellId: "GEN 1:1", side: "source", targetLang: null, value: "In the beginning", valueHtml: null,
          eventId: "s1", sourceEventId: null, validated: false, aiDrafted: false, sequenceIndex: 0,
          canonicalRef: "GEN 1:1",
        }
        const target = {
          cellId: "GEN 1:1", side: "target", targetLang: "", value: "theirs, online", valueHtml: null,
          eventId: "w1", sourceEventId: null, validated: false, aiDrafted: false, sequenceIndex: 0,
          canonicalRef: "GEN 1:1",
        }
        return new URL(url).searchParams.has("cursor")
          ? new Response(JSON.stringify({ cells: [target], nextCursor: null }), { status: 200 })
          : new Response(JSON.stringify({ cells: [source], nextCursor: "page-2" }), { status: 200 })
      })
      const adapter = createOfflineSyncAdapter({
        projectId: "proj1", store, mintToken: okMint, baseUrl: "https://sync.example.com",
        webSocketCtor: FakeWsCtor, fetchImpl: fetchImpl as unknown as typeof fetch,
      })
      await drainMicrotasks()
      await adapter.flushNow()

      expect(reads).toHaveLength(2)
      expect(new URL(reads[0]).searchParams.get("limit")).toBe("2000")
      expect(new URL(reads[1]).searchParams.get("cursor")).toBe("page-2")
      expect(targetRow()).toMatchObject({ value: "theirs, online", eventId: "w1" })
      adapter.close()
    })

    // WHY: the pull swallows its own failures. Told anyway, the editor
    // dropped its pending head, re-read the pre-offline row and chained the
    // next edit on the loser again (review of #2402).
    it("tells the editor only once a pull has actually succeeded", async () => {
      seedStaleCell()
      const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "POST" ? staleResponse() : new Response("boom", { status: 503 }))
      vi.mocked(catchUpProject).mockRejectedValueOnce(new Error("offline again"))
      const adapter = createOfflineSyncAdapter({
        projectId: "proj1", store, mintToken: okMint, baseUrl: "https://sync.example.com",
        webSocketCtor: FakeWsCtor, fetchImpl: fetchImpl as unknown as typeof fetch,
      })
      await drainMicrotasks()

      const heard: unknown[] = []
      const unsubscribe = subscribeStaleSiblings((entries) => heard.push(...entries))
      await adapter.flushNow()
      await waitFor(() => vi.mocked(catchUpProject).mock.calls.length > 0)
      await landFrames()
      expect(heard).toEqual([])

      await adapter.catchUpNow()
      expect(heard).toEqual([{ id: "q1", fileId: "file1", cellId: "GEN 1:1" }])
      unsubscribe()
      adapter.close()
    })

    // WHY: found walking the fix in the desktop app — the winner came in over
    // the live socket while the pull failed, and the editor, still untold,
    // would have chained the next edit on the loser.
    it("tells the editor as soon as a live frame lands the winner, without waiting for a pull", async () => {
      seedStaleCell()
      const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "POST" ? staleResponse() : new Response("boom", { status: 503 }))
      // Every pull fails, the one the socket's open runs included.
      vi.mocked(catchUpProject).mockRejectedValue(new Error("offline again"))
      const adapter = createOfflineSyncAdapter({
        projectId: "proj1", store, mintToken: okMint, baseUrl: "https://sync.example.com",
        webSocketCtor: FakeWsCtor, fetchImpl: fetchImpl as unknown as typeof fetch, frameCoalesceMs: 0,
      })
      await drainMicrotasks()
      const ws = FakeWebSocket.instances[0]
      ws.open()

      const heard: unknown[] = []
      const unsubscribe = subscribeStaleSiblings((entries) => heard.push(...entries))
      await adapter.flushNow()
      await waitFor(() => vi.mocked(catchUpProject).mock.calls.length > 0)
      await landFrames()
      expect(heard).toEqual([])

      ws.receive({
        t: "event.applied", id: "w1", kind: "target.cell.commit", project: "proj1", file: "file1",
        rows: [{
          cellId: "GEN 1:1", side: "target", targetLang: "", value: "theirs, online", valueHtml: null,
          eventId: "w1", sourceEventId: null, validated: false, aiDrafted: false, sequenceIndex: 0,
          canonicalRef: "GEN 1:1",
        }],
      })
      await waitFor(() => heard.length > 0)
      expect(heard).toEqual([{ id: "q1", fileId: "file1", cellId: "GEN 1:1" }])
      expect(targetRow()).toMatchObject({ eventId: "w1" })
      unsubscribe()
      adapter.close()
      vi.mocked(catchUpProject).mockImplementation(async () => ({ filesChecked: 0, rowsChanged: 0 }) as Awaited<ReturnType<typeof catchUpProject>>)
    })

    // WHY: a pull already running when the loser left the queue may have read
    // its file while the loser still protected the lane, and so never landed
    // the winner; announcing on its success showed the pre-offline row
    // (review of #2402). Only a pull that began after the dequeue may announce.
    it("doesn't let a pull that began before the loss announce it", async () => {
      seedStaleCell()
      const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "POST" ? staleResponse() : new Response("boom", { status: 503 }))
      let finishFirstPull: () => void = () => {}
      vi.mocked(catchUpProject)
        .mockImplementationOnce(() => new Promise((resolve) => {
          finishFirstPull = () => resolve({ filesChecked: 0, rowsChanged: 0 } as Awaited<ReturnType<typeof catchUpProject>>)
        }))
        .mockImplementation(async () => ({ filesChecked: 0, rowsChanged: 0 }) as Awaited<ReturnType<typeof catchUpProject>>)
      const adapter = createOfflineSyncAdapter({
        projectId: "proj1", store, mintToken: okMint, baseUrl: "https://sync.example.com",
        webSocketCtor: FakeWsCtor, fetchImpl: fetchImpl as unknown as typeof fetch,
      })
      await drainMicrotasks()
      vi.mocked(catchUpProject).mockClear()

      const pullsAtNotice: number[] = []
      const unsubscribe = subscribeStaleSiblings(() => pullsAtNotice.push(vi.mocked(catchUpProject).mock.calls.length))
      const firstPull = adapter.catchUpNow()
      await waitFor(() => vi.mocked(catchUpProject).mock.calls.length === 1)
      await adapter.flushNow()
      finishFirstPull()
      await firstPull
      await waitFor(() => pullsAtNotice.length > 0)
      // Announced by the follow-up pull, not the one already running.
      expect(pullsAtNotice).toEqual([2])
      unsubscribe()
      adapter.close()
    })

    // WHY: a live frame landing while the targeted read was out was then
    // overwritten by the read's older rows; the editor showed stale text and
    // chained the next edit on it (review of #2402).
    it("doesn't overwrite a newer row a live frame landed while the read was out", async () => {
      seedStaleCell()
      const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "POST") return staleResponse()
        FakeWebSocket.instances[0].receive({
          t: "event.applied", id: "w2", kind: "target.cell.commit", project: "proj1", file: "file1",
          rows: [{
            cellId: "GEN 1:1", side: "target", targetLang: "", value: "newer, from a peer", valueHtml: null,
            eventId: "w2", sourceEventId: null, validated: false, aiDrafted: false, sequenceIndex: 0,
            canonicalRef: "GEN 1:1",
          }],
        })
        await landFrames()
        return new Response(JSON.stringify({
          cells: [{
            cellId: "GEN 1:1", side: "target", targetLang: "", value: "theirs, online", valueHtml: null,
            eventId: "w1", sourceEventId: null, validated: false, aiDrafted: false, sequenceIndex: 0,
            canonicalRef: "GEN 1:1",
          }],
        }), { status: 200 })
      })
      const adapter = createOfflineSyncAdapter({
        projectId: "proj1", store, mintToken: okMint, baseUrl: "https://sync.example.com",
        webSocketCtor: FakeWsCtor, fetchImpl: fetchImpl as unknown as typeof fetch, frameCoalesceMs: 0,
      })
      await drainMicrotasks()
      FakeWebSocket.instances[0].open()

      const heard: unknown[] = []
      const unsubscribe = subscribeStaleSiblings((entries) => heard.push(...entries))
      await adapter.flushNow()
      await waitFor(() => heard.length > 0)

      expect(targetRow()).toMatchObject({ value: "newer, from a peer", eventId: "w2" })
      expect(heard).toEqual([{ id: "q1", fileId: "file1", cellId: "GEN 1:1" }])
      unsubscribe()
      adapter.close()
    })

    // WHY: a queued validation holds the lane but is accepted, never stale,
    // so nothing announced the loser it held back (review of #2402).
    it("announces a held cell once the write holding it leaves the queue", async () => {
      seedStaleCell()
      const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          store.commit(events.eventQueued({
            id: "v1", projectId: "proj1", fileId: "file1", cellId: "GEN 1:1", kind: "cell.validate",
            payload: {}, parentId: null, author: "dev@local.test", schemaVersion: 1,
            clientTs: new Date(), createdAt: new Date(),
          }))
          return staleResponse()
        }
        return new Response(JSON.stringify({
          cells: [{
            cellId: "GEN 1:1", side: "target", targetLang: "", value: "theirs, online", valueHtml: null,
            eventId: "w1", sourceEventId: null, validated: false, aiDrafted: false, sequenceIndex: 0,
            canonicalRef: "GEN 1:1",
          }],
        }), { status: 200 })
      })
      const adapter = createOfflineSyncAdapter({
        projectId: "proj1", store, mintToken: okMint, baseUrl: "https://sync.example.com",
        webSocketCtor: FakeWsCtor, fetchImpl: fetchImpl as unknown as typeof fetch,
        flushDebounceMs: 60_000,
      })
      await drainMicrotasks()

      const heard: unknown[] = []
      const noticed: unknown[] = []
      const unsubscribe = subscribeStaleSiblings((entries) => {
        heard.push(...entries)
        noticed.push(targetRow()?.eventId)
      })
      await adapter.flushNow()
      expect(heard).toEqual([])

      // The validation is accepted and leaves the queue.
      store.commit(events.eventDequeued({ id: "v1" }))
      await waitFor(() => heard.length > 0)
      expect(heard).toEqual([{ id: "q1", fileId: "file1", cellId: "GEN 1:1" }])
      expect(noticed).toEqual(["w1"])
      unsubscribe()
      adapter.close()
    })
  })

  // A sync token is scoped to one file and the server 403s events for any
  // other file, so a single first-file token stranded offline edits to every
  // other file as "failed" (reproduced in the Tauri app, 2026-10-14).
  it("flushes each file's queued writes under a token minted for that file", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    store.commit(events.fileSynced({ id: "file2", projectId: "proj1", name: "Exodus", type: "usfm", sequenceIndex: 1 }))
    for (const [id, fileId] of [["q1", "file1"], ["q2", "file2"]] as const) {
      store.commit(
        events.eventQueued({
          id,
          projectId: "proj1",
          fileId,
          cellId: "1:1",
          kind: "target.cell.commit",
          payload: { value: "hola" },
          parentId: "head-1",
          author: "dev@local.test",
          schemaVersion: 1,
          clientTs: new Date(),
          createdAt: new Date(),
        }),
      )
    }
    const mintToken = vi.fn<MintToken>(async (_projectId, fileId) => ({ token: `tok-${fileId}`, status: null }))
    // Behaves like the server: refuses any event whose file the token isn't scoped to.
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const token = (init.headers as Record<string, string>).Authorization.replace("Bearer tok-", "")
      const evs = (JSON.parse(init.body as string) as { events: Array<{ id: string; fileId: string }> }).events
      return new Response(
        JSON.stringify({
          accepted: evs.filter((e) => e.fileId === token).map((e) => ({ id: e.id })),
          rejected: evs
            .filter((e) => e.fileId !== token)
            .map((e) => ({ id: e.id, status: 403, reason: "token scoped to different file" })),
          stale: [],
        }),
        { status: 200 },
      )
    })

    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    await drainMicrotasks()
    await adapter.flushNow()

    const posted = fetchImpl.mock.calls.map(([, init]) => ({
      auth: (init.headers as Record<string, string>).Authorization,
      ids: (JSON.parse(init.body as string) as { events: Array<{ id: string }> }).events.map((e) => e.id),
    }))
    expect(posted).toEqual(
      expect.arrayContaining([
        { auth: "Bearer tok-file1", ids: ["q1"] },
        { auth: "Bearer tok-file2", ids: ["q2"] },
      ]),
    )
    expect(store.query(tables.eventQueue.select().where({ projectId: "proj1" }))).toHaveLength(0)

    adapter.close()
  })

  it("leaves the queue pending when no local file exists yet to scope a token", async () => {
    store.commit(
      events.eventQueued({
        id: "q1",
        projectId: "proj1",
        fileId: "file1",
        cellId: "GEN 1:1",
        kind: "target.cell.commit",
        payload: { value: "hola" },
        parentId: "head-1",
        author: "dev@local.test",
        schemaVersion: 1,
        clientTs: new Date(),
        createdAt: new Date(),
      }),
    )
    const fetchImpl = vi.fn()

    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    await drainMicrotasks()

    await adapter.flushNow()

    expect(fetchImpl).not.toHaveBeenCalled()
    expect(store.query(tables.eventQueue.select().where({ id: "q1" }).first())).toMatchObject({ status: "pending" })

    adapter.close()
  })
})

// ── Flush triggering (AQU-1003 follow-up) ─────────────────────────────────
//
// The adapter used to flush ONLY from the reconciler's `onOpen`. On a desktop
// that is online and stays connected, the socket never reopens, so offline-
// routed writes (OFFLINE_ROUTABLE_KINDS in src/lib/sync/outbox.ts) sat in
// `event_queue` indefinitely while downstream kept working over the same open
// socket — "Tauri pulls changes down but never pushes them up".

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out")
    await new Promise((r) => setTimeout(r, 5))
  }
}

function queueCommit(id: string): void {
  store.commit(
    events.eventQueued({
      id,
      projectId: "proj1",
      fileId: "file1",
      cellId: "GEN 1:1",
      kind: "target.cell.commit",
      payload: { value: "hola" },
      parentId: "head-1",
      author: "dev@local.test",
      schemaVersion: 1,
      clientTs: new Date(),
      createdAt: new Date(),
    }),
  )
}

describe("flush triggering", () => {
  it("flushes a newly queued write without waiting for a reconnect", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ accepted: [{ id: "q1" }] }), { status: 200 }),
    )

    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
    })
    await drainMicrotasks()
    // The socket is already open and stays open — exactly the state in which
    // the old reconnect-only trigger never fired again.
    FakeWebSocket.instances[0].open()
    await drainMicrotasks()
    fetchImpl.mockClear()

    queueCommit("q1")

    await waitFor(() => fetchImpl.mock.calls.length > 0)
    expect(store.query(tables.eventQueue.select().where({ id: "q1" }).first())).toBeUndefined()

    adapter.close()
  })

  it("coalesces writes that land together into one POST", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ accepted: [{ id: "q1" }, { id: "q2" }] }), { status: 200 }),
    )

    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 30,
    })
    await drainMicrotasks()
    fetchImpl.mockClear()

    queueCommit("q1")
    queueCommit("q2")

    await waitFor(() => store.query(tables.eventQueue.select()).length === 0)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    const body = JSON.parse(init.body as string) as { events: Array<{ id: string }> }
    expect(body.events.map((e) => e.id)).toEqual(["q1", "q2"])

    adapter.close()
  })

  it("retries a failed flush on a backoff rather than spinning", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const fetchImpl = vi.fn(async () => {
      throw new Error("offline")
    })

    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
      minFlushRetryMs: 20,
      maxFlushRetryMs: 500,
    })
    await drainMicrotasks()
    fetchImpl.mockClear()

    queueCommit("q1")

    // Retried at ~20ms, ~40ms, ~80ms: several attempts, nowhere near the
    // thousands a re-entrant subscription→flush→revert loop would produce.
    await waitFor(() => fetchImpl.mock.calls.length >= 2)
    await new Promise((r) => setTimeout(r, 150))
    expect(fetchImpl.mock.calls.length).toBeLessThan(12)
    expect(store.query(tables.eventQueue.select().where({ id: "q1" }).first())).toMatchObject({
      status: "pending",
    })

    adapter.close()
  })

  it("leaves rows rescued into IndexedDB to the HTTP flusher, without spinning on them", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    queueCommit("q1")
    queueCommit("q2")
    // The leader stalled before persisting q1, so it was copied to IndexedDB.
    holdJournalUntilPersisted([{ id: "q1", event: { projectId: "proj1" } } as OutboxRecord], () => () => {}, () => {}, () => {})
    expect(await rescueUnpersistedOfflineWrites(async () => {})).toBe(true)

    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ accepted: [{ id: "q2" }] }), { status: 200 }))
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
      // q1's IndexedDB copy hasn't uploaded yet.
      outbox: { has: async (ids) => new Set(ids.filter((id) => id === "q1")), subscribe: () => () => {} },
    })
    try {
      await waitFor(() => fetchImpl.mock.calls.length > 0)
      await new Promise((r) => setTimeout(r, 50))

      expect(fetchImpl).toHaveBeenCalledTimes(1)
      const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
      const body = JSON.parse(init.body as string) as { events: Array<{ id: string }> }
      expect(body.events.map((e) => e.id)).toEqual(["q2"])
      expect(store.query(tables.eventQueue.select("id"))).toEqual(["q1"])
    } finally {
      adapter.close()
      forgetStallRescueForTests()
    }
  })

  it("dequeues a rescued row once its IndexedDB copy has uploaded, and not before", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    queueCommit("q1")
    holdJournalUntilPersisted([{ id: "q1", event: { projectId: "proj1" } } as OutboxRecord], () => () => {}, () => {}, () => {})
    expect(await rescueUnpersistedOfflineWrites(async () => {})).toBe(true)

    // A fake outbox: q1 sits in IndexedDB until the HTTP flusher "uploads" it.
    const inOutbox = new Set(["q1"])
    const listeners = new Set<() => void>()
    const outbox = {
      has: vi.fn(async (ids: readonly string[]) => new Set(ids.filter((id) => inOutbox.has(id)))),
      subscribe: (cb: () => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    }
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ accepted: [] }), { status: 200 }))
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
      outbox,
    })
    try {
      await waitFor(() => outbox.has.mock.calls.length > 0)
      await new Promise((r) => setTimeout(r, 30))
      // Still in IndexedDB: the row stays, so the edit still counts as unsynced.
      expect(store.query(tables.eventQueue.select("id"))).toEqual(["q1"])
      expect(isRescuedFromOfflineQueue("q1")).toBe(true)

      inOutbox.delete("q1")
      for (const cb of listeners) cb()
      await waitFor(() => store.query(tables.eventQueue.select("id")).length === 0)
      expect(isRescuedFromOfflineQueue("q1")).toBe(false)
      // Never sent from the offline queue.
      expect(fetchImpl).not.toHaveBeenCalled()
    } finally {
      adapter.close()
      forgetStallRescueForTests()
    }
  })

  it.each([
    ["stale", { stale: ["q1"], refused: [] }],
    ["refused", { stale: [], refused: [{ id: "q1", status: 422 }] }],
  ] as const)("settles a rescued row whose IndexedDB copy came back %s as its own POST would have", async (outcome, outcomes) => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    queueCommit("q1")
    holdJournalUntilPersisted([{ id: "q1", event: { projectId: "proj1" } } as OutboxRecord], () => () => {}, () => {}, () => {})
    expect(await rescueUnpersistedOfflineWrites(async () => {})).toBe(true)

    const inOutbox = new Set(["q1"])
    const listeners = new Set<() => void>()
    const outbox = {
      has: vi.fn(async (ids: readonly string[]) => new Set(ids.filter((id) => inOutbox.has(id)))),
      subscribe: (cb: () => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    }
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ accepted: [] }), { status: 200 }))
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
      outbox,
    })
    try {
      await waitFor(() => outbox.has.mock.calls.length > 0)
      // The HTTP flusher records the outcome, then removes the copy.
      const handedBack = noteRescuedOutcomes(outcomes)
      expect(handedBack.has("q1")).toBe(outcome === "refused")
      inOutbox.delete("q1")
      for (const cb of listeners) cb()
      await waitFor(() => !isRescuedFromOfflineQueue("q1"))

      const conflicted = getConflicts().has(cellRowId("proj1", "file1", "GEN 1:1", "target", DEFAULT_LANE_KEY))
      if (outcome === "stale") {
        expect(store.query(tables.eventQueue.select("id"))).toEqual([])
        expect(conflicted).toBe(true)
      } else {
        // Back in the offline queue as refused, where Retry and Discard are.
        expect(store.query(tables.eventQueue.select("id", "status"))).toEqual([{ id: "q1", status: "failed" }])
        expect(conflicted).toBe(false)
      }
      // Never sent from the offline queue (a stale one's winner is read, not posted).
      expect(fetchImpl.mock.calls.filter((call) => (call as unknown[])[1]
        && ((call as unknown[])[1] as RequestInit).method === "POST")).toEqual([])
    } finally {
      adapter.close()
      forgetStallRescueForTests()
    }
  })

  // WHY: rescued rows were read back without the head they chained on, so a
  // live frame bringing the winner never released them; the editor kept the
  // losing pending head until a full pull (review of #2402).
  it("announces a rescued stale row as soon as a live frame lands its winner", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    queueCommit("q1")
    holdJournalUntilPersisted([{ id: "q1", event: { projectId: "proj1" } } as OutboxRecord], () => () => {}, () => {}, () => {})
    expect(await rescueUnpersistedOfflineWrites(async () => {})).toBe(true)

    const inOutbox = new Set(["q1"])
    const listeners = new Set<() => void>()
    const outbox = {
      has: vi.fn(async (ids: readonly string[]) => new Set(ids.filter((id) => inOutbox.has(id)))),
      subscribe: (cb: () => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    }
    // The targeted read fails and so does every pull: only the frame can land the winner.
    const fetchImpl = vi.fn(async () => new Response("boom", { status: 503 }))
    vi.mocked(catchUpProject).mockRejectedValue(new Error("offline again"))
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1", store, mintToken: okMint, baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor, fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1, frameCoalesceMs: 0, outbox,
    })
    const heard: unknown[] = []
    const unsubscribe = subscribeStaleSiblings((entries) => heard.push(...entries))
    try {
      await waitFor(() => FakeWebSocket.instances.length > 0)
      const ws = FakeWebSocket.instances[0]
      ws.open()
      await waitFor(() => outbox.has.mock.calls.length > 0)
      noteRescuedOutcomes({ stale: ["q1"], refused: [] })
      inOutbox.delete("q1")
      for (const cb of listeners) cb()
      await waitFor(() => !isRescuedFromOfflineQueue("q1"))
      await waitFor(() => vi.mocked(catchUpProject).mock.calls.length > 0)
      await landFrames()
      expect(heard).toEqual([])

      ws.receive({
        t: "event.applied", id: "w1", kind: "target.cell.commit", project: "proj1", file: "file1",
        rows: [{
          cellId: "GEN 1:1", side: "target", targetLang: "", value: "theirs, online", valueHtml: null,
          eventId: "w1", sourceEventId: null, validated: false, aiDrafted: false, sequenceIndex: 0,
          canonicalRef: "GEN 1:1",
        }],
      })
      await waitFor(() => heard.length > 0)
      expect(heard).toEqual([{ id: "q1", fileId: "file1", cellId: "GEN 1:1" }])
    } finally {
      unsubscribe()
      adapter.close()
      forgetStallRescueForTests()
      vi.mocked(catchUpProject).mockImplementation(async () => ({ filesChecked: 0, rowsChanged: 0 }) as Awaited<ReturnType<typeof catchUpProject>>)
    }
  })

  it("treats a rescued copy discarded from the outbox as discarded, not uploaded", async () => {
    // The IndexedDB copy was quarantined (whole-request 403 / retry budget
    // spent) and the user discarded it there. It leaves the outbox with no
    // server outcome; the editor must drop the discarded text it still shows,
    // as it does for a refused offline-queue row the user discards.
    vi.spyOn(console, "warn").mockImplementation(() => {})
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    queueCommit("q1")
    holdJournalUntilPersisted([{ id: "q1", event: { projectId: "proj1" } } as OutboxRecord], () => () => {}, () => {}, () => {})
    expect(await rescueUnpersistedOfflineWrites(async () => {})).toBe(true)

    const onDiscarded = vi.fn()
    const stopDiscards = subscribeToDiscardedOfflineCommits(store, "proj1", "file1", onDiscarded)
    const inOutbox = new Set(["q1"])
    const listeners = new Set<() => void>()
    const outbox = {
      has: vi.fn(async (ids: readonly string[]) => new Set(ids.filter((id) => inOutbox.has(id)))),
      subscribe: (cb: () => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    }
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ accepted: [] }), { status: 200 }))
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
      outbox,
    })
    try {
      await waitFor(() => outbox.has.mock.calls.length > 0)
      // Discarded in the outbox inspector, which notes it before removing.
      noteDiscardedFromOutbox(["q1"])
      inOutbox.delete("q1")
      for (const cb of listeners) cb()
      await waitFor(() => !isRescuedFromOfflineQueue("q1"))

      expect(onDiscarded).toHaveBeenCalledWith("GEN 1:1", "hola")
      expect(store.query(tables.eventQueue.select("id"))).toEqual([])
      expect(fetchImpl).not.toHaveBeenCalled()
    } finally {
      stopDiscards()
      adapter.close()
      forgetStallRescueForTests()
    }
  })

  it("leaves a rescued row's refusal to its IndexedDB copy when a POST from before the rescue is refused", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    queueCommit("q1")

    let answer: () => void = () => {}
    const fetchImpl = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = () =>
            resolve(
              new Response(
                JSON.stringify({ accepted: [], rejected: [{ id: "q1", status: 403, reason: "forbidden" }], stale: [] }),
                { status: 200 },
              ),
            )
        }),
    )
    // In IndexedDB only once rescued.
    let rescued = false
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
      outbox: { has: async (ids) => new Set(rescued ? ids : []), subscribe: () => () => {} },
    })
    try {
      await waitFor(() => fetchImpl.mock.calls.length > 0)
      holdJournalUntilPersisted([{ id: "q1", event: { projectId: "proj1" } } as OutboxRecord], () => () => {}, () => {}, () => {})
      expect(
        await rescueUnpersistedOfflineWrites(async () => {
          rescued = true
        }),
      ).toBe(true)

      answer()
      await new Promise((r) => setTimeout(r, 30))
      // Not "failed": that would list it as refused while counts and Retry skip it.
      expect(store.query(tables.eventQueue.select("status").where({ id: "q1" }))).not.toContain("failed")
      expect(isRescuedFromOfflineQueue("q1")).toBe(true)
    } finally {
      adapter.close()
      forgetStallRescueForTests()
    }
  })

  it("doesn't dequeue a rescued row while its IndexedDB copy is still being written", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    queueCommit("q1")
    holdJournalUntilPersisted([{ id: "q1", event: { projectId: "proj1" } } as OutboxRecord], () => () => {}, () => {}, () => {})

    const inOutbox = new Set<string>()
    const listeners = new Set<() => void>()
    const outbox = {
      has: vi.fn(async (ids: readonly string[]) => new Set(ids.filter((id) => inOutbox.has(id)))),
      subscribe: (cb: () => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    }
    // The copy is slow (a quota purge): q1 is marked rescued but not in IndexedDB yet.
    let landCopy = () => {}
    const rescue = rescueUnpersistedOfflineWrites(
      () => new Promise<void>((resolve) => {
        landCopy = () => {
          inOutbox.add("q1")
          resolve()
        }
      }),
    )
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: vi.fn() as unknown as typeof fetch,
      flushDebounceMs: 1,
      outbox,
    })
    try {
      await waitFor(() => isRescuedFromOfflineQueue("q1"))
      // Another edit's outbox write mid-copy.
      for (const cb of listeners) cb()
      await new Promise((r) => setTimeout(r, 30))
      expect(store.query(tables.eventQueue.select("id"))).toEqual(["q1"])

      landCopy()
      expect(await rescue).toBe(true)
      for (const cb of listeners) cb()
      await new Promise((r) => setTimeout(r, 30))
      // In IndexedDB now, waiting to upload: still counts as unsynced.
      expect(store.query(tables.eventQueue.select("id"))).toEqual(["q1"])
    } finally {
      adapter.close()
      forgetStallRescueForTests()
    }
  })

  it("after a restart, leaves rows that also have an IndexedDB copy to the HTTP flusher", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    // The leader persisted both before the restart; q1 had also been rescued.
    queueCommit("q1")
    queueCommit("q2")
    expect(isRescuedFromOfflineQueue("q1")).toBe(false)

    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ accepted: [{ id: "q2" }] }), { status: 200 }))
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
      outbox: { has: async (ids) => new Set(ids.filter((id) => id === "q1")), subscribe: () => () => {} },
    })
    try {
      await waitFor(() => fetchImpl.mock.calls.length > 0)
      await new Promise((r) => setTimeout(r, 30))
      expect(isRescuedFromOfflineQueue("q1")).toBe(true)
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
      const body = JSON.parse(init.body as string) as { events: Array<{ id: string }> }
      expect(body.events.map((e) => e.id)).toEqual(["q2"])
    } finally {
      adapter.close()
      forgetStallRescueForTests()
    }
  })

  it("forgets a rescued row once a POST that began before the rescue lands it", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    queueCommit("q1")

    let answer: () => void = () => {}
    const fetchImpl = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = () => resolve(new Response(JSON.stringify({ accepted: [{ id: "q1" }] }), { status: 200 }))
        }),
    )
    // Once rescued, q1's IndexedDB copy waits to upload, so release keeps the row.
    let rescued = false
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
      outbox: { has: async (ids) => new Set(rescued ? ids : []), subscribe: () => () => {} },
    })
    try {
      await waitFor(() => fetchImpl.mock.calls.length > 0)
      // The leader stalls mid-POST, and the rescue copies q1.
      holdJournalUntilPersisted([{ id: "q1", event: { projectId: "proj1" } } as OutboxRecord], () => () => {}, () => {}, () => {})
      expect(
        await rescueUnpersistedOfflineWrites(async () => {
          rescued = true
        }),
      ).toBe(true)
      expect(isRescuedFromOfflineQueue("q1")).toBe(true)

      answer()
      await waitFor(() => store.query(tables.eventQueue.select("id")).length === 0)
      // Nothing left to leave alone, so hasPending is back on its cheap path.
      await waitFor(() => !isRescuedFromOfflineQueue("q1"))
    } finally {
      adapter.close()
      forgetStallRescueForTests()
    }
  })

  it("stops watching the outbox once closed", async () => {
    let subscribed = 0
    const outbox = {
      has: async () => new Set<string>(),
      subscribe: () => {
        subscribed += 1
        return () => {
          subscribed -= 1
        }
      },
    }
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      outbox,
    })
    expect(subscribed).toBe(1)
    adapter.close()
    expect(subscribed).toBe(0)
  })

  it("stops flushing once closed", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ accepted: [{ id: "q1" }] }), { status: 200 }),
    )

    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 10,
    })
    await drainMicrotasks()
    fetchImpl.mockClear()

    adapter.close()
    queueCommit("q1")
    await new Promise((r) => setTimeout(r, 60))

    expect(fetchImpl).not.toHaveBeenCalled()
    expect(store.query(tables.eventQueue.select().where({ id: "q1" }).first())).toMatchObject({
      status: "pending",
    })
  })
})

describe("flush on construction", () => {
  it("sends work queued by a previous session without waiting for the socket", async () => {
    // The relaunch case: the app was closed with unsynced writes still in
    // `event_queue`. Nothing opens the FakeWebSocket here and nothing calls
    // flushNow(), so the POST can only come from the construction-time arm.
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    queueCommit("q1")

    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ accepted: [{ id: "q1" }] }), { status: 200 }),
    )

    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
    })

    await waitFor(() => fetchImpl.mock.calls.length > 0)
    expect(FakeWebSocket.instances[0].readyState).not.toBe(FakeWebSocket.OPEN)
    expect(store.query(tables.eventQueue.select().where({ id: "q1" }).first())).toBeUndefined()

    adapter.close()
  })
})

describe("catch-up", () => {
  it("runs a catch-up on open, after the flush, with a minted token", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    queueCommit("q1")
    const order: string[] = []
    const fetchImpl = vi.fn(async () => {
      order.push("flush")
      return new Response(JSON.stringify({ accepted: [{ id: "q1" }] }), { status: 200 })
    })
    vi.mocked(catchUpProject).mockImplementation(async () => {
      order.push("catch-up")
      return { filesChecked: 1, rowsChanged: 0 }
    })

    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 10_000,
    })
    await drainMicrotasks()
    FakeWebSocket.instances[0].open()

    await waitFor(() => vi.mocked(catchUpProject).mock.calls.length > 0)
    expect(catchUpProject).toHaveBeenCalledWith(store, "proj1", "tok-1", undefined)
    expect(order).toEqual(["flush", "catch-up"])

    adapter.close()
  })

  it("coalesces catch-up requests made while one is running into one follow-up", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    let release: () => void = () => {}
    vi.mocked(catchUpProject).mockImplementation(
      () => new Promise((resolve) => (release = () => resolve({ filesChecked: 1, rowsChanged: 0 }))),
    )
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
    })

    const first = adapter.catchUpNow()
    await waitFor(() => vi.mocked(catchUpProject).mock.calls.length === 1)
    const second = adapter.catchUpNow()
    const third = adapter.catchUpNow()
    expect(third).toBe(second)

    release()
    await first
    await waitFor(() => vi.mocked(catchUpProject).mock.calls.length === 2)
    release()
    await second
    expect(catchUpProject).toHaveBeenCalledTimes(2)

    adapter.close()
  })

  it("catches up when a live frame reports a deleted file", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      frameCoalesceMs: 0,
    })
    await drainMicrotasks()
    const ws = FakeWebSocket.instances[0]
    // Not opened: onOpen runs its own catch-up, and only the frame's should count here.

    ws.receive({ t: "event.applied", id: "e0", kind: "file.create", project: "proj1", file: "file2" })
    await landFrames()
    expect(catchUpProject).not.toHaveBeenCalled()

    ws.receive({ t: "event.applied", id: "e1", kind: "file.delete", project: "proj1", file: "file1" })
    await landFrames()
    await waitFor(() => vi.mocked(catchUpProject).mock.calls.length > 0)
    expect(catchUpProject).toHaveBeenCalledWith(store, "proj1", "tok-1", undefined)

    adapter.close()
  })

  it("catches up when a live frame reports a restored file", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      frameCoalesceMs: 0,
    })
    await drainMicrotasks()
    const ws = FakeWebSocket.instances[0]
    // Not opened: onOpen runs its own catch-up, and only the frame's should count here.

    ws.receive({ t: "event.applied", id: "e1", kind: "file.restore", project: "proj1", file: "file1" })
    await landFrames()
    await waitFor(() => vi.mocked(catchUpProject).mock.calls.length > 0)
    expect(catchUpProject).toHaveBeenCalledWith(store, "proj1", "tok-1", undefined)

    adapter.close()
  })

  it("catches up when a live frame's rows were left out of a >200-cell write", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      frameCoalesceMs: 0,
    })
    await drainMicrotasks()
    const ws = FakeWebSocket.instances[0]
    // Not opened: onOpen runs its own catch-up, and only the frame's should count here.

    // A frame of a kind that never carries rows, and one with rows: no catch-up.
    ws.receive({ t: "event.applied", id: "e0", kind: "file.create", project: "proj1", file: "file1" })
    ws.receive({
      t: "event.applied",
      id: "e1",
      kind: "target.cell.commit",
      project: "proj1",
      file: "file1",
      cell: "GEN 1:1",
      serverSeq: 7,
      rows: [],
    })
    await landFrames()
    expect(catchUpProject).not.toHaveBeenCalled()

    // A peer's bulk edit: serverSeq, but rows omitted. A burst asks once.
    for (let i = 0; i < 3; i++) {
      ws.receive({
        t: "event.applied",
        id: `bulk-${i}`,
        kind: "target.cell.commit",
        project: "proj1",
        file: "file1",
        cell: `GEN 1:${i + 2}`,
        serverSeq: 8 + i,
      })
    }
    await landFrames()
    await waitFor(() => vi.mocked(catchUpProject).mock.calls.length > 0)
    expect(catchUpProject).toHaveBeenCalledTimes(1)
    expect(catchUpProject).toHaveBeenCalledWith(store, "proj1", "tok-1", undefined)

    adapter.close()
  })

  it("stores every target lane's rows from a live frame, keyed per lane (AQU-1614)", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      frameCoalesceMs: 0,
    })
    await drainMicrotasks()
    const ws = FakeWebSocket.instances[0]
    ws.open()

    const row = (targetLang: string, value: string) => ({
      cellId: "GEN 1:1",
      side: "target",
      targetLang,
      value,
      valueHtml: null,
      eventId: `evt-${targetLang || "default"}`,
      sourceEventId: null,
      validated: false,
      aiDrafted: false,
      sequenceIndex: 0,
      canonicalRef: null,
    })
    ws.receive({
      t: "event.applied",
      id: "evt-1",
      kind: "target.cell.commit",
      project: "proj1",
      file: "file1",
      rows: [row("", "In the beginning"), row("es", "En el principio")],
    })
    await landFrames()

    const laneRow = (laneKey: string) =>
      store.query(
        tables.cells.select().where({ id: cellRowId("proj1", "file1", "GEN 1:1", "target", laneKey) }).first(),
      )
    expect(laneRow(DEFAULT_LANE_KEY)).toMatchObject({
      value: "In the beginning",
      eventId: "evt-default",
      targetLang: "",
    })
    expect(laneRow(localLaneKey(null, "es"))).toMatchObject({
      value: "En el principio",
      eventId: "evt-es",
      targetLang: "es",
    })
    // The second lane no longer overwrites the first: two rows, not one.
    expect(store.query(tables.cells.select().where({ projectId: "proj1", fileId: "file1" }))).toHaveLength(2)

    adapter.close()
  })

  it("keys a live frame's row by lanes.id once the server sends one (AQU-1614)", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      frameCoalesceMs: 0,
    })
    await drainMicrotasks()
    const ws = FakeWebSocket.instances[0]
    ws.open()

    ws.receive({
      t: "event.applied",
      id: "evt-1",
      kind: "target.cell.commit",
      project: "proj1",
      file: "file1",
      rows: [
        {
          cellId: "GEN 1:1",
          side: "target",
          targetLang: "es",
          laneId: "lane-es",
          value: "En el principio",
          valueHtml: null,
          eventId: "evt-es",
          sourceEventId: null,
          validated: false,
          aiDrafted: false,
          sequenceIndex: 0,
          canonicalRef: null,
        },
      ],
    })
    await landFrames()

    expect(
      store.query(
        tables.cells.select().where({ id: cellRowId("proj1", "file1", "GEN 1:1", "target", "lane-es") }).first(),
      ),
    ).toMatchObject({ value: "En el principio", laneId: "lane-es", targetLang: "es" })

    adapter.close()
  })
})

describe("startup recovery", () => {
  it("re-sends rows a previous session left at 'flushing'", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    queueCommit("q1")
    store.commit(events.eventQueueStatusSet({ id: "q1", status: "flushing" }))
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ accepted: [{ id: "q1" }] }), { status: 200 }),
    )

    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
    })

    await waitFor(() => fetchImpl.mock.calls.length > 0)
    expect(store.query(tables.eventQueue.select().where({ id: "q1" }).first())).toBeUndefined()

    adapter.close()
  })
})

// Project gone server-side (deleted, access removed, archived, frozen): every
// mint 403s. Before, catch-up returned silently and the flush retried forever,
// leaving the local copy "ready" but stale with nothing telling the user.
describe("project no longer available on the server", () => {
  beforeEach(() => {
    vi.mocked(catchUpProject).mockImplementation(async () => ({ filesChecked: 0, rowsChanged: 0 }))
  })

  it("marks the project unavailable on a mint 403 and keeps its queued writes", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    queueCommit("q1")
    const mintToken = vi.fn<MintToken>(async () => ({ token: null, status: 403 }))
    const fetchImpl = vi.fn()

    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
      minFlushRetryMs: 10_000,
    })

    await waitFor(() => isProjectUnavailable("proj1"))
    await waitFor(() => store.query(tables.eventQueue.select().where({ id: "q1" }).first())?.status === "pending")
    expect(fetchImpl).not.toHaveBeenCalled()

    adapter.close()
  })

  it("clears the mark once a mint succeeds again (unarchived, access re-granted)", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    let status = 403
    const mintToken = vi.fn<MintToken>(async () =>
      status === 403 ? { token: null, status } : { token: "tok-1", status },
    )

    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      flushDebounceMs: 1,
    })
    await waitFor(() => isProjectUnavailable("proj1"))

    status = 200
    await adapter.catchUpNow()
    expect(isProjectUnavailable("proj1")).toBe(false)

    adapter.close()
  })

  it("does not treat an expired session or a server error as the project being gone", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    for (const status of [401, 503, null]) {
      const adapter = createOfflineSyncAdapter({
        projectId: "proj1",
        store,
        mintToken: async () => ({ token: null, status }),
        baseUrl: "https://sync.example.com",
        webSocketCtor: FakeWsCtor,
      })
      await adapter.catchUpNow()
      expect(isProjectUnavailable("proj1")).toBe(false)
      adapter.close()
    }
  })

  it("drops the mark when the adapter closes (offline copy removed)", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: async () => ({ token: null, status: 403 }),
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
    })
    await adapter.catchUpNow()
    expect(isProjectUnavailable("proj1")).toBe(true)

    adapter.close()
    expect(isProjectUnavailable("proj1")).toBe(false)
  })
})

describe("long offline stretches", () => {
  function fakeConnectivity(initial: boolean | null) {
    let online = initial
    const listeners = new Set<(online: boolean | null) => void>()
    return {
      current: () => online,
      subscribe(listener: (online: boolean | null) => void) {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      set(next: boolean) {
        online = next
        for (const listener of listeners) listener(next)
      },
    }
  }

  /** `count` writes, oldest first, inserted in reverse to prove the flush sorts. */
  function queueMany(count: number): string[] {
    const base = Date.parse("2026-10-01T00:00:00Z")
    const ids = Array.from({ length: count }, (_, i) => `q${String(i).padStart(4, "0")}`)
    for (const [i, id] of [...ids.entries()].reverse()) {
      store.commit(
        events.eventQueued({
          id,
          projectId: "proj1",
          fileId: "file1",
          cellId: `GEN 1:${i + 1}`,
          kind: "target.cell.commit",
          payload: { value: `v${i}` },
          parentId: `head-${i}`,
          author: "dev@local.test",
          schemaVersion: 1,
          clientTs: new Date(base + i * 1_000),
          createdAt: new Date(base + i * 1_000),
        }),
      )
    }
    return ids
  }

  const acceptAll = async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(init?.body as string) as { events: Array<{ id: string }> }
    return new Response(JSON.stringify({ accepted: body.events.map((e) => ({ id: e.id })) }), { status: 200 })
  }

  const postedIds = (fetchImpl: ReturnType<typeof vi.fn>) =>
    fetchImpl.mock.calls.map(([, init]) => (JSON.parse((init as RequestInit).body as string) as { events: Array<{ id: string }> }).events.map((e) => e.id))

  const statusWrites = (commit: { mock: { calls: unknown[][] } }) =>
    commit.mock.calls.filter(([e]) => (e as { name: string }).name === "v1.EventQueueStatusSet").length

  it("attempts nothing and writes nothing while offline, then sends it all on reconnect", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const connectivity = fakeConnectivity(false)
    const fetchImpl = vi.fn(acceptAll)
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
      minFlushRetryMs: 5,
      connectivity,
    })
    const commit = vi.spyOn(store, "commit")
    const ids = queueMany(3)

    await new Promise((r) => setTimeout(r, 80))
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(statusWrites(commit)).toBe(0)

    connectivity.set(true)
    await waitFor(() => store.query(tables.eventQueue.select()).length === 0)
    expect(postedIds(fetchImpl)).toEqual([ids])
    expect(statusWrites(commit)).toBe(0)

    adapter.close()
  })

  const appliedRow = (i: number, eventId: string) => ({
    cellId: `GEN 1:${i + 1}`,
    side: "target" as const,
    value: `v${i}`,
    valueHtml: null,
    eventId,
    sourceEventId: null,
    validated: false,
    aiDrafted: false,
    sequenceIndex: i,
    canonicalRef: null,
  })

  /** Accepts every event and returns its projected row, like the real POST /events. */
  const acceptAllWithRows = async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(init?.body as string) as { events: Array<{ id: string }> }
    return new Response(
      JSON.stringify({
        accepted: body.events.map((e) => ({ id: e.id })),
        applied: body.events.map((e) => ({
          t: "event.applied",
          id: e.id,
          kind: "target.cell.commit",
          project: "proj1",
          file: "file1",
          rows: [appliedRow(Number(e.id.slice(1)), e.id)],
        })),
      }),
      { status: 200 },
    )
  }

  it("lands everything one POST resolves in a single commit of batched events", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const connectivity = fakeConnectivity(false)
    const fetchImpl = vi.fn(acceptAllWithRows)
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
      connectivity,
    })
    queueMany(250)
    const commit = vi.spyOn(store, "commit")

    connectivity.set(true)
    await waitFor(() => store.query(tables.eventQueue.select()).length === 0, 5_000)

    expect(fetchImpl).toHaveBeenCalledTimes(2)
    const names = commit.mock.calls.map((args) => args.map((e) => (e as { name: string }).name))
    expect(names).toEqual([
      ["v1.EventsDequeued", "v2.CellsSynced"],
      ["v1.EventsDequeued", "v2.CellsSynced"],
    ])
    expect(store.query(tables.cells.select().where({ projectId: "proj1", side: "target" }))).toHaveLength(250)

    adapter.close()
  })

  it("writes nothing for a live echo of rows the flush already landed", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: vi.fn(acceptAllWithRows) as unknown as typeof fetch,
      flushDebounceMs: 1,
      frameCoalesceMs: 0,
    })
    await drainMicrotasks()
    const ws = FakeWebSocket.instances[0]
    ws.open()
    const [id] = queueMany(1)
    await waitFor(() => store.query(tables.eventQueue.select()).length === 0)
    const commit = vi.spyOn(store, "commit")

    const echo = { t: "event.applied", id, kind: "target.cell.commit", project: "proj1", file: "file1" }
    ws.receive({ ...echo, rows: [appliedRow(0, id)] })
    await landFrames()
    expect(commit).not.toHaveBeenCalled()

    // A row that did change still lands.
    ws.receive({ ...echo, id: "peer-1", rows: [{ ...appliedRow(0, "peer-1"), value: "peer edit" }] })
    await landFrames()
    expect(commit).toHaveBeenCalledTimes(1)
    expect(
      store.query(tables.cells.select().where({ id: cellRowId("proj1", "file1", "GEN 1:1", "target", DEFAULT_LANE_KEY) }).first()),
    ).toMatchObject({ value: "peer edit", eventId: "peer-1" })

    adapter.close()
  })

  it("lands a burst of live frames as one commit, dequeuing our own writes", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const connectivity = fakeConnectivity(false)
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      connectivity,
      frameCoalesceMs: 20,
    })
    await drainMicrotasks()
    const ws = FakeWebSocket.instances[0]
    ws.open()
    // Our writes, echoed while their POST is still in flight, plus a peer's.
    const ids = queueMany(50)
    const commit = vi.spyOn(store, "commit")
    for (const [i, id] of ids.entries()) {
      ws.receive({ t: "event.applied", id, kind: "target.cell.commit", project: "proj1", file: "file1", rows: [appliedRow(i, id)] })
    }
    ws.receive({ t: "event.applied", id: "peer-1", kind: "target.cell.commit", project: "proj1", file: "file1", rows: [appliedRow(60, "peer-1")] })
    expect(commit).not.toHaveBeenCalled()

    await waitFor(() => commit.mock.calls.length > 0)
    expect(commit.mock.calls.map((args) => args.map((e) => (e as { name: string }).name))).toEqual([
      ["v1.EventsDequeued", "v2.CellsSynced"],
    ])
    expect(store.query(tables.eventQueue.select())).toHaveLength(0)
    expect(store.query(tables.cells.select().where({ projectId: "proj1", side: "target" }))).toHaveLength(51)

    adapter.close()
  })

  it("drops buffered live frames when closed, so a removed copy stays removed", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      frameCoalesceMs: 10,
    })
    await drainMicrotasks()
    const ws = FakeWebSocket.instances[0]
    ws.open()
    ws.receive({ t: "event.applied", id: "peer-1", kind: "target.cell.commit", project: "proj1", file: "file1", rows: [appliedRow(0, "peer-1")] })
    adapter.close()

    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(store.query(tables.cells.select())).toHaveLength(0)
  })

  /** A fetch that holds its response until `release()`, so a test can act while the POST is out. */
  function heldFetch(serverSeq?: number) {
    let release!: () => void
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      await released
      const res = await acceptAllWithRows(url, init)
      if (serverSeq === undefined) return res
      const body = (await res.json()) as { applied: Array<Record<string, unknown>> }
      for (const frame of body.applied) frame.serverSeq = serverSeq
      return new Response(JSON.stringify(body), { status: 200 })
    })
    return { fetchImpl, release }
  }

  it("keeps a peer's newer row over our older one landing from a slow flush response", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const { fetchImpl, release } = heldFetch(5)
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
      frameCoalesceMs: 10_000,
    })
    await drainMicrotasks()
    const ws = FakeWebSocket.instances[0]
    ws.open()
    queueMany(1)
    await waitFor(() => fetchImpl.mock.calls.length > 0)

    // The server applied our write (seq 5), then the peer's (seq 6); the
    // peer's frame reaches us while our response is still on its way.
    ws.receive({
      t: "event.applied",
      id: "peer-1",
      kind: "target.cell.commit",
      project: "proj1",
      file: "file1",
      serverSeq: 6,
      rows: [{ ...appliedRow(0, "peer-1"), value: "peer edit" }],
    })
    release()
    await waitFor(() => store.query(tables.eventQueue.select()).length === 0)

    expect(
      store.query(tables.cells.select().where({ id: cellRowId("proj1", "file1", "GEN 1:1", "target", DEFAULT_LANE_KEY) }).first()),
    ).toMatchObject({ value: "peer edit", eventId: "peer-1" })

    adapter.close()
  })

  it("keeps a peer's newer row that already landed while a slow flush response was out", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const { fetchImpl, release } = heldFetch(5)
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
      frameCoalesceMs: 1,
    })
    await drainMicrotasks()
    const ws = FakeWebSocket.instances[0]
    ws.open()
    queueMany(1)
    await waitFor(() => fetchImpl.mock.calls.length > 0)

    // The peer's frame (seq 6) is landed by the coalesce timer before our
    // response (seq 5) comes back.
    ws.receive({
      t: "event.applied",
      id: "peer-1",
      kind: "target.cell.commit",
      project: "proj1",
      file: "file1",
      serverSeq: 6,
      rows: [{ ...appliedRow(0, "peer-1"), value: "peer edit" }],
    })
    const rowId = cellRowId("proj1", "file1", "GEN 1:1", "target", DEFAULT_LANE_KEY)
    await waitFor(() => store.query(tables.cells.select().where({ id: rowId }).first())?.eventId === "peer-1")
    release()
    await waitFor(() => store.query(tables.eventQueue.select()).length === 0)

    expect(store.query(tables.cells.select().where({ id: rowId }).first())).toMatchObject({
      value: "peer edit",
      eventId: "peer-1",
    })

    adapter.close()
  })

  it("lands nothing from a flush response that arrives after close", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const { fetchImpl, release } = heldFetch()
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
    })
    queueMany(1)
    await waitFor(() => fetchImpl.mock.calls.length > 0)
    const commit = vi.spyOn(store, "commit")

    adapter.close()
    release()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(commit).not.toHaveBeenCalled()
    expect(store.query(tables.cells.select())).toHaveLength(0)
  })

  it(`sends a big backlog oldest first, at most ${MAX_FLUSH_BATCH} per POST`, async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const connectivity = fakeConnectivity(false)
    const fetchImpl = vi.fn(acceptAll)
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
      connectivity,
    })
    const ids = queueMany(450)

    connectivity.set(true)
    await waitFor(() => store.query(tables.eventQueue.select()).length === 0, 5_000)
    const batches = postedIds(fetchImpl)
    expect(batches.map((b) => b.length)).toEqual([200, 200, 50])
    expect(batches.flat()).toEqual(ids)

    adapter.close()
  })

  // WHY: a field laptop's clock reset to an earlier date sorts a later edit
  // ahead of the one it chains on; sent in that order, the server logs the
  // user's newest text stale and keeps the older one.
  it("sends a queued edit after the edit it chains on, even when its clientTs is earlier", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const connectivity = fakeConnectivity(false)
    const fetchImpl = vi.fn(acceptAll)
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
      connectivity,
    })
    const edit = (id: string, parentId: string, at: string) =>
      events.eventQueued({
        id,
        projectId: "proj1",
        fileId: "file1",
        cellId: "GEN 1:1",
        kind: id.startsWith("v") ? "cell.validate" : "target.cell.commit",
        payload: id.startsWith("v") ? { editEventId: parentId } : { value: id },
        parentId: id.startsWith("v") ? null : parentId,
        author: "dev@local.test",
        schemaVersion: 1,
        clientTs: new Date(at),
        createdAt: new Date(at),
      })
    // e1 before the clock reset; e2 (on e1), its validation, then e3 (on e2) after it.
    store.commit(
      edit("e1", "server-head", "2026-12-01T10:00:00Z"),
      edit("e2", "e1", "2010-01-01T00:00:00Z"),
      edit("v2", "e2", "2010-01-01T00:00:01Z"),
      edit("e3", "e2", "2010-01-01T00:00:02Z"),
    )

    connectivity.set(true)
    await waitFor(() => store.query(tables.eventQueue.select()).length === 0, 5_000)
    expect(postedIds(fetchImpl).flat()).toEqual(["e1", "e2", "v2", "e3"])

    adapter.close()
  })

  it("stops at the first failed batch, keeping order, without touching row status", async () => {
    store.commit(events.fileSynced({ id: "file1", projectId: "proj1", name: "Genesis", type: "usfm", sequenceIndex: 0 }))
    const connectivity = fakeConnectivity(false)
    let call = 0
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      call += 1
      return call === 2 ? new Response("unavailable", { status: 503 }) : acceptAll(url, init)
    })
    const adapter = createOfflineSyncAdapter({
      projectId: "proj1",
      store,
      mintToken: okMint,
      baseUrl: "https://sync.example.com",
      webSocketCtor: FakeWsCtor,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      flushDebounceMs: 1,
      minFlushRetryMs: 60_000,
      connectivity,
    })
    const commit = vi.spyOn(store, "commit")
    const ids = queueMany(450)

    connectivity.set(true)
    await waitFor(() => fetchImpl.mock.calls.length === 2)
    await new Promise((r) => setTimeout(r, 50))
    expect(fetchImpl).toHaveBeenCalledTimes(2) // the third batch waits behind the second
    const left = store.query(tables.eventQueue.select()).map((r) => r.id).sort()
    expect(left).toEqual(ids.slice(200))
    expect(store.query(tables.eventQueue.select()).every((r) => r.status === "pending")).toBe(true)
    expect(statusWrites(commit)).toBe(0)

    adapter.close()
  })
})
