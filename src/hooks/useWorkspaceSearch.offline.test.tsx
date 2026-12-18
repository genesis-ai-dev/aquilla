/**
 * Desktop app: Find & Replace answers from the downloaded copy when the
 * server cannot be asked (field report 2026-11-17: find/replace does nothing
 * offline).
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { makeInMemoryAdapter } from "@livestore/adapter-web"
import { createStorePromise, type Store } from "@livestore/livestore"
import { useWorkspaceSearch } from "./useWorkspaceSearch"
import { fetchParallelPassages, fetchProjectSearch } from "@/lib/sync/search-read"
import { events, schema } from "@/lib/offline/schema"
import type { SyncTokenMintResult } from "@/lib/sync/sync-token"
import type { SearchAccount } from "@/lib/offline/search-fallback"

vi.mock("@/lib/sync/search-read", () => ({
  fetchProjectSearch: vi.fn(),
  fetchParallelPassages: vi.fn(),
}))
vi.mock("@/lib/offline/is-tauri", () => ({ isTauriRuntime: () => true }))
const offline = vi.hoisted(() => ({ store: null as unknown }))
vi.mock("@/context/OfflineStoreContext", () => ({
  useOfflineStore: () => ({ store: offline.store, loading: false, error: null }),
}))
const online = vi.hoisted(() => ({ value: null as boolean | null }))
vi.mock("@/lib/offline/connectivity", () => ({
  desktopConnectivity: { current: () => online.value },
}))

const outbox = vi.hoisted(() => ({ records: [] as unknown[], reads: 0, fail: false, scopes: [] as unknown[] }))
vi.mock("@/lib/sync/outbox", () => ({
  readOutboxBatch: async (_limit: number, scope?: unknown) => {
    outbox.reads++
    outbox.scopes.push(scope)
    if (outbox.fail) throw new Error("IDB blocked")
    return outbox.records
  },
}))
const sessions = vi.hoisted(() => ({ usernames: [] as string[] }))
vi.mock("@/lib/frontier/session-store", () => ({
  listSessions: async () => sessions.usernames.map((username) => ({ key: username, username })),
}))

let store: Store<typeof schema>
let seq = 0

beforeEach(async () => {
  vi.mocked(fetchProjectSearch).mockReset()
  vi.mocked(fetchParallelPassages).mockReset()
  online.value = null
  outbox.records = []
  outbox.reads = 0
  outbox.fail = false
  outbox.scopes = []
  sessions.usernames = []
  store = await createStorePromise({ schema, storeId: `hook-search-${++seq}`, adapter: makeInMemoryAdapter() })
  store.commit(events.offlineProjectStatusSet({ projectId: "p1", status: "ready", syncedAt: new Date(), queueDepth: 0 }))
  for (const [side, value] of [["source", "Let there be light"], ["target", "Er zij licht"]] as const) {
    store.commit(
      events.cellSynced({
        projectId: "p1", fileId: "f1", cellId: "c1", side, targetLang: "", laneId: null, value,
        valueHtml: null, eventId: `c1-${side}`, sourceEventId: null, validated: false, aiDrafted: false,
        sequenceIndex: 0, canonicalRef: "GEN 1:3",
      }),
    )
  }
})

const serverPage = {
  results: [{ cellId: "s1", fileId: "f1", side: "target" as const, value: "server", snippet: "server", rank: 1 }],
  total: 1,
  totalIsLowerBound: false,
}

function renderSearch(opts: {
  withStore?: boolean
  getToken?: () => Promise<string | null>
  mintToken?: () => Promise<SyncTokenMintResult>
  account?: SearchAccount | null
} = {}) {
  offline.store = opts.withStore === false ? null : store
  const account = opts.account === null ? undefined : opts.account ?? { ownerKey: "me-key", username: "me" }
  return renderHook(({ projectId }) => useWorkspaceSearch({
    projectId,
    getToken: opts.getToken ?? (async () => "jwt"),
    mintToken: opts.mintToken,
    account,
  }), { initialProps: { projectId: "p1" } })
}

function queueCommit(id: string, value: string, author: string, clientTs: number) {
  store.commit(
    events.eventQueued({
      id, projectId: "p1", fileId: "f1", cellId: "c1", kind: "target.cell.commit", payload: { value },
      parentId: null, author, schemaVersion: 1, clientTs: new Date(clientTs), createdAt: new Date(clientTs),
    }),
  )
}

function outboxCommit(id: string, projectId: string, value: string, clientTs: number) {
  return {
    id, enqueuedAt: clientTs, attempts: 0, lastAttemptAt: null, lastError: null, status: "pending",
    event: {
      id, schemaVersion: 1, kind: "target.cell.commit", projectId, fileId: "f1", cellId: "c1",
      parentId: null, author: "me", payload: { value }, clientTs,
    },
  }
}

describe("useWorkspaceSearch offline fallback", () => {
  it("searches the downloaded copy without asking the server when the app is offline", async () => {
    online.value = false
    const getToken = vi.fn(async () => "jwt")
    const { result } = renderSearch({ getToken })
    await act(async () => { await result.current.search("licht", { side: "target" }) })
    expect(fetchProjectSearch).not.toHaveBeenCalled()
    expect(getToken).not.toHaveBeenCalled()
    expect(result.current.results.map((r) => [r.cellId, r.translated, r.paired])).toEqual([
      ["c1", "Er zij licht", "Let there be light"],
    ])
    expect(result.current).toMatchObject({ total: 1, ready: true, loading: false })
  })

  it("lays edits waiting in the IndexedDB outbox over the downloaded copy", async () => {
    online.value = false
    // A commit that fell back to the outbox (store still booting), and one for another project.
    outbox.records = [outboxCommit("o1", "p1", "Er zij lichtjes", 1), outboxCommit("o2", "p2", "nope", 2)]
    const { result } = renderSearch()
    await act(async () => { await result.current.search("licht", { side: "target" }) })
    expect(result.current.results).toEqual([])
    await act(async () => { await result.current.search("lichtjes", { side: "target" }) })
    expect(result.current.results.map((r) => r.translated)).toEqual(["Er zij lichtjes"])
  })

  it("does not scan the copy for a search a newer one replaced while the server failed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    let failFirst: (err: unknown) => void = () => {}
    vi.mocked(fetchProjectSearch)
      .mockImplementationOnce(() => new Promise((_, reject) => { failFirst = reject }))
      .mockResolvedValueOnce(serverPage)
    const { result } = renderSearch()
    let first: Promise<void> = Promise.resolve()
    await act(async () => {
      first = result.current.search("licht")
      await Promise.resolve()
    })
    await act(async () => { await result.current.search("light") })
    const scans = vi.spyOn(store, "query")
    await act(async () => {
      failFirst(new TypeError("Load failed"))
      await first
    })
    expect(scans).not.toHaveBeenCalled()
    expect(outbox.reads).toBe(0)
    expect(result.current.results.map((r) => r.cellId)).toEqual(["s1"])
  })

  it("drops a search still running when the project changes", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    let failFirst: (err: unknown) => void = () => {}
    vi.mocked(fetchProjectSearch).mockImplementationOnce(() => new Promise((_, reject) => { failFirst = reject }))
    const { result, rerender } = renderSearch()
    let first: Promise<void> = Promise.resolve()
    await act(async () => {
      first = result.current.search("licht")
      await Promise.resolve()
    })
    rerender({ projectId: "p2" })
    await act(async () => {
      failFirst(new TypeError("Load failed"))
      await first
    })
    expect(result.current).toMatchObject({ results: [], ready: false })
  })

  it("keeps asking the server while online", async () => {
    online.value = true
    vi.mocked(fetchProjectSearch).mockResolvedValue(serverPage)
    const { result } = renderSearch()
    await act(async () => { await result.current.search("licht") })
    expect(result.current.results.map((r) => r.cellId)).toEqual(["s1"])
  })

  it("falls back to the downloaded copy when the server request fails", async () => {
    vi.mocked(fetchProjectSearch).mockRejectedValue(new TypeError("Load failed"))
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch()
    await act(async () => { await result.current.search("licht") })
    expect(result.current.results.map((r) => r.cellId)).toEqual(["c1"])
  })

  it("falls back when no token can be minted", async () => {
    const { result } = renderSearch({ getToken: async () => null })
    await act(async () => { await result.current.search("licht") })
    expect(fetchProjectSearch).not.toHaveBeenCalled()
    expect(result.current.results.map((r) => r.cellId)).toEqual(["c1"])
  })

  it("reads the outbox for the signed-in account, never the outbox's own (maybe unhydrated) owner", async () => {
    online.value = false
    const { result } = renderSearch({ account: { ownerKey: "acct-b", username: "bea" } })
    await act(async () => { await result.current.search("licht", { side: "target" }) })
    expect(outbox.scopes).toEqual([{ ownerKey: "acct-b" }])
  })

  it("gives no answer from the copy while the account is not known yet", async () => {
    online.value = false
    const { result } = renderSearch({ account: null })
    await act(async () => { await result.current.search("licht", { side: "target" }) })
    expect(outbox.reads).toBe(0)
    expect(result.current).toMatchObject({ results: [], loading: false })
  })

  it("signed in: lays only the session username's queued edits", async () => {
    online.value = false
    queueCommit("q1", "Er zij lichtjes", "someone", 1)
    const { result } = renderSearch({ account: { ownerKey: "me-key", username: "me" } })
    await act(async () => { await result.current.search("lichtjes", { side: "target" }) })
    expect(result.current.results).toEqual([])
  })

  it("signed out: keeps edits made under an earlier Preferences name, drops a stored account's", async () => {
    online.value = false
    sessions.usernames = ["other-account"]
    // Written as "Pat"; the Preferences name has since become "Patricia".
    queueCommit("q1", "Er zij lichtjes", "Pat", 1)
    const { result } = renderSearch({ account: { ownerKey: null, username: null } })
    await act(async () => { await result.current.search("lichtjes", { side: "target" }) })
    expect(result.current.results.map((r) => r.translated)).toEqual(["Er zij lichtjes"])
    expect(outbox.scopes.at(-1)).toEqual({ ownerKey: null })

    queueCommit("q2", "Er zij lichtstralen", "other-account", 2)
    await act(async () => { await result.current.search("lichtstralen", { side: "target" }) })
    expect(result.current.results).toEqual([])
    // The stored account's later edit does not hide the local one either.
    await act(async () => { await result.current.search("lichtjes", { side: "target" }) })
    expect(result.current.results.map((r) => r.translated)).toEqual(["Er zij lichtjes"])
  })

  it("falls back when the search itself says the session expired (401)", async () => {
    vi.mocked(fetchProjectSearch).mockRejectedValue(Object.assign(new Error("unauthorized"), { status: 401 }))
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch()
    await act(async () => { await result.current.search("licht") })
    expect(result.current.results.map((r) => r.cellId)).toEqual(["c1"])
  })

  it("answers passages from the copy when the server says this project's session expired (401)", async () => {
    vi.mocked(fetchParallelPassages).mockImplementation(async (_q, opts, _getToken, onFailure) => {
      for (const id of opts.projectIds) onFailure?.(id, Object.assign(new Error("unauthorized"), { status: 401 }))
      return { results: [], total: 0, totalIsLowerBound: false }
    })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch()
    await act(async () => { await result.current.searchParallelPassages("there be light", { side: "source" }) })
    expect(result.current.results.map((r) => r.cellId)).toEqual(["c1"])
  })

  it("does not answer from the downloaded copy when the token mint is refused (removed from the project)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch({ mintToken: async () => ({ token: null, status: 403 }) })
    await act(async () => { await result.current.search("licht") })
    expect(fetchProjectSearch).not.toHaveBeenCalled()
    expect(result.current).toMatchObject({ results: [], loading: false })
  })

  it("falls back when the mint says the session expired (401): the project was not taken away", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch({ mintToken: async () => ({ token: null, status: 401 }) })
    await act(async () => { await result.current.search("licht") })
    expect(fetchProjectSearch).not.toHaveBeenCalled()
    expect(result.current.results.map((r) => r.cellId)).toEqual(["c1"])
  })

  it("gives no answer when the outbox cannot be read, rather than one missing pending edits", async () => {
    online.value = false
    outbox.fail = true
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch()
    await act(async () => { await result.current.search("licht", { side: "target" }) })
    expect(result.current).toMatchObject({ results: [], loading: false })
  })

  it("still falls back when the mint could not reach the server", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch({ mintToken: async () => ({ token: null, status: null }) })
    await act(async () => { await result.current.search("licht") })
    expect(result.current.results.map((r) => r.cellId)).toEqual(["c1"])
  })

  it("does not answer passages from the downloaded copy when the token mint is refused", async () => {
    // The real fan-out: a token getter that throws reaches onProjectFailure with the error.
    vi.mocked(fetchParallelPassages).mockImplementation(async (_q, opts, getToken, onFailure) => {
      for (const id of opts.projectIds) {
        try {
          if (!(await getToken(id))) onFailure?.(id, null)
        } catch (err) {
          onFailure?.(id, err)
        }
      }
      return { results: [], total: 0, totalIsLowerBound: false }
    })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch({ mintToken: async () => ({ token: null, status: 403 }) })
    await act(async () => { await result.current.searchParallelPassages("there be light", { side: "source" }) })
    expect(result.current.results).toEqual([])
  })

  it("shows no results for a failed search when the project is not downloaded", async () => {
    vi.mocked(fetchProjectSearch).mockRejectedValue(new TypeError("Load failed"))
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch({ withStore: false })
    await act(async () => { await result.current.search("licht") })
    expect(result.current.results).toEqual([])
  })

  it("answers a passages search for this project from the downloaded copy when offline", async () => {
    online.value = false
    const { result } = renderSearch()
    await act(async () => { await result.current.searchParallelPassages("there be light", { side: "source" }) })
    expect(fetchParallelPassages).not.toHaveBeenCalled()
    expect(result.current.results.map((r) => [r.cellId, r.original, r.paired])).toEqual([
      ["c1", "Let there be light", "Er zij licht"],
    ])
  })

  it("does not answer from the downloaded copy when the server refuses the search", async () => {
    vi.mocked(fetchProjectSearch).mockRejectedValue(Object.assign(new Error("forbidden"), { status: 403 }))
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch()
    await act(async () => { await result.current.search("licht") })
    expect(result.current.results).toEqual([])
    expect(result.current.loading).toBe(false)
  })

  it("still falls back on a server error that is not a refusal", async () => {
    vi.mocked(fetchProjectSearch).mockRejectedValue(Object.assign(new Error("bad gateway"), { status: 502 }))
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch()
    await act(async () => { await result.current.search("licht") })
    expect(result.current.results.map((r) => r.cellId)).toEqual(["c1"])
  })

  it("answers a passages search from the downloaded copy when connectivity is unknown and the server fails", async () => {
    vi.mocked(fetchParallelPassages).mockImplementation(async (_q, opts, _getToken, onFailure) => {
      for (const id of opts.projectIds) onFailure?.(id, new TypeError("Load failed"))
      return { results: [], total: 0, totalIsLowerBound: false }
    })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch()
    await act(async () => { await result.current.searchParallelPassages("there be light", { side: "source" }) })
    expect(result.current.results.map((r) => r.cellId)).toEqual(["c1"])
  })

  it("does not answer passages from the downloaded copy when the server refuses this project", async () => {
    vi.mocked(fetchParallelPassages).mockImplementation(async (_q, opts, _getToken, onFailure) => {
      for (const id of opts.projectIds) onFailure?.(id, Object.assign(new Error("forbidden"), { status: 403 }))
      return { results: [], total: 0, totalIsLowerBound: false }
    })
    const { result } = renderSearch()
    await act(async () => { await result.current.searchParallelPassages("there be light", { side: "source" }) })
    expect(result.current.results).toEqual([])
  })

  it("marks an offline multi-project passages total as partial", async () => {
    online.value = false
    const { result } = renderSearch()
    await act(async () => {
      await result.current.searchParallelPassages("there be light", { side: "source", projectIds: ["p1", "p2"] })
    })
    expect(result.current.results.map((r) => r.cellId)).toEqual(["c1"])
    expect(result.current.totalIsLowerBound).toBe(true)
  })

  it("searches without the copy when the store cannot even say it is ready", async () => {
    online.value = false
    vi.mocked(fetchProjectSearch).mockResolvedValue(serverPage)
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch()
    vi.spyOn(store, "query").mockImplementation(() => { throw new Error("store shut down") })
    await act(async () => { await result.current.search("licht") })
    expect(result.current).toMatchObject({ loading: false })
    expect(result.current.results.map((r) => r.cellId)).toEqual(["s1"])
  })

  it("stops loading when the offline passages search throws", async () => {
    online.value = false
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch()
    // The readiness check passes; the search itself then throws.
    const real = store.query.bind(store)
    let calls = 0
    vi.spyOn(store, "query").mockImplementation(((...args: Parameters<typeof real>) => {
      if (calls++ === 0) return real(...args)
      throw new Error("store shut down")
    }) as typeof store.query)
    await act(async () => { await result.current.searchParallelPassages("there be light", { side: "source" }) })
    expect(result.current).toMatchObject({ results: [], loading: false })
  })
})
