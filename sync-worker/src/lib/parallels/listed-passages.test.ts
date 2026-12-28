import { describe, expect, it } from "vitest"
import passages from "../../data/ubs-parallel-passages/passages.json"
import versifications from "../../data/versification/versifications.json"
import { findParallels, type ParallelCorpusCell } from "./find-parallels"
import { listedVerses } from "./listed-passages"
import { detectVersifications, parseVerseRef, toOriginalVerses, type VerseRef } from "./versification"

const ref = (text: string): VerseRef => {
  const parsed = parseVerseRef(text)
  if (!parsed) throw new Error(`not a verse: ${text}`)
  return parsed
}
const cell = (address: string, sourceText: string, targetText = "", fileId = address.slice(0, 3)): ParallelCorpusCell =>
  ({ cellId: `${fileId}-${address}`, fileId, sourceText, targetText, canonicalRef: address })
const addresses = (corpus: ParallelCorpusCell[], of: string) =>
  (findParallels(corpus, [{ fileId: of.slice(0, 3), cellId: `${of.slice(0, 3)}-${of}` }]).get(`${of.slice(0, 3)}-${of}`) ?? [])

describe("the UBS list", () => {
  it("was read whole, and every reference is a verse of the original numbering", () => {
    expect(passages).toHaveLength(2193)
    const counts = versifications.org.counts as Record<string, number[]>
    const outside = (passages as string[][][]).flat().map(([address]) => address).filter((address) => {
      const { book, chapter, verses } = ref(address)
      return verses.some((verse) => verse > (counts[book]?.[chapter - 1] ?? 0))
    })
    expect(outside).toEqual([])
  })

  it("pairs passages verse by verse, and a single verse with all of a range", () => {
    // "2SA 22:2-3 = PSA 18:2-3"
    expect(listedVerses("PSA 18:3")).toContain("2SA 22:3")
    expect(listedVerses("PSA 18:3")).not.toContain("2SA 22:2")
    // "GEN 2:24 = MRK 10:7-8"
    expect(listedVerses("GEN 2:24")).toEqual(expect.arrayContaining(["MRK 10:7", "MRK 10:8"]))
    expect(listedVerses("GEN 1:1")).toEqual([])
  })
})

describe("versification", () => {
  it("reads the numbering off where the chapters end", () => {
    expect(detectVersifications([ref("JOL 2:32"), ref("JOL 3:21")]).get("JOL")).toBe("eng")
    expect(detectVersifications([ref("JOL 2:27"), ref("JOL 3:5"), ref("JOL 4:21")]).get("JOL")).toBe("org")
    // Synodal Psalms: Psalm 50 is the Hebrew 51.
    expect(detectVersifications([ref("PSA 50:21"), ref("PSA 17:51")]).get("PSA")).toBe("rsc")
  })

  it("lets the rest of the project settle a book that fits several", () => {
    const file = [ref("OBA 1:3")]
    expect(detectVersifications(file).get("OBA")).toBe("eng")
    expect(detectVersifications(file, [...file, ref("JOL 3:5"), ref("JOL 4:21")]).get("OBA")).toBe("org")
  })

  it("turns a verse into its original number", () => {
    expect(toOriginalVerses(ref("PSA 51:4"), "eng")).toEqual(["PSA 51:6"])
    expect(toOriginalVerses(ref("JOL 2:28"), "eng")).toEqual(["JOL 3:1"])
    expect(toOriginalVerses(ref("GEN 1:1-2"), "eng")).toEqual(["GEN 1:1", "GEN 1:2"])
  })

  it("does not read a heading or an opaque id as a verse", () => {
    expect(parseVerseRef("GEN 1")).toBeNull()
    expect(parseVerseRef("0f8fad5b-d9cb-469f-a165-70867728950e")).toBeNull()
    expect(parseVerseRef(null)).toBeNull()
  })
})

describe("findParallels with the list", () => {
  const joel = [
    cell("JOL 2:28", "And afterward, I will pour out My Spirit on all people."),
    cell("JOL 2:32", "And everyone who calls on the name of the LORD will be saved."),
    cell("JOL 3:21", "For I will avenge their blood, which I have not yet avenged."),
  ]
  const acts = cell("ACT 2:17", "In the last days, God says, I will pour out My Spirit on all people.", "Y en los postreros días")

  it("puts a listed parallel first, found through the English numbering", () => {
    const found = addresses([...joel, acts], "JOL 2:28")
    expect(found[0]).toMatchObject({ canonicalRef: "ACT 2:17", listed: true, targetText: "Y en los postreros días" })
    expect(found.filter((m) => m.canonicalRef === "ACT 2:17")).toHaveLength(1)
  })

  it("leads with it even over a closer copy that is not listed", () => {
    const copy = cell("GEN 1:1", "And afterward, I will pour out My Spirit on all people!")
    const found = addresses([...joel, copy, acts], "JOL 2:28")
    expect(found.map((m) => m.canonicalRef).slice(0, 2)).toEqual(["ACT 2:17", "GEN 1:1"])
    expect(found[1].listed).toBeUndefined()
  })

  it("finds a listed parallel that is too short to compare", () => {
    const found = addresses([cell("MAT 3:3", "Prepare the way"), cell("ISA 40:3", "A voice calls")], "MAT 3:3")
    expect(found.map((m) => m.canonicalRef)).toEqual(["ISA 40:3"])
  })

  it("shows a verse held by two files once, the translated one", () => {
    const untranslated = cell("ACT 2:17", acts.sourceText, "", "old")
    const found = addresses([...joel, untranslated, acts], "JOL 2:28").filter((m) => m.canonicalRef === "ACT 2:17")
    expect(found).toHaveLength(1)
    expect(found[0].fileId).toBe("ACT")
  })

  it("shows every cell of a long verse that was split on import", () => {
    const second = { ...cell("ACT 2:17", "Your sons and daughters will prophesy, your old men will dream dreams."), cellId: "ACT-2" }
    const found = addresses([...joel, acts, second], "JOL 2:28").filter((m) => m.listed)
    expect(found.map((m) => m.cellId)).toEqual(["ACT-ACT 2:17", "ACT-2"])
  })

  it("leaves text without verse addresses to the comparison", () => {
    const found = findParallels(
      [cell("intro", "The river floods the valley every spring", "", "a"), cell("outro", "The river floods the valley each spring", "", "a")],
      [{ fileId: "a", cellId: "a-intro" }],
    ).get("a-intro") ?? []
    expect(found).toHaveLength(1)
    expect(found[0].listed).toBeUndefined()
  })
})
