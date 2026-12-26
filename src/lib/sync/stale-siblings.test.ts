import { describe, expect, it } from "vitest"
import { staleCellsToDrop } from "./stale-siblings"

const entry = (id: string, cellId: string, fileId = "f1") => ({ id, fileId, cellId })

describe("staleCellsToDrop", () => {
  it("drops a cell whose pending head is the loser, or that has none", () => {
    const heads: Record<string, string> = { c1: "e1" }
    expect(staleCellsToDrop([entry("e1", "c1"), entry("e2", "c2")], "f1", (c) => heads[c])).toEqual(["c1", "c2"])
  })

  // WHY: the desktop queue announces a loss only after reading the winner
  // back. An edit typed in that gap is the cell's newer pending head, and
  // dropping the cell wiped it (review of #2402).
  it("keeps a cell whose pending head is a newer edit", () => {
    const heads: Record<string, string> = { c1: "newer" }
    expect(staleCellsToDrop([entry("e1", "c1")], "f1", (c) => heads[c])).toEqual([])
  })

  it("drops a cell when the newer head lost in the same report", () => {
    const heads: Record<string, string> = { c1: "e2" }
    expect(staleCellsToDrop([entry("e1", "c1"), entry("e2", "c1")], "f1", (c) => heads[c])).toEqual(["c1"])
  })

  it("ignores other files and entries without a cell", () => {
    expect(staleCellsToDrop([entry("e1", "c1", "f2"), { id: "e2", fileId: "f1", cellId: null }], "f1", () => undefined)).toEqual([])
  })
})
