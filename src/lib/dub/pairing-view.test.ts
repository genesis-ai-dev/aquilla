// Pairings are kept apart per reference, and read the same from either side.
import { describe, expect, it } from "vitest"

import { pairingView } from "./pairing-view"
import { buildCueLinkIndex, type CueLink } from "@/lib/sync/cell-links-read"
import { diffCueLinks } from "@/lib/timeline/cue-link-diff"

const link = (fromFileId: string, fromCellId: string, toFileId: string, toCellId: string): CueLink => ({
  kind: "text-audio", fromFileId, fromCellId, toFileId, toCellId, origin: "auto", confidence: 0.9,
})

describe("pairingView", () => {
  // A is open and has two references, B and C.
  const rows = [
    link("B", "b1", "A", "a1"),
    link("B", "b2", "A", "a2"),
    link("C", "c1", "A", "a1"),
    link("A", "a9", "D", "d9"), // A is D's reference: not A's pairs with B or C
  ]

  it("sees only the pairs with the reference lined up", () => {
    expect(pairingView({ rows, rejected: [], openFileId: "A", referenceFileId: "B" }).rows.map((r) => r.fromCellId)).toEqual(["b1", "b2"])
    expect(pairingView({ rows, rejected: [], openFileId: "A", referenceFileId: "C" }).rows.map((r) => r.fromCellId)).toEqual(["c1"])
    // Lining up with a fourth file starts from nothing, not from B's pairs.
    expect(pairingView({ rows, rejected: [], openFileId: "A", referenceFileId: "E" }).rows).toEqual([])
  })

  it("the same two files from either side see the same pairs, written the way they are stored", () => {
    const fromA = pairingView({ rows, rejected: [], openFileId: "A", referenceFileId: "B" })
    expect(fromA.storedFromReference).toBe(true)
    const fromB = pairingView({ rows, rejected: [{ fromCellId: "b1", toCellId: "a2" }], openFileId: "B", referenceFileId: "A" })
    // Seen from B: A's lines are the reference side, B's the open side.
    expect(fromB.rows.map((r) => [r.fromCellId, r.toCellId])).toEqual([["a1", "b1"], ["a2", "b2"]])
    expect(fromB.storedFromReference).toBe(false)
    expect(fromB.rejected).toEqual([{ fromCellId: "a2", toCellId: "b1" }])
    // D lined up with A sees A's pair the right way round.
    expect(pairingView({ rows, rejected: [], openFileId: "D", referenceFileId: "A" }).rows.map((r) => [r.fromCellId, r.toCellId]))
      .toEqual([["a9", "d9"]])
  })

  it("keeps a pair painted on this device only when its reference line is the lined-up file's", () => {
    const painted = [...rows, link("", "c2", "", "a3"), link("", "b3", "", "a3")]
    const view = pairingView({ rows: painted, rejected: [], openFileId: "A", referenceFileId: "C", referenceCellIds: new Set(["c1", "c2"]) })
    expect(view.rows.map((r) => r.fromCellId)).toEqual(["c1", "c2"])
  })

  it("line up B, then C, then re-pair C: only C's pairs change, B's are untouched", () => {
    const viewC = pairingView({ rows, rejected: [], openFileId: "A", referenceFileId: "C" })
    // Re-pair with C now wants c2 → a2 instead of c1 → a1.
    const diff = diffCueLinks({
      current: buildCueLinkIndex(viewC.rows),
      wanted: [{ textCellId: "c2", cueCellId: "a2", confidence: 0.9 }] as unknown as Parameters<typeof diffCueLinks>[0]["wanted"],
    })
    expect(diff.unlink.map((l) => [l.textCellId, l.cueCellId])).toEqual([["c1", "a1"]])
    expect(diff.link.map((l) => [l.textCellId, l.cueCellId])).toEqual([["c2", "a2"]])
    // Nothing of B's is in either list.
    expect([...diff.link, ...diff.unlink].some((l) => l.textCellId.startsWith("b"))).toBe(false)
  })

  it("re-pair from the other side keeps the pairs it already has", () => {
    // The pairs are stored B → A; from B, lined up with A, the same pairs are wanted.
    const fromB = pairingView({ rows, rejected: [], openFileId: "B", referenceFileId: "A" })
    const diff = diffCueLinks({
      current: buildCueLinkIndex(fromB.rows),
      wanted: [
        { textCellId: "a1", cueCellId: "b1", confidence: 0.9 },
        { textCellId: "a2", cueCellId: "b2", confidence: 0.9 },
      ] as unknown as Parameters<typeof diffCueLinks>[0]["wanted"],
    })
    expect(diff.unlink).toEqual([])
    expect(diff.link).toEqual([])
  })
})
