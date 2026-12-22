import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, waitFor, act } from "@testing-library/react"
import type { StaleSourceResponse } from "@/lib/sync/stale-source-read-types"

function makeResponse(staleCellIds: string[], extra: Partial<StaleSourceResponse> = {}): StaleSourceResponse {
  return {
    projectId: "p1",
    fileId: "f1",
    staleCellIds,
    tombstonedCellIds: [],
    upstreamStaleCellIds: [],
    upstreamProjectId: null,
    behindSeq: null,
    ancestorBehind: false,
    ...extra,
  }
}

const fetchMock =
  vi.fn<(projectId: string, fileId: string, jwt: string) => Promise<StaleSourceResponse>>()

vi.mock("@/lib/sync/stale-source-read", () => ({
  fetchStaleSourceResponse: (...args: unknown[]) =>
    fetchMock(...(args as Parameters<typeof fetchMock>)),
  StaleSourceError: class StaleSourceError extends Error {
    status: number
    body: string
    constructor(status: number, body: string) {
      super(body)
      this.status = status
      this.body = body
      this.name = "StaleSourceError"
    }
  },
}))

import { useStaleSourceCells } from "./useStaleSourceCells"
import { STALL_WATCHDOG_MS } from "@/test-utils/timeouts"

const getToken = async () => "jwt"

beforeEach(() => {
  fetchMock.mockReset()
  // AQU-476: the hook fires a fire-and-forget lazy-pull trigger
  // (POST .../link/sync) alongside the stale-source fetch — stub the global
  // fetch so that call resolves quietly instead of hitting the network.
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }))
})

describe("useStaleSourceCells", () => {
  it("returns the set of stale cell ids on success", async () => {
    fetchMock.mockResolvedValueOnce(makeResponse(["c1", "c3", "c7"]))
    const { result } = renderHook(() =>
      useStaleSourceCells({ projectId: "p1", fileId: "f1", getToken }),
    )
    await waitFor(() => expect(result.current.staleCellIds.size).toBe(3))
    expect(result.current.lastSuccessfulFetchKey).toBe("p1\u0000f1")
    expect(result.current.staleCellIds.has("c1")).toBe(true)
    expect(result.current.staleCellIds.has("c2")).toBe(false)
    expect(result.current.isError).toBe(false)
  })

  it("returns an empty set without fetching when projectId is null", async () => {
    const { result } = renderHook(() =>
      useStaleSourceCells({ projectId: null, fileId: "f1", getToken }),
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(result.current.staleCellIds.size).toBe(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("falls back to empty set on fetch error (soft signal)", async () => {
    fetchMock.mockRejectedValueOnce(new Error("network"))
    const { result } = renderHook(() =>
      useStaleSourceCells({ projectId: "p1", fileId: "f1", getToken }),
    )
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.staleCellIds.size).toBe(0)
    expect(result.current.isError).toBe(true)
  })

  it("revalidate() refetches with the latest data", async () => {
    fetchMock.mockResolvedValueOnce(makeResponse(["c1"]))
    const { result } = renderHook(() =>
      useStaleSourceCells({ projectId: "p1", fileId: "f1", getToken }),
    )
    await waitFor(() => expect(result.current.staleCellIds.has("c1")).toBe(true))
    fetchMock.mockResolvedValueOnce(makeResponse([]))
    act(() => { result.current.revalidate() })
    await waitFor(() => expect(result.current.staleCellIds.size).toBe(0))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("surfaces tombstonedCellIds and behindSeq from the response (AQU-476)", async () => {
    fetchMock.mockResolvedValueOnce(
      makeResponse(["c1"], { tombstonedCellIds: ["c9"], behindSeq: { upstream: 10, cursor: 5 } }),
    )
    const { result } = renderHook(() =>
      useStaleSourceCells({ projectId: "p1", fileId: "f1", getToken }),
    )
    await waitFor(() => expect(result.current.tombstonedCellIds.has("c9")).toBe(true))
    expect(result.current.behindSeq).toEqual({ upstream: 10, cursor: 5 })
  })

  it("surfaces upstreamStaleCellIds and ancestorBehind from the response (AQU-477)", async () => {
    fetchMock.mockResolvedValueOnce(
      makeResponse(["c1"], { upstreamStaleCellIds: ["c2"], ancestorBehind: true }),
    )
    const { result } = renderHook(() =>
      useStaleSourceCells({ projectId: "p1", fileId: "f1", getToken }),
    )
    await waitFor(() => expect(result.current.upstreamStaleCellIds.has("c2")).toBe(true))
    expect(result.current.staleCellIds.has("c1")).toBe(true)
    expect(result.current.ancestorBehind).toBe(true)
  })

  it("fires the mirror-sync lazy-pull trigger alongside the stale-source fetch (AQU-476 §7)", async () => {
    fetchMock.mockResolvedValueOnce(makeResponse([]))
    renderHook(() => useStaleSourceCells({ projectId: "p1", fileId: "f1", getToken }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    const triggerCall = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => String(c[0]).includes("/link/sync"),
    )
    expect(triggerCall).toBeTruthy()
    expect((triggerCall![1] as RequestInit).method).toBe("POST")
  })

  it("says when the lazy-pull sync gave linked cells their import envelope", async () => {
    // The open file was read before that sync finished: its cells have to be
    // read again before an IDML export of them can find a locator.
    fetchMock.mockResolvedValue(makeResponse([]))
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ranSync: true, envelopesRepaired: 1032 }), { status: 200 }),
    )
    const onEnvelopesRepaired = vi.fn()
    renderHook(() => useStaleSourceCells({ projectId: "p1", fileId: "f1", getToken, onEnvelopesRepaired }))
    await waitFor(() => expect(onEnvelopesRepaired).toHaveBeenCalledTimes(1))
  })

  it("stays quiet after a sync that repaired nothing", async () => {
    fetchMock.mockResolvedValue(makeResponse([]))
    const onEnvelopesRepaired = vi.fn()
    renderHook(() => useStaleSourceCells({ projectId: "p1", fileId: "f1", getToken, onEnvelopesRepaired }))
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(onEnvelopesRepaired).not.toHaveBeenCalled()
  })

  it("retries on null token without surfacing isError, then falls back quietly", async () => {
    const { result } = renderHook(() =>
      useStaleSourceCells({
        projectId: "p1",
        fileId: "f1",
        getToken: async () => null,
      }),
    )
    // First null shouldn't flip to error — staleness is a soft signal.
    await new Promise((r) => setTimeout(r, 100))
    expect(result.current.isError).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
    // After ~6 backoff attempts the hook gives up and shows empty (no error).
    await waitFor(
      () => expect(result.current.staleCellIds.size).toBe(0),
      { timeout: 10_000 },
    )
    expect(result.current.isError).toBe(false)
  })

  // QA-BUG-3: the lazy-pull sync and the stale-source read race — the read
  // can land before the mirror's writes are visible, showing a transient
  // wrong-tone badge. A single delayed re-fetch after the sync settles lands
  // the post-sync truth without a manual reload.
  it("schedules exactly one delayed re-fetch after the lazy-pull sync settles (QA-BUG-3)", async () => {
    vi.useFakeTimers()
    try {
      fetchMock.mockResolvedValueOnce(makeResponse(["c1"], { ancestorBehind: true }))
      const { result } = renderHook(() =>
        useStaleSourceCells({ projectId: "p1", fileId: "f1", getToken }),
      )
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1), { timeout: STALL_WATCHDOG_MS })
      expect(result.current.ancestorBehind).toBe(true)

      // The sync's mirror commit is now "done" server-side; the next read
      // should reflect the settled (post-sync) truth.
      fetchMock.mockResolvedValueOnce(makeResponse([], { ancestorBehind: false }))

      // Advance past POST_SYNC_REFETCH_DELAY_MS (2500ms) — triggerLinkSync's
      // fetch mock resolves on the next microtask, so flush that first.
      await vi.advanceTimersByTimeAsync(2600)

      await vi.waitFor(() => expect(result.current.ancestorBehind).toBe(false), { timeout: STALL_WATCHDOG_MS })
      expect(fetchMock).toHaveBeenCalledTimes(2)

      // No further re-fetches beyond the one scheduled follow-up.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it("cancels the pending delayed re-fetch on unmount (QA-BUG-3)", async () => {
    vi.useFakeTimers()
    try {
      fetchMock.mockResolvedValueOnce(makeResponse(["c1"]))
      const { unmount } = renderHook(() =>
        useStaleSourceCells({ projectId: "p1", fileId: "f1", getToken }),
      )
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1), { timeout: STALL_WATCHDOG_MS })

      unmount()
      await vi.advanceTimersByTimeAsync(5000)

      // The unmounted hook's scheduled re-fetch must not fire.
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  // AQU-2654: the settle read exists for a read that raced the sync's writes.
  // A sync that says it wrote nothing (no link, or caught up) raced nothing.
  it("sends no settle read after a sync that did nothing", async () => {
    vi.useFakeTimers()
    try {
      vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({
        ranSync: false, cellsMirrored: 0, filesMirrored: 0, fromSeq: 0, toSeq: 0, skippedHashEqual: 0, windows: 0, more: false,
      }), { status: 200 }))
      fetchMock.mockResolvedValue(makeResponse(["c1"]))
      renderHook(() => useStaleSourceCells({ projectId: "p1", fileId: "f1", getToken }))
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1), { timeout: STALL_WATCHDOG_MS })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps the settle read after a sync that ran, or that has more to do", async () => {
    vi.useFakeTimers()
    try {
      const answers = [
        { ranSync: true, cellsMirrored: 0, filesMirrored: 0, more: false },
        { ranSync: false, cellsMirrored: 0, filesMirrored: 0, more: true },
      ]
      for (const [i, answer] of answers.entries()) {
        fetchMock.mockReset()
        vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify(answer), { status: 200 }))
        fetchMock.mockResolvedValue(makeResponse(["c1"]))
        const { unmount } = renderHook(() => useStaleSourceCells({ projectId: "p1", fileId: `f${i}`, getToken }))
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1), { timeout: STALL_WATCHDOG_MS })
        await vi.advanceTimersByTimeAsync(2600)
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: STALL_WATCHDOG_MS })
        unmount()
      }
    } finally {
      vi.useRealTimers()
    }
  })

  // AQU-2654: "a background refresh must not flip visible state".
  it("a revalidation that finds the same staleness shows no loading state and keeps every identity", async () => {
    fetchMock.mockImplementation(async () => makeResponse(["c1", "c2"], {
      tombstonedCellIds: ["t1"],
      behindSeq: { upstream: 9, cursor: 4 },
    }))
    const seenLoading: boolean[] = []
    let renders = 0
    const { result } = renderHook(() => {
      const state = useStaleSourceCells({ projectId: "p1", fileId: "f1", getToken })
      renders += 1
      seenLoading.push(state.isLoading)
      return state
    })
    await waitFor(() => expect(result.current.lastSuccessfulFetchKey).toBe("p1\u0000f1"))
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    const before = result.current
    const rendersBefore = renders
    seenLoading.length = 0

    act(() => result.current.refetch())
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    await act(async () => { await Promise.resolve() })

    expect(result.current.staleCellIds).toBe(before.staleCellIds)
    expect(result.current.tombstonedCellIds).toBe(before.tombstonedCellIds)
    expect(result.current.upstreamStaleCellIds).toBe(before.upstreamStaleCellIds)
    expect(result.current.behindSeq).toBe(before.behindSeq)
    expect(seenLoading).not.toContain(true)
    expect(renders).toBe(rendersBefore)
  })

  it("a revalidation that finds a change applies it, still without a loading state", async () => {
    fetchMock.mockResolvedValueOnce(makeResponse(["c1"]))
    const seenLoading: boolean[] = []
    const { result } = renderHook(() => {
      const state = useStaleSourceCells({ projectId: "p1", fileId: "f1", getToken })
      seenLoading.push(state.isLoading)
      return state
    })
    await waitFor(() => expect(result.current.staleCellIds.has("c1")).toBe(true))
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    const tombstonedBefore = result.current.tombstonedCellIds
    seenLoading.length = 0

    fetchMock.mockResolvedValueOnce(makeResponse(["c1", "c9"]))
    act(() => result.current.refetch())
    await waitFor(() => expect(result.current.staleCellIds.has("c9")).toBe(true))
    expect(result.current.tombstonedCellIds).toBe(tombstonedBefore)
    expect(seenLoading).not.toContain(true)
  })

  // QA-BUG-2 (AQU-479 push accelerator): syncNow is the awaitable path the
  // link.upstream-changed handler uses so it can revalidate CELLS after the
  // sync resolves, not just the staleness badge.
  it("syncNow() awaits the mirror-sync POST, THEN revalidates staleness", async () => {
    let resolveFetch!: (value: Response) => void
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      () => new Promise<Response>((resolve) => { resolveFetch = resolve }),
    )
    fetchMock.mockResolvedValueOnce(makeResponse([]))
    const { result } = renderHook(() =>
      useStaleSourceCells({ projectId: "p1", fileId: "f1", getToken }),
    )
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

    fetchMock.mockResolvedValueOnce(makeResponse(["c9"]))
    const syncPromise = result.current.syncNow()

    // The stale-source GET must not have refired yet — syncNow awaits the
    // POST /link/sync response before revalidating.
    await new Promise((r) => setTimeout(r, 20))
    expect(fetchMock).toHaveBeenCalledTimes(1)

    resolveFetch(new Response(JSON.stringify({ ranSync: true }), { status: 200 }))
    await syncPromise

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.staleCellIds.has("c9")).toBe(true))
    fetchSpy.mockRestore()
  })

  // AQU-1545: the push handler re-reads progress and the file list only after
  // a sync that went through.
  it("syncNow() sends one sync and resolves true when it succeeds", async () => {
    // A fresh Response per call: the mount's own lazy-pull sync reads one too.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ projectId: "p1", ranSync: true }), { status: 200 }),
    )
    fetchMock.mockResolvedValue(makeResponse([]))
    const { result } = renderHook(() =>
      useStaleSourceCells({ projectId: "p1", fileId: "f1", getToken }),
    )
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const syncPosts = () => fetchSpy.mock.calls.filter((c) => String(c[0]).includes("/link/sync")).length
    const before = syncPosts()

    await expect(result.current.syncNow()).resolves.toBe(true)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    // The staleness re-read that follows must not trigger a second sync: the
    // server answers a sync requested mid-sync with another fold.
    expect(syncPosts() - before).toBe(1)
    fetchSpy.mockRestore()
  })

  it("syncNow() resolves false when the sync request fails", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response("link sync failed", { status: 502 }),
    )
    fetchMock.mockResolvedValue(makeResponse([]))
    const { result } = renderHook(() =>
      useStaleSourceCells({ projectId: "p1", fileId: "f1", getToken }),
    )
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

    await expect(result.current.syncNow()).resolves.toBe(false)
    fetchSpy.mockRestore()
  })

  it("refetch() re-reads staleness without triggering a sync", async () => {
    // The push handler's frame-time read. A sync fired here raced the
    // handler's own and made it the empty second fold.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ ranSync: false }), { status: 200 }),
    )
    fetchMock.mockResolvedValue(makeResponse([]))
    const { result } = renderHook(() =>
      useStaleSourceCells({ projectId: "p1", fileId: "f1", getToken }),
    )
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const syncPosts = () => fetchSpy.mock.calls.filter((c) => String(c[0]).includes("/link/sync")).length
    const before = syncPosts()

    act(() => result.current.refetch())

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(syncPosts()).toBe(before)
    fetchSpy.mockRestore()
  })

  it("calls onMirrorSynced only when the lazy-pull sync actually mirrored files or cells", async () => {
    const onMirrorSynced = vi.fn()
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ranSync: true,
            filesMirrored: 2,
            cellsMirrored: 120,
            more: false,
            touchedFileIds: ["f1", "f2"],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ranSync: false,
            filesMirrored: 0,
            cellsMirrored: 0,
            more: false,
          }),
          { status: 200 },
        ),
      )
    fetchMock.mockResolvedValue(makeResponse([]))

    const { rerender } = renderHook(
      ({ fileId }) =>
        useStaleSourceCells({ projectId: "p1", fileId, getToken, onMirrorSynced }),
      { initialProps: { fileId: "f1" } },
    )
    await waitFor(() => expect(onMirrorSynced).toHaveBeenCalledTimes(1))
    expect(onMirrorSynced).toHaveBeenCalledWith({
      filesMirrored: 2,
      cellsMirrored: 120,
      touchedFileIds: ["f1", "f2"],
    })

    // Switching to another file when the link is caught up (idle) does NOT fire onMirrorSynced.
    rerender({ fileId: "f2" })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(onMirrorSynced).toHaveBeenCalledTimes(1)
    fetchSpy.mockRestore()
  })
})
