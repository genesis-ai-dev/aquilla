// Phase 2b tests for useCellEditHistory. Uses the same mock-the-wrapper
// pattern as useCells.test.tsx — no React Query, no global fetch mocking.

import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, waitFor, act, fireEvent } from "@testing-library/react"
import type { CellHistoryEvent } from "@/lib/sync/history-read-types"

const fetchCellHistoryMock = vi.fn<
  (
    projectId: string,
    fileId: string,
    cellId: string,
    jwt: string,
    opts?: { limit?: number },
  ) => Promise<CellHistoryEvent[]>
>()

vi.mock("@/lib/sync/history-read", async (importOriginal) => ({
  // Keep the real HistoryReadError: the hook classifies failures by it.
  ...(await importOriginal<typeof import("@/lib/sync/history-read")>()),
  fetchCellHistory: (...args: unknown[]) =>
    fetchCellHistoryMock(...(args as Parameters<typeof fetchCellHistoryMock>)),
}))

import { useCellEditHistory } from "./useCellEditHistory"
import { HistoryReadError } from "@/lib/sync/history-read"
import { invalidateCellHistory } from "@/lib/sync/history-invalidation"

function makeEvent(
  over: Partial<CellHistoryEvent> & Pick<CellHistoryEvent, "id" | "serverSeq">,
): CellHistoryEvent {
  return {
    parentId: null,
    kind: "target.cell.commit",
    author: "alice",
    clientTs: 1700000000000,
    serverTs: 1700000000000 + over.serverSeq * 1000,
    payload: { value: "ed" },
    ...over,
  }
}

const SERVER_EVENTS: CellHistoryEvent[] = [
  // newest first — matches server output
  makeEvent({ id: "e3", serverSeq: 3, payload: { value: "third edit" } }),
  makeEvent({ id: "e2", serverSeq: 2, payload: { value: "second edit" }, author: "bob" }),
  makeEvent({ id: "e1", serverSeq: 1, payload: { value: "first edit" } }),
]

const getTokenForFile = vi.fn().mockResolvedValue("token-x")

beforeEach(() => {
  fetchCellHistoryMock.mockReset()
  getTokenForFile.mockClear()
  getTokenForFile.mockResolvedValue("token-x")
})

describe("useCellEditHistory (Phase 2b)", () => {
  it("returns history entries oldest-first (reversed from server)", async () => {
    fetchCellHistoryMock.mockResolvedValueOnce(SERVER_EVENTS)
    const { result } = renderHook(() =>
      useCellEditHistory({
        enabled: true,
        projectId: "proj-a",
        fileId: "file-abc",
        cellId: "cell-1",
        getTokenForFile,
      }),
    )
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.isError).toBe(false)
    expect(result.current.history.map((e) => e.value)).toEqual([
      "first edit",
      "second edit",
      "third edit",
    ])
  })

  it("maps the newest-first server payload to CellHistoryEntry shape", async () => {
    fetchCellHistoryMock.mockResolvedValueOnce([
      makeEvent({
        id: "e3",
        serverSeq: 3,
        payload: {
          value: "third edit",
          valueHtml: '<p data-idml-version="2">third edit</p>',
        },
      }),
    ])
    const { result } = renderHook(() =>
      useCellEditHistory({
        enabled: true,
        projectId: "proj-a",
        fileId: "file-abc",
        cellId: "cell-1",
        getTokenForFile,
      }),
    )
    await waitFor(() => expect(result.current.history).toHaveLength(1))
    const entry = result.current.history[0]
    expect(entry.value).toBe("third edit")
    expect(entry.valueHtml).toBe('<p data-idml-version="2">third edit</p>')
    expect(entry.source).toBe("human")
    expect(entry.author).toBe("alice")
    expect(entry.validated).toBe(false)
  })

  // AQU-2997: an import validates its text on the commit itself, so there is
  // no `cell.validate` event for history to find.
  it("shows text an import validated as validated on import", async () => {
    fetchCellHistoryMock.mockResolvedValueOnce([
      makeEvent({ id: "e1", serverSeq: 1, payload: { value: "imported verse", validatedOnImport: true } }),
    ])
    const { result } = renderHook(() =>
      useCellEditHistory({
        enabled: true, projectId: "proj-a", fileId: "file-abc", cellId: "cell-1", getTokenForFile,
      }),
    )
    await waitFor(() => expect(result.current.history).toHaveLength(1))
    expect(result.current.history[0]).toMatchObject({ validated: true, validatedOnImport: true })
  })

  it("stops crediting the import once a person takes the validation back", async () => {
    fetchCellHistoryMock.mockResolvedValueOnce([
      makeEvent({ id: "e2", serverSeq: 2, kind: "cell.unvalidate", payload: { editEventId: "e1" } }),
      makeEvent({ id: "e1", serverSeq: 1, payload: { value: "imported verse", validatedOnImport: true } }),
    ])
    const { result } = renderHook(() =>
      useCellEditHistory({
        enabled: true, projectId: "proj-a", fileId: "file-abc", cellId: "cell-1", getTokenForFile,
      }),
    )
    await waitFor(() => expect(result.current.history).toHaveLength(1))
    expect(result.current.history[0].validated).toBe(false)
    expect(result.current.history[0].validatedOnImport).toBeUndefined()
  })

  // AQU-1656: once the server acks an AI draft it must still read as AI, and
  // carry the id of the prompt that produced it — otherwise the drawer can
  // only show prompts for drafts still sitting in the local outbox.
  it("keeps an acked AI draft marked as AI and linked to its prompt record", async () => {
    fetchCellHistoryMock.mockResolvedValueOnce([
      makeEvent({ id: "e2", serverSeq: 2, payload: { value: "human fix" } }),
      makeEvent({
        id: "e1",
        serverSeq: 1,
        author: "test-model",
        payload: { value: "ai draft", ai_suggestion: true, ai_draft: { model: "test-model", interventionId: "iv-1" } },
      }),
    ])
    const { result } = renderHook(() =>
      useCellEditHistory({ enabled: true, projectId: "proj-a", fileId: "file-abc", cellId: "cell-1", getTokenForFile }),
    )
    await waitFor(() => expect(result.current.history).toHaveLength(2))
    const [draft, fix] = result.current.history
    expect(draft).toMatchObject({ source: "llm", interventionId: "iv-1" })
    expect(fix.source).toBe("human")
    expect(fix.interventionId).toBeUndefined()
  })

  it("flags commits off the current head's parent chain as stale (AQU-1154 bumped branch)", async () => {
    // Exact shape the cell-history route returns after the AQU-1154 A/B
    // scenario: H → A1 (won) / B1 (lost CAS) → B2 (parent B1, lost) → A2
    // (parent A1, won). Head is A2. Newest-first by serverSeq.
    fetchCellHistoryMock.mockResolvedValueOnce([
      makeEvent({ id: "evt-A2", serverSeq: 5, parentId: "evt-A1", payload: { value: "A2" } }),
      makeEvent({ id: "evt-B2", serverSeq: 4, parentId: "evt-B1", payload: { value: "B2" }, author: "bob" }),
      makeEvent({ id: "evt-B1", serverSeq: 3, parentId: "evt-H", payload: { value: "B1" }, author: "bob" }),
      makeEvent({ id: "evt-A1", serverSeq: 2, parentId: "evt-H", payload: { value: "A1" } }),
      makeEvent({ id: "evt-H", serverSeq: 1, parentId: null, payload: { value: "head" } }),
    ])
    const { result } = renderHook(() =>
      useCellEditHistory({
        enabled: true,
        projectId: "proj-a",
        fileId: "file-abc",
        cellId: "cell-1",
        getTokenForFile,
        currentEventId: "evt-A2",
      }),
    )
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    const stale = Object.fromEntries(
      result.current.history.map((e) => [e.eventId, e.isStale]),
    )
    // The bumped branch is kept (never lost) and flagged; the winning
    // lineage — including the shared ancestor H — is not.
    expect(stale).toEqual({
      "evt-H": false,
      "evt-A1": false,
      "evt-B1": true,
      "evt-B2": true,
      "evt-A2": false,
    })
    expect(result.current.history.find((e) => e.eventId === "evt-B2")?.value).toBe("B2")
  })

  it("filters out events that aren't *.cell.commit", async () => {
    fetchCellHistoryMock.mockResolvedValueOnce([
      makeEvent({ id: "v", serverSeq: 9, kind: "cell.validate", payload: {} }),
      ...SERVER_EVENTS,
      makeEvent({ id: "u", serverSeq: 0, kind: "cell.unvalidate", payload: {} }),
    ])
    const { result } = renderHook(() =>
      useCellEditHistory({
        enabled: true,
        projectId: "proj-a",
        fileId: "file-abc",
        cellId: "cell-1",
        getTokenForFile,
      }),
    )
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.history).toHaveLength(3)
  })

  it("surfaces isError + empty history when getTokenForFile returns null", async () => {
    getTokenForFile.mockResolvedValueOnce(null)
    const { result } = renderHook(() =>
      useCellEditHistory({
        enabled: true,
        projectId: "proj-a",
        fileId: "file-abc",
        cellId: "cell-1",
        getTokenForFile,
      }),
    )
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.history).toEqual([])
    expect(fetchCellHistoryMock).not.toHaveBeenCalled()
  })

  // AQU-1248: the drawer names the network or the server, so the hook passes
  // the read's classification through; anything else stays unclassified.
  it.each([
    ["an unclassified error", new Error("boom"), null],
    ["a network failure", new HistoryReadError(0, "Failed to fetch"), { kind: "network", status: 0 }],
    ["a server error", new HistoryReadError(503, "unavailable"), { kind: "server", status: 503 }],
  ])("surfaces isError and the failure for %s", async (_label, error, failure) => {
    fetchCellHistoryMock.mockRejectedValueOnce(error)
    const { result } = renderHook(() =>
      useCellEditHistory({
        enabled: true,
        projectId: "proj-a",
        fileId: "file-abc",
        cellId: "cell-1",
        getTokenForFile,
      }),
    )
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.failure).toEqual(failure)
    expect(result.current.history).toEqual([])
  })

  it("does not fetch when disabled", async () => {
    const { result } = renderHook(() =>
      useCellEditHistory({
        enabled: false,
        projectId: "proj-a",
        fileId: "file-abc",
        cellId: "cell-1",
        getTokenForFile,
      }),
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(result.current.history).toEqual([])
    expect(fetchCellHistoryMock).not.toHaveBeenCalled()
  })

  it("does not fetch when cellId is null", async () => {
    const { result } = renderHook(() =>
      useCellEditHistory({
        enabled: true,
        projectId: "proj-a",
        fileId: "file-abc",
        cellId: null,
        getTokenForFile,
      }),
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(result.current.history).toEqual([])
    expect(fetchCellHistoryMock).not.toHaveBeenCalled()
  })

  it("revalidate() triggers a refetch and reflects new data", async () => {
    fetchCellHistoryMock.mockResolvedValueOnce([
      makeEvent({ id: "v1", serverSeq: 1, payload: { value: "old" } }),
    ])
    const { result } = renderHook(() =>
      useCellEditHistory({
        enabled: true,
        projectId: "proj-a",
        fileId: "file-abc",
        cellId: "cell-1",
        getTokenForFile,
      }),
    )
    await waitFor(() => expect(result.current.history).toHaveLength(1))
    expect(result.current.history[0].value).toBe("old")

    fetchCellHistoryMock.mockResolvedValueOnce([
      makeEvent({ id: "v2", serverSeq: 2, payload: { value: "new" } }),
    ])
    act(() => { result.current.revalidate() })
    await waitFor(() => expect(result.current.history[0].value).toBe("new"))
    expect(fetchCellHistoryMock).toHaveBeenCalledTimes(2)
  })

  it("does not refetch just because the browser regains focus", async () => {
    fetchCellHistoryMock.mockResolvedValue(SERVER_EVENTS)
    renderHook(() => useCellEditHistory({
      enabled: true,
      projectId: "proj-a",
      fileId: "file-abc",
      cellId: "cell-1",
      getTokenForFile,
    }))
    await waitFor(() => expect(fetchCellHistoryMock).toHaveBeenCalledTimes(1))
    fireEvent.focus(window)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(fetchCellHistoryMock).toHaveBeenCalledTimes(1)
  })

  it("refetches only after an exact cell history invalidation", async () => {
    fetchCellHistoryMock.mockResolvedValue(SERVER_EVENTS)
    renderHook(() => useCellEditHistory({
      enabled: true,
      projectId: "proj-a",
      fileId: "file-abc",
      cellId: "cell-1",
      getTokenForFile,
    }))
    await waitFor(() => expect(fetchCellHistoryMock).toHaveBeenCalledTimes(1))

    act(() => invalidateCellHistory("proj-a", "file-abc", "other-cell"))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(fetchCellHistoryMock).toHaveBeenCalledTimes(1)

    act(() => invalidateCellHistory("proj-a", "file-abc", "cell-1"))
    await waitFor(() => expect(fetchCellHistoryMock).toHaveBeenCalledTimes(2))
  })
})
