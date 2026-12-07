// COMEANDSEE batch 3 (review item 1): Read again offline keeps the last good
// read. Nothing drawn from it (the reference row, the Line up count, the
// Pairings) may vanish because a re-read failed.
import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const links = vi.hoisted(() => ({ error: undefined as Error | undefined, hasLoaded: true }))
const fetchAllFileCells = vi.hoisted(() => vi.fn())

vi.mock("@/hooks/useFileCellLinks", () => ({
  useFileCellLinks: () => ({
    index: { cuesForText: new Map(), textForCue: new Map() },
    rows: [], rejected: [], isLoading: false,
    hasLoaded: links.hasLoaded, error: links.error,
    setLinkLocally: () => {}, refresh: () => {},
  }),
}))
vi.mock("@/lib/sync/cells-read", () => ({ fetchAllFileCells }))

import { useDubLinkedText } from "./useDubLinkedText"

const row = (cellId: string, side: "source" | "target", value: string, startMs?: number) =>
  ({ cellId, side, targetLang: "", value, valueHtml: null, type: "text", canonicalRef: null, anchorCellId: null, eventId: "e", metadata: null, ...(startMs !== undefined ? { startMs, endMs: startMs + 1000 } : {}) })

const args = { projectId: "p", dubFileId: "dub", subtitlesFileId: "subs", lane: "", enabled: true, getToken: async () => "tok" }

describe("useDubLinkedText: a failed Read again", () => {
  beforeEach(() => {
    links.error = undefined
    fetchAllFileCells.mockReset()
  })

  it("keeps the last good subtitles and stays ready, and says the re-read failed", async () => {
    fetchAllFileCells.mockImplementation(async (_p: string, fileId: string) =>
      fileId === "subs" ? [row("s1", "source", "Hello", 1000), row("s1", "target", "Hola")] : [])
    const { result } = renderHook(() => useDubLinkedText(args))
    await waitFor(() => expect(result.current.status).toBe("ready"))
    expect(result.current.subtitles.get("s1")?.translated).toBe("Hola")
    const firstReadAt = result.current.readAt

    fetchAllFileCells.mockImplementation(async () => { throw new Error("offline") })
    await act(async () => { await result.current.reload() })

    expect(result.current.status).toBe("ready")
    expect(result.current.refreshFailed).toBe(true)
    expect(result.current.refreshing).toBe(false)
    expect(result.current.subtitles.get("s1")?.translated).toBe("Hola")
    expect(result.current.readAt).toBe(firstReadAt)

    // Back online: the next Read again clears it.
    fetchAllFileCells.mockImplementation(async (_p: string, fileId: string) =>
      fileId === "subs" ? [row("s1", "source", "Hello", 1000), row("s1", "target", "Hola!")] : [])
    await act(async () => { await result.current.reload() })
    expect(result.current.refreshFailed).toBe(false)
    expect(result.current.subtitles.get("s1")?.translated).toBe("Hola!")
  })

  it("a failed FIRST read is still an error (nothing to keep)", async () => {
    fetchAllFileCells.mockImplementation(async () => { throw new Error("offline") })
    const { result } = renderHook(() => useDubLinkedText(args))
    await waitFor(() => expect(result.current.status).toBe("error"))
    expect(result.current.refreshFailed).toBe(false)
  })

  it("pairings that fail to re-read after a good read are a refresh failure, not a links error", async () => {
    fetchAllFileCells.mockResolvedValue([])
    const { result, rerender } = renderHook(() => useDubLinkedText(args))
    await waitFor(() => expect(result.current.status).toBe("ready"))
    expect(result.current.linksError).toBe(false)
    links.error = new Error("offline")
    rerender()
    expect(result.current.linksError).toBe(false)
    expect(result.current.refreshFailed).toBe(true)
  })

  it("pairings that never read once are a links error", async () => {
    links.error = new Error("offline")
    fetchAllFileCells.mockResolvedValue([])
    const { result } = renderHook(() => useDubLinkedText(args))
    await waitFor(() => expect(result.current.status).toBe("ready"))
    expect(result.current.linksError).toBe(true)
  })
})
