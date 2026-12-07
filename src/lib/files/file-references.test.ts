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

// Review of batch 3 (item 2): one rule for the checkbox, the cards and the row.
import { bothWaysLane, bothWaysRowPossible } from "./file-references"
import { buildCueLinkIndex } from "@/lib/sync/cell-links-read"

describe("bothWaysRowPossible", () => {
  const vtt = { id: "0001", type: "vtt", coreMediaUrl: "https://films/x/master.m3u8" }
  const cue = { id: "0002", role: "audio-cues", anchorFileId: "0001" }
  const files = [{ id: "0001", role: "source" }, cue]

  it("a cue file anchored to a subtitle import on a linked film: yes", () => {
    expect(bothWaysRowPossible(cue, vtt, files)).toBe(true)
  })
  it("an imported film (its rows show there already), a non-subtitle file, or no anchor: no", () => {
    expect(bothWaysRowPossible(cue, { ...vtt, coreMediaUrl: "frontier-audio://film" }, files)).toBe(false)
    expect(bothWaysRowPossible(cue, { ...vtt, type: "usfm" }, files)).toBe(false)
    expect(bothWaysRowPossible({ ...cue, anchorFileId: "9999" }, vtt, files)).toBe(false)
    expect(bothWaysRowPossible({ id: "0002", role: "source", anchorFileId: "0001" }, vtt, files)).toBe(false)
  })
  it("only the newest referring cue file, the one the timeline follows", () => {
    const newer = { id: "0003", role: "audio-cues", anchorFileId: "0001" }
    expect(bothWaysRowPossible(cue, vtt, [...files, newer])).toBe(false)
    expect(bothWaysRowPossible(newer, vtt, [...files, newer])).toBe(true)
  })
})

describe("bothWaysLane", () => {
  const lines = [cell("h1", 1), cell("h2", 3)]
  const links = buildCueLinkIndex([
    { kind: "text-audio", fromFileId: "s", fromCellId: "s1", toFileId: "d", toCellId: "h2", origin: "auto", confidence: 1 },
  ])
  const base = { possible: true, on: true, name: "207 · Dub", sub: "both ways · reference", lines, links }

  it("draws only with both ways on AND the rule allowing it, once lines are read", () => {
    expect(bothWaysLane(base)).not.toBeNull()
    expect(bothWaysLane({ ...base, on: false })).toBeNull()
    expect(bothWaysLane({ ...base, possible: false })).toBeNull()
    expect(bothWaysLane({ ...base, lines: null })).toBeNull()
    expect(bothWaysLane({ ...base, lines: [cell("x", undefined)] })).toBeNull()
  })
  it("rings the referrer's lines paired with the selected line, and a click selects its first paired line", () => {
    const lane = bothWaysLane(base)!
    expect([...lane.pairedIds("s1")]).toEqual(["h2"])
    expect(lane.heardFor("h2")).toBe("s1")
    expect(lane.heardFor("h1")).toBeNull()
    expect(lane.readout("s1")).toBeNull()
  })
})

describe("referenceLaneCells numbering", () => {
  it("skips paratext like the table does", () => {
    const out = referenceLaneCells([cell("p", 0, { type: "paratext" } as Partial<CellData>), cell("a", 1), cell("b", 2)])
    expect(out.map((c) => c.cellLabel)).toEqual(["1", "2"])
  })
})
