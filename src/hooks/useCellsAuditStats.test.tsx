// Phase 2b tests for useCellsAuditStats — drops React Query in favor of
// the Phase 2a pattern. Mocks the global fetch directly.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { renderHook, waitFor, act } from "@testing-library/react"
import { useCellsAuditStats, deriveCommittedCellStats, type CellAuditStats } from "./useCellsAuditStats"
import type { CellRow } from "@/lib/sync/cells-read-types"
import { contentHash } from "@/lib/dcs/content-hash"

vi.mock("@/lib/sync/sync-worker-url", () => ({
  syncWorkerHttpOrigin: () => "https://sync.example.com",
}))

const originalFetch = global.fetch
beforeEach(() => { vi.restoreAllMocks() })
afterEach(() => { global.fetch = originalFetch })

const TOKEN_FN = vi.fn().mockResolvedValue("test-token")

const STATS_RESPONSE = [
  {
    cellId: "cell-1",
    editCount: 3,
    contentHash: "abc123",
    lastEditAt: 1700,
    lastEditEventId: "ev-1",
    activeValidators: ["alice", "bob"],
  },
  {
    cellId: "cell-2",
    editCount: 7,
    contentHash: "def456",
    lastEditAt: 1800,
    lastEditEventId: null,
    activeValidators: [],
  },
]

describe("useCellsAuditStats (Phase 2b)", () => {
  it("returns a Map keyed by cellId on happy path", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ cells: STATS_RESPONSE }), { status: 200 }),
    ) as unknown as typeof fetch

    const { result } = renderHook(() =>
      useCellsAuditStats({
        enabled: true,
        fileId: "file-abc",
        getTokenForFile: TOKEN_FN,
      }),
    )
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.byCellId.size).toBe(2)
    const c1 = result.current.byCellId.get("cell-1")!
    expect(c1.editCount).toBe(3)
    expect(c1.activeValidators).toEqual(["alice", "bob"])
  })

  it("returns isError when token is null", async () => {
    const noTokenFn = vi.fn().mockResolvedValue(null)
    global.fetch = vi.fn() as unknown as typeof fetch
    const { result } = renderHook(() =>
      useCellsAuditStats({
        enabled: true,
        fileId: "file-abc",
        getTokenForFile: noTokenFn,
      }),
    )
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.byCellId.size).toBe(0)
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it("returns isError on non-2xx response", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      new Response("err", { status: 500 }),
    ) as unknown as typeof fetch
    const { result } = renderHook(() =>
      useCellsAuditStats({
        enabled: true,
        fileId: "file-abc",
        getTokenForFile: TOKEN_FN,
      }),
    )
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.byCellId.size).toBe(0)
  })

  it("does not fetch when disabled", async () => {
    global.fetch = vi.fn() as unknown as typeof fetch
    const { result } = renderHook(() =>
      useCellsAuditStats({
        enabled: false,
        fileId: "file-abc",
        getTokenForFile: TOKEN_FN,
      }),
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(result.current.byCellId.size).toBe(0)
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it("does not fetch when fileId is null", async () => {
    global.fetch = vi.fn() as unknown as typeof fetch
    const { result } = renderHook(() =>
      useCellsAuditStats({
        enabled: true,
        fileId: null,
        getTokenForFile: TOKEN_FN,
      }),
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(result.current.byCellId.size).toBe(0)
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it("revalidate() triggers a refetch", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ cells: [STATS_RESPONSE[0]] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ cells: STATS_RESPONSE }), { status: 200 })) as unknown as typeof fetch
    const { result } = renderHook(() =>
      useCellsAuditStats({
        enabled: true,
        fileId: "file-abc",
        getTokenForFile: TOKEN_FN,
      }),
    )
    await waitFor(() => expect(result.current.byCellId.size).toBe(1))
    act(() => { result.current.revalidate() })
    await waitFor(() => expect(result.current.byCellId.size).toBe(2))
  })

  // Perf regression guard (see ProjectWorkspace.tsx commitCompletedCell etc.):
  // a single-cell commit must not re-fetch stats for the whole file. Without
  // revalidateCellStats, every keystroke-commit paired an O(1) cell fetch
  // with an O(all-cells) audit-stats fetch.
  describe("revalidateCellStats", () => {
    it("fetches only the given cell (scoped by cellId) and merges it into the existing map, without a full-file refetch", async () => {
      global.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ cells: STATS_RESPONSE }), { status: 200 }),
      ) as unknown as typeof fetch

      const { result } = renderHook(() =>
        useCellsAuditStats({
          enabled: true,
          fileId: "file-abc",
          getTokenForFile: TOKEN_FN,
        }),
      )
      await waitFor(() => expect(result.current.byCellId.size).toBe(2))
      expect(global.fetch).toHaveBeenCalledTimes(1)

      const updatedCell1 = {
        cellId: "cell-1",
        editCount: 4,
        contentHash: "post-commit-hash",
        lastEditAt: 1900,
        lastEditEventId: "ev-2",
        activeValidators: [],
      }
      global.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ cells: [updatedCell1] }), { status: 200 }),
      ) as unknown as typeof fetch

      act(() => { result.current.revalidateCellStats("cell-1") })

      await waitFor(() => expect(result.current.byCellId.get("cell-1")?.editCount).toBe(4))

      // Exactly one request, scoped to the changed cell — not a full-file fetch.
      expect(global.fetch).toHaveBeenCalledTimes(1)
      const calledUrl = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][0] as string
      expect(calledUrl).toContain("cellId=cell-1")

      // The untouched cell's stats are preserved (merge, not replace).
      expect(result.current.byCellId.get("cell-2")?.editCount).toBe(7)
      expect(result.current.byCellId.size).toBe(2)
    })

    it("prefers target-side stats when a scoped response includes both source and target rows", async () => {
      global.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ cells: STATS_RESPONSE }), { status: 200 }),
      ) as unknown as typeof fetch

      const { result } = renderHook(() =>
        useCellsAuditStats({
          enabled: true,
          fileId: "file-abc",
          getTokenForFile: TOKEN_FN,
        }),
      )
      await waitFor(() => expect(result.current.byCellId.size).toBe(2))

      global.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({
          cells: [
            {
              side: "source",
              cellId: "cell-1",
              editCount: 1,
              contentHash: "source-hash",
              lastEditAt: 1000,
              lastEditEventId: "source-event",
              activeValidators: [],
            },
            {
              side: "target",
              cellId: "cell-1",
              editCount: 4,
              contentHash: "target-hash",
              lastEditAt: 1900,
              lastEditEventId: "target-event",
              activeValidators: ["bob"],
            },
          ],
        }), { status: 200 }),
      ) as unknown as typeof fetch

      act(() => { result.current.revalidateCellStats("cell-1") })

      await waitFor(() => expect(result.current.byCellId.get("cell-1")?.activeValidators).toEqual(["bob"]))
      expect(result.current.byCellId.get("cell-1")?.lastEditEventId).toBe("target-event")
    })

    it("is a no-op when the server returns no matching row (e.g. a stale cellId)", async () => {
      global.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ cells: STATS_RESPONSE }), { status: 200 }),
      ) as unknown as typeof fetch
      const { result } = renderHook(() =>
        useCellsAuditStats({
          enabled: true,
          fileId: "file-abc",
          getTokenForFile: TOKEN_FN,
        }),
      )
      await waitFor(() => expect(result.current.byCellId.size).toBe(2))

      global.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ cells: [] }), { status: 200 }),
      ) as unknown as typeof fetch
      await act(async () => {
        result.current.revalidateCellStats("cell-1")
        await new Promise((r) => setTimeout(r, 0))
      })
      expect(result.current.byCellId.get("cell-1")?.editCount).toBe(3)
    })
  })
})

// Derived stats from the POST /events response rows — replaces the
// per-commit GET /cells/audit-stats?cellId=. Must read the rows the way the
// server route does, or the validation pill / stale-parent logic drifts.
describe("deriveCommittedCellStats", () => {
  const base: Omit<CellRow, "side" | "eventId" | "value"> = {
    cellId: "cell-1", valueHtml: null, type: null, canonicalRef: null, anchorCellId: null,
    sourceEventId: null, lastEditor: "alice", lastEditAt: 1234, validated: false, wordCount: 1,
  }
  const source: CellRow = { ...base, side: "source", eventId: "S0", value: "src" }
  const prev: CellAuditStats = {
    cellId: "cell-1", editCount: 3, contentHash: "old", lastEditAt: 1, lastEditEventId: "E0",
    activeValidators: ["bob"], validatorDecidedTs: { bob: 1100 },
    waivers: [{ ruleId: "r1", waivedAt: "2026-01-01T00:00:00.000Z" }],
  }

  it("follows the active lane's target row: new head, validators reset, waivers kept, server hash", () => {
    const rows: CellRow[] = [
      source,
      { ...base, side: "target", eventId: "E1", value: "hola", targetLang: "" },
      { ...base, side: "target", eventId: "E9", value: "bonjour", targetLang: "fr" },
    ]
    expect(deriveCommittedCellStats("cell-1", rows, "", prev)).toEqual({
      cellId: "cell-1",
      editCount: 3,
      contentHash: contentHash("hola"),
      lastEditAt: 1234,
      lastEditEventId: "E1",
      activeValidators: [],
      // AQU-2296: the dates go with the approvals. A new head means nobody has
      // validated it yet, so there is no vote left to date.
      validatorDecidedTs: {},
      waivers: prev.waivers,
    })
    expect(deriveCommittedCellStats("cell-1", rows, "fr", prev)?.lastEditEventId).toBe("E9")
  })

  it("keeps validators and their dates when the head did not move (a re-applied echo of the same event)", () => {
    const rows: CellRow[] = [source, { ...base, side: "target", eventId: "E0", value: "x" }]
    const derived = deriveCommittedCellStats("cell-1", rows, "", prev)
    expect(derived?.activeValidators).toEqual(["bob"])
    expect(derived?.validatorDecidedTs).toEqual({ bob: 1100 })
  })

  it("falls back to the source row for a source-only cell and returns null with no rows", () => {
    expect(deriveCommittedCellStats("cell-1", [source], "", undefined)).toMatchObject({
      lastEditEventId: "S0", editCount: 0, activeValidators: [], waivers: [],
    })
    expect(deriveCommittedCellStats("cell-1", [], "", undefined)).toBeNull()
  })

  it("applyCommittedCellStats merges into the hook's map without a fetch", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ cells: STATS_RESPONSE }), { status: 200 }),
    ) as unknown as typeof fetch
    const { result } = renderHook(() =>
      useCellsAuditStats({ enabled: true, fileId: "file-abc", getTokenForFile: TOKEN_FN }),
    )
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    const calls = (global.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length
    let merged = false
    act(() => {
      merged = result.current.applyCommittedCellStats("cell-1", [
        { ...base, side: "target", eventId: "ev-2", value: "new" },
      ])
    })
    expect(merged).toBe(true)
    expect(result.current.byCellId.get("cell-1")).toMatchObject({
      lastEditEventId: "ev-2", activeValidators: [], editCount: 3,
    })
    expect(result.current.byCellId.get("cell-2")?.editCount).toBe(7)
    expect((global.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(calls)
  })

  // AQU-2654. WHY: one edit is a commit plus the validation it casts for
  // itself, applied by the server in that order. The validation's entry used
  // to be read back (twice: once per path that noticed it). It is derivable:
  // the server counts the author against the head the event names.
  it("applyValidationCellStats adds the validator of an applied validate, in the same pass as the commit, without a fetch", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ cells: STATS_RESPONSE }), { status: 200 }),
    ) as unknown as typeof fetch
    const { result } = renderHook(() =>
      useCellsAuditStats({ enabled: true, fileId: "file-abc", getTokenForFile: TOKEN_FN }),
    )
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    const calls = (global.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length
    const validate = (editEventId: string, kind: "cell.validate" | "cell.unvalidate" = "cell.validate") => ({
      event: {
        id: `v-${editEventId}`, kind, projectId: "p", fileId: "file-abc", cellId: "cell-1",
        author: "me", clientTs: 4242, parentId: null, payload: { editEventId },
      },
    }) as unknown as Parameters<typeof result.current.applyValidationCellStats>[0]
    let derived = false
    // Before React renders the commit's entry — the order the POST response
    // (and the echo) deliver the two frames in.
    act(() => {
      result.current.applyCommittedCellStats("cell-1", [{ ...base, side: "target", eventId: "ev-2", value: "new" }])
      derived = result.current.applyValidationCellStats(validate("ev-2"))
    })
    expect(derived).toBe(true)
    expect(result.current.byCellId.get("cell-1")).toMatchObject({
      lastEditEventId: "ev-2", activeValidators: ["me"], validatorDecidedTs: { me: 4242 },
    })
    act(() => { derived = result.current.applyValidationCellStats(validate("ev-2", "cell.unvalidate")) })
    expect(derived).toBe(true)
    expect(result.current.byCellId.get("cell-1")?.activeValidators).toEqual([])
    expect((global.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(calls)
  })

  it("applyValidationCellStats refuses a validation whose edit is not the head this client knows", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ cells: STATS_RESPONSE }), { status: 200 }),
    ) as unknown as typeof fetch
    const { result } = renderHook(() =>
      useCellsAuditStats({ enabled: true, fileId: "file-abc", getTokenForFile: TOKEN_FN }),
    )
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    const record = (cellId: string, editEventId: string, extra: Record<string, unknown> = {}) => ({
      event: {
        id: "v-1", kind: "cell.validate", projectId: "p", fileId: "file-abc", cellId,
        author: "me", clientTs: 1, parentId: null, payload: { editEventId, ...extra },
      },
    }) as unknown as Parameters<typeof result.current.applyValidationCellStats>[0]
    let derived = true
    // A head a collaborator moved, a cell the read left out, someone else's
    // approval withdrawn: the caller keeps its read for all three.
    act(() => { derived = result.current.applyValidationCellStats(record("cell-1", "ev-other")) })
    expect(derived).toBe(false)
    act(() => { derived = result.current.applyValidationCellStats(record("cell-unknown", "ev-1")) })
    expect(derived).toBe(false)
    expect(result.current.byCellId.get("cell-1")?.activeValidators).toEqual(["alice", "bob"])
  })
})

// ── AQU-1506 ────────────────────────────────────────────────────────────────
// A cell on an N-lane file has one target row PER LANE in the audit-stats
// response. The merge used to keep whichever target row came first — Postgres
// heap order, which a validate or commit rewrites — so the editor showed one
// lane's validators on another lane's page: "Text validated by others" on a cell you
// had just validated yourself, and a batch validate that re-voted cells the
// server then folded away.
describe("useCellsAuditStats — lane-scoped merge (AQU-1506)", () => {
  const SOURCE_ROW = {
    side: "source",
    targetLang: "",
    cellId: "cell-1",
    editCount: 1,
    contentHash: "source-hash",
    lastEditAt: 1000,
    lastEditEventId: "ev-source",
    activeValidators: [],
  }
  const DEFAULT_LANE_ROW = {
    side: "target",
    targetLang: "",
    cellId: "cell-1",
    editCount: 2,
    contentHash: "default-hash",
    lastEditAt: 1800,
    lastEditEventId: "ev-default-head",
    activeValidators: [],
  }
  const FR_LANE_ROW = {
    side: "target",
    targetLang: "fr",
    cellId: "cell-1",
    editCount: 4,
    contentHash: "fr-hash",
    lastEditAt: 1700,
    lastEditEventId: "ev-fr-head",
    activeValidators: ["dev"],
  }

  // A fresh Response per call: a body can only be read once, and these tests
  // deliberately fetch more than once (lane switch, single-cell revalidate).
  function respondWith(cells: object[]) {
    global.fetch = vi.fn().mockImplementation(
      () => Promise.resolve(new Response(JSON.stringify({ cells }), { status: 200 })),
    ) as unknown as typeof fetch
  }

  async function statsOnLane(cells: object[], lane: string) {
    respondWith(cells)
    const { result } = renderHook(() =>
      useCellsAuditStats({
        enabled: true,
        fileId: "file-abc",
        getTokenForFile: TOKEN_FN,
        lane,
      }),
    )
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    return result.current.byCellId.get("cell-1")
  }

  // The three orderings a two-lane file can arrive in. Row order is heap order,
  // so the answer must not depend on it.
  const ORDERINGS: [string, object[]][] = [
    ["source, default, fr", [SOURCE_ROW, DEFAULT_LANE_ROW, FR_LANE_ROW]],
    ["fr first (the default-lane page's wrong answer)", [FR_LANE_ROW, DEFAULT_LANE_ROW, SOURCE_ROW]],
    ["default first (the fr page's wrong answer)", [DEFAULT_LANE_ROW, FR_LANE_ROW, SOURCE_ROW]],
  ]

  for (const [label, rows] of ORDERINGS) {
    it(`picks the active lane's row regardless of row order — ${label}`, async () => {
      const onFr = await statsOnLane(rows, "fr")
      expect(onFr?.activeValidators).toEqual(["dev"])
      expect(onFr?.lastEditEventId).toBe("ev-fr-head")

      const onDefault = await statsOnLane(rows, "")
      expect(onDefault?.activeValidators).toEqual([])
      expect(onDefault?.lastEditEventId).toBe("ev-default-head")
    })
  }

  it("falls back to the source row when the active lane has no target row, never to another lane's", async () => {
    // `cell-1` is translated on fr only. On the default lane it must read as
    // untranslated-and-unvalidated — exactly as an untranslated cell on a
    // single-lane file does — not inherit fr's validators.
    const stats = await statsOnLane([SOURCE_ROW, FR_LANE_ROW], "")
    expect(stats?.activeValidators).toEqual([])
    expect(stats?.lastEditEventId).toBe("ev-source")
  })

  it("omits the cell entirely when only another lane's target row exists", async () => {
    respondWith([FR_LANE_ROW])
    const { result } = renderHook(() =>
      useCellsAuditStats({
        enabled: true,
        fileId: "file-abc",
        getTokenForFile: TOKEN_FN,
        lane: "",
      }),
    )
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.byCellId.has("cell-1")).toBe(false)
  })

  it("re-derives on a lane switch — the previous lane's map does not describe the new one", async () => {
    respondWith([SOURCE_ROW, DEFAULT_LANE_ROW, FR_LANE_ROW])
    const { result, rerender } = renderHook(
      ({ lane }: { lane: string }) =>
        useCellsAuditStats({
          enabled: true,
          fileId: "file-abc",
          getTokenForFile: TOKEN_FN,
          lane,
        }),
      { initialProps: { lane: "" } },
    )
    await waitFor(() =>
      expect(result.current.byCellId.get("cell-1")?.lastEditEventId).toBe("ev-default-head"),
    )
    rerender({ lane: "fr" })
    await waitFor(() =>
      expect(result.current.byCellId.get("cell-1")?.activeValidators).toEqual(["dev"]),
    )
  })

  it("keeps the pre-lane first-target-row reading when the worker sends no lane marker", async () => {
    // Back-compat: a sync-worker that predates the lane marker gives the client
    // no way to tell the rows apart. Reading every cell as unvalidated would be
    // a worse answer than the historical one, so the old reading stands.
    const unmarked = [
      { ...SOURCE_ROW, targetLang: undefined },
      { ...FR_LANE_ROW, targetLang: undefined },
      { ...DEFAULT_LANE_ROW, targetLang: undefined },
    ]
    const stats = await statsOnLane(unmarked, "fr")
    expect(stats?.lastEditEventId).toBe("ev-fr-head")
    expect(stats?.activeValidators).toEqual(["dev"])
  })

  it("is unchanged on a single-lane file: the target row wins over the source row", async () => {
    const stats = await statsOnLane([SOURCE_ROW, DEFAULT_LANE_ROW], "")
    expect(stats?.lastEditEventId).toBe("ev-default-head")
    // …and the reverse order gives the same answer.
    const reversed = await statsOnLane([DEFAULT_LANE_ROW, SOURCE_ROW], "")
    expect(reversed?.lastEditEventId).toBe("ev-default-head")
  })

  it("scopes the single-cell revalidate to the active lane too", async () => {
    respondWith([SOURCE_ROW, DEFAULT_LANE_ROW, FR_LANE_ROW])
    const { result } = renderHook(() =>
      useCellsAuditStats({
        enabled: true,
        fileId: "file-abc",
        getTokenForFile: TOKEN_FN,
        lane: "fr",
      }),
    )
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    act(() => { result.current.revalidateCellStats("cell-1") })
    await waitFor(() =>
      expect(result.current.byCellId.get("cell-1")?.lastEditEventId).toBe("ev-fr-head"),
    )
    expect(result.current.byCellId.get("cell-1")?.activeValidators).toEqual(["dev"])
  })
})

// AQU-2094. WHY: on a whole Bible the full answer was ~9 MB, almost all of it
// repeating rows the editor already has. The hook asks for a sparse read and
// says whether it got one, because a cell missing from a sparse map means
// "no validators" while a cell missing from a full map means "not loaded".
describe("useCellsAuditStats — sparse reads (AQU-2094)", () => {
  it("asks for a sparse read and reports a sparse answer as complete", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ cells: [STATS_RESPONSE[0]], sparse: true }), { status: 200 }),
    )
    global.fetch = fetchMock as unknown as typeof fetch
    const { result } = renderHook(() =>
      useCellsAuditStats({ enabled: true, fileId: "file-abc", getTokenForFile: TOKEN_FN }),
    )
    await waitFor(() => expect(result.current.complete).toBe(true))
    expect(String(fetchMock.mock.calls[0]![0])).toBe("https://sync.example.com/cells/audit-stats?fileId=file-abc&sparse=1")
    expect([...result.current.byCellId.keys()]).toEqual(["cell-1"])
  })

  it("reports an older worker's full answer as not complete", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ cells: STATS_RESPONSE }), { status: 200 }),
    ) as unknown as typeof fetch
    const { result } = renderHook(() =>
      useCellsAuditStats({ enabled: true, fileId: "file-abc", getTokenForFile: TOKEN_FN }),
    )
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.byCellId.size).toBe(2)
    expect(result.current.complete).toBe(false)
  })
})

// AQU-2280. WHY: `applyCommittedCellStats` lands the author's own POST /events
// response, and right after a reload the outbox drains the edits queued before
// it — at the same moment the file's full read returns. The merge used to copy
// a ref that only catches up with React state on the next render, so when the
// read resolved and a flush landed before React painted in between, the flush
// copied the pre-read (empty) map, added its one cell, and overwrote the
// server's answer for every other cell: a whole file's validation pills went
// blank, with nothing refetching them. The e2e gate on the commit chain
// (commit-chain-linear.smoke.spec.ts) hit this one run in four.
describe("useCellsAuditStats — a committed cell landing beside the full read (AQU-2280)", () => {
  const committedRow: CellRow = {
    cellId: "cell-9", side: "target", eventId: "ev-9", value: "new", valueHtml: null, type: null,
    canonicalRef: null, anchorCellId: null, sourceEventId: null, lastEditor: "alice",
    lastEditAt: 1234, validated: false, wordCount: 1,
  }

  it("keeps the read's validators when the commit merges before React renders the read", async () => {
    let resolveRead!: (response: Response) => void
    global.fetch = vi.fn().mockImplementationOnce(
      () => new Promise<Response>((resolve) => { resolveRead = resolve }),
    ) as unknown as typeof fetch
    const { result } = renderHook(() =>
      useCellsAuditStats({ enabled: true, fileId: "file-abc", getTokenForFile: TOKEN_FN }),
    )
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1))

    let merged = false
    await act(async () => {
      resolveRead(new Response(JSON.stringify({ cells: STATS_RESPONSE, sparse: true }), { status: 200 }))
      // The read's state update is queued but, inside one act() batch, not yet
      // rendered — the gap between a response and the next paint in the app.
      await new Promise((r) => setTimeout(r, 0))
      merged = result.current.applyCommittedCellStats("cell-9", [committedRow])
    })

    expect(merged).toBe(true)
    expect(result.current.byCellId.get("cell-1")?.activeValidators).toEqual(["alice", "bob"])
    expect(result.current.byCellId.get("cell-2")?.editCount).toBe(7)
    expect(result.current.byCellId.get("cell-9")).toMatchObject({ lastEditEventId: "ev-9", activeValidators: [] })
    expect(result.current.complete).toBe(true)
  })
})

// AQU-2654 — "a background refresh must not flip visible state".
describe("useCellsAuditStats — a revalidation is quiet (AQU-2654)", () => {
  const respond = (cells: unknown[]) => new Response(JSON.stringify({ cells }), { status: 200 })

  it("shows no loading state and keeps the map when the file's stats did not change", async () => {
    // A new response, parsed into new objects, per read.
    global.fetch = vi.fn().mockImplementation(async () => respond(STATS_RESPONSE)) as unknown as typeof fetch
    const seenLoading: boolean[] = []
    let renders = 0
    const { result } = renderHook(() => {
      const state = useCellsAuditStats({ enabled: true, fileId: "file-abc", getTokenForFile: TOKEN_FN })
      renders += 1
      seenLoading.push(state.isLoading)
      return state
    })
    await waitFor(() => expect(result.current.byCellId.size).toBe(2))
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    const mapBefore = result.current.byCellId
    const rendersBefore = renders
    seenLoading.length = 0

    act(() => result.current.revalidate())
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(2))
    await act(async () => { await new Promise((r) => setTimeout(r, 10)) })

    expect(result.current.byCellId).toBe(mapBefore)
    expect(seenLoading).not.toContain(true)
    expect(renders).toBe(rendersBefore)
  })

  it("replaces only the cells whose stats changed", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => respond(STATS_RESPONSE))
    global.fetch = fetchMock as unknown as typeof fetch
    const seenLoading: boolean[] = []
    const { result } = renderHook(() => {
      const state = useCellsAuditStats({ enabled: true, fileId: "file-abc", getTokenForFile: TOKEN_FN })
      seenLoading.push(state.isLoading)
      return state
    })
    await waitFor(() => expect(result.current.byCellId.size).toBe(2))
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    const first = result.current.byCellId.get("cell-1")
    const second = result.current.byCellId.get("cell-2")
    seenLoading.length = 0

    // Someone validated cell-2 while this tab was away.
    fetchMock.mockImplementation(async () => respond([
      STATS_RESPONSE[0],
      { ...STATS_RESPONSE[1], activeValidators: ["carol"] },
    ]))
    act(() => result.current.revalidate())
    await waitFor(() => expect(result.current.byCellId.get("cell-2")?.activeValidators).toEqual(["carol"]))

    expect(result.current.byCellId.get("cell-1")).toBe(first)
    expect(result.current.byCellId.get("cell-2")).not.toBe(second)
    expect(seenLoading).not.toContain(true)
  })

  it("a different lane is a load, not a revalidation", async () => {
    global.fetch = vi.fn().mockImplementation(async () => respond(STATS_RESPONSE)) as unknown as typeof fetch
    const seenLoading: boolean[] = []
    const { result, rerender } = renderHook(
      ({ lane }: { lane: string }) => {
        const state = useCellsAuditStats({ enabled: true, fileId: "file-abc", getTokenForFile: TOKEN_FN, lane })
        seenLoading.push(state.isLoading)
        return state
      },
      { initialProps: { lane: "French" } },
    )
    await waitFor(() => expect(result.current.byCellId.size).toBe(2))
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    seenLoading.length = 0
    rerender({ lane: "Spanish" })
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(seenLoading).toContain(true)
  })
})
