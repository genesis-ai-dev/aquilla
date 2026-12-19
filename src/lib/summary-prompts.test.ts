import { describe, expect, it } from "vitest"
import { bibleSummaryFor, bookSummaryPrompt, chapterSummaryPrompt } from "./summary-prompts"

// These prompts are the contract between the summary buttons and the agent: they
// must name the scope, ask for vetted resources + profile tailoring, and carry
// the slide's four-part structure (so the summary matches what the translator
// was shown). If a section heading changes, the user-visible output changes.

describe("bookSummaryPrompt", () => {
  it("names the book and requests vetted resources + profile tailoring", () => {
    const p = bookSummaryPrompt("Ruth")
    expect(p).toContain("book of Ruth")
    expect(p).toContain("vetted Bible reference resources")
    expect(p).toContain("translator profile")
  })

  it("carries the four-part structure", () => {
    const p = bookSummaryPrompt("Ruth")
    expect(p).toContain("Key Meaning")
    expect(p).toContain("Important Insights")
    expect(p).toContain("Application")
    expect(p).toContain("Translation Notes")
  })
})

describe("chapterSummaryPrompt", () => {
  it("names the chapter reference and keeps the structure", () => {
    const p = chapterSummaryPrompt("GEN 1")
    expect(p).toContain("Summarize GEN 1")
    expect(p).toContain("Key Meaning")
    expect(p).toContain("Translation Notes")
  })
})

// AQU-2497 (review, Nov 9): the chat offered "Summarize book" for any file in
// a sidebar folder (the folder is kept in `corpusMarker`), and missed a
// migrated Codex book with no folder until a verse was focused.
describe("bibleSummaryFor", () => {
  it("offers nothing for a sermon VTT kept in a sidebar folder", () => {
    const sermon = { name: "LOTE 01 Arabic", type: "vtt", corpusMarker: "Series 1" }
    expect(bibleSummaryFor(sermon, null)).toBeNull()
    const notes = { name: "Genesis notes", type: "docx", corpusMarker: "Biblica Study Notes" }
    expect(bibleSummaryFor(notes, null)).toBeNull()
  })

  // AQU-2497 (review, Nov 9): a Biblica Bible edition is offered it by its
  // import profile (the partner's own test, scripture-book.test.ts); an
  // ordinary IDML file is not, whichever folder it sits in.
  it("offers nothing for an ordinary IDML file", () => {
    const brochure = { name: "Spring brochure", type: "idml", importProfile: "builtin:idml-roundtrip", corpusMarker: "Treasure Hunt Bible" }
    expect(bibleSummaryFor(brochure, null)).toBeNull()
  })

  it("offers the book for a migrated Codex book with no folder, before any verse is focused", () => {
    expect(bibleSummaryFor({ name: "GEN", type: "codex" }, null)).toEqual({ bookName: "GEN", chapterRef: null })
  })

  it("offers the book for an import whose lines carry verse addresses", () => {
    const sheet = { name: "Ruth sheet", type: "xlsx", hasScriptureContent: true }
    expect(bibleSummaryFor(sheet, null)).toEqual({ bookName: "Ruth sheet", chapterRef: null })
  })

  it("offers the chapter of the focused verse", () => {
    expect(bibleSummaryFor({ name: "Genesis", type: "usfm" }, "GEN 1:3")).toEqual({ bookName: "Genesis", chapterRef: "GEN 1" })
    // A focused verse still makes any file a Bible file, as before.
    expect(bibleSummaryFor({ name: "Readings", type: "md" }, "PSA 23:1")).toEqual({ bookName: "Readings", chapterRef: "PSA 23" })
  })

  it("offers nothing with no file open", () => {
    expect(bibleSummaryFor(null, "GEN 1:1")).toBeNull()
  })
})
