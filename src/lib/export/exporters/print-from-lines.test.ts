/**
 * AQU-2680 (question 54, Sam's decision Nov 19): the PDF is the browser's own
 * "Save as PDF" of a print page laid out from the same structure as the new
 * Word document: headings, paragraphs, lists numbered alike, footnotes,
 * right-to-left text, the target language, and the imported PDF's page size
 * and margins as `@page` (A4 when none was recorded).
 */

import { describe, expect, it } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { buildPdf, pdfOfParagraphs } from "@/lib/parsers/__fixtures__/build-pdf"
import { extractPdfImport } from "@/lib/parsers/pdf"
import { buildPrintPage } from "./print-from-lines"

function cell(overrides: Partial<CellData>): CellData {
  return {
    id: "c", fileId: "f", original: "", translated: "", context: "Paragraph", group: "", type: "text",
    status: "unvalidated", validationStatus: "none", activeValidators: [], validationHistory: [], history: [], threads: [],
    ...overrides,
  } as CellData
}

/** A PDF read by the app's import, as its cells are stored: the line's own
 *  id, no context (AQU-2799 evidence pass: the store keeps none). */
async function imported(pdf: ArrayBuffer, translate?: (original: string) => string): Promise<CellData[]> {
  const read = await extractPdfImport(pdf, { cellUnit: "paragraph" })
  return read.strings.map((s) => cell({
    id: s.id, original: s.original, originalHtml: s.originalHtml, translated: translate?.(s.original) ?? "", type: s.type, context: "",
    paragraphStart: s.paragraphStart, metadata: s.metadata,
  }))
}

const body = (html: string) => html.slice(html.indexOf("<body>"), html.indexOf("</body>"))

describe("the PDF's print page", () => {
  it("lays out a tagged PDF's headings, lists and bold subtitle, on its page size", async () => {
    const pdf = buildPdf({
      mediaBox: [0, 0, 612, 792],
      pages: [{ runs: [
        { text: "Chapter One", x: 72, y: 740, size: 16, tag: "h" },
        { text: "A Bold Subtitle", x: 72, y: 710, font: "bold", tag: "s" },
        { text: "a)", x: 72, y: 690, tag: "l1" }, { text: "Wash", x: 90, y: 690, tag: "b1" },
        { text: "b)", x: 72, y: 676, tag: "l2" }, { text: "Rinse", x: 90, y: 676, tag: "b2" },
        { text: "•", x: 90, y: 662, tag: "l3" }, { text: "Gently", x: 102, y: 662, tag: "b3" },
      ] }],
      structure: [{ role: "Document", children: [
        { role: "H1", id: "h" },
        { role: "P", id: "s" },
        { role: "L", children: [
          { role: "LI", children: [{ role: "Lbl", id: "l1" }, { role: "LBody", id: "b1" }] },
          { role: "LI", children: [{ role: "Lbl", id: "l2" }, { role: "LBody", children: [{ role: "Span", id: "b2" },
            { role: "L", children: [{ role: "LI", children: [{ role: "Lbl", id: "l3" }, { role: "LBody", id: "b3" }] }] }] }] },
        ] },
      ] }],
    })
    const page = buildPrintPage(await imported(pdf), { title: "notes", lang: "es" })
    expect(page).toContain("@page{size:612pt 792pt;margin:72pt}")
    expect(page).toContain('<html lang="es">')
    expect(page).toContain("<title>notes</title>")
    expect(body(page)).toBe([
      "<body>",
      "<h1>Chapter One</h1>",
      // the stored line's HTML is bold too (AQU-2799): bold either way
      '<p class="b"><strong>A Bold Subtitle</strong></p>',
      '<p class="li li-0"><span class="li-label" aria-hidden="true">a)</span>Wash</p>',
      '<p class="li li-0"><span class="li-label" aria-hidden="true">b)</span>Rinse</p>',
      '<p class="li li-1"><span class="li-label" aria-hidden="true">\u25e6</span>Gently</p>', // Word's bullet for the second level
      "",
      "",
    ].join("\n"))
  })

  it("lays out an untagged PDF's paragraphs on its page size", async () => {
    const pdf = pdfOfParagraphs(["A first paragraph that is long enough to wrap onto a second line of the page, so the reader joins it.", "A second paragraph."])
    const page = buildPrintPage(await imported(pdf), { title: "plain" })
    expect(page).toContain("@page{size:595pt 842pt;margin:72pt}")
    expect(page).toContain("<html>")
    expect(body(page)).toContain("<p>A first paragraph that is long enough to wrap onto a second line of the page, so the reader joins it.</p>\n<p>A second paragraph.</p>")
  })

  it("sets a right-to-left translation right to left, in its language, with its footnotes listed", async () => {
    const pdf = pdfOfParagraphs(["# Chapter One", "The rain had stopped."], { tagged: true })
    const arabic: Record<string, string> = { "Chapter One": "الفصل الأول", "The rain had stopped.": "توقف المطر.\\f + \\ft حاشية.\\f*" }
    const page = buildPrintPage(await imported(pdf, (o) => arabic[o]), { title: "notes", lang: "ar" })
    expect(page).toContain('<html lang="ar">')
    expect(body(page)).toContain('<h1 dir="rtl">الفصل الأول</h1>')
    expect(body(page)).toContain('<p dir="rtl">توقف المطر.<sup class="note-marker footnote"><a id="n-n1-ref" href="#n-n1" title="حاشية.">1</a></sup></p>')
    expect(body(page)).toMatch(/<li class="note footnote" id="n-n1" dir="rtl">.*<span class="note-text">حاشية\.<\/span><\/li>/)
  })

  it("uses A4 when the import recorded no page size, and narrower margins on a small page", () => {
    expect(buildPrintPage([cell({ original: "Hi.", paragraphStart: true })], { title: "t" })).toContain("@page{size:A4;margin:72pt}")
    expect(buildPrintPage([cell({ original: "Hi.", paragraphStart: true, metadata: { pageSize: { width: 144, height: 216 } } })], { title: "t" }))
      .toContain("@page{size:144pt 216pt;margin:18pt}")
  })

  // AQU-2680 re-check finding 1: two A4 pages, then Letter for the rest.
  it("prints on the page size most pages have", () => {
    const sizes = [{ width: 595.3, height: 841.9 }, { width: 595.3, height: 841.9 }, { width: 612, height: 792 }, { width: 612, height: 792 }, { width: 612, height: 792 }]
    const page = buildPrintPage(sizes.map((pageSize, i) => cell({ id: String(i), original: "Hi.", paragraphStart: true, metadata: { pageSize } })), { title: "t" })
    expect(page).toContain("@page{size:612pt 792pt;margin:72pt}")
  })

  it("prints what a translation says, never runs it", () => {
    const page = buildPrintPage([cell({ original: "x", translated: "<script>alert(1)</script> & \\bd bold\\bd*", paragraphStart: true })], { title: "<b>" })
    expect(page).toContain("<title>&lt;b&gt;</title>")
    expect(body(page)).toContain("<p>&lt;script&gt;alert(1)&lt;/script&gt; &amp; <strong>bold</strong></p>")
  })

  it("numbers a list as the Word file does: on across a paragraph, again where the label says 1", () => {
    const item = (id: string, label: string) => cell({ id, original: id, context: "List Paragraph", paragraphStart: true, metadata: { list: "number", listLevel: 0, listLabel: label } })
    const page = buildPrintPage([
      item("Wash", "1.1.1."), cell({ original: "Between.", paragraphStart: true }), item("Rinse", "1.1.2."), item("New", "1."),
    ], { title: "t" })
    expect([...page.matchAll(/<span class="li-label" aria-hidden="true">([^<]*)<\/span>/g)].map((m) => m[1])).toEqual(["1.1.1.", "1.1.2.", "1."])
  })
})

// AQU-2799: a PDF typeset with bold and italic words, headings and lists (Sam's
// CV) prints with them, as the new Word document is written with them.
describe("the PDF's print page of a formatted PDF", () => {
  /** As the app stores the cells: the source's HTML kept beside its text. */
  async function importedWithLooks(pdf: ArrayBuffer): Promise<CellData[]> {
    const read = await extractPdfImport(pdf, { cellUnit: "paragraph" })
    return read.strings.map((s, i) => cell({
      id: String(i), original: s.original, originalHtml: s.originalHtml, type: s.type, context: s.context,
      paragraphStart: s.paragraphStart, metadata: s.metadata,
    }))
  }

  it("prints its heading, bold and italic words, and bullet and numbered lists", async () => {
    const pdf = buildPdf({ pages: [{ runs: [
      { text: "Samuel Example", x: 72, y: 770, size: 22 },
      { text: "", x: 72, y: 740, spans: [{ text: "Dual degree: " }, { text: "B.M. Music Composition", font: "bold" }, { text: " and " }, { text: "summa cum laude", font: "italic" }, { text: "." }] },
      { text: "•", x: 74, y: 720, size: 8 },
      { text: "", x: 84, y: 720, spans: [{ text: "Production:", font: "bold" }, { text: " Pro Tools" }] },
      { text: "•", x: 74, y: 706, size: 8 },
      { text: "Piano: advanced", x: 84, y: 706 },
      { text: "Selected Works", x: 72, y: 680, font: "smallCaps" },
      { text: "1. Mix the flour and the water.", x: 72, y: 660 },
      { text: "2. Knead the dough.", x: 72, y: 646 },
    ] }] })
    const page = buildPrintPage(await importedWithLooks(pdf), { title: "cv" })
    expect(body(page)).toBe([
      "<body>",
      "<h1>Samuel Example</h1>",
      "<p>Dual degree: <strong>B.M. Music Composition</strong> and <em>summa cum laude</em>.</p>",
      `<p class="li li-0"><span class="li-label" aria-hidden="true">•</span><strong>Production:</strong> Pro Tools</p>`,
      `<p class="li li-0"><span class="li-label" aria-hidden="true">•</span>Piano: advanced</p>`,
      "<h2>Selected Works</h2>",
      `<p class="li li-0"><span class="li-label" aria-hidden="true">1.</span>Mix the flour and the water.</p>`,
      `<p class="li li-0"><span class="li-label" aria-hidden="true">2.</span>Knead the dough.</p>`,
      "",
      "",
    ].join("\n"))
  })

  it("prints a translation's own bold, italic, underlined and struck words, and never runs its HTML", () => {
    const page = buildPrintPage([cell({
      original: "A plain line.", translated: "Una línea <x> marcada.", paragraphStart: true,
      translatedHtml: `<p>Una <b>línea</b> <i>&lt;x&gt;</i> <u>mar</u><s>cada</s>.<img src=x onerror=alert(1)></p>`,
    })], { title: "t" })
    expect(body(page)).toContain("<p>Una <strong>línea</strong> <em>&lt;x&gt;</em> <u>mar</u><s>cada</s>.</p>")
  })

  it("prints the source's looks only while the line falls back to that same source text", () => {
    const print = (c: Partial<CellData>) => body(buildPrintPage([cell({ original: "A bold word.", originalHtml: "A <b>bold</b> word.", paragraphStart: true, ...c })], { title: "t" }))
    expect(print({})).toContain("<p>A <strong>bold</strong> word.</p>")
    expect(print({ translated: "Una palabra en negrita." })).toContain("<p>Una palabra en negrita.</p>")
  })
})

// Sam, question 135 (Nov 27): the print page sets the date on its title's line, at the right.
describe("the print page of a flush-right date", () => {
  it("prints the title and its date on one line, the date at the right", () => {
    const page = buildPrintPage([
      cell({ id: "1", original: "Wheaton College", originalHtml: "<b>Wheaton College</b>", paragraphStart: true }),
      cell({ id: "2", original: "2022 – May 2026", paragraphStart: true, metadata: { rightTabOf: "1" } }),
    ], { title: "t" })
    expect(page).toContain(".tab-row{display:flex;justify-content:space-between;align-items:baseline;gap:12pt}")
    expect(body(page)).toContain(`<p class="tab-row"><span><strong>Wheaton College</strong></span><span class="tab-end">2022 – May 2026</span></p>`)
  })

  it("keeps a wholly bold title's bold off its plain date", () => {
    const page = buildPrintPage([
      cell({ id: "1", original: "Wheaton College", paragraphStart: true, metadata: { paragraphBold: true } }),
      cell({ id: "2", original: "2022 – May 2026", paragraphStart: true, metadata: { rightTabOf: "1" } }),
    ], { title: "t" })
    expect(body(page)).toContain(`<p class="tab-row"><span class="b">Wheaton College</span><span class="tab-end">2022 – May 2026</span></p>`)
  })
})


// AQU-2799 evidence pass (Nov 27): lines as the app stores them (no context,
// the line's own id) still print their heading levels and the date at the right.
describe("the print page of a typeset PDF's stored lines", () => {
  it("prints a second-level heading as one and the date on its title's line", async () => {
    const BODY = "This line of plain text runs long enough to be the body of the page."
    const pdf = buildPdf({ mediaBox: [0, 0, 612, 792], pages: [{ runs: [
      { text: "Jordan Avery", x: 72, y: 740, size: 24, font: "bold" },
      { text: BODY, x: 72, y: 712 },
      { text: "Experience", x: 72, y: 686, size: 14, font: "bold" },
      { text: "Riverbend Press", x: 72, y: 664, font: "bold" },
      { text: "2021 – 2024", x: 480, y: 664, size: 9 },
      { text: BODY, x: 72, y: 644 },
    ] }] })
    const page = body(buildPrintPage(await imported(pdf), { title: "cv" }))
    expect(page).toMatch(/<h1[^>]*>(<strong>)?Jordan Avery(<\/strong>)?<\/h1>/)
    expect(page).toMatch(/<h2[^>]*>(<strong>)?Experience(<\/strong>)?<\/h2>/)
    expect(page).toMatch(/<p class="tab-row"><span[^>]*>.*Riverbend Press.*<\/span><span class="tab-end">2021 – 2024<\/span><\/p>/)
  })
})
