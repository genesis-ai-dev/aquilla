import { describe, expect, it } from "vitest"
import { sequenceRatio } from "./sequence-matcher"

describe("sequenceRatio", () => {
  it("matches difflib.SequenceMatcher ratios, including autojunk", () => {
    const longA = `${"alpha ".repeat(40)}omega`
    const longB = `${"alpha ".repeat(40)}river`
    const rows: Array<[string, string, number]> = [
      ["abc", "abc", 1],
      ["abc", "xyz", 0],
      ["", "", 1],
      ["a", "", 0],
      ["abcd", "bcde", 0.75],
      ["In the beginning God created", "In the beginning God made", 0.8301886792452831],
      ["footnote about the river", "footnote about the bank", 0.8085106382978723],
      ["hello world", "hello  world", 0.9565217391304348],
      [longA, longB, 0.9836734693877551],
    ]
    expect(longA).toHaveLength(245)
    expect(longB).toHaveLength(245)
    expect(rows.map(([a, b]) => sequenceRatio(a, b))).toEqual(rows.map((row) => row[2]))
  })
})
