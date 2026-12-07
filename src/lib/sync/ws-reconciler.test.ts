import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import {
  buildProjectWsUrl,
  createLinkUpstreamChangedHandler,
  createReconnectResyncHandler,
  createScopedRefreshScheduler,
  CONNECTION_LIMIT_CLOSE_CODE,
  CONNECTION_SUPERSEDED_CLOSE_CODE,
  createWsReconciler,
  fileInventoryChanged,
  isOwnWriteEcho,
  isValidationEvent,
  parseProjectWsMessage,
  type ProjectWsServerMessage,
  type ScopedRefreshScope,
} from "./ws-reconciler"
import { buildFileScopedTokenFetcher } from "./cqrs-bridge"
import {
  applyRemoteFrame,
  attachContextualRun,
  getContextualRunProgress,
  getContextualRunState,
  resetContextualRunStore,
} from "@/lib/contextual/run-store"

// ── Fake WebSocket harness ────────────────────────────────────────────────

interface FakeWsHandlers {
  onopen?: (this: WebSocket) => void
  onmessage?: (ev: MessageEvent) => void
  onclose?: (ev: CloseEvent) => void
  onerror?: (ev: Event) => void
}

class FakeWebSocket {
  static instances: FakeWebSocket[] = []
  static OPEN = 1
  static CLOSED = 3
  readyState = 0
  url: string
  sent: string[] = []
  onopen: FakeWsHandlers["onopen"] | null = null
  onmessage: FakeWsHandlers["onmessage"] | null = null
  onclose: FakeWsHandlers["onclose"] | null = null
  onerror: FakeWsHandlers["onerror"] | null = null

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.call(this as unknown as WebSocket)
  }

  send(data: string): void {
    if (this.readyState !== FakeWebSocket.OPEN) {
      throw new Error("send called when not OPEN")
    }
    this.sent.push(data)
  }

  receive(payload: string): void {
    this.onmessage?.({ data: payload } as MessageEvent)
  }

  close(code = 1000, reason = ""): void {
    this.readyState = FakeWebSocket.CLOSED
    this.onclose?.({ code, reason, wasClean: code === 1000 } as CloseEvent)
  }

  errorOnce(): void {
    this.onerror?.({} as Event)
  }
}

// Make the fake satisfy the typeof WebSocket constraint loosely.
const FakeWsCtor = FakeWebSocket as unknown as typeof WebSocket

describe("buildProjectWsUrl", () => {
  it("upgrades https → wss and embeds token", () => {
    expect(buildProjectWsUrl("https://example.com", "proj-1", "tok")).toBe(
      "wss://example.com/parties/project-sync/proj-1?token=tok",
    )
  })

  it("upgrades http → ws for local dev", () => {
    expect(buildProjectWsUrl("http://127.0.0.1:8787", "p", null)).toBe(
      "ws://127.0.0.1:8787/parties/project-sync/p",
    )
  })

  it("accepts ws:// / wss:// inputs unchanged", () => {
    expect(buildProjectWsUrl("ws://localhost", "p", null)).toBe(
      "ws://localhost/parties/project-sync/p",
    )
  })

  it("appends user param so dev ALLOW_UNAUTHENTICATED identity matches the client", () => {
    expect(buildProjectWsUrl("http://localhost", "p", null, "ryder")).toBe(
      "ws://localhost/parties/project-sync/p?user=ryder",
    )
    expect(buildProjectWsUrl("https://example.com", "p", "tok", "ry der")).toBe(
      "wss://example.com/parties/project-sync/p?token=tok&user=ry%20der",
    )
  })

  it("appends the per-socket connId so the DO keys presence per connection", () => {
    expect(buildProjectWsUrl("https://example.com", "p", "tok", null, "conn-abc-123")).toBe(
      "wss://example.com/parties/project-sync/p?token=tok&connId=conn-abc-123",
    )
  })
})

describe("parseProjectWsMessage", () => {
  it("parses event.applied", () => {
    const msg = parseProjectWsMessage(
      JSON.stringify({
        t: "event.applied",
        id: "evt-1",
        kind: "target.cell.commit",
        project: "p",
        file: "f",
        cell: "c",
      }),
    )
    expect(msg).toEqual({
      t: "event.applied",
      id: "evt-1",
      kind: "target.cell.commit",
      project: "p",
      file: "f",
      cell: "c",
    })
  })

  it("passes `by` through on event.applied so own-write banner suppression can fire", () => {
    // ProjectWorkspace guards `msg.by === currentUsername` to avoid popping
    // the "changed elsewhere" banner when our own commit bounces back over
    // WS. Dropping `by` here turns every own edit into a phantom remote
    // change while the cell is still focused.
    const msg = parseProjectWsMessage(
      JSON.stringify({
        t: "event.applied",
        id: "evt-1",
        kind: "target.cell.commit",
        project: "p",
        cell: "c",
        by: "alice",
      }),
    )
    expect(msg).toMatchObject({ t: "event.applied", by: "alice" })
  })

  it("preserves external origin before own-write classification", () => {
    const msg = parseProjectWsMessage(JSON.stringify({
      t: "event.applied",
      id: "evt-agent",
      kind: "cell.backtranslation.set",
      project: "p",
      file: "f",
      cell: "c",
      by: "alice",
      via: "external",
    }))

    expect(msg).toMatchObject({ t: "event.applied", via: "external" })
    expect(msg && msg.t === "event.applied" && isOwnWriteEcho(msg, "alice")).toBe(false)
  })

  it("passes serverSeq + rows through on event.applied so the client can apply without a refetch", () => {
    const rows = [
      { cellId: "c", side: "source", value: "In the beginning", eventId: "S0" },
      { cellId: "c", side: "target", value: "En el principio", eventId: "E1" },
    ]
    const msg = parseProjectWsMessage(
      JSON.stringify({
        t: "event.applied",
        id: "evt-1",
        kind: "target.cell.commit",
        project: "p",
        file: "f",
        cell: "c",
        serverSeq: 42,
        rows,
      }),
    )
    expect(msg).toMatchObject({ t: "event.applied", serverSeq: 42, rows })
  })

  it("drops malformed rows (and non-numeric serverSeq) rather than applying a partial row set", () => {
    const parse = (rows: unknown, serverSeq: unknown = 42) =>
      parseProjectWsMessage(
        JSON.stringify({ t: "event.applied", id: "e", kind: "target.cell.commit", project: "p", cell: "c", serverSeq, rows }),
      )
    // One bad entry → whole field gone; the handler falls back to a refetch.
    expect(parse([{ cellId: "c", side: "target" }, { side: "target" }])).not.toHaveProperty("rows")
    expect(parse([{ cellId: "c", side: "sideways" }])).not.toHaveProperty("rows")
    expect(parse([null])).not.toHaveProperty("rows")
    expect(parse("not-an-array")).not.toHaveProperty("rows")
    expect(parse([{ cellId: "c", side: "target" }], "42")).not.toHaveProperty("serverSeq")
    // The frame itself still parses — rows are additive, never load-bearing.
    expect(parse([null])).toMatchObject({ t: "event.applied", cell: "c" })
  })

  it("parses event.stale", () => {
    expect(
      parseProjectWsMessage(
        JSON.stringify({ t: "event.stale", id: "x", reason: "parent mismatch" }),
      ),
    ).toEqual({ t: "event.stale", id: "x", reason: "parent mismatch" })
  })

  it("parses member.removed (AQU-346 eject frame)", () => {
    // WHY: the DO sends this to a removed member right before closing their
    // socket. If the parser drops it (returns null), the workspace never
    // re-fetches the project and the removed user keeps an apparently-live
    // editor until token expiry — the exact bug AQU-346 fixes.
    expect(
      parseProjectWsMessage(
        JSON.stringify({ t: "member.removed", project: "p", userId: "bob" }),
      ),
    ).toEqual({ t: "member.removed", project: "p", userId: "bob" })
    // Malformed frames still reject.
    expect(
      parseProjectWsMessage(JSON.stringify({ t: "member.removed", project: "p" })),
    ).toBeNull()
  })

  it("parses project settings and bulk-import progress invalidations", () => {
    expect(
      parseProjectWsMessage(JSON.stringify({
        t: "project.settings.updated", project: "p1", version: 4,
      })),
    ).toEqual({ t: "project.settings.updated", project: "p1", version: 4 })
    expect(
      parseProjectWsMessage(JSON.stringify({
        t: "file.progress.updated", project: "p1", file: "f1", fileCreated: true,
      })),
    ).toEqual({ t: "file.progress.updated", project: "p1", file: "f1", fileCreated: true })
    expect(
      parseProjectWsMessage(JSON.stringify({
        t: "file.progress.updated", project: "p1", file: "f1", fileCreated: false, files: ["f1", "f2"],
      })),
    ).toEqual({ t: "file.progress.updated", project: "p1", file: "f1", fileCreated: false, files: ["f1", "f2"] })
    expect(
      parseProjectWsMessage(JSON.stringify({
        t: "file.progress.updated", project: "p1", file: "f1",
      })),
    ).toBeNull()
  })

  it("parses presence", () => {
    const msg = parseProjectWsMessage(
      JSON.stringify({
        t: "presence",
        users: [
          {
            userId: "alice",
            focusedCell: "c1",
            currentFileId: "file-1",
            selection: { side: "target", anchor: 2, head: 5, draftText: "hello" },
            ts: 100,
          },
          { userId: "bob", ts: 200 },
        ],
      }),
    )
    expect(msg?.t).toBe("presence")
    if (msg?.t === "presence") {
      expect(msg.users).toHaveLength(2)
      expect(msg.users[0].focusedCell).toBe("c1")
      expect(msg.users[0].currentFileId).toBe("file-1")
      expect(msg.users[0].selection).toEqual({
        side: "target", anchor: 2, head: 5, draftText: "hello",
      })
      expect(msg.users[1].focusedCell).toBeUndefined()
    }
  })

  // Presence is per connection: the DO stamps every row/left/draft with the
  // socket's connId. A pre-connId worker sends none — fall back to userId so
  // legacy rosters still key one row per user (and self-filter by username).
  it("carries connId through presence frames and falls back to userId without one", () => {
    const withId = parseProjectWsMessage(JSON.stringify({
      t: "presence",
      users: [
        { connId: "tab-a", userId: "alice", ts: 1 },
        { connId: "tab-b", userId: "alice", ts: 2 },
        { userId: "bob", ts: 3 },
      ],
    }))
    expect(withId?.t === "presence" && withId.users.map((u) => u.connId)).toEqual(["tab-a", "tab-b", "bob"])
    expect(parseProjectWsMessage(JSON.stringify({ t: "presence.left", userId: "alice", connId: "tab-a" })))
      .toEqual({ t: "presence.left", userId: "alice", connId: "tab-a" })
    expect(parseProjectWsMessage(JSON.stringify({
      t: "presence.draft", userId: "alice", connId: "tab-b", cellId: "c1", draftText: "hi", ts: 7,
    }))).toMatchObject({ connId: "tab-b", userId: "alice" })
  })

  it("rejects oversized presence drafts", () => {
    expect(parseProjectWsMessage(JSON.stringify({
      t: "presence",
      users: [{
        userId: "alice",
        focusedCell: "c1",
        selection: { side: "target", anchor: 0, head: 0, draftText: "x".repeat(16_385) },
        ts: 100,
      }],
    }))).toBeNull()
  })

  it("parses presence.tier1, a batch of coarse rows (AQU-1825)", () => {
    expect(parseProjectWsMessage(JSON.stringify({
      t: "presence.tier1",
      users: [
        { connId: "tab-a", userId: "alice", currentFileId: "file-1", focusedCell: "c1", ts: 10 },
        { userId: "bob", ts: 11 },
      ],
    }))).toEqual({
      t: "presence.tier1",
      users: [
        { connId: "tab-a", userId: "alice", currentFileId: "file-1", focusedCell: "c1", ts: 10 },
        // No connId on the wire → keyed by userId, as the roster frame does.
        { connId: "bob", userId: "bob", ts: 11 },
      ],
    })
    // Strict field validation — one bad row marks the whole frame malformed.
    expect(parseProjectWsMessage(JSON.stringify({ t: "presence.tier1", users: {} }))).toBeNull()
    expect(parseProjectWsMessage(JSON.stringify({
      t: "presence.tier1", users: [{ userId: "alice" }],
    }))).toBeNull()
    expect(parseProjectWsMessage(JSON.stringify({
      t: "presence.tier1", users: [{ userId: "alice", ts: 1 }, { ts: 2 }],
    }))).toBeNull()
  })

  it("parses presence.diff / presence.left / presence.draft", () => {
    expect(parseProjectWsMessage(JSON.stringify({
      t: "presence.diff",
      user: {
        userId: "alice", focusedCell: "c1", currentFileId: "file-1",
        selection: { side: "target", anchor: 2, head: 5 }, ts: 100,
      },
    }))).toEqual({
      t: "presence.diff",
      user: {
        connId: "alice", userId: "alice", focusedCell: "c1", currentFileId: "file-1",
        selection: { side: "target", anchor: 2, head: 5 }, ts: 100,
      },
    })
    expect(parseProjectWsMessage(JSON.stringify({ t: "presence.left", userId: "alice" })))
      .toEqual({ t: "presence.left", userId: "alice", connId: "alice" })
    expect(parseProjectWsMessage(JSON.stringify({
      t: "presence.draft", userId: "alice", cellId: "c1", draftText: "hello", ts: 7,
    }))).toEqual({ t: "presence.draft", userId: "alice", connId: "alice", cellId: "c1", draftText: "hello", ts: 7 })

    // Strict field validation — same posture as the full-roster frame.
    expect(parseProjectWsMessage(JSON.stringify({ t: "presence.diff", user: { userId: "alice" } }))).toBeNull()
    expect(parseProjectWsMessage(JSON.stringify({
      t: "presence.diff", user: { userId: "alice", ts: 1, selection: { side: "source" } },
    }))).toBeNull()
    expect(parseProjectWsMessage(JSON.stringify({ t: "presence.left" }))).toBeNull()
    expect(parseProjectWsMessage(JSON.stringify({
      t: "presence.draft", userId: "alice", cellId: "c1", ts: 7,
    }))).toBeNull()
    expect(parseProjectWsMessage(JSON.stringify({
      t: "presence.draft", userId: "alice", cellId: "c1", draftText: "x".repeat(16_385), ts: 7,
    }))).toBeNull()
  })

  it("parses lock.claimed + lock.released", () => {
    const claim = parseProjectWsMessage(
      JSON.stringify({ t: "lock.claimed", cellId: "c", by: { userId: "alice", ts: 7 } }),
    )
    expect(claim).toEqual({
      t: "lock.claimed",
      cellId: "c",
      by: { userId: "alice", ts: 7 },
    })
    const release = parseProjectWsMessage(
      JSON.stringify({ t: "lock.released", cellId: "c", by: { userId: "alice", ts: 9 } }),
    )
    expect(release?.t).toBe("lock.released")
  })

  it("returns null on malformed frames", () => {
    expect(parseProjectWsMessage("not json")).toBeNull()
    expect(parseProjectWsMessage(JSON.stringify({ t: "unknown" }))).toBeNull()
    expect(parseProjectWsMessage(JSON.stringify({ t: "event.applied", id: 1 }))).toBeNull()
    expect(parseProjectWsMessage(JSON.stringify({ t: "presence", users: "wrong" }))).toBeNull()
  })

  it("passes the worker's pausing frame through WebSocket parsing into the attached-file mirror", async () => {
    resetContextualRunStore()
    await attachContextualRun("p", "file-1")
    const msg = parseProjectWsMessage(JSON.stringify({
      t: "contextual.activity",
      project: "p",
      frame: {
        type: "contextual.run.state",
        runId: "01920000-0000-7000-8000-000000000001",
        fileId: "file-1",
        targetLang: "",
        status: "pausing",
        done: 4,
        total: 12,
        failed: 1,
      },
    }))

    expect(msg?.t).toBe("contextual.activity")
    if (msg?.t !== "contextual.activity" || msg.frame.type !== "contextual.run.state") {
      throw new Error("producer-shaped pausing frame was rejected")
    }
    applyRemoteFrame(msg.project, msg.frame)
    expect(getContextualRunState()).toMatchObject({ status: "pausing", fileId: "file-1" })
    expect(getContextualRunProgress()).toEqual({ done: 4, total: 12, failed: 1 })
  })

  it("keeps a newer project fan-out frame for another file out of the open-file mirror", async () => {
    resetContextualRunStore()
    await attachContextualRun("p", "file-open")
    const own = parseProjectWsMessage(JSON.stringify({
      t: "contextual.activity",
      project: "p",
      frame: {
        type: "contextual.run.state",
        runId: "01920000-0000-7000-8000-000000000001",
        fileId: "file-open",
        targetLang: "",
        status: "running",
        done: 2,
        total: 8,
        failed: 0,
      },
    }))
    const other = parseProjectWsMessage(JSON.stringify({
      t: "contextual.activity",
      project: "p",
      frame: {
        type: "contextual.run.state",
        runId: "01930000-0000-7000-8000-000000000002",
        fileId: "file-other",
        targetLang: "",
        status: "running",
        done: 7,
        total: 9,
        failed: 0,
      },
    }))
    if (own?.t !== "contextual.activity" || own.frame.type !== "contextual.run.state") {
      throw new Error("open-file producer frame was rejected")
    }
    if (other?.t !== "contextual.activity" || other.frame.type !== "contextual.run.state") {
      throw new Error("other-file producer frame was rejected")
    }

    applyRemoteFrame(own.project, own.frame)
    applyRemoteFrame(other.project, other.frame)

    expect(getContextualRunState()).toMatchObject({
      fileId: "file-open",
      runId: own.frame.runId,
      status: "running",
    })
    expect(getContextualRunProgress()).toEqual({ done: 2, total: 8, failed: 0 })
  })

  it("keeps a late project-A envelope out after project B attaches the same file id", async () => {
    resetContextualRunStore()
    await attachContextualRun("project-b", "shared-file")
    const lateA = parseProjectWsMessage(JSON.stringify({
      t: "contextual.activity",
      project: "project-a",
      frame: {
        type: "contextual.run.state",
        runId: "01930000-0000-7000-8000-000000000002",
        fileId: "shared-file",
        targetLang: "",
        status: "running",
        done: 7,
        total: 9,
      },
    }))
    if (lateA?.t !== "contextual.activity" || lateA.frame.type !== "contextual.run.state") {
      throw new Error("producer-shaped cross-project frame was rejected before store composition")
    }

    applyRemoteFrame(lateA.project, lateA.frame)

    expect(getContextualRunState()).toMatchObject({
      projectId: "project-b",
      fileId: "shared-file",
      runId: null,
      status: "idle",
    })
    expect(getContextualRunProgress()).toEqual({ done: 0, total: 0, failed: 0 })
  })

  it("parses link.upstream-changed (AQU-479 push accelerator)", () => {
    const msg = parseProjectWsMessage(
      JSON.stringify({
        t: "link.upstream-changed",
        project: "proj-down",
        upstream: "proj-up",
        untilSeq: 42,
        fileIds: ["f1", "f2"],
        cellIds: ["c1", "c2"],
        filesChanged: true,
      }),
    )
    expect(msg).toEqual({
      t: "link.upstream-changed",
      project: "proj-down",
      upstream: "proj-up",
      untilSeq: 42,
      fileIds: ["f1", "f2"],
      cellIds: ["c1", "c2"],
      filesChanged: true,
    })
  })

  it("reads a link.upstream-changed frame from an older worker as no file change (AQU-1545)", () => {
    const msg = parseProjectWsMessage(
      JSON.stringify({
        t: "link.upstream-changed",
        project: "proj-down",
        upstream: "proj-up",
        untilSeq: 42,
        fileIds: ["f1"],
        cellIds: ["c1"],
      }),
    )
    expect(msg).toMatchObject({ t: "link.upstream-changed", filesChanged: false })
  })

  it("returns null for a malformed link.upstream-changed frame", () => {
    expect(
      parseProjectWsMessage(
        JSON.stringify({ t: "link.upstream-changed", project: "p", upstream: "u" }),
      ),
    ).toBeNull()
    expect(
      parseProjectWsMessage(
        JSON.stringify({
          t: "link.upstream-changed",
          project: "p",
          upstream: "u",
          untilSeq: "not-a-number",
          fileIds: [],
          cellIds: [],
        }),
      ),
    ).toBeNull()
  })
})

describe("createWsReconciler", () => {
  beforeEach(() => {
    FakeWebSocket.instances.length = 0
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("connects on next tick and emits onOpen", async () => {
    const onOpen = vi.fn()
    const r = createWsReconciler(
      {
        projectId: "p",
        baseUrl: "https://example.com",
        getToken: async () => "tok",
        webSocketCtor: FakeWsCtor,
      },
      { onOpen },
    )
    // queueMicrotask schedules connect; wait for it.
    await Promise.resolve()
    await Promise.resolve()
    const ws = FakeWebSocket.instances[0]
    expect(ws).toBeDefined()
    expect(ws.url).toContain("wss://example.com/parties/project-sync/p")
    expect(ws.url).toContain("token=tok")
    ws.open()
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(r.isConnected()).toBe(true)
    r.close()
  })

  it("sends a fresh per-socket connId on connect and hands it to onOpen", async () => {
    const onOpen = vi.fn()
    const r = createWsReconciler(
      {
        projectId: "p",
        baseUrl: "https://example.com",
        getToken: async () => "tok",
        webSocketCtor: FakeWsCtor,
        minBackoffMs: 1,
        maxBackoffMs: 1,
      },
      { onOpen },
    )
    await Promise.resolve()
    await Promise.resolve()
    const ws = FakeWebSocket.instances[0]
    const first = new URL(ws.url).searchParams.get("connId")
    expect(first).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
    ws.open()
    // The store filters "self" by this id — it must be the one on the wire.
    expect(onOpen).toHaveBeenCalledWith({ connId: first })
    expect(r.getConnId()).toBe(first)

    // A reconnect is a new socket session on the DO → new presence row → new id.
    r.reconnect()
    await Promise.resolve()
    await Promise.resolve()
    const ws2 = FakeWebSocket.instances[1]
    expect(ws2).toBeDefined()
    const second = new URL(ws2.url).searchParams.get("connId")
    expect(second).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
    expect(second).not.toBe(first)
    r.close()
  })

  it("reuses one connId per tab when a storage key is given, so a reconnect replaces its row", async () => {
    // AQU-1791: a fresh id per socket meant a reconnect — the normal outcome
    // of a dropped link — asked the DO for a NEW presence row while the dead
    // socket's row was still there, listing one person 2–3× as "viewing".
    sessionStorage.clear()
    const r = createWsReconciler({
      projectId: "p",
      baseUrl: "https://example.com",
      getToken: async () => "tok",
      webSocketCtor: FakeWsCtor,
      minBackoffMs: 1,
      maxBackoffMs: 1,
      connIdStorageKey: "aquilla.presence.connId.p",
    })
    await Promise.resolve()
    await Promise.resolve()
    const first = new URL(FakeWebSocket.instances[0].url).searchParams.get("connId")
    expect(first).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
    expect(sessionStorage.getItem("aquilla.presence.connId.p")).toBe(first)
    FakeWebSocket.instances[0].open()

    r.reconnect()
    await Promise.resolve()
    await Promise.resolve()
    expect(new URL(FakeWebSocket.instances[1].url).searchParams.get("connId")).toBe(first)
    r.close()

    // A different project in the same tab is a different presence row.
    const other = createWsReconciler({
      projectId: "q",
      baseUrl: "https://example.com",
      getToken: async () => "tok",
      webSocketCtor: FakeWsCtor,
      minBackoffMs: 1,
      maxBackoffMs: 1,
      connIdStorageKey: "aquilla.presence.connId.q",
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(new URL(FakeWebSocket.instances[2].url).searchParams.get("connId")).not.toBe(first)
    other.close()
    sessionStorage.clear()
  })

  it("rotates its tab connId when another connection supersedes it", async () => {
    // A duplicated browser tab inherits the original's sessionStorage, so both
    // would present one connId and take it from each other forever. The loser
    // of a 4409 close gives the id up.
    sessionStorage.clear()
    const r = createWsReconciler({
      projectId: "p",
      baseUrl: "https://example.com",
      getToken: async () => "tok",
      webSocketCtor: FakeWsCtor,
      minBackoffMs: 1,
      maxBackoffMs: 1,
      connIdStorageKey: "aquilla.presence.connId.p",
    })
    await Promise.resolve()
    await Promise.resolve()
    const ws = FakeWebSocket.instances[0]
    const first = new URL(ws.url).searchParams.get("connId")
    ws.open()
    ws.close(CONNECTION_SUPERSEDED_CLOSE_CODE, "connection superseded")
    expect(sessionStorage.getItem("aquilla.presence.connId.p")).toBeNull()

    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBe(2))
    const second = new URL(FakeWebSocket.instances[1].url).searchParams.get("connId")
    expect(second).not.toBe(first)
    expect(sessionStorage.getItem("aquilla.presence.connId.p")).toBe(second)
    r.close()
    sessionStorage.clear()
  })

  it("delivers parsed server frames to onMessage", async () => {
    const onMessage = vi.fn()
    const r = createWsReconciler(
      {
        projectId: "p",
        baseUrl: "https://example.com",
        getToken: async () => "tok",
        webSocketCtor: FakeWsCtor,
      },
      { onMessage },
    )
    await Promise.resolve()
    await Promise.resolve()
    const ws = FakeWebSocket.instances[0]
    ws.open()
    ws.receive(
      JSON.stringify({
        t: "event.applied",
        id: "e1",
        kind: "target.cell.commit",
        project: "p",
        file: "f",
        cell: "c",
      }),
    )
    expect(onMessage).toHaveBeenCalledTimes(1)
    const msg = onMessage.mock.calls[0][0] as ProjectWsServerMessage
    expect(msg.t).toBe("event.applied")
    if (msg.t === "event.applied") {
      expect(msg.id).toBe("e1")
      expect(msg.cell).toBe("c")
    }
    r.close()
  })

  it("emits onError when the server sends an unparseable frame", async () => {
    const onError = vi.fn()
    const r = createWsReconciler(
      {
        projectId: "p",
        baseUrl: "https://example.com",
        getToken: async () => "tok",
        webSocketCtor: FakeWsCtor,
      },
      { onError },
    )
    await Promise.resolve()
    await Promise.resolve()
    const ws = FakeWebSocket.instances[0]
    ws.open()
    ws.receive("not-json")
    expect(onError).toHaveBeenCalled()
    r.close()
  })

  it("send returns false when not OPEN", async () => {
    const r = createWsReconciler({
      projectId: "p",
      baseUrl: "https://example.com",
      getToken: async () => "tok",
      webSocketCtor: FakeWsCtor,
    })
    expect(
      r.send({ t: "focus.claim", cellId: "c", leaseMs: 30000 }),
    ).toBe(false)
    r.close()
  })

  it("send forwards a JSON-encoded frame when OPEN", async () => {
    const r = createWsReconciler({
      projectId: "p",
      baseUrl: "https://example.com",
      getToken: async () => "tok",
      webSocketCtor: FakeWsCtor,
    })
    await Promise.resolve()
    await Promise.resolve()
    const ws = FakeWebSocket.instances[0]
    ws.open()
    expect(r.send({ t: "focus.claim", cellId: "c-1" })).toBe(true)
    expect(ws.sent).toHaveLength(1)
    expect(JSON.parse(ws.sent[0])).toEqual({ t: "focus.claim", cellId: "c-1" })
    r.close()
  })

  it("reconnects with backoff on close", async () => {
    vi.useFakeTimers()
    const r = createWsReconciler({
      projectId: "p",
      baseUrl: "https://example.com",
      getToken: async () => "tok",
      webSocketCtor: FakeWsCtor,
      minBackoffMs: 100,
      maxBackoffMs: 1_000,
    })
    // Initial connect is via queueMicrotask. Drain microtasks.
    await Promise.resolve()
    await Promise.resolve()
    expect(FakeWebSocket.instances).toHaveLength(1)
    FakeWebSocket.instances[0].open()
    FakeWebSocket.instances[0].close(1006, "drop")
    // Backoff timer queued; advance to fire it.
    await vi.advanceTimersByTimeAsync(150)
    // Microtask drain inside reconnect path.
    await Promise.resolve()
    await Promise.resolve()
    expect(FakeWebSocket.instances.length).toBeGreaterThanOrEqual(2)
    r.close()
  })

  // ── AQU-1838 reconnect storm ──────────────────────────────────────────
  //
  // A sync-worker deploy drops every socket in the fleet in the same instant.
  // The old schedule waited `window × (1 + rand×0.25)`, so 1,000 clients came
  // back inside one 250ms band — 1,000 sockets, token mints and AQU-845
  // resync fan-outs at once. Full jitter draws from the WHOLE window instead,
  // so the same fleet arrives spread across it.

  it("AQU-1838: draws the first reconnect from the whole window, not its end", async () => {
    vi.useFakeTimers()
    const r = createWsReconciler({
      projectId: "p",
      baseUrl: "https://example.com",
      getToken: async () => "tok",
      webSocketCtor: FakeWsCtor,
      randomSource: () => 0.5,
    })
    await Promise.resolve()
    await Promise.resolve()
    FakeWebSocket.instances[0].open()
    FakeWebSocket.instances[0].close(1006, "deploy")
    // Mid-window draw on the 5s default = 2.5s. The old schedule could only
    // ever fire between 1000ms and 1250ms, whatever the client.
    await vi.advanceTimersByTimeAsync(2_400)
    await Promise.resolve()
    await Promise.resolve()
    expect(FakeWebSocket.instances).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(200)
    await Promise.resolve()
    await Promise.resolve()
    expect(FakeWebSocket.instances).toHaveLength(2)
    r.close()
  })

  it("AQU-1831: a 4429 \"room is full\" close waits out the longest window", async () => {
    vi.useFakeTimers()
    const r = createWsReconciler({
      projectId: "p",
      baseUrl: "https://example.com",
      getToken: async () => "tok",
      webSocketCtor: FakeWsCtor,
      // Top-of-window draw, so the delay IS the window and the jump is visible.
      randomSource: () => 1,
      maxBackoffMs: 30_000,
    })
    await Promise.resolve()
    await Promise.resolve()
    // The DO accepts the socket and closes it at once, so onopen has already
    // reset the window to its first value — a 5s draw if nothing intervenes.
    FakeWebSocket.instances[0].open()
    FakeWebSocket.instances[0].close(CONNECTION_LIMIT_CLOSE_CODE, "project connection limit reached")
    await vi.advanceTimersByTimeAsync(29_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(FakeWebSocket.instances).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(FakeWebSocket.instances).toHaveLength(2)
    r.close()
  })

  it("AQU-1838: a draw at the bottom of the window still waits out the floor", async () => {
    vi.useFakeTimers()
    const r = createWsReconciler({
      projectId: "p",
      baseUrl: "https://example.com",
      getToken: async () => "tok",
      webSocketCtor: FakeWsCtor,
      randomSource: () => 0,
    })
    await Promise.resolve()
    await Promise.resolve()
    FakeWebSocket.instances[0].open()
    FakeWebSocket.instances[0].close(1006, "deploy")
    // Full jitter can draw ~0; the floor keeps the unluckiest client from
    // reconnecting hard against a server that is still coming up.
    await vi.advanceTimersByTimeAsync(240)
    await Promise.resolve()
    await Promise.resolve()
    expect(FakeWebSocket.instances).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(20)
    await Promise.resolve()
    await Promise.resolve()
    expect(FakeWebSocket.instances).toHaveLength(2)
    r.close()
  })

  it("AQU-1838: the window — not the delay — doubles while reconnects keep failing", async () => {
    vi.useFakeTimers()
    const r = createWsReconciler({
      projectId: "p",
      baseUrl: "https://example.com",
      getToken: async () => "tok",
      webSocketCtor: FakeWsCtor,
      // Top-of-window draw every time, so the delay is the window itself and
      // the growth is observable.
      randomSource: () => 1,
    })
    await Promise.resolve()
    await Promise.resolve()
    FakeWebSocket.instances[0].open()
    FakeWebSocket.instances[0].close(1006, "deploy")
    await vi.advanceTimersByTimeAsync(5_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(FakeWebSocket.instances).toHaveLength(2)
    // Second failure: no open() this time, so the window stays grown.
    FakeWebSocket.instances[1].close(1006, "still down")
    await vi.advanceTimersByTimeAsync(5_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(FakeWebSocket.instances).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(5_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(FakeWebSocket.instances).toHaveLength(3)
    r.close()
  })

  it("AQU-1838: a successful open resets the window", async () => {
    vi.useFakeTimers()
    const r = createWsReconciler({
      projectId: "p",
      baseUrl: "https://example.com",
      getToken: async () => "tok",
      webSocketCtor: FakeWsCtor,
      randomSource: () => 1,
    })
    await Promise.resolve()
    await Promise.resolve()
    FakeWebSocket.instances[0].open()
    FakeWebSocket.instances[0].close(1006, "blip")
    await vi.advanceTimersByTimeAsync(5_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(FakeWebSocket.instances).toHaveLength(2)
    FakeWebSocket.instances[1].open()
    FakeWebSocket.instances[1].close(1006, "blip")
    // Back to the first window, not the doubled one.
    await vi.advanceTimersByTimeAsync(5_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(FakeWebSocket.instances).toHaveLength(3)
    r.close()
  })

  it("AQU-1838: reconnects inside the token lifetime do not mint a new sync token", async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          token: "sync-tok",
          expiresIn: 900,
          role: { level: 3, name: "translator", source: "group" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    )
    vi.stubGlobal("fetch", fetchMock)
    // The workspace mints through this file-scoped fetcher, which caches the
    // token in a closure that outlives any socket. A deploy that drops the
    // fleet must not become a burst of /sync-token mints on auth-worker.
    const getToken = buildFileScopedTokenFetcher(() => "jwt", "p")
    const r = createWsReconciler({
      projectId: "p",
      baseUrl: "https://example.com",
      getToken: () => getToken("f-1"),
      webSocketCtor: FakeWsCtor,
      randomSource: () => 0,
    })
    await vi.advanceTimersByTimeAsync(1)
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 3; i += 1) {
      FakeWebSocket.instances[i].open()
      FakeWebSocket.instances[i].close(1006, "deploy")
      await vi.advanceTimersByTimeAsync(300)
      await Promise.resolve()
      await Promise.resolve()
    }
    expect(FakeWebSocket.instances).toHaveLength(4)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    r.close()
    vi.unstubAllGlobals()
  })

  it("close() prevents further reconnects", async () => {
    vi.useFakeTimers()
    const r = createWsReconciler({
      projectId: "p",
      baseUrl: "https://example.com",
      getToken: async () => "tok",
      webSocketCtor: FakeWsCtor,
      minBackoffMs: 50,
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(FakeWebSocket.instances).toHaveLength(1)
    r.close()
    FakeWebSocket.instances[0].close(1006, "")
    await vi.advanceTimersByTimeAsync(500)
    expect(FakeWebSocket.instances).toHaveLength(1)
  })
})

describe("isOwnWriteEcho", () => {
  // The server broadcasts every applied event back to its origin. The
  // committing handler already issued a targeted refetch after its outbox
  // flush, so the workspace must NOT refetch again on its own echo — that
  // doubles the GET (the in-flight coalescer misses it because the handler's
  // refetch is gated behind the flush and lands after this echo's fetch
  // cleared). This predicate is the guard; if it ever returns false for an
  // own write, the redundant double-fetch regresses.
  it("identifies an own-write echo (so the handler skips its redundant refetch)", () => {
    expect(isOwnWriteEcho({ by: "ryder" }, "ryder")).toBe(true)
  })

  it("treats another user's write as remote (the handler MUST refetch to learn it)", () => {
    expect(isOwnWriteEcho({ by: "alice" }, "ryder")).toBe(false)
  })

  it("treats a legacy frame with no `by` as remote — no regression vs pre-2c-γ servers", () => {
    // Older sync workers omit `by`; we can't attribute the write, so we must
    // keep refetching rather than risk silently dropping a real remote change.
    expect(isOwnWriteEcho({}, "ryder")).toBe(false)
    expect(isOwnWriteEcho({ by: "" }, "ryder")).toBe(false)
  })

  it("treats an Agent API commit as remote even when `by` is this user", () => {
    // An external agent commits an ask-mode changeset via the Agent API; the
    // sync-worker routes it through /events with a token minted for the
    // credential OWNER, so `by` is the owner's own username. If that owner has
    // the project open, NO outbox write happened in this client — suppressing
    // the echo would silently hide the agent's committed translation until a
    // manual reload. `via: "external"` must defeat the `by` match.
    expect(isOwnWriteEcho({ by: "ryder", via: "external" }, "ryder")).toBe(false)
  })

  it("`via: external` on another user's write stays remote (no accidental flip)", () => {
    expect(isOwnWriteEcho({ by: "alice", via: "external" }, "ryder")).toBe(false)
  })
})

describe("createLinkUpstreamChangedHandler (AQU-479 push accelerator)", () => {
  function frame(
    overrides: Partial<Extract<ProjectWsServerMessage, { t: "link.upstream-changed" }>> = {},
  ): Extract<ProjectWsServerMessage, { t: "link.upstream-changed" }> {
    return {
      t: "link.upstream-changed",
      project: "proj-down",
      upstream: "proj-up",
      untilSeq: 1,
      fileIds: ["f1"],
      cellIds: ["c1"],
      filesChanged: false,
      ...overrides,
    }
  }

  it("revalidates stale-source and triggers link/sync for the current project", () => {
    const revalidateStaleSource = vi.fn()
    const triggerLinkSync = vi.fn()
    const handle = createLinkUpstreamChangedHandler({
      currentProjectId: () => "proj-down",
      revalidateStaleSource,
      triggerLinkSync,
    })

    handle(frame())

    expect(revalidateStaleSource).toHaveBeenCalledTimes(1)
    expect(triggerLinkSync).toHaveBeenCalledTimes(1)
  })

  it("ignores a frame for a project the client isn't currently viewing", () => {
    // A stale reconciler (or a WS not yet torn down after navigating away)
    // must not trigger work for a project the user isn't looking at.
    const revalidateStaleSource = vi.fn()
    const triggerLinkSync = vi.fn()
    const handle = createLinkUpstreamChangedHandler({
      currentProjectId: () => "some-other-project",
      revalidateStaleSource,
      triggerLinkSync,
    })

    handle(frame({ project: "proj-down" }))

    expect(revalidateStaleSource).not.toHaveBeenCalled()
    expect(triggerLinkSync).not.toHaveBeenCalled()
  })

  it("ignores a frame when no project is open yet", () => {
    const revalidateStaleSource = vi.fn()
    const triggerLinkSync = vi.fn()
    const handle = createLinkUpstreamChangedHandler({
      currentProjectId: () => null,
      revalidateStaleSource,
      triggerLinkSync,
    })

    handle(frame())

    expect(revalidateStaleSource).not.toHaveBeenCalled()
    expect(triggerLinkSync).not.toHaveBeenCalled()
  })

  /** A timer the test fires by hand: `pending()` lists what is waiting. */
  function manualTimers() {
    const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = []
    return {
      setTimer: (fn: () => void, ms: number) => {
        const timer = { fn, ms, cancelled: false }
        timers.push(timer)
        return () => { timer.cancelled = true }
      },
      pending: () => timers.filter((x) => !x.cancelled),
      fireAll: () => {
        const due = timers.filter((x) => !x.cancelled)
        for (const x of due) x.cancelled = true
        for (const x of due) x.fn()
      },
    }
  }

  const settle = () => new Promise<void>((r) => setTimeout(r, 0))

  it("debounces link/sync triggers to one per window, but always revalidates staleness", async () => {
    // Spec §8 / dispatch note: "Debounce (e.g. one sync per 5s per project)
    // so bursts don't hammer the route." A large upstream re-import can
    // produce many frames in quick succession; only the sync POST should
    // collapse — staleness must still reflect every frame immediately.
    let t = 0
    const timers = manualTimers()
    const revalidateStaleSource = vi.fn()
    const triggerLinkSync = vi.fn()
    const handle = createLinkUpstreamChangedHandler({
      currentProjectId: () => "proj-down",
      revalidateStaleSource,
      triggerLinkSync,
      debounceMs: 5000,
      now: () => t,
      setTimer: timers.setTimer,
    })

    handle(frame()) // t=0 — fires
    await settle()
    t = 1000
    handle(frame()) // within window — owed, not fired
    t = 4999
    handle(frame()) // still within window — folds into the same owed sync

    expect(revalidateStaleSource).toHaveBeenCalledTimes(3)
    expect(triggerLinkSync).toHaveBeenCalledTimes(1)
    // One trailing sync, due when the window that began at t=0 closes.
    expect(timers.pending().map((x) => x.ms)).toEqual([4000])
  })

  it("never drops the last frame of a burst: the window closes with one more sync (AQU-1545)", async () => {
    // Ten upstream hides in quick succession. The leading-edge-only debounce
    // synced on the first and swallowed the other nine, so the open downstream
    // showed one hidden cell until a reload.
    let t = 0
    const timers = manualTimers()
    const triggerLinkSync = vi.fn()
    const handle = createLinkUpstreamChangedHandler({
      currentProjectId: () => "proj-down",
      revalidateStaleSource: vi.fn(),
      triggerLinkSync,
      debounceMs: 5000,
      now: () => t,
      setTimer: timers.setTimer,
    })

    for (let i = 0; i < 10; i++) {
      t = i * 100
      handle(frame({ cellIds: [`c${i}`] }))
      await settle()
    }
    expect(triggerLinkSync).toHaveBeenCalledTimes(1)

    t = 5000
    timers.fireAll()
    await settle()

    expect(triggerLinkSync).toHaveBeenCalledTimes(2)
    expect(timers.pending()).toEqual([])
  })

  it("a frame that lands while a sync is running is answered by another sync after it (AQU-1545)", async () => {
    // The running sync may have read the upstream before this frame's change
    // committed — joining it would leave the downstream one change short.
    let t = 0
    const timers = manualTimers()
    let finishSync: (() => void) | null = null
    const triggerLinkSync = vi.fn(
      () => new Promise<void>((resolve) => { finishSync = resolve }),
    )
    const handle = createLinkUpstreamChangedHandler({
      currentProjectId: () => "proj-down",
      revalidateStaleSource: vi.fn(),
      triggerLinkSync,
      debounceMs: 5000,
      now: () => t,
      setTimer: timers.setTimer,
    })

    handle(frame()) // t=0 — sync 1 starts and stays running
    t = 6000 // past the window, but sync 1 is still running
    handle(frame())
    expect(triggerLinkSync).toHaveBeenCalledTimes(1)

    finishSync!()
    await settle()

    // Window long closed, so the owed sync runs as soon as sync 1 settles.
    expect(triggerLinkSync).toHaveBeenCalledTimes(2)
  })

  it("keeps syncing after a sync fails", async () => {
    let t = 0
    const timers = manualTimers()
    const triggerLinkSync = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(undefined)
    const handle = createLinkUpstreamChangedHandler({
      currentProjectId: () => "proj-down",
      revalidateStaleSource: vi.fn(),
      triggerLinkSync,
      debounceMs: 5000,
      now: () => t,
      setTimer: timers.setTimer,
    })

    handle(frame())
    await settle()
    t = 5000
    handle(frame())
    await settle()

    expect(triggerLinkSync).toHaveBeenCalledTimes(2)
  })

  it("tells the sync whether any frame it answers created or renamed a file (AQU-1545)", async () => {
    // A rename only reaches the file list through a project re-read, and the
    // frame is the only reliable source for that: the sync's own answer is
    // empty whenever another trigger ran the fold first.
    let t = 0
    const timers = manualTimers()
    const triggerLinkSync = vi.fn()
    const handle = createLinkUpstreamChangedHandler({
      currentProjectId: () => "proj-down",
      revalidateStaleSource: vi.fn(),
      triggerLinkSync,
      debounceMs: 5000,
      now: () => t,
      setTimer: timers.setTimer,
    })

    handle(frame({ cellIds: ["c1"] })) // a hide — leading sync
    await settle()
    t = 1000
    handle(frame({ cellIds: [], filesChanged: true })) // a rename, inside the window
    t = 2000
    handle(frame({ cellIds: ["c2"] })) // another hide; the rename is still owed
    t = 5000
    timers.fireAll()
    await settle()
    t = 10_000
    handle(frame({ cellIds: ["c3"] })) // the owed flag was spent on the last sync
    await settle()

    expect(triggerLinkSync.mock.calls.map(([change]) => change)).toEqual([
      { filesChanged: false },
      { filesChanged: true },
      { filesChanged: false },
    ])
  })

  it("dispose() drops an owed sync so a torn-down socket triggers nothing", async () => {
    let t = 0
    const timers = manualTimers()
    const triggerLinkSync = vi.fn()
    const handle = createLinkUpstreamChangedHandler({
      currentProjectId: () => "proj-down",
      revalidateStaleSource: vi.fn(),
      triggerLinkSync,
      debounceMs: 5000,
      now: () => t,
      setTimer: timers.setTimer,
    })

    handle(frame())
    await settle()
    t = 1000
    handle(frame())
    expect(timers.pending()).toHaveLength(1)

    handle.dispose()
    expect(timers.pending()).toEqual([])
    t = 10_000
    handle(frame())
    await settle()

    expect(triggerLinkSync).toHaveBeenCalledTimes(1)
  })

  it("tracks debounce state per handler instance, not globally", () => {
    // Two open projects (or two mounts) must not share a debounce clock —
    // each ProjectWorkspace mount builds its own handler.
    const t = 0
    const syncA = vi.fn()
    const syncB = vi.fn()
    const handleA = createLinkUpstreamChangedHandler({
      currentProjectId: () => "proj-a",
      revalidateStaleSource: vi.fn(),
      triggerLinkSync: syncA,
      now: () => t,
    })
    const handleB = createLinkUpstreamChangedHandler({
      currentProjectId: () => "proj-b",
      revalidateStaleSource: vi.fn(),
      triggerLinkSync: syncB,
      now: () => t,
    })

    handleA(frame({ project: "proj-a" }))
    handleB(frame({ project: "proj-b" }))

    expect(syncA).toHaveBeenCalledTimes(1)
    expect(syncB).toHaveBeenCalledTimes(1)
  })
})

describe("isValidationEvent", () => {
  // Validation state (activeValidators → the pill's icon/color) projects into
  // the audit-stats read, not the /files/:fileId/cells row. When a REMOTE
  // user validates, the workspace's targeted revalidateCell alone leaves the
  // pill stale until the next full stats poll — the handler must also poke
  // revalidateCellStats for these kinds. If this predicate stops matching
  // them, that multi-user staleness window regresses (investigated under
  // FRO-348).
  it("matches cell.validate and cell.unvalidate (so remote validations refresh the pill)", () => {
    expect(isValidationEvent("cell.validate")).toBe(true)
    expect(isValidationEvent("cell.unvalidate")).toBe(true)
  })

  it("does not match other cell events — no extra stats GET per ordinary edit", () => {
    expect(isValidationEvent("target.cell.commit")).toBe(false)
    expect(isValidationEvent("source.cell.create")).toBe(false)
    expect(isValidationEvent("cell.audio.attach")).toBe(false)
    expect(isValidationEvent("file.create")).toBe(false)
  })
})

// AQU-744: staged imports create the file tombstoned and reveal it at
// finalize. A view whose file list was fetched during the staged window must
// treat a progress frame for an unknown file id as the reveal and re-pull the
// inventory — even when an older worker stamps the frame fileCreated: false.
describe("fileInventoryChanged (AQU-744 staged-import reveal)", () => {
  const frame = (file: string, fileCreated: boolean) => ({ file, fileCreated })

  it("refetches on the server's explicit inventory signal", () => {
    expect(fileInventoryChanged(frame("f1", true), new Set(["f1"]))).toBe(true)
    expect(fileInventoryChanged(frame("f-new", true), new Set())).toBe(true)
  })

  it("refetches when the frame names a file this client has never seen", () => {
    expect(fileInventoryChanged(frame("f-staged", false), new Set(["f-other"]))).toBe(true)
    expect(fileInventoryChanged(frame("f-staged", false), new Set())).toBe(true)
  })

  it("stays progress-only for a known file without the signal", () => {
    expect(fileInventoryChanged(frame("f1", false), new Set(["f1", "f2"]))).toBe(false)
  })
})

describe("createScopedRefreshScheduler (AQU-1145 applied-event bursts)", () => {
  let activeScope: ScopedRefreshScope | null

  beforeEach(() => {
    vi.useFakeTimers()
    activeScope = { projectId: "p1", fileId: "f1" }
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function setup() {
    const refresh = vi.fn()
    const scheduler = createScopedRefreshScheduler({
      currentScope: () => activeScope,
      refresh,
    })
    return { refresh, scheduler }
  }

  it("collapses a same-scope burst into one fixed-window refresh", async () => {
    const { refresh, scheduler } = setup()

    for (let i = 0; i < 10; i++) {
      scheduler.schedule({ projectId: "p1", fileId: "f1" })
      await vi.advanceTimersByTimeAsync(4)
    }
    expect(refresh).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(10)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledWith({ projectId: "p1", fileId: "f1" })
  })

  it("starts a second window instead of starving under continuous events", async () => {
    const { refresh, scheduler } = setup()

    scheduler.schedule({ projectId: "p1", fileId: "f1" })
    await vi.advanceTimersByTimeAsync(50)
    expect(refresh).toHaveBeenCalledTimes(1)

    scheduler.schedule({ projectId: "p1", fileId: "f1" })
    await vi.advanceTimersByTimeAsync(49)
    expect(refresh).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it("drops a queued refresh when the active file changes before flush", async () => {
    const { refresh, scheduler } = setup()

    scheduler.schedule({ projectId: "p1", fileId: "f1" })
    activeScope = { projectId: "p1", fileId: "f2" }
    await vi.advanceTimersByTimeAsync(50)

    expect(refresh).not.toHaveBeenCalled()
  })

  it("replaces a stale file window with a window for the new active file", async () => {
    const { refresh, scheduler } = setup()

    scheduler.schedule({ projectId: "p1", fileId: "f1" })
    await vi.advanceTimersByTimeAsync(25)
    activeScope = { projectId: "p1", fileId: "f2" }
    scheduler.schedule({ projectId: "p1", fileId: "f2" })

    await vi.advanceTimersByTimeAsync(25)
    expect(refresh).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(25)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledWith({ projectId: "p1", fileId: "f2" })
  })

  it("ignores events outside the active project or file", async () => {
    const { refresh, scheduler } = setup()

    scheduler.schedule({ projectId: "p2", fileId: "f1" })
    scheduler.schedule({ projectId: "p1", fileId: "f2" })
    await vi.advanceTimersByTimeAsync(100)

    expect(refresh).not.toHaveBeenCalled()
  })

  it("dispose cancels pending work and rejects future schedules", async () => {
    const { refresh, scheduler } = setup()

    scheduler.schedule({ projectId: "p1", fileId: "f1" })
    scheduler.dispose()
    await vi.advanceTimersByTimeAsync(100)
    scheduler.schedule({ projectId: "p1", fileId: "f1" })
    await vi.advanceTimersByTimeAsync(100)

    expect(refresh).not.toHaveBeenCalled()
  })
})

// AQU-845: the project DO broadcasts `event.applied` live and never replays it,
// so every frame that lands while a client's socket is down is lost to that
// client. Without a resync on reopen, a peer's committed cell renders blank
// until the user happens to blur+refocus the window — the reported "cells are
// empty for the other member, then fill in on their own".
describe("createReconnectResyncHandler (AQU-845 missed-broadcast recovery)", () => {
  it("does not resync on the first open — the initial read is already in flight", () => {
    const onResync = vi.fn()
    const h = createReconnectResyncHandler(onResync)

    h.handleOpen()

    expect(onResync).not.toHaveBeenCalled()
  })

  it("resyncs on every reopen after the first when the gap length is unknown", () => {
    const onResync = vi.fn()
    const h = createReconnectResyncHandler(onResync)

    h.handleOpen() // initial connect
    h.handleOpen() // reconnect after a sync-worker redeploy (no close observed)
    expect(onResync).toHaveBeenCalledTimes(1)

    h.handleOpen() // and again after the next drop
    h.handleOpen()
    expect(onResync).toHaveBeenCalledTimes(3)
  })

  it("keeps each project's reconciler on its own first-open ledger", () => {
    const a = vi.fn()
    const b = vi.fn()
    const hA = createReconnectResyncHandler(a)
    const hB = createReconnectResyncHandler(b)

    hA.handleOpen()
    hA.handleOpen()
    hB.handleOpen()

    expect(a).toHaveBeenCalledTimes(1)
    expect(b).not.toHaveBeenCalled()
  })

  it("skips the resync for a blip shorter than minDownMs — the ?since= cursor catches up on the next read", () => {
    let t = 0
    const onResync = vi.fn()
    const h = createReconnectResyncHandler(onResync, { minDownMs: 3_000, now: () => t })

    h.handleOpen() // initial
    t = 10_000
    h.handleClose()
    t = 12_000 // down 2s
    h.handleOpen()
    expect(onResync).not.toHaveBeenCalled()

    t = 20_000
    h.handleClose()
    t = 23_000 // down exactly 3s → resync
    h.handleOpen()
    expect(onResync).toHaveBeenCalledTimes(1)
  })

  it("measures the gap from the FIRST close when several closes precede one reopen", () => {
    let t = 0
    const onResync = vi.fn()
    const h = createReconnectResyncHandler(onResync, { minDownMs: 3_000, now: () => t })

    h.handleOpen()
    t = 10_000
    h.handleClose()
    t = 12_500
    h.handleClose() // a failed reconnect attempt closing again
    t = 13_500 // 3.5s since the socket first dropped
    h.handleOpen()

    expect(onResync).toHaveBeenCalledTimes(1)
  })
})

describe("file.progress.pushed (AQU-1832 live progress push)", () => {
  const counts = {
    totalCount: 4,
    filledCount: 2,
    validatedCount: 1,
    validationLevels: [1],
    audioCount: 0,
    audioValidatedCount: 0,
  }
  const frame = (over: Record<string, unknown> = {}) => JSON.stringify({
    t: "file.progress.pushed",
    project: "p1",
    file: "f1",
    lane: "",
    revision: 7,
    validationCount: 1,
    complete: false,
    counts,
    sections: [{ key: "GEN 1", ...counts }],
    ...over,
  })

  it("parses a well-formed frame and keeps fields this client does not model", () => {
    const parsed = parseProjectWsMessage(frame({
      counts: { ...counts, audioValidationLevels: [0] },
    }))
    expect(parsed).toMatchObject({
      t: "file.progress.pushed",
      project: "p1",
      file: "f1",
      lane: "",
      revision: 7,
      complete: false,
    })
    // The server already sends more than the client type names; re-serialising
    // a narrower shape here would silently drop it on the way to the resource.
    expect(
      (parsed as unknown as { counts: Record<string, unknown> }).counts.audioValidationLevels,
    ).toEqual([0])
  })

  it("keeps a named lane distinct from the default one", () => {
    expect(parseProjectWsMessage(frame({ lane: "fr" }))).toMatchObject({ lane: "fr" })
  })

  it("drops the whole frame when a counts block is incomplete", () => {
    // A progress object with a plausible shape and one absent number renders
    // as a percentage that is simply wrong; a dropped frame only costs the
    // refetch the push was saving.
    expect(parseProjectWsMessage(frame({ counts: { ...counts, filledCount: undefined } }))).toBeNull()
    expect(parseProjectWsMessage(frame({ counts: { ...counts, validationLevels: ["1"] } }))).toBeNull()
    expect(parseProjectWsMessage(frame({ sections: [{ ...counts }] }))).toBeNull()
    expect(parseProjectWsMessage(frame({ sections: [{ key: "GEN 1", totalCount: 2 }] }))).toBeNull()
  })

  it("drops a frame missing the fields that scope it", () => {
    expect(parseProjectWsMessage(frame({ lane: undefined }))).toBeNull()
    expect(parseProjectWsMessage(frame({ revision: "7" }))).toBeNull()
    expect(parseProjectWsMessage(frame({ complete: undefined }))).toBeNull()
    expect(parseProjectWsMessage(frame({ sections: undefined }))).toBeNull()
  })

  it("carries progressPushed through an event.applied frame, and only when true", () => {
    const applied = (over: Record<string, unknown>) => parseProjectWsMessage(JSON.stringify({
      t: "event.applied", id: "e1", kind: "target.cell.commit", project: "p1", file: "f1", cell: "c1",
      ...over,
    }))
    expect(applied({ progressPushed: true })).toMatchObject({ progressPushed: true })
    // Anything but an explicit true means "refetch as before" — an older
    // worker omits the field, and a truthy non-boolean is not a promise.
    expect(applied({})).not.toHaveProperty("progressPushed")
    expect(applied({ progressPushed: false })).not.toHaveProperty("progressPushed")
    expect(applied({ progressPushed: "yes" })).not.toHaveProperty("progressPushed")
  })

  it("fileInventoryChanged recognizes unknown ids in coalesced files[] and jitterMs delays push sync", () => {
    expect(
      fileInventoryChanged(
        { file: "f1", fileCreated: false, files: ["f1", "f-new"] },
        new Set(["f1"]),
      ),
    ).toBe(true)
    expect(
      fileInventoryChanged(
        { file: "f1", fileCreated: false, files: ["f1", "f2"] },
        new Set(["f1", "f2"]),
      ),
    ).toBe(false)

    const scheduled: Array<{ fn: () => void; ms: number }> = []
    const triggerLinkSync = vi.fn()
    const handle = createLinkUpstreamChangedHandler({
      currentProjectId: () => "p1",
      revalidateStaleSource: vi.fn(),
      triggerLinkSync,
      jitterMs: 2000,
      random: () => 0.5,
      now: () => 1000,
      setTimer: (fn, ms) => {
        scheduled.push({ fn, ms })
        return () => {}
      },
    })
    handle({
      t: "link.upstream-changed",
      project: "p1",
      upstream: "up",
      untilSeq: 10,
      fileIds: ["f1"],
      cellIds: [],
      filesChanged: true,
    })
    expect(triggerLinkSync).not.toHaveBeenCalled()
    expect(scheduled).toHaveLength(1)
    expect(scheduled[0].ms).toBe(1000)
    scheduled[0].fn()
    expect(triggerLinkSync).toHaveBeenCalledWith({ filesChanged: true })
  })
})
