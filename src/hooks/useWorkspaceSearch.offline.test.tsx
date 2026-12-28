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
import { writeProjectSnapshot, writeProjectSettingsSnapshot } from "@/lib/offline/project-snapshot"
import { markProjectAvailable, markProjectUnavailable } from "@/lib/offline/project-access"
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

const outbox = vi.hoisted(() => ({ records: [] as unknown[], reads: 0, fail: false, scopes: [] as unknown[], version: 0 }))
vi.mock("@/lib/sync/outbox", () => ({
  getOutboxChangeVersion: () => outbox.version,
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
  // A new outbox for each test: the search keeps a read until it changes.
  outbox.version++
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

const project = {
  id: "p1", name: "Genesis", gitlabProjectId: null,
  role: { level: 300, name: "translator", source: "org" },
}

function renderSearch(opts: {
  downloadOwner?: string
  withStore?: boolean
  getToken?: () => Promise<string | null>
  mintToken?: () => Promise<SyncTokenMintResult>
  account?: SearchAccount | null
} = {}) {
  offline.store = opts.withStore === false ? null : store
  const account = opts.account === null ? undefined : opts.account ?? { ownerKey: "me-key", username: "me" }
  const owner = opts.downloadOwner ?? account?.username
  if (owner) {
    store.commit(events.projectSynced({ id: "p1", name: "Genesis", orgId: "1", settings: null, syncedAt: new Date() }))
    writeProjectSnapshot(store, project, owner)
  }
  return renderHook(({ projectId }) => useWorkspaceSearch({
    projectId,
    getToken: opts.getToken ?? (async () => "jwt"),
    mintToken: opts.mintToken,
    account,
  }), { initialProps: { projectId: "p1" } })
}

type PassagePage = Awaited<ReturnType<typeof fetchParallelPassages>>
const NONE: PassagePage = { results: [], total: 0, totalIsLowerBound: false }

/**
 * fetchParallelPassages as the real one fans out: each project's page in the
 * order given; a project `answer` fails (throws, or null for no token) asks
 * the caller's fallback for its page, and a fallback that throws leaves it out.
 */
function fanOut(answer: (id: string, getToken: (id: string) => Promise<string | null>) => Promise<PassagePage | null>) {
  vi.mocked(fetchParallelPassages).mockImplementation(async (_q, opts, getToken, answerUnanswered) => {
    const fallback = async (id: string, err: unknown) => {
      try {
        return (await answerUnanswered?.(id, err)) ?? NONE
      } catch {
        return NONE
      }
    }
    const pages = await Promise.all(opts.projectIds.map(async (id) => {
      try {
        return (await answer(id, getToken)) ?? (await fallback(id, null))
      } catch (err) {
        return fallback(id, err)
      }
    }))
    return {
      results: pages.flatMap((p) => p.results),
      total: pages.reduce((n, p) => n + p.total, 0),
      totalIsLowerBound: pages.some((p) => p.totalIsLowerBound),
    }
  })
}

function passage(projectId: string, cellId: string): PassagePage {
  return {
    results: [{ cellId, fileId: "f9", side: "source", value: "light", snippet: "light", rank: 1, pairedValue: null, projectId }],
    total: 1,
    totalIsLowerBound: false,
  }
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
  it("does not search another account's or a refused project's downloaded cells", async () => {
    online.value = false
    const { result } = renderSearch({ downloadOwner: "other" })
    const search = () => act(async () => { await result.current.search("licht") })
    await search()
    expect(result.current).toMatchObject({ results: [], ready: false })
    writeProjectSnapshot(store, project, "me")
    markProjectUnavailable("p1")
    try {
      await search()
      expect(result.current).toMatchObject({ results: [], ready: false })
    } finally {
      markProjectAvailable("p1")
    }
    await search()
    expect(result.current.results.map((r) => r.cellId)).toEqual(["c1"])
    writeProjectSettingsSnapshot(store, "p1", {
      version: 1, updatedBy: null, updatedAt: "2026-12-15", settings: {},
      lanes: [{ id: "old", role: "target", name: null, langCode: null,
        position: 0, legacyTag: "", archivedAt: "2026-12-15" }],
    }, "me")
    await search()
    expect(result.current.results).toEqual([])
    await act(async () => { await result.current.search("light", { side: "source" }) })
    expect(result.current.results.map((row) => [row.cellId, row.paired])).toEqual([["c1", null]])
    writeProjectSnapshot(store, { ...project, files: [] }, "me")
    await act(async () => { await result.current.search("light", { side: "source" }) })
    expect(result.current.results).toEqual([])
  })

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

  it("gives no answer, as online, when a bare token fetcher has none: it cannot say it was not refused", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch({ getToken: async () => null })
    await act(async () => { await result.current.search("licht") })
    expect(fetchProjectSearch).not.toHaveBeenCalled()
    expect(result.current).toMatchObject({ results: [], loading: false })
  })

  it("reads the outbox once while it does not change, again once it does", async () => {
    online.value = false
    outbox.records = [outboxCommit("o1", "p1", "Er zij lichtjes", 1)]
    const { result } = renderSearch()
    await act(async () => { await result.current.search("licht", { side: "target" }) })
    await act(async () => { await result.current.search("lichtjes", { side: "target" }) })
    expect(outbox.reads).toBe(1)
    expect(result.current.results.map((r) => r.translated)).toEqual(["Er zij lichtjes"])
    outbox.records = [outboxCommit("o2", "p1", "Er zij lichtstralen", 2)]
    outbox.version++
    await act(async () => { await result.current.search("lichtstralen", { side: "target" }) })
    expect(outbox.reads).toBe(2)
    expect(result.current.results.map((r) => r.translated)).toEqual(["Er zij lichtstralen"])
  })

  it("reads the outbox again after a read that failed", async () => {
    online.value = false
    outbox.fail = true
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch()
    await act(async () => { await result.current.search("licht", { side: "target" }) })
    outbox.fail = false
    await act(async () => { await result.current.search("licht", { side: "target" }) })
    expect(outbox.reads).toBe(2)
    expect(result.current.results.map((r) => r.cellId)).toEqual(["c1"])
  })

  it("keeps the other projects' passages when this project's copy cannot be read", async () => {
    outbox.fail = true
    fanOut(async (id) => {
      if (id === "p1") throw new TypeError("Load failed")
      return passage(id, "x2")
    })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch()
    await act(async () => {
      await result.current.searchParallelPassages("there be light", { side: "source", projectIds: ["p1", "p2"] })
    })
    expect(result.current.results.map((r) => r.cellId)).toEqual(["x2"])
    expect(result.current.loading).toBe(false)
  })

  it("puts this project's passages from the copy where the server's would have been", async () => {
    fanOut(async (id) => {
      if (id === "p1") throw new TypeError("Load failed")
      return passage(id, `x-${id}`)
    })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch()
    await act(async () => {
      await result.current.searchParallelPassages("there be light", { side: "source", projectIds: ["p0", "p1", "p2"] })
    })
    expect(result.current.results.map((r) => r.cellId)).toEqual(["x-p0", "c1", "x-p2"])
    expect(result.current.total).toBe(3)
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

  it("signed out: keeps edits under the current name even when a stored account has that username", async () => {
    online.value = false
    sessions.usernames = ["anna"]
    queueCommit("q1", "Er zij lichtjes", "anna", 1)
    const { result } = renderSearch({ account: { ownerKey: null, username: null, localAuthor: "anna" } })
    await act(async () => { await result.current.search("lichtjes", { side: "target" }) })
    expect(result.current.results.map((r) => r.translated)).toEqual(["Er zij lichtjes"])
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
    fanOut(async () => { throw Object.assign(new Error("unauthorized"), { status: 401 }) })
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
    // A token getter that throws reaches the fallback with the error.
    fanOut(async (id, getToken) => ((await getToken(id)) ? NONE : null))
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
    fanOut(async () => { throw new TypeError("Load failed") })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = renderSearch()
    await act(async () => { await result.current.searchParallelPassages("there be light", { side: "source" }) })
    expect(result.current.results.map((r) => r.cellId)).toEqual(["c1"])
  })

  it("does not answer passages from the downloaded copy when the server refuses this project", async () => {
    fanOut(async () => { throw Object.assign(new Error("forbidden"), { status: 403 }) })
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
