import { describe, expect, it } from "vitest"
import { buildRelatedIndex, termsOf } from "./rank-related"

describe("termsOf", () => {
  it("lower-cases words and drops punctuation and inline markup", () => {
    expect(termsOf("In the <b>Beginning</b>, God…")).toEqual(["in", "the", "beginning", "god"])
  })

  it("splits a script without word spaces into character pairs", () => {
    expect(termsOf("起初神")).toEqual(["起初", "初神"])
  })
})

describe("buildRelatedIndex", () => {
  const texts = [
    "the firmament of the heavens divided the waters",
    "and God called the firmament Heaven",
    "the waters under the heavens were gathered",
    "Abram went down into Egypt",
  ]
  const index = buildRelatedIndex(texts)

  it("ranks the documents sharing the most distinctive terms first, never the document itself", () => {
    const hits = index.related(0, 5)
    expect(hits.map((hit) => hit.doc)).toEqual([2, 1])
    expect(hits[0].sharedTerms).toEqual(expect.arrayContaining(["waters", "heavens"]))
    expect(hits[0].relevance).toBeGreaterThan(hits[1].relevance)
    expect(hits[0].relevance).toBeLessThanOrEqual(1)
  })

  it("honours the limit and the skip rule", () => {
    expect(index.related(0, 1).map((hit) => hit.doc)).toEqual([2])
    expect(index.related(0, 5, (other) => other === 2).map((hit) => hit.doc)).toEqual([1])
  })

  it("returns nothing for a document that shares no term", () => {
    expect(index.related(3, 5)).toEqual([])
  })
})
