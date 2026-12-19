// AQU-2995: which cells count as a parallel passage of which.

import { describe, it, expect } from "vitest"
import { findParallels, sourceSimilarity, type ParallelCorpusCell } from "./find-parallels"

function cell(cellId: string, sourceText: string, extra: Partial<ParallelCorpusCell> = {}): ParallelCorpusCell {
  return { cellId, fileId: "psa", sourceText, targetText: "", ...extra }
}

const PSA_18_6 = "In my distress I called upon the LORD; I cried to my God for help."
const SAM_22_7 = "In my distress I called upon the LORD; I called to my God."

describe("findParallels", () => {
  const corpus = [
    cell("psa-18-2", "The LORD is my rock, my fortress, and my deliverer."),
    cell("psa-18-6", PSA_18_6),
    cell("psa-23-1", "The LORD is my shepherd; I shall not want."),
    cell("sam-22-2", "The LORD is my rock, my fortress, and my deliverer.", {
      fileId: "2sa", targetText: "El SEÑOR es mi roca", validated: true, canonicalRef: "2SA 22:2",
    }),
    cell("sam-22-7", SAM_22_7, { fileId: "2sa", targetText: "En mi angustia", canonicalRef: " 2SA 22:7 " }),
    cell("gen-1-1", "In the beginning God created the heavens and the earth.", { fileId: "gen" }),
  ]

  it("pairs an identical verse in another file, carrying its translation and reference", () => {
    const found = findParallels(corpus, [{ fileId: "psa", cellId: "psa-18-2" }])
    expect(found.get("psa-18-2")).toEqual([
      {
        cellId: "sam-22-2",
        fileId: "2sa",
        sourceText: "The LORD is my rock, my fortress, and my deliverer.",
        targetText: "El SEÑOR es mi roca",
        validated: true,
        canonicalRef: "2SA 22:2",
        similarity: 1,
      },
    ])
  })

  it("pairs a near-copy and reports how close it is", () => {
    const [match] = findParallels(corpus, [{ fileId: "psa", cellId: "psa-18-6" }]).get("psa-18-6") ?? []
    expect(match?.cellId).toBe("sam-22-7")
    expect(match?.canonicalRef).toBe("2SA 22:7")
    expect(match?.similarity).toBeGreaterThan(0.75)
    expect(match?.similarity).toBeLessThan(1)
  })

  it("works in both directions", () => {
    const found = findParallels(corpus, [{ fileId: "2sa", cellId: "sam-22-7" }])
    expect(found.get("sam-22-7")?.map((m) => m.cellId)).toEqual(["psa-18-6"])
  })

  it("gives a verse with no parallel no entry", () => {
    const found = findParallels(corpus, [
      { fileId: "gen", cellId: "gen-1-1" },
      { fileId: "psa", cellId: "psa-23-1" },
    ])
    expect(found.size).toBe(0)
  })

  it("never matches a short refrain", () => {
    const refrains = [cell("a", "Selah."), cell("b", "Selah."), cell("c", "Amen.")]
    expect(findParallels(refrains, [{ fileId: "psa", cellId: "a" }]).size).toBe(0)
  })

  it("never pairs a cell with itself or with the same cell id in another file", () => {
    const linked = [cell("v1", PSA_18_6), cell("v1", PSA_18_6, { fileId: "copy" })]
    expect(findParallels(linked, [{ fileId: "psa", cellId: "v1" }]).size).toBe(0)
  })

  it("ignores cells that were not asked about and cells missing from the corpus", () => {
    const found = findParallels(corpus, [{ fileId: "psa", cellId: "not-there" }])
    expect(found.size).toBe(0)
  })

  it("keeps the best matches first and honours the limit", () => {
    const many = [
      cell("q", PSA_18_6),
      cell("far", "In my distress I cried out to the LORD; I cried to my God.", { fileId: "x" }),
      cell("near", SAM_22_7, { fileId: "x" }),
      cell("same", PSA_18_6, { fileId: "x" }),
    ]
    const all = findParallels(many, [{ fileId: "psa", cellId: "q" }], { floor: 0.5, limit: 4 }).get("q") ?? []
    expect(all.map((m) => m.cellId)).toEqual(["same", "near", "far"])
    const top = findParallels(many, [{ fileId: "psa", cellId: "q" }], { floor: 0.5, limit: 1 }).get("q") ?? []
    expect(top.map((m) => m.cellId)).toEqual(["same"])
  })

  it("works in a script with no spaces between words", () => {
    const han = [
      cell("a", "起初神創造天地地是空虛混沌淵面黑暗神的靈運行在水面上"),
      cell("b", "起初神創造天地地是空虛混沌淵面黑暗神的靈運行在水面", { fileId: "x" }),
      cell("c", "耶和華是我的牧者我必不致缺乏他使我躺臥在青草地上", { fileId: "x" }),
    ]
    expect(findParallels(han, [{ fileId: "psa", cellId: "a" }]).get("a")?.map((m) => m.cellId)).toEqual(["b"])
  })
})

describe("sourceSimilarity", () => {
  it("is 1 for the same text and falls as text diverges", () => {
    expect(sourceSimilarity("abc def", "abc def")).toBe(1)
    expect(sourceSimilarity("abc def", "abc xyz")).toBeCloseTo(4 / 7)
    expect(sourceSimilarity("", "")).toBe(0)
  })
})
