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

let store: Store<typeof schema>
let seq = 0

beforeEach(async () => {
  vi.mocked(fetchProjectSearch).mockReset()
  vi.mocked(fetchParallelPassages).mockReset()
  online.value = null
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

function renderSearch(opts: { withStore?: boolean; getToken?: () => Promise<string | null> } = {}) {
  offline.store = opts.withStore === false ? null : store
  return renderHook(() => useWorkspaceSearch({ projectId: "p1", getToken: opts.getToken ?? (async () => "jwt") }))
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
})
