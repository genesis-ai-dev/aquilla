/** A Paratext book is shown to be read, so markers must never reach the page,
 *  nothing written may go missing, and a translator must be able to tell an
 *  empty book from a broken one. */
import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import path from "node:path"
import { buildReadingPage } from "./reading-page"

const OPTS = { fileName: "41MATTPP1.SFM", rightToLeft: false }
const read = (bytes: Uint8Array, opts = OPTS) => {
  const page = buildReadingPage(bytes, opts)
  return { ...page, doc: new DOMParser().parseFromString(page.html, "text/html") }
}
const usfm = (text: string) => new TextEncoder().encode(text)

describe("buildReadingPage", () => {
  it("typesets a real-shaped book with no raw markers and no export footer", () => {
    const bytes = new Uint8Array(readFileSync(path.join(__dirname, "__fixtures__/MAT-rich.SFM")))
    const { doc, hasText } = read(bytes)
    const text = doc.body.textContent ?? ""
    expect(hasText).toBe(true)
    expect(text).not.toContain("\\")
    expect(text).not.toContain("Exported from Aquilla")
    for (const s of ["The book of the genealogy", "Heading in the middle of a chapter", "and continues on an indented line", "Back to prose", "The first paragraph of the introduction", "日本語"]) {
      expect(text).toContain(s)
    }
    // \toc1 repeats the title for Paratext's own menus; it is not reading text.
    expect(text).not.toContain("The Gospel According to Matthew")
    expect(doc.querySelectorAll("section.chapter")).toHaveLength(2)
    // Without its own base the chapter links would load the app into the frame.
    expect(doc.querySelector("base")?.getAttribute("href")).toBe("about:srcdoc")
  })

  it("keeps headings where the book has them", () => {
    const text = read(usfm("\\id MAT\n\\c 1\n\\p\n\\v 1 First.\n\\s1 Middle\n\\p\n\\v 2 Second.\n")).doc.body.textContent ?? ""
    expect(text.indexOf("First.")).toBeLessThan(text.indexOf("Middle"))
    expect(text.indexOf("Middle")).toBeLessThan(text.indexOf("Second."))
  })

  it("says when verses are numbered but nothing is written", () => {
    expect(read(usfm("\\id MAT\n\\c 1\n\\p\n\\v 1\n\\v 2 \n")).hasText).toBe(false)
  })

  it("sets a right-to-left project's page right to left", () => {
    const bytes = usfm("\\id MAT\n\\c 1\n\\p\n\\v 1 نص\n")
    expect(read(bytes, { ...OPTS, rightToLeft: true }).doc.documentElement.dir).toBe("rtl")
    expect(read(bytes).doc.documentElement.dir).toBe("")
  })
})
