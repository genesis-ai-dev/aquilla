// AQU-2995: which cells count as a parallel passage of which.

import { describe, it, expect } from "vitest"
import { findParallels, sourceSimilarity, type ParallelCorpusCell } from "./find-parallels"

/** The near-copies only: the matches a translation can be reused for. */
function near(found: ReturnType<typeof findParallels>, cellId: string): string[] {
  return (found.get(cellId) ?? []).filter((m) => m.similarity >= 0.75).map((m) => m.cellId)
}

/** The marked parts of a match's source, as text. */
function marked(m: { sourceText: string; sharedSpans: [number, number][] } | undefined): string[] {
  const text = (m?.sourceText ?? "").normalize("NFC")
  return (m?.sharedSpans ?? []).map(([from, to]) => text.slice(from, to))
}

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
    expect(found.get("psa-18-2")?.[0]).toEqual(
      {
        cellId: "sam-22-2",
        fileId: "2sa",
        sourceText: "The LORD is my rock, my fortress, and my deliverer.",
        targetText: "El SEÑOR es mi roca",
        validated: true,
        canonicalRef: "2SA 22:2",
        similarity: 1,
        relevance: 1,
        sharedSpans: expect.any(Array),
      },
    )
    expect(marked(found.get("psa-18-2")?.[0])).toEqual(expect.arrayContaining(["rock", "fortress", "deliverer"]))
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
    expect(near(found, "sam-22-7")).toEqual(["psa-18-6"])
    expect(found.get("sam-22-7")?.[0].cellId).toBe("psa-18-6")
  })

  it("reports no near-copy for a verse that repeats nowhere", () => {
    const found = findParallels(corpus, [
      { fileId: "gen", cellId: "gen-1-1" },
      { fileId: "psa", cellId: "psa-23-1" },
    ])
    expect(near(found, "gen-1-1")).toEqual([])
    expect(near(found, "psa-23-1")).toEqual([])
  })

  it("gives a verse that shares no wording with any other no entry", () => {
    const withStranger = [...corpus, cell("gen-12-10", "Abram went down into Egypt to sojourn there.", { fileId: "gen" })]
    const found = findParallels(withStranger, [{ fileId: "gen", cellId: "gen-12-10" }])
    expect(found.has("gen-12-10")).toBe(false)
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
    const all = findParallels(many, [{ fileId: "psa", cellId: "q" }], { floor: 0.5, limit: 4, related: 0 }).get("q") ?? []
    expect(all.map((m) => m.cellId)).toEqual(["same", "near", "far"])
    const top = findParallels(many, [{ fileId: "psa", cellId: "q" }], { floor: 0.5, limit: 1, related: 0 }).get("q") ?? []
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

// A verse that repeats nowhere still has verses worth reading beside it. They
// are ranked by the distinctive words they share, so the list is not empty
// just because nothing is a near-copy.
describe("findParallels — the closest verses by shared wording", () => {
  const filler = Array.from({ length: 40 }, (_, i) =>
    cell(`filler-${i}`, `And the sons of the tribe number ${i} dwelt in the land and the cities thereof.`, { fileId: "num" }))
  const corpus = [
    cell("gen-1-1", "In the beginning God created the heavens and the earth.", { fileId: "gen", canonicalRef: "GEN 1:1" }),
    cell("gen-2-4", "These are the generations of the heavens and of the earth when they were created.", {
      fileId: "gen", canonicalRef: "GEN 2:4", targetText: "Estos son los orígenes",
    }),
    cell("jhn-1-1", "In the beginning was the Word, and the Word was with God, and the Word was God.", { fileId: "jhn", canonicalRef: "JHN 1:1" }),
    cell("psa-23-1", "The LORD is my shepherd; I shall not want.", { fileId: "psa" }),
    ...filler,
  ]

  it("lists them for a verse with no near-copy, most alike first", () => {
    const found = findParallels(corpus, [{ fileId: "gen", cellId: "gen-1-1" }]).get("gen-1-1") ?? []
    expect(found.map((m) => m.cellId).slice(0, 2).sort()).toEqual(["gen-2-4", "jhn-1-1"])
    expect(found.every((m) => m.similarity < 0.75)).toBe(true)
    expect(found.every((m) => !m.cellId.startsWith("filler"))).toBe(true)
    for (let i = 1; i < found.length; i++) expect(found[i - 1].relevance).toBeGreaterThanOrEqual(found[i].relevance)
  })

  it("says which words are shared, and carries the translation", () => {
    const found = findParallels(corpus, [{ fileId: "gen", cellId: "gen-1-1" }]).get("gen-1-1") ?? []
    const gen24 = found.find((m) => m.cellId === "gen-2-4")
    expect(marked(gen24)).toEqual(expect.arrayContaining(["created", "heavens"]))
    expect(gen24?.targetText).toBe("Estos son los orígenes")
    expect(marked(found.find((m) => m.cellId === "jhn-1-1"))).toContain("beginning")
  })

  it("does not call a verse related for common words alone", () => {
    const found = findParallels(corpus, [{ fileId: "psa", cellId: "psa-23-1" }]).get("psa-23-1") ?? []
    expect(found).toEqual([])
  })

  it("puts near-copies ahead of verses that only share wording, and honours the count", () => {
    const withCopy = [...corpus, cell("copy", "In the beginning God created the heaven and the earth.", { fileId: "x" })]
    const found = findParallels(withCopy, [{ fileId: "gen", cellId: "gen-1-1" }], { floor: 0.75, limit: 4, related: 1 }).get("gen-1-1") ?? []
    expect(found.map((m) => m.cellId)).toHaveLength(2)
    expect(found[0].cellId).toBe("copy")
    expect(found[0].similarity).toBeGreaterThan(0.9)
  })
})

describe("sourceSimilarity", () => {
  it("is 1 for the same text and falls as text diverges", () => {
    expect(sourceSimilarity("abc def", "abc def")).toBe(1)
    expect(sourceSimilarity("abc def", "abc xyz")).toBeCloseTo(4 / 7)
    expect(sourceSimilarity("", "")).toBe(0)
  })

  // One book, a few verses: "God" and "earth" are in most of them, and they
  // are still what Genesis 1:1 and 2:4 have in common. A small project must
  // not lose its ranking to a rule meant to save time on a large one.
  it("still ranks in a small project where the shared words are common ones", () => {
    const small = [
      "In the beginning God created the heaven and the earth.",
      "And the earth was without form, and void; and darkness was upon the face of the deep.",
      "And God said, Let there be light: and there was light.",
      "And God called the dry land Earth; and God saw that it was good.",
      "And God said, Let the earth bring forth grass, the herb yielding seed upon the earth.",
      "And God made the beast of the earth after his kind: and God saw that it was good.",
      "So God created man in his own image; male and female created he them.",
      "And God blessed the seventh day, and sanctified it.",
      "These are the generations of the heavens and of the earth when they were created.",
    ].map((text, i) => cell(`v${i}`, text, { fileId: "gen" }))
    const found = findParallels(small, [{ fileId: "gen", cellId: "v0" }]).get("v0") ?? []
    expect(found.length).toBeGreaterThan(0)
    expect(found.map((m) => m.cellId)).toContain("v8")
    expect(marked(found.find((m) => m.cellId === "v8"))).toContain("created")
  })

  // "Only translated" in the panel hides the untranslated verses. The answer
  // reaches further down the ranking so that filter still has verses to show.
  it("adds translated verses from further down when the closest ones are not translated", () => {
    const base = "And the priest shall offer the burnt offering upon the altar before the LORD"
    const corpus = [
      cell("q", `${base} this day.`),
      ...Array.from({ length: 6 }, (_, i) => cell(`near-${i}`, `${base} in the ${["morning", "evening", "night", "tent", "court", "camp"][i]} always.`, { fileId: "x" })),
      cell("far-translated", "And the priest shall offer the burnt offering upon the altar.", { fileId: "x", targetText: "El sacerdote" }),
    ]
    const found = findParallels(corpus, [{ fileId: "psa", cellId: "q" }], { floor: 0.99, limit: 4, related: 2 }).get("q") ?? []
    expect(found).toHaveLength(3)
    expect(found.slice(0, 2).every((m) => m.cellId.startsWith("near-"))).toBe(true)
    expect(found[2].cellId).toBe("far-translated")
  })
})
