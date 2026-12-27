// AQU-2655. WHY: a list item reads four things from rows other than its own
// (footnote numbering offsets, the file's footnote marker style, the previous
// row's file, the nearest timed neighbours). The whole-file store version
// used to sit in LegendList's `extraData` so those reads stayed current, at
// the price of re-running every mounted item on every store change. Rows now
// follow this key instead, so it has to change exactly when one of those
// answers does — and stay the same for an ordinary edit somewhere else.

import { describe, expect, it, vi } from "vitest"
import { CellStore } from "@/hooks/useActiveCellStore"
import type { CellRow } from "@/lib/sync/cells-read-types"
import { crossRowKey } from "./editor-cross-row-key"

function rows(id: string, target: string): CellRow[] {
  return [
    {
      cellId: id, side: "source", value: `source ${id}`, valueHtml: null, type: "text",
      canonicalRef: null, anchorCellId: null, eventId: `${id}-s`, sourceEventId: null,
      lastEditor: null, lastEditAt: 1, validated: false, wordCount: 1,
    },
    {
      cellId: id, side: "target", value: target, valueHtml: null, type: "text",
      canonicalRef: null, anchorCellId: null, eventId: `${id}-t`, sourceEventId: `${id}-s`,
      lastEditor: "tester", lastEditAt: 2, validated: false, wordCount: 1,
    },
  ]
}

function makeStore(): CellStore {
  const store = new CellStore()
  store.setRuntime({ projectId: "p", fileId: "f", username: "tester", requiredValidations: 1, auditStats: new Map() })
  store.replaceRows([...rows("a", "one"), ...rows("b", "two"), ...rows("c", "three")], { full: true, maxServerSeq: 1 })
  return store
}

const IDS = ["a", "b", "c"]

describe("crossRowKey", () => {
  it("is unchanged by an ordinary edit to another row", () => {
    const store = makeStore()
    const before = IDS.map((id, index) => crossRowKey(store, id, index, IDS, false))
    store.applyOptimisticTargetEdit("a", { value: "one, revised" })
    expect(IDS.map((id, index) => crossRowKey(store, id, index, IDS, false))).toEqual(before)
  })

  it("changes for the rows after a footnote that was added, and only for those", () => {
    const store = makeStore()
    const before = IDS.map((id, index) => crossRowKey(store, id, index, IDS, false))
    store.applyOptimisticTargetEdit("b", { value: "two \\f 1 \\ft note\\f*" })
    const after = IDS.map((id, index) => crossRowKey(store, id, index, IDS, false))
    // The offset a row is handed counts the footnotes BEFORE it.
    expect(store.getFootnoteOffsets("c").target).toBe(store.getFootnoteOffsets("b").target + 1)
    expect(after[2]).not.toBe(before[2])
    // "a" precedes the note. Its offsets are the same; only the file-wide
    // marker style may differ, and that is part of the key on purpose.
    expect(store.getFootnoteOffsets("a")).toEqual({ source: 0, target: 0, sourceLetter: 0, targetLetter: 0 })
  })

  it("follows the previous row's file", () => {
    const fileOf: Record<string, string> = { a: "f1", b: "f1", c: "f1" }
    const store = {
      getFootnoteOffsets: () => ({ source: 0, target: 0, sourceLetter: 0, targetLetter: 0 }),
      getFileTargetFootnoteStyle: () => null,
      getCellView: (id: string) => ({ fileId: fileOf[id] }),
    } as unknown as CellStore
    const before = crossRowKey(store, "c", 2, IDS, false)
    fileOf.a = "f0"
    expect(crossRowKey(store, "c", 2, IDS, false)).toBe(before)
    fileOf.b = "f0"
    expect(crossRowKey(store, "c", 2, IDS, false)).not.toBe(before)
  })

  it("follows the nearest timed neighbours of a timed row, and reads none for an untimed one", () => {
    const times: Record<string, { startTime?: number; endTime?: number }> = {
      a: { startTime: 1, endTime: 2 },
      b: { startTime: 3, endTime: 4 },
      c: { startTime: 5, endTime: 6 },
    }
    const getCellView = vi.fn((id: string) => ({ fileId: "f", ...times[id] }))
    const store = {
      getFootnoteOffsets: () => ({ source: 0, target: 0, sourceLetter: 0, targetLetter: 0 }),
      getFileTargetFootnoteStyle: () => null,
      getCellView,
    } as unknown as CellStore
    const before = crossRowKey(store, "b", 1, IDS, true)
    times.c = { startTime: 7, endTime: 8 }
    expect(crossRowKey(store, "b", 1, IDS, true)).not.toBe(before)
    // The same file outside the time lens asks for no neighbours.
    const untimedLens = crossRowKey(store, "b", 1, IDS, false)
    times.c = { startTime: 9, endTime: 10 }
    expect(crossRowKey(store, "b", 1, IDS, false)).toBe(untimedLens)
    // An untimed row in the time lens does not scan the file for neighbours:
    // its own view and the previous row's, nothing else.
    times.b = {}
    getCellView.mockClear()
    crossRowKey(store, "b", 1, IDS, true)
    expect(getCellView.mock.calls.map(([id]) => id).sort()).toEqual(["a", "b"])
  })
})
