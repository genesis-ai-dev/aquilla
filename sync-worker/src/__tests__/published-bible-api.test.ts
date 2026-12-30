import { describe, expect, it } from "vitest"
import { availableTranslations, booksResponse, buildBooks, chapterResponse, type PublishedLine, type TranslationMeta } from "../published/bible-api"

const line = (ref: string | null, text: string, extra: Partial<PublishedLine> = {}): PublishedLine =>
  ({ ref, text, type: "verse", paragraphStart: false, ...extra })
const heading = (ref: string | null, text: string) => line(ref, text, { type: "heading" })
const meta: TranslationMeta = { id: "aq_1", name: "Test Bible", shortName: "TB", language: "eng",
  languageName: "English", textDirection: "ltr", apiPath: "/sync/published/tok/api",
  license: null, approvedOnly: false, unreviewedAi: false }
const contentOf = (lines: PublishedLine[], chapter = 1) =>
  buildBooks(lines)[0].chapters.find((c) => c.number === chapter)?.content

describe("Aquilla lines to Free Use Bible API books", () => {
  it("keeps readers away from USFM markers and footnotes, but keeps poetry lines apart", () => {
    expect(contentOf([line("PSA 1:1", "\\q1 Blessed is \\nd the one\\nd*\\f + \\ft Or man\\f*\n\\q2 who walks\n\\p\n")]))
      .toEqual([{ type: "verse", number: 1, content: ["Blessed is the one", { lineBreak: true }, "who walks"] }])
  })
  it("joins the lines of one verse, so the reader does not show its number twice", () => {
    expect(contentOf([line("MRK 1:1", "First half,"), line("MRK 1:1", "second half.")]))
      .toEqual([{ type: "verse", number: 1, content: ["First half,", "second half."] }])
  })
  it("numbers a verse bridge by its first verse", () => {
    expect(contentOf([line("MRK 1:2-3", "Both.")])).toEqual([{ type: "verse", number: 2, content: ["Both."] }])
  })
  it("puts a heading that has no address with the verse it introduces, across a chapter break", () => {
    const lines = [line("MRK 1:1", "One."), heading(null, "A new day"), line("MRK 2:1", "Two.")]
    expect(contentOf(lines, 1)).toEqual([{ type: "verse", number: 1, content: ["One."] }])
    expect(contentOf(lines, 2)?.[0]).toEqual({ type: "heading", content: ["A new day"] })
  })
  it("keeps an untranslated chapter in the book, empty, so later chapters keep their place", () => {
    const [book] = buildBooks([line("MRK 1:1", ""), line("MRK 2:1", "Two.")])
    expect(book.chapters.map((c) => [c.number, c.numberOfVerses])).toEqual([[1, 0], [2, 1]])
  })
  it("names the book in the translation's own words when it has them", () => {
    expect(buildBooks([heading("MRK:mt1:1", "The Gospel"), heading("MRK:h:1", "Marko"), line("MRK 1:1", "x")])[0].name).toBe("Marko")
    expect(buildBooks([line("MRK 1:1", "x")])[0].name).toBe("Mark")
  })
  it("leaves out lines that are not Scripture", () => {
    expect(contentOf([line(null, "About this book", { type: "paratext" }), line("MRK 1:1", "One.")]))
      .toEqual([{ type: "verse", number: 1, content: ["One."] }])
    expect(buildBooks([line(null, "A note"), line("Scene 3", "Hello"), line("ZZZ 1:1", "No")])).toEqual([])
  })
})

describe("API documents", () => {
  const books = buildBooks([line("MRK 1:1", "a"), line("MRK 2:1", "b"), line("LUK 1:1", "c")])
  it("makes every link resolvable from the host root, with the mount prefix and token", () => {
    const [translation] = availableTranslations(meta, books).translations
    expect(translation).toMatchObject({ listOfBooksApiLink: "/sync/published/tok/api/aq_1/books.json",
      numberOfBooks: 2, totalNumberOfChapters: 3, totalNumberOfVerses: 3 })
    expect(booksResponse(meta, books).books[0]).toMatchObject({ id: "MRK", order: 1, numberOfChapters: 2,
      lastChapterApiLink: "/sync/published/tok/api/aq_1/MRK/2.json" })
  })
  it("claims only the licence the publisher chose, and admits unreviewed AI text beside it", () => {
    const claim = (extra: Partial<TranslationMeta>) => {
      const { licenseUrl, licenseNotice } = availableTranslations({ ...meta, ...extra }, books).translations[0]
      return [licenseUrl, licenseNotice]
    }
    expect(claim({})).toEqual(["", "Draft translation shared for review."])
    expect(claim({ license: "cc-by-sa", unreviewedAi: true })).toEqual(["https://creativecommons.org/licenses/by-sa/4.0/",
      "Draft translation shared for review. Includes AI text that no person has reviewed. License: CC BY-SA 4.0."])
    expect(claim({ approvedOnly: true })[1]).not.toContain("Draft")
  })
  it("turns the page from one book into the next, and stops at both ends", () => {
    expect(chapterResponse(meta, books, "MRK", 2)).toMatchObject({
      nextChapterApiLink: "/sync/published/tok/api/aq_1/LUK/1.json",
      previousChapterApiLink: "/sync/published/tok/api/aq_1/MRK/1.json" })
    expect(chapterResponse(meta, books, "MRK", 1)?.previousChapterApiLink).toBeNull()
    expect(chapterResponse(meta, books, "LUK", 1)?.nextChapterApiLink).toBeNull()
    expect(chapterResponse(meta, books, "LUK", 9)).toBeNull()
  })
})

it("keeps a section heading before the first chapter", () => {
  expect(contentOf([heading("MRK:s1:1", "Opening"), line("MRK 1:1", "Verse")])?.[0])
    .toEqual({ type: "heading", content: ["Opening"] })
})
