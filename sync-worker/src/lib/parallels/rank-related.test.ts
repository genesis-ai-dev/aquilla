import { describe, expect, it } from "vitest"
import { ngramSet } from "../text/char-ngrams"
import { buildRelatedIndex, sharedSpans } from "./rank-related"

const slices = (text: string, spans: [number, number][]) => spans.map(([from, to]) => text.normalize("NFC").slice(from, to))

describe("sharedSpans", () => {
  it("marks a whole word when most of it is shared, and leaves the rest", () => {
    const text = "And God called the firmament Heaven."
    expect(slices(text, sharedSpans(text, ngramSet("firmament")))).toEqual(["firmament"])
  })

  it("marks a word that differs only by its ending", () => {
    const text = "the heavens were finished"
    expect(slices(text, sharedSpans(text, ngramSet("heaven")))).toEqual(["heavens"])
  })

  it("marks the shared stretch in a script without word spaces", () => {
    const text = "起初神創造天地地是空虛混沌淵面黑暗神的靈運行在水面上"
    expect(slices(text, sharedSpans(text, ngramSet("創造天地")))).toEqual(["創造天地"])
  })

  it("marks nothing when nothing is shared", () => {
    expect(sharedSpans("Abram went down into Egypt", ngramSet("firmament"))).toEqual([])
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

  it("ranks the documents sharing the most distinctive wording first, never the document itself", () => {
    const hits = index.related(0, 5)
    expect(hits.map((hit) => hit.doc).sort()).toEqual([1, 2])
    expect(hits[0].relevance).toBeGreaterThanOrEqual(hits[1].relevance)
    expect(hits[0].relevance).toBeLessThanOrEqual(1)
    const waters = hits.find((hit) => hit.doc === 2)
    expect(slices(texts[2], waters?.sharedSpans ?? [])).toEqual(expect.arrayContaining(["waters", "heavens"]))
  })

  it("matches a word across its endings", () => {
    const hit = index.related(1, 5).find((h) => h.doc === 0)
    expect(slices(texts[0], hit?.sharedSpans ?? [])).toEqual(expect.arrayContaining(["firmament", "heavens"]))
  })

  it("honours the limit and the skip rule", () => {
    const first = index.related(0, 1)
    expect(first).toHaveLength(1)
    expect(index.related(0, 5, (other) => other === first[0].doc).map((hit) => hit.doc)).not.toContain(first[0].doc)
  })

  it("returns nothing for a document that shares no wording", () => {
    expect(index.related(3, 5)).toEqual([])
  })

  it("ranks in a script without word spaces", () => {
    const han = buildRelatedIndex([
      "起初神創造天地",
      "耶和華是我的牧者我必不致缺乏",
      "這是創造天地的來歷",
    ])
    expect(han.related(0, 5).map((hit) => hit.doc)).toEqual([2])
  })
})
