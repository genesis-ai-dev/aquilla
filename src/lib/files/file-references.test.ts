// COMEANDSEE batch 3 (M2): a file's references, from its links alone.
import { act, renderHook } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"

import type { CellData } from "@/hooks/useCells"
import { fileReferences, readBothWays, referenceLaneCells, useBothWays, writeBothWays } from "./file-references"

const subs = { id: "0001", role: "source" }
const dub = { id: "0002", role: "audio-cues", anchorFileId: "0001" }
const newerDub = { id: "0003", role: "audio-cues", anchorFileId: "0001" }
const companion = { id: "0004", role: "timeline-content", anchorFileId: "0001" }
const plain = { id: "0005", role: "source" }

describe("fileReferences", () => {
  it("a file with an anchor refers to it; the anchor is referred to by it", () => {
    const files = [subs, dub, plain]
    expect(fileReferences(dub, files)).toEqual({ refersTo: subs, referredBy: [] })
    expect(fileReferences(subs, files)).toEqual({ refersTo: null, referredBy: [dub] })
    expect(fileReferences(plain, files)).toEqual({ refersTo: null, referredBy: [] })
  })

  it("lists the newest first and leaves out unlisted companions", () => {
    expect(fileReferences(subs, [subs, dub, newerDub, companion]).referredBy).toEqual([newerDub, dub])
  })

  it("an anchor missing from the project is no reference", () => {
    expect(fileReferences(dub, [dub]).refersTo).toBeNull()
    expect(fileReferences(null, [subs, dub])).toEqual({ refersTo: null, referredBy: [] })
  })
})

const cell = (id: string, startTime: number | undefined, extra: Partial<CellData> = {}): CellData =>
  ({ id, fileId: "f", original: id, translated: "", startTime, endTime: startTime === undefined ? undefined : startTime + 1, type: "text", ...extra }) as CellData

describe("referenceLaneCells", () => {
  it("numbers lines as their table does and keeps only timed ones, in time order", () => {
    const out = referenceLaneCells([
      cell("a", 5),
      cell("h", 1, { type: "heading" } as Partial<CellData>),
      cell("b", 2),
      cell("c", undefined),
      cell("d", 9, { metadata: { aquillaImport: { displayLabel: "697-2" } } } as Partial<CellData>),
    ])
    expect(out.map((c) => [c.id, c.cellLabel])).toEqual([["b", "2"], ["a", "1"], ["d", "697-2"]])
    expect(out.every((c) => c.type === "cue")).toBe(true)
  })
})

describe("both ways", () => {
  afterEach(() => localStorage.clear())

  it("is off until the referring file turns it on, per file", () => {
    expect(readBothWays("0002")).toBe(false)
    writeBothWays("0002", true)
    expect(readBothWays("0002")).toBe(true)
    expect(readBothWays("0003")).toBe(false)
    writeBothWays("0002", false)
    expect(readBothWays("0002")).toBe(false)
  })

  it("every reader follows a change made elsewhere in the page", () => {
    const a = renderHook(() => useBothWays("0002"))
    const b = renderHook(() => useBothWays("0002"))
    expect(a.result.current[0]).toBe(false)
    act(() => a.result.current[1](true))
    expect(b.result.current[0]).toBe(true)
  })
})
