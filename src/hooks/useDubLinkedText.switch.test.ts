// Evidence 9j (Dec 14): a file with TWO references. "Link lines" on the second
// reference's card switches the reference lined up with; the render that makes
// the switch must never report the FIRST reference's lines as ready for the
// second, or the link step pairs against them and stores pairings under the
// second reference that point at the first one's lines.
import { renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const fetchAllFileCells = vi.hoisted(() => vi.fn())

vi.mock("@/hooks/useFileCellLinks", () => ({
  useFileCellLinks: () => ({
    index: { cuesForText: new Map(), textForCue: new Map() },
    rows: [], rejected: [], isLoading: false,
    hasLoaded: true, error: undefined,
    setLinkLocally: () => {}, refresh: () => {},
  }),
}))
vi.mock("@/lib/sync/cells-read", () => ({ fetchAllFileCells }))

import { useDubLinkedText, type UseDubLinkedTextResult } from "./useDubLinkedText"

const row = (cellId: string, value: string, startMs: number) =>
  ({ cellId, side: "source", targetLang: "", value, valueHtml: null, type: "text", canonicalRef: null, anchorCellId: null, eventId: "e", metadata: null, startMs, endMs: startMs + 1000 })

const LINES: Record<string, ReturnType<typeof row>[]> = {
  keeper: [row("k1", "Keeper one", 1000), row("k2", "Keeper two", 3000)],
  alt: [row("a1", "Alt one", 1000), row("a2", "Alt two", 3000)],
  rough: [row("r1", "Rough one", 1000)],
}

describe("useDubLinkedText: switching between two references on one file", () => {
  beforeEach(() => {
    fetchAllFileCells.mockReset()
    fetchAllFileCells.mockImplementation(async (_p: string, fileId: string) => LINES[fileId] ?? [])
  })

  it("never reports the previous reference's lines as ready for the newly chosen one", async () => {
    const seen: Array<{ ref: string; out: UseDubLinkedTextResult }> = []
    const { result, rerender } = renderHook(({ ref }: { ref: string }) => {
      const out = useDubLinkedText({ projectId: "p", dubFileId: "cues", subtitlesFileId: ref, lane: "", enabled: true, getToken: async () => "tok" })
      seen.push({ ref, out })
      return out
    }, { initialProps: { ref: "keeper" } })
    await waitFor(() => expect(result.current.status).toBe("ready"))
    expect([...result.current.subtitles.keys()]).toEqual(["k1", "k2"])

    for (const next of ["alt", "rough", "keeper"]) {
      const from = seen.length
      rerender({ ref: next })
      await waitFor(() => expect(result.current.status).toBe("ready"))
      expect([...result.current.subtitles.keys()]).toEqual(LINES[next].map((r) => r.cellId))
      // Every render for the new reference: either not ready (and no lines),
      // or ready with ITS OWN lines. Never ready with another file's lines.
      for (const { ref, out } of seen.slice(from)) {
        expect(ref).toBe(next)
        const own = new Set(LINES[next].map((r) => r.cellId))
        for (const id of out.subtitles.keys()) expect(own.has(id)).toBe(true)
        if (out.status === "ready") expect(out.subtitles.size).toBe(own.size)
      }
    }
  })
})
